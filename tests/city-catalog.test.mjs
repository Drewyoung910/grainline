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
