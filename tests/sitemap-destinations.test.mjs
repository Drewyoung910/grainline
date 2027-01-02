import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as concurrency from "../src/lib/concurrency.ts";
import * as filters from "../src/lib/listingPublicCatalogFilter.ts";
import * as publicPaths from "../src/lib/publicPaths.ts";
import * as index from "../src/lib/sitemapIndex.ts";
import * as tags from "../src/lib/tags.ts";

function fixture({ unavailable = false } = {}) {
  const updatedAt = new Date("2026-01-02T12:00:00Z");
  const cities = ["both", "shop-only", "nearby", "listing-only", "child", "commission-only"]
    .map(slug => ({ slug, id: slug, updatedAt, parentMetroId: slug === "child" ? "both" : null }));
  const directory = ["both", "nearby", "shop-only", "child", "inactive"].map(slug => ({ slug }));
  const pieces = ["both", "nearby", "listing-only", "inactive"].map(slug => ({ slug }));
  const calls = [];
  let blogReads = 0;
  const route = loadWithStubs("src/app/sitemap.ts", {
    "@/lib/db": { prisma: {
      listing: { groupBy: async () => [] },
      blogPost: { findFirst: async () => { blogReads++; return { updatedAt, type: "GIFT_GUIDE" }; } },
      metro: { findMany: async ({ where }) => {
        assert.equal(where.isActive, true);
        if (where.id) return cities.filter(city => where.id.in.includes(city.id));
        if (where.OR) return cities.filter(city => ["both", "listing-only"].includes(city.slug));
        return cities;
      } },
    } },
    "@prisma/client": { BlogPostType: { GIFT_GUIDE: "GIFT_GUIDE" } },
    "@/lib/concurrency": concurrency,
    "@/lib/cityCatalog": { citiesWithPieces: async () => pieces },
    "@/lib/listingPublicCatalogFilter": filters,
    "@/lib/tags": tags,
    "@/lib/publicPaths": publicPaths,
    "@/lib/sitemapIndex": index,
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicBlogAuthorSitemap: async () => [],
      sellerPublicMetroStaticSlugs: async () => directory,
      sellerPublicMetroCount: async (...args) => {
        calls.push(args);
        if (unavailable) throw new Error("maker count unavailable");
        return ["both", "child"].includes(args[1]) ? 1 : 0;
      },
    },
    "@/lib/commissionRequestAccess": { publicCommissionRequestMetroIds: async () => ["commission-only"] },
    "@/lib/popularTags": { getPopularListingTags: async () =>
      ["oak", "oak", "a".repeat(24), "b".repeat(25), "red oak", "Oak", "café", "end-grain", "東京"] },
  });
  return {
    route, calls, blogReads: () => blogReads,
    paths: async () => (await route.default({ id: Promise.resolve("0") }))
      .map(({ url }) => url.replace("https://thegrainline.com", "")),
  };
}

test("sitemap chunks can refresh on the index schedule", () => {
  assert.equal(fixture().route.revalidate, 3600);
});

test("each active city links only its populated destinations, including nearby pieces", async () => {
  const f = fixture();
  const paths = await f.paths();
  assert.deepEqual(paths.filter(p => p.startsWith("/browse/")).sort(),
    ["/browse/both", "/browse/listing-only", "/browse/nearby"]);
  assert.deepEqual(paths.filter(p => p.startsWith("/makers/")).sort(), ["/makers/both", "/makers/child"]);
  assert.deepEqual(paths.filter(p => p.startsWith("/commission/")), ["/commission/commission-only"]);
  assert.deepEqual(f.calls.sort((a, b) => a[1].localeCompare(b[1])), [
    [null, "both", true, true], [null, "child", false, true],
    [null, "nearby", true, true], [null, "shop-only", true, true],
  ]);
});

test("a maker count failure does not replace the cached sitemap with a partial one", async () => {
  await assert.rejects(fixture({ unavailable: true }).paths(), /maker count unavailable/);
});

test("link the blog once without fetching or advertising its filter combinations", async () => {
  const f = fixture();
  assert.deepEqual((await f.paths()).filter(p => p.startsWith("/blog")), ["/blog"]);
  assert.equal(f.blogReads(), 1);
});

test("publish each valid tag once and never redirect to a normalized or shortened slug", async () => {
  const paths = await fixture().paths();
  assert.deepEqual(paths.filter(p => p.startsWith("/tag/")),
    ["/tag/oak", "/tag/" + "a".repeat(24), "/tag/end-grain", "/tag/" + encodeURIComponent("東京")]);
});
