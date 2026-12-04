"use client";

import { useRouter } from "next/navigation";
import { ChevronDown } from "@/components/icons";
import {
  LOCATION_BROWSE_SORT_OPTIONS,
  type LocationBrowseSort,
} from "@/lib/browseSortOptions";

export default function LocationBrowseSortSelect({
  basePath,
  currentSort,
}: {
  basePath: string;
  currentSort: LocationBrowseSort;
}) {
  const router = useRouter();

  return (
    <label className="relative shrink-0">
      <span className="sr-only">Sort pieces</span>
      <select
        value={currentSort}
        onChange={(event) => {
          const next = event.target.value;
          router.push(next === "newest" ? basePath : `${basePath}?sort=${encodeURIComponent(next)}`);
        }}
        className="h-9 appearance-none rounded-full border border-stone-200/80 bg-white py-0 pl-3.5 pr-9 text-sm font-medium text-neutral-700 shadow-[0_5px_18px_-14px_rgba(44,31,26,0.8)] transition-[background-color,border-color,box-shadow] hover:border-stone-300 hover:bg-[#FBF8F3] pointer-coarse:min-h-11"
      >
        {LOCATION_BROWSE_SORT_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      <ChevronDown
        size={15}
        aria-hidden="true"
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500"
      />
    </label>
  );
}
