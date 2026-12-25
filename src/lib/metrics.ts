// src/lib/metrics.ts
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  metricsPeriodStart,
  type SellerMetricsResult,
} from "@/lib/metricsState";
import { isSellerMetricsFresh } from "@/lib/metricsFreshness";
import { getSellerMessageResponseMetrics } from "@/lib/conversationMessageAuthority";
import { getCaseSellerActiveCount } from "@/lib/caseSellerAggregateAuthority";
import { readOrderSellerMetricsFacts } from "@/lib/orderSellerMetricsAuthority";
import { refreshSellerRatingSummary, type SellerRating } from "@/lib/sellerRatingSummary";

const SELLER_METRICS_LOCK_NAMESPACE = 913344;
const SELLER_PROFILE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,191}$/;
const MAX_EPOCH_MILLIS = 253402300799999n;

type SellerMetricsIdentityRow = {
  sellerUserId: unknown;
  createdAtEpochMillis: unknown;
};

export const SELLER_METRICS_SELECT = {
  sellerProfileId: true,
  calculatedAt: true,
  periodMonths: true,
  averageRating: true,
  reviewCount: true,
  onTimeShippingRate: true,
  responseRate: true,
  totalSalesCents: true,
  completedOrderCount: true,
  activeCaseCount: true,
  accountAgeDays: true,
} satisfies Prisma.SellerMetricsSelect;

export type CachedSellerMetrics = Prisma.SellerMetricsGetPayload<{
  select: typeof SELLER_METRICS_SELECT;
}>;

export {
  floorMetric,
  GUILD_MASTER_REQUIREMENTS,
  LISTING_VIEW_DAILY_RETENTION_DAYS,
  METRICS_PERIOD_DAYS_PER_MONTH,
  listingViewDailyRetentionCutoff,
  meetsGuildMasterRequirements,
  metricsPeriodStart,
  type SellerMetricsResult,
} from "@/lib/metricsState";

export async function calculateSellerMetrics(
  sellerProfileId: string,
  periodMonths = 3
): Promise<SellerMetricsResult> {
  const reviewRating = await readCurrentReviewRating(sellerProfileId);
  return prisma.$transaction(
    (tx) => calculateSellerMetricsInTransaction(sellerProfileId, periodMonths, tx, reviewRating),
    { maxWait: 10_000, timeout: 30_000 },
  );
}

export function cachedSellerMetricsToResult(metrics: CachedSellerMetrics): SellerMetricsResult {
  return {
    sellerProfileId: metrics.sellerProfileId,
    calculatedAt: new Date(metrics.calculatedAt),
    periodMonths: metrics.periodMonths,
    averageRating: metrics.averageRating,
    reviewCount: metrics.reviewCount,
    onTimeShippingRate: metrics.onTimeShippingRate,
    responseRate: metrics.responseRate,
    totalSalesCents: Number(metrics.totalSalesCents),
    completedOrderCount: metrics.completedOrderCount,
    activeCaseCount: metrics.activeCaseCount,
    accountAgeDays: metrics.accountAgeDays,
  };
}

export async function getFreshSellerMetrics(
  sellerProfileId: string,
  periodMonths = 3,
  existingMetrics?: CachedSellerMetrics | null,
): Promise<SellerMetricsResult> {
  const metrics = existingMetrics === undefined
    ? await prisma.sellerMetrics.findUnique({
        where: { sellerProfileId },
        select: SELLER_METRICS_SELECT,
      })
    : existingMetrics;

  if (
    metrics &&
    metrics.sellerProfileId === sellerProfileId &&
    metrics.periodMonths === periodMonths &&
    isSellerMetricsFresh(metrics)
  ) {
    return cachedSellerMetricsToResult(metrics);
  }

  return refreshSellerMetricsAfterCacheMiss(sellerProfileId, periodMonths);
}

// Never count reviews through the Listing relation here. Listing row security
// hides sold, hidden, custom and vacation listings from this role, so their
// reviews would vanish and cost makers their Guild badge.
// Runs before the metrics transaction because it can update the shop's Listing
// rows, and those locks must not be held while the other metrics are read.
function readCurrentReviewRating(sellerProfileId: string) {
  return refreshSellerRatingSummary(sellerProfileId);
}

async function refreshSellerMetricsAfterCacheMiss(
  sellerProfileId: string,
  periodMonths: number,
): Promise<SellerMetricsResult> {
  const reviewRating = await readCurrentReviewRating(sellerProfileId);
  return prisma.$transaction(
    async (tx) => {
      await lockSellerMetricsRefresh(tx, sellerProfileId);

      const metrics = await tx.sellerMetrics.findUnique({
        where: { sellerProfileId },
        select: SELLER_METRICS_SELECT,
      });

      if (
        metrics &&
        metrics.sellerProfileId === sellerProfileId &&
        metrics.periodMonths === periodMonths &&
        isSellerMetricsFresh(metrics)
      ) {
        return cachedSellerMetricsToResult(metrics);
      }

      return calculateSellerMetricsWithoutLock(sellerProfileId, periodMonths, tx, reviewRating);
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}

async function lockSellerMetricsRefresh(
  db: Prisma.TransactionClient,
  sellerProfileId: string,
) {
  await db.$executeRaw`
    SELECT pg_advisory_xact_lock(${SELLER_METRICS_LOCK_NAMESPACE}, hashtext(${sellerProfileId}))
  `;
}

async function calculateSellerMetricsInTransaction(
  sellerProfileId: string,
  periodMonths: number,
  db: Prisma.TransactionClient,
  reviewRating: SellerRating,
): Promise<SellerMetricsResult> {
  await lockSellerMetricsRefresh(db, sellerProfileId);
  return calculateSellerMetricsWithoutLock(sellerProfileId, periodMonths, db, reviewRating);
}

async function readSellerMetricsIdentity(
  sellerProfileId: string,
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
) {
  if (!SELLER_PROFILE_ID_PATTERN.test(sellerProfileId)) {
    throw new TypeError("Seller metrics seller id is invalid");
  }
  const rows = await db.$queryRaw<SellerMetricsIdentityRow[]>(Prisma.sql`
    SELECT *
      FROM public.grainline_seller_service_metrics_identity(${sellerProfileId})
  `);
  if (rows.length > 1) {
    throw new Error("Seller metrics identity authority returned too many rows");
  }
  const row = rows[0];
  if (!row) throw new Error(`SellerProfile not found: ${sellerProfileId}`);
  if (
    typeof row.sellerUserId !== "string"
    || !SELLER_PROFILE_ID_PATTERN.test(row.sellerUserId)
    || typeof row.createdAtEpochMillis !== "bigint"
    || row.createdAtEpochMillis < 0n
    || row.createdAtEpochMillis > MAX_EPOCH_MILLIS
  ) {
    throw new Error("Seller metrics identity authority returned an invalid result");
  }
  return Object.freeze({
    userId: row.sellerUserId,
    createdAt: new Date(Number(row.createdAtEpochMillis)),
  });
}

async function calculateSellerMetricsWithoutLock(
  sellerProfileId: string,
  periodMonths: number,
  db: Prisma.TransactionClient,
  reviewRating: SellerRating,
): Promise<SellerMetricsResult> {
  const now = new Date();
  const periodStart = metricsPeriodStart(now, periodMonths);

  const seller = await readSellerMetricsIdentity(sellerProfileId, db);

  const accountAgeDays = Math.floor(
    (now.getTime() - seller.createdAt.getTime()) / (1000 * 60 * 60 * 24)
  );

  // Keep metrics aggregation in the database. Loading full order/review/message
  // histories works at launch size, but it falls over exactly when seller
  // metrics become most important.
  const [orderFacts, activeCaseCount, responseRows] =
    await Promise.all([
      readOrderSellerMetricsFacts(sellerProfileId, periodStart, db),

      getCaseSellerActiveCount(sellerProfileId, db),

      getSellerMessageResponseMetrics(seller.userId, periodStart, db),
    ]);

  // Average rating (all-time)
  const reviewCount = reviewRating.count;
  const averageRating = reviewCount > 0 ? reviewRating.avg : 0;

  // Completed sales (all-time)
  if (!orderFacts || orderFacts.sellerProfileId !== sellerProfileId) {
    throw new Error("Order seller-metrics authority returned no matching seller");
  }
  const completedOrderCount = orderFacts.completedOrderCount;
  const totalSalesCents = orderFacts.totalSalesCents;

  // On-time shipping rate (period)
  // An order is on-time if shippedAt <= processingDeadline
  const validShippedCount = orderFacts.shippedCount;
  const onTimeCount = orderFacts.onTimeCount;
  const onTimeShippingRate =
    validShippedCount > 0 ? onTimeCount / validShippedCount : 0;

  // Response rate (period)
  // Buyer-initiated = first message NOT from seller
  const responseStats = responseRows;
  const buyerInitiatedCount = responseStats?.buyerInitiatedCount ?? 0;
  const sellerRespondedCount = responseStats?.sellerRespondedCount ?? 0;
  const responseRate =
    buyerInitiatedCount > 0 ? sellerRespondedCount / buyerInitiatedCount : 0;

  const result: SellerMetricsResult = {
    sellerProfileId,
    calculatedAt: now,
    periodMonths,
    averageRating,
    reviewCount,
    onTimeShippingRate,
    responseRate,
    totalSalesCents,
    completedOrderCount,
    activeCaseCount,
    accountAgeDays,
  };

  // Persist to DB (upsert)
  const dbPayload = {
    calculatedAt: result.calculatedAt,
    periodMonths: result.periodMonths,
    averageRating: result.averageRating,
    reviewCount: result.reviewCount,
    onTimeShippingRate: result.onTimeShippingRate,
    responseRate: result.responseRate,
    totalSalesCents: result.totalSalesCents,
    completedOrderCount: result.completedOrderCount,
    activeCaseCount: result.activeCaseCount,
    accountAgeDays: result.accountAgeDays,
  };
  await db.sellerMetrics.upsert({
    where: { sellerProfileId },
    create: { sellerProfileId, ...dbPayload },
    update: dbPayload,
  });

  return result;
}
