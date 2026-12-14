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
