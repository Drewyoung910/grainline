import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import type { LocationBrowseSort } from "@/lib/browseSortOptions";
import { listingPublicCatalogCount, type ListingPublicCatalogFilter } from "@/lib/listingPublicCatalogAccess";

export type CityMetro = Readonly<{
  id: string;
  latitude: number;
  longitude: number;
  radiusMiles: number;
  parentMetroId: string | null;
}>;

type CityLocationFilter = Pick<
  ListingPublicCatalogFilter,
  "metroId" | "includeMetroId" | "cityMetroId" | "locationLat" | "locationLng" | "locationRadiusMiles"
>;

/**
 * Which pieces belong on a city's pages.
 *
 * Normally that is the city stored on each listing. But the first shop in a
 * new city can post before the city exists here: the shop is tied to the city
 * when its settings are saved, while the piece it already posted is not. The
 * city's link then appeared sitewide and led to "page not found".
 *
 * A child can be assigned to a parent outside the parent's radius. A
 * public, approximate location also need not match the original assignment.
 * Combine both sources before sorting, counting and paging major cities.
 * Keep suburbs narrow when any tagged pieces are visible to this viewer.
 */
export async function cityLocationFilter(
  viewerUserId: string | null,
  metro: CityMetro,
): Promise<{ filter: CityLocationFilter; count: number }> {
  const stored: CityLocationFilter = metro.parentMetroId ? { cityMetroId: metro.id } : { metroId: metro.id };
  const nearby: CityLocationFilter = {
    locationLat: metro.latitude,
    locationLng: metro.longitude,
    locationRadiusMiles: Math.min(500, Math.max(1, metro.radiusMiles)),
  };
  if (metro.parentMetroId) {
    const count = await listingPublicCatalogCount(viewerUserId, stored);
    if (count > 0) return { filter: stored, count };
    const fallback = await listingPublicCatalogCount(viewerUserId, nearby);
    return { filter: fallback > 0 ? nearby : stored, count: fallback };
  }
  if (process.env.CITY_CATALOG_UNION_ENABLED === "true") {
    const filter = { ...nearby, includeMetroId: metro.id };
    return { filter, count: await listingPublicCatalogCount(viewerUserId, filter) };
  }

  // Compatibility until the reviewed catalog function is installed.
  const [storedCount, nearbyCount] = await Promise.all([
    listingPublicCatalogCount(viewerUserId, stored),
    listingPublicCatalogCount(viewerUserId, nearby),
  ]);
  const useNearby = nearbyCount > storedCount;
  return useNearby ? { filter: nearby, count: nearbyCount } : { filter: stored, count: storedCount };
}

export type CitySearch = { sort?: string | string[]; page?: string | string[] };
export const CITY_PAGE_SIZE = 24;

// Match Browse's page ceiling and stay inside the catalog's offset bound.
export function cityPageCount(total: number) {
  return Math.min(500, Math.max(1, Math.ceil(total / CITY_PAGE_SIZE)));
}

export function cityPageNumber(raw: CitySearch["page"], total?: number) {
  return parseBoundedPositiveIntParam(raw, 1, total === undefined ? 500 : cityPageCount(total));
}

export function cityPageHref(base: string, page: number, sort: LocationBrowseSort = "newest") {
  const query = new URLSearchParams();
  if (sort !== "newest") query.set("sort", sort);
  if (page > 1) query.set("page", String(page));
  return query.size ? `${base}?${query}` : base;
}
