import { formatCurrencyCents, formatCurrencyMinorUnitAmount } from "@/lib/money";
import { normalizeListingAvailability } from "@/lib/listingAvailabilityFilter";
import { CATEGORY_LABELS } from "@/lib/categories";
import { BROWSE_SORT_OPTIONS } from "@/lib/browseSortOptions";

// One place for how a saved search reads and where it leads, shared by My
// account and Saved searches so the two lists can't drift apart.
export type SavedSearchSummary = {
  query: string | null;
  category: string | null;
  listingType: string | null;
  shipsWithinDays: number | null;
  minRating: number | null;
  minPrice: number | null;
  maxPrice: number | null;
  lat: number | null;
  lng: number | null;
  radiusMiles: number | null;
  sort: string | null;
  tags: readonly string[];
};

export function savedSearchHref(search: SavedSearchSummary): string {
  const params = new URLSearchParams();
  const availability = normalizeListingAvailability(
    search.listingType as Parameters<typeof normalizeListingAvailability>[0],
    search.shipsWithinDays,
  );
  if (search.query) params.set("q", search.query);
  if (search.category) params.set("category", search.category);
  if (availability.listingType) params.set("type", availability.listingType);
  if (availability.shipsWithinDays != null) params.set("ships", String(availability.shipsWithinDays));
  if (search.minRating != null) params.set("rating", String(search.minRating));
  if (search.lat != null && search.lng != null && search.radiusMiles != null) {
    params.set("lat", String(Number(search.lat.toFixed(2))));
    params.set("lng", String(Number(search.lng.toFixed(2))));
    params.set("radius", String(search.radiusMiles));
  }
  if (search.sort) params.set("sort", search.sort);
  if (search.minPrice != null) params.set("min", formatCurrencyMinorUnitAmount(search.minPrice));
  if (search.maxPrice != null) params.set("max", formatCurrencyMinorUnitAmount(search.maxPrice));
  for (const tag of search.tags) params.append("tag", tag);
  return `/browse?${params.toString()}`;
}

export function savedSearchLabel(search: SavedSearchSummary): string {
  const parts: string[] = [];
  const availability = normalizeListingAvailability(
    search.listingType as Parameters<typeof normalizeListingAvailability>[0],
    search.shipsWithinDays,
  );
  if (search.query) parts.push(`"${search.query}"`);
  // Same names Browse uses ("Home & Office", not "Tools").
  if (search.category) {
    parts.push(CATEGORY_LABELS[search.category as keyof typeof CATEGORY_LABELS] ?? search.category);
  }
  if (availability.listingType) parts.push(availability.listingType === "IN_STOCK" ? "In stock" : "Made to order");
  if (availability.shipsWithinDays != null) parts.push(`ships within ${availability.shipsWithinDays} days`);
  if (search.minRating != null) parts.push(`${search.minRating}+ stars`);
  // Same wording as Browse's price chip; whole dollars drop the ".00".
  const price = (cents: number) => formatCurrencyCents(cents).replace(/\.00$/u, "");
  if (search.minPrice != null && search.maxPrice != null) parts.push(`${price(search.minPrice)}–${price(search.maxPrice)}`);
  else if (search.minPrice != null) parts.push(`${price(search.minPrice)} and up`);
  else if (search.maxPrice != null) parts.push(`under ${price(search.maxPrice)}`);
  if (search.lat != null && search.lng != null && search.radiusMiles != null) parts.push(`within ${search.radiusMiles} mi`);
  if (search.tags.length > 0) parts.push(search.tags.map((tag) => `#${tag}`).join(" "));
  // Sort is part of what makes two saved searches different, so show it.
  const sortLabel = BROWSE_SORT_OPTIONS.find((option) => option.value === search.sort)?.label;
  if (sortLabel) parts.push(`sorted by ${sortLabel.charAt(0).toLowerCase()}${sortLabel.slice(1)}`);
  return parts.length > 0 ? parts.join(" · ") : "All listings";
}
