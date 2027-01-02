import assert from "node:assert/strict";
import { test } from "node:test";
import * as vocabulary from "../src/lib/searchSuggestionPresentation.ts";
import * as phrases from "../src/lib/searchTagMatches.ts";
import * as suggestions from "../src/lib/searchSuggestionResults.ts";
import * as catalogFilter from "../src/lib/listingPublicCatalogFilter.ts";
import * as searchAreas from "../src/lib/searchAreas.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as catalogText from "../src/lib/catalogSearchText.ts";

const RollingNumber = loadWithStubs("src/components/RollingNumber.tsx", {
  "@/components/RollingText": loadWithStubs("src/components/RollingText.tsx"),
});

async function browse(params, matches, { missingCard = false, failFeatured = false, listing, acceptingNewOrders = true, popularTags = [] } = {}) {
  const observations = [];
  const queries = [];
  const Page = loadWithStubs("src/app/browse/page.tsx", {
    "@/components/RollingNumber": RollingNumber,
    "@/components/ListingCard": loadWithStubs("src/components/ListingCard.tsx", { "next/link": { default: "a" } }),
    "next/link": { default: "a" },
    "@/lib/listingFulfillmentDays": loadWithStubs("src/lib/listingFulfillmentDays.ts"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/queryParams": loadWithStubs("src/lib/queryParams.ts"),
    "@/lib/listingAvailabilityFilter": loadWithStubs("src/lib/listingAvailabilityFilter.ts"),
    "@/lib/categories": loadWithStubs("src/lib/categories.ts"),
    "@/lib/tags": { normalizeTags: tags => tags },
    "@/lib/listingPublicCatalogFilter": catalogFilter,
    "@/lib/searchAreas": searchAreas,
    "@/lib/catalogSearchText": catalogText,
    "@/lib/sanitize": { normalizeDisplayNameForLookup: value => value },
    "@/lib/searchWordForms": { searchWordForms: word => [word] },
    "@/lib/searchSuggestionPresentation": vocabulary,
    "@/lib/searchSuggestionResults": suggestions,
    "@/lib/searchTagMatches": phrases,
    "@/lib/popularTags": { getPopularListingTags: async () => popularTags },
    "@/lib/browsePriceInput": loadWithStubs("src/lib/browsePriceInput.ts"),
    "@/lib/money": { parseMoneyInputToCents: n => n ? Number(n) * 100 : null,
      formatCurrencyCents: String },
    "@/lib/listingPublicCatalogAccess": {
      listingPublicCatalogPage: async (_, filter, offset, limit) => {
        queries.push({ filter, offset, limit });
        if (limit === 4 && failFeatured) throw new Error("featured query failed");
        const total = limit === 4 ? 4 : matches;
        const listings = Array.from({ length: Math.min(limit, Math.max(0, total-offset)) },
          (_, i) => ({ id: "listing_" + i, sellerId: "maker", title: "Desk", photos: [], ...listing }));
        return { listings, total };
      },
    },
    "@/lib/sellerProfilePublicAccess": { sellerPublicNameSuggestions: async () => [], sellerPublicListingCards: async (_, ids) =>
      ids.slice(missingCard ? 1 : 0).map(listingId => ({ listingId, sellerProfileId: "maker", acceptingNewOrders })) },
    "@/lib/sellerRatingSummary": { getSellerRatingMap: async () => new Map() },
    "@/lib/searchCoverage": { countSearchResults: async (...args) => observations.push(args) },
  }).default;
  const content = Page({ searchParams: Promise.resolve(params) }).props.children.props.children;
  try {
    const tree = await content.type(content.props);
    return { observations, queries, tree };
  } catch (error) {
    assert.deepEqual(observations, [], "no observation before the last data read");
    throw error;
  }
}

// Inspect the actual returned status markup, independently of the analytics
// count. This does not simulate assistive technology or App Router timing.
function statusRegions(node, path = "") {
  if (Array.isArray(node)) return node.flatMap((child, i) => statusRegions(child, path + "/" + i));
  if (!node?.props) return [];
  if (node.props.role === "status") {
    const html = renderToStaticMarkup(node);
    return [{ path, text: html.replace(/<[^>]*>/g, ""), atomic: node.props["aria-atomic"] }];
  }
  return statusRegions(node.props.children, path + "/" + String(node.type));
}

test("Browse keeps one atomic result count through filters, paging and the empty state", async () => {
  let path;
  for (const [params, matches, expected] of [
    [{ rating: "4" }, 1, "1 result · 1 filter active"],
    [{ q: "desk", rating: "3", min: "1" }, 2, "2 results · 2 filters active"],
    [{ q: "desk", page: "2" }, 1200, "1,200 results. Page 2 of 50."],
    [{ q: "desk" }, 0, "0 results"],
  ]) {
    const regions = statusRegions((await browse(params, matches)).tree);
    assert.equal(regions.length, 1);
    path ??= regions[0].path;
    assert.deepEqual(regions[0], { path, text: expected, atomic: "true" });
  }
});

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return node?.props ? [node, ...nodes(node.props.children)] : [];
}

test("Browse shows the full count but both pagers stop at the last reachable page", async () => {
  for (const [page, total, current, links] of [
    ["500", 12001, 500, [499]],
    ["499", 12001, 499, [498, 500]],
    ["500", 12000, 500, [499]],
    ["501", 12001, 500, [499]],
    ["1.5", 12001, 1, [2]],
  ]) {
    const { tree, queries, observations } = await browse({ q: "desk", sort: "newest", page }, total);
    assert.deepEqual(queries.map(({ offset, limit }) => [offset, limit]), [[(current - 1) * 24, 24]]);
    assert.deepEqual(observations, []);
    const pagers = nodes(tree).filter(n => n.type?.name === "Pager");
    assert.equal(pagers.length, 2);
    for (const pager of pagers) {
      const buttons = nodes(pager.type(pager.props)).filter(n => n.props.changes?.page);
      assert.deepEqual(buttons.map(n => n.props.changes.page), links.map(String));
      assert.deepEqual(buttons.map(n => n.props.href), links.map(n => "/browse?q=desk&sort=newest&page=" + n));
    }
    const [status] = statusRegions(tree);
    assert.ok(status.text.startsWith(total.toLocaleString("en-US") + " results"));
    assert.ok(status.text.includes("Page " + current + " of 500."));
    assert.equal(status.text.includes("Showing the first 12,000"), total > 12000);
  }
});

test("Browse never announces a result count for rejected prices or incomplete cards", async () => {
  const invalid = await browse({ q: "desk", min: "30", max: "10" }, 3);
  const beyond = await browse({ q: "desk", min: "30", max: "10", page: "501" }, 12001);
  assert.equal(nodes(beyond.tree).some(n => n.type?.name === "Pager"), false);
  assert.deepEqual(beyond.queries, [], "invalid filters cannot fall back to unrelated listings");
  const partial = await browse({ q: "desk" }, 3, { missingCard: true });
  for (const { tree } of [invalid, beyond, partial]) {
    assert.equal(statusRegions(tree).some(region => /\d+ results?/.test(region.text)), false);
  }
});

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

async function renderCard(view, listing, acceptingNewOrders = true) {
  const { tree } = await browse({ view }, 1, { listing: { title: "Desk", status: "ACTIVE", ...listing }, acceptingNewOrders });
  const card = nodes(tree).find(n => n.type?.name === (view === "list" ? "ListCard" : "GridCard"));
  const rendered = card.type(card.props);
  return renderToStaticMarkup(view === "list" ? rendered : rendered.props.children);
}

test("Browse list keeps max-only estimates and suppresses them for paused shops", async () => {
  const made = { listingType: "MADE_TO_ORDER", processingTimeMaxDays: 7 };
  const stocked = { listingType: "IN_STOCK", stockQuantity: 3, shipsWithinDays: 1 };
  assert.match(await renderCard("list", made), /Made to order · Ready within 7 days/);
  assert.match(await renderCard("list", stocked), /In Stock \(3\) · Ready within 1 day/);
  for (const listing of [made, stocked]) {
    const paused = await renderCard("list", listing, false);
    assert.match(paused, /Not accepting new orders/);
    assert.doesNotMatch(paused, /Ready within|ships in|1–7d/);
  }
});

for (const view of ["list", "grid"]) {
  test(`Browse ${view} separates unavailable stock from a sale`, async () => {
    const piece = { listingType: "IN_STOCK", shipsWithinDays: 7 };
    for (const stockQuantity of [0, null]) {
      const unavailable = await renderCard(view, { ...piece, stockQuantity });
      assert.match(unavailable, />Unavailable<\/span>/);
      assert.doesNotMatch(unavailable, /Sold|Out of Stock|Held for you|Ready within|ships in|In Stock/i);
    }

    const restored = await renderCard(view, { ...piece, stockQuantity: 1 });
    assert.doesNotMatch(restored, /Unavailable|Sold|Out of Stock/i);
    if (view === "list") assert.match(restored, /In Stock \(1\)/);

    for (const stockQuantity of [0, null]) {
      const made = await renderCard(view, { listingType: "MADE_TO_ORDER", stockQuantity });
      assert.doesNotMatch(made, /Unavailable|Sold|Out of Stock/i);
      if (view === "list") assert.match(made, /Made to order/);
    }

    // Retained cards can carry an older quantity after the status changes.
    for (const stockQuantity of [0, 3]) {
      const sold = await renderCard(view, { ...piece, status: "SOLD_OUT", stockQuantity });
      assert.match(sold, view === "list" ? /Out of Stock/ : /Sold out/);
      assert.doesNotMatch(sold, /Unavailable|Ready within|ships in|In Stock/i);
    }
  });
}

test("Browse grid keeps the availability badge away from the top-right save button", async () => {
  const html = await renderCard("grid", { listingType: "IN_STOCK", stockQuantity: 0 });
  const badge = html.match(/<span class="([^"]+)">[^<]+<\/span>/)?.[1];
  assert.ok(badge);
  assert.match(badge, /\bbottom-2\b/);
  assert.doesNotMatch(badge, /\btop-/);
  assert.match(badge, /\bpointer-events-none\b/);
  assert.ok(badge.includes("max-w-[calc(100%-1rem)]"));
});

test("Browse marks only the current query and result controls for the search popup", async () => {
  const context = async params => (await browse(params, 1)).tree.props.children.props["data-search-context"];
  assert.equal(await context({ q: " desk ", view: "list", note: "ignore" }), "browse:desk");
  assert.equal(await context({ sort: "price_asc", q: "desk" }), "browse?q=desk&sort=price_asc");
  assert.equal(await context({ q: "desk", tag: ["wood", "brass"] }), "browse?q=desk&tag=wood&tag=brass");
});

test("the phrase marker ignores extra copies of single-value filters just like Browse", async () => {
  const original = await browse({ q: "desk", sort: "newest" }, 1);
  const duplicate = await browse({ q: "desk", sort: ["newest", "unused-extra"] }, 1);
  assert.deepEqual(duplicate.queries, original.queries);
  const marker = page => page.tree.props.children.props["data-search-context"];
  assert.equal(marker(duplicate), marker(original));
});

for (const q of ["cuttingboard", "cuttingboards"]) {
  test("Browse correction asks about one supplied product before the filters for " + q, async () => {
    const params = { q, tag: ["cutting-board", "oak"], max: "50", lat: "1", lng: "-2", radius: "25" };
    const { tree, queries, observations } = await browse(params, 0, {
      listing: { title: "Walnut Cutting Board" }, popularTags: ["chair", "cutting-board", "desk"],
    });
    const all = nodes(tree);
    const links = all.filter(node => node.props.changes?.q);
    assert.deepEqual(links.map(node => node.props.changes.q), ["cutting board", "chair", "desk"]);
    const [offer] = links;
    assert.equal(renderToStaticMarkup(offer.props.children), "Did you mean <strong>cutting board</strong>?");
    const heading = all.find(node => node.type === "h1");
    assert.equal(heading.props.children, 'No pieces found for "' + q + '"');
    assert.ok(all.some(node => Array.isArray(node.props.children) &&
      node.props.children[0] === heading && node.props.children.includes(offer)));
    assert.equal(offer.props.forQuery, q);
    assert.equal(offer.props.prefetch, false);
    const destination = new URL(offer.props.href, "https://example.test").searchParams;
    assert.deepEqual(destination.getAll("tag"), params.tag);
    assert.equal(destination.get("q"), "cutting board");
    for (const key of ["max", "lat", "lng", "radius"]) assert.equal(destination.get(key), params[key]);
    assert.deepEqual(queries.map(read => read.limit), [24, 4]);
    assert.equal(queries[0].filter.query, q);
    assert.deepEqual(observations, [[0, true]]);
  });
}

test("Browse correction never labels a tag, a whole word, a part or an uncertain split as a correction", async () => {
  for (const [q, title, tags, matches, missingCard] of [
    ["cuttingboard", "Wooden Bowl", ["cutting-board"]],
    ["cuttingboard", "Walnut Cutting Board", ["CuttingBoard"]],
    ["cuttingboard", "Cutting Board Cover"],
    ["cuttingboard", "Oil for Cutting Board"],
    ["cuttingboard", "Cutting Board", [], 0, true],
    ["cuttingboard", "Cutting Board", [], 1],
    ["ashtray", "Handmade Ash Tray"], ["carpet", "Car Pet"], ["pineapple", "Pine Apple"],
  ]) {
    const { tree } = await browse({ q }, matches ?? 0, { listing: { title }, popularTags: tags, missingCard });
    const labels = nodes(tree).filter(n => n.props.changes?.q).map(n => renderToStaticMarkup(n.props.children));
    assert.ok(!labels.some(label => label.includes("Did you mean")), title);
  }
});
