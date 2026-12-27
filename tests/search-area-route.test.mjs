import assert from "node:assert/strict";
import test from "node:test";
import * as areas from "../src/lib/searchAreas.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as requests from "../src/lib/searchSuggestionState.ts";

const city = { slug: "austin-tx", name: "Austin", state: "TX", lat: 0.12, lng: -0.24 };

async function suggest(q, citiesWithPieces) {
  const { GET } = loadWithStubs("src/app/api/search/suggestions/route.ts", {
    "@/lib/searchAreas": areas,
    "@/lib/cityCatalog": { citiesWithPieces },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }), getIP: () => "" },
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/blocks": { getBlockedIdsFor: async () => ({ blockedUserIds: [], blockedSellerIds: [] }) },
    "@/lib/popularTags": { getPopularListingTags: async () => [] },
    "@/lib/listingPublicCatalogAccess": { listingPublicTitleSuggestions: async () => ({ exact: [], fuzzy: [] }) },
    "@/lib/db": { prisma: { $transaction: async () => [] } },
    "@/lib/categories": { CATEGORY_VALUES: [], CATEGORY_LABELS: {} },
    "@/lib/searchSuggestionState": requests,
    "@/lib/sanitize": { normalizeDisplayNameForLookup: value => value },
    "@/lib/privateResponse": { privateJson: data => data },
    "@/lib/searchSuggestionResults": {
      sellerNameSuggestionInputSupported: () => false,
      buildSearchSuggestionItems: () => ["ordinary"],
    },
  });
  return GET({ nextUrl: { searchParams: new URLSearchParams({ q }) } });
}
test("only matching active public centers enter the suggestions response", async () => {
  const data = await suggest("stool in Austin", async () => [
    { ...city, id: "private-id", parentMetroId: "unused" },
    { ...city, slug: "other-tx", name: "Other" },
  ]);
  assert.deepEqual(data.areas, [city]);
  assert.equal(data.partial, false);
  assert.deepEqual(data.items, ["ordinary"]);
});
test("skip city lookup for plain, origin and truncated queries", async () => {
  let calls = 0;
  for (const term of ["tray", "tray made in Austin", "a".repeat(70) + " in Austin style"]) {
    const data = await suggest(term, async () => { calls++; return [city]; });
    assert.deepEqual(data.areas ?? [], []);
  }
  assert.equal(calls, 0);
});
test("a failed city lookup leaves all ordinary suggestions usable", async () => {
  const data = await suggest("bench near Austin", async () => { throw new Error("unavailable"); });
  assert.equal(data.partial, true);
  assert.deepEqual(data.items, ["ordinary"]);
  assert.deepEqual(data.areas, []);
});

test("an area query keeps same-named cities distinct for a qualifying budget", async () => {
  const mn = { ...city, slug: "austin-mn", state: "MN", lat: 0.14 };
  const response = await suggest("table or desk under $500 in stock in Austin", async () => [city, mn]);
  assert.deepEqual(response.areas, [city, mn]);
});
