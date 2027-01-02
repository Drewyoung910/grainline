// src/components/CaseResolutionPanel.tsx
"use client";
import type { StaffReviewHref } from "@/lib/staffReviewNavigation";
import { useCaseThread } from "@/components/CaseThreadActivity";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatCurrencyCents, parseMoneyInputToCents } from "@/lib/money";

export default function CaseResolutionPanel({
  caseId,
  orderId,
  queueHref,
  currency,
  orderTotalCents,
  restorableItems = [],
  canRestoreStock = false,
}: {
  caseId: string;
  orderId: string;
  queueHref: StaffReviewHref;
  currency: string;
  orderTotalCents: number;
  restorableItems?: RestorableCaseRefundItem[];
  canRestoreStock?: boolean;
}) {
  const router = useRouter();
  const { activity, change, hint } = useCaseThread();
  const [loading, setLoading] = useState(false);
  const blocked = loading || activity !== "idle";
  const [error, setError] = useState<string | null>(null);
  const [showPartial, setShowPartial] = useState(false);
  const [partialAmount, setPartialAmount] = useState("");
  const [restoreQuantities, setRestoreQuantities] = useState<Record<string, string>>({});

  type RestoreStockRequest = Array<{ listingId: string; quantity: number }>;

  async function resolve(
    resolution: "REFUND_FULL" | "REFUND_PARTIAL" | "DISMISSED",
    refundAmountCents?: number,
    restoreStock?: RestoreStockRequest,
  ) {
    let confirmation: string;
    if (resolution === "REFUND_FULL") {
      confirmation = `Issue a full refund of ${formatCurrencyCents(orderTotalCents, currency)} and resolve this case? Stripe refunds cannot be undone.`;
    } else if (resolution === "REFUND_PARTIAL") {
      if (refundAmountCents == null) {
        setError("Enter a valid refund amount.");
        return;
      }
      confirmation = `Issue a ${formatCurrencyCents(refundAmountCents, currency)} partial refund and resolve this case? Stripe refunds cannot be undone.`;
    } else {
      confirmation = "Dismiss this case in the seller's favor without a refund? This resolves the case.";
    }
    if (!change(["idle"], "decision")) return;
    if (!window.confirm(confirmation)) {
      change(["decision"], "idle");
      return;
    }

    setLoading(true);
    setError(null);
    const unconfirmed = resolution === "DISMISSED"
      ? "We couldn’t confirm the dismissal. Check the Case status before trying again."
      : "We couldn’t confirm the refund. Check the order and Case status before trying again.";
    try {
      const body: Record<string, unknown> = { resolution };
      if (refundAmountCents != null) body.refundAmountCents = refundAmountCents;
      if (restoreStock && restoreStock.length > 0) body.restoreStock = restoreStock;
      const res = await fetch(`/api/cases/${caseId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      const result = JSON.parse(text);
      if (!res.ok) {
        const message = result?.error;
        setError(typeof message === "string" && message.trim() && message !== "Server error"
          ? message
          : unconfirmed);
        return;
      }
      if (
        res.status !== 200 || result?.ok !== true || result.caseId !== caseId
        || result.orderId !== orderId || result.resolution !== resolution
      ) {
        setError(unconfirmed);
        return;
      }
      router.push(queueHref);
    } catch {
      setError(unconfirmed);
    } finally {
      change(["decision"], "idle");
      setLoading(false);
    }
  }

  function handlePartialSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseMoneyInputToCents(partialAmount);
    if (cents === null || cents <= 0) {
      setError("Enter a valid refund amount.");
      return;
    }
    if (cents > orderTotalCents) {
      setError(`Partial refunds cannot exceed the order total of ${formatCurrencyCents(orderTotalCents, currency)}.`);
      return;
    }

    const restoreStock: RestoreStockRequest = [];
    if (canRestoreStock) {
      for (const item of restorableItems) {
        const quantity = parseRestoreQuantity(restoreQuantities[item.listingId] ?? "");
        if (quantity === null) {
          setError("Restore quantities must be whole numbers.");
          return;
        }
        const limit = restoreLimit(item);
        if (quantity > limit) {
          setError(`You can request up to ${limit} units for ${item.title}.`);
          return;
        }
        if (quantity > 0) restoreStock.push({ listingId: item.listingId, quantity });
      }
    }

    if (restoreStock.length > 50) {
      setError("Choose at most 50 listings for inventory restoration.");
      return;
    }
    resolve("REFUND_PARTIAL", cents, restoreStock);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => resolve("REFUND_FULL")}
          disabled={blocked}
          className="btn btn-danger btn-sm"
        >
          Full Refund
        </button>
        <button
          onClick={() => setShowPartial((v) => !v)}
          disabled={blocked}
          className="btn btn-warning btn-sm"
        >
          Partial Refund
        </button>
        <button
          onClick={() => resolve("DISMISSED")}
          disabled={blocked}
          className="btn btn-success btn-sm"
        >
          Dismiss in Seller&apos;s Favor
        </button>
      </div>

      {hint && <p role="status" className="text-sm text-neutral-700">{hint}</p>}
      {showPartial && (
        <form onSubmit={handlePartialSubmit} className="space-y-3">
          <div className="flex items-center gap-2">
            <label htmlFor="case-partial-refund-amount" className="text-sm text-neutral-600">
              Refund amount ({currency.toUpperCase()} $)
            </label>
            <input
              id="case-partial-refund-amount"
              type="text"
              inputMode="decimal"
              pattern={"\\d+(\\.\\d{1,2})?|\\.\\d{1,2}"}
              placeholder="0.00"
              value={partialAmount}
              onChange={(e) => {
                setPartialAmount(e.target.value);
                setError(null);
              }}
              className="w-28 rounded-md border border-neutral-200 px-2 py-1 text-sm"
              disabled={blocked}
            />
          </div>

          {canRestoreStock && restorableItems.length > 0 && (
            <div className="rounded-md border border-neutral-200 bg-[#F7F5F0] p-3 text-sm">
              <div className="font-medium text-neutral-800">Restore inventory (optional)</div>
              <p className="mt-1 text-xs text-neutral-500">
                The maximum is a request limit. This form can’t confirm how many units came out
                of stock. Request only units you know were deducted and the buyer won’t receive.
                If unsure, ask the maker to check their stock.
              </p>
              <p className="mt-1 text-xs font-medium text-amber-900">
                Once the refund is final, a request to return any item to stock blocks shipping
                and pickup updates for the entire order. For a new refund, leave the quantities
                blank if the maker still needs to send or hand over other items.
              </p>
              <div className="mt-3 space-y-2">
                {restorableItems.map((item) => (
                  <label key={item.listingId} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 flex-1 truncate text-neutral-700">
                      {item.title}
                      <span className="ml-1 text-xs text-neutral-500">(max {restoreLimit(item)})</span>
                    </span>
                    <input
                      type="number"
                      aria-label={`Quantity of ${item.title} to restore`}
                      inputMode="numeric"
                      min={0}
                      max={restoreLimit(item)}
                      step={1}
                      value={restoreQuantities[item.listingId] ?? ""}
                      onChange={(e) => {
                        setRestoreQuantities((current) => ({
                          ...current,
                          [item.listingId]: e.target.value,
                        }));
                        setError(null);
                      }}
                      placeholder="0"
                      className="w-20 rounded-md border border-neutral-200 bg-white px-2 py-1 text-sm"
                      disabled={blocked}
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={blocked}
            className="btn btn-warning-solid btn-sm"
          >
            {loading ? "Processing…" : "Issue partial refund"}
          </button>
        </form>
      )}

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

type RestorableCaseRefundItem = {
  listingId: string;
  title: string;
  quantity: number;
};

// Keep the request within CaseResolveSchema even when several options share a listing.
function restoreLimit(item: RestorableCaseRefundItem) {
  return Math.min(item.quantity, 99);
}

function parseRestoreQuantity(value: string) {
  if (!value.trim()) return 0;
  const quantity = Number(value);
  if (!Number.isInteger(quantity) || quantity < 0) return null;
  return quantity;
}
