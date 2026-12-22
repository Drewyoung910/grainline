/**
 * Shared boundary for buyer quotes, checkout validation, and webhook parsing.
 * Keep every shipping-rate ingress on the same contract so a rate displayed to
 * the buyer cannot be rejected later solely because its estimate was out of
 * range.
 */
// Quotes are signed on demand. Both the signer and browser renewal timer use this lifetime.
export const SHIPPING_RATE_TOKEN_TTL_SECONDS = 30 * 60;
export const SHIPPING_ESTIMATED_DAYS_MAX = 60;
// The paid-order writer bounds the complete ID, including the quote-only prefix.
export const MAX_ORDER_RATE_ID_LENGTH = 255;

export const SHIPPING_RATE_FUTURE_SKEW_SECONDS = 5 * 60;

export function shippingRateExpiresAtIsTooFarFuture(
  expiresAt: number,
  nowSeconds = Math.floor(Date.now() / 1000),
) {
  return expiresAt > nowSeconds + SHIPPING_RATE_TOKEN_TTL_SECONDS + SHIPPING_RATE_FUTURE_SKEW_SECONDS;
}

// Keep the signed name intact for verification. Strip only our own matching
// estimate suffix for display, never a service name that happens to end in digits.
export function shippingServiceTitle(rate: { displayName: string; estDays: number | null }) {
  const { displayName, estDays } = rate;
  if (estDays === null) return displayName;
  const suffix = ` (${estDays}d)`;
  return displayName.endsWith(suffix) ? displayName.slice(0, -suffix.length).trimEnd() || displayName : displayName;
}

// The current order writer uses this exact substring to determine fulfillment.
// Never let a carrier product be mistaken for a trip to the maker.
export function titleImpliesLocalPickup(title: string) {
  return /pickup/i.test(title);
}
