import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const path = "src/app/api/account/feed/route.ts";
const DAY = 24 * 60 * 60 * 1000;

function fixture() {
  const state = { wheres: [], listings: [], favoriteIds: [] };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const capture = (rows) => async ({ where }) => {
    state.wheres.push(where);
    return rows;
  };
  const dependencies = {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/db": {
      prisma: {
        listing: { findMany: capture(state.listings) },
        blogPost: { findMany: capture([]) },
        sellerBroadcast: { findMany: capture([]) },
      },
    },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "me" }) },
    "@/lib/ratelimit": {
      safeRateLimit: async () => ({ success: true, reset: 0 }),
      rateLimitResponse: () => new Response(null, { status: 429 }),
    },
    "@/lib/privateResponse": {
      privateJson: (json, init) => Response.json(json, init),
      privateResponse: (response) => response,
    },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 20 },
    "@/lib/accountFeedCursor": {
      parseAccountFeedCursor: (value) => (value ? { date: new Date(value), id: "x", kind: "listing", legacy: false } : null),
      accountFeedCursorTieMode: () => "all",
      compareAccountFeedItemsDesc: (a, b) => b.date.localeCompare(a.date),
      isAccountFeedItemAfterCursor: () => true,
      buildAccountFeedCursor: (item) => item.id,
    },
    "@/lib/savedBlogPostOwnerAccess": { ownerSavedBlogPostIdRows: async () => [] },
    "@/lib/favoriteAccess": {
      ownerFavoriteListingIds: async (_viewer, ids) => {
        state.favoriteIds = Array.from(ids);
        return new Set();
      },
    },
    "@/lib/blocks": { getBlockedSellerProfileIdsFor: async () => [] },
    "@/lib/sellerFollowAccess": { ownerFollowedSellerIds: async () => ["seller"] },
    "@/lib/sellerProfileParticipantAccess": {
      sellerActorAccountFeedCards: async () => [{ id: "seller", displayName: "Shop", guildLevel: "NONE" }],
    },
    "@/lib/listingVisibility": { publicListingWhere: (where) => where },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Response, URL, Date, Set, Map, Promise, Math, Number, Object,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  return { state, exports };
}

test("scrolling stops at the 90 days the Terms promise", async () => {
  const subject = fixture();
  const cursor = new Date(Date.now() - 200 * DAY).toISOString();
  await subject.exports.GET(new Request(`https://example.test/api/account/feed?cursor=${encodeURIComponent(cursor)}`));
  assert.equal(subject.state.wheres.length, 3);
  for (const where of subject.state.wheres) {
    const cutoffs = where.AND.flatMap((clause) => Object.values(clause))
      .filter((value) => value?.gte instanceof Date || (value?.gte && typeof value.gte.getTime === "function"));
    assert.equal(cutoffs.length, 1);
    const age = Date.now() - cutoffs[0].gte.getTime();
    assert.ok(Math.abs(age - 90 * DAY) < 60_000);
  }
});

test("the lookahead row does not widen saved-state reads beyond displayed cards", async () => {
  const subject = fixture();
  subject.state.listings.push(...Array.from({ length: 21 }, (_, index) => ({
    id: String(index),
    title: `Piece ${index}`,
    priceCents: 1000,
    currency: "usd",
    createdAt: new Date(Date.now() - index * 1000),
    sellerId: "seller",
    photos: [],
  })));

  const result = await (
    await subject.exports.GET(new Request("https://example.test/api/account/feed"))
  ).json();

  assert.equal(result.hasMore, true);
  assert.equal(result.nextCursor, "19");
  assert.deepEqual(Array.from(result.items, (item) => item.id), subject.state.favoriteIds);
  assert.deepEqual(subject.state.favoriteIds, Array.from({ length: 20 }, (_, index) => String(index)));
});
