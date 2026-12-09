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
  const [confirming, setConfirming] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<{ refundAmountCents: number } | null>(null);
  const refundProcessing = refundState === "PROCESSING" || refundState === "AMBIGUOUS";
  const refundAmbiguous = refundState === "AMBIGUOUS";

  if (providerRefundPending && !result) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="font-semibold">Refund processing</div>
        <div className="mt-1">
          Stripe has not confirmed this refund yet. It is not final, and no additional refund is needed.
        </div>
      </div>
    );
  }

  if (refundProcessing && !result) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="font-semibold">{refundAmbiguous ? "Refund needs review" : "Refund processing"}</div>
        <div className="mt-1">
          {refundAmbiguous
            ? "Stripe refund status is unclear. Staff must reconcile this order before another refund is attempted."
            : "Stripe is processing this refund. If it stopped partway, you can try it again; Grainline only sends it once."}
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

  if (refundState === "RECORDED" && !result) {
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
      if (!res.ok) {
        const message =
          (typeof data?.error === "string" && data.error) ||
          (typeof data?.message === "string" && data.message) ||
          `Refund failed (${res.status})`;
        // A refusal can leave the order on a staff hold; reload the page so
        // it stops offering labels and shipping that would now be refused.
        router.refresh();
        throw new Error(message);
      }
      setResult({ refundAmountCents: (data as Record<string, number>).refundAmountCents });
      setConfirming(false);
      // The rest of the order page (payment badge, receipt, label and shipping
      // controls) still shows the unrefunded order until it reloads.
      router.refresh();
    } catch (caught) {
      setError((caught as Error).message || "Something went wrong. Please try again.");
    } finally {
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
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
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
