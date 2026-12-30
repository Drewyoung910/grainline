export type OrderPaymentPresentationState =
  | "UNPAID"
  | "PAID"
  | "REFUND_PROCESSING"
  | "PARTIALLY_REFUNDED"
  | "FULLY_REFUNDED";

const FINAL_REFUND_STATUSES = new Set(["succeeded"]);

export function isFinalRefundStatus(status: string | null | undefined) {
  return FINAL_REFUND_STATUSES.has((status ?? "").toLowerCase());
}

export function orderPaymentPresentationState(input: {
  paid: boolean;
  orderTotalCents: number;
  refundAmountCents: number | null | undefined;
  refundRecorded: boolean;
  // Missing row (undefined) allows the legacy local record. A provider
  // row with no status (null) is still unconfirmed.
  providerRefundStatus?: string | null;
}): OrderPaymentPresentationState {
  if (!input.paid) return "UNPAID";

  const refundAmountCents = input.refundAmountCents ?? 0;
  const refundFinal = input.providerRefundStatus === undefined
    ? input.refundRecorded
    : isFinalRefundStatus(input.providerRefundStatus);
  const hasRefundSignal = input.refundRecorded
    || input.providerRefundStatus !== undefined
    || refundAmountCents > 0;

  if (!hasRefundSignal) return "PAID";
  if (!refundFinal) return "REFUND_PROCESSING";
  if (refundAmountCents > 0 && refundAmountCents >= input.orderTotalCents) {
    return "FULLY_REFUNDED";
  }
  return "PARTIALLY_REFUNDED";
}

// The order can contain a cumulative total but the participant RPC returns
// just one event. Its status cannot confirm an unrelated amount or currency.
export function orderRefundPresentation(input: {
  paid: boolean;
  orderTotalCents: number;
  currency: string;
  claimPending?: boolean;
  recordedCents: number | null | undefined;
  refundRecorded: boolean;
  outcome: Readonly<{
    amountCents: number | null;
    status: string | null;
    currency: string;
    evidence?: "FULL" | "PARTIAL" | "PENDING" | "REVIEW";
    observedSavedCents?: number | null;
  }> | null | undefined;
  fulfillmentStatus: string | null | undefined;
}) {
  const { outcome, recordedCents, orderTotalCents } = input;
  const amount = recordedCents ?? outcome?.amountCents ?? null;
  // The selected receipt is never a cumulative total. Use the scoped reader's
  // comparison only while this page still agrees with its saved amount.
  const verified = outcome?.evidence === "FULL" || outcome?.evidence === "PARTIAL";
  const pending = outcome?.evidence === "PENDING";
  const conflict = outcome != null && (
    outcome.evidence === "REVIEW"
    || (outcome.evidence != null && outcome.observedSavedCents !== recordedCents)
    || (verified && (outcome.status !== "succeeded" || !recordedCents || recordedCents > orderTotalCents
      || (outcome.evidence === "FULL") !== (recordedCents === orderTotalCents)))
    || ["needs_review", "failed", "canceled", "cancelled"].includes(outcome.status?.toLowerCase() ?? "")
    || outcome.currency !== input.currency.toLowerCase()
    || outcome.amountCents == null || outcome.amountCents <= 0
    || outcome.amountCents > orderTotalCents
    || (!verified && !pending && outcome.amountCents !== amount)
  );
  const paymentState = input.paid && (input.claimPending || pending) ? "REFUND_PROCESSING" : orderPaymentPresentationState({
    paid: input.paid,
    orderTotalCents,
    refundRecorded: input.refundRecorded,
    refundAmountCents: amount,
    providerRefundStatus: outcome == null ? undefined : conflict ? null : outcome.status ?? null,
  });
  return {
    paymentState,
    // The participant read reports a successful event without tying it to the open claim.
    reportedWhilePending: input.paid && input.claimPending === true && !conflict && isFinalRefundStatus(outcome?.status),
    // A mismatched event cannot supply a display amount in the order currency.
    refundCents: conflict ? recordedCents ?? null : amount,
    // A pending refund can coexist with a different successful receipt.
    // Keep the saved total for holds, but only label a matching amount as pending.
    showRefundAmount: !conflict && (!pending || (outcome.status === "pending" && outcome.amountCents === amount)),
    conflict,
    // Preserve tracking and delivery history once fulfillment has started.
    refundHold: paymentState === "REFUND_PROCESSING"
      && (input.claimPending || pending || conflict || (orderTotalCents > 0 && (amount ?? 0) >= orderTotalCents))
      && ((input.fulfillmentStatus ?? "PENDING") === "PENDING" || input.fulfillmentStatus === "READY_FOR_PICKUP"),
  };
}

export function orderPaymentPresentationLabel(
  state: OrderPaymentPresentationState,
  conflict = false,
  outcome?: Readonly<{ status: string | null }> | null,
  processingLabel: "Refund processing" | "Refund pending" = "Refund processing",
) {
  if (conflict && state === "REFUND_PROCESSING") return "Refund needs review";
  switch (state) {
    case "UNPAID": return "Unpaid";
    case "PAID": return "Paid";
    case "REFUND_PROCESSING":
      // A charge event can supply “refunded” when the individual status is absent.
      // Keep the existing hold without claiming the provider is still processing.
      return outcome && outcome.status?.toLowerCase() !== "pending" && !isFinalRefundStatus(outcome.status)
        ? "Refund status unconfirmed" : processingLabel;
    case "PARTIALLY_REFUNDED": return "Partially refunded";
    case "FULLY_REFUNDED": return "Fully refunded";
  }
}

export function suppressActiveFulfillmentForPaymentState(
  state: OrderPaymentPresentationState,
  fulfillmentStatus: string | null | undefined,
) {
  return state === "FULLY_REFUNDED"
    && fulfillmentStatus !== "DELIVERED"
    && fulfillmentStatus !== "PICKED_UP";
}
