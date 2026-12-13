import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as params from "../src/lib/queryParams.ts";
import * as sort from "../src/lib/browseSortOptions.ts";

const Link = ({ href, children, rel }) => React.createElement("a", { href, rel }, children);
const wrapper = ({ children }) => children;
const city = {
  id: "city", slug: "town", name: "Town", latitude: 35, longitude: -91,
  state: "AR", radiusMiles: 30, parentMetroId: null, childMetros: [],
};

async function render({ category, page, total = 53, shops = 0, signedIn = true, requestedSort = "price_asc" }) {
  const calls = [], favorites = [];
  const catalog = {
    listingPublicCatalogCount: async (viewer, filter) => {
      calls.push({ viewer, filter });
      return filter.metroId ? 0 : total;
    },
    listingPublicCatalogPage: async (viewer, filter, offset, limit) => {
      calls.push({ viewer, filter, offset, limit });
      return {
        listings: Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => ({
          id: "piece-" + (offset + i + 1), sellerId: "s", photos: [], title: "Oak", currency: "usd", priceCents: 2500,
        })),
        total, categoryCounts: [{ category: "FURNITURE", count: total }],
      };
    },
  };
  const cityHelpers = loadWithStubs("src/lib/cityCatalog.ts", {
    "@/lib/listingPublicCatalogAccess": catalog,
    "@/lib/queryParams": params,
  });
  const pager = "src/components/CityCatalogPager.tsx";
  const Page = loadWithStubs("src/app/browse/[metroSlug]/" + (category ? "[category]/" : "") + "page.tsx", {
    "next/link": { default: Link },
    "next/navigation": { notFound: () => assert.fail("valid city"), redirect: href => { throw new Error("redirect " + href); } },
    "@clerk/nextjs/server": { auth: async () => ({ userId: signedIn ? "auth" : null }) },
    "@/lib/db": { prisma: { metro: { findUnique: async () => city } } },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "viewer" }) },
    "@/lib/blocks": { getBlockedSellerProfileIdsFor: async () => [] },
    "@/lib/json-ld": { safeJsonLd: JSON.stringify },
    "@/lib/categories": { CATEGORY_VALUES: ["FURNITURE"], CATEGORY_LABELS: { FURNITURE: "Furniture" } },
    "@/lib/browseSortOptions": sort,
    "@/lib/locationDisplay": { formatCityState: () => "Town, AR", displayUsState: () => "Arkansas" },
    "@/lib/listingPublicCatalogAccess": catalog,
    "@/lib/cityCatalog": cityHelpers,
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicListingCards: async (_, ids) => ids.map(listingId => ({ listingId, sellerProfileId: "s" })),
      sellerPublicMetroCount: async () => shops,
    },
    "@/lib/favoriteAccess": { ownerFavoriteListingIds: async (actor, ids) => {
      favorites.push({ actor, ids });
      return new Set();
    } },
    "@/components/ScrollFadeRow": { default: wrapper },
    "@/components/ClickTracker": { default: wrapper },
    "@/components/ListingCard": { default: ({ listing }) => React.createElement("li", {}, listing.id) },
    "@/components/CityCatalogPager": loadWithStubs(pager, { "next/link": { default: Link }, "@/lib/cityCatalog": cityHelpers }),
  });
  const props = {
    params: Promise.resolve({ metroSlug: city.slug, category }),
    searchParams: Promise.resolve({ sort: requestedSort, page }),
  };
  const root = await Page.default(props);
  const content = category ? root : await root.props.children.type(root.props.children.props);
  const html = renderToStaticMarkup(content);
  const metadata = await Page.generateMetadata(props);
  return { html, metadata, favorites, calls, call: calls.filter(c => c.limit === 24).at(-1) };
}

test("city shop totals distinguish available pieces from shops based nearby", async () => {
  const { html, metadata } = await render({ total: 1, shops: 3 });
  for (const text of [html, metadata.description]) {
    assert.match(text, /1 handmade piece in and around Town, AR\. 3 shops are based in the Town area\./);
    assert.doesNotMatch(text, /from 3 local/);
  }
});

for (const category of [undefined, "furniture"]) {
  const base = "/browse/town" + (category ? "/furniture" : "");
  test(base + " keeps the combined area through metadata, category selection and page two", async t => {
    const previous = process.env.CITY_CATALOG_UNION_ENABLED;
    t.after(() => {
      if (previous === undefined) delete process.env.CITY_CATALOG_UNION_ENABLED;
      else process.env.CITY_CATALOG_UNION_ENABLED = previous;
    });
    process.env.CITY_CATALOG_UNION_ENABLED = "true";
    const { calls, call, favorites, metadata } = await render({ category, page: "2" });
    assert.ok(calls.some(read => read.viewer === null));
    for (const { filter } of calls) {
      assert.equal(filter.includeMetroId, city.id);
      assert.equal(filter.locationRadiusMiles, 30);
      assert.equal(filter.locationLat, city.latitude);
      assert.equal(filter.locationLng, city.longitude);
    }
    assert.equal(call.viewer, "viewer");
    assert.equal(call.offset, 24);
    assert.equal(call.filter.category, category?.toUpperCase());
    assert.equal(call.filter.sort, "price_asc");
    assert.equal(favorites[0].ids[0], "piece-25");
    assert.equal(metadata.alternates.canonical, "https://thegrainline.com" + base + "?page=2");
  });

  test(base + " pages the same city and scopes saved IDs to the signed-in page", async () => {
    const { call, favorites, html, metadata } = await render({ category, page: ["2", "1"] });
    assert.equal(call.offset, 24);
    assert.equal(call.limit, 24);
    assert.equal(call.viewer, "viewer");
    assert.equal(call.filter.locationRadiusMiles, 30);
    assert.equal(call.filter.sort, "price_asc");
    assert.equal(call.filter.category, category?.toUpperCase());
    assert.deepEqual(favorites, [{ actor: "viewer", ids: Array.from({ length: 24 }, (_, i) => "piece-" + (25 + i)) }]);
    assert.match(html, /"position":25/);
    assert.doesNotMatch(html, /from 0 local/);
    assert.ok(html.includes('href="' + base + '?sort=price_asc"'));
    assert.ok(html.includes('href="' + base + '?sort=price_asc&amp;page=3"'));
    assert.equal(metadata.alternates.canonical, "https://thegrainline.com" + base + "?page=2");
    assert.equal(metadata.openGraph.url, metadata.alternates.canonical);
  });

  test(base + " clamps stale links and avoids duplicate first pages", async () => {
    const result = await render({ category, page: "9999999", signedIn: false, requestedSort: "unknown" });
    assert.equal(result.call.viewer, null);
    assert.equal(result.call.offset, 48);
    assert.equal(result.favorites.length, 0);
    assert.equal(result.metadata.alternates.canonical, "https://thegrainline.com" + base + "?page=3");
    assert.ok(result.html.includes('href="' + base + '?page=2"'));
    assert.doesNotMatch(result.html, /rel="next"/);
    const capped = await render({ category, page: "9999999", total: 15_000 });
    assert.equal(capped.call.offset, 11_976);
    assert.match(capped.html, /Page 500 of 500/);
    assert.doesNotMatch(capped.html, /rel="next"/);
    const empty = await render({ category, page: "-1", total: 0 });
    assert.equal(empty.metadata.robots.index, false);
    assert.doesNotMatch(empty.html, /rel="next"|rel="prev"/);
    assert.equal(empty.favorites.length, 0);
  });
}
