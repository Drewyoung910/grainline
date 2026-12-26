export const sellerAnalyticsRanges = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This week" },
  { key: "last7", label: "Last 7 days" },
  { key: "month", label: "This month" },
  { key: "last30", label: "Last 30 days" },
  { key: "last90", label: "Last 90 days" },
  { key: "year", label: "This year" },
  { key: "last365", label: "Last 365 days" },
  { key: "alltime", label: "All time" },
] as const;

export type SellerAnalyticsRange = (typeof sellerAnalyticsRanges)[number]["key"];

export function sellerAnalyticsRange(value: unknown) {
  return sellerAnalyticsRanges.find(option => option.key === value)?.key;
}

export type SellerMetricsResult = {
  sellerProfileId: string;
  calculatedAt: Date;
  periodMonths: number;
  averageRating: number;
  reviewCount: number;
  onTimeShippingRate: number;
  responseRate: number;
  totalSalesCents: number;
  completedOrderCount: number;
  activeCaseCount: number;
  accountAgeDays: number;
};

export const GUILD_MASTER_REQUIREMENTS = {
  averageRating: 4.5,
  reviewCount: 25,
  onTimeShippingRate: 0.95,
  responseRate: 0.90,
  accountAgeDays: 180,
  totalSalesCents: 100_000,
  activeCaseCount: 0,
};

export const METRICS_PERIOD_DAYS_PER_MONTH = 30;
export const LISTING_VIEW_DAILY_RETENTION_DAYS = 365 * 2;
const DAY_MS = 24 * 60 * 60 * 1000;

export function metricsPeriodStart(now: Date, periodMonths: number) {
  const months = Math.max(0, Math.floor(periodMonths));
  return new Date(now.getTime() - months * METRICS_PERIOD_DAYS_PER_MONTH * DAY_MS);
}

export function listingViewDailyRetentionCutoff(now = new Date()) {
  return new Date(now.getTime() - LISTING_VIEW_DAILY_RETENTION_DAYS * DAY_MS);
}

/** Rounds down for display, so a failing metric never reads as its threshold. */
export function floorMetric(value: number, decimals = 1) {
  const factor = 10 ** decimals;
  return Math.floor(value * factor + 1e-9) / factor;
}

// The saved metric does not distinguish 0 successes from 0 opportunities.
// Keep the score used by the eligibility rules separate from what we can infer.
export function guildRateLabel(rate: number): string {
  if (rate === 0) return "0% or no eligible activity";
  const percent = floorMetric(rate * 100);
  return percent === 0 ? "Under 0.1%" : percent + "%";
}

export function meetsGuildMasterRequirements(m: SellerMetricsResult): {
  ratingMet: boolean;
  reviewsMet: boolean;
  shippingMet: boolean;
  responseMet: boolean;
  ageMet: boolean;
  salesMet: boolean;
  casesMet: boolean;
  allMet: boolean;
} {
  const ratingMet = m.averageRating >= GUILD_MASTER_REQUIREMENTS.averageRating;
  const reviewsMet = m.reviewCount >= GUILD_MASTER_REQUIREMENTS.reviewCount;
  const shippingMet = m.onTimeShippingRate >= GUILD_MASTER_REQUIREMENTS.onTimeShippingRate;
  const responseMet = m.responseRate >= GUILD_MASTER_REQUIREMENTS.responseRate;
  const ageMet = m.accountAgeDays >= GUILD_MASTER_REQUIREMENTS.accountAgeDays;
  const salesMet = m.totalSalesCents >= GUILD_MASTER_REQUIREMENTS.totalSalesCents;
  const casesMet = m.activeCaseCount <= GUILD_MASTER_REQUIREMENTS.activeCaseCount;
  const allMet = ratingMet && reviewsMet && shippingMet && responseMet && ageMet && salesMet && casesMet;
  return { ratingMet, reviewsMet, shippingMet, responseMet, ageMet, salesMet, casesMet, allMet };
}

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

// Keep a small but observable outcome distinct from none, and a nearly
// complete one distinct from everyone. Callers pass already disclosed counts.
export function reportShare(part: number, total: number) {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(part) || total <= 0 || part < 0 || part > total) return "—";
  const fraction = part / total;
  if (part > 0 && fraction < 0.001) return "less than 0.1%";
  if (part < total && fraction > 0.999) return "over 99.9%";
  return percent.format(fraction);
}
