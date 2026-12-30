// src/components/SellerRefundPanel.tsx
"use client";

import { useSellerOrderActions } from "@/components/SellerOrderActions";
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
  const actions = useSellerOrderActions();
  const [feedback, setFeedback] = React.useState<"recorded" | "pending" | "unknown" | { error: string } | null>(null);
  const refundProcessing = refundState === "PROCESSING" || refundState === "AMBIGUOUS";
  const refundAmbiguous = refundState === "AMBIGUOUS";

  if (providerRefundPending) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="font-semibold">Refund confirmation pending</div>
        <div className="mt-1">
          Check with support before trying another refund.
        </div>
      </div>
    );
  }

  if (refundState === "PROCESSING" && feedback) return statusNotice();

  if (refundProcessing) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="font-semibold">{refundAmbiguous ? "Refund needs review" : "Refund processing"}</div>
        <div className="mt-1">
          {refundAmbiguous
            ? "Stripe refund status is unclear. Staff must reconcile this order before another refund is attempted."
            : `If you started a full refund of ${fmtMoney(orderTotalCents, currency)} and the request was interrupted, you can retry it. If staff started the refund, wait for their update.`}
        </div>
        {!refundAmbiguous && (
          <div className="mt-3 space-y-2">
            <button
              type="button"
              onClick={() => void submitFullRefund()}
              disabled={actions.busy}
              aria-busy={loading || undefined}
              className="btn btn-secondary btn-sm"
            >
              {loading ? "Checking…" : "Try the refund again"}
            </button>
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
        <p className="mt-1">
          The refund amount doesn’t show which items went back into stock.
          Check each listing before adjusting its quantity.
        </p>
      </div>
    );
  }

  // Only the refreshed order can display a completed refund. Local state
  // survives router.refresh(), so never let a response override a staff hold.
  if (feedback) return statusNotice();

  function statusNotice() {
    return (
      <div role="status" className="card-section space-y-3 p-4 text-sm">
        {feedback && typeof feedback === "object" ? (
          <p role="alert">{feedback.error}</p>
        ) : (
          <p>{feedback === "unknown"
            ? "We couldn’t confirm the result. Check the order before trying again."
            : feedback === "pending"
              ? "Refund submitted. We’re waiting for confirmation."
              : "Refund recorded. Updating this order…"}</p>
        )}
        <p>Wait for confirmation before shipping or handing over the order.</p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.location.reload()}>
          Check refund status
        </button>
      </div>
    );
  }

  async function submitFullRefund() {
    // One submission per loaded order. A dropped response can still mean money moved.
    if (!actions.begin()) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/orders/${orderId}/refund`, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout?.(75_000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: refundState === "PROCESSING" ? "RETRY" : "CONFIRM_FULL",
          expectedAmountCents: orderTotalCents,
          currency: currency.toLowerCase(),
        }),
      });
      const data = await res.json();
      if (res.status === 200 && data?.ok === true && data.orderId === orderId
          && data.refundAmountCents === orderTotalCents && data.currency === currency.toLowerCase()
          && typeof data.refundPending === "boolean") {
        setFeedback(data.refundPending ? "pending" : "recorded");
      } else if (!res.ok && res.status < 500 && typeof data?.error === "string" && data.error) {
        // A conflict can mean staff now own the refund. A delayed or failed
        // refresh must not leave a second submission beside that warning.
        setFeedback({ error: data.error });
      } else {
        setFeedback("unknown");
      }
    } catch {
      setFeedback("unknown");
    } finally {
      setConfirming(false);
      setLoading(false);
      router.refresh();
    }
  }

  return (
    <div className="card-section space-y-3 p-4">
      <div className="font-medium text-neutral-800">Refund order</div>

      <p className="text-xs text-neutral-600">
        This refunds the entire order through Stripe and cannot be undone.
        Do not ship or hand over the order after refunding it.
        Some items may go back into stock automatically. Check each listing before adjusting its quantity.
      </p>

      <p className="text-xs text-neutral-500">
        Partial refunds require Grainline staff review so the remaining items, tax, shipping,
        fulfillment, and inventory stay consistent.
      </p>

      {!confirming ? (
        <button
          type="button"
          disabled={actions.busy}
          onClick={() => setConfirming(true)}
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
              type="button"
              onClick={submitFullRefund}
              disabled={actions.busy}
              className="btn btn-danger-solid btn-sm justify-center"
            >
              {loading ? "Processing…" : "Confirm full refund"}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              disabled={actions.busy}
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
