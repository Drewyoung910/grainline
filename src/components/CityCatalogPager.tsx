import Link from "next/link";
import type { LocationBrowseSort } from "@/lib/browseSortOptions";
import { cityPageHref, cityPageCount } from "@/lib/cityCatalog";

export default function CityCatalogPager({ base, page, total, sort }: {
  base: string;
  page: number;
  total: number;
  sort: LocationBrowseSort;
}) {
  const last = cityPageCount(total);
  if (last === 1) return null;

  return (
    <nav aria-label="Local listings" className="mb-4 flex flex-wrap items-center justify-center gap-3 text-sm">
      {page > 1 && (
        <Link href={cityPageHref(base, page - 1, sort)} rel="prev" className="btn btn-sm btn-secondary min-h-11">
          Previous
        </Link>
      )}
      <span aria-current="page" className="tabular-nums">Page {page} of {last}</span>
      {page < last && (
        <Link href={cityPageHref(base, page + 1, sort)} rel="next" className="btn btn-sm btn-secondary min-h-11">
          Next
        </Link>
      )}
    </nav>
  );
}
