import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import * as vocabulary from "../src/lib/searchSuggestionPresentation.ts";
import * as tagMatches from "../src/lib/searchTagMatches.ts";
import * as tags from "../src/lib/tags.ts";
import * as suggestions from "../src/lib/searchSuggestionResults.ts";
import * as publicPaths from "../src/lib/publicPaths.ts";
import * as areas from "../src/lib/searchAreas.ts";
import * as display from "../src/lib/locationDisplay.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as catalogText from "../src/lib/catalogSearchText.ts";

const root = process.env.BROWSE_LINKED_PRICE_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) };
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
async function render(query, { total = 0, popularTags = [], featured = [], viewer = null, pieces = [], cards, cities = [area], catalog, shops = [] } = {}) {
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
    "@/lib/searchSuggestionPresentation": vocabulary,
    "@/lib/searchTagMatches": tagMatches,
    "@/lib/searchCoverage": { countSearchResults: async (...args) => observations.push(args) },
    "@/components/BrowseQueryLink": { default: "query-link" },
    "@/components/BrowseKeywords": { default: "keyword-editor" },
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
    "@/lib/cityCatalog": { citiesWithPieces: async () => cities },
    "@/components/BrowseAreaPicker": { default: "area-picker" },
    "@/lib/popularTags": { getPopularListingTags: async () => popularTags },
    "@/lib/catalogSearchText": catalogText,
    "@/lib/searchWordForms": { searchWordForms: word => [word] },
    "@/lib/searchSuggestionResults": suggestions, "@/lib/publicPaths": publicPaths,
    "@/lib/sellerRatingSummary": { getSellerRatingMap: async () => new Map() },
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicNameSuggestions: async () => { if (shops instanceof Error) throw shops; return shops; },
      sellerPublicListingCards: async (_, ids) =>
      cards ?? ids.map(listingId => ({ listingId, sellerProfileId: "maker" })) },
    "@/lib/tags": tags,
    "@/lib/sanitize": { normalizeDisplayNameForLookup: value => value },
    "@/lib/listingPublicCatalogAccess": {
      listingPublicCatalogPage: async (viewer, filter, offset, limit) => {
        calls.push({ viewer, filter, offset, limit });
        if (catalog) return catalog(filter, offset, limit);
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
    const pieces = [{ id: "sign", title: "Sign", sellerId: "other" }, { id: "desk", title: "Desk", sellerId: "oak" }];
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
  assert.ok(nodes(f.tree).some(n => n.props?.href === "/browse?view=list" && text(n) === "Browse all listings"));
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

const joined = tree => nodes(tree).find(n => n.type === "query-link" && n.props.forQuery);
const feature = { id: "one", title: "Oak Litter Box Cabinet", priceCents: 4995, miles: 50 };

test("a joined word offers its exact spacing without changing search, location or price", async () => {
  const query = { ...nearby, q: "litterbox", min: "19", max: "49.95", tag: ["oak", "maple"], type: "IN_STOCK", sort: "price_asc", view: "list" };
  const f = await render(query, { featured: [feature], viewer: "buyer", popularTags: ["litter-box", "chair"] });
  const choice = joined(f.tree);
  assert.equal(choice?.props.changes.q, "litter box");
  assert.equal(choice.props.prefetch, false);
  assert.equal(f.heading, 'No pieces found for "litterbox"');
  assert.deepEqual(f.observations, [[0, true]]);
  assert.deepEqual(f.calls.map(c => c.viewer), ["buyer", "buyer"]);
  assert.deepEqual(f.calls[1], { viewer: "buyer", offset: 0, limit: 4, filter: {
    sort: "popular", selectedTags: query.tag, listingType: "IN_STOCK", minPriceCents: 1900, maxPriceCents: 4995,
    locationLat: area.lat, locationLng: area.lng, locationRadiusMiles: 50,
  } });
  const params = new URL(choice.props.href, "https://example.test").searchParams;
  assert.deepEqual(params.getAll("tag"), query.tag);
  for (const [key, value] of Object.entries(query)) {
    if (key !== "tag") assert.equal(params.get(key), key === "q" ? "litter box" : value);
  }
  assert.equal(nodes(f.tree).filter(n => n.type === "query-link" && text(n).includes("litter box")).length, 1);
});

test("a spacing offer respects newer filters and cannot replace a new query", async () => {
  const f = await render({ q: "PiCtUreFrame" }, { featured: [{ ...feature, title: "Walnut Picture-Frame" }] });
  const choice = joined(f.tree);
  assert.equal(choice?.props.changes.q, "picture frame");
  const sent = [], pendingParamsRef = { current: "q=PiCtUreFrame&max=35&page=2" };
  let query = "q=PiCtUreFrame&max=50";
  const Link = loadWithStubs("src/components/BrowseQueryLink.tsx", {
    "next/link": { default: "a" },
    "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => ({
      query, pendingParamsRef, navigateQuery: value => sent.push(value),
    }) },
    "@/lib/browsePendingQuery": loadWithStubs("src/lib/browsePendingQuery.ts"),
    "@/lib/photoMotion": { isPlainClick: () => true },
  }).default;
  const link = Link(choice.props);
  link.props.onClick({ preventDefault() {} });
  assert.deepEqual(sent, ["q=picture+frame&max=35"]);
  pendingParamsRef.current = "q=bench";
  link.props.onClick({ preventDefault() {} });
  assert.equal(sent.length, 1);
  query = "q=bench";
  assert.equal(Link(choice.props), null);
});

test("an offered pair can end with a comma but never split across one", async () => {
  const choice = async (q, title) => joined((await render({ q }, { featured: [{ ...feature, title }] })).tree);
  assert.equal((await choice("litterbox", "Cat Litter Box, Walnut"))?.props.changes.q, "litter box");
  assert.equal((await choice("pictureframe", "Picture-Frame, White Oak"))?.props.changes.q, "picture frame");
  for (const title of ["Litter, Box", "Litter,Box", "Litter Box,Walnut", "Litter Boxwood, Oak"]) {
    assert.equal(await choice("litterbox", title), undefined);
  }
  assert.equal(await choice("notable", "No table, Not able"), undefined);
});

test("a spacing choice stays in place through its own navigation without a second request", async () => {
  const choice = joined((await render({ q: "litterbox" }, { featured: [feature] })).tree);
  const pending = await import("../src/lib/browsePendingQuery.ts");
  const initial = "q=litterbox&max=55";
  const owner = pending.createBrowsePendingQuery(initial);
  const ref = { current: initial };
  const pushed = [];
  const Link = loadWithStubs("src/components/BrowseQueryLink.tsx", {
    "next/link": { default: "a" },
    "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => ({
      query: ref.current, pendingParamsRef: ref,
      navigateQuery(next) { ref.current = owner.request(next); pushed.push(next); },
    }) },
    "@/lib/browsePendingQuery": pending,
    "@/lib/photoMotion": loadWithStubs("src/lib/photoMotion.ts"),
  }).default;
  const click = (link, extra = {}) => {
    let stopped = false;
    link.props.onClick({ button: 0, preventDefault() { stopped = true; }, ...extra });
    return stopped;
  };
  const first = Link(choice.props);
  assert.equal(click(first, { metaKey: true }), false);
  assert.equal(pushed.length, 0);
  ref.current = owner.request("q=litterbox&max=35&page=2&tag=oak&tag=ash");
  assert.equal(click(first), true);
  const target = "q=litter+box&max=35&tag=oak&tag=ash";
  assert.deepEqual(pushed, [target]);
  const waiting = Link(choice.props);
  assert.equal(waiting?.type, first.type);
  assert.equal(waiting.props.href, "/browse?" + target);
  assert.equal(waiting.props["aria-busy"], true);
  assert.equal(click(first), true);
  assert.equal(click(waiting), true);
  for (const stale of ["q=bench", "", "q=litterbox&q=bench", "q=litter+box&q=bench"]) {
    ref.current = owner.request(stale);
    assert.equal(click(first), true);
    assert.equal(Link(choice.props), null);
  }
  ref.current = owner.reset(initial);
  assert.equal(Link(choice.props).props.href, first.props.href);
  assert.equal(click(waiting), true);
  assert.deepEqual(pushed, [target]);
});

test("spacing offers require one eligible title phrase, no real hits and no letter edits", async () => {
  const q = { ...nearby, q: "litterbox", max: "49.95" };
  for (const query of [{ ...q, radius: "49" }, { ...q, max: "49.94" }, { ...q, max: "bad" },
      { ...q, lat: "bad" }, { ...q, page: "2" }, { ...q, q: "litterbox under $500" }]) {
    assert.equal(joined((await render(query, { featured: [feature] })).tree), undefined);
  }
  const fixtures = [
    { featured: [feature], cards: [] }, { popularTags: ["litter-box"] },
    { featured: [feature], pieces: [{ id: "hit", title: "Litterbox", sellerId: "maker" }] },
  ];
  for (const options of fixtures) assert.equal(joined((await render(q, options)).tree), undefined);
  for (const [typed, title] of [["notable", "No table not able"], ["litterbox", "Litter and box"],
    ["cabnet", "Cabinet"], ["furnture", "Pine Furniture"], ["credensa", "Cherry Credenza"],
    ["canes", "Canoes"], ["caster", "Coaster"], ["litterbox", "Litter Boxwood"]]) {
    assert.equal(joined((await render({ q: typed }, { featured: [{ ...feature, title }] })).tree), undefined);
  }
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
    assert.ok(!nodes(f.tree).some(node => node.type === "area-picker"));
    for (const type of ["mobile-filters", "filter-sidebar"]) {
      const panel = nodes(f.tree).find(node => node.type === type);
      assert.equal(panel.props.areaName, "Austin, TX");
      assert.equal(panel.props.cityHint, undefined);
    }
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

test("only guests with an active distance filter see a linked warning before saving", async () => {
  const notice = "Signing in clears your location filter. Set it again before saving.";
  const label = node => node.type === "p" && text(node) === notice;
  for (const [location, viewer, show] of [
    [nearby, null, true], [{ ...nearby, area: undefined }, null, true],
    [{}, null, false], [{ area: area.slug }, null, false],
    [{ ...nearby, radius: undefined }, null, false], [nearby, "buyer", false],
  ]) {
    const query = { q: "cutting board", max: "49.95", type: "IN_STOCK", ...location };
    const page = await render(query, { viewer, total: 1 });
    const elements = nodes(page.tree);
    const notes = elements.filter(label);
    assert.equal(notes.length, show ? 1 : 0);
    const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined));
    const Button = loadWithStubs(source("src/components/SaveSearchButton.tsx"), {
      "react/jsx-runtime": jsx,
      react: { useState: value => [value, () => {}], useEffect: () => {}, useRef: current => ({ current }) },
      "next/navigation": { useSearchParams: () => params },
      "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => ({ query: params.toString() }) },
      "@/components/Toast": { useToast: () => ({ toast() {} }) },
    }).default;
    const button = Button(elements.find(node => node.type === "save-search").props);
    const description = button.props["aria-describedby"];
    assert.equal(description, notes[0]?.props.id);
    if (show) assert.ok(description && elements.filter(node => node.props?.id === description).length === 1);
  }
  assert.equal(nodes((await render({ ...nearby, q: "tray" })).tree).some(label), true);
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

const firstTwenty = Array.from({ length: 20 }, (_, i) => "desk-" + i);
const crowded = [...firstTwenty, "walnut-desk"];

test("an exact popular phrase outside the hint limit can recover an empty search with the same filters", async () => {
  const query = {
    q: "walnut desk", ...nearby, max: "50", min: "10", type: "IN_STOCK", ships: "3",
    tag: ["oak"], category: "FURNITURE", rating: "4.5", sort: "price_asc",
  };
  const piece = { id: "bureau", title: "Blackwood bureau", sellerId: "maker" };
  const f = await render(query, { viewer: "buyer", popularTags: crowded, catalog: filter => {
    const listings = filter.partialTagMatches?.includes("walnut-desk") ? [piece] : [];
    return { total: listings.length, listings, categoryCounts: [] };
  } });
  assert.deepEqual(f.calls[0].filter.partialTagMatches, firstTwenty);
  assert.equal(f.calls.length, 2);
  const primary = f.calls[0];
  assert.equal(primary.viewer, "buyer");
  assert.equal(primary.filter.maxPriceCents, 5000);
  assert.equal(primary.filter.listingType, "IN_STOCK");
  assert.deepEqual(f.calls[1], {
    ...primary, filter: { ...primary.filter, partialTagMatches: ["walnut-desk"] },
  });
  assert.deepEqual(nodes(f.tree).filter(node => node.props?.l).map(node => node.props.l.id), ["bureau"]);
  assert.deepEqual(f.observations, [[1, true]]);
});

test("existing matches keep all 20 hints even on an out-of-range page", async () => {
  const f = await render({ q: "walnut desk", page: "10" }, { popularTags: crowded, total: 200 });
  assert.deepEqual(f.calls.map(c => c.offset), [216, 192]);
  for (const call of f.calls) assert.deepEqual(call.filter.partialTagMatches, firstTwenty);
  assert.deepEqual(f.observations, []);
});

test("a recovered keyword page keeps its exact hint when clamped", async () => {
  const f = await render({ q: "walnut desk", page: "4" }, { popularTags: crowded, catalog: filter => ({
    total: filter.partialTagMatches?.includes("walnut-desk") ? 40 : 0, listings: [], categoryCounts: [],
  }) });
  assert.deepEqual(f.calls.map(c => [c.offset, c.filter.partialTagMatches]), [
    [72, firstTwenty], [72, ["walnut-desk"]], [24, ["walnut-desk"]],
  ]);
  assert.deepEqual(f.observations, []);
});

test("only an omitted exact public tag justifies another keyword read", async () => {
  for (const popularTags of [firstTwenty, ["walnut-desk", ...firstTwenty], [...firstTwenty, "walnut-desk-lamp", "walnut_desk"]]) {
    const f = await render({ q: "walnut desk" }, { popularTags });
    assert.deepEqual(f.calls.map(c => c.limit), [24, 4]);
  }
  const invalid = await render({ q: "walnut desk", max: "25", min: "50" }, { popularTags: crowded });
  assert.deepEqual(invalid.calls, []);
  const miss = await render({ q: "walnut desk", max: "50" }, { popularTags: crowded });
  assert.deepEqual(miss.calls.map(c => [c.limit, c.filter.maxPriceCents]), [[24, 5000], [24, 5000], [4, 5000]]);
  assert.deepEqual(miss.observations, [[0, true]]);
});

test("the extra hint stays within portable slug characters without changing existing Unicode hints", async () => {
  const popularTags = ["dj-青", ...Array.from({ length: 19 }, (_, i) => "dj-" + i), "dj-ᛮ"];
  const f = await render({ q: "dj ᛮ" }, { popularTags });
  assert.deepEqual(f.calls[0].filter.partialTagMatches, popularTags.slice(0, 20));
  assert.deepEqual(f.calls.map(c => c.limit), [24, 4]);
});

test("a failed catalog read is never treated as an empty result or a reason to discard filters", async () => {
  for (const failureAt of [1, 2]) {
    let reads = 0;
    await assert.rejects(render({ q: "walnut desk", max: "50" }, {
      popularTags: crowded,
      catalog: filter => {
        assert.equal(filter.maxPriceCents, 5000);
        if (++reads === failureAt) throw new Error("catalog unavailable");
        return { total: 0, listings: [], categoryCounts: [] };
      },
    }), /catalog unavailable/);
    assert.equal(reads, failureAt);
  }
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

// Keep a single edited input across server renders. New defaultValue props
// don't overwrite a dirty field. Commit its ref before running layout effects.
function keywordEditor(initial) {
  const refs = [], requests = [];
  const pendingParamsRef = { current: initial };
  const input = { setCustomValidity(message) { this.error = message; }, reportValidity() {} };
  let index, layout, tree, field, applyingArea, applyingLocal;
  const Editor = loadWithStubs(source("src/components/BrowseKeywords.tsx"), {
    react: {
      useRef(value) { return refs[index++] ??= { current: value }; },
      useLayoutEffect(run) { layout = run; },
    },
    "react/jsx-runtime": jsx,
    "@/lib/queryParams": loadWithStubs(source("src/lib/queryParams.ts")),
    "@/lib/browsePendingQuery": loadWithStubs(source("src/lib/browsePendingQuery.ts")),
    "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => ({
      query: pendingParamsRef.current, pendingParamsRef, applyingArea, applyingLocal,
      navigateQuery(next) { pendingParamsRef.current = next; requests.push(next); },
    }) },
  }).default;
  function commit(query, pending = query, city = false, local = false) {
    applyingLocal = local;
    applyingArea = city;
    pendingParamsRef.current = pending;
    const params = new URLSearchParams(query);
    const q = params.get("q") ?? "";
    params.delete("q");
    index = 0;
    tree = nodes(Editor({ q, filters: params.toString() }));
    field = tree.find(n => n.type === "input" && n.props.name === "q").props;
    input.value ??= field.defaultValue;
    field.ref.current = input;
    layout();
  }
  commit(initial);
  return {
    input, requests, commit, pendingParamsRef,
    type(value) { input.value = value; field.onInput({ currentTarget: input }); },
    submit() {
      tree.find(n => n.type === "form").props.onSubmit({
        preventDefault() {}, currentTarget: { elements: { namedItem: name => name === "q" ? input : null } },
      });
    },
    hidden() {
      const form = tree.find(n => n.type === "form");
      assert.equal(form.props.action, "/browse");
      assert.equal(form.props.method, "get");
      return new URLSearchParams(nodes(form).filter(n => n.type === "input" && n.props.type === "hidden")
        .map(n => [n.props.name, n.props.value]));
    },
    busy: () => tree.find(n => n.type === "button").props["aria-disabled"],
  };
}

test("a keyword edit keeps newer typing through a delayed response and follows Back", () => {
  const start = "q=oak&max=75";
  const f = keywordEditor(start);
  f.type("elm"); f.submit();
  f.commit(start, f.requests[0]);
  const pending = f.busy();
  f.type("elm burl"); f.submit();
  assert.equal(f.requests.length, 1);
  f.commit(f.requests[0]);
  assert.equal(f.input.value, "elm burl");
  assert.equal(pending, true);
  assert.equal(f.busy(), false);
  f.submit();
  assert.equal(new URLSearchParams(f.requests[1]).get("q"), "elm burl");
  f.commit(f.requests[1]);
  f.commit(start);
  assert.equal(f.input.value, "oak");
});

test("keyword edits count normalized characters and use the latest filters when clearing text", () => {
  const f = keywordEditor("q=oak&max=75");
  f.type("ﬃ".repeat(67)); f.submit(); // 201 letters after normalization
  assert.ok(f.input.error);
  assert.equal(f.requests.length, 0);
  const q = "🪵".repeat(200);
  f.type(q); f.submit();
  assert.equal(f.input.error, "");
  assert.equal(new URLSearchParams(f.requests[0]).get("q"), q);
  f.commit(f.requests[0]);
  f.type("  ");
  const latest = new URLSearchParams({ ...nearby, max: "49.95", type: "IN_STOCK" });
  latest.append("tag", "oak"); latest.append("tag", "maple");
  const pending = new URLSearchParams(latest);
  pending.set("q", q); pending.set("sort", "relevant"); pending.set("page", "2");
  f.pendingParamsRef.current = pending.toString();
  f.submit();
  assert.deepEqual([...new URLSearchParams(f.requests[1])], [...latest]);
});

test("the keyword form keeps explicit Newest and both tags when adding words without JavaScript", async () => {
  const f = await render({ max: "49.95", tag: ["oak", "maple"], sort: "newest" });
  const editor = nodes(f.tree).find(node => node.type === "keyword-editor");
  const filters = keywordEditor(editor.props.filters).hidden();
  assert.equal(filters.get("sort"), "newest");
  assert.deepEqual(filters.getAll("tag"), ["oak", "maple"]);
  assert.equal(filters.get("max"), "49.95");
  assert.equal(filters.has("q"), false);
});

test("the open keyword editor keeps its row identity as filtered results run out and return", async () => {
  async function identity(q, pieces) {
    const { tree } = await render({ ...nearby, q, max: "49.95" }, { pieces });
    const all = nodes(tree);
    const row = all.find(n => n.props?.["aria-label"] === "Active filters");
    assert.ok(nodes(row).some(n => n.type === "keyword-editor"));
    const siblings = all.find(n => Array.isArray(n.props?.children) && n.props.children.includes(row)).props.children;
    return row.key ?? siblings.indexOf(row);
  }
  const hit = [{ id: "listing", title: "Elm burl", sellerId: "maker" }];
  assert.equal(await identity("elm", hit), await identity("ash", []));
});

test("the guest can clear keywords with only a saved radius and gets warned before losing the final filter", async () => {
  const point = { lat: "0.12", lng: "-0.24", radius: "25" }; // coincides with a catalog center, no slug
  const page = await render(point, { total: 1 });
  const list = nodes(page.tree);
  const save = list.find(n => n.type === "save-search");
  assert.equal(save.props.signedIn, false);
  const note = list.filter(n => n.props?.id && n.props.id === save.props.describedBy);
  assert.equal(note.length, 1, "Guest Save must explain the loss of the only active criterion");
  assert.match(text(note[0]), /location filter/i);
  assert.deepEqual(page.chips.map(n => n.props.label), ["Within 25 mi"]);
  for (const kind of ["filter-sidebar", "mobile-filters"]) {
    assert.equal(list.find(n => n.type === kind).props.areaName, undefined);
  }
  const edit = keywordEditor("q=lamp&sort=relevant&page=2&" + new URLSearchParams(point));
  edit.type(""); edit.submit();
  assert.deepEqual(edit.requests, [new URLSearchParams(point).toString()]);
  const editor = list.find(n => n.type === "keyword-editor");
  assert.deepEqual([...keywordEditor(editor.props.filters).hidden()], [...new URLSearchParams(point)]);

  const { signInPathForRedirect } = await import("../src/lib/internalReturnUrl.ts");
  const destination = new URL(signInPathForRedirect("/browse?" + edit.requests[0]), "https://example.test");
  assert.equal(destination.searchParams.get("redirect_url"), "/browse");
  const after = await render({}, { viewer: "signed-in", total: 1 });
  assert.equal(after.chips.length, 0);
  assert.ok(!nodes(after.tree).some(n => n.type === "save-search" || n.type === "keyword-editor"));
});

for (const total of [0, 2]) {
  test("Browse omits the city list and only offers a typed city inside the filters, total " + total, async () => {
    for (const q of ["", "walnut table", "walnut table in Austin", "made in Austin", "table not in Austin"]) {
      const f = await render({ q }, { total });
      assert.ok(!nodes(f.tree).some(node => node.type === "area-picker"));
      assert.equal(f.calls[0].filter.locationRadiusMiles, undefined);
      for (const type of ["mobile-filters", "filter-sidebar"]) {
        const panel = nodes(f.tree).find(node => node.type === type);
        assert.deepEqual(panel.props.cityHint, q === "walnut table in Austin"
          ? { area, query: q, label: "Within 50 mi of Austin, TX" } : undefined);
      }
    }
  });
}

test("ambiguous, repeated and already located queries get no fallback city in filters", async () => {
  const q = "trays in Austin";
  for (const [query, cities] of [
    [{ q }, [area, { ...area, state: "MN", slug: "austin-mn" }]],
    [{ q: [q, "other"] }, [area]],
    [{ q, ...nearby }, [area]],
    [{ q: "in Austin", max: ["20", "80"] }, [area]],
    [{ q, lat: "44" }, [area]],
  ]) {
    const f = await render(query, { cities });
    for (const type of ["mobile-filters", "filter-sidebar"]) {
      assert.equal(nodes(f.tree).find(node => node.type === type).props.cityHint, undefined);
    }
  }
});

for (const when of ["before", "during"]) {
  test("keep a keyword draft started " + when + " a typed city selection", () => {
    const original = "q=tray+in+Austin&tag=oak&tag=walnut&max=49.95&type=IN_STOCK&page=3";
    const selected = "q=tray&tag=oak&tag=walnut&max=49.95&type=IN_STOCK&area=austin-tx&lat=0.12&lng=-0.24&radius=50";
    const f = keywordEditor(original);
    if (when === "before") f.type("elm shelf");
    f.commit(original, selected);
    if (when === "during") f.type("elm shelf");
    assert.equal(f.busy(), true);
    f.submit();
    assert.equal(f.requests.length, 0);
    f.commit(selected, selected, true);
    assert.equal(f.input.value, "elm shelf");
    f.submit();
    const next = new URLSearchParams(selected);
    next.set("q", "elm shelf");
    assert.deepEqual([...new URLSearchParams(f.requests[0])], [...next]);
    f.commit(f.requests[0]);
    f.commit(original);
    assert.equal(f.input.value, "tray in Austin");
  });
}

test("an untouched field follows the area while a deliberately cleared draft stays blank", () => {
  const start = "q=tray+in+Austin&tag=oak";
  const choice = "q=tray&tag=oak&area=austin-tx&lat=0.12&lng=-0.24&radius=50";
  const clean = keywordEditor(start);
  clean.commit(choice, choice, true);
  assert.equal(clean.input.value, "tray");
  const cleared = keywordEditor(start);
  cleared.type("");
  cleared.commit(choice, choice, true);
  assert.equal(cleared.input.value, "");
  cleared.commit(start);
  assert.equal(cleared.input.value, "tray in Austin");
  cleared.type("unsent");
  cleared.commit(choice); // Same URL from history or a fresh header search.
  assert.equal(cleared.input.value, "tray");
});

test("empty Browse can save a valid search or drop only its keywords", async () => {
  const query = {
    q: "chair", page: "4", view: "list", sort: "price_desc", tag: ["oak", "desk"],
    min: "25", max: "500", lat: "32.1", lng: "-101.2", radius: "15", type: "IN_STOCK",
  };
  const { tree } = await render(query);
  assert.equal(nodes(tree).filter(n => n.type === "save-search").length, 1);
  const remove = nodes(tree).find(n => n.type === "query-link" && n.props.removeKeys?.includes("q"));
  const target = new URL(remove.props.href, "https://example.test").searchParams;
  assert.deepEqual(target.getAll("tag"), query.tag);
  assert.ok(!target.has("q") && !target.has("page"));
  for (const key of ["view", "sort", "min", "max", "lat", "lng", "radius", "type"]) {
    assert.equal(target.get(key), query[key]);
  }
  for (const criteria of [{ q: "chair" }, { min: "15" }]) {
    const f = await render(criteria);
    assert.equal(nodes(f.tree).filter(n => n.type === "save-search").length, 1);
    assert.doesNotMatch(text(f.tree), /Remove keywords/);
  }
});

test("clear tags broadens a mixed search without dropping price, query or layout", async () => {
  const tag = ["oak", "ash"];
  const clear = tree => nodes(tree).find(n => n.type === "query-link" && text(n) === "Clear tags");
  const { tree } = await render({ q: "desk", min: "500", view: "list", tag });
  const link = clear(tree);
  assert.deepEqual(link.props.removeKeys, ["tag"]);
  const target = new URL(link.props.href, "https://example.test").searchParams;
  assert.equal(target.get("q"), "desk");
  assert.equal(target.get("view"), "list");
  assert.equal(Number(target.get("min")), 500);
  assert.equal(target.has("tag"), false);
  assert.equal(clear((await render({ tag })).tree), undefined);
});

test("empty local results widen one step without changing the center or resetting other choices", async () => {
  const query = { q: "desk", tag: ["oak", "ash"], lat: "0.0000001", lng: "0", view: "list",
    category: "FURNITURE", sort: "price_asc", min: "5", max: "200" };
  for (const [radius, target] of [["1", "10"], ["10", "25"], ["25.5", "50"], ["50", "100"], ["100"], ["500"]]) {
    const f = await render({ ...query, radius, page: "8" });
    const link = nodes(f.tree).find(n => n.type === "query-link" && n.props.changes?.radius);
    assert.equal(f.calls.length, 2, "only results and existing recommendations");
    assert.equal(link?.props.changes.radius, target);
    if (!target) continue;
    const params = new URL(link.props.href, "https://grainline.local").searchParams;
    assert.equal(params.has("page"), false);
    assert.equal(params.get("radius"), target);
    for (const [key, value] of Object.entries(query)) {
      assert.deepEqual(params.getAll(key), [value].flat());
    }
  }
});

test("starting over after an empty search retains the chosen results layout only", async () => {
  for (const view of ["grid", "list"]) {
    const { tree } = await render({ view, q: "mahogany", min: "99", sort: "price_desc" });
    const link = nodes(tree).find(node => node.type === "a" && text(node) === "Browse all listings");
    assert.equal(link.props.href, view === "list" ? "/browse?view=list" : "/browse");
  }
});

test("a wider search needs the original location and keeps newer price edits", async () => {
  const location = { ...nearby, q: "tray", max: "50", page: "2" };
  const f = await render(location);
  const widen = nodes(f.tree).find(n => n.props?.changes?.radius);
  assert.equal(widen.props.changes.radius, "100");
  const target = new URL(widen.props.href, "https://example.test").searchParams;
  assert.equal(target.get("area"), nearby.area);
  const query = new URLSearchParams(location).toString();
  const pendingParamsRef = { current: query };
  const links = [];
  const QueryLink = loadWithStubs("src/components/BrowseQueryLink.tsx", {
    "next/link": { default: "a" }, "react/jsx-runtime": jsx,
    "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => ({
      query, pendingParamsRef, navigateQuery: q => links.push(q),
    }) },
    "@/lib/browsePendingQuery": loadWithStubs("src/lib/browsePendingQuery.ts"),
    "@/lib/photoMotion": { isPlainClick: () => true },
  }).default;
  const link = QueryLink(widen.props);
  for (const next of [{ q: "tray" }, { ...location, lat: "10" }, { ...location, radius: "10" }]) {
    pendingParamsRef.current = new URLSearchParams(next).toString();
    link.props.onClick({ preventDefault() {} });
  }
  assert.deepEqual(links, []);
  pendingParamsRef.current = new URLSearchParams({ ...location, max: "30" }).toString();
  link.props.onClick({ preventDefault() {} });
  assert.equal(links.length, 1);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(links[0])), { ...nearby, q: "tray", max: "30", radius: "100" });
});

test("unusable distance and price links never offer to save or widen an empty search", async () => {
  for (const query of [{}, { q: "tray", lat: "0" }, { q: "tray", ...nearby, max: "-1" }, { ...nearby, radius: "501" }]) {
    const f = await render(query);
    assert.equal(nodes(f.tree).some(n => n.type === "save-search" || n.props?.changes?.radius), false);
  }
  const guest = await render({ ...nearby, q: "tray" });
  const list = nodes(guest.tree);
  const button = list.find(n => n.type === "save-search");
  assert.equal(button.props.signedIn, false);
  assert.ok(button.props.describedBy);
  assert.equal(list.filter(n => n.props?.id === button.props.describedBy).length, 1);
});

test("a typed city needs a public catalog match on both Browse panels", async () => {
  const query = { q: "walnut bowl in Austin", max: "49.95", type: "IN_STOCK" };
  for (const cities of [[], [area]]) {
    const { calls, tree } = await render(query, { cities });
    const filter = calls[0].filter;
    assert.deepEqual([filter.query, filter.maxPriceCents, filter.listingType, filter.locationRadiusMiles],
      [query.q, 4995, query.type, undefined]);
    for (const type of ["filter-sidebar", "mobile-filters"]) {
      const panel = nodes(tree).find(node => node.type === type);
      assert.deepEqual(panel.props.cityHint, cities.length
        ? { area, query: query.q, label: "Within 50 mi of Austin, TX" } : undefined);
    }
  }
});

test("new typing during an ordinary suggestion survives until applied with the same filters", async () => {
  const initial = { ...nearby, q: "basket", max: "49.95", type: "IN_STOCK" };
  const result = await render(initial, { popularTags: ["desk"] });
  const choice = nodes(result.tree).find(n => n.type === "query-link" && n.props.changes?.q === "desk");
  const start = new URLSearchParams(initial).toString();
  const pending = await import("../src/lib/browsePendingQuery.ts");
  const owner = pending.createBrowsePendingQuery(start);
  const editor = keywordEditor(start);
  const QueryLink = loadWithStubs("src/components/BrowseQueryLink.tsx", {
    "next/link": { default: "a" },
    "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => ({
      query: start, pendingParamsRef: editor.pendingParamsRef,
      navigateQuery(value) { editor.pendingParamsRef.current = owner.request(value); },
    }) },
    "@/lib/browsePendingQuery": pending,
    "@/lib/photoMotion": loadWithStubs("src/lib/photoMotion.ts"),
  }).default;
  QueryLink(choice.props).props.onClick({ button: 0, preventDefault() {} });
  const next = editor.pendingParamsRef.current;
  assert.equal(new URLSearchParams(next).get("q"), "desk");
  editor.commit(start, next);
  editor.type("walnut cabinet");
  editor.submit();
  assert.deepEqual(editor.requests, []);
  editor.commit(next, next, false, true);
  assert.equal(editor.input.value, "walnut cabinet");
  editor.submit();
  assert.deepEqual(Object.fromEntries(new URLSearchParams(editor.requests[0])), { ...initial, q: "walnut cabinet" });
});

test("an edit after the latest choice survives an intermediate URL and a deliberately blank draft", () => {
  const start = "q=basket", intermediate = "q=tray", next = "q=desk";
  const editor = keywordEditor(start);
  editor.commit(start, intermediate);
  editor.commit(start, next);
  editor.type("");
  editor.commit(intermediate, next, false, true);
  assert.equal(editor.input.value, "");
  editor.commit(next, next, false, true);
  assert.equal(editor.input.value, "");
});

test("history, cancelled choices and typing before a choice still follow the destination", () => {
  const start = "q=basket", next = "q=desk";
  for (const event of ["history", "cancelled", "before", "different"]) {
    const editor = keywordEditor(start);
    if (event === "before") editor.type("earlier draft");
    editor.commit(start, next);
    if (event !== "before") editor.type("later draft");
    if (event === "cancelled") editor.commit(start);
    const actual = event === "different" ? "q=lamp" : next;
    editor.commit(actual, actual, false, event === "before" || event === "cancelled");
    assert.equal(editor.input.value, event === "different" ? "lamp" : "desk", event);
  }
});

const boxHint = { featured: [{ ...feature, title: "Cat Litter Box, Walnut" }] };
const termWithArea = "litterbox between $19.01 and $99.90 in stock in Austin";
const URLFor = href => new URL(href, "https://example.test").searchParams;

async function joint(initial, committed) {
  const p = await import("../src/lib/browsePendingQuery.ts");
  const owner = p.createBrowsePendingQuery(initial), sent = [], ref = { current: initial };
  function navigateQuery(next) { sent.push(next); ref.current = owner.request(next); }
  const Link = loadWithStubs("src/components/BrowseQueryLink.tsx", {
    "next/link": { default: "a" },
    "next/navigation": { useSearchParams: () => new URLSearchParams(committed?.() ?? ref.current) },
    "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => ({
      query: ref.current, pendingParamsRef: ref, navigateQuery,
    }) },
    "@/lib/browsePendingQuery": p,
    "@/lib/photoMotion": loadWithStubs("src/lib/photoMotion.ts"),
  }).default;
  function click(link) {
    let prevented = false;
    link.props.onClick({ button: 0, preventDefault(){ prevented=true; } });
    assert.equal(prevented, true);
  }
  return { Link, owner, sent, ref, click, navigateQuery };
}

test("joinfit offers exact spacing only after explicit city selection, equally via header and Browse", async () => {
  const smart = await import("../src/lib/smartSearch.ts");
  const p = await import("../src/lib/browsePendingQuery.ts");
  const raw = URLFor(smart.parseSmartSearch(termWithArea).enterHref);
  const plain = await render(Object.fromEntries(raw), boxHint);
  // A range inside the sentence stays literal until Austin is selected.
  assert.equal(raw.get("q"), "litterbox between $19.01 and $99.90 in Austin");
  assert.equal(raw.get("type"), "IN_STOCK");
  assert.equal(joined(plain.tree), undefined);
  assert.equal(plain.calls[0].filter.locationRadiusMiles, undefined);
  const direct = URLFor(areas.selectedAreaHref(termWithArea, areas.areaChoices(termWithArea, [area])[0], [area]));
  for (const type of ["mobile-filters","filter-sidebar"]) {
    const hint = nodes(plain.tree).find(n => n.type === type).props.cityHint;
    assert.ok(hint);
    const selected = areas.browseAreaChanges(raw.toString(), hint.area);
    const delayed = new URLSearchParams(p.editBrowseQuery(raw.toString(), {changes:selected}));
    assert.deepEqual(Object.fromEntries(delayed), Object.fromEntries(direct));
  }
  const options = await render(Object.fromEntries(direct), boxHint);
  assert.equal(options.calls[0].filter.query, "litterbox");
  assert.deepEqual(options.observations, [[0,true]]);
  const suggestion = joined(options.tree);
  assert.equal(suggestion.props.prefetch, false);
  assert.deepEqual(Object.fromEntries(URLFor(suggestion.props.href)),
    { ...nearby, min:"19.01", max:"99.90", type:"IN_STOCK", q:"litter box" });
});

test("joinfit keeps a newer price, edit and radius in either order, including both tags", async () => {
  const fields = { ...nearby, q:"litterbox", min:"19.01", max:"99.90", type:"IN_STOCK", sort:"newest", view:"list" };
  const result = await render({...fields, tag:["oak","maple"]}, boxHint);
  const spacing = joined(result.tree);
  const wider = nodes(result.tree).find(n => n.props?.widenFrom);
  const initial = new URLSearchParams(fields)+"&tag=oak&tag=maple";
  for (const order of [[spacing,wider],[wider,spacing]]) {
    const f = await joint(initial);
    const links = order.map(n=>f.Link(n.props));
    const editor = keywordEditor(initial);
    f.navigateQuery(initial.replace("99.90", "49.95")+"&page=2");
    f.click(links[0]); f.click(links[1]);
    assert.equal(f.sent.length,3);
    const final=f.sent[2], params=new URLSearchParams(final);
    assert.deepEqual(params.getAll("tag"), ["oak","maple"]);
    assert.deepEqual(Object.fromEntries(params), {...fields, max:"49.95", radius:"100", q:"litter box", tag:"maple"});
    editor.commit(initial,final);
    assert.equal(editor.busy(),true);
    f.owner.synchronize(f.sent[1]);
    editor.commit(final,final,f.owner.isAreaSelection(final),f.owner.isRequested(final));
    assert.equal(editor.input.value, "litter box");
    editor.type("tray"); editor.submit();
    params.set("q","tray");
    assert.deepEqual(editor.requests,[params.toString()]);
  }
});

test("joinfit stale link cannot replace Remove keywords or a submitted editor draft", async () => {
  const fields = { ...nearby, q:"litterbox", max:"49.95" };
  const result = await render(fields, boxHint);
  const spacing = joined(result.tree);
  const remove = nodes(result.tree).find(n=>n.type==="query-link"&&n.props.removeKeys?.includes("q"));
  for(const target of ["", "maple tray"]) {
    const initial = new URLSearchParams(fields).toString();
    const f = await joint(initial), old = f.Link(spacing.props);
    if (!target) f.click(f.Link(remove.props));
    else {
      const editor=keywordEditor(initial);editor.type(target);editor.submit();
      f.navigateQuery(editor.requests[0]);
    }
    f.click(old); assert.equal(f.Link(spacing.props),null); assert.equal(f.sent.length,1);
    assert.equal(new URLSearchParams(f.sent[0]).get("q") ?? "",target);
  }
});

test("joinfit preserves newer typing entered while the spacing request is outstanding", async () => {
  const fields = { ...nearby, q:"litterbox", max:"49.95", type:"IN_STOCK" };
  const start = new URLSearchParams(fields).toString();
  const result = await render(fields, boxHint), f = await joint(start);
  const editor = keywordEditor(start);
  f.click(f.Link(joined(result.tree).props));
  const next=f.sent[0];
  assert.equal(new URLSearchParams(next).get("q"), "litter box");
  editor.commit(start,next);
  assert.equal(editor.busy(),true);
  editor.type("walnut cabinet"); editor.submit();
  assert.deepEqual(editor.requests,[]);
  editor.commit(next,next,f.owner.isAreaSelection(next),f.owner.isRequested(next));
  assert.equal(editor.input.value, "walnut cabinet");
  editor.submit();
  assert.deepEqual(Object.fromEntries(new URLSearchParams(editor.requests[0])),{...fields,q:"walnut cabinet"});
});

test("spacefit deliberately clearing the edit during spacing leaves filters applied and Back still restores the search", async () => {
  const fields = { ...nearby, q: "litterbox", min: "19.01", max: "49.95", type: "IN_STOCK", sort: "newest" };
  const initial = new URLSearchParams(fields) + "&tag=oak&tag=maple";
  const result = await render({ ...fields, tag: ["oak","maple"] }, boxHint);
  const editor = keywordEditor(initial), f = await joint(initial);
  const spacing = joined(result.tree);
  assert.equal(result.calls[0].filter.query, fields.q);
  assert.deepEqual(f.sent, []);
  f.click(f.Link(spacing.props));
  const next = f.sent[0];
  assert.equal(new URLSearchParams(next).get("q"), "litter box");
  editor.commit(initial,next);
  editor.type("");
  editor.submit();
  assert.deepEqual(editor.requests, []);
  assert.equal(f.owner.isRequested(next), true);
  assert.equal(f.owner.isAreaSelection(next), false);
  editor.commit(next,next,f.owner.isAreaSelection(next),f.owner.isRequested(next));
  assert.equal(editor.input.value, "");
  editor.submit();
  const onlyFilters = new URLSearchParams(initial);
  onlyFilters.delete("q");
  assert.deepEqual(editor.requests,[onlyFilters.toString()]);
  f.owner.reset(initial);
  editor.commit(initial,initial,f.owner.isAreaSelection(initial),f.owner.isRequested(initial));
  assert.equal(editor.input.value, "litterbox");
});

test("spacefit does not silently rewrite literal text or guess ambiguous boundaries", async () => {
  for (const [term,title] of [
    ["litter box", "Cat Litter Box"],
    ["notable", "No Table, Not Able"],
    ["litterbox stand", "Litter Box Stand"],
    ["litterbox near Austin", "Litter Box"],
    ["litterbox under $50", "Litter Box"],
  ]) {
    const out = await render({ q: term }, { featured: [{ ...feature, title }] });
    assert.equal(out.calls[0].filter.query, term);
    assert.equal(joined(out.tree), undefined);
    assert.equal(out.calls[0].filter.locationRadiusMiles, undefined);
  }
});

test("a spacing choice keeps all three original fallback tags and the precise selected filters", async () => {
  const filters = { ...nearby, category: "FURNITURE", rating: "4.5", ships: "3", sort: "newest",
    min: "19.01", max: "99.90", type: "IN_STOCK", view: "list", page: "1" };
  const tags = ["oak", "maple"];
  const popularTags = ["tray", "chair", "bowl", "shelf"];
  const f = await render({ ...filters, q: "litterbox", tag: tags }, { ...boxHint, popularTags });
  const terms = nodes(f.tree).filter(n => n.type === "query-link" && n.props.changes?.q);
  assert.deepEqual(terms.map(n => n.props.changes.q), ["litter box", ...popularTags.slice(0, 3)]);
  const params = URLFor(terms[0].props.href);
  assert.equal(params.has("page"), false);
  assert.deepEqual(params.getAll("tag"), tags);
  for (const [key, value] of Object.entries(filters)) {
    if (key !== "page") assert.equal(params.get(key), value);
  }
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].filter.query, "litterbox");
  assert.equal(f.calls[1].limit, 4);
});

test("a stale spacing URL cannot open in a new tab during a pending edit", async () => {
  const choice = joined((await render({ q: "litterbox" }, boxHint)).tree);
  const f = await joint("q=litterbox&max=65");
  const original = f.Link(choice.props);
  const prevented = (link, middle) => {
    let stopped = false;
    const event = { button: middle ? 1 : 0, ctrlKey: !middle, preventDefault() { stopped = true; } };
    if (middle) link.props.onAuxClick?.(event);
    else link.props.onClick(event);
    return stopped;
  };
  for (const middle of [false, true]) assert.equal(prevented(original, middle), false);
  f.navigateQuery("q=litterbox&max=25");
  const current = f.Link(choice.props);
  assert.equal(current.props.href, "/browse?q=litter+box&max=25");
  for (const middle of [false, true]) {
    assert.equal(prevented(original, middle), true);
    assert.equal(prevented(current, middle), false);
  }
  f.navigateQuery("q=bench&max=25");
  for (const middle of [false, true]) assert.equal(prevented(current, middle), true);
  assert.equal(f.Link(choice.props), null);
  assert.equal(f.sent.length, 2);
});

test("Joined plural offers a visible singular without changing Save search, the count or filters", async () => {
  const q = "cuttingboards";
  const options = { viewer: "buyer", popularTags: ["walnut", "tray", "bowl"],
    featured: [{ ...feature, title: "Walnut Cutting Board" }] };
  const query = { q, ...nearby, tag: ["walnut", "oak"], page: "1", min: "19.01", max: "49.95",
    type: "IN_STOCK", rating: "4", ships: "3", category: "KITCHEN", sort: "price_asc", view: "list" };
  const f = await render(query, options);
  assert.equal(f.heading, 'No pieces found for "cuttingboards"');
  assert.deepEqual(f.observations, [[0,true]]);
  assert.equal(nodes(f.tree).filter(node => node.type === "save-search").length, 1);
  assert.equal(f.calls[0].filter.query, q);
  assert.deepEqual(f.calls.map(c => [c.viewer, c.limit]), [["buyer",24],["buyer",4]]);
  const choice = joined(f.tree);
  assert.equal(choice?.props.changes.q, "cutting board");
  assert.equal(choice.props.forQuery, q);
  assert.equal(choice.props.prefetch, false);
  const params = URLFor(choice.props.href);
  assert.deepEqual(params.getAll("tag"), query.tag);
  assert.equal(params.has("page"), false);
  for (const [key,value] of Object.entries(query)) {
    if (key !== "tag" && key !== "page") assert.equal(params.get(key), key === "q" ? "cutting board" : value);
  }
  const links = nodes(f.tree).filter(n => n.type === "query-link" && n.props.changes?.q);
  assert.deepEqual(links.map(n => n.props.changes.q), ["cutting board", ...options.popularTags]);
});

test("Joined plural uses the approved forms on the same card and prefers exact spacing", async () => {
  const offer = async (q, ...titles) => joined((await render({ q }, {
    featured: titles.map((title,i) => ({...feature, title, id: String(i)})),
  })).tree)?.props.changes.q;
  assert.equal(await offer("cuttingboard", "Walnut Cutting Board"), "cutting board");
  assert.equal(await offer("cuttingboards", "Cutting Board", "Cutting Boards"), "cutting boards");
  assert.equal(await offer("jewelryboxes", "Cherry Jewelry Box"), "jewelry box");
  assert.equal(await offer("wallshelves", "Wall Shelf"), "wall shelf");
  assert.equal(await offer("walnutdesks", "Walnut desk"), "walnut desk");
  for (const [q, ...titles] of [
    ["cuttingboards", "Cutting Board Cover"], ["cuttingboards", "Oil for Cutting Board"],
    ["cuttingboards", "Cutting, Board"], ["cuttingboards", "Cutting", "Board"],
    ["cuttingboards", "Cutting Boardwood"], ["cuttingboards", "Kitchen tray"],
    ["cuttingboardses", "Cutting Boards"], ["jewelryboxs", "Jewelry Box"],
    ["litterboxes", "Litter Box"], ["sideboards", "Side Board"], ["cuttingbord", "Cutting Board"],
    ["cutting bord", "Cutting Board"], ["cuttingboards under $50", "Cutting Board"],
  ]) assert.equal(await offer(q, ...titles), undefined, q);
});

test("Joined plural cannot use cached tags alone, unavailable cards, out-of-scope titles or a real hit", async () => {
  const sample = { ...feature, title: "Cutting Board" };
  const q = { q:"cuttingboards", ...nearby };
  for (const params of [{...q,page:"2"}, {...q,max:"49.94"}, {...q,min:"bad"}, {...q,radius:"49"},
    {...q,q:[q.q,"desk"]}]) {
    assert.equal(joined((await render(params,{featured:[sample]})).tree),undefined);
  }
  for (const options of [{popularTags:["cutting-board"]}, {featured:[sample],cards:[]},
    {featured:[sample],cards:[{listingId:sample.id,sellerProfileId:"other"}]},
    {featured:[sample],pieces:[{...sample,sellerId:"maker",title:"Cuttingboards"}]}]) {
    assert.equal(joined((await render(q,options)).tree),undefined);
  }
});

test("a retired correction keeps its space beside the chosen pill only until the new search arrives", async () => {
  const initial = "q=litterbox&tag=oak&tag=maple&page=2";
  let committed = initial;
  const { Link, ref } = await joint(initial, () => committed);
  const props = { href: "/browse?q=litter+box", forQuery: "litterbox", changes: { q: "litter box" },
    className: "rounded-full px-3", children: "litter box" };
  const first = Link(props);
  const popular = Link({ href: "/browse?q=chair", changes: { q: "chair" } });
  popular.props.onClick({ button: 0, preventDefault() {} });
  const space = Link(props);
  assert.equal(space?.type, "span");
  assert.equal(space.props.className, first.props.className);
  assert.equal(space.props.children, first.props.children);
  assert.equal(space.props.style.visibility, "hidden");
  assert.equal(space.props.href, undefined);
  assert.equal(space.props.onClick, undefined);
  committed = ref.current;
  assert.equal(Link(props), null);
  committed = ref.current = initial;
  assert.equal(Link(props).props.href, first.props.href);
});

test("repeating a popular pill preserves the latest filters and sends its destination only once", async () => {
  const f = await joint("q=litterbox&max=55&tag=oak&tag=maple&page=2");
  const props = { href: "/browse?q=chair", changes: { q: "chair" } };
  const first = f.Link(props);
  f.ref.current = "q=litterbox&max=35&tag=oak&tag=maple&page=2";
  f.click(first);
  f.click(first);
  f.click(f.Link(props));
  assert.deepEqual(f.sent, ["q=chair&max=35&tag=oak&tag=maple"]);
  f.click(f.Link({ href: "/browse?q=bench", changes: { q: "bench" } }));
  assert.equal(f.sent[1], "q=bench&max=35&tag=oak&tag=maple");
});

test("Joined singular keeps the buyer's words when only the plural is displayed", async () => {
  const q = "cuttingboard";
  const query = { q, ...nearby, tag: ["walnut", "oak"], page: "1", min: "19.01", max: "49.95",
    type: "IN_STOCK", rating: "4", ships: "3", category: "KITCHEN", sort: "price_asc", view: "list" };
  const popularTags = ["walnut", "tray", "bowl"];
  const f = await render(query, { viewer: "buyer", popularTags, featured: [{ ...feature, title: "Walnut Cutting Boards" }] });
  assert.equal(f.heading, 'No pieces found for "cuttingboard"');
  assert.deepEqual(f.observations, [[0, true]]);
  assert.equal(nodes(f.tree).filter(node => node.type === "save-search").length, 1);
  assert.deepEqual(f.calls.map(c => [c.viewer, c.limit]), [["buyer", 24], ["buyer", 4]]);
  assert.equal(f.calls[0].filter.query, q);
  const choice = joined(f.tree);
  assert.equal(choice?.props.changes.q, "cutting board");
  assert.equal(text(choice), "cutting board");
  assert.equal(choice.props.forQuery, q);
  assert.equal(choice.props.prefetch, false);
  const params = URLFor(choice.props.href);
  assert.deepEqual(params.getAll("tag"), query.tag);
  assert.equal(params.has("page"), false);
  for (const [key, value] of Object.entries(query)) {
    if (key !== "tag" && key !== "page") assert.equal(params.get(key), key === "q" ? "cutting board" : value);
  }
  const links = nodes(f.tree).filter(n => n.type === "query-link" && n.props.changes?.q);
  assert.deepEqual(links.map(n => n.props.changes.q), ["cutting board", ...popularTags]);
});

test("Joined singular keeps both terms when the approved plural contains the product word", async () => {
  for (const [q, title, expected] of [
    ["wallshelf", "Oak Wall Shelf", "Did you mean wall shelf?"],
    ["jewelrybox", "Jewelry Boxes, Walnut", "jewelry box"],
    ["coffeetable", "Coffee-Tables", "coffee table"],
  ]) {
    const f = await render({ q }, { featured: [{ ...feature, title }] });
    assert.equal(text(joined(f.tree)), expected);
    assert.equal(joined(f.tree).props.changes.q.replace(" ", ""), q);
  }
});

test("Joined singular needs an unopposed whole product on one eligible card", async () => {
  const sample = { ...feature, title: "Cutting Boards" };
  const query = { q: "cuttingboard", ...nearby };
  for (const changes of [{ page: "2" }, { max: "49.94" }, { radius: "49" }, { tag: ["cuttingboard"] },
    { q: ["cuttingboard", "cuttingboard"] }, { min: "bad" }]) {
    assert.equal(joined((await render({ ...query, ...changes }, { featured: [sample] })).tree), undefined);
  }
  for (const opts of [{ cards: [] }, { cards: [{ listingId: sample.id, sellerProfileId: "other" }] },
    { popularTags: ["cuttingboard"] }, { featured: [], popularTags: ["cutting-boards"] },
    { pieces: [{ ...sample, title: "Cuttingboard", sellerId: "maker" }] }]) {
    assert.equal(joined((await render(query, { featured: [sample], ...opts })).tree), undefined);
  }
  for (const [q, ...titles] of [
    ["cuttingboard", "Cutting Boards Cover"], ["cuttingboard", "Oil for Cutting Boards"],
    ["cuttingboard", "Cutting, Boards"], ["cuttingboard", "Cutting", "Boards"],
    ["cuttingboard", "Cutting Boardsets"], ["cuttingbord", "Cutting Boards"],
    ["ashtray", "Ash Trays"], ["sideboard", "Side Boards"], ["coffeetable", "Coffee Tables Hardware"],
    ["caster", "Coasters"], ["canes", "Canoes"], ["litterbox", "Litter Boxes"],
  ]) {
    const featured = titles.map((title, i) => ({ ...feature, title, id: String(i) }));
    assert.equal(joined((await render({ q }, { featured })).tree), undefined, q);
  }
});

test("a spaced singular cannot rely on the first word alone at its destination", async () => {
  for (const [q, title] of [["wallshelf", "Oak Wall Shelves"], ["floatingshelf", "Floating Shelves"]]) {
    const result = await render({ q }, { featured: [{ ...feature, title }] });
    assert.equal(joined(result.tree), undefined, title);
  }
});

test("searching a shop's exact name links that shop even when other shops fill the page", async () => {
  const pieces = [{ id: "stool", sellerId: "maker", title: "Oak stool" }];
  const cards = [{ listingId: "stool", sellerProfileId: "maker", displayName: "Other Shop" }];
  const link = async shops => {
    const f = await render({ q: "Oak & Iron" }, { pieces, cards, shops });
    return nodes(f.tree).find(node => text(node).startsWith("View maker") && node.props.href)?.props.href;
  };
  assert.match(await link([{ id: "iron", displayName: "Oak & Iron" }, { id: "x", displayName: "Oak & Iron Works" }]), /\/seller\/iron/);
  assert.equal(await link([{ id: "x", displayName: "Oak & Iron Works" }]), undefined);
  assert.equal(await link([{ id: "a", displayName: "Oak & Iron" }, { id: "b", displayName: "oak & iron" }]), undefined, "two shops with one name");
  assert.equal(await link(new Error("offline")), undefined, "a failed lookup never breaks the results");
});

test("a plural tag can be the only match even outside the popular tag list", async () => {
  const q = "bowls";
  const query = { q, max: "50", sort: "price_asc", ...nearby };
  const { filter } = (await render(query)).calls[0];
  assert.equal(filter.query, "bowl");
  assert.deepEqual(filter.partialTagMatches, ["bowls"]);
  assert.equal(filter.maxPriceCents, 5000);
  assert.equal(filter.sort, "price_asc");
  const popularTags = Array.from({ length: 20 }, (_, i) => "bowl-" + i);
  const full = (await render(query, { popularTags })).calls[0].filter;
  assert.equal(full.query, q);
  assert.deepEqual(full.partialTagMatches, popularTags);
  const known = (await render(query, { popularTags: [q, ...popularTags] })).calls[0].filter;
  assert.equal(known.query, "bowl");
  assert.deepEqual(known.partialTagMatches, [q, ...popularTags.slice(0, 19)]);
});

for (const view of ["grid", "list"]) {
  test(`plural matching keeps the buyer's exact title ahead of an inferred one in ${view} relevance`, async () => {
    const pieces = Object.freeze(["Maple set", "Maple Bowl", "Bowl set", "MAPLE BOWLS", "Maple Bowls"].map(
      (title, index) => Object.freeze({ id: String(index), title, sellerId: "maker" }),
    ));
    const ids = f => nodes(f.tree).filter(n => n.props?.l).map(n => n.props.l.id);
    const query = { q: "maple bowls", ...nearby, max: "45", view };
    const original = pieces.map(p => p.id);
    const f = await render(query, { pieces });
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].filter.query, "maple bowl");
    assert.equal(f.calls[0].filter.maxPriceCents, 4500);
    assert.equal(f.calls[0].filter.locationRadiusMiles, 50);
    assert.deepEqual(ids(f), ["0", "3", "1", "2", "4"]);
    assert.deepEqual(pieces.map(p => p.id), original);
    for (const sort of ["price_asc", "price_desc", "newest", "popular"]) {
      assert.deepEqual(ids(await render({ ...query, sort }, { pieces })), original, sort);
    }
    const cards = pieces.slice(0, 3).map(p => ({ listingId: p.id, sellerProfileId: p.sellerId }));
    assert.deepEqual(ids(await render(query, { pieces, cards })), ["0", "1", "2"]);
    assert.deepEqual(ids(await render({ ...query, q: "maple bowl" }, { pieces })), original);
    assert.deepEqual(ids(await render(query, { pieces: pieces.slice(2) })), ["2", "3", "4"]);
  });
}
