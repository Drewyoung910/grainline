import { formatCurrencyCents } from "./money.ts";

export type CaseResolutionKind = "REFUND_FULL" | "REFUND_PARTIAL" | "DISMISSED";

function formatCaseRefundAmount(cents: number | null | undefined, currency: string | null | undefined) {
  return formatCurrencyCents(cents ?? 0, currency);
}

function hasPositiveRefundAmount(cents: number | null | undefined) {
  return typeof cents === "number" && Number.isFinite(cents) && cents > 0;
}

export function caseResolutionCopy(
  resolution: CaseResolutionKind | string,
  refundAmountCents?: number | null,
  currency?: string | null,
) {
  if (resolution === "REFUND_FULL") {
    return {
      notificationTitle: "Full refund approved",
      body: "A full refund was approved for your case.",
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
        ? `A partial refund of ${amount} was approved for your case.`
        : "A partial refund was approved for your case.",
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
    return "Grainline approved a full refund for the buyer. Check the order for payment status.";
  }

  if (resolution === "REFUND_PARTIAL") {
    const amount = hasPositiveRefundAmount(refundAmountCents)
      ? formatCaseRefundAmount(refundAmountCents, currency)
      : null;
    return amount
      ? `Grainline approved a partial refund of ${amount} for the buyer. Check the order for payment status.`
      : "Grainline approved a partial refund for the buyer. Check the order for payment status.";
  }

  return "Grainline reviewed this case and dismissed it.";
}
