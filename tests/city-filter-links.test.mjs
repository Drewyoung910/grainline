import assert from "node:assert/strict";
import test from "node:test";
import * as paging from "../src/lib/catalogPaging.ts";
import * as sorting from "../src/lib/browseSortOptions.ts";
import * as areas from "../src/lib/searchAreas.ts";
import * as location from "../src/lib/locationDisplay.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const metro = {
  id: "metro-1", slug: "austin-tx", name: "Austin", state: "TX",
  latitude: 30.2672, longitude: -97.7431, radiusMiles: 45, parentMetroId: null, childMetros: [],
};

async function cityPage({ category, sort, total = 25, shops = 0, missingCard = false } = {}) {
  const listing = (i) => ({
    id: String(i), sellerId: String(i % 2), title: "Oak desk", currency: "usd",
    listingType: "IN_STOCK", photos: [], priceCents: 25000,
  });
  const source = {
    listingPublicCatalogCount: async (_, filter) => "locationLat" in filter ? total : 0,
    listingPublicCatalogPage: async (_, filter, offset, limit) => {
      if (total) assert.equal(filter.locationLat, metro.latitude);
      else assert.equal(filter.metroId, metro.id);
      return {
        total, listings: Array.from({ length: Math.min(total, limit) }, (_, i) => listing(i)),
        categoryCounts: [{ category: "FURNITURE", count: total }],
      };
    },
  };
  const catalog = loadWithStubs("src/lib/cityCatalog.ts", {
    "next/cache": { unstable_cache: read => read },
    "@/lib/listingPublicCatalogAccess": source,
    "@/lib/browseSortOptions": sorting,
    "@/lib/searchAreas": areas,
  });
  const path = category ? "src/app/browse/[metroSlug]/[category]/page.tsx" : "src/app/browse/[metroSlug]/page.tsx";
  const page = loadWithStubs(path, {
    "@/lib/db": { prisma: { metro: { findUnique: async () => metro } } },
    "@/lib/catalogPaging": paging,
    "@/lib/browseSortOptions": sorting,
    "@/lib/cityCatalog": catalog,
    "@/lib/locationDisplay": location,
    "@/lib/categories": { CATEGORY_LABELS: { FURNITURE: "Furniture" }, CATEGORY_VALUES: ["FURNITURE"] },
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/blocks": { getBlockedSellerProfileIdsFor: async () => [] },
    "@/lib/listingPublicCatalogAccess": source,
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicMetroCount: async () => shops,
      sellerPublicListingCards: async (_, ids) => ids.filter(id => !missingCard || id !== "0")
        .map(id => ({ listingId: id, sellerProfileId: listing(Number(id)).sellerId })),
    },
  });
  const request = {
    params: Promise.resolve({ metroSlug: metro.slug, category }),
    searchParams: Promise.resolve({ sort }),
  };
  let body = await page.default(request);
  if (!category) {
    const city = body.props.children;
    body = await city.type(city.props);
  }
  const links = [];
  function walk(node) {
    if (Array.isArray(node)) return node.map(walk).join("");
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (!node?.props) return "";
    const { filtersHref, href, children } = node.props;
    if (filtersHref) links.push(filtersHref);
    if (href?.startsWith("/browse?")) links.push(href);
    return walk(children);
  }
  return { text: walk(body), links, description: (await page.generateMetadata(request)).description };
}

for (const category of [undefined, "furniture"]) {
  test(`both ${category ?? "city"} links name the chosen area without pinning the next word search to Newest`, async () => {
    for (const [sort, expected] of [[undefined, null], ["invalid", null], ["price_asc", "price_asc"], ["newest", "newest"], [["popular", "newest"], "popular"]]) {
      const { links } = await cityPage({ category, sort });
      assert.equal(links.length, 2);
      assert.equal(links[0], links[1]);
      const params = new URL(links[0], "https://example.test").searchParams;
      assert.equal(params.get("sort"), expected);
      assert.equal(params.get("area"), "austin-tx");
      assert.equal(params.get("lat"), "30.27");
      assert.equal(params.get("lng"), "-97.74");
      assert.equal(params.get("radius"), "50");
      assert.equal(params.get("category"), category ? "FURNITURE" : null);
    }
  });
}

test("count makers only from the complete set of visible pieces, never from the shop directory", async () => {
  assert.match((await cityPage({ total: 1, shops: 8 })).text, /1 handmade piece from 1 local maker near Austin/);
  const few = await cityPage({ total: 3, shops: 0 });
  assert.match(few.text, /3 handmade pieces from 2 local makers/);
  assert.doesNotMatch(few.description, /0 local makers/);
  for (const input of [{ total: 25, shops: 8 }, { total: 2, missingCard: true, shops: 8 }]) {
    const partial = await cityPage(input);
    assert.doesNotMatch(partial.text, /\d+ local makers?/);
    assert.doesNotMatch(partial.description, /\d+ local makers?/);
  }
  assert.match((await cityPage({ total: 0, shops: 1 })).text, /nothing is listed yet/);
});
