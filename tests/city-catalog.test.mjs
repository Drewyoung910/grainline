import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const city = { id: "metro_st_peters", latitude: 38.78, longitude: -90.63, radiusMiles: 45, parentMetroId: null };

function cityFilter({ stored, nearby }) {
  const { cityLocationFilter } = loadWithStubs("src/lib/cityCatalog.ts", {
    "@/lib/listingPublicCatalogAccess": {
      listingPublicCatalogCount: async (_viewer, filter) => ("locationLat" in filter ? nearby : stored),
    },
  });
  return (metro = city) => cityLocationFilter(null, metro);
}

test("a city whose only piece was posted before the city existed still shows it", async () => {
  const { filter, count } = await cityFilter({ stored: 0, nearby: 1 })();
  assert.equal(count, 1);
  assert.deepEqual(filter, { locationLat: 38.78, locationLng: -90.63, locationRadiusMiles: 45 });
});

test("a second, tagged shop does not hide the first one again", async () => {
  const { filter, count } = await cityFilter({ stored: 1, nearby: 2 })();
  assert.equal(count, 2);
  assert.ok("locationLat" in filter);
});

test("cities with tagged pieces keep using the stored city", async () => {
  assert.deepEqual(await cityFilter({ stored: 14, nearby: 14 })(), { filter: { metroId: city.id }, count: 14 });
});

test("a suburb keeps its own narrower list, and borrows by distance only when empty", async () => {
  const suburb = { ...city, parentMetroId: "metro_st_louis" };
  assert.deepEqual(await cityFilter({ stored: 2, nearby: 30 })(suburb), { filter: { cityMetroId: city.id }, count: 2 });
  assert.equal((await cityFilter({ stored: 0, nearby: 3 })(suburb)).count, 3);
});

test("an existing city never answers page not found for having nothing listed", () => {
  const page = readFileSync("src/app/browse/[metroSlug]/page.tsx", "utf8");
  assert.doesNotMatch(page, /listingCount === 0\) (?:return )?notFound\(\)/);
  assert.match(page, /robots: listingCount === 0 \? \{ index: false, follow: true \}/);
});

test("a city with a shop but nothing listed is not linked anywhere", async () => {
  const metro = (id, name, latitude) => ({ id, slug: `${id}-mo`, name, state: "MO", parentMetroId: null, latitude, longitude: -90.6, radiusMiles: 45 });
  const tagged = metro("union", "Union", 38.413);
  const shopsOnly = [metro("st-peters", "St. Peters", 38.7), metro("rolla", "Rolla", 37.9)];
  const { citiesWithPieces } = loadWithStubs("src/lib/cityCatalog.ts", {
    "next/cache": { unstable_cache: (read) => read },
    "@/lib/db": { prisma: { metro: { findMany: async ({ where }) => (where.OR ? [tagged] : shopsOnly.filter((m) => where.slug.in.includes(m.slug))) } } },
    "@/lib/listingVisibility": { publicListingWhere: () => ({}) },
    "@/lib/sellerProfilePublicAccess": { sellerPublicMetroStaticSlugs: async () => [tagged, ...shopsOnly].map(({ slug }) => ({ slug })) },
    "@/lib/concurrency": { mapWithConcurrency: (items, _limit, run) => Promise.allSettled(items.map(run)) },
    // St. Peters has one piece nearby that never got the city; Rolla has none.
    "@/lib/listingPublicCatalogAccess": { listingPublicCatalogCount: async (_viewer, filter) => (filter.locationLat === 38.7 ? 1 : 0) },
  });
  const cities = await citiesWithPieces();
  assert.deepEqual(cities.map((city) => city.name), ["St. Peters", "Union"]);
  assert.deepEqual(cities.map(({ lat, lng }) => [lat, lng]), [[38.7, -90.6], [38.41, -90.6]]);
});

test("the footer and the browse page share that one list of cities", () => {
  assert.match(readFileSync("src/lib/footerMetros.ts", "utf8"), /citiesWithPieces\(\)/);
  assert.match(readFileSync("src/app/browse/page.tsx", "utf8"), /await citiesWithPieces\(\)/);
});
