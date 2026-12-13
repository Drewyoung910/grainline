import "server-only";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";

type Cohort = {
  week_start: string;
  shops_started: number | null;
  paid_in_30_days: number | null;
  mature: boolean;
};

const day = 86400000;
const count = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 10;

function valid(rows: Cohort[], now: number) {
  const today = new Date(now);
  const monday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
    - ((today.getUTCDay() + 6) % 7) * day;
  if (!Array.isArray(rows) || rows.length !== 12) return false;
  return rows.every((row, index) => {
    const start = monday - (index + 1) * 7 * day;
    if (!row || Object.keys(row).length !== 4 ||
        row.week_start !== new Date(start).toISOString().slice(0, 10) ||
        row.mature !== (start + 37 * day <= now)) return false;
    const { shops_started: total, paid_in_30_days: paid } = row;
    if (total !== null && !count(total)) return false;
    return paid === null || (row.mature && count(total) && count(paid) && total - paid >= 10);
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
        SELECT week_start, shops_started, paid_in_30_days, mature
        FROM public.grainline_staff_marketplace_summary(${actorId}::text)
        ORDER BY week_start DESC
      `;
    }, { maxWait: 1000, timeout: 3000 });
    if (valid(rows, Date.now())) return { state: "available", rows } as const;
  } catch {
    // No fallback to the ordinary runtime, previous request data or an owner.
  }
  return { state: "unavailable" } as const;
}
