import { isTextWithinCodePointRange } from "./textLength.ts";
import { safeProviderShippingCents } from "./shippingQuoteState.ts";

export type ShippoRateEvidence = {
  object_id?: string | null;
  amount?: number | string | null;
  currency?: string | null;
  provider?: string | null;
  test?: boolean | null;
};

type ExpectedRate = { rateObjectId: string; amountCents: number; currency: string };

// A reference identifies a rate. Never follow a provider-supplied URL.
export function matchesShippoRateId(value: unknown, id: string): boolean {
  if (typeof id !== "string" || !/^[A-Za-z0-9._:-]{1,255}$/.test(id) || id === "." || id === "..") return false;
  if (typeof value === "string") {
    if (value === id) return true;
    const path = `/rates/${id}`;
    const url = `https://api.goshippo.com${path}`;
    return value === path || value === `${path}/` || value === url || value === `${url}/`;
  }
  return !!value && typeof value === "object" && "object_id" in value && value.object_id === id;
}

type LabelPurchase = ExpectedRate & {
  orderId: string;
  claimId: string;
  claimGeneration: number;
  transactionId: string;
};

// Compare the persisted purchase before reserving mail or deducting postage.
// Recovery also uses this on a fresh read after the provider round trip.
export function matchesRecordedLabel(
  recorded: LabelPurchase,
  expected: { [K in keyof LabelPurchase]?: LabelPurchase[K] | null },
): boolean {
  return recorded.orderId === expected.orderId
    && recorded.claimId === expected.claimId
    && recorded.claimGeneration === expected.claimGeneration
    && recorded.transactionId === expected.transactionId
    && recorded.rateObjectId === expected.rateObjectId
    && recorded.amountCents === expected.amountCents
    && recorded.currency === expected.currency;
}

// Both the immediate purchase and a later recovery write this same field.
export function providerTrackingNumber(value: unknown): string | null {
  if (value == null) return null;
  if (!isTextWithinCodePointRange(value, 0, 100) || !value.isWellFormed() || value.includes("\0")) {
    throw new TypeError("Shippo tracking number is invalid");
  }
  return value.trim() || null;
}

// Only an identified, claim-bound rejection can safely unlock another purchase.
// Even an ERROR may carry evidence that a carrier created a label.
export function isDefinitiveLabelRejection(
  transaction: { status?: unknown; metadata?: unknown; object_id?: unknown; rate?: unknown;
    label_url?: unknown; tracking_number?: unknown },
  claim: { claimId: string; rateObjectId: string },
): boolean {
  return transaction.status === "ERROR"
    && transaction.metadata === claim.claimId
    && typeof transaction.object_id === "string" && /^[A-Za-z0-9._:-]{1,255}$/.test(transaction.object_id)
    && matchesShippoRateId(transaction.rate, claim.rateObjectId)
    && (transaction.label_url == null || transaction.label_url === "")
    && (transaction.tracking_number == null || transaction.tracking_number === "");
}

// A lookup may fill missing fields. It must never replace contrary evidence.
export function consistentShippoRate(
  rate: ShippoRateEvidence | null | undefined, expected: ExpectedRate, testMode: boolean,
  provider?: string | null,
): rate is ShippoRateEvidence {
  return !!rate && typeof rate === "object" && matchesShippoRateId(rate, expected.rateObjectId)
    && (rate.test == null || rate.test === testMode)
    && (rate.amount == null || safeProviderShippingCents(rate.amount) === expected.amountCents)
    && (rate.currency == null || (typeof rate.currency === "string" && rate.currency.toLowerCase() === expected.currency))
    && (rate.provider == null || (isTextWithinCodePointRange(rate.provider, 1, 100)
      && !!rate.provider.trim() && rate.provider.isWellFormed() && !rate.provider.includes("\0")
      && (provider == null || rate.provider.trim() === provider.trim())));
}
