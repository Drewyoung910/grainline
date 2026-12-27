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
async function render(query, { total = 0, popularTags = [], featured = [], viewer = null, pieces = [], cards, cities = [area] } = {}) {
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
