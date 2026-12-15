import { fulfillmentStatusLabel } from "./fulfillmentLabels.ts";
import type { BuyerOrderSummaryRow } from "./orderParticipantReadState.ts";
import type { SellerRefundDisplayState } from "./refundLockState.ts";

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
  // Participant screens can see a claim before the first
  // provider event. Its amount can be unknown even for a full refund.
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

type ParticipantPayment = {
  currency: string;
  paidAt: Date | null;
  sellerRefundState: SellerRefundDisplayState | null;
  sellerRefundAmountCents: number | null;
  reviewNeeded: boolean;
  fulfillmentStatus?: string;
};
export type RefundOutcome = { amountCents: number | null; currency: string; status: string | null };

// Participant display only. Never infer a completed refund from a claim,
// a contradictory amount, or a provider success with no usable amount.
export function participantPaymentPresentation(
  order: ParticipantPayment,
  total: number | null,
  refund?: RefundOutcome | null,
) {
  const active = order.fulfillmentStatus === "PENDING" || order.fulfillmentStatus === "READY_FOR_PICKUP";
  const unavailable = active && order.sellerRefundState === null;
  const local = unavailable ? null : order.sellerRefundAmountCents;
  const amount = refund ? refund.amountCents : local;
  const claimPending = order.sellerRefundState === "PROCESSING";
  const recorded = order.sellerRefundState === "RECORDED" || local != null;
  const differingAmounts = local != null && amount != null && local !== amount;
  // The charge itself must be confirmed before a refund can be credited.
  // Preserve UNPAID for action guards, but surface the conflict for review.
  const paymentMissing = !order.paidAt && (refund != null || recorded || claimPending);
  const mismatch = paymentMissing || order.sellerRefundState === "AMBIGUOUS"
    || (refund != null && refund.currency !== order.currency)
    || (amount != null && (total == null || !Number.isSafeInteger(amount) || amount <= 0 || amount > total))
    || (isFinalRefundStatus(refund?.status) && (amount == null || differingAmounts))
    || (!refund && recorded && amount == null);
  const providerStatus = mismatch ? "needs_review" : refund?.status;
  const paymentState = orderPaymentPresentationState({
    paid: order.paidAt != null,
    orderTotalCents: total ?? 0,
    refundAmountCents: amount,
    refundRecorded: recorded,
    claimPending,
    providerRefundStatus: providerStatus,
  });
  const settled = suppressActiveFulfillmentForPaymentState(paymentState, order.fulfillmentStatus);
  // A non-final event can be just one part of a larger refund. Do not
  // publish either amount or reopen work based on the smaller amount.
  const refundHold = refundPausesHandoff(
    paymentState, amount, total ?? 0, order.fulfillmentStatus, providerStatus,
    claimPending || amount == null || differingAmounts,
  );
  // A general review is a reason to avoid promising a handoff. It is
  // not itself a refund or a prohibition on confirming actual receipt.
  const onHold = active && !settled && (unavailable || order.reviewNeeded || refundHold);
  let paymentLabel: string = orderPaymentPresentationLabel(paymentState, providerStatus);
  if (paymentState === "UNPAID" && mismatch) paymentLabel = orderPaymentPresentationLabel("REFUND_PROCESSING", providerStatus);
  else if (unavailable) paymentLabel = "Check order details";
  else if (order.reviewNeeded && (paymentState === "PAID" || (onHold && paymentState === "PARTIALLY_REFUNDED"))) {
    paymentLabel = "Order under review";
  }
  return {
    paymentState, paymentLabel, providerStatus, onHold, refundHold, settled,
    awaitingHandoff: active,
    // A full refund can stop new work. It cannot undo a shipment.
    closesHandoff: settled && active,
    // An earlier partial event does not price a new, unresolved claim.
    refundAmountCents: mismatch || differingAmounts || unavailable || claimPending ? null : amount,
  };
}

// Compact order rows omit routine payment confirmation. Keep exceptions
// visible even when no amount is safe to show next to the original total.
export function summaryPaymentNotice(payment: ReturnType<typeof participantPaymentPresentation>, badge: string) {
  return payment.paymentLabel === badge || payment.paymentLabel === orderPaymentPresentationLabel("PAID")
    ? null : payment.paymentLabel;
}

export function buyerSummaryPresentation(
  order: BuyerOrderSummaryRow, total: number | null, refund?: RefundOutcome | null,
) {
  const payment = participantPaymentPresentation(order, total, refund);
  const hold = payment.awaitingHandoff && !payment.settled ? order.handoffHold : null;
  const onHold = payment.onHold || !!hold || (payment.awaitingHandoff && !order.paidAt);
  let badge = onHold || payment.closesHandoff
    ? payment.paymentLabel
    : fulfillmentStatusLabel(order.fulfillmentStatus, { audience: "buyer" });
  if (hold && !payment.refundHold && order.paidAt) {
    badge = hold === "CASE" ? "Open case" : hold === "UNKNOWN" ? "Check order details" : "On hold";
  }
  return { ...payment, onHold, badge, paymentNotice: summaryPaymentNotice(payment, badge) };
}
