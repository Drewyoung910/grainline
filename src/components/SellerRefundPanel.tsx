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
  providerRefundReview?: boolean;
  amountNeedsReview?: boolean;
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
  providerRefundReview,
  amountNeedsReview,
}: Props) {
  const router = useRouter();
  const [confirming, setConfirming] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const inFlight = React.useRef(false);
  const [feedback, setFeedback] = React.useState<"recorded" | "pending" | "unknown" | null>(null);
  const refundProcessing = refundState === "PROCESSING" || refundState === "AMBIGUOUS";
  const refundAmbiguous = refundState === "AMBIGUOUS";

  if (providerRefundReview) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="font-semibold">Refund needs review</div>
        <div className="mt-1">
          Grainline needs to check the payment provider’s records. Don’t issue another refund.
          Contact support with the order number for an update.
        </div>
      </div>
    );
  }

  if (providerRefundPending) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="font-semibold">Refund processing</div>
        <div className="mt-1">
          We haven’t confirmed the final refund amount. Don’t issue another refund. Contact Grainline support if you need an update.
        </div>
      </div>
    );
  }

  if (amountNeedsReview && (refundState === "NONE" || refundState === "PROCESSING")) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="font-semibold">Order total needs review</div>
        <div className="mt-1">
          {refundProcessing ? "A refund may already be in progress. " : ""}
          The total shown was calculated from the items. Contact Grainline support with the order number
          to verify the payment before refunding.
        </div>
      </div>
    );
  }

  if (refundProcessing) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="font-semibold">{refundAmbiguous ? "Refund needs review" : "Refund processing"}</div>
        <div className="mt-1">
          {refundAmbiguous
            ? "Stripe refund status is unclear. Staff must reconcile this order before another refund is attempted."
            : "The refund is awaiting confirmation. If the request was interrupted, you can retry the existing attempt."}
        </div>
        {!refundAmbiguous && (feedback ? statusNotice() : (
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
        ))}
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

  // Only the refreshed order can display a completed refund. Local state
  // survives router.refresh(), so never let a response override a staff hold.
  if (feedback) return statusNotice();

  function statusNotice() {
    return (
      <div role="status" className="card-section space-y-3 p-4 text-sm">
        <p>{feedback === "unknown"
          ? "We couldn’t confirm the result. Check the order before trying again."
          : feedback === "pending"
            ? "Refund submitted. We’re waiting for confirmation."
            : "Refund recorded. Updating this order…"}</p>
        <p>Wait for confirmation before shipping or handing over the order.</p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.location.reload()}>
          Check refund status
        </button>
      </div>
    );
  }

  async function submitFullRefund() {
    if (inFlight.current || feedback) return;
    inFlight.current = true;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/refund`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "FULL",
          intent: refundState === "PROCESSING" ? "RETRY" : "START",
          amountCents: orderTotalCents,
          currency: currency.toLowerCase(),
        }),
      });
      const data = await res.json();
      if (res.ok && data?.ok === true && data.orderId === orderId
          && data.refundAmountCents === orderTotalCents && data.currency === currency.toLowerCase()
          && typeof data.refundFinal === "boolean") {
        setFeedback(data.refundFinal ? "recorded" : "pending");
      } else if (!res.ok && res.status < 500 && typeof data?.error === "string" && data.error) {
        setError(data.error);
      } else {
        setFeedback("unknown");
      }
    } catch {
      setFeedback("unknown");
    } finally {
      inFlight.current = false;
      setConfirming(false);
      setLoading(false);
      router.refresh();
    }
  }

  return (
    <div className="card-section space-y-3 p-4">
      <div className="font-medium text-neutral-800">Refund order</div>

      <p className="text-xs text-neutral-600">
        This refunds the entire order through Stripe. Before handoff, stock returns
        automatically only for items recorded as in stock at purchase and still listed
        as in stock. Check inventory after refunding older orders. Do not ship
        refunded items. This action cannot be undone.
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
