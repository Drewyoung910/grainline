import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const city = { id: "metro_st_peters", latitude: 38.78, longitude: -90.63, radiusMiles: 45, parentMetroId: null };

const flag = "CITY_CATALOG_UNION_ENABLED";
const initial = process.env[flag];
test.beforeEach(() => { delete process.env[flag]; });
test.afterEach(() => {
  if (initial === undefined) delete process.env[flag];
  else process.env[flag] = initial;
});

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

test("only an enabled major city combines stored and nearby rows in one viewer-scoped call", async () => {
  const calls = [];
  const { cityLocationFilter } = loadWithStubs("src/lib/cityCatalog.ts", {
    "@/lib/listingPublicCatalogAccess": {
      listingPublicCatalogCount: async (viewer, filter) => {
        calls.push({ viewer, filter });
        return viewer === "blocked" && filter.cityMetroId ? 0 : 7;
      },
    },
  });
  process.env[flag] = "true";
  const nearby = { locationLat: 38.78, locationLng: -90.63, locationRadiusMiles: 45 };
  const combined = { ...nearby, includeMetroId: city.id };
  const child = { ...city, parentMetroId: "parent" };
  const tagged = { cityMetroId: child.id };
  assert.deepEqual(await cityLocationFilter("buyer", city), { filter: combined, count: 7 });
  assert.deepEqual(await cityLocationFilter(null, child), { filter: tagged, count: 7 });
  assert.deepEqual(await cityLocationFilter("blocked", child), { filter: nearby, count: 7 });
  assert.deepEqual(calls, [
    { viewer: "buyer", filter: combined },
    { viewer: null, filter: tagged },
    { viewer: "blocked", filter: tagged },
    { viewer: "blocked", filter: nearby },
  ]);
});

test("Browse and footer share public city eligibility and retain tagged links on a radius timeout", async () => {
  const tagged = { id: "east", name: "East", slug: "east-tx", parentMetroId: "parent", state: "TX" };
  const extra = { id: "central", name: "Central", slug: "central-tx", parentMetroId: null, state: "TX" };
  let timeout = false;
  const cache = { unstable_cache: (read, _, options) => {
    assert.deepEqual(options, { revalidate: 300, tags: ["footer-metros"] });
    return read;
  } };
  const calls = [];
  const prisma = {
    metro: { findMany: async () => [tagged] },
    $transaction: async (run, limits) => {
      calls.push(limits);
      return run({ $queryRaw: async (sql, ...values) => {
        if (sql[0].includes("statement_timeout")) return [];
        if (timeout) throw new Error("timeout");
        calls.push(values);
        return [extra];
      } });
    },
  };
  const directory = loadWithStubs("src/lib/cityDirectory.ts", {
    "next/cache": cache,
    "@/lib/db": { prisma },
    "@/lib/listingVisibility": { publicListingWhere: () => ({}) },
  });
  const footer = loadWithStubs("src/lib/footerMetros.ts", {
    "next/cache": cache,
    "@/lib/cityDirectory": directory,
    "@/lib/sellerProfilePublicAccess": { sellerPublicFooterMetros: async () => [tagged, { slug: "empty" }, extra] },
  });
  assert.deepEqual(await directory.citiesWithPieces(), [extra, tagged]);
  assert.deepEqual(calls, [{ maxWait: 1000, timeout: 3000 }, [[tagged.slug]]]);
  assert.deepEqual(await footer.getFooterMetros(), [tagged, extra]);
  timeout = true;
  assert.deepEqual(await directory.citiesWithPieces(), [tagged]);
  assert.deepEqual(await footer.getFooterMetros(), [tagged]);
  assert.match(readFileSync("src/app/browse/page.tsx", "utf8"), /await citiesWithPieces\(\)/);
});
