// src/app/api/seller/analytics/route.ts
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import {
  getFreshSellerMetrics,
  meetsGuildMasterRequirements,
  SELLER_METRICS_SELECT,
} from "@/lib/metrics";
import { rateLimitResponse, safeRateLimit, sellerAnalyticsRatelimit } from "@/lib/ratelimit";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { logServerError } from "@/lib/serverErrorLogger";
import { formatCurrencyCents } from "@/lib/money";
import { floorMetric, listingViewDailyRetentionCutoff } from "@/lib/metricsState";
import {
  readSellerOrderAnalyticsBuckets,
  readSellerOrderAnalyticsSummary,
  readSellerOrderTopListings,
} from "@/lib/orderSellerAnalyticsAuthority";
import type { SellerOrderAnalyticsBucket } from "@/lib/orderSellerAnalyticsState";
import { sellerOwnerPrivateState } from "@/lib/sellerOwnerPrivateAccess";
import { sellerOwnerCore } from "@/lib/sellerProfileOwnerAccess";
import { countSellerOrders } from "@/lib/orderParticipantReadAuthority";
import { sellerStockNotificationRangeCount } from "@/lib/stockNotificationAccess";
import { sellerFavoriteRangeCount } from "@/lib/favoriteAccess";
import {
  listingOwnerActionState,
  listingOwnerCounts,
  listingOwnerRatingBuckets,
} from "@/lib/listingOwnerAccess";

export const runtime = "nodejs";

type RangeKey = "today" | "yesterday" | "week" | "last7" | "month" | "last30" | "last90" | "year" | "last365" | "alltime";
type ChartGrouping = "hour" | "day" | "month" | "year";

function getRangeDates(
  range: RangeKey,
  sellerCreatedAt?: Date,
): { startDate: Date; endDate: Date; chartGrouping: ChartGrouping } {
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  switch (range) {
    case "today":
      return { startDate: todayStart, endDate: now, chartGrouping: "hour" };
    case "yesterday": {
      const yStart = new Date(todayStart);
      yStart.setUTCDate(yStart.getUTCDate() - 1);
      const yEnd = new Date(todayStart);
      return { startDate: yStart, endDate: yEnd, chartGrouping: "hour" };
    }
    case "week": {
      const weekStart = new Date(todayStart);
      const day = weekStart.getUTCDay(); // 0=Sun
      weekStart.setUTCDate(weekStart.getUTCDate() - ((day + 6) % 7)); // Monday
      return { startDate: weekStart, endDate: now, chartGrouping: "day" };
    }
    case "last7": {
      const s = new Date(todayStart);
      s.setUTCDate(s.getUTCDate() - 6); // 7 days including today
      return { startDate: s, endDate: now, chartGrouping: "day" };
    }
    case "month": {
      const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      return { startDate: monthStart, endDate: now, chartGrouping: "day" };
    }
    case "last30": {
      const s = new Date(todayStart);
      s.setUTCDate(s.getUTCDate() - 29);
      return { startDate: s, endDate: now, chartGrouping: "day" };
    }
    case "year": {
      const yearStart = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
      return { startDate: yearStart, endDate: now, chartGrouping: "month" };
    }
    case "last90": {
      const s = new Date(todayStart);
      s.setUTCDate(s.getUTCDate() - 89);
      return { startDate: s, endDate: now, chartGrouping: "day" };
    }
    case "last365": {
      const s = new Date(todayStart);
      s.setUTCDate(s.getUTCDate() - 364);
      return { startDate: s, endDate: now, chartGrouping: "month" };
    }
    case "alltime":
    default:
      return {
        startDate: sellerCreatedAt ?? new Date("2020-01-01T00:00:00Z"),
        endDate: now,
        chartGrouping: "year",
      };
  }
}

function generateHourBuckets(startDate: Date, lastHour: number): { label: string; timestamp: string }[] {
  const buckets: { label: string; timestamp: string }[] = [];
  for (let h = 0; h <= lastHour; h++) {
    const d = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate(), h));
    const hour = h % 12 || 12;
    const ampm = h < 12 ? "am" : "pm";
    buckets.push({ label: `${hour}${ampm}`, timestamp: d.toISOString() });
  }
  return buckets;
}

function generateWeekBuckets(weekStart: Date, endDate: Date): { label: string; timestamp: string }[] {
  const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const completedDays = ((endDate.getUTCDay() + 6) % 7) + 1;
  return DAYS.slice(0, completedDays).map((label, i) => {
    const d = new Date(weekStart);
    d.setUTCDate(d.getUTCDate() + i);
    return { label, timestamp: d.toISOString() };
  });
}

function generateDayBuckets(startDate: Date, endDate: Date): { label: string; timestamp: string }[] {
  const buckets: { label: string; timestamp: string }[] = [];
  const cur = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()));
  const end = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate()));
  while (cur <= end) {
    const label = cur.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    buckets.push({ label, timestamp: cur.toISOString() });
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return buckets;
}

// Short month labels: 'Jan', 'Feb', etc.
function generateMonthBuckets(startDate: Date, endDate: Date): { label: string; timestamp: string }[] {
  const buckets: { label: string; timestamp: string }[] = [];
  const cur = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1));
  const endMonth = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), 1));
  while (cur <= endMonth) {
    const label = cur.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
    buckets.push({ label, timestamp: cur.toISOString() });
    cur.setUTCMonth(cur.getUTCMonth() + 1);
  }
  // Thirteen months repeat one month name, so the older one carries its year.
  if (buckets.length > 12) {
    buckets[0].label += ` '${String(startDate.getUTCFullYear()).slice(-2)}`;
  }
  return buckets;
}

// Year buckets for alltime: labeled '2024', '2025', etc.
function generateYearBuckets(startDate: Date, endDate: Date): { label: string; timestamp: string }[] {
  const buckets: { label: string; timestamp: string }[] = [];
  const startYear = startDate.getUTCFullYear();
  const endYear = endDate.getUTCFullYear();
  for (let y = startYear; y <= endYear; y++) {
    const d = new Date(Date.UTC(y, 0, 1));
    buckets.push({ label: String(y), timestamp: d.toISOString() });
  }
  return buckets;
}

export async function GET(req: Request) {
  try {
    const { userId } = await auth();
    if (!userId) return privateJson({ error: "Sign in required" }, { status: 401 });

    const { success, reset } = await safeRateLimit(sellerAnalyticsRatelimit, userId);
    if (!success) return privateResponse(rateLimitResponse(reset, "Too many analytics requests."));

    const me = await ensureUserByClerkId(userId);
    const sellerProfile = await sellerOwnerCore(me.id);
    if (!sellerProfile) return privateJson({ error: "Seller profile not found" }, { status: 404 });
    const sellerPrivate = await sellerOwnerPrivateState(
      me.id,
      sellerProfile.sellerProfileId,
    );
    if (!sellerPrivate) return privateJson({ error: "Seller profile not found" }, { status: 404 });
    // The wizard is optional once Stripe can take payments, so follow real
    // state: payouts on, or orders already taken.
    if (
      !sellerPrivate.onboardingComplete
      && !sellerProfile.chargesEnabled
      && (await countSellerOrders(me.id)) === 0
    ) {
      return privateJson(
        {
          error: "Connect Stripe to start accepting orders.",
          code: "SETUP_REQUIRED",
          chargesEnabled: sellerProfile.chargesEnabled,
        },
        { status: 409 },
      );
    }

    const sellerId = sellerProfile.sellerProfileId;

    const url = new URL(req.url);
    const rangeParam = url.searchParams.get("range") ?? "last30";
    const validRanges: RangeKey[] = ["today", "yesterday", "week", "last7", "month", "last30", "last90", "year", "last365", "alltime"];
    const range = validRanges.includes(rangeParam as RangeKey) ? (rangeParam as RangeKey) : "last30";

    const { startDate, endDate, chartGrouping } = getRangeDates(range, new Date(sellerProfile.createdAt));
    const endExclusive = range === "yesterday";
    const dateEndFilter = endExclusive ? { lt: endDate } : { lte: endDate };
    // Daily view rows are stored at UTC midnight. All time starts at the
    // shop's exact creation time, which would skip the creation day's row,
    // so daily tables use the start of that day. Other ranges already start
    // at midnight; orders and favorites keep exact timestamps.
    const dailyRowStart = new Date(
      Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()),
    );
    // Daily traffic is retained for two years. Clip to the first UTC midnight
    // that can still exist under that policy so older periods are not reported
    // as zero merely because their source rows have been deleted.
    const retentionCutoff = listingViewDailyRetentionCutoff();
    const dayMs = 86_400_000;
    const firstRetainedDay = new Date(Math.ceil(retentionCutoff.getTime() / dayMs) * dayMs);
    const trafficStart = new Date(Math.max(dailyRowStart.getTime(), firstRetainedDay.getTime()));
    const dailyRowDateRange = { gte: trafficStart, ...dateEndFilter };

    // ── Start independent reads before awaiting broad analytics work ───────────

    const orderSummaryPromise = readSellerOrderAnalyticsSummary({
      actorUserId: me.id,
      startDate,
      endDate,
      endExclusive,
    });
    const rangeViewAggPromise = prisma.listingViewDaily.aggregate({
      where: { sellerProfileId: sellerId, date: dailyRowDateRange },
      _sum: { views: true, clicks: true },
    });
    const favoritesCountPromise = sellerFavoriteRangeCount(
      me.id,
      startDate,
      endDate,
      endExclusive,
    );

    // Workshop cards need no chart, listings, ratings or Guild refresh.
    if (url.searchParams.get("view") === "workshop") {
      const [summary, traffic, saves] = await Promise.all([
        orderSummaryPromise,
        rangeViewAggPromise,
        favoritesCountPromise,
      ]);
      if (!summary || summary.sellerProfileId !== sellerId) {
        throw new Error("Seller Order analytics authority returned no matching seller");
      }
      return privateJson({
        range,
        overview: { totalRevenueCents: summary.totalRevenueCents, totalOrders: summary.totalOrders },
        engagement: { totalViews: traffic._sum.views ?? 0, favoritesCount: saves },
      });
    }

    const activeListingCountPromise = listingOwnerCounts(me.id)
      .then((counts) => counts.activeCount);
    const profileViewAggPromise = prisma.sellerProfileViewDaily.aggregate({
      where: { sellerProfileId: sellerId, date: dailyRowDateRange },
      _sum: { views: true },
    });
    const stockNotificationSubsPromise = sellerStockNotificationRangeCount(
      me.id,
      startDate,
      endDate,
      endExclusive,
    );
    // One row per day, summed in the database: the table has one row per
    // listing per day, which is too many to load for a long range.
    const dailyViewDataPromise = chartGrouping === "hour" ? Promise.resolve([]) : prisma.listingViewDaily.groupBy({
      by: ["date"],
      where: { sellerProfileId: sellerId, date: dailyRowDateRange },
      _sum: { views: true, clicks: true },
    });
    const chartOrderRowsPromise = readSellerOrderAnalyticsBuckets({
      actorUserId: me.id,
      startDate,
      endDate,
      endExclusive,
      grouping: chartGrouping,
    });
    const topListingRowsPromise = readSellerOrderTopListings({
      actorUserId: me.id,
      startDate,
      endDate,
      endExclusive,
      allTime: range === "alltime",
    });

    const ratingRowsPromise = listingOwnerRatingBuckets(me.id, {
      startDate,
      endDate,
      endExclusive,
    });
    const existingMetricsPromise = prisma.sellerMetrics.findUnique({
      where: { sellerProfileId: sellerId },
      select: SELLER_METRICS_SELECT,
    });

    const [
      orderSummary,
      activeListingCount,
      rangeViewAgg,
      profileViewAgg,
      favoritesCount,
      stockNotificationSubs,
      dailyViewData,
      chartOrderRows,
      topListingRows,
      ratingRows,
      existingMetrics,
    ] = await Promise.all([
      orderSummaryPromise,
      activeListingCountPromise,
      rangeViewAggPromise,
      profileViewAggPromise,
      favoritesCountPromise,
      stockNotificationSubsPromise,
      dailyViewDataPromise,
      chartOrderRowsPromise,
      topListingRowsPromise,
      ratingRowsPromise,
      existingMetricsPromise,
    ]);

    if (!orderSummary || orderSummary.sellerProfileId !== sellerId) {
      throw new Error("Seller Order analytics authority returned no matching seller");
    }
    const totalRevenueCents = orderSummary.totalRevenueCents;
    const totalOrders = orderSummary.totalOrders;
    const avgOrderValueCents = totalOrders > 0 ? Math.round(totalRevenueCents / totalOrders) : 0;

    const totalViews = rangeViewAgg._sum.views ?? 0;
    const totalClicks = rangeViewAgg._sum.clicks ?? 0;
    const profileVisits =
      range === "alltime" ? sellerPrivate.profileViews : profileViewAgg._sum.views ?? 0;
    // Keep the wire keys for existing clients. These are ratios of independent
    // counts per 100 opens. A click and an order need not follow a counted view.
    // Lifetime orders cannot be compared with the shorter daily view history.
    const conversionRate = totalViews > 0 && range !== "alltime"
      ? (totalOrders / totalViews) * 100 : null;
    const clickThroughRate = totalViews > 0 ? (totalClicks / totalViews) * 100 : null;

    const cartAbandonment = orderSummary.cartAbandonment;

    const totalBuyers = orderSummary.totalBuyers;
    const repeatBuyers = orderSummary.repeatBuyers;
    const repeatBuyerRate = totalBuyers > 0 ? (repeatBuyers / totalBuyers) * 100 : 0;

    const avgProcessingHours = orderSummary.avgProcessingHours;

    const dailyMap = new Map<string, { views: number; clicks: number }>();
    for (const dv of dailyViewData) {
      const key = new Date(dv.date).toISOString().slice(0, 10);
      const existing = dailyMap.get(key) ?? { views: 0, clicks: 0 };
      dailyMap.set(key, {
        views: existing.views + (dv._sum.views ?? 0),
        clicks: existing.clicks + (dv._sum.clicks ?? 0),
      });
    }

    let chartData: Array<{
      label: string;
      timestamp: string;
      revenue: number;
      orders: number;
      views: number | null;
      clicks: number | null;
    }> = [];

    if (chartGrouping === "hour") {
      const dbRows: SellerOrderAnalyticsBucket[] = chartOrderRows;
      const byHour = new Map<number, { revenue: number; orders: number }>();
      for (const r of dbRows) {
        byHour.set(r.bucket.getUTCHours(), { revenue: r.revenue, orders: r.orders });
      }
      // Only order events have an hour. Keep daily engagement in the overview.
      chartData = generateHourBuckets(startDate, endExclusive ? 23 : endDate.getUTCHours()).map((bucket) => {
        const activity = byHour.get(new Date(bucket.timestamp).getUTCHours());
        return { ...bucket, revenue: activity?.revenue ?? 0, orders: activity?.orders ?? 0, views: null, clicks: null };
      });
    } else if (chartGrouping === "day") {
      const dbRows: SellerOrderAnalyticsBucket[] = chartOrderRows;
      const byDay = new Map<string, { revenue: number; orders: number }>();
      for (const r of dbRows) {
        const key = new Date(r.bucket).toISOString().slice(0, 10);
        byDay.set(key, { revenue: r.revenue, orders: r.orders });
      }
      // "week" range always shows Mon-Sun; other day ranges show actual date range
      const buckets =
        range === "week" ? generateWeekBuckets(startDate, endDate) : generateDayBuckets(startDate, endDate);
      chartData = buckets.map((b) => {
        const key = new Date(b.timestamp).toISOString().slice(0, 10);
        const d = byDay.get(key) ?? { revenue: 0, orders: 0 };
        const vc = dailyMap.get(key) ?? { views: 0, clicks: 0 };
        return { ...b, revenue: d.revenue, orders: d.orders, views: vc.views, clicks: vc.clicks };
      });
    } else if (chartGrouping === "month") {
      const dbRows: SellerOrderAnalyticsBucket[] = chartOrderRows;
      const byMonth = new Map<string, { revenue: number; orders: number }>();
      for (const r of dbRows) {
        const key = new Date(r.bucket).toISOString().slice(0, 7); // YYYY-MM
        byMonth.set(key, { revenue: r.revenue, orders: r.orders });
      }
      // Group daily view data by month (YYYY-MM)
      const monthlyViewMap = new Map<string, { views: number; clicks: number }>();
      for (const [dateKey, vc] of dailyMap) {
        const monthKey = dateKey.slice(0, 7);
        const existing = monthlyViewMap.get(monthKey) ?? { views: 0, clicks: 0 };
        monthlyViewMap.set(monthKey, { views: existing.views + vc.views, clicks: existing.clicks + vc.clicks });
      }
      const buckets = generateMonthBuckets(startDate, endDate);
      chartData = buckets.map((b) => {
        const key = new Date(b.timestamp).toISOString().slice(0, 7);
        const d = byMonth.get(key) ?? { revenue: 0, orders: 0 };
        const vc = monthlyViewMap.get(key) ?? { views: 0, clicks: 0 };
        return { ...b, revenue: d.revenue, orders: d.orders, views: vc.views, clicks: vc.clicks };
      });
    } else {
      const dbRows: SellerOrderAnalyticsBucket[] = chartOrderRows;
      const byYear = new Map<string, { revenue: number; orders: number }>();
      for (const r of dbRows) {
        const key = new Date(r.bucket).toISOString().slice(0, 4); // YYYY
        byYear.set(key, { revenue: r.revenue, orders: r.orders });
      }
      // Group daily view data by year (YYYY)
      const yearlyViewMap = new Map<string, { views: number; clicks: number }>();
      for (const [dateKey, vc] of dailyMap) {
        const yearKey = dateKey.slice(0, 4);
        const existing = yearlyViewMap.get(yearKey) ?? { views: 0, clicks: 0 };
        yearlyViewMap.set(yearKey, { views: existing.views + vc.views, clicks: existing.clicks + vc.clicks });
      }
      const buckets = generateYearBuckets(startDate, endDate);
      chartData = buckets.map((b) => {
        const key = new Date(b.timestamp).toISOString().slice(0, 4);
        const d = byYear.get(key) ?? { revenue: 0, orders: 0 };
        const vc = yearlyViewMap.get(key) ?? { views: 0, clicks: 0 };
        const incompleteTraffic = Math.max(Date.parse(b.timestamp), dailyRowStart.getTime()) < trafficStart.getTime();
        return {
          ...b,
          revenue: d.revenue,
          orders: d.orders,
          views: incompleteTraffic ? null : vc.views,
          clicks: incompleteTraffic ? null : vc.clicks,
        };
      });
    }

    // Archived listing pages 404 even for their owner, so the UI must not link them.
    const topListingStates = await Promise.all(
      topListingRows.map((row) => listingOwnerActionState(me.id, row.id)),
    );
    const archivedTopListingIds = new Set(
      topListingStates
        .filter((state) => state?.archivedAt)
        .map((state) => state!.id),
    );
    const topListings = topListingRows.map((r) => {
      const activeStartMs = Math.max(startDate.getTime(), r.createdAt.getTime());
      const activeDaysInRange = Math.max(
        1,
        Math.ceil((endDate.getTime() - activeStartMs) / (1000 * 60 * 60 * 24)),
      );
      return {
        id: r.id,
        title: r.title,
        archived: archivedTopListingIds.has(r.id),
        imageUrl: r.imageUrl,
        totalRevenueCents: r.totalRevenueCents,
        unitsSold: r.unitsSold,
        avgPriceCents: r.avgPriceCents,
        viewCount: r.viewCount,
        clickCount: r.clickCount,
        favoritesCount: r.favoritesCount,
        stockNotificationCount: r.stockNotificationCount,
        revenuePerActiveDayCents: Math.round(r.totalRevenueCents / activeDaysInRange),
      };
    });

    const ratingOverTime = ratingRows.map((r) => ({
      label: r.date.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }),
      avgRating: r.averageRating,
      reviewCount: r.reviewCount,
    }));

    // ── Guild metrics ───────────────────────────────────────────────────────────

    const metrics = await getFreshSellerMetrics(sellerId, 3, existingMetrics);

    const guildCriteria = meetsGuildMasterRequirements(metrics);
    const failingKeys = Object.entries(guildCriteria)
      .filter(([k, v]) => k !== "allMet" && !v)
      .map(([k]) => k);

    const humanFailures: Record<string, string> = {
      // Rounded down, as Verification does, so a failing value never reads
      // as the threshold it missed.
      ratingMet: `Average rating < 4.5 (currently ${floorMetric(metrics.averageRating).toFixed(1)})`,
      reviewsMet: `Reviews < 25 (currently ${metrics.reviewCount})`,
      shippingMet: `On-time shipping < 95% (currently ${floorMetric(metrics.onTimeShippingRate * 100).toFixed(1)}%)`,
      responseMet: `Response rate < 90% (currently ${floorMetric(metrics.responseRate * 100).toFixed(1)}%)`,
      ageMet: `Account age < 180 days (currently ${metrics.accountAgeDays} days)`,
      salesMet: `Sales < $1,000 (currently ${formatCurrencyCents(metrics.totalSalesCents)})`,
      casesMet: `Open cases: ${metrics.activeCaseCount}`,
    };

    return privateJson({
      sellerProfileId: sellerId,
      range,
      trafficStart: trafficStart.toISOString(),
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString(),
      chartGrouping,

      overview: {
        totalRevenueCents,
        totalOrders,
        avgOrderValueCents,
        activeListings: activeListingCount,
      },

      engagement: {
        totalViews,
        totalClicks,
        profileVisits,
        conversionRate: conversionRate !== null ? Math.round(conversionRate * 100) / 100 : null,
        clickThroughRate: clickThroughRate !== null ? Math.round(clickThroughRate * 10) / 10 : null,
        cartAbandonment,
        stockNotificationSubs,
        favoritesCount,
      },

      totalBuyers,
      repeatBuyers,
      repeatBuyerRate: Math.round(repeatBuyerRate * 10) / 10,
      avgProcessingHours,

      chartData,
      topListings,
      ratingOverTime,

      guildMetrics: {
        averageRating: metrics.averageRating,
        reviewCount: metrics.reviewCount,
        onTimeShippingRate: metrics.onTimeShippingRate,
        responseRate: metrics.responseRate,
        accountAgeDays: metrics.accountAgeDays,
        activeCaseCount: metrics.activeCaseCount,
        totalSalesCents: metrics.totalSalesCents,
        lastCalculatedAt: metrics.calculatedAt?.toISOString() ?? null,
      },
      guildMasterMet: guildCriteria.allMet,
      guildMasterFailures: failingKeys.map((k) => humanFailures[k] ?? k),
    });
  } catch (err) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;

    logServerError(err, { source: "seller_analytics" });
    return privateJson({ error: "Server error" }, { status: 500 });
  }
}
