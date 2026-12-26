export const MIN_LISTING_FULFILLMENT_DAYS = 1;
export const MAX_LISTING_FULFILLMENT_DAYS = 365;

export type ListingFulfillmentDayResult =
  | { ok: true; value: number | null }
  | { ok: false; error: string };

export function parseListingFulfillmentDays(
  value: unknown,
  label: string,
): ListingFulfillmentDayResult {
  const raw = typeof value === "string" ? value.trim() : value;
  if (raw === "" || raw === null || raw === undefined) {
    return { ok: true, value: null };
  }

  const parsed = Number(raw);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < MIN_LISTING_FULFILLMENT_DAYS ||
    parsed > MAX_LISTING_FULFILLMENT_DAYS
  ) {
    return {
      ok: false,
      error: `${label} must be a whole number from ${MIN_LISTING_FULFILLMENT_DAYS} to ${MAX_LISTING_FULFILLMENT_DAYS} days.`,
    };
  }

  return { ok: true, value: parsed };
}

export function listingProcessingWindowError(
  minimumDays: number | null,
  maximumDays: number | null,
) {
  // A paid order's ship-by deadline comes from the maximum. A minimum alone
  // would leave the order with the default deadline, which can fall before
  // the minimum itself, so it needs a maximum too.
  if (minimumDays !== null && maximumDays === null) {
    return "Add a maximum processing time as well, so each order gets a ship-by date that fits.";
  }
  return minimumDays !== null && maximumDays !== null && minimumDays > maximumDays
    ? "Processing time minimum cannot exceed the maximum."
    : null;
}

// These estimates cover preparation. Checkout determines which delivery
// options are available. Callers hide estimates for unavailable pieces.
export function listingReadinessLabel(listing: {
  listingType: string;
  shipsWithinDays: number | null;
  processingTimeMinDays: number | null;
  processingTimeMaxDays: number | null;
}) {
  const made = listing.listingType === "MADE_TO_ORDER";
  if (!made && listing.listingType !== "IN_STOCK") return null;
  const min = made ? listing.processingTimeMinDays : null;
  const max = made ? listing.processingTimeMaxDays : listing.shipsWithinDays;
  if (max == null || !Number.isSafeInteger(max) || max < MIN_LISTING_FULFILLMENT_DAYS ||
    max > MAX_LISTING_FULFILLMENT_DAYS) return null;
  const duration = max === 1 ? "1 day" : `${max} days`;
  if (min == null) return `Ready within ${duration}`;
  if (!Number.isSafeInteger(min) || min < MIN_LISTING_FULFILLMENT_DAYS || min > max) return null;
  return min === max ? `Ready in ${duration}` : `Ready in ${min}–${max} days`;
}
