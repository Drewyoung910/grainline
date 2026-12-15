// src/components/SellerRefundPanel.tsx
"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import type { SellerRefundDisplayState } from "@/lib/refundLockState";

type Props = {
  orderId: string;
  currency: string;
  orderTotalCents: number;
  refundState: SellerRefundDisplayState;
  alreadyRefundedCents: number | null;
  providerRefundPending: boolean;
};

function fmtMoney(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

export default function SellerRefundPanel({
  orderId,
  currency,
  orderTotalCents,
  refundState,
  alreadyRefundedCents,
  providerRefundPending,
}: Props) {
  const router = useRouter();
  const submitting = React.useRef(false);
  const [confirming, setConfirming] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<{ refundAmountCents: number; pending: boolean } | null>(null);
  const refundProcessing = refundState === "PROCESSING" || refundState === "AMBIGUOUS";
  const refundAmbiguous = refundState === "AMBIGUOUS";

  if (providerRefundPending || (result?.pending && refundState !== "RECORDED" && !refundAmbiguous)) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="font-semibold">Refund processing</div>
        <div className="mt-1">
          Stripe has not confirmed this refund yet. It is not final, and no additional refund is needed.
        </div>
      </div>
    );
  }

  if (refundAmbiguous || (refundProcessing && !result)) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="font-semibold">{refundAmbiguous ? "Refund needs review" : "Refund processing"}</div>
        <div className="mt-1">
          {refundAmbiguous
            ? "Stripe refund status is unclear. Staff must reconcile this order before another refund is attempted."
            : "This refund hasn’t finished. If it was interrupted, try again here so Grainline can check the existing request."}
        </div>
        {/* After a recoverable failure the server allows the same refund to
            be retried, and refuses it while one is still in flight. */}
        {!refundAmbiguous && (
          <div className="mt-3 space-y-2">
            <button
              type="button"
              onClick={() => void submitFullRefund()}
              disabled={loading}
              aria-busy={loading || undefined}
              className="btn btn-secondary btn-sm"
            >
              {loading ? "Checking…" : "Try the refund again"}
            </button>
            {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
          </div>
        )}
      </div>
    );
  }

  if (refundState === "RECORDED") {
    return (
      <div className="rounded-md border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-900">
        <div className="font-semibold">Refund issued</div>
        {alreadyRefundedCents != null && (
          <div>Amount: {fmtMoney(alreadyRefundedCents, currency)}</div>
        )}
      </div>
    );
  }

  if (result) {
    return (
      <div className="rounded-md border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-900">
        <div className="font-semibold">Refund issued successfully</div>
        <div>Amount refunded: {fmtMoney(result.refundAmountCents, currency)}</div>
      </div>
    );
  }

  async function submitFullRefund() {
    if (submitting.current) return;
    submitting.current = true;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/refund`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "FULL" }),
      });
      let data: Record<string, unknown> | null = null;
      try {
        data = await res.json();
      } catch {
        // Non-JSON response.
      }
      if (!res.ok && typeof data?.error === "string" && data.error) {
        setError(data.error);
        return;
      }
      if (!res.ok || data?.ok !== true || typeof data.refundAmountCents !== "number" ||
          !Number.isSafeInteger(data.refundAmountCents) || data.refundAmountCents <= 0) {
        throw new Error("Unconfirmed refund response");
      }
      setResult({
        refundAmountCents: data.refundAmountCents,
        pending: data.refundPending !== false,
      });
    } catch {
      setError("We couldn’t confirm the refund status. Check the order before trying again. Don’t issue a separate refund.");
    } finally {
      // A lost response can follow a committed refund. Recheck fulfillment
      // controls and the claim before the next interaction.
      setConfirming(false);
      submitting.current = false;
      router.refresh();
      setLoading(false);
    }
  }

  return (
    <div className="card-section space-y-3 p-4">
      <div className="font-medium text-neutral-800">Refund order</div>

      <p className="text-xs text-neutral-600">
        This refunds the entire order through Stripe. Eligible in-stock items are
        returned to inventory automatically before handoff. If you have not shipped it yet,
        do not ship it after refunding. This action cannot be undone.
      </p>

      <p className="text-xs text-neutral-500">
        Partial refunds require Grainline staff review so the remaining items, tax, shipping,
        fulfillment, and inventory stay consistent.
      </p>

      {error && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      {!confirming ? (
        <button
          onClick={() => {
            setConfirming(true);
            setError(null);
          }}
          className="btn btn-secondary btn-sm justify-center"
        >
          Refund in full ({fmtMoney(orderTotalCents, currency)})
        </button>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-neutral-700">
            Refund <span className="font-medium">{fmtMoney(orderTotalCents, currency)}</span> to
            the buyer?
          </p>
          <div className="flex gap-2">
            <button
              onClick={submitFullRefund}
              disabled={loading}
              className="btn btn-danger-solid btn-sm justify-center"
            >
              {loading ? "Processing…" : "Confirm full refund"}
            </button>
            <button
              onClick={() => setConfirming(false)}
              disabled={loading}
              className="btn btn-secondary btn-sm justify-center"
            >
              Go back
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
