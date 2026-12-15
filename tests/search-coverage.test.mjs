import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function browse(params, matches, { missingCard = false, failFeatured = false } = {}) {
  const observations = [];
  const queries = [];
  const Page = loadWithStubs("src/app/browse/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/queryParams": loadWithStubs("src/lib/queryParams.ts"),
    "@/lib/listingAvailabilityFilter": loadWithStubs("src/lib/listingAvailabilityFilter.ts"),
    "@/lib/categories": loadWithStubs("src/lib/categories.ts"),
    "@/lib/tags": { normalizeTags: tags => tags },
    "@/lib/searchWordForms": { searchWordForms: word => [word] },
    "@/lib/popularTags": { getPopularListingTags: async () => [] },
    "@/lib/browsePriceInput": loadWithStubs("src/lib/browsePriceInput.ts"),
    "@/lib/money": { parseMoneyInputToCents: n => n ? Number(n) * 100 : null,
      formatCurrencyCents: String },
    "@/lib/listingPublicCatalogAccess": {
      listingPublicCatalogPage: async (_, filter, offset, limit) => {
        queries.push({ filter, offset, limit });
        if (limit === 4 && failFeatured) throw new Error("featured query failed");
        const total = limit === 4 ? 4 : matches;
        const listings = Array.from({ length: Math.min(limit, Math.max(0, total-offset)) },
          (_, i) => ({ id: "listing_" + i, sellerId: "maker", photos: [] }));
        return { listings, total };
      },
    },
    "@/lib/sellerProfilePublicAccess": { sellerPublicListingCards: async (_, ids) =>
      ids.slice(missingCard ? 1 : 0).map(listingId => ({ listingId, sellerProfileId: "maker" })) },
    "@/lib/sellerRatingSummary": { getSellerRatingMap: async () => new Map() },
    "@/lib/searchCoverage": { countSearchResults: async (...args) => observations.push(args) },
  }).default;
  const content = Page({ searchParams: Promise.resolve(params) }).props.children.props.children;
  try {
    await content.type(content.props);
  } catch (error) {
    assert.deepEqual(observations, [], "no observation before the last data read");
    throw error;
  }
  return { observations, queries };
}

test("Browse reports the requested results once without featured items, terms or filter values", async () => {
  const q = "private@example.test";
  const empty = await browse({ q }, 0);
  assert.deepEqual(empty.queries.map(r => r.limit), [24, 4]);
  assert.deepEqual(empty.observations, [[0, false]]);
  for (const filters of [{ rating: "4" }, { min: "1" }, { category: "ART" }, { tag: ["private"] },
    { lat: "37.643", lng: "-120.812", radius: "12" }]) {
    const { observations, queries } = await browse({ q, ...filters }, 3);
    assert.deepEqual(observations, [[3, true]]);
    assert.equal(queries.length, 1);
  }
  assert.deepEqual((await browse({ q, sort: "price_asc", page: "1", view: "list" }, 52)).observations, [[52, false]]);
});

test("exclude invalid prices, pagination including clamped pages, missing cards and non-search visits", async () => {
  for (const params of [{}, { category: "ART" }, { q: "  " }, { q: "oak", page: "2" },
    { q: "oak", page: "0" }, { q: "oak", page: ["1","2"] }, { q: "oak", min: "30", max: "10" }]) {
    assert.deepEqual((await browse(params, 1)).observations, []);
  }
  assert.deepEqual((await browse({ q: "oak" }, 3, { missingCard: true })).observations, []);
  await assert.rejects(browse({ q: "oak" }, 0, { failFeatured: true }), /featured query failed/);
});
