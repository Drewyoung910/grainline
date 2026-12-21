"use client";

import PillSelect from "@/components/PillSelect";
import {
  LOCATION_BROWSE_SORT_OPTIONS,
  normalizeLocationBrowseSort,
  type LocationBrowseSort,
} from "@/lib/browseSortOptions";

export default function SortSelect({
  currentSort,
  links,
}: {
  currentSort: LocationBrowseSort;
  links: Record<LocationBrowseSort, string>;
}) {
  return (
    <PillSelect
      label="Sort listings"
      prefix="Sort:"
      value={currentSort}
      options={LOCATION_BROWSE_SORT_OPTIONS}
      hrefFor={(value) => links[normalizeLocationBrowseSort(value)]}
      className="shrink-0"
    />
  );
}
