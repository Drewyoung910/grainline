import assert from "node:assert/strict";
import { loadWithStubs as load } from "./helpers/load-with-stubs.mjs";
import { test } from "node:test";
import { resolveSitemap } from "next/dist/build/webpack/loaders/metadata/resolve-route-data.js";
import * as sitemapIndex from "../src/lib/sitemapIndex.ts";
import * as publicPaths from "../src/lib/publicPaths.ts";
import * as urls from "../src/lib/urlValidation.ts";

const client = { ListingStatus: { ACTIVE: "ACTIVE", SOLD_OUT: "SOLD_OUT" }, BlogPostType: {} };
const visibility = load("src/lib/listingVisibility.ts", { "@prisma/client": client });
const base = "https://cdn.thegrainline.com/listingImage/user_abc/";
const hero = base + "walnut.webp";
const second = base + "end-grain.jpg";

async function listings(photos) {
  let query;
  const findMany = async options => {
    query = options;
    return photos.map((items, i) => ({
      id: "id" + i, title: "Walnut & oak", updatedAt: new Date(0),
      photos: items.slice(0, options.select.photos?.take).map(url => ({ url, originalUrl: base + "raw.jpg" })),
    }));
  };
  const route = load("src/app/sitemap.ts", {
    "@/lib/db": { prisma: { listing: { findMany } } },
    "@sentry/nextjs": {}, "@prisma/client": client, "@/lib/categories": {},
    "@/lib/blogVisibility": {}, "@/lib/popularTags": {}, "@/lib/commissionRequestAccess": {},
    "@/lib/sellerProfilePublicAccess": {}, "@/lib/listingVisibility": visibility,
    "@/lib/sitemapIndex": sitemapIndex, "@/lib/urlValidation": urls, "@/lib/publicPaths": publicPaths,
    "@/lib/sitemapSourceCounts": { sitemapSourceCounts: async () => ({
      listingCount: photos.length, sellerCount: 0, customerPhotoSellerCount: 0,
      blogPostCount: 0, commissionCount: 0,
    }) },
  });
  const rows = await route.default({ id: Promise.resolve("1") });
  return { rows, query, xml: resolveSitemap(rows) };
}

test("the real Next sitemap includes only distinct display photos on the public listing chunk", async () => {
  const { query, rows, xml } = await listings([[hero, hero, second, base + "fourth.png"], []]);
  assert.deepEqual(rows[0].images, [hero, second]);
  assert.equal(rows[1].images, undefined);
  assert.deepEqual(query.where.AND[0], { status: "ACTIVE", isPrivate: false, archivedAt: null, sellerPubliclyOrderable: true });
  assert.deepEqual(query.select.photos.select, { url: true });
  assert.equal(query.select.photos.take, 3);
  assert.deepEqual(query.select.photos.orderBy, [{ sortOrder: "asc" }, { id: "asc" }]);
  assert.equal(query.take, 5000);
  assert.ok(xml.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'));
  assert.deepEqual([...xml.matchAll(/<image:loc>([^<]+)<\/image:loc>/gu)].map(m => m[1]), [hero, second]);
  assert.equal(xml.match(/<url>/gu).length, 2);
  assert.doesNotMatch(xml, /raw\.jpg|fourth\.png/u);
});

test("the XML omits other media, invalid links and URL parameters without dropping the piece", async () => {
  const inputs = [
    "", "no url", hero.replace("https:", "http:"), hero.replace("cdn.", "outside."),
    hero.replace("listingImage", "messageImage"), hero.replace("listingImage", "caseEvidenceImage"),
    hero.replace("listingImage", "blogImage"), hero.replace("https://", "https://user@"),
    hero + "?download=1&signature=value", hero + "#preview", base + "a&b.png",
    base + "a<b.png", base + "%2Fname.jpg", base + "video.mp4", base + "unverified.svg",
  ];
  const { rows, xml } = await listings(inputs.map(url => [url]));
  assert.equal(rows.length, inputs.length);
  assert.ok(rows.every(row => row.images === undefined));
  assert.doesNotMatch(xml, /xmlns:image|<image:|listingImage|messageImage/u);
});
