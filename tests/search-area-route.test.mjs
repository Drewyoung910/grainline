import assert from "node:assert/strict";
import test from "node:test";
import * as areas from "../src/lib/searchAreas.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as requests from "../src/lib/searchSuggestionState.ts";
import * as catalogFilter from "../src/lib/listingPublicCatalogFilter.ts";
import * as tagMatches from "../src/lib/searchTagMatches.ts";
import * as results from "../src/lib/searchSuggestionResults.ts";
import * as responses from "../src/lib/privateResponse.ts";

const city = { slug: "austin-tx", name: "Austin", state: "TX", lat: 0.12, lng: -0.24 };

async function suggest(q, citiesWithPieces, params = {}, ports = {}) {
  const { GET } = loadWithStubs("src/app/api/search/suggestions/route.ts", {
    "@/lib/searchAreas": areas,
    "@/lib/searchTagMatches": tagMatches,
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
    ...ports,
  });
  return GET({ nextUrl: { searchParams: new URLSearchParams({ q, ...params }) } });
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
test("only active city matches qualify after ready to ship", async () => {
  for (const term of ["ready to ship near Austin", "walnut table under $500 ready to ship in Austin"]) {
    const data = await suggest(term, async () => [city, { ...city, slug: "other", name: "Other" }]);
    assert.deepEqual(data.areas, [city]);
    assert.deepEqual(data.items, ["ordinary"]);
  }
  assert.deepEqual((await suggest("ready to ship near Austin", async () => [])).areas, []);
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

test("header suggests phrases, makers and stories without looking up individual pieces", async () => {
  const reads = [];
  const story = { slug: "walnut", title: "Walnut", coverImageUrl: null, readingTimeMinutes: 2 };
  const ports = {
    "@/lib/searchSuggestionResults": results,
    "@/lib/privateResponse": responses,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "viewer" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
    "@/lib/blocks": { getBlockedIdsFor: async viewer => {
      assert.equal(viewer, "buyer");
      return { blockedUserIds: ["blocked"], blockedSellerIds: ["hidden"] };
    } },
    "@/lib/popularTags": { getPopularListingTags: async () => ["walnut_desk", "walnut-desk"] },
    "@/lib/categories": { CATEGORY_VALUES: ["FURNITURE"], CATEGORY_LABELS: { FURNITURE: "Furniture" } },
    "@/lib/db": { prisma: { $transaction: async () => [story] } },
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicNameSuggestions: async viewer => [{ id: "shop", displayName: viewer === "buyer" ? "Walnut" : "Unexpected" }],
      sellerPublicListingCards: async () => { reads.push("cards"); return []; },
    },
    "@/lib/listingPublicCatalogAccess": {
      listingPublicTitleSuggestions: async () => {
        reads.push("titles");
        return { exact: [{ id: "piece", title: "Walnut table" }], fuzzy: [] };
      },
      listingPublicCatalogPage: async () => {
        reads.push("catalog");
        return { listings: [{ id: "piece", title: "Walnut table", priceCents: 1999, currency: "usd", photos: [] }] };
      },
    },
  };
  const header = { scope: "header" };
  const response = await suggest("walnut de", null, header, ports);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  const data = await response.json();
  assert.deepEqual(reads, []);
  assert.deepEqual(data.items.map(row => [row.type, row.label]), [["tag", "walnut desk"], ["maker", "Walnut"]]);
  assert.deepEqual(data.blogs, [story]);
  assert.equal(data.partial, false);
  assert.doesNotMatch(JSON.stringify(data), /Walnut table|piece|priceCents|walnut_desk/);
  assert.equal((await (await suggest("furn", null, header, ports)).json()).categories[0].value, "FURNITURE");
  const area = await (await suggest("tray in Austin", async () => [city], header, ports)).json();
  assert.deepEqual(area.areas, [city]);
  const partial = await (await suggest("tray in Austin", async () => { throw new Error("offline"); }, header, ports)).json();
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.blogs, [story]);
  assert.deepEqual(reads, []);
  const legacy = await (await suggest("walnut", null, {}, ports)).json();
  assert.equal(legacy.items[0].type, "listing");
  assert.equal(legacy.items[0].detail.priceCents, 1999);
  const recent = await (await suggest("", null, { recent: "1" }, ports)).json();
  assert.equal(recent.recent[0].type, "listing");
});

test("empty, one-letter and oversized header searches do not trigger a recent or truncated lookup", async () => {
  let auth = 0;
  for (const q of ["", "w", "𐐨", "a".repeat(81)]) {
    const answer = await suggest(q, null, { scope: "header", recent: "1" }, {
      "@clerk/nextjs/server": { auth: async () => { auth++; return { userId: null }; } },
    });
    assert.deepEqual(answer, { suggestions: [] });
  }
  assert.equal(auth, 0);
});

test("the header uses up to 200 eligible public tags and legacy requests keep their eight", async () => {
  const calls = [];
  const tags = ["walnut-desk", "bad_tag", ...Array.from({ length: 220 }, (_, i) => "bench-" + i)];
  const { GET } = loadWithStubs("src/app/api/search/popular-tags/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/listingPublicCatalogFilter": catalogFilter,
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }), getIP: () => "" },
    "@/lib/popularTags": { getPopularListingTags: async n => { calls.push(n); return n === 200 ? tags : tags.slice(0, n); } },
  });
  const popular = async suffix => (await GET(new Request("https://example.invalid/api/search/popular-tags" + suffix))).json();
  assert.deepEqual((await popular("")).tags, tags.slice(0, 8));
  assert.deepEqual((await popular("?scope=header")).tags, tags.slice(0, 200).filter(tag => tag !== "bad_tag"));
  assert.deepEqual(calls, [8, 200]);
});

test("both header requests stop at the limiter before reading public tags or resolving the viewer", async () => {
  const limited = {
    safeRateLimit: async () => ({ success: false, reset: 1 }),
    rateLimitResponse: () => new Response(null, { status: 429 }),
    getIP: () => "",
  };
  const ports = {
    "@/lib/ratelimit": limited,
    "@/lib/privateResponse": responses,
    "@clerk/nextjs/server": { auth: () => assert.fail("unexpected viewer lookup") },
    "@/lib/popularTags": { getPopularListingTags: () => assert.fail("unexpected tag lookup") },
  };
  const response = await suggest("tray", null, { scope: "header" }, ports);
  assert.equal(response.status, 429);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  const { GET } = loadWithStubs("src/app/api/search/popular-tags/route.ts", ports);
  assert.equal((await GET(new Request("https://example.invalid/api/search/popular-tags?scope=header"))).status, 429);
});

test("header distinguishes an empty city catalog from a matching city", async () => {
  for (const cities of [[], [city]]) {
    const result = await suggest("walnut bowl under $49.95 in stock in Austin", async () => cities, { scope: "header" });
    assert.equal(result.partial, false);
    assert.deepEqual(result.areas, cities);
  }
});

test("the header returns only an available city after a hyphenated stock filter", async () => {
  const term = "in-stock lamp under $49.95 in Austin";
  const header = { scope: "header" };
  const data = await suggest(term, async () => [city, { ...city, name: "Other", slug: "other" }], header);
  assert.deepEqual(data.areas, [city]);
  assert.deepEqual((await suggest(term, async () => [], header)).areas, []);
});
