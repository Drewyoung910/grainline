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
  "metroId" | "cityMetroId" | "locationLat" | "locationLng" | "locationRadiusMiles"
>;

/**
 * Which pieces belong on a city's pages.
 *
 * Normally that is the city stored on each listing. But the first shop in a
 * new city can post before the city exists here: the shop is tied to the city
 * when its settings are saved, while the piece it already posted is not. The
 * city's link then appeared sitewide and led to "page not found".
 *
 * The stored city came from a distance rule in the first place (shops within
 * the city's own radius), so ask that directly too and use whichever finds
 * more. A suburb keeps its stored, narrower list, and falls back to distance
 * only when that list is empty; otherwise it would show its whole metro.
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
  const [storedCount, nearbyCount] = await Promise.all([
    listingPublicCatalogCount(viewerUserId, stored),
    listingPublicCatalogCount(viewerUserId, nearby),
  ]);
  const useNearby = metro.parentMetroId ? storedCount === 0 && nearbyCount > 0 : nearbyCount > storedCount;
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
