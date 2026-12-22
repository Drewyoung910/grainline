import "server-only";

import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";

type ActivityRow = {
  windowStart: Date;
  windowEnd: Date;
  profileViews: bigint;
  listingViews: bigint;
  listingClicks: bigint;
  currentCarts: bigint;
  currentCartLines: bigint;
  currentCartUnits: bigint;
  currentCartLinesOlder24h: bigint;
  checkoutAttempts: bigint;
  checkoutOpen: bigint;
  checkoutCompleted: bigint;
  checkoutRestored: bigint;
  paidSellerOrders: bigint;
  paidShops: bigint;
};

export type MarketplaceActivity = {
  windowStart: Date;
  windowEnd: Date;
  profileViews: number;
  listingViews: number;
  listingClicks: number;
  currentCarts: number;
  currentCartLines: number;
  currentCartUnits: number;
  currentCartLinesOlder24h: number;
  checkoutAttempts: number;
  checkoutOpen: number;
  checkoutCompleted: number;
  checkoutRestored: number;
  paidSellerOrders: number;
  paidShops: number;
};

function count(value: bigint, label: string) {
  if (typeof value !== "bigint" || value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new TypeError(`Marketplace activity ${label} is invalid`);
  }
  return Number(value);
}

function parse(row: ActivityRow | undefined): MarketplaceActivity {
  if (!row || !(row.windowStart instanceof Date) || !Number.isFinite(row.windowStart.getTime()) ||
      !(row.windowEnd instanceof Date) || !Number.isFinite(row.windowEnd.getTime()) ||
      row.windowStart >= row.windowEnd) {
    throw new TypeError("Marketplace activity window is invalid");
  }
  const activity = {
    windowStart: row.windowStart,
    windowEnd: row.windowEnd,
    profileViews: count(row.profileViews, "profile views"),
    listingViews: count(row.listingViews, "listing views"),
    listingClicks: count(row.listingClicks, "listing clicks"),
    currentCarts: count(row.currentCarts, "current carts"),
    currentCartLines: count(row.currentCartLines, "current cart lines"),
    currentCartUnits: count(row.currentCartUnits, "current cart units"),
    currentCartLinesOlder24h: count(row.currentCartLinesOlder24h, "older cart lines"),
    checkoutAttempts: count(row.checkoutAttempts, "checkout attempts"),
    checkoutOpen: count(row.checkoutOpen, "open checkouts"),
    checkoutCompleted: count(row.checkoutCompleted, "completed checkouts"),
    checkoutRestored: count(row.checkoutRestored, "restored checkouts"),
    paidSellerOrders: count(row.paidSellerOrders, "paid seller orders"),
    paidShops: count(row.paidShops, "paid shops"),
  };
  if (activity.currentCartLinesOlder24h > activity.currentCartLines ||
      activity.checkoutOpen + activity.checkoutCompleted + activity.checkoutRestored !== activity.checkoutAttempts ||
      activity.paidShops > activity.paidSellerOrders) {
    throw new TypeError("Marketplace activity counts are inconsistent");
  }
  return Object.freeze(activity);
}

export async function readMarketplaceActivity(actorId: string) {
  if (!/^[A-Za-z0-9._:-]{1,191}$/u.test(actorId)) {
    return { state: "unavailable" } as const;
  }
  try {
    const rows = await getOrderStaffReadClient().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_catalog.set_config('statement_timeout', '2000', true)`;
      return tx.$queryRaw<ActivityRow[]>`
        SELECT * FROM public.grainline_staff_marketplace_activity(${actorId}::text)
      `;
    }, { maxWait: 1000, timeout: 3000 });
    if (rows.length !== 1) throw new TypeError("Marketplace activity returned an invalid row count");
    return { state: "available", data: parse(rows[0]) } as const;
  } catch {
    return { state: "unavailable" } as const;
  }
}
