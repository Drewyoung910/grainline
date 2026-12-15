import "server-only";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";

type Counts = {
  measured_at: Date;
  orders: number;
  blocked: number;
  cases: number;
  makers: number;
  other: number;
  outside_queue: number;
  recorded_cases: number;
};

// The admin page verifies session, role and PIN first. Operational counts may
// be small. Keep them independent of weekly trends and optional page counting.
export async function readRefundWorkload(actorId: string) {
  if (process.env.ADMIN_REFUND_WORKLOAD_ENABLED !== "true") return { state: "disabled" } as const;
  const unavailable = { state: "unavailable" } as const;
  try {
    const rows = await getOrderStaffReadClient().$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_catalog.set_config('statement_timeout', '1500', true)`;
      return tx.$queryRaw<Counts[]>`
        SELECT measured_at, orders, blocked, cases, makers, other, outside_queue, recorded_cases
        FROM public.grainline_staff_refund_workload(${actorId}::text)
      `;
    }, { maxWait: 1000, timeout: 2500 });
    if (rows.length !== 1 || Object.keys(rows[0]).length !== 8) return unavailable;
    const { measured_at, orders, blocked, cases, makers, other, outside_queue, recorded_cases } = rows[0];
    const measuredAt = measured_at.getTime();
    const age = Date.now() - measuredAt;
    if (!Number.isFinite(age) || Math.abs(age) > 60_000 ||
        [orders, blocked, cases, makers, other, outside_queue, recorded_cases].some(
          n => !Number.isInteger(n) || n < 0 || n > 2_147_483_647
        ) || blocked + cases + makers + other !== orders ||
        outside_queue > orders || recorded_cases > cases) return unavailable;
    return { state: "available", measuredAt, orders, blocked, cases, makers, other,
      outsideQueue: outside_queue, recordedCases: recorded_cases } as const;
  } catch {
    return unavailable;
  }
}
