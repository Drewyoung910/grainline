"use client";

import Link from "next/link";
import PillSelect from "@/components/PillSelect";
import { Filter } from "@/components/icons";
import {
  LOCATION_BROWSE_SORT_OPTIONS,
  type LocationBrowseSort,
} from "@/lib/browseSortOptions";

// City pages keep a light set of controls: category pills, this sort menu and
// a way into the full Browse filters scoped to the same area.
export default function LocationBrowseSortSelect({
  basePath,
  currentSort,
  filtersHref,
}: {
  basePath: string;
  currentSort: LocationBrowseSort;
  filtersHref?: string;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      {filtersHref ? (
        <Link href={filtersHref} className="btn btn-sm btn-secondary gap-1.5">
          <Filter size={15} />
          All filters
        </Link>
      ) : null}
      <PillSelect
        label="Sort pieces"
        prefix="Sort:"
        value={currentSort}
        options={LOCATION_BROWSE_SORT_OPTIONS}
        hrefFor={(next) => (next === "newest" ? basePath : `${basePath}?sort=${encodeURIComponent(next)}`)}
      />
    </div>
  );
}
