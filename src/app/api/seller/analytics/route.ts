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
import { GUILD_MASTER_REQUIREMENTS as targets, floorMetric, guildRateLabel, listingViewDailyRetentionCutoff, sellerAnalyticsRange, type SellerAnalyticsRange } from "@/lib/metricsState";
import {
  readSellerOrderAnalyticsBuckets,
  readSellerOrderAnalyticsSummary,
  readSellerOrderTopListings,
} from "@/lib/orderSellerAnalyticsAuthority";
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

type ChartGrouping = "hour" | "day" | "month" | "year";

function getRangeDates(
  range: SellerAnalyticsRange,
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

// Only return hours that have started. Yesterday ends at midnight exclusive.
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

// Week starts Monday UTC.
function generateWeekBuckets(weekStart: Date, end: Date): { label: string; timestamp: string }[] {
  const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return DAYS.slice(0, (end.getUTCDay() + 6) % 7 + 1).map((label, i) => {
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
          error: sellerProfile.chargesEnabled
            ? "Finish setup to start accepting orders."
            : "Connect Stripe to start accepting orders.",
          code: "SETUP_REQUIRED",
          chargesEnabled: sellerProfile.chargesEnabled,
        },
        { status: 409 },
      );
    }

    const sellerId = sellerProfile.sellerProfileId;

    const url = new URL(req.url);
    const range = sellerAnalyticsRange(url.searchParams.get("range")) ?? "last30";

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
    const favoritesCountPromise = sellerFavoriteRangeCount(
      me.id,
      startDate,
      endDate,
      endExclusive,
    );
    // The compact Workshop view needs no chart, listings, ratings or Guild refresh.
    // Hourly charts also need an aggregate because traffic is recorded by day.
    const workshop = url.searchParams.get("view") === "workshop";
    const rangeViewAggPromise = workshop || chartGrouping === "hour"
      ? prisma.listingViewDaily.aggregate({
          where: { sellerProfileId: sellerId, date: dailyRowDateRange },
          _sum: { views: true, clicks: true },
        })
      : null;
    if (workshop) {
      const [summary, traffic, saves] = await Promise.all([orderSummaryPromise, rangeViewAggPromise, favoritesCountPromise]);
      if (!summary || summary.sellerProfileId !== sellerId || !traffic) {
        throw new Error("Missing Workshop analytics for this seller");
      }
      return privateJson({
        range,
        overview: { totalRevenueCents: summary.totalRevenueCents, totalOrders: summary.totalOrders },
        engagement: { totalViews: traffic._sum.views ?? 0, favoritesCount: saves },
      });
    }
    const activeListingCountPromise = listingOwnerCounts(me.id)
      .then((counts) => counts.activeCount);
    // The private shop projection already includes lifetime profile views.
    const profileViewAggPromise = range === "alltime"
      ? Promise.resolve(sellerPrivate.profileViews)
      : prisma.sellerProfileViewDaily.aggregate({
          where: { sellerProfileId: sellerId, date: dailyRowDateRange },
          _sum: { views: true },
        }).then(row => row._sum.views ?? 0);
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
      profileVisits,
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

    // Reuse the same daily rows for the chart and overview. The order
    // authority already truncates timestamps to UTC bucket starts.
    const keyLength = { hour: 13, day: 10, month: 7, year: 4 }[chartGrouping];
    const traffic = new Map<string, { views: number; clicks: number }>();
    let totalViews = rangeViewAgg?._sum.views ?? 0;
    let totalClicks = rangeViewAgg?._sum.clicks ?? 0;
    for (const row of dailyViewData) {
      const key = row.date.toISOString().slice(0, keyLength);
      const cell = traffic.get(key) ?? { views: 0, clicks: 0 };
      cell.views += row._sum.views ?? 0;
      cell.clicks += row._sum.clicks ?? 0;
      traffic.set(key, cell);
      totalViews += row._sum.views ?? 0;
      totalClicks += row._sum.clicks ?? 0;
    }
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

    const sales = new Map(chartOrderRows.map(row => [row.bucket.toISOString().slice(0, keyLength), row]));
    const periods = {
      hour: () => generateHourBuckets(startDate, endExclusive ? 23 : endDate.getUTCHours()),
      day: () => range === "week" ? generateWeekBuckets(startDate, endDate) : generateDayBuckets(startDate, endDate),
      month: () => generateMonthBuckets(startDate, endDate),
      year: () => generateYearBuckets(startDate, endDate),
    };
    const chartData = periods[chartGrouping]().map(period => {
      const key = period.timestamp.slice(0, keyLength);
      const sale = sales.get(key);
      const activity = traffic.get(key);
      // A partly retained year would look like a full year of low traffic.
      const unknownTraffic = chartGrouping === "hour" ||
        (chartGrouping === "year" && Math.max(Date.parse(period.timestamp), dailyRowStart.getTime()) < trafficStart.getTime());
      return {
        ...period,
        revenue: sale?.revenue ?? 0,
        orders: sale?.orders ?? 0,
        views: unknownTraffic ? null : activity?.views ?? 0,
        clicks: unknownTraffic ? null : activity?.clicks ?? 0,
      };
    });

    // Keep archived history, but omit a listing that disappeared between reads.
    const topListingStates = await Promise.all(
      topListingRows.map((row) => listingOwnerActionState(me.id, row.id)),
    );
    const topListings = topListingRows.flatMap((r, index) => {
      const state = topListingStates[index];
      if (!state || state.id !== r.id || state.sellerId !== sellerId) return [];
      const archived = state.archivedAt !== null;
      const activeStartMs = Math.max(startDate.getTime(), r.createdAt.getTime());
      // Count calendar dates represented by the chart, including partial days.
      const dayMs = 86_400_000;
      const lastDay = Math.floor((endDate.getTime() - Number(endExclusive)) / dayMs);
      const activeDaysInRange = Math.max(1, lastDay - Math.floor(activeStartMs / dayMs) + 1);
      return {
        id: r.id,
        title: r.title,
        archived,
        imageUrl: r.imageUrl,
        totalRevenueCents: r.totalRevenueCents,
        unitsSold: r.unitsSold,
        // The database returns integer division. Round once for the displayed unit average.
        avgPriceCents: r.unitsSold > 0 ? Math.round(r.totalRevenueCents / r.unitsSold) : 0,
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
      ratingMet: `Average rating < ${targets.averageRating} (currently ${floorMetric(metrics.averageRating).toFixed(1)})`,
      reviewsMet: `Reviews < ${targets.reviewCount} (currently ${metrics.reviewCount})`,
      shippingMet: `On-time shipping < ${targets.onTimeShippingRate * 100}% (currently ${guildRateLabel(metrics.onTimeShippingRate)})`,
      responseMet: `Response rate < ${targets.responseRate * 100}% (currently ${guildRateLabel(metrics.responseRate)})`,
      ageMet: `Account age < ${targets.accountAgeDays} days (currently ${metrics.accountAgeDays} days)`,
      salesMet: `Completed item sales < ${formatCurrencyCents(targets.totalSalesCents)} (currently ${formatCurrencyCents(metrics.totalSalesCents)})`,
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
      topListingsIncomplete: topListings.length !== topListingRows.length,
      ratingOverTime,

      guildMetrics: {
        averageRating: metrics.averageRating,
        reviewCount: metrics.reviewCount,
        onTimeShippingRate: metrics.onTimeShippingRate,
        responseRate: metrics.responseRate,
        accountAgeDays: metrics.accountAgeDays,
        activeCaseCount: metrics.activeCaseCount,
        totalSalesCents: metrics.totalSalesCents,
        completedOrderCount: metrics.completedOrderCount,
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
