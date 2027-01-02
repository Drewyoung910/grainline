import { unstable_cache } from "next/cache";
import { mapWithConcurrency } from "@/lib/concurrency";
import { normalizeLocationBrowseSort } from "@/lib/browseSortOptions";
import { areaParams } from "@/lib/searchAreas";
import { prisma } from "@/lib/db";
import { listingPublicCatalogCount, type ListingPublicCatalogFilter } from "@/lib/listingPublicCatalogAccess";
import { publicListingWhere } from "@/lib/listingVisibility";
import { sellerPublicMetroStaticSlugs } from "@/lib/sellerProfilePublicAccess";

export type CityMetro = Readonly<{
  id: string;
  latitude: number;
  longitude: number;
  radiusMiles: number;
  parentMetroId: string | null;
}>;

// A city link names a public place. A device location with the same
// coordinates must never acquire this label by inference.
export function cityFiltersHref(
  slug: string,
  metro: Pick<CityMetro, "latitude" | "longitude"> & { name: string; state: string },
  requestedSort: string | string[] | undefined,
  category?: string,
) {
  const params = new URLSearchParams(areaParams({
    slug, name: metro.name, state: metro.state, lat: metro.latitude, lng: metro.longitude,
  }));
  if (category) params.set("category", category);
  // Implicit Newest would override relevance when the buyer adds words.
  const sort = normalizeLocationBrowseSort(requestedSort);
  const chosen = Array.isArray(requestedSort) ? requestedSort[0] : requestedSort;
  if (chosen === sort) params.set("sort", sort);
  return `/browse?${params.toString()}`;
}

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

export type CityLink = Readonly<{
  id: string;
  slug: string;
  name: string;
  state: string;
  lat: number;
  lng: number;
  parentMetroId: string | null;
}>;

// A count that failed leaves its city out until the next refresh.
const hasPieces = (result: PromiseSettledResult<number>) => result.status === "fulfilled" && result.value > 0;

async function readCitiesWithPieces(): Promise<CityLink[]> {
  const select = {
    id: true, slug: true, name: true, state: true, parentMetroId: true,
    latitude: true, longitude: true, radiusMiles: true,
  } as const;
  const tagged = await prisma.metro.findMany({
    where: {
      isActive: true,
      OR: [
        { listings: { some: publicListingWhere() } },
        { listingCityMetros: { some: publicListingWhere() } },
      ],
    },
    select,
  });
  // Cities that have a shop but no piece carrying the city: keep the ones
  // whose page would really show something.
  const shopSlugs = (await sellerPublicMetroStaticSlugs()).map(({ slug }) => slug);
  const taggedSlugs = new Set(tagged.map((metro) => metro.slug));
  const candidates = await prisma.metro.findMany({
    where: { isActive: true, slug: { in: shopSlugs.filter((slug) => !taggedSlugs.has(slug)) } },
    select,
  });
  const counts = await mapWithConcurrency(candidates, 3, async (metro) =>
    (await cityLocationFilter(null, metro)).count);
  return [...tagged, ...candidates.filter((_, index) => hasPieces(counts[index]))]
    .map(({ id, slug, name, state, parentMetroId, latitude, longitude }) => ({
      id, slug, name, state, parentMetroId,
      lat: Number(latitude.toFixed(2)), lng: Number(longitude.toFixed(2)),
    }))
    .sort((left, right) => left.name.localeCompare(right.name) || left.slug.localeCompare(right.slug));
}

/**
 * Cities worth linking to: each one's page has at least one piece on it. Use
 * this for every list of city links, so a city never shows up with nothing in
 * it and never goes missing because its first piece was posted too early.
 */
export const citiesWithPieces = unstable_cache(readCitiesWithPieces, ["cities-with-pieces-v2"], {
  revalidate: 300,
  tags: ["footer-metros"],
});
