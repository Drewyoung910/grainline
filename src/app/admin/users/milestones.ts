"use server";

import { auth } from "@clerk/nextjs/server";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import { adminActionRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";

type Dates = {
  shop_started: string;
  listing_created: string | null;
  payment_recorded: string | null;
  marked_shipped: string | null;
  pickup_ready: string | null;
};

function validDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}

export async function sellerMilestones(target: string): Promise<Dates | null> {
  if (process.env.ADMIN_SELLER_MILESTONES_ENABLED !== "true" ||
      typeof target !== "string" || !/^[A-Za-z0-9._:-]{1,191}$/.test(target)) return null;
  const { userId } = await auth();
  if (!userId || !(await safeRateLimit(adminActionRatelimit, userId)).success) return null;
  const staff = await requireAdminPageAccess("ADMIN");
  if (!staff) return null;

  try {
    const rows = await getOrderStaffReadClient().$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_catalog.set_config('statement_timeout', '1500', true)`;
      return tx.$queryRaw<Dates[]>`
        SELECT shop_started, listing_created, payment_recorded, marked_shipped, pickup_ready
        FROM public.grainline_staff_seller_milestones(${staff.id}::text, ${target}::text)
      `;
    }, { maxWait: 1000, timeout: 2500 });
    if (rows.length !== 1) return null;
    const { shop_started, listing_created, payment_recorded, marked_shipped, pickup_ready } = rows[0];
    const today = new Date().toISOString().slice(0, 10);
    if (!validDay(shop_started) || shop_started > today ||
        [listing_created, payment_recorded, marked_shipped, pickup_ready].some(
          d => d !== null && (!validDay(d) || d < shop_started || d > today))) return null;
    return { shop_started, listing_created, payment_recorded, marked_shipped, pickup_ready };
  } catch {
    return null;
  }
}
