import { parseBoundedPositiveIntParam } from "./queryParams.ts";
import type { ListingPublicCatalogPage } from "./listingPublicCatalogAccess";

export const CATALOG_PAGE_SIZE = 24;
export const CATALOG_MAX_PAGE = 500;
export type CatalogQuery = { page?: string | string[]; sort?: string | string[] };

export function catalogPageCount(total: number) {
  return Math.min(CATALOG_MAX_PAGE, Math.max(1, Math.ceil(total / CATALOG_PAGE_SIZE)));
}

export function catalogPageNumber(raw: CatalogQuery["page"], total?: number) {
  return parseBoundedPositiveIntParam(
    raw,
    1,
    total === undefined ? CATALOG_MAX_PAGE : catalogPageCount(total),
  );
}

export function catalogPageHref(path: string, page: number, sort = "newest") {
  const params = new URLSearchParams();
  if (sort !== "newest") params.set("sort", sort);
  if (page > 1) params.set("page", String(page));
  const suffix = params.toString();
  return suffix ? `${path}?${suffix}` : path;
}

export function catalogPageNeedsRedirect(raw: CatalogQuery["page"], page: number) {
  if (Array.isArray(raw)) return true;
  const value = raw;
  if (value === undefined) return false;
  return page === 1 || value.trim() !== String(page);
}

// The count and rows come from one bounded catalog authority. If inventory
// shrank past the requested page, retry once at the new last page with the
// caller's exact viewer, filters and ordering.
export async function readCatalogSlice(
  raw: CatalogQuery["page"],
  read: (offset: number, limit: number) => Promise<ListingPublicCatalogPage>,
) {
  const requestedPage = catalogPageNumber(raw);
  const load = (page: number) => read((page - 1) * CATALOG_PAGE_SIZE, CATALOG_PAGE_SIZE);
  const first = await load(requestedPage);
  const page = Math.min(requestedPage, catalogPageCount(first.total));
  const result = first.total > 0 && page !== requestedPage ? await load(page) : first;
  // A second inventory change does not trigger an unbounded retry. Returning
  // its new canonical page lets the route redirect before rendering rows read
  // at an offset that is no longer valid.
  const finalPage = Math.min(page, catalogPageCount(result.total));
  return { ...result, page: finalPage, requestedPage };
}
