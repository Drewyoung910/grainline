import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import * as metricsState from "../src/lib/metricsState.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function getAnalytics(range, {
  topListings = [], archivedIds = [], viewGroups = [], views = 0, clicks = 0, orders = 0,
  totalBuyers = 0, repeatBuyers = 0, calls = [], revenue = 0, signedIn = true, setup = true,
  seller = "seller-1", expected = 200, guildOffline = false, pastOrders = 0,
} = {}) {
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
          aggregate: async ({ where }) => {
            calls.push(["views", where.sellerProfileId, where.date.gte.toISOString()]);
            return { _sum: { views, clicks } };
          },
          groupBy: async () => { calls.push(["daily"]); return viewGroups; },
          findMany: async () => {
            throw new Error("the chart must not load one row per listing per day");
          },
        },
        sellerProfileViewDaily: { aggregate: async () => { calls.push(["profile"]); return { _sum: {} }; } },
        sellerMetrics: { findUnique: async () => {
          calls.push(["guild"]);
          if (guildOffline) throw new Error("Guild unavailable");
          return null;
        } },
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
    "@/lib/orderParticipantReadAuthority": { countSellerOrders: async () => pastOrders },
    "@/lib/favoriteAccess": {
      sellerFavoriteRangeCount: async actor => { calls.push(["saves", actor]); return 8; },
    },
    "@/lib/stockNotificationAccess": {
      sellerStockNotificationRangeCount: async () => { calls.push(["stock"]); return 0; },
    },
    "@/lib/orderSellerAnalyticsAuthority": {
      readSellerOrderAnalyticsSummary: async ({ actorUserId }) => {
        calls.push(["summary", actorUserId]);
        return { sellerProfileId: seller, totalRevenueCents: revenue, totalOrders: orders, totalBuyers, repeatBuyers };
      },
      readSellerOrderAnalyticsBuckets: async () => { calls.push(["buckets"]); return []; },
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
    "@/lib/metrics": {
      getFreshSellerMetrics: async () => ({ averageRating: 0, reviewCount: 0, onTimeShippingRate: 0, responseRate: 0, accountAgeDays: 0, totalSalesCents: 0, activeCaseCount: 0 }),
      meetsGuildMasterRequirements: () => ({ allMet: false }),
    },
    "@/lib/money": { formatCurrencyCents: (cents) => String(cents) },
    "@/lib/metricsState": metricsState,
  });
  const response = await route.GET(new Request(`https://example.test/?range=${range}`));
  assert.equal(response.status, expected, JSON.stringify(response.body));
  return response.body;
}

test("Workshop reads only the signed-in shop’s card totals and keeps the exact UTC retention boundary", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T00:00:00Z") });
  const calls = [];
  const data = await getAnalytics("alltime&view=workshop&sellerId=other", { calls, orders: 2, revenue: 3456, views: 12 });
  assert.deepEqual(calls.sort(), [
    ["saves", "user-1"], ["summary", "user-1"], ["views", "seller-1", "2024-12-15T00:00:00.000Z"],
  ]);
  assert.deepEqual(data, {
    range: "alltime", overview: { totalRevenueCents: 3456, totalOrders: 2 },
    engagement: { totalViews: 12, favoritesCount: 8 },
  });
});

test("Workshop remains available during a Guild read failure while the detailed report still needs Guild", async () => {
  await getAnalytics("last7", { guildOffline: true, expected: 500 });
  const data = await getAnalytics("last7&view=workshop", { guildOffline: true, orders: 2 });
  assert.equal(data.overview.totalOrders, 2);
});

test("Workshop keeps sign-in, setup and matching shop checks", async () => {
  const calls = [];
  await getAnalytics("last30&view=workshop", { calls, signedIn: false, expected: 401 });
  const blocked = await getAnalytics("last30&view=workshop", { calls, setup: false, expected: 409 });
  assert.equal(blocked.code, "SETUP_REQUIRED");
  assert.equal(blocked.error, "Connect Stripe to start accepting orders.");
  assert.deepEqual(calls, []);
  await getAnalytics("last30&view=workshop", { setup: false, pastOrders: 1 });
  await getAnalytics("last30&view=workshop", { seller: "other", expected: 500 });
});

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

test("this week stops at the current UTC day instead of charting future empty days", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-16T12:00:00Z") });
  const result = await getAnalytics("week");
  assert.deepEqual(result.chartData.map((bucket) => bucket.label), ["Mon", "Tue", "Wed"]);
});

test("traffic before the retained daily history is unavailable rather than zero", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T12:00:00Z") });
  const result = await getAnalytics("alltime", {
    views: 30,
    viewGroups: [{ date: new Date("2026-12-15T00:00:00Z"), _sum: { views: 30, clicks: 4 } }],
  });
  assert.equal(result.trafficStart, "2024-12-16T00:00:00.000Z");
  assert.deepEqual(result.chartData.map((bucket) => bucket.views), [null, null, null, null, null, 0, 30]);
  assert.equal(result.engagement.totalViews, 30);
});

test("repeat buyers show the shop's actual all-time numerator and denominator, even for one day", async () => {
  const result = await getAnalytics("yesterday", { orders: 1, totalBuyers: 12, repeatBuyers: 5 });
  assert.equal(result.totalBuyers, 12);
  assert.equal(result.repeatBuyers, 5);
  assert.equal(result.repeatBuyerRate, 41.7);
  assert.equal((await getAnalytics("last30")).totalBuyers, 0);
});

test("Guild Master approval rechecks eligibility even when the queue shows a passing score", async t => {
  const staff = { id: "staff", role: "EMPLOYEE" };
  const snapshot = {
    sellerProfileId: "profile", periodMonths: 3, calculatedAt: new Date(),
    averageRating: 4.5, reviewCount: 25, onTimeShippingRate: 0.95, responseRate: 0.9,
    accountAgeDays: 180, totalSalesCents: 100000, completedOrderCount: 20, activeCaseCount: 0,
  };
  const sellerProfile = { id: "profile", userId: "owner", ownerAccountActive: true, sellerMetrics: snapshot };
  const target = { id: "application", sellerProfileId: "profile", status: "GUILD_MASTER_PENDING", sellerProfile };
  const calls = [];
  let current;
  const page = loadWithStubs("src/app/admin/verification/page.tsx", {
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => staff },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "staff", sessionId: "session" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "next/headers": { cookies: async () => new Map() },
    "@/lib/adminPin": { verifyAdminPinCookieValue: async () => true },
    "@/lib/userIdentityAccess": { userClerkGate: async () => staff },
    "@/lib/metricsFreshness": await import("../src/lib/metricsFreshness.ts"),
    "@/lib/money": await import("../src/lib/money.ts"),
    "@/lib/metrics": {
      ...await import("../src/lib/metricsState.ts"),
      getFreshSellerMetrics: async () => snapshot,
      calculateSellerMetrics: async id => {
        calls.push(id);
        if (!current) throw new Error("offline");
        return current;
      },
    },
    "@/lib/audit": { logAdminAction: async entry => calls.push(entry.action) },
    "@/lib/sellerProfileStaffAccess": {
      sellerProfileStaffReportTargets: async () => [],
      sellerProfileStaffVerificationTarget: async (_, input) => {
        assert.deepEqual(input, { actorId: staff.id, verificationId: target.id });
        return target;
      },
    },
    "@/lib/makerVerificationAccess": {
      makerVerificationStaffPendingPage: async () => [], makerVerificationStaffPendingCount: async () => 0,
    },
    "@/lib/sellerGuildStaffPrivateAccess": {
      sellerGuildStaffMasterPendingPage: async () => [target], sellerGuildStaffMasterPendingCount: async () => 1,
      sellerGuildStaffRosterPage: async () => [], sellerGuildStaffRosterCount: async () => 0,
      // Simulate a concurrent state change at the existing conditional write.
      applySellerGuildStaffTransition: async (_, input) => { calls.push(input.operation); return null; },
    },
  });
  const tree = await page.default({ searchParams: Promise.resolve({}) });
  const nodes = node => Array.isArray(node) ? node.flatMap(nodes)
    : node?.props ? [node, ...nodes(node.props.children)] : [];
  const approve = nodes(tree).find(node => node.props.action?.name === "approveGuildMaster").props.action;
  assert.ok(nodes(tree).some(node => node.props.children === "✓ All requirements met"));
  assert.deepEqual(calls, [], "the preview does not recompute");
  const form = new FormData();
  form.set("verificationId", target.id);
  form.set("sellerProfileId", "untrusted");

  for (const [name, changes, error, expected] of [
    ["a new Case blocks approval", { activeCaseCount: 1 }, /1 active case/, ["APPROVE_GUILD_MASTER_BLOCKED"]],
    ["sales after a refund fall short", { totalSalesCents: 99999 }, /completed sales/, ["APPROVE_GUILD_MASTER_BLOCKED"]],
    ["the refreshed review count falls short", { reviewCount: 24 }, /24\/25 reviews/, ["APPROVE_GUILD_MASTER_BLOCKED"]],
    ["a failed refresh stops the decision", null, /No approval was recorded/, []],
    ["a passing score still requires a successful transition", {}, /Application changed/, ["APPROVE_GUILD_MASTER"]],
  ]) {
    await t.test(name, async () => {
      calls.length = 0;
      current = changes && { ...snapshot, ...changes };
      const result = await approve(null, form);
      assert.equal(result.ok, false);
      assert.deepEqual(calls, ["profile", ...expected]);
      assert.match(result.error, error);
    });
  }
});
