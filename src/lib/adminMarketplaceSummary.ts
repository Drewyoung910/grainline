import "server-only";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";

const setupGroups = ["inactive", "payment", "listing", "inventory", "delivery", "pickup", "shipping"] as const;
type SetupCounts = Partial<Record<typeof setupGroups[number], number>>;

const reservationGroups = ["recorded", "open", "expired", "delayed_failure", "unbound", "other_release"] as const;
const shippingGroups = ["pickup", "free", "low", "medium", "high"] as const;

type Cohort = {
  buyer_purchases: Partial<Record<"continued" | "returned", { bought: number; quiet: number }>> | null;
  shop_sales: Partial<Record<"continued" | "returned", { sold: number; quiet: number }>> | null;
  shop_opens: { days7: number | null; days30: number | null } | null;
  delivery_cases: { opened: number; without_opening: number } | null;
  commission_interest: { requests: number; with_interest: number } | null;
  early_buyers: { paid: number; again: number | null } | null;
  reservation_outcomes: Partial<Record<typeof reservationGroups[number], number>> | null;
  deadline_results: Partial<Record<"shipping" | "pickup", { met: number; missed: number }>> | null;
  shipping_bands: Partial<Record<typeof shippingGroups[number], number>> | null;
  setup_now: SetupCounts | null;
  week_start: string;
  accounts_created: number | null;
  shops_started: number | null;
  paid_in_30_days: number | null;
  paid_in_7_days: number | null;
  first_paid_days_30_to_60: number | null;
  mature: boolean;
};

const day = 86400000;
const count = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 10;

// All groups are mutually exclusive. Reported cells and their combined
// complement must each contain at least ten shops, even after subtraction.
function validSetup(groups: SetupCounts | null, starts: number | null) {
  if (groups === null) return true;
  if (!count(starts) || !groups || typeof groups !== "object" || Array.isArray(groups)) return false;
  const entries = Object.entries(groups);
  if (!entries.length || entries.length >= setupGroups.length) return false;
  let visible = 0;
  for (const [name, size] of entries) {
    if (!setupGroups.some((key) => key === name) || !count(size)) return false;
    visible += size;
    if (!Number.isSafeInteger(visible)) return false;
  }
  return starts - visible >= 10;
}

// These series have separate observation windows and no published totals.
// Only SQL sees the underlying buyer and shop keys used for suppression.
function validCells(value: unknown, allowed: readonly string[]) {
  if (value === null) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([key, n]) => allowed.includes(key) && count(n));
}

function validPeriods(value: Cohort["shop_sales"] | Cohort["buyer_purchases"],
  key: "sold" | "bought", start: number, now: number) {
  if (value === null) return true;
  const anchor = Date.UTC(1970, 0, 5);
  const end = now - (now - anchor) % (28 * day);
  if (start !== end - 7 * day || !value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([segment, pair]) =>
    (segment === "continued" || segment === "returned") && pair && typeof pair === "object" &&
    !Array.isArray(pair) && Object.keys(pair).length === 2 &&
    count(pair[key]) && count(pair.quiet) && Number.isSafeInteger(pair[key] + pair.quiet));
}

function validDeadlines(value: Cohort["deadline_results"]) {
  if (value === null) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([method, pair]) =>
    (method === "shipping" || method === "pickup") && pair && typeof pair === "object" &&
    !Array.isArray(pair) && Object.keys(pair).length === 2 &&
    count(pair.met) && count(pair.missed) && Number.isSafeInteger(pair.met + pair.missed));
}

function validCommissionInterest(group: Cohort["commission_interest"], start: number, now: number) {
  if (group === null) return true;
  // Every request in the UTC posting week needs a full 48 hours.
  return start + 9 * day <= now && !!group && typeof group === "object" &&
    !Array.isArray(group) && Object.keys(group).length === 2 &&
    count(group.requests) && count(group.with_interest) && group.requests - group.with_interest >= 10;
}

function validShopOpens(group: Cohort["shop_opens"], starts: number | null, start: number, now: number) {
  if (group === null) return true;
  if (!count(starts) || !group || typeof group !== "object" ||
      Array.isArray(group) || Object.keys(group).length !== 2 || start + 14 * day > now) return false;
  const { days7, days30 } = group;
  if (days7 !== null && (!count(days7) || starts - days7 < 10)) return false;
  if (days30 === null) return days7 !== null;
  return start + 37 * day <= now && count(days30) && starts - days30 >= 10 &&
    (days7 === null || days30 - days7 >= 10);
}

function validBuyers(group: Cohort["early_buyers"], accounts: number | null, start: number, now: number) {
  if (group === null) return true;
  if (start + 37 * day > now || !group || typeof group !== "object" ||
      Array.isArray(group) || Object.keys(group).length !== 2) return false;
  return count(accounts) && count(group.paid) && accounts - group.paid >= 10 &&
    (group.again === null || (start + 67 * day <= now && count(group.again) && group.paid - group.again >= 10));
}

function valid(rows: Cohort[], now: number) {
  const today = new Date(now);
  const monday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
    - ((today.getUTCDay() + 6) % 7) * day;
  if (!Array.isArray(rows) || rows.length !== 12) return false;
  return rows.every((row, index) => {
    const start = monday - (index + 1) * 7 * day;
    if (!row || Object.keys(row).length !== 17 ||
        row.week_start !== new Date(start).toISOString().slice(0, 10) ||
        row.mature !== (start + 37 * day <= now)) return false;
    const { shops_started: total, paid_in_30_days: paid } = row;
    if (total !== null && !count(total)) return false;
    if (row.accounts_created !== null && !count(row.accounts_created)) return false;
    if (!validSetup(row.setup_now, total) || !validBuyers(row.early_buyers, row.accounts_created, start, now) ||
        !validPeriods(row.shop_sales, "sold", start, now) ||
        !validPeriods(row.buyer_purchases, "bought", start, now) ||
        !validShopOpens(row.shop_opens, total, start, now) ||
        !validCommissionInterest(row.commission_interest, start, now) ||
        !validCells(row.reservation_outcomes, reservationGroups) ||
        !validCells(row.shipping_bands, shippingGroups) || !validDeadlines(row.deadline_results) ||
        (index >= 2 && row.reservation_outcomes !== null)) return false;
    // The case window and first-sale window both close 30 days after the week ends.
    const cases = row.delivery_cases;
    if (cases !== null && (!row.mature || !cases || typeof cases !== "object" ||
        Array.isArray(cases) || Object.keys(cases).length !== 2 ||
        !count(cases.opened) || !count(cases.without_opening) ||
        !Number.isSafeInteger(cases.opened + cases.without_opening))) return false;
    const early = row.paid_in_7_days;
    const later = row.first_paid_days_30_to_60;
    if (paid === null) return early === null && later === null;
    if (!row.mature || !count(total) || !count(paid) || total - paid < 10) return false;
    if (later !== null && (start + 67 * day > now || !count(later) || total - paid - later < 10)) return false;
    return early === null || (count(early) && paid - early >= 10);
  });
}

// The page checks the current ADMIN session and PIN before reaching this function.
// Keep this disabled until the dedicated staff grant and its release checks are live.
export async function readShopCohorts(actorId: string) {
  if (process.env.ADMIN_MARKETPLACE_COHORT_ENABLED !== "true") return { state: "disabled" } as const;
  try {
    const rows = await getOrderStaffReadClient().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_catalog.set_config('statement_timeout', '2000', true)`;
      return tx.$queryRaw<Cohort[]>`
        SELECT week_start, accounts_created, shops_started, paid_in_30_days, mature, setup_now,
               reservation_outcomes, shipping_bands, deadline_results, commission_interest, delivery_cases,
               early_buyers, paid_in_7_days, first_paid_days_30_to_60, shop_opens, shop_sales, buyer_purchases
        FROM public.grainline_staff_marketplace_summary(${actorId}::text)
        ORDER BY week_start DESC
      `;
    }, { maxWait: 1000, timeout: 3000 });
    const asOf = Date.now();
    if (valid(rows, asOf)) return { state: "available", rows, asOf } as const;
  } catch {
    // No fallback to the ordinary runtime, previous request data or an owner.
  }
  return { state: "unavailable" } as const;
}
