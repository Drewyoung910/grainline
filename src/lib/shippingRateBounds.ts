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

// The current order writer uses this exact substring to determine fulfillment.
// Never let a carrier product be mistaken for a trip to the maker.
export function titleImpliesLocalPickup(title: string) {
  return /pickup/i.test(title);
}
