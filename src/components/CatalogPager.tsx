import Link from "next/link";
import type { LocationBrowseSort } from "@/lib/browseSortOptions";
import {
  CATALOG_MAX_PAGE,
  CATALOG_PAGE_SIZE,
  catalogPageCount,
  catalogPageHref,
} from "@/lib/catalogPaging";

export default function CatalogPager({ path, sort, page, total, shown }: {
  path: string;
  sort?: LocationBrowseSort;
  page: number;
  total: number;
  shown: number;
}) {
  if (!total) return null;
  const pages = catalogPageCount(total);
  const href = (nextPage: number) => catalogPageHref(path, nextPage, sort);
  const expected = Math.min(CATALOG_PAGE_SIZE, total - (page - 1) * CATALOG_PAGE_SIZE);
  const missing = shown < expected;
  const limit = CATALOG_PAGE_SIZE * CATALOG_MAX_PAGE;
  if (!missing && pages === 1) return null;

  return (
    <div className="my-6 space-y-3 text-center text-sm">
      {missing && <p role="status">Some pieces became unavailable while this page loaded. Refresh to check again.</p>}
      {total > limit && <p>Showing the first {limit.toLocaleString("en-US")} pieces. Use Browse filters to narrow your search.</p>}
      {pages > 1 && (
        <nav aria-label="Listing pages" className="flex flex-wrap items-center justify-center gap-3">
          {page > 1 && <Link href={href(page - 1)} rel="prev" className="btn btn-sm btn-secondary">← Prev</Link>}
          <span className="tabular-nums text-neutral-600">Page {page} of {pages}</span>
          {page < pages && <Link href={href(page + 1)} rel="next" className="btn btn-sm btn-secondary">Next →</Link>}
        </nav>
      )}
    </div>
  );
}
