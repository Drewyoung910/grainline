import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

// The app role cannot see sold, hidden, custom or vacation listings, so a
// direct Review aggregate through Listing only finds part of a maker's reviews.
function fixture({ allReviews, visibleReviews, current = allReviews }) {
  const saved = [];
  const events = [];
  const tx = {
    $executeRaw: async () => { events.push("metrics lock"); return 0; },
    $queryRaw: async () => [{ sellerUserId: "user_1", createdAtEpochMillis: BigInt(Date.now() - 200 * 86_400_000) }],
    review: { aggregate: async () => ({ _avg: { ratingX2: visibleReviews.avg * 2 }, _count: { _all: visibleReviews.count } }) },
    sellerRatingSummary: { findUniqueOrThrow: async ({ where }) => {
      assert.deepEqual(where, { sellerProfileId: "seller_1" });
      events.push("summary read");
      if (!current) throw new Error("summary missing");
      return { reviewCount: current.count, averageRating: current.avg };
    } },
    sellerMetrics: { findUnique: async () => null, upsert: async ({ create, update }) => { saved.push({ create, update }); } },
  };
  const { calculateSellerMetrics, getFreshSellerMetrics } = loadWithStubs("src/lib/metrics.ts", {
    "@prisma/client": { Prisma: { sql: (strings, ...values) => ({ strings, values }) } },
    "@/lib/db": { prisma: { $transaction: async (run) => {
      events.push("metrics transaction");
      return run(tx);
    } } },
    "@/lib/metricsState": { metricsPeriodStart: () => new Date(0) },
    "@/lib/sellerRatingSummary": {
      refreshSellerRatingSummary: async (sellerProfileId, db) => {
        assert.equal(sellerProfileId, "seller_1");
        assert.equal(db, undefined, "the refresh must use its own short transaction");
        events.push("rating refresh");
        return allReviews;
      },
    },
    "@/lib/orderSellerMetricsAuthority": {
      readOrderSellerMetricsFacts: async (sellerProfileId) => ({
        sellerProfileId, completedOrderCount: 40, totalSalesCents: 500_000, shippedCount: 10, onTimeCount: 10,
      }),
    },
    "@/lib/caseSellerAggregateAuthority": { getCaseSellerActiveCount: async () => 0 },
    "@/lib/conversationMessageAuthority": {
      getSellerMessageResponseMetrics: async () => ({ buyerInitiatedCount: 10, sellerRespondedCount: 10 }),
    },
  });
  return { calculateSellerMetrics, getFreshSellerMetrics, saved, events };
}

test("Guild metrics count reviews on listings the app role cannot see", async () => {
  const run = fixture({ allReviews: { avg: 4.8, count: 30 }, visibleReviews: { avg: 4, count: 6 } });
  const result = await run.calculateSellerMetrics("seller_1");
  assert.equal(result.reviewCount, 30);
  assert.equal(result.averageRating, 4.8);
  assert.equal(run.saved.length, 1);
  assert.equal(run.saved[0].create.reviewCount, 30);
  assert.equal(run.saved[0].update.averageRating, 4.8);
  // Listing locks taken by the refresh are released before the metrics work.
  assert.deepEqual(run.events, ["rating refresh", "metrics transaction", "metrics lock", "summary read"]);
});

test("the dashboard's refresh counts the same reviews", async () => {
  const run = fixture({ allReviews: { avg: 4.8, count: 30 }, visibleReviews: { avg: 4, count: 6 } });
  const result = await run.getFreshSellerMetrics("seller_1", 3, null);
  assert.equal(result.reviewCount, 30);
  assert.deepEqual(run.events, ["rating refresh", "metrics transaction", "metrics lock", "summary read"]);
});

test("a delayed Guild check cannot overwrite a newer rating committed before the metrics lock", async () => {
  for (const [first, current] of [
    [{ count: 24, avg: 4.6875 }, { count: 25, avg: 4.7 }],
    [{ count: 25, avg: 4.7 }, { count: 24, avg: 4.6875 }],
  ]) {
    const run = fixture({ allReviews: first, current });
    const result = await run.calculateSellerMetrics("seller_1");
    assert.deepEqual([result.reviewCount, result.averageRating], [current.count, current.avg]);
    assert.equal(run.saved[0].update.reviewCount, current.count);
    assert.equal(run.saved[0].update.averageRating, current.avg);
  }
});

test("a missing or damaged rating summary cannot be saved as a fresh Guild result", async () => {
  for (const current of [null, { count: -1, avg: 4 }, { count: 25, avg: NaN }]) {
    const run = fixture({ allReviews: { count: 25, avg: 5 }, current });
    await assert.rejects(run.getFreshSellerMetrics("seller_1", 3, null), /summary/i);
    assert.equal(run.saved.length, 0);
  }
});

test("a shop with no reviews has a zero average", async () => {
  const run = fixture({ allReviews: { avg: 0, count: 0 }, visibleReviews: { avg: 0, count: 0 } });
  const result = await run.calculateSellerMetrics("seller_1");
  assert.deepEqual([result.reviewCount, result.averageRating], [0, 0]);
});
