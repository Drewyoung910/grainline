import { MAX_LISTING_PRICE_CENTS, MAX_LISTING_PRICE_DISPLAY } from "@/lib/listingPrice";

// Browse price fields accept familiar currency punctuation on every layout,
// but the URL contract remains a plain decimal dollar amount.
export function cleanBrowsePriceInput(raw: string): string | null {
  const value = raw.trim();
  if (!value) return "";
  // Validate grouping before stripping punctuation. "12,50" must not
  // become a $1,250 limit and "$" must not clear a previous limit.
  if (!/^\$?\s*(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?|\.\d{1,2})$/.test(value)) return null;
  return value.replace(/[\s$,]/g, "");
}

export function browsePriceRangeError(minRaw: string, maxRaw: string): string | null {
  const min = cleanBrowsePriceInput(minRaw);
  const max = cleanBrowsePriceInput(maxRaw);
  if (min === null || max === null) return "Enter a price like $1,250 or 49.99.";
  if (Number(min) > MAX_LISTING_PRICE_CENTS / 100 || Number(max) > MAX_LISTING_PRICE_CENTS / 100) {
    return `Prices cannot exceed ${MAX_LISTING_PRICE_DISPLAY}.`;
  }
  if (min !== "" && max !== "" && Number(min) > Number(max)) {
    return "Minimum price cannot exceed maximum price.";
  }
  return null;
}
