export const BROWSE_SORT_OPTIONS = [
  { value: "relevant", label: "Most relevant", compactLabel: "Relevant", needsQuery: true },
  { value: "newest", label: "Newest", compactLabel: "Newest", needsQuery: false },
  { value: "price_asc", label: "Price: low to high", compactLabel: "Price ↑", needsQuery: false },
  { value: "price_desc", label: "Price: high to low", compactLabel: "Price ↓", needsQuery: false },
  { value: "popular", label: "Most popular", compactLabel: "Popular", needsQuery: false },
] as const;

export type LocationBrowseSort = "newest" | "price_asc" | "price_desc" | "popular";

export const LOCATION_BROWSE_SORT_OPTIONS = BROWSE_SORT_OPTIONS.filter(
  (option): option is (typeof BROWSE_SORT_OPTIONS)[number] & { value: LocationBrowseSort } =>
    !option.needsQuery,
);

const LOCATION_BROWSE_SORT_VALUES = new Set<LocationBrowseSort>(
  LOCATION_BROWSE_SORT_OPTIONS.map((option) => option.value),
);

export function normalizeLocationBrowseSort(value: unknown): LocationBrowseSort {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === "string" && LOCATION_BROWSE_SORT_VALUES.has(candidate as LocationBrowseSort)
    ? candidate as LocationBrowseSort
    : "newest";
}

export function visibleBrowseSortOptions(query: string, currentSort: string) {
  return BROWSE_SORT_OPTIONS.filter(
    (option) => !option.needsQuery || Boolean(query) || currentSort === option.value,
  );
}

export function browseSortLabel(query: string, currentSort: string, compact = false) {
  const option = visibleBrowseSortOptions(query, currentSort).find(
    (candidate) => candidate.value === currentSort,
  );
  if (!option) return "Newest";
  return compact ? option.compactLabel : option.label;
}
