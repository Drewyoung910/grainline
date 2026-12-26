"use client";
import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";

export function ReviewListingButtons({
  listingId,
  reviewedAt,
}: {
  listingId: string;
  reviewedAt: string;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [loading, setLoading] = useState<"approve" | "reject" | null>(null);
  const [showRejectReason, setShowRejectReason] = useState(false);
  // Keep the draft tied to the listing version even while its panel is collapsed.
  const [draftFor, setDraftFor] = useState<{ listingId: string; reviewedAt: string } | null>(null);
  const changed = draftFor !== null && (draftFor.listingId !== listingId || draftFor.reviewedAt !== reviewedAt);
  const [reason, setReason] = useState("");
  const reasonPanelId = useId();

  async function handle(action: "approve" | "reject", rejectReason?: string) {
    if (loading || (action === "reject" && (!draftFor || changed))) return;
    const trimmedReason = rejectReason?.trim() ?? null;
    if (action === "reject" && !trimmedReason) {
      toast("Add a rejection reason for the seller.", "error");
      return;
    }

    setLoading(action);
    try {
      const res = await fetch(`/api/admin/listings/${listingId}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason: trimmedReason, reviewedAt }),
      });
      if (res.ok) {
        // The route answers 200 with `skipped` when another tab or staff member
        // already moved the listing out of review; say so instead of failing silently.
        const data = await res.json().catch(() => null);
        if (data?.warning) {
          toast(data.warning, "error");
        } else if (data?.skipped) {
          toast(
            typeof data.reason === "string" && data.reason
              ? data.reason
              : "Listing is no longer pending review.",
            "info",
          );
        }
        setShowRejectReason(false);
        setDraftFor(null);
        setReason("");
        router.refresh();
      } else {
        const data = await res.json().catch(() => null);
        toast(data?.error || "Failed", "error");
      }
    } catch {
      toast("Network error. Please try again.", "error");
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <button
          onClick={() => handle("approve")}
          disabled={loading !== null}
          className="btn btn-success-solid btn-sm"
        >
          {loading === "approve" ? "..." : "Approve"}
        </button>
        <button
          type="button"
          onClick={() => {
            if (!draftFor) setDraftFor({ listingId, reviewedAt });
            setShowRejectReason((value) => !value);
          }}
          aria-expanded={showRejectReason}
          aria-controls={showRejectReason ? reasonPanelId : undefined}
          disabled={loading !== null}
          className="btn btn-danger btn-sm"
        >
          Reject
        </button>
      </div>

      {showRejectReason && (
        <form
          id={reasonPanelId}
          className="space-y-2 rounded border border-red-200 bg-red-50 p-2"
          onSubmit={(event) => {
            event.preventDefault();
            void handle("reject", reason);
          }}
        >
          <label className="block text-xs font-medium text-red-900" htmlFor={`reject-reason-${listingId}`}>
            Rejection reason shown to seller
          </label>
          <textarea
            id={`reject-reason-${listingId}`}
            value={reason}
            readOnly={changed}
            disabled={loading !== null}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            rows={3}
            className="w-full rounded border border-red-200 bg-white px-2 py-1 text-sm outline-none transition-colors"
          />
          {changed && (
            <p role="alert" className="text-xs text-red-800">
              This listing changed. Cancel this draft and review the updated listing before rejecting it.
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={loading !== null || changed || !reason.trim()}
              className="btn btn-danger-solid btn-sm"
            >
              {loading === "reject" ? "..." : "Confirm reject"}
            </button>
            <button
              type="button"
              disabled={loading !== null}
              onClick={() => {
                setShowRejectReason(false);
                setDraftFor(null);
                setReason("");
              }}
              className="btn btn-secondary btn-sm"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
