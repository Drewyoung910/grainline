"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ChevronDown, CustomWork, X } from "@/components/icons";
import {
  CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH,
  CUSTOM_ORDER_REQUEST_VIEWER_HEADER,
  hasUsefulCustomOrderDescription,
} from "@/lib/customOrderRequestInput";
import { useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";
import { readApiErrorMessage } from "@/lib/apiError";
import { messageRouteId } from "@/lib/messageInputState";
import { messageInboxReturnPath } from "@/lib/messageInboxNavigation";

const TIMELINE_OPTIONS = [
  { value: "no_rush", label: "No rush (2+ months)" },
  { value: "2_months", label: "Within 2 months" },
  { value: "1_month", label: "Within 1 month" },
  { value: "2_weeks", label: "Within 2 weeks" },
];

type Props = {
  viewerId: string;
  sellerUserId: string;
  sellerName: string;
  listingId?: string;
  listingTitle?: string;
  triggerLabel?: React.ReactNode;
  triggerClassName?: string;
  triggerAriaLabel?: string;
  inboxReturnPath?: string;
};

export default function CustomOrderRequestForm({
  viewerId,
  sellerUserId,
  sellerName,
  listingId,
  listingTitle,
  triggerLabel,
  triggerClassName,
  triggerAriaLabel,
  inboxReturnPath,
}: Props) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [mounted, setMounted] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [success, setSuccess] = React.useState(false);
  const [conversationId, setConversationId] = React.useState<string | null>(null);
  const [description, setDescription] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const successHeadingRef = React.useRef<HTMLHeadingElement>(null);
  const submittingRef = React.useRef(false);
  const confirmedRef = React.useRef(false);
  const uncertainRef = React.useRef(false);
  const [unconfirmedDetails, setUnconfirmedDetails] = React.useState<{
    dimensions?: string;
    budget?: string;
    timeline: string;
  } | null>(null);
  const uncertain = unconfirmedDetails !== null;
  const dialogTitleId = React.useId();
  const descriptionId = React.useId();
  const descriptionHelpId = React.useId();
  const dimensionsId = React.useId();
  const budgetId = React.useId();
  const timelineId = React.useId();
  const pendingStatusId = React.useId();
  const dirtyRef = React.useRef(false);
  const errorId = React.useId();
  const successHeadingId = React.useId();

  React.useEffect(() => {
    setMounted(true);
  }, []);

  React.useEffect(() => {
    if (success) successHeadingRef.current?.focus({ preventScroll: true });
  }, [success]);

  useDialogFocus(open, dialogRef, handleClose);
  useBodyScrollLock(open);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // The disabled state renders after this handler. Two immediate submits
    // must not create two requests while that render is still pending.
    if (submittingRef.current || confirmedRef.current || uncertainRef.current) return;
    if (!hasUsefulCustomOrderDescription(description)) {
      setError(
        `Please add at least ${CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH} characters so the maker has enough detail to respond.`,
      );
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    const fd = new FormData(e.currentTarget);
    const budgetRaw = String(fd.get("budget") ?? "").trim();
    const payload = {
      sellerUserId,
      description: String(fd.get("description") ?? "").trim(),
      dimensions: String(fd.get("dimensions") ?? "").trim() || undefined,
      // Only a blank budget is optional. Let the route reject an invalid amount.
      budget: budgetRaw || undefined,
      timeline: String(fd.get("timeline") ?? ""),
      listingId,
      listingTitle,
    };
    const unconfirmed = "Couldn’t confirm your request. Check Messages before sending again. Copy any details you need before reloading this page.";
    const markUncertain = () => {
      uncertainRef.current = true;
      // Closing the dialog unmounts its form. Keep the submitted details
      // available for reference while another send is blocked.
      setUnconfirmedDetails({ dimensions: payload.dimensions, budget: payload.budget, timeline: payload.timeline });
      setError(unconfirmed);
    };
    try {
      const res = await fetch("/api/messages/custom-order-request", {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          [CUSTOM_ORDER_REQUEST_VIEWER_HEADER]: viewerId,
        },
        body: JSON.stringify(payload),
      });
      if (res.status >= 400 && res.status < 500) {
        setError(await readApiErrorMessage(res, "Couldn't send this request. Check your details and try again."));
        return;
      }
      const rawData: unknown = res.status === 200 && !res.redirected
        ? await res.json().catch(() => null)
        : null;
      const data = rawData && typeof rawData === "object"
        ? rawData as { conversationId?: unknown; error?: unknown; ok?: unknown }
        : null;
      const confirmedConversationId = messageRouteId(data?.conversationId);
      if (!confirmedConversationId || data?.error != null || data?.ok === false) {
        markUncertain();
        return;
      }
      confirmedRef.current = true;
      setConversationId(confirmedConversationId);
      dirtyRef.current = false;
      setSuccess(true);
    } catch {
      markUncertain();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function handleClose() {
    if (submittingRef.current || submitting) return;
    if (uncertainRef.current) {
      setOpen(false);
      return;
    }
    // Escape, the backdrop, X and Cancel all land here. A typed but unsent
    // request is easy to lose by accident, so ask first (as the Commission
    // dialog does). Nothing is left to lose after a successful send.
    if (!success && dirtyRef.current && !window.confirm("Discard this request? What you typed won't be saved.")) return;
    dirtyRef.current = false;
    confirmedRef.current = false;
    setOpen(false);
    setSuccess(false);
    setConversationId(null);
    setDescription("");
    setUnconfirmedDetails(null);
    setError(null);
  }

  function handleViewConversation() {
    if (!conversationId) return;
    handleClose();
    const inbox = messageInboxReturnPath(inboxReturnPath);
    const thread = `/messages/${encodeURIComponent(conversationId)}`;
    router.push(inbox === "/messages" ? thread : `${thread}?returnTo=${encodeURIComponent(inbox)}`);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={triggerAriaLabel}
        className={
          triggerClassName ??
          "inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium hover:bg-neutral-50"
        }
      >
        {triggerLabel ?? "Request a Custom Piece"}
      </button>

      {open && mounted && createPortal(
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-[#14100D]/45 modal-backdrop-in px-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) handleClose();
          }}
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={dialogTitleId}
            tabIndex={-1}
            className="modal-card modal-card-in flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white"
          >
            <div className="flex shrink-0 items-start justify-between gap-3 px-5 pb-2 pt-5">
              <div className="min-w-0">
                <h2 id={dialogTitleId} className="font-display text-2xl leading-tight text-neutral-900">Request a custom piece</h2>
                <p className="mt-1 truncate text-sm text-neutral-500">From {sellerName}</p>
              </div>
              <button
                type="button"
                onClick={handleClose}
                disabled={submitting}
                className="-mr-1.5 -mt-1 inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-full text-neutral-500 transition-colors hover:bg-[#F3EFE7] hover:text-neutral-900"
                aria-label={submitting ? "Sending request; close unavailable" : "Close custom order request"}
                aria-describedby={submitting ? pendingStatusId : undefined}
              >
                <X size={18} />
              </button>
            </div>

            {success ? (
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                aria-labelledby={successHeadingId}
                className="scrollbar-hidden space-y-3 overflow-y-auto px-5 pb-6 pt-3 text-center"
              >
                <h3
                  ref={successHeadingRef}
                  id={successHeadingId}
                  tabIndex={-1}
                  className="text-base font-semibold"
                >
                  Request sent
                </h3>
                <p className="text-sm text-neutral-600">
                  Your custom order request has been sent to {sellerName}. Check your messages for their reply.
                </p>
                <div className="flex gap-2 justify-center pt-1">
                  {conversationId && (
                    <button
                      type="button"
                      onClick={handleViewConversation}
                      className="btn btn-primary"
                    >
                      View conversation
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleClose}
                    className="btn btn-secondary"
                  >
                    Close
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSubmit}
                onInput={() => { dirtyRef.current = true; }}
                onChange={() => { dirtyRef.current = true; }}
                aria-busy={submitting}
                aria-describedby={error ? errorId : undefined}
                className="flex min-h-0 flex-1 flex-col"
              >
                <div className="scrollbar-hidden min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-4 pt-3">
                  <fieldset disabled={submitting} className="min-w-0 space-y-4">
                  {listingTitle && (
                    <div className="flex items-center gap-2 rounded-xl bg-[#F7F5F0] px-3 py-2.5 text-[13px] text-neutral-700 ring-1 ring-stone-200/70">
                      <CustomWork size={15} className="shrink-0 text-[#2C1F1A]" />
                      <span className="min-w-0 truncate">
                        Something like <span className="font-medium text-neutral-900">{listingTitle}</span>
                      </span>
                    </div>
                  )}

                  <div>
                    <label htmlFor={descriptionId} className="mb-1.5 block text-sm font-medium text-neutral-800">
                      What would you like made?
                    </label>
                    <textarea
                      id={descriptionId}
                      name="description"
                      value={description}
                      readOnly={uncertain}
                      onChange={(event) => setDescription(event.target.value)}
                      required
                      minLength={CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH}
                      maxLength={500}
                      aria-describedby={descriptionHelpId}
                      rows={3}
                      placeholder="Wood type, style, where it will live, anything that matters to you"
                      className="w-full resize-none rounded-xl border border-neutral-200 bg-white px-3.5 py-2.5 text-[15px]"
                    />
                    <p id={descriptionHelpId} className="mt-1.5 flex justify-between gap-3 text-xs text-neutral-500" aria-live="polite">
                      <span>
                        {description.trim().length < CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH
                          ? `At least ${CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH} characters so the maker has enough to go on`
                          : "Looks good"}
                      </span>
                      <span className="tabular-nums">{description.trim().length}/500</span>
                    </p>
                  </div>

                  <div>
                    <label htmlFor={dimensionsId} className="mb-1.5 block text-sm font-medium text-neutral-800">
                      Dimensions or size
                    </label>
                    <input
                      id={dimensionsId}
                      name="dimensions"
                      type="text"
                      defaultValue={unconfirmedDetails?.dimensions}
                      readOnly={uncertain}
                      maxLength={200}
                      placeholder='e.g. 24" × 12" × 30"'
                      className="w-full rounded-xl border border-neutral-200 bg-white px-3.5 py-2.5 text-[15px]"
                    />
                  </div>

                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-3">
                    <div>
                      <label htmlFor={budgetId} className="mb-1.5 block text-sm font-medium text-neutral-800">Budget (USD)</label>
                      <input
                        id={budgetId}
                        name="budget"
                        type="text"
                        defaultValue={unconfirmedDetails?.budget}
                        readOnly={uncertain}
                        inputMode="decimal"
                        pattern={"\\d+(\\.\\d{1,2})?|\\.\\d{1,2}"}
                        placeholder="e.g. 250"
                        className="w-full rounded-xl border border-neutral-200 bg-white px-3.5 py-2.5 text-[15px]"
                      />
                    </div>
                    <div>
                      <label htmlFor={timelineId} className="mb-1.5 block text-sm font-medium text-neutral-800">Timeline</label>
                      <div className="relative">
                        <select
                          id={timelineId}
                          name="timeline"
                          defaultValue={unconfirmedDetails?.timeline}
                          disabled={uncertain}
                          className="w-full appearance-none rounded-xl border border-neutral-200 bg-white py-2.5 pl-3.5 pr-9 text-[15px]"
                        >
                          {TIMELINE_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          size={16}
                          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500"
                        />
                      </div>
                    </div>
                  </div>

                  </fieldset>
                  {submitting && (
                    <p id={pendingStatusId} role="status" aria-live="polite" className="sr-only">
                      Sending your custom order request. This dialog will remain open until it finishes.
                    </p>
                  )}

                  {error && (
                    <p id={errorId} role="alert" className="text-sm text-red-600">
                      {error}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 flex-row-reverse gap-2 border-t border-stone-200/70 px-5 py-3.5">
                  <button
                    type="submit"
                    disabled={submitting || uncertain || !hasUsefulCustomOrderDescription(description)}
                    aria-describedby={error ? errorId : undefined}
                    className="btn btn-primary flex-1"
                  >
                    {submitting ? "Sending…" : "Send request"}
                  </button>
                  <button
                    type="button"
                    onClick={handleClose}
                    disabled={submitting}
                    aria-label={submitting ? "Sending request; cancel unavailable" : uncertain ? "Close" : "Cancel custom order request"}
                    aria-describedby={submitting ? pendingStatusId : undefined}
                    className="btn btn-secondary"
                  >
                    {uncertain ? "Close" : "Cancel"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
