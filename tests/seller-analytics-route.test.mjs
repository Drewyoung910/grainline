import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import * as metricsState from "../src/lib/metricsState.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function getAnalytics(range, {
  topListings = [], archivedIds = [], removedIds = [], mismatchedIds = [], viewGroups, buckets = [], views = 0, clicks = 0, orders = 0,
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
        sellerProfileViewDaily: { aggregate: async ({ where }) => {
          calls.push(["profile", where.sellerProfileId, where.date]);
          return { _sum: { views: 13 } };
        } },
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
      sellerOwnerPrivateState: async () => ({ onboardingComplete: setup, profileViews: 73 }),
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
      readSellerOrderAnalyticsBuckets: async () => { calls.push(["buckets"]); return buckets; },
      readSellerOrderTopListings: async () => { calls.push(["listings"]); return topListings; },
    },
    "@/lib/listingOwnerAccess": {
      listingOwnerCounts: async () => { calls.push(["active"]); return { activeCount: 0 }; },
      listingOwnerRatingBuckets: async () => { calls.push(["ratings"]); return []; },
      listingOwnerActionState: async (actorId, listingId) => removedIds.includes(listingId) ? null : ({
        sellerId: actorId === "user-1" && !mismatchedIds.includes(listingId) ? "seller-1" : "other",
        id: listingId,
        archivedAt: archivedIds.includes(listingId) ? new Date("2026-01-01T00:00:00Z") : null,
      }),
    },
    "@/lib/metrics": {
      getFreshSellerMetrics: async () => ({ averageRating: 0, reviewCount: 0, onTimeShippingRate: 0, responseRate: 0, accountAgeDays: 0, totalSalesCents: 125000, completedOrderCount: 14, activeCaseCount: 0 }),
      meetsGuildMasterRequirements: metricsState.meetsGuildMasterRequirements,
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
  const { floorMetric, guildRateLabel } = metricsState;
  assert.equal(guildRateLabel(189 / 199), "94.9%");
  assert.equal(guildRateLabel(269 / 299), "89.9%");
  assert.equal(guildRateLabel(0.0005), "Under 0.1%");
  assert.equal(guildRateLabel(0.95), "95%");
  const data = await getAnalytics("last7");
  assert.equal(data.guildMasterMet, false);
  assert.deepEqual(data.guildMasterFailures.filter(label => label.includes("no eligible activity")), [
    "On-time shipping < 95% (currently 0% or no eligible activity)",
    "Response rate < 90% (currently 0% or no eligible activity)",
  ]);
  // 4.49 stars, 189/199 on time and 269/299 answered all fail; ordinary
  // rounding would print 4.5, 95.0% and 90.0%.
  assert.equal(floorMetric(4.49).toFixed(1), "4.4");
  assert.equal(floorMetric((189 / 199) * 100).toFixed(1), "94.9");
  assert.equal(floorMetric((269 / 299) * 100).toFixed(1), "89.9");
  const { readFileSync } = await import("node:fs");
  const route = readFileSync("src/app/api/seller/analytics/route.ts", "utf8");
  const page = readFileSync("src/app/dashboard/analytics/page.tsx", "utf8");
  assert.match(route, /currently \$\{floorMetric\(metrics\.averageRating\)\.toFixed\(1\)\}/);
  assert.match(page, /floorMetric\(data\.guildMetrics\.averageRating\)/);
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

test("empty activity differs from a shortlist lost during the ownership recheck", async () => {
  const row = { id: "gone", title: "Gone", createdAt: new Date("2026-01-01"), totalRevenueCents: 0 };
  const empty = await getAnalytics("last30");
  const changed = await getAnalytics("last30", { topListings: [row], removedIds: ["gone"] });
  assert.deepEqual(empty.topListings, []);
  assert.deepEqual(changed.topListings, []);
  assert.equal(empty.topListingsIncomplete, false);
  assert.equal(changed.topListingsIncomplete, true);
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

test("listing averages use units while Guild totals stay independent of the selected range", async () => {
  const row = { id: "piece", createdAt: new Date("2024-01-01T00:00:00Z"), unitsSold: 3,
    totalRevenueCents: 4001, avgPriceCents: 1333 };
  const data = await getAnalytics("last7", { topListings: [row], orders: 2, revenue: 4001 });
  assert.equal(data.topListings[0].avgPriceCents, 1334);
  assert.equal(data.overview.avgOrderValueCents, 2001);
  assert.equal(data.guildMetrics.totalSalesCents, 125000);
  assert.equal(data.guildMetrics.completedOrderCount, 14);
  const empty = await getAnalytics("today", { topListings: [{ ...row, unitsSold: 0, totalRevenueCents: 0 }] });
  assert.equal(empty.topListings[0].avgPriceCents, 0);
  assert.deepEqual(empty.guildMetrics, data.guildMetrics);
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

test("calendar pace clips older listings to the selected window", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T23:59:59Z") });
  const topListings = [{ id: "older", createdAt: new Date("2024-12-01T00:00:00Z"), totalRevenueCents: 7000 }];
  const week = await getAnalytics("week", { topListings });
  assert.equal(week.topListings[0].revenuePerActiveDayCents, 1000);
  assert.deepEqual(week.chartData.map(d => d.label), ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
});

test("lifetime profile visits skip the daily read and yesterday uses the shop’s UTC day", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T12:00:00Z") });
  const calls = [];
  const lifetime = await getAnalytics("alltime", { calls });
  assert.equal(lifetime.engagement.profileVisits, 73);
  assert.equal(calls.some(([name]) => name === "profile"), false);
  const day = await getAnalytics("yesterday", { calls });
  assert.equal(day.engagement.profileVisits, 13);
  assert.deepEqual(calls.filter(([name]) => name === "profile"), [
    ["profile", "seller-1", { gte: new Date("2026-12-14"), lt: new Date("2026-12-15") }],
  ]);
});

test("analytics return links accept only a single known report range", () => {
  for (const { key } of metricsState.sellerAnalyticsRanges) {
    assert.equal(metricsState.sellerAnalyticsRange(key), key);
  }
  for (const input of [undefined, ["week"], "week#extra", "week&tab=done", "/dashboard", "constructor"]) {
    assert.equal(metricsState.sellerAnalyticsRange(input), undefined);
  }
});

test("an unexpected shop in the ownership recheck cannot become a public link", async () => {
  const row = { id: "gone", title: "Gone", createdAt: new Date("2026-01-01"), totalRevenueCents: 1 };
  const data = await getAnalytics("last7", { topListings: [row], mismatchedIds: ["gone"] });
  assert.deepEqual(data.topListings, []);
  assert.equal(data.topListingsIncomplete, true);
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
