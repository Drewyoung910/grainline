import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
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
async function render(query, { total = 0 } = {}) {
  const calls = [];
  const money = loadWithStubs(source("src/lib/money.ts"));
  const Component = loadWithStubs(source("src/app/browse/page.tsx"), {
    react: { Suspense: "Suspense" }, "react/jsx-runtime": jsx,
    "next/link": { default: "a" },
    "next/navigation": { redirect: href => { throw new Error(`Unexpected redirect: ${href}`); } },
    "@prisma/client": { ListingType: { IN_STOCK: "IN_STOCK", MADE_TO_ORDER: "MADE_TO_ORDER" } },
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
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
    "@/lib/popularTags": { getPopularListingTags: async () => [] },
    "@/lib/sellerRatingSummary": { getSellerRatingMap: async () => new Map() },
    "@/lib/sellerProfilePublicAccess": { sellerPublicListingCards: async () => [] },
    "@/lib/tags": { normalizeTags: values => [...values] },
    "@/lib/sanitize": { normalizeDisplayNameForLookup: value => value },
    "@/lib/listingPublicCatalogAccess": {
      listingPublicCatalogPage: async (viewer, filter, offset, limit) => {
        calls.push({ viewer, filter, offset, limit });
        return { total, listings: [], categoryCounts: [] };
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
    calls, tree,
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
    const f = await render(query);
    assert.equal(f.heading, "Adjust your price filters"); assert.deepEqual(f.alerts, [expected]);
    assert.equal(f.calls.length, 1, "only the separately labeled popular fallback may run");
    assert.deepEqual(f.calls[0].filter, { sort: "popular" }); assert.equal(f.calls[0].limit, 4);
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
  [{ max: "49.99" }, { maxPriceCents: 4999 }, "Under $49.99"],
]) {
  test(`linked price: valid ${JSON.stringify(price)} queries and displays exact original amounts`, async () => {
    const f = await render({ q: "desk", ...price });
    assert.deepEqual(f.calls[0].filter, { query: "desk", normalizedSellerQuery: "desk", ...expected, sort: "relevant" });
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
