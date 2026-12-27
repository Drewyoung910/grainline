import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import * as tags from "../src/lib/tags.ts";
import * as suggestions from "../src/lib/searchSuggestionResults.ts";
import * as publicPaths from "../src/lib/publicPaths.ts";
import * as areas from "../src/lib/searchAreas.ts";
import * as display from "../src/lib/locationDisplay.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.BROWSE_LINKED_PRICE_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join("");
  return tree && typeof tree === "object" ? text(tree.props?.children) : "";
}

// Actual async Browse page, price parser, range helper and rendered branches.
// Auth, public catalog/projections and JSX are explicit ports; no database or
// browser is used and no claim is made about actual catalog authorization.
async function render(query, { total = 0, popularTags = [], featured = [], viewer = null, pieces = [], cards } = {}) {
  const calls = [];
  const observations = [];
  const money = loadWithStubs(source("src/lib/money.ts"));
  const Component = loadWithStubs(source("src/app/browse/page.tsx"), {
    react: { Suspense: "Suspense" }, "react/jsx-runtime": jsx,
    "next/link": { default: "a" },
    "next/navigation": { redirect: href => { throw new Error(`Unexpected redirect: ${href}`); } },
    "@prisma/client": { ListingType: { IN_STOCK: "IN_STOCK", MADE_TO_ORDER: "MADE_TO_ORDER" } },
    "@clerk/nextjs/server": { auth: async () => ({ userId: viewer ? "clerk-id" : null }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: viewer }) },
    "@/lib/favoriteAccess": { ownerFavoriteListingIds: async () => new Set() },
    "@/lib/searchCoverage": { countSearchResults: async (...args) => observations.push(args) },
    "@/components/BrowseQueryLink": { default: "query-link" },
    "@/lib/db": { prisma: {} },
    "@/lib/categories": loadWithStubs(source("src/lib/categories.ts")),
    "@/lib/queryParams": loadWithStubs(source("src/lib/queryParams.ts")),
    "@/lib/money": money,
    "@/lib/browsePriceInput": loadWithStubs("src/lib/browsePriceInput.ts", {
      "@/lib/listingPrice": loadWithStubs("src/lib/listingPrice.ts"),
    }),
    "@/lib/listingAvailabilityFilter": loadWithStubs(source("src/lib/listingAvailabilityFilter.ts")),
    "@/lib/listingPublicCatalogFilter": loadWithStubs(source("src/lib/listingPublicCatalogFilter.ts"), {
      "./textLength.ts": loadWithStubs(source("src/lib/textLength.ts")),
    }),
    "@/lib/searchAreas": areas,
    "@/lib/locationDisplay": display,
    "@/lib/cityCatalog": { citiesWithPieces: async () => [area] },
    "@/components/BrowseAreaPicker": { default: "area-picker" },
    "@/lib/popularTags": { getPopularListingTags: async () => popularTags },
    "@/lib/searchWordForms": { searchWordForms: word => [word] },
    "@/lib/searchSuggestionResults": suggestions, "@/lib/publicPaths": publicPaths,
    "@/lib/sellerRatingSummary": { getSellerRatingMap: async () => new Map() },
    "@/lib/sellerProfilePublicAccess": { sellerPublicListingCards: async (_, ids) =>
      cards ?? ids.map(listingId => ({ listingId, sellerProfileId: "maker" })) },
    "@/lib/tags": tags,
    "@/lib/sanitize": { normalizeDisplayNameForLookup: value => value },
    "@/lib/listingPublicCatalogAccess": {
      listingPublicCatalogPage: async (viewer, filter, offset, limit) => {
        calls.push({ viewer, filter, offset, limit });
        if (limit !== 4 && pieces.length) return { total: pieces.length, listings: pieces, categoryCounts: [] };
        // The primary text has no match. Simulate the popular read with two
        // hard bounds and assert the entire catalog request separately.
        const listings = limit === 4 ? featured.filter(row =>
          (filter.maxPriceCents === undefined || row.priceCents <= filter.maxPriceCents)
          && (filter.locationRadiusMiles === undefined || row.miles <= filter.locationRadiusMiles)
        ).map(row => ({ ...row, sellerId: "maker" })) : [];
        return { total: limit === 4 ? listings.length : total, listings, categoryCounts: [] };
      },
    },
    "@/components/FilterSidebar": { default: "filter-sidebar" },
    "@/components/MobileFilterBar": { default: "mobile-filters" },
    "@/components/FilterChipLink": { default: "filter-chip" },
    "@/components/SaveSearchButton": { default: "save-search" },
    "@/components/BrowsePendingQuery": { default: "pending-query" },
  }).default;
  const props = { searchParams: Promise.resolve(query) };
  const outer = Component(props);
  const content = nodes(outer).find(node => typeof node.type === "function" && node.type.name === "BrowseContent");
  assert.ok(content, "execute the actual server content under its normal Suspense wrapper");
  const tree = await content.type(content.props);
  return {
    calls, tree, observations,
    heading: text(nodes(tree).find(node => node.type === "h1")),
    alerts: nodes(tree).filter(node => node.props?.role === "alert").map(text),
    chips: nodes(tree).filter(node => node.type === "filter-chip"),
  };
}

for (const [price, expected] of [
  [{ min: "100000.01" }, "Prices cannot exceed $100,000."],
  [{ max: "200000" }, "Prices cannot exceed $100,000."],
  [{ min: "600000", max: "700000" }, "Prices cannot exceed $100,000."],
  [{ min: "500", max: "100" }, "Minimum price cannot exceed maximum price."],
  [{ min: "not-a-price" }, "Enter a price like $1,250 or 49.99."],
  [{ min: "1.234" }, "Enter a price like $1,250 or 49.99."],
  [{ min: "$1,250" }, "Use plain price amounts like 1250 or 49.99, then apply your price filters."],
]) {
  test(`linked price: ${JSON.stringify(price)} has an editable validation state, not an altered query`, async () => {
    const query = { q: "desk", view: "list", rating: "4.5", tag: ["oak", "desk"], ...price };
    const before = structuredClone(query);
    const f = await render(query, { popularTags: ["bowl"] });
    assert.equal(f.heading, "Adjust your price filters"); assert.deepEqual(f.alerts, [expected]);
    assert.deepEqual(f.calls, [], "a rejected price cannot authorize featured listings");
    assert.doesNotMatch(text(f.tree), /Featured listings|Try searching for/);
    assert.deepEqual(f.observations, []);
    assert.deepEqual(query, before, "do not rewrite linked criteria");
    assert.ok(nodes(f.tree).some(node => node.type === "filter-sidebar"));
    assert.ok(nodes(f.tree).some(node => node.type === "mobile-filters"));
    const priceChip = f.chips.find(node => node.props.removeKeys.includes("min"));
    assert.equal(priceChip?.props.label, "Price needs adjustment");
    assert.deepEqual(priceChip.props.removeKeys, ["min", "max"]);
    const removed = new URL(priceChip.props.href, "https://grainline.local").searchParams;
    assert.equal(removed.has("min"), false); assert.equal(removed.has("max"), false);
    assert.equal(removed.get("q"), "desk"); assert.equal(removed.get("view"), "list");
    assert.equal(removed.get("rating"), "4.5"); assert.deepEqual(removed.getAll("tag"), ["oak", "desk"]);
    assert.equal(nodes(f.tree).some(node => node.type === "save-search"), false);
  });
}

for (const [price, expected, label] of [
  [{ min: "0", max: "100000" }, { minPriceCents: 0, maxPriceCents: 10000000 }, "$0.00–$100,000.00"],
  [{ min: ".50", max: "1250.25" }, { minPriceCents: 50, maxPriceCents: 125025 }, "$0.50–$1,250.25"],
  [{ min: "100000" }, { minPriceCents: 10000000 }, "$100,000.00 and up"],
  [{ max: "49.99" }, { maxPriceCents: 4999 }, "Up to $49.99"],
]) {
  test(`linked price: valid ${JSON.stringify(price)} queries and displays exact original amounts`, async () => {
    const f = await render({ q: "desk", ...price });
    assert.deepEqual(f.calls[0].filter, { query: "desk", normalizedSellerQuery: "desk", ...expected, sort: "relevant" });
    assert.deepEqual(f.calls[1].filter, { ...expected, sort: "popular" });
    assert.deepEqual(f.alerts, []); assert.equal(f.heading, 'No pieces found for "desk"');
    assert.equal(f.chips.find(node => node.props.removeKeys.includes("min"))?.props.label, label);
  });
}

test("linked price: fractional catalog rating and radius stay exact and are not rounded for saved-search compatibility", async () => {
  const f = await render({ q: "desk", rating: "4.5", lat: "30.25", lng: "-97.75", radius: "25.5" });
  assert.equal(f.calls[0].filter.minimumSellerRating, 4.5);
  assert.equal(f.calls[0].filter.locationRadiusMiles, 25.5);
  assert.equal(f.calls[0].filter.locationLat, 30.25); assert.equal(f.calls[0].filter.locationLng, -97.75);
  assert.deepEqual(f.alerts, []);
  assert.ok(f.chips.some(node => node.props.label === "4.5+ stars"));
  assert.ok(f.chips.some(node => node.props.label === "Within 25.5 mi"));
});

test("linked price: unfiltered empty Browse retains its ordinary no-results explanation", async () => {
  const f = await render({}); assert.deepEqual(f.alerts, []);
  assert.equal(f.heading, "No pieces found"); assert.equal(f.chips.length, 0);
  assert.equal(f.calls.length, 2); assert.deepEqual(f.calls[0].filter, { sort: "newest" });
});

const area = { slug: "austin-tx", name: "Austin", state: "TX", lat: 0.12, lng: -0.24 };
const nearby = { area: area.slug, lat: "0.12", lng: "-0.24", radius: "50" };
for (const view of ["grid", "list"]) {
  test("filtered " + view + " shows a maker profile only for an exact visible shop without changing pieces", async () => {
    const query = { q: "oak hollow", ...nearby, max: "50", view };
    const pieces = [{ id: "sign", sellerId: "other" }, { id: "desk", sellerId: "oak" }];
    const cards = [
      { listingId: "sign", sellerProfileId: "other", displayName: "East Oak Hollow" },
      { listingId: "desk", sellerProfileId: "oak", displayName: "Oak Hollow" },
    ];
    const links = tree => nodes(tree).filter(n => n.props?.href?.startsWith("/seller/"));
    const f = await render(query, { pieces, cards });
    assert.deepEqual(links(f.tree).map(n => [text(n), n.props.href]), [["View maker Oak Hollow", "/seller/oak--oak-hollow"]]);
    assert.deepEqual(nodes(f.tree).filter(n => n.props?.l).map(n => n.props.l.id), ["sign", "desk"]);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].filter.locationRadiusMiles, 50);
    assert.equal(f.calls[0].filter.maxPriceCents, 5000);
    assert.deepEqual(f.observations, [[2, true]]);
    for (const available of [[cards[0]], [{ ...cards[0], displayName: "Oak Hollow" }, cards[1]]]) {
      assert.deepEqual(links((await render(query, { pieces, cards: available })).tree), []);
    }
  });
}

test("empty search suggestions drop only text matching and honor every explicit filter", async () => {
  const query = {
    ...nearby, q: "tray", tag: ["oak", "maple"], category: "KITCHEN", type: "IN_STOCK", ships: "3",
    min: "19", max: "49.95", rating: "4.5", sort: "price_asc", view: "list",
  };
  const f = await render(query, { viewer: "buyer", popularTags: ["tray", "bowl"], featured: [
    { id: "over", priceCents: 4996, miles: 1 }, { id: "far", priceCents: 2100, miles: 51 },
    { id: "inside", priceCents: 4995, miles: 50 },
  ] });
  assert.deepEqual(nodes(f.tree).filter(n => n.type?.name === "GridCard").map(n => n.props.l.id), ["inside"]);
  assert.deepEqual(f.calls[0].filter.partialTagMatches, ["tray"]);
  assert.deepEqual(f.calls[1], { viewer: "buyer", offset: 0, limit: 4, filter: {
    sort: "popular", selectedTags: ["oak", "maple"], category: "KITCHEN", listingType: "IN_STOCK",
    shipsWithinDays: 3, minPriceCents: 1900, maxPriceCents: 4995, minimumSellerRating: 4.5,
    locationLat: area.lat, locationLng: area.lng, locationRadiusMiles: 50,
  } });
  assert.deepEqual(f.observations, [[0, true]]);
  assert.equal(f.heading, 'No pieces found for "tray"');
  assert.ok(nodes(f.tree).some(n => n.props?.href === "/browse" && text(n) === "Browse all listings"));
});

test("suggested searches change only the text and reset the page", async () => {
  const f = await render({ ...nearby, q: "tray", max: "49.95", tag: ["oak", "maple"], page: "2" },
    { popularTags: ["bowl"] });
  const suggestion = nodes(f.tree).find(n => n.type === "query-link" && text(n) === "bowl");
  assert.deepEqual(suggestion?.props.changes, { q: "bowl" });
  const params = new URL(suggestion.props.href, "https://example.test").searchParams;
  assert.deepEqual(params.getAll("tag"), ["oak", "maple"]);
  params.delete("tag");
  assert.deepEqual(Object.fromEntries(params), { ...nearby, max: "49.95", q: "bowl" });

  // A newer filter edit can still be pending when the suggestion is clicked.
  const query = "q=tray&max=49.95&page=2";
  const links = [];
  const QueryLink = loadWithStubs("src/components/BrowseQueryLink.tsx", {
    "next/link": { default: "a" }, "react/jsx-runtime": jsx,
    "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => ({
      query, pendingParamsRef: { current: "q=tray&max=35&page=2" }, navigateQuery: q => links.push(q),
    }) },
    "@/lib/browsePendingQuery": loadWithStubs("src/lib/browsePendingQuery.ts"),
    "@/lib/photoMotion": { isPlainClick: () => true },
  }).default;
  const link = QueryLink(suggestion.props);
  assert.equal(link.props.href, "/browse?q=bowl&max=49.95");
  link.props.onClick({ preventDefault() {} });
  assert.deepEqual(links, ["q=bowl&max=35"]);
});

test("plain searches retain featured cards and filters alone cannot widen an empty result", async () => {
  const options = { featured: [{ id: "piece", priceCents: 5500, miles: 1 }], popularTags: ["bowl"] };
  const plain = await render({ q: "tray" }, options);
  assert.deepEqual(plain.calls[1].filter, { sort: "popular" });
  assert.match(text(plain.tree), /Featured listings/);
  assert.deepEqual(plain.observations, [[0, false]]);
  const onlyFilters = await render({ max: "29" }, options);
  assert.equal(onlyFilters.calls.length, 1);
  assert.doesNotMatch(text(onlyFilters.tree), /Featured listings|Try searching for/);
});

for (const total of [0, 2]) {
  test("a verified city can be changed or removed even with " + total + " results", async () => {
    const f = await render({
      ...nearby, q: "tray", type: "IN_STOCK", max: "49.95", tag: ["oak", "maple"], sort: "newest", view: "list",
    }, { total });
    assert.equal(f.calls[0].filter.locationLat, 0.12);
    const location = f.chips.find(node => node.props.removeKeys.includes("lat"));
    assert.equal(location.props.label, "Shops within 50 mi of Austin, TX");
    assert.deepEqual(location.props.removeKeys, ["lat", "lng", "radius", "area"]);
    const params = new URL(location.props.href, "https://example.test").searchParams;
    for (const key of ["lat", "lng", "radius", "area", "page"]) assert.equal(params.has(key), false);
    assert.deepEqual(params.getAll("tag"), ["oak", "maple"]);
    assert.equal(params.get("q"), "tray");
    assert.equal(params.get("max"), "49.95");
    assert.equal(params.get("type"), "IN_STOCK");
    assert.equal(params.get("sort"), "newest");
    assert.equal(params.get("view"), "list");
    const other = f.chips.find(node => node.props.removeKeys.includes("max"));
    assert.equal(new URL(other.props.href, "https://example.test").searchParams.get("area"), area.slug);
    assert.equal(nodes(f.tree).filter(node => node.type === "area-picker").length, 1);
  });
}
test("label only a verified center and use the actual chosen distance", async () => {
  for (const changes of [{ area: undefined }, { area: "unknown" }, { lat: "0.4" }, { lng: "1" }]) {
    const f = await render({ ...nearby, ...changes });
    const chip = f.chips.find(node => node.props.removeKeys.includes("lat"));
    assert.equal(chip.props.label, "Within 50 mi");
  }
  const f = await render({ ...nearby, radius: "25" });
  assert.equal(f.chips.find(node => node.props.removeKeys.includes("lat")).props.label, "Shops within 25 mi of Austin, TX");
});

test("removing a typed range keeps the chosen city, stock and product", async () => {
  const text = "tray between $19.01 and $99.90 in stock in Austin";
  const href = areas.selectedAreaHref(text, areas.areaChoices(text, [area])[0], [area]);
  const f = await render(Object.fromEntries(new URL(href, "https://example.test").searchParams));
  assert.deepEqual(f.alerts, []);
  assert.equal(f.calls[0].filter.minPriceCents, 1901);
  assert.equal(f.calls[0].filter.maxPriceCents, 9990);
  const price = f.chips.find(node => node.props.removeKeys.includes("min"));
  assert.equal(price.props.label, "$19.01–$99.90");
  assert.deepEqual(price.props.removeKeys, ["min", "max"]);
  const cleared = new URL(price.props.href, "https://example.test").searchParams;
  assert.deepEqual(Object.fromEntries(cleared), { ...nearby, type: "IN_STOCK", q: "tray" });
});

test("a saved maximum uses the same inclusive wording as the Browse chip", () => {
  const { savedSearchLabel, savedSearchHref } = loadWithStubs("src/lib/savedSearchPresentation.ts", {
    "@/lib/listingAvailabilityFilter": loadWithStubs("src/lib/listingAvailabilityFilter.ts"),
    "@/lib/money": loadWithStubs("src/lib/money.ts"),
    "@/lib/browseSortOptions": loadWithStubs("src/lib/browseSortOptions.ts"),
  });
  const search = { maxPrice: 4999, listingType: null, shipsWithinDays: null, tags: [] };
  assert.equal(savedSearchLabel(search), "up to $49.99");
  assert.equal(savedSearchHref(search), "/browse?max=49.99");
});

test("one unsupported cached tag cannot break Browse or displace a usable filter", async () => {
  const f = await render({ q: "dj", tag: ["oak", "dj-青", "dj-١"] }, {
    popularTags: ["dj_table", "dj table", "dj-🪵", "dj-⓿", "dj-table", "dj-青", "deck"],
  });
  assert.deepEqual(f.calls[0].filter.partialTagMatches, ["dj-table", "dj-青"]);
  for (const call of f.calls) assert.deepEqual(call.filter.selectedTags, ["oak", "dj-青", "dj-١"]);
  for (const type of ["filter-sidebar", "mobile-filters"]) {
    assert.deepEqual(nodes(f.tree).find(n => n.type === type).props.popularTags, ["dj-table", "dj-青", "deck"]);
  }
});

test("consecutive unsupported tags name the visible chip and keep other filters", async () => {
  const f = await render({ tag: ["DJ_⓿", "oak", "tray-⓿"], max: "400", page: "3" });
  const first = f.chips.find(n => n.props.removeTag === "dj-⓿");
  assert.equal(first.props.label, "dj ⓿");
  assert.equal(f.alerts[0], "The “dj ⓿” tag isn’t supported. Remove it to update your filters.");
  const next = new URL(first.props.href, "https://grainline.local").searchParams;
  assert.deepEqual(next.getAll("tag"), ["oak", "tray-⓿"]);
  assert.equal(next.has("page"), false);
  const second = await render({ tag: next.getAll("tag"), max: next.get("max") });
  assert.equal(second.alerts[0], "The “tray ⓿” tag isn’t supported. Remove it to update your filters.");
  assert.deepEqual([...f.calls, ...second.calls], []);
  const last = second.chips.find(n => n.props.removeTag === "tray-⓿");
  const clean = new URL(last.props.href, "https://grainline.local").searchParams;
  assert.deepEqual(clean.getAll("tag"), ["oak"]);
  assert.equal(clean.get("max"), "400");
});

test("an unsupported selected tag can be removed without silently broadening results", async () => {
  const f = await render({ q: "dj", tag: ["oak", "dj-⓿"], max: "500" });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.observations, []);
  assert.equal(f.heading, "Adjust your tag filters");
  assert.match(f.alerts[0], /“dj ⓿” tag isn’t supported/);
  const chip = f.chips.find(node => node.props.removeTag === "dj-⓿");
  const remaining = new URL(chip.props.href, "https://grainline.local").searchParams;
  assert.deepEqual(remaining.getAll("tag"), ["oak"]);
  assert.equal(remaining.get("q"), "dj");
  assert.equal(remaining.get("max"), "500");
});
