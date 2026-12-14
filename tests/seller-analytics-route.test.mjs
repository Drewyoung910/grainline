import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function getAnalytics(range, {
  topListings = [], archivedIds = [], viewGroups, calls = [], buckets = [],
  revenue = 0, seller = "seller-1", expected = 200, views = 0, clicks = 0,
  orders = 0, totalBuyers = 0, repeatBuyers = 0, signedIn = true, setup = true,
} = {}) {
  const emptyAggregate = async () => { calls.push(["profile"]); return { _sum: {} }; };
  const route = loadWithStubs("src/app/api/seller/analytics/route.ts", {
    "@prisma/client": { Prisma },
    "@clerk/nextjs/server": { auth: async () => ({ userId: signedIn ? "clerk-1" : null }) },
    "@/lib/db": {
      prisma: {
        $queryRaw: async () => [],
        listing: {
          count: async () => 0,
          findMany: async () => archivedIds.map((id) => ({ id })),
        },
        listingViewDaily: {
          aggregate: async ({ where }) => { calls.push(["views", where.sellerProfileId]); return { _sum: { views, clicks } }; },
          groupBy: async () => {
            calls.push(["daily"]);
            const date = new Date();
            date.setUTCHours(0, 0, 0, 0);
            return viewGroups ?? [{ date, _sum: { views, clicks } }];
          },
          findMany: async () => {
            throw new Error("the chart must not load one row per listing per day");
          },
        },
        sellerProfileViewDaily: { aggregate: emptyAggregate },
        sellerMetrics: { findUnique: async () => { calls.push(["guild"]); return null; } },
      },
    },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "user-1" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/privateResponse": { privateJson: (body, init) => ({ status: init?.status ?? 200, body }) },
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerCore: async () => ({ sellerProfileId: "seller-1", createdAt: new Date("2020-01-01T00:00:00Z"), chargesEnabled: setup }),
    },
    "@/lib/sellerOwnerPrivateAccess": {
      sellerOwnerPrivateState: async () => ({ onboardingComplete: setup, profileViews: 0 }),
    },
    "@/lib/orderParticipantReadAuthority": { countSellerOrders: async () => 0 },
    "@/lib/stockNotificationAccess": { sellerStockNotificationRangeCount: async () => { calls.push(["stock"]); return 0; } },
    "@/lib/orderSellerAnalyticsAuthority": {
      readSellerOrderAnalyticsSummary: async ({ actorUserId }) => {
        calls.push(["summary", actorUserId]);
        return { sellerProfileId: seller, totalRevenueCents: revenue, totalOrders: orders, totalBuyers, repeatBuyers };
      },
      readSellerOrderAnalyticsBuckets: async () => { calls.push(["buckets"]); return buckets; },
      readSellerOrderTopListings: async () => { calls.push(["listings"]); return topListings; },
    },
    "@/lib/listingOwnerAccess": {
      listingOwnerCounts: async () => { calls.push(["active"]); return { activeCount: 0 }; },
      listingOwnerRatingBuckets: async () => { calls.push(["ratings"]); return []; },
      listingOwnerActionState: async (_actorId, listingId) => ({
        id: listingId,
        archivedAt: archivedIds.includes(listingId) ? new Date("2026-01-01T00:00:00Z") : null,
      }),
    },
    "@/lib/favoriteAccess": {
      sellerFavoriteRangeCount: async actor => { calls.push(["saves", actor]); return 8; },
    },
    "@/lib/metrics": {
      getFreshSellerMetrics: async () => ({ averageRating: 0, reviewCount: 0, onTimeShippingRate: 0, responseRate: 0, accountAgeDays: 0, totalSalesCents: 0, activeCaseCount: 0 }),
      meetsGuildMasterRequirements: () => ({ allMet: false }),
    },
    "@/lib/money": { formatCurrencyCents: (cents) => String(cents) },
    "@/lib/metricsState": { floorMetric: (value, decimals = 1) => Math.floor(value * 10 ** decimals + 1e-9) / 10 ** decimals },
  });
  const response = await route.GET(new Request(`https://example.test/?range=${range}`));
  assert.equal(response.status, expected, JSON.stringify(response.body));
  return response.body;
}

test("the last 365 days chart never shows the same month label twice", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-11-29T12:00:00Z"),
  });

  const { chartData } = await getAnalytics("last365");
  assert.equal(chartData.length, 13);
  const labels = chartData.map((bucket) => bucket.label);
  assert.equal(new Set(labels).size, labels.length, labels.join(", "));
  assert.match(labels[0], /^[A-Z][a-z]{2} '\d{2}$/);
  assert.match(labels[12], /^[A-Z][a-z]{2}$/);
});

test("a 365-day range starting on the first of a month uses 12 unique month buckets", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-11-30T12:00:00Z"),
  });

  const { chartData } = await getAnalytics("last365");
  assert.equal(chartData.length, 12);
  const labels = chartData.map((bucket) => bucket.label);
  assert.equal(new Set(labels).size, labels.length, labels.join(", "));
  for (const label of labels) assert.match(label, /^[A-Z][a-z]{2}$/);
});

test("the three-month option returns 90 calendar-day buckets including today", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-08T12:00:00Z") });
  const data = await getAnalytics("last90");
  assert.equal(data.range, "last90");
  assert.equal(data.chartGrouping, "day");
  assert.equal(data.chartData.length, 90);
  assert.equal(new Date(data.startDate).toISOString(), "2026-09-10T00:00:00.000Z");
});

test("a calendar-year chart keeps plain month labels", async () => {
  const { chartData } = await getAnalytics("year");
  for (const bucket of chartData) assert.match(bucket.label, /^[A-Z][a-z]{2}$/);
});

test("top listings say which ones are archived, because those pages 404 even for the owner", async () => {
  const row = (id) => ({ id, title: id, createdAt: new Date("2026-01-01T00:00:00Z"), totalRevenueCents: 0 });
  const { topListings } = await getAnalytics("last30", {
    topListings: [row("live"), row("gone")],
    archivedIds: ["gone"],
  });
  assert.deepEqual(topListings.map(({ id, archived }) => [id, archived]), [["live", false], ["gone", true]]);
});

test("the views chart sums views per day in the database, not one row per listing", async () => {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const { chartData } = await getAnalytics("last30", {
    viewGroups: [{ date: today, _sum: { views: 7, clicks: 3 } }],
  });
  const totals = chartData.reduce((sum, bucket) => [sum[0] + bucket.views, sum[1] + bucket.clicks], [0, 0]);
  assert.deepEqual(totals, [7, 3]);
});

test("Guild failure explanations round down, so a failing metric never reads as its threshold", async () => {
  const { floorMetric } = await import("../src/lib/metricsState.ts");
  // 4.49 stars, 189/199 on time and 269/299 answered all fail; ordinary
  // rounding would print 4.5, 95.0% and 90.0%.
  assert.equal(floorMetric(4.49).toFixed(1), "4.4");
  assert.equal(floorMetric((189 / 199) * 100).toFixed(1), "94.9");
  assert.equal(floorMetric((269 / 299) * 100).toFixed(1), "89.9");
  const { readFileSync } = await import("node:fs");
  const route = readFileSync("src/app/api/seller/analytics/route.ts", "utf8");
  const page = readFileSync("src/app/dashboard/analytics/page.tsx", "utf8");
  assert.match(route, /currently \$\{floorMetric\(metrics\.averageRating\)\.toFixed\(1\)\}/);
  assert.match(route, /floorMetric\(metrics\.onTimeShippingRate \* 100\)/);
  assert.match(route, /floorMetric\(metrics\.responseRate \* 100\)/);
  assert.match(page, /floorMetric\(data\.guildMetrics\.averageRating\)/);
  assert.match(page, /pct\(floorMetric\(data\.guildMetrics\.onTimeShippingRate \* 100\)\)/);
  assert.match(page, /pct\(floorMetric\(data\.guildMetrics\.responseRate \* 100\)\)/);
});

test("seller ratios keep observed counts, suppress missing denominators and avoid mismatched lifetime data", async () => {
  const activity = { orders: 21, clicks: 25, views: 20 };
  const month = await getAnalytics("last30", activity);
  assert.equal(month.engagement.conversionRate, 105);
  assert.equal(month.engagement.clickThroughRate, 125);
  const lifetime = await getAnalytics("alltime", activity);
  assert.equal(lifetime.engagement.conversionRate, null);
  assert.equal(lifetime.engagement.clickThroughRate, 125);
  const empty = await getAnalytics("today");
  assert.equal(empty.engagement.conversionRate, null);
  assert.equal(empty.engagement.clickThroughRate, null);
});

test("daily engagement stays in the overview without invented hourly chart values", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14T02:30:00Z") });
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  const result = await getAnalytics("today", { views: 17, clicks: 4,
    viewGroups: [{ date: day, _sum: { views: 17, clicks: 4 } }] });
  assert.equal(result.engagement.totalViews, 17);
  assert.equal(result.engagement.totalClicks, 4);
  assert.equal(result.chartData.length, 3);
  assert.ok(result.chartData.every(hour => hour.views === null && hour.clicks === null && hour.orders === 0));
});

test("repeat buyers show the shop's actual all-time numerator and denominator, even for one day", async () => {
  const result = await getAnalytics("yesterday", { orders: 1, totalBuyers: 12, repeatBuyers: 5 });
  assert.equal(result.totalBuyers, 12);
  assert.equal(result.repeatBuyers, 5);
  assert.equal(result.repeatBuyerRate, 41.7);
  assert.equal((await getAnalytics("last30")).totalBuyers, 0);
});

test("Workshop cards request only the signed-in shop's totals", async () => {
  const calls = [];
  const data = await getAnalytics("last7&view=workshop&sellerId=other", { calls, orders: 2, revenue: 3456, views: 12 });
  assert.deepEqual(data, {
    range: "last7", overview: { totalRevenueCents: 3456, totalOrders: 2 },
    engagement: { totalViews: 12, favoritesCount: 8 },
  });
  assert.deepEqual(calls.sort(), [["saves", "user-1"], ["summary", "user-1"], ["views", "seller-1"]]);
  await getAnalytics("last7&view=workshop", { seller: "wrong", expected: 500 });
});

test("today and this week stop at the current UTC period, yesterday includes all 24 hours", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
  const bucket = new Date();
  const args = { buckets: [{ bucket, orders: 2, revenue: 3456 }], orders: 2, revenue: 3456 };
  for (const range of ["today", "week"]) {
    const data = await getAnalytics(range, args);
    assert.equal(data.chartData.length, 1);
    assert.equal(data.chartData[0].orders, data.overview.totalOrders);
    assert.equal(data.chartData[0].revenue, data.overview.totalRevenueCents);
  }
  const yesterday = await getAnalytics("yesterday");
  assert.equal(yesterday.chartData.length, 24);
  assert.equal(yesterday.chartData.at(-1).timestamp, "2026-12-13T23:00:00.000Z");
});

test("listing pace counts UTC dates touched, including a partial first and last day", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14T00:01:00Z") });
  const topListings = [{ id: "sale", createdAt: new Date("2026-12-13T23:59:00Z"), totalRevenueCents: 4000 }];
  assert.equal((await getAnalytics("last7", { topListings })).topListings[0].revenuePerActiveDayCents, 2000);
  assert.equal((await getAnalytics("yesterday", { topListings })).topListings[0].revenuePerActiveDayCents, 4000);
});

test("overview and chart use one daily traffic read across the year boundary", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T10:00:00Z") });
  const calls = [];
  const viewGroups = ["2025-12-31","2026-01-01"].map(d => ({ date: new Date(d), _sum: { views: 5, clicks: 2 } }));
  const data = await getAnalytics("last365", { calls, viewGroups });
  assert.equal(data.engagement.totalViews, 10);
  assert.equal(data.engagement.totalClicks, 4);
  assert.deepEqual(data.chartData.slice(-2).map(row => row.views), [5, 5]);
  assert.equal(calls.some(([read]) => read === "views"), false);
});

test("Workshop totals stay behind sign-in and shop access checks", async () => {
  const calls = [];
  await getAnalytics("last30&view=workshop", { calls, signedIn: false, expected: 401 });
  const blocked = await getAnalytics("last30&view=workshop", { calls, setup: false, expected: 409 });
  assert.equal(blocked.code, "SETUP_REQUIRED");
  assert.deepEqual(calls, []);
});

test("calendar pace clips older listings to the selected window", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T23:59:59Z") });
  const topListings = [{ id: "older", createdAt: new Date("2024-12-01T00:00:00Z"), totalRevenueCents: 7000 }];
  const week = await getAnalytics("week", { topListings });
  assert.equal(week.topListings[0].revenuePerActiveDayCents, 1000);
  assert.deepEqual(week.chartData.map(d => d.label), ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
});
