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
  // Only order detail can distinguish an unconfirmed claim before a
  // provider event exists. Its amount can be unknown even for a full refund.
  claimPending?: boolean;
  // Missing row (undefined) allows the legacy local record. A provider
  // row with no status (null) is still unconfirmed.
  providerRefundStatus?: string | null;
}): OrderPaymentPresentationState {
  if (!input.paid) return "UNPAID";
  if (input.claimPending) return "REFUND_PROCESSING";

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

export function orderPaymentPresentationLabel(state: OrderPaymentPresentationState, providerStatus?: string | null) {
  switch (state) {
    case "UNPAID": return "Unpaid";
    case "PAID": return "Paid";
    case "REFUND_PROCESSING": return providerStatus === "needs_review" ? "Refund needs review" : "Refund processing";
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

// A review notice can precede the amount or contradict a partial ledger
// entry. Pause preparation and pickup, retaining history for shipped orders.
// An ordinary partial refund without review keeps its existing behavior.
export function refundPausesHandoff(
  state: OrderPaymentPresentationState,
  refundCents: number | null | undefined,
  totalCents: number,
  fulfillmentStatus: string | null | undefined,
  providerStatus: string | null | undefined,
  claimPending = false,
) {
  return state === "REFUND_PROCESSING"
    && (claimPending || providerStatus === "needs_review" || (totalCents > 0 && (refundCents ?? 0) >= totalCents))
    && ((fulfillmentStatus ?? "PENDING") === "PENDING" || fulfillmentStatus === "READY_FOR_PICKUP");
}
