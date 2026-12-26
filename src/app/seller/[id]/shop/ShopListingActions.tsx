"use client";
import * as React from "react";
import {
  hideListingAction,
  unhideListingAction,
  markSoldAction,
  markAvailableAction,
  deleteListingAction,
  publishListingAction,
  withdrawListingReviewAction,
} from "./actions";
import { ChevronRight } from "@/components/icons";

interface Props {
  listingId: string;
  listingTitle: string;
  status: string;
}

// 32px on mouse/trackpad, 44px touch targets on coarse pointers.
const SHOP_ACTION_BASE =
  "inline-flex min-h-8 items-center rounded-full border px-3 text-xs font-medium transition-colors disabled:opacity-50 pointer-coarse:min-h-11";
const SHOP_ACTION_CLASS = `${SHOP_ACTION_BASE} border-stone-300 bg-white text-neutral-800 hover:border-neutral-500`;
const SHOP_WARNING_ACTION_CLASS = SHOP_ACTION_CLASS;
const SHOP_SUCCESS_ACTION_CLASS = `${SHOP_ACTION_BASE} border-transparent bg-[#2C1F1A] text-[#FBF8F3] hover:bg-[#3A2A24]`;
const SHOP_DANGER_ACTION_CLASS = `${SHOP_ACTION_BASE} border-stone-300 bg-white text-red-700 hover:border-red-300 hover:bg-red-50`;

export default function ShopListingActions({ listingId, listingTitle, status }: Props) {
  const [isPending, startTransition] = React.useTransition();
  const [toast, setToast] = React.useState<string | null>(null);

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 3000);
  }

  // A rejected request (offline, a dropped connection) may or may not have
  // reached us, so say the change is unconfirmed rather than nothing at all.
  function runAction(work: () => Promise<void>) {
    startTransition(async () => {
      try {
        await work();
      } catch {
        showToast("We couldn't confirm that change. Reload the page to see the listing's current state.");
      }
    });
  }

  return (
    <div role="group" aria-label={`Actions for ${listingTitle}`} className="mt-1 flex flex-wrap gap-2 px-0.5">
      {toast && (
        <span className="w-full text-xs text-neutral-500">{toast}</span>
      )}

      {/* Publish — DRAFT only */}
      {status === "DRAFT" && (
        <button
          disabled={isPending}
          onClick={() =>
            startTransition(async () => {
              try {
                const result = await publishListingAction(listingId);
                if ("error" in result) {
                  showToast(result.error);
                } else if (result.warning) {
                  showToast(result.warning);
                } else if (result.status === "ACTIVE") {
                  showToast("Published.");
                } else {
                  showToast("Sent for review. We'll let you know once it's approved.");
                }
              } catch (e) {
                showToast(e instanceof Error ? e.message : "Failed to publish.");
              }
            })
          }
          className={SHOP_SUCCESS_ACTION_CLASS}
        >
          Publish
        </button>
      )}

      {/* Hide is reversible for active and sold-out listings, including private custom listings. */}
      {(status === "ACTIVE" || status === "SOLD_OUT") && (
        <button
          disabled={isPending}
          onClick={() =>
            runAction(async () => {
              const result = await hideListingAction(listingId);
              showToast(result.ok ? "Hidden." : (result.error ?? "Could not hide this listing."));
            })
          }
          className={SHOP_ACTION_CLASS}
        >
          Hide
        </button>
      )}

      {/* Unhide — HIDDEN only */}
      {status === "HIDDEN" && (
        <button
          disabled={isPending}
          onClick={() =>
            runAction(async () => {
              const result = await unhideListingAction(listingId);
              if (result && "error" in result) {
                showToast(result.error);
              } else if (result?.warning) {
                showToast(result.warning);
              } else if (result?.status === "PENDING_REVIEW") {
                showToast("Sent for review. We'll let you know once it's approved.");
              } else {
                showToast("Listing is now active.");
              }
            })
          }
          className={SHOP_ACTION_CLASS}
        >
          Unhide
        </button>
      )}

      {/* Mark Sold — ACTIVE only */}
      {status === "ACTIVE" && (
        <button
          disabled={isPending}
          onClick={() =>
            runAction(async () => {
              const result = await markSoldAction(listingId);
              showToast(result?.ok ? "Marked as sold." : (result?.error ?? "Could not mark this listing sold."));
            })
          }
          className={SHOP_ACTION_CLASS}
        >
          Mark sold
        </button>
      )}

      {/* Mark Available — SOLD only */}
      {status === "SOLD" && (
        <button
          disabled={isPending}
          onClick={() =>
            runAction(async () => {
              const result = await markAvailableAction(listingId);
              if (result && "error" in result) {
                showToast(result.error);
              } else if (result?.warning) {
                showToast(result.warning);
              } else if (result?.status === "PENDING_REVIEW") {
                showToast("Sent for review. We'll let you know once it's approved.");
              } else {
                showToast("Listing is now active.");
              }
            })
          }
          className={SHOP_ACTION_CLASS}
        >
          Mark available
        </button>
      )}

      {/* Resubmit for Review — REJECTED only */}
      {status === "REJECTED" && (
        <button
          disabled={isPending}
          onClick={() =>
            startTransition(async () => {
              try {
                const result = await publishListingAction(listingId);
                if ("error" in result) {
                  showToast(result.error);
                } else if (result.warning) {
                  showToast(result.warning);
                } else if (result.status === "ACTIVE") {
                  showToast("Published.");
                } else {
                  showToast("Resubmitted for review.");
                }
              } catch (e) {
                showToast(e instanceof Error ? e.message : "Failed to resubmit.");
              }
            })
          }
          className={SHOP_WARNING_ACTION_CLASS}
        >
          Resubmit for Review
        </button>
      )}

      {/* Withdraw — PENDING_REVIEW only */}
      {status === "PENDING_REVIEW" && (
        <button
          disabled={isPending}
          onClick={() => {
            if (!window.confirm(`Withdraw “${listingTitle}” from review and move it back to drafts?`)) return;
            runAction(async () => {
              const result = await withdrawListingReviewAction(listingId);
              showToast(result.ok ? "Moved back to drafts." : (result.error ?? "Could not withdraw this listing."));
            });
          }}
          className={SHOP_WARNING_ACTION_CLASS}
        >
          Back to draft
        </button>
      )}

      {/* Edit link hidden while review owns the current draft state. */}
      {status !== "PENDING_REVIEW" && (
        <a
          href={`/dashboard/listings/${listingId}/edit`}
          className={`${SHOP_ACTION_CLASS} group gap-1`}
        >
          Edit
          <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </a>
      )}

      {/* Delete — all statuses except PENDING_REVIEW. Kept last and pushed apart
          (ml-auto + pl-2) so it is not a near-miss tap from the other actions. */}
      {status !== "PENDING_REVIEW" && (
        <div className="ml-auto flex pl-2">
          <button
            disabled={isPending}
            onClick={() => {
              if (!window.confirm(`Delete “${listingTitle}”? This action is permanent. Saved listings and back-in-stock subscriptions will be removed. Listings required for order, review, or conversation history will be retained only as an archived record.`)) return;
              runAction(async () => {
                const result = await deleteListingAction(listingId);
                showToast(
                  result.ok
                    ? result.outcome === "archived"
                      ? "Deleted from your shop; buyer history was retained."
                      : "Deleted."
                    : (result.error ?? "Could not delete this listing."),
                );
              });
            }}
            className={SHOP_DANGER_ACTION_CLASS}
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );
}
