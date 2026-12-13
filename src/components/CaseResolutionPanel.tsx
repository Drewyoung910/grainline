// src/components/CaseResolutionPanel.tsx
"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatCurrencyCents, parseMoneyInputToCents } from "@/lib/money";

export default function CaseResolutionPanel({
  caseId,
  currency,
  orderTotalCents,
  refundMode,
  restorableItems = [],
  canRestoreStock = false,
}: {
  caseId: string;
  currency: string;
  orderTotalCents: number;
  refundMode: "normal" | "blocked" | "existing";
  restorableItems?: RestorableCaseRefundItem[];
  canRestoreStock?: boolean;
}) {
  const router = useRouter();
  const existingOnly = refundMode === "existing";
  const [loading, setLoading] = useState(false);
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
    if (resolution !== "DISMISSED" && refundMode === "blocked") return;
    if (resolution !== "DISMISSED" && existingOnly) {
      confirmation = "Check the original refund? A match records the refund. If the amounts have been reconciled, this may close the case and apply the original stock decision. No new refund will be issued.";
    } else if (resolution === "REFUND_FULL") {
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
    if (!window.confirm(confirmation)) return;

    setLoading(true);
    setError(null);
    try {
      const command = existingOnly && resolution !== "DISMISSED"
        ? resolution === "REFUND_FULL" ? "CHECK_FULL" : "CHECK_PARTIAL"
        : resolution;
      const body: Record<string, unknown> = { resolution: command };
      if (refundAmountCents != null) body.refundAmountCents = refundAmountCents;
      if (restoreStock && restoreStock.length > 0) body.restoreStock = restoreStock;
      const res = await fetch(`/api/cases/${caseId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let data: { error?: string } = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = {};
      }
      if (!res.ok) {
        setError(data.error ?? "Failed to resolve case");
        return;
      }
      router.push("/admin/cases");
    } catch {
      setError("Network error. Check your connection and try again.");
    } finally {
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
    if (existingOnly) {
      resolve("REFUND_PARTIAL", cents);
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
        if (quantity > item.quantity) {
          setError(`You can restore up to ${item.quantity} for ${item.title}.`);
          return;
        }
        if (quantity > 0) restoreStock.push({ listingId: item.listingId, quantity });
      }
    }

    resolve("REFUND_PARTIAL", cents, restoreStock);
  }

  return (
    <div className="space-y-3">
      {existingOnly && (
        <p className="text-sm">Choose the original refund type. A match records the refund. The case stays open while the amounts disagree.</p>
      )}
      <div className="flex flex-wrap gap-2">
        {refundMode !== "blocked" && (
          <>
            <button
              onClick={() => resolve("REFUND_FULL")}
              disabled={loading}
              className="btn btn-danger btn-sm"
            >
              {existingOnly ? "Check existing full refund" : "Full Refund"}
            </button>
            <button
              onClick={() => setShowPartial((v) => !v)}
              disabled={loading}
              className="btn btn-warning btn-sm"
            >
              {existingOnly ? "Check existing partial refund" : "Partial Refund"}
            </button>
          </>
        )}
        <button
          onClick={() => resolve("DISMISSED")}
          disabled={loading}
          className="btn btn-success btn-sm"
        >
          Dismiss in Seller&apos;s Favor
        </button>
      </div>

      {showPartial && refundMode !== "blocked" && (
        <form onSubmit={handlePartialSubmit} className="space-y-3">
          <div className="flex items-center gap-2">
            <label htmlFor="case-partial-refund-amount" className="text-sm text-neutral-600">
              {existingOnly ? "Original refund amount" : "Refund amount"} ({currency.toUpperCase()} $)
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
              disabled={loading}
            />
          </div>

          {!existingOnly && canRestoreStock && restorableItems.length > 0 && (
            <div className="rounded-md border border-neutral-200 bg-[#F7F5F0] p-3 text-sm">
              <div className="font-medium text-neutral-800">Restore inventory (optional)</div>
              <p className="mt-1 text-xs text-neutral-500">
                Use only when the buyer is no longer receiving these in-stock items.
              </p>
              <div className="mt-3 space-y-2">
                {restorableItems.map((item) => (
                  <label key={item.listingId} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 flex-1 truncate text-neutral-700">
                      {item.title}
                      <span className="ml-1 text-xs text-neutral-500">(max {item.quantity})</span>
                    </span>
                    <input
                      type="number"
                      aria-label={`Quantity of ${item.title} to restore`}
                      inputMode="numeric"
                      min={0}
                      max={item.quantity}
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
                      disabled={loading}
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="btn btn-warning-solid btn-sm"
          >
            {loading ? "Processing…" : existingOnly ? "Check partial refund" : "Issue partial refund"}
          </button>
        </form>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

type RestorableCaseRefundItem = {
  listingId: string;
  title: string;
  quantity: number;
};

function parseRestoreQuantity(value: string) {
  if (!value.trim()) return 0;
  const quantity = Number(value);
  if (!Number.isInteger(quantity) || quantity < 0) return null;
  return quantity;
}
