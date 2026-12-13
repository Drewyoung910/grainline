import { formatCurrencyCents } from "./money.ts";

export type CaseResolutionKind = "REFUND_FULL" | "REFUND_PARTIAL" | "DISMISSED";

function formatCaseRefundAmount(cents: number | null | undefined, currency: string | null | undefined) {
  return formatCurrencyCents(cents ?? 0, currency);
}

function hasPositiveRefundAmount(cents: number | null | undefined) {
  return typeof cents === "number" && Number.isFinite(cents) && cents > 0;
}

// The finalized decision can replay without a provider status. The order
// detail is the place to check whether payment has actually completed.
export function caseResolutionCopy(
  resolution: CaseResolutionKind | string,
  refundAmountCents?: number | null,
  currency?: string | null,
) {
  if (resolution === "REFUND_FULL") {
    return {
      notificationTitle: "Full refund approved",
      body: "Grainline approved a full refund. Check your order for the payment status.",
      emailSubject: "Full refund approved for your case",
      emailHeading: "Full Refund Approved",
      refunding: true,
    };
  }

  if (resolution === "REFUND_PARTIAL") {
    const amount = hasPositiveRefundAmount(refundAmountCents)
      ? formatCaseRefundAmount(refundAmountCents, currency)
      : null;
    return {
      notificationTitle: "Partial refund approved",
      body: amount
        ? `Grainline approved a partial refund of ${amount}. Check your order for the payment status.`
        : "Grainline approved a partial refund. Check your order for the payment status.",
      emailSubject: "Partial refund approved for your case",
      emailHeading: "Partial Refund Approved",
      refunding: true,
    };
  }

  return {
    notificationTitle: "Case dismissed",
    body: "The case has been reviewed and dismissed.",
    emailSubject: "Your case was dismissed",
    emailHeading: "Case Dismissed",
    refunding: false,
  };
}

export function caseResolutionSellerMessage(
  resolution: CaseResolutionKind | string,
  refundAmountCents?: number | null,
  currency?: string | null,
) {
  if (resolution === "REFUND_FULL") {
    return "Grainline approved a full refund for the buyer.";
  }

  if (resolution === "REFUND_PARTIAL") {
    const amount = hasPositiveRefundAmount(refundAmountCents)
      ? formatCaseRefundAmount(refundAmountCents, currency)
      : null;
    return amount
      ? `Grainline approved a partial refund of ${amount} for the buyer.`
      : "Grainline approved a partial refund for the buyer.";
  }

  return "Grainline reviewed this case and dismissed it.";
}
