"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ChevronDown } from "@/components/icons";
import {
  CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH,
  hasUsefulCustomOrderDescription,
} from "@/lib/customOrderRequestInput";
import { useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";
import { parseMoneyInputToCents } from "@/lib/money";

const TIMELINE_OPTIONS = [
  { value: "no_rush", label: "No rush (2+ months)" },
  { value: "2_months", label: "Within 2 months" },
  { value: "1_month", label: "Within 1 month" },
  { value: "2_weeks", label: "Within 2 weeks" },
];

type Props = {
  sellerUserId: string;
  sellerName: string;
  listingId?: string;
  listingTitle?: string;
  triggerLabel?: string;
  triggerClassName?: string;
};

export default function CustomOrderRequestForm({
  sellerUserId,
  sellerName,
  listingId,
  listingTitle,
  triggerLabel,
  triggerClassName,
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
  const dialogTitleId = React.useId();
  const descriptionId = React.useId();
  const descriptionHelpId = React.useId();
  const dimensionsId = React.useId();
  const budgetId = React.useId();
  const timelineId = React.useId();
  const pendingStatusId = React.useId();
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
      budget: parseMoneyInputToCents(budgetRaw) != null ? budgetRaw : undefined,
      timeline: String(fd.get("timeline") ?? ""),
      listingId,
      listingTitle,
    };
    try {
      const res = await fetch("/api/messages/custom-order-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error((data as { error?: string }).error ?? "Something went wrong");
      }
      const data = await res.json();
      setConversationId((data as { conversationId?: string }).conversationId ?? null);
      setSuccess(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to send request");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function handleClose() {
    if (submittingRef.current || submitting) return;
    setOpen(false);
    setSuccess(false);
    setConversationId(null);
    setDescription("");
    setError(null);
  }

  function handleViewConversation() {
    if (!conversationId) return;
    handleClose();
    router.push(`/messages/${conversationId}`);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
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
            className="modal-card modal-card-in flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-[#F7F5F0]"
          >
            <div className="flex shrink-0 items-center justify-between px-5 py-3 border-b border-stone-200/60 bg-[#EFEAE0]">
              <h2 id={dialogTitleId} className="text-base font-semibold">Request a Custom Piece</h2>
              <button
                type="button"
                onClick={handleClose}
                disabled={submitting}
                className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-full text-xl leading-none text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"
                aria-label={submitting ? "Sending request; close unavailable" : "Close custom order request"}
                aria-describedby={submitting ? pendingStatusId : undefined}
              >
                ×
              </button>
            </div>

            {success ? (
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                aria-labelledby={successHeadingId}
                className="scrollbar-hidden space-y-3 overflow-y-auto p-5 text-center"
              >
                <h3
                  ref={successHeadingRef}
                  id={successHeadingId}
                  tabIndex={-1}
                  className="text-base font-semibold"
                >
                  Request sent!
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
                aria-busy={submitting}
                aria-describedby={error ? errorId : undefined}
                className="flex min-h-0 flex-1 flex-col"
              >
                <div className="scrollbar-hidden min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
                  {listingTitle && (
                    <div className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      Requesting something similar to:{" "}
                      <span className="font-medium">{listingTitle}</span>
                    </div>
                  )}

                  <div>
                    <label htmlFor={descriptionId} className="block text-xs font-medium text-neutral-700 mb-1">
                      What would you like made? <span className="text-red-500">*</span>
                    </label>
                    <textarea
                      id={descriptionId}
                      name="description"
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                      required
                      minLength={CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH}
                      maxLength={500}
                      aria-describedby={descriptionHelpId}
                      rows={3}
                      placeholder="Describe what you'd like — wood type, style, purpose…"
                      className="w-full resize-none rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
                    />
                    <p id={descriptionHelpId} className="mt-1 text-[11px] text-neutral-500">
                      {description.trim().length}/500 characters · {CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH} minimum
                    </p>
                  </div>

                  <div>
                    <label htmlFor={dimensionsId} className="block text-xs font-medium text-neutral-700 mb-1">
                      Dimensions or size
                    </label>
                    <input
                      id={dimensionsId}
                      name="dimensions"
                      type="text"
                      maxLength={200}
                      placeholder='e.g. 24" × 12" × 30"'
                      className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor={budgetId} className="block text-xs font-medium text-neutral-700 mb-1">Budget USD</label>
                      <input
                        id={budgetId}
                        name="budget"
                        type="text"
                        inputMode="decimal"
                        pattern={"\\d+(\\.\\d{1,2})?|\\.\\d{1,2}"}
                        placeholder="e.g. 250"
                        className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor={timelineId} className="block text-xs font-medium text-neutral-700 mb-1">Timeline</label>
                      <div className="relative">
                        <select
                          id={timelineId}
                          name="timeline"
                          className="w-full appearance-none rounded-md border border-neutral-200 bg-white py-2 pl-3 pr-9 text-sm"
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

                <div className="shrink-0 flex gap-2 border-t border-stone-200/60 bg-[#EFEAE0] px-5 py-3">
                  <button
                    type="submit"
                    disabled={submitting || !hasUsefulCustomOrderDescription(description)}
                    aria-describedby={error ? errorId : undefined}
                    className="btn btn-primary flex-1"
                  >
                    {submitting ? "Sending…" : "Send request"}
                  </button>
                  <button
                    type="button"
                    onClick={handleClose}
                    disabled={submitting}
                    aria-label={submitting ? "Sending request; cancel unavailable" : "Cancel custom order request"}
                    aria-describedby={submitting ? pendingStatusId : undefined}
                    className="btn btn-secondary"
                  >
                    Cancel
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
