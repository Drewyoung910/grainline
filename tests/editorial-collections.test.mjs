import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as collections from "../src/lib/editorialCollections.ts";
import * as paths from "../src/lib/publicPaths.ts";
import * as queryParams from "../src/lib/queryParams.ts";
import * as money from "../src/lib/money.ts";
import * as location from "../src/lib/locationDisplay.ts";
import * as metadata from "../src/lib/siteMetadata.ts";

const link = { default: "a" };
const card = loadWithStubs("src/components/ListingCard.tsx", {
  "next/link": link,
  "@/lib/publicPaths": paths, "@/lib/money": money, "@/lib/locationDisplay": location,
  "@/components/CardMediaImage": loadWithStubs("src/components/CardMediaImage.tsx"),
  "@/components/ListingPhotoPlaceholder": loadWithStubs("src/components/ListingPhotoPlaceholder.tsx"),
  "@/components/FavoriteButton": loadWithStubs("src/components/FavoriteButton.tsx", {
    "@/components/Toast": { useToast: () => ({}) },
  }),
});
const collection = { slug: "test-picks", title: "Test picks", description: "Pieces for the table." };
function piece(id, changes = {}) {
  return {
    id, title: "Piece " + id, sellerId: "maker-" + id, status: "ACTIVE", listingType: "IN_STOCK",
    stockQuantity: 1, priceCents: 5000, currency: "usd", photos: [], ...changes,
  };
}
function fixture(listingIds, { signedIn = false, rows = [], sellers = {} } = {}) {
  const catalogCalls = [], savedCalls = [];
  const viewer = signedIn ? "viewer" : null;
  const published = [{ ...collection, listingIds }];
  const shared = {
    "next/link": link,
    "@/lib/siteMetadata": metadata,
    "@/lib/editorialCollections": { ...collections, editorialCollections: published },
    "@clerk/nextjs/server": { auth: () => ({ userId: signedIn ? "account" : null }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: () => ({ id: viewer }) },
  };
  const page = loadWithStubs("src/app/blog/collections/[slug]/page.tsx", {
    ...shared,
    "next/navigation": { notFound: () => { throw new Error("404"); } },
    "@/components/ListingCard": card,
    "@/components/ClickTracker": loadWithStubs("src/components/ClickTracker.tsx"),
    "@/lib/listingPublicCatalogAccess": { listingPublicCatalogPage: (who, filter, offset, limit) => {
      assert.equal(who, viewer);
      catalogCalls.push([filter, offset, limit]);
      return { listings: rows };
    } },
    "@/lib/sellerProfilePublicAccess": { sellerPublicListingCards: (who, ids) => {
      assert.equal(who, viewer);
      return ids.filter(id => sellers[id] !== null).map(id => ({
        listingId: id, sellerProfileId: "maker-" + id, displayName: "Maker " + id,
        acceptingNewOrders: true, ...sellers[id],
      }));
    } },
    "@/lib/favoriteAccess": { ownerFavoriteListingIds: (who, ids) => {
      assert.ok(signedIn);
      assert.equal(who, viewer);
      savedCalls.push(ids);
      return new Set(["tray"]);
    } },
    "@/lib/sellerRatingSummary": { getSellerRatingMap: () => new Map() },
  });
  const props = { params: Promise.resolve({ slug: collection.slug }) };
  async function blog(search = {}) {
    const index = loadWithStubs("src/app/blog/page.tsx", {
      ...shared, "@/lib/queryParams": queryParams,
      "@/lib/blocks": { getBlockedIdsFor: () => ({ blockedUserIds: [], blockedSellerIds: [] }) },
      "@/lib/db": { prisma: { blogPost: { count: () => 0, findMany: () => [] } } },
      "@/lib/popularBlogTags": { getPopularBlogTagRows: () => [{ tag: "oak", count: 1 }] },
      "@/lib/searchSuggestionResults": { humanizeSearchTag: tag => tag },
      "@/lib/json-ld": { safeJsonLd: JSON.stringify },
    });
    const content = index.default({ searchParams: Promise.resolve(search) }).props.children;
    return renderToStaticMarkup(await content.type(content.props));
  }
  return {
    published, catalogCalls, savedCalls, blog,
    render: async () => renderToStaticMarkup(await page.default(props)),
    metadata: () => page.generateMetadata(props),
  };
}

test("published collections use unique URLs and fit one exact Browse request", () => {
  const seen = new Set();
  for (const { slug, title, description, listingIds } of collections.editorialCollections) {
    assert.match(slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(!seen.has(slug) && title.trim() && description.trim());
    seen.add(slug);
    assert.ok(new Set(listingIds).size <= 20);
    for (const id of listingIds) assert.match(id, /^[A-Za-z0-9._:-]{1,191}$/);
  }
});

test("Blog keeps topics and RSS, omits picks on filtered views and removes unpublished links and pages", async () => {
  const f = fixture(["tray"]);
  const html = await f.blog();
  assert.match(html, /href="\/blog\/collections\/test-picks"/);
  assert.match(html, /href="\/blog\?tags=oak"/);
  assert.match(html, /application\/rss\+xml/);
  assert.doesNotMatch(html, /tray/);
  assert.doesNotMatch(await f.blog({ author: "maker" }), /test-picks/);
  assert.equal((await f.metadata()).alternates.canonical, "https://thegrainline.com/blog/collections/test-picks");
  f.published.length = 0;
  assert.doesNotMatch(await f.blog(), /Hand-picked collections/);
  await assert.rejects(f.render, /404/);
  await assert.rejects(f.metadata, /404/);
  assert.deepEqual(f.catalogCalls, []);
});

test("first pick wins, even with reversed Browse rows, repeated picks or a replacement", async () => {
  const rows = [piece("bowl"), piece("tray"), piece("cup")];
  const f = fixture(["tray", "bowl", "tray"], { signedIn: true, rows });
  const html = await f.render();
  assert.deepEqual(f.catalogCalls, [[{ listingIds: ["tray", "bowl"] }, 0, 2]]);
  assert.deepEqual(f.savedCalls, [["tray", "bowl"]]);
  assert.deepEqual(html.match(/Piece \w+/g), ["Piece tray", "Piece bowl"]);
  assert.match(html, /href="\/listing\/tray--piece-tray"/);
  assert.match(html, /href="\/seller\/maker-tray--maker-tray"/);
  assert.equal(html.match(/aria-pressed="true"/g)?.length, 1);
  f.published[0].listingIds = ["cup", "bowl"];
  assert.deepEqual((await f.render()).match(/Piece \w+/g), ["Piece cup", "Piece bowl"]);
});

test("unavailable, missing and mismatched items stay hidden and return in place with current details", async () => {
  const ids = Object.freeze(["tray", "sold", "cup", "absent", "paused", "unknown", "gone", "changed"]);
  const rows = [
    piece("cup", { listingType: "MADE_TO_ORDER", stockQuantity: null }),
    piece("tray", { stockQuantity: 0 }), piece("sold", { status: "SOLD" }), piece("paused"),
    piece("gone"), piece("changed"), piece("unknown", { stockQuantity: null }),
  ];
  const sellers = { paused: { acceptingNewOrders: false }, gone: null, changed: { sellerProfileId: "other" } };
  const f = fixture(ids, { rows, sellers });
  assert.deepEqual((await f.render()).match(/Piece \w+/g), ["Piece cup"]);
  rows[1] = piece("tray", { title: "Updated tray", priceCents: 8800 });
  rows.push(piece("absent"));
  sellers.paused.acceptingNewOrders = true;
  const restored = await f.render();
  assert.match(restored, /Updated tray.*\$88.*Piece cup.*Piece absent.*Piece paused/);
  assert.deepEqual(f.catalogCalls[1][0].listingIds, ids);
  assert.deepEqual(f.savedCalls, []);
});

test("empty choices never broaden the search and sold-out collections still offer navigation", async () => {
  for (const ids of [[], ["tray"]]) {
    const f = fixture(ids, { signedIn: true, rows: [piece("tray", { status: "SOLD_OUT" })] });
    const html = await f.render();
    assert.match(html, /None of these pieces are available/);
    assert.match(html, /href="\/browse"/);
    assert.match(html, /href="\/blog"/);
    assert.doesNotMatch(html, /<li>|tray/);
    assert.equal(f.catalogCalls.length, ids.length);
    assert.deepEqual(f.savedCalls, []);
  }
});
