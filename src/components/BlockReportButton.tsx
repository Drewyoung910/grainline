"use client";
import { codePointLength } from "@/lib/textLength";
import { useEffect, useId, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";
import { readApiErrorMessage } from "@/lib/apiError";
import { useToast } from "@/components/Toast";
import { useDialogFocus } from "@/lib/dialogFocus";
import { useOutsidePress } from "@/hooks/useOutsidePress";
import { ChevronDown, MoreHorizontal } from "@/components/icons";

type Props = {
  viewerId: string | null;
  targetUserId: string;
  targetName: string;
  initialBlocked?: boolean;
  targetType?: string;
  targetId?: string;
  /** Where to send the user after a successful BLOCK (not unblock). Use on
   * pages that become inaccessible once the target is blocked (seller
   * profile, listing detail). Defaults to refreshing the current route. */
  afterBlockHref?: string;
  /** "button" gives the trigger the white pill look of the secondary buttons
   * beside it (listing page); the default is a quiet icon. */
  appearance?: "icon" | "button";
};

const REPORT_REASONS = [
  { value: "SPAM", label: "Spam" },
  { value: "HARASSMENT", label: "Harassment" },
  { value: "FAKE_LISTING", label: "Fake listing" },
  { value: "INAPPROPRIATE", label: "Inappropriate content" },
  { value: "OTHER", label: "Other" },
];

const MENU_WIDTH = 264;
const MENU_MARGIN = 8;
const MENU_MIN_SPACE = 240;

export default function BlockReportButton({ viewerId, targetUserId, targetName, initialBlocked = false, targetType, targetId, afterBlockHref, appearance = "icon" }: Props) {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"menu" | "report">("menu");
  const [blocked, setBlocked] = useState(initialBlocked);
  const blockNoteId = useId();
  const reportReasonId = useId();
  const reportDetailsId = useId();
  const reportCountId = useId();
  const noteOnBlock = targetType === "MESSAGE_THREAD" && !blocked;
  const [reportReason, setReportReason] = useState("SPAM");
  const [reportDetails, setReportDetails] = useState("");
  const detailLength = codePointLength(reportDetails);
  const overLimit = detailLength > 500;
  const [status, setStatus] = useState<"idle" | "loading" | "done">("idle");
  // The auto-close timer runs a handler from an earlier render, so it reads
  // the live status from this ref rather than the value it was created with.
  const statusRef = useRef(status);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const attached = useRef(false);
  const [menuPos, setMenuPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    maxHeight: number;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const menuFirstActionRef = useRef<HTMLButtonElement>(null);
  const reportReasonRef = useRef<HTMLSelectElement>(null);
  const reportCloseTimerRef = useRef<number | null>(null);

  function handleClose() {
    // A report or block that is still sending keeps the dialog open, so its
    // late answer can never land in a reopened, different dialog.
    if (statusRef.current === "loading") return;
    if (reportCloseTimerRef.current !== null) {
      window.clearTimeout(reportCloseTimerRef.current);
      reportCloseTimerRef.current = null;
    }
    setOpen(false);
    setView("menu");
    setStatus("idle");
  }

  useDialogFocus(open, dialogRef, handleClose);

  useEffect(() => {
    attached.current = true;
    setMounted(true);
    return () => { attached.current = false; };
  }, []);

  useEffect(() => {
    setBlocked(initialBlocked);
  }, [initialBlocked, targetUserId]);

  useEffect(() => () => {
    if (reportCloseTimerRef.current !== null) {
      window.clearTimeout(reportCloseTimerRef.current);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    if (view === "report") reportReasonRef.current?.focus();
    else menuFirstActionRef.current?.focus();
  }, [open, view]);

  // Position the menu relative to the trigger but clamped inside the
  // viewport so it never gets cut off (especially on mobile where the
  // trigger sits at the right edge of a parent container).
  function recomputeMenuPos() {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth;
    // Prefer right-aligning under the trigger, then clamp to viewport.
    let left = rect.right - MENU_WIDTH;
    left = Math.max(MENU_MARGIN, Math.min(left, viewportW - MENU_WIDTH - MENU_MARGIN));
    const below = window.innerHeight - rect.bottom - MENU_MARGIN * 2;
    const above = rect.top - MENU_MARGIN * 2;
    setMenuPos(
      below < MENU_MIN_SPACE && above > below
        ? {
            bottom: window.innerHeight - rect.top + MENU_MARGIN,
            left,
            maxHeight: Math.max(0, above),
          }
        : {
            top: rect.bottom + MENU_MARGIN,
            left,
            maxHeight: Math.max(0, below),
          },
    );
  }

  function handleOpen() {
    setError(null);
    recomputeMenuPos();
    setOpen(true);
  }

  useOutsidePress({
    active: open,
    inside: [dialogRef, triggerRef],
    onOutsidePress: handleClose,
  });

  // Reposition on scroll/resize while open.
  useEffect(() => {
    if (!open) return;
    const onWindow = () => recomputeMenuPos();
    window.addEventListener("scroll", onWindow, { passive: true, capture: true });
    window.addEventListener("resize", onWindow);
    return () => {
      window.removeEventListener("scroll", onWindow, { capture: true } as EventListenerOptions);
      window.removeEventListener("resize", onWindow);
    };
  }, [open]);

  async function handleBlock() {
    if (statusRef.current === "loading") return;
    statusRef.current = "loading";
    setStatus("loading");
    setError(null);
    const nowBlocked = !blocked;
    try {
      await updateBlock(nowBlocked);
      setBlocked(nowBlocked);
      statusRef.current = "idle";
      setStatus("idle");
      handleClose();
      // Cached search suggestions may name this person; let them reload.
      window.dispatchEvent(new Event("grainline:blocks-changed"));
      // A completed block still invalidates cached results. Its page may
      // have gone away before the server confirmed it.
      if (!attached.current) return;
      let unblockUsed = false;
      toast(nowBlocked ? `Blocked ${targetName}` : `Unblocked ${targetName}`, "success", nowBlocked ? {
        action: {
          // Blocking removes follows/alerts and can expire checkouts. Calling
          // this "Undo" would promise to restore more than DELETE actually does.
          label: "Unblock",
          onClick: () => {
            if (unblockUsed || statusRef.current === "loading") return;
            unblockUsed = true;
            statusRef.current = "loading";
            setStatus("loading");
            void (async () => {
              try {
                await updateBlock(false);
                setBlocked(false);
                window.dispatchEvent(new Event("grainline:blocks-changed"));
                toast(`Unblocked ${targetName}. Removed follows, alerts and checkouts aren't restored.`, "success");
                router.refresh();
              } catch (error) {
                toast(error instanceof Error ? error.message : "Could not unblock this user. Try from Blocked users in Settings.", "error");
              } finally {
                statusRef.current = "idle";
                setStatus("idle");
              }
            })();
          },
        },
      } : undefined);
      // Refresh so the page immediately reflects the block (hidden content,
      // disabled composer, etc.). On pages that 404 once blocked, navigate
      // away instead of stranding the user.
      if (nowBlocked && afterBlockHref) {
        router.push(afterBlockHref);
      } else {
        router.refresh();
      }
    } catch (e) {
      statusRef.current = "idle";
      setStatus("idle");
      setError(e instanceof Error ? e.message : "Could not update block settings.");
    }
  }

  async function updateBlock(nextBlocked: boolean) {
    if (!viewerId) throw new Error("Refresh before changing blocked users.");
    const res = await fetch(`/api/users/${targetUserId}/block`, {
      method: nextBlocked ? "POST" : "DELETE",
      redirect: "error",
      headers: { [RENDERED_ACCOUNT_HEADER]: viewerId },
    });
    if (!res.ok) throw new Error(await readApiErrorMessage(res, "Could not update block settings."));
    const result: { ok?: unknown; blocked?: unknown } = await res.json();
    if (result.ok !== true || result.blocked !== nextBlocked) {
      throw new Error("Couldn't confirm the block change. Refresh to check its status.");
    }
  }

  async function handleReport() {
    if (overLimit || statusRef.current !== "idle") return;
    statusRef.current = "loading";
    setStatus("loading");
    setError(null);
    try {
      if (!viewerId) throw new Error("Refresh before reporting.");
      const res = await fetch(`/api/users/${targetUserId}/report`, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", [RENDERED_ACCOUNT_HEADER]: viewerId },
        body: JSON.stringify({ reason: reportReason, details: reportDetails || undefined, ...(targetType ? { targetType } : {}), ...(targetId ? { targetId } : {}) }),
      });
      if (!res.ok) throw new Error(await readApiErrorMessage(res, "Could not submit report."));
      const result: { ok?: unknown } | null = await res.json().catch(() => null);
      if (result?.ok !== true) {
        throw new Error("Couldn't confirm your report. Check with support before sending again.");
      }
      if (!attached.current) return;
      // Sent: start the next report fresh. A failed send keeps the draft.
      setReportReason("SPAM");
      setReportDetails("");
      statusRef.current = "done";
      setStatus("done");
      reportCloseTimerRef.current = window.setTimeout(handleClose, 1500);
    } catch (e) {
      statusRef.current = "idle";
      setStatus("idle");
      setError(e instanceof Error ? e.message : "Could not submit report.");
    }
  }

  const reportLabel =
    targetType === "LISTING" ? "Report this listing"
    : targetType === "MESSAGE_THREAD" ? "Report this conversation"
    : targetType === "REVIEW" ? "Report this review"
    : targetType === "BLOG_COMMENT" ? "Report this comment"
    : `Report ${targetName}`;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={open ? handleClose : handleOpen}
        className={appearance === "button"
          ? `btn btn-sm btn-secondary size-[38px] p-0! pointer-coarse:size-11 ${open ? "bg-[#F3EEE5]!" : ""}`
          : `inline-flex min-h-10 min-w-10 items-center justify-center rounded-full text-neutral-500 transition-[background-color,color,scale] duration-200 ease-out [@media(hover:hover)]:hover:bg-neutral-900/10 hover:text-neutral-800 active:bg-neutral-900/10 press ${open ? "bg-neutral-900/10 text-neutral-800" : ""}`}
        aria-label="More options"
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <MoreHorizontal size={18} />
      </button>

      {open && mounted && createPortal(
        <>
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Report and block options"
            tabIndex={-1}
            style={{
              position: "fixed",
              top: menuPos?.top ?? (menuPos?.bottom === undefined ? 0 : undefined),
              bottom: menuPos?.bottom,
              left: menuPos?.left ?? 0,
              width: MENU_WIDTH,
              maxWidth: `calc(100vw - ${2 * MENU_MARGIN}px)`,
              maxHeight: menuPos?.maxHeight,
              transform: menuPos ? undefined : "translate(-200vw,-200vw)",
            }}
            className="popover-fade-in scrollbar-hidden z-[9999] overflow-y-auto rounded-2xl bg-white p-1.5 popover-shadow [overflow-wrap:anywhere]"
          >
            {view === "menu" ? (
              <>
                <button
                  ref={menuFirstActionRef}
                  onClick={handleBlock}
                  aria-describedby={noteOnBlock ? blockNoteId : undefined}
                  disabled={status === "loading"}
                  className="w-full rounded-xl px-3 py-2.5 text-left text-sm text-neutral-800 hover:bg-[#F7F5F0]"
                >
                  {blocked ? `Unblock ${targetName}` : `Block ${targetName}`}
                </button>
                {noteOnBlock && (
                  <p id={blockNoteId} className="px-3 pb-2 text-xs leading-5 text-neutral-700">
                    Blocking clears any unsent reply. It won’t recall a message you already sent.
                  </p>
                )}
                <button
                  onClick={() => setView("report")}
                  disabled={status === "loading"}
                  className="w-full rounded-xl px-3 py-2.5 text-left text-sm text-red-700 hover:bg-red-50"
                >
                  {reportLabel}
                </button>
                {error && (
                  <p className="px-4 py-2 text-xs text-red-600" role="alert">{error}</p>
                )}
              </>
            ) : status === "done" ? (
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="flex items-center gap-2 px-3 py-3 text-sm text-neutral-800"
              >
                <span aria-hidden="true" className="flex size-6 items-center justify-center rounded-full bg-[#EFEAE0] text-[#2C1F1A]">
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                </span>
                Thanks. Our team will review it.
              </div>
            ) : (
              <fieldset disabled={status === "loading"} className="min-w-0 space-y-2.5 p-2.5">
                <label htmlFor={reportReasonId} className="block text-sm font-medium text-neutral-800">Why are you reporting?</label>
                <div className="relative">
                  <select
                    ref={reportReasonRef}
                    id={reportReasonId}
                    value={reportReason}
                    onChange={(e) => setReportReason(e.target.value)}
                    className="w-full appearance-none rounded-xl border border-neutral-200 bg-white py-2 pl-3 pr-9 text-sm"
                  >
                    {REPORT_REASONS.map((r) => (
                      <option key={r.value} value={r.value}>{r.label}</option>
                    ))}
                  </select>
                  <ChevronDown size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500" />
                </div>
                <label htmlFor={reportDetailsId} className="sr-only">Additional report details</label>
                <textarea
                  id={reportDetailsId}
                  aria-describedby={reportCountId}
                  aria-invalid={overLimit}
                  rows={3}
                  placeholder="Anything else we should know (optional)"
                  value={reportDetails}
                  onChange={(e) => setReportDetails(e.target.value)}
                  className="w-full resize-none rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm"
                />
                <p id={reportCountId} className={overLimit ? "text-xs text-red-700" : "text-xs text-neutral-600"}>
                  {detailLength}/500 characters{overLimit ? ". Shorten your report to send it." : ""}
                </p>
                {error && (
                  <p className="text-xs text-red-600" role="alert">{error}</p>
                )}
                <div className="flex flex-wrap gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => setView("menu")}
                    disabled={status === "loading"}
                    className="btn btn-sm btn-secondary"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={handleReport}
                    disabled={status === "loading" || overLimit}
                    className="btn btn-sm btn-primary flex-1"
                  >
                    {status === "loading" ? "Sending…" : "Send report"}
                  </button>
                </div>
              </fieldset>
            )}
          </div>
        </>,
        document.body,
      )}
    </>
  );
}
