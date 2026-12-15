import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalizeDbUserContextUserId } from "@/lib/dbUserContextState";
import {
  buyerOrderListPageFromRows,
  buyerOrderSummaryPageFromRows,
  orderCountFromRows,
  sellerOrderListPageFromRows,
  sellerOrderSummaryPageFromRows,
  sellerOrderGroupCountsFromRows,
  sellerOrderGroupPageFromRows,
  SELLER_ORDER_LIST_GROUPS,
  type OrderListCursor,
  type SellerOrderListGroup,
} from "@/lib/orderParticipantReadState";

type OrderReadClient = Pick<Prisma.TransactionClient, "$queryRaw">;

function boundedLimit(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) {
    throw new TypeError("Order list limit is invalid");
  }
  return value;
}

function normalizedCursor(value: OrderListCursor | null) {
  if (value == null) return null;
  if (
    !Number.isSafeInteger(value.createdAtEpochMillis)
    || value.createdAtEpochMillis < 0
    || value.createdAtEpochMillis > 253402300799999
    || !/^[A-Za-z0-9._:-]{1,191}$/.test(value.orderId)
  ) {
    throw new TypeError("Order list cursor is invalid");
  }
  return value;
}

export async function countBuyerOrders(
  actorUserIdInput: string,
  client: OrderReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(actorUserIdInput);
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>`
    SELECT public.grainline_order_buyer_count(${actorUserId}) AS value
  `;
  return orderCountFromRows(rows, "Buyer");
}

export async function readBuyerOrderPage(
  input: {
    actorUserId: string;
    limit: number;
    cursor?: OrderListCursor | null;
  },
  client: OrderReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(input.actorUserId);
  const limit = boundedLimit(input.limit);
  const cursor = normalizedCursor(input.cursor ?? null);
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT *
      FROM public.grainline_order_buyer_page(
        ${actorUserId},
        ${limit},
        ${cursor?.createdAtEpochMillis ?? null},
        ${cursor?.orderId ?? null}
      )
  `);
  return buyerOrderListPageFromRows(rows, limit);
}

export async function countSellerOrders(
  actorUserIdInput: string,
  client: OrderReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(actorUserIdInput);
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>`
    SELECT public.grainline_order_seller_count(${actorUserId}) AS value
  `;
  return orderCountFromRows(rows, "Seller");
}

export async function readSellerOrderPage(
  input: {
    actorUserId: string;
    limit: number;
    cursor?: OrderListCursor | null;
  },
  client: OrderReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(input.actorUserId);
  const limit = boundedLimit(input.limit);
  const cursor = normalizedCursor(input.cursor ?? null);
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT *
      FROM public.grainline_order_seller_page(
        ${actorUserId},
        ${limit},
        ${cursor?.createdAtEpochMillis ?? null},
        ${cursor?.orderId ?? null}
      )
  `);
  return sellerOrderListPageFromRows(rows, limit);
}

export async function readBuyerOrderSummaryPage(
  input: {
    actorUserId: string;
    limit: number;
    cursor?: OrderListCursor | null;
    direction?: "older" | "newer";
  },
  client: OrderReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(input.actorUserId);
  const limit = boundedLimit(input.limit);
  const cursor = normalizedCursor(input.cursor ?? null);
  const direction = input.direction ?? "older";
  if (direction !== "older" && direction !== "newer") {
    throw new TypeError("Order summary direction is invalid");
  }
  if (direction === "newer" && cursor === null) {
    throw new TypeError("Newer Order summary page requires a cursor");
  }
  const summary = direction === "newer"
    ? Prisma.sql`public.grainline_order_buyer_summary_after_page`
    : Prisma.sql`public.grainline_order_buyer_summary_page`;
  // Before a provider event exists only the participant detail knows about
  // an open claim. Read its payment fields in the same snapshot, only for
  // possible handoffs. Never load addresses or full item lists into the app.
  // Detail refuses >100 items. Keep those legacy summaries navigable.
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT page.*,
      CASE WHEN page.fulfillment_status IN ('PENDING', 'READY_FOR_PICKUP')
             AND page.item_count <= 100 THEN (
        SELECT pg_catalog.jsonb_build_object(
          'seller_refund_state', detail.seller_refund_state,
          'seller_refund_amount_cents', detail.seller_refund_amount_cents,
          'review_needed', detail.review_needed
        )
        FROM public.grainline_order_buyer_detail_v4(${actorUserId}, page.order_id) AS detail
        WHERE detail.order_id = page.order_id
      ) END AS handoff_payment
    FROM ${summary}(
      ${actorUserId},
      ${limit},
      ${cursor?.createdAtEpochMillis ?? null},
      ${cursor?.orderId ?? null}
    ) AS page
    ORDER BY page.created_at_epoch_millis DESC, page.order_id DESC
  `);
  return buyerOrderSummaryPageFromRows(rows, limit);
}

export async function readSellerOrderSummaryPage(
  input: {
    actorUserId: string;
    limit: number;
    cursor?: OrderListCursor | null;
    direction?: "older" | "newer";
  },
  client: OrderReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(input.actorUserId);
  const limit = boundedLimit(input.limit);
  const cursor = normalizedCursor(input.cursor ?? null);
  const direction = input.direction ?? "older";
  if (direction !== "older" && direction !== "newer") {
    throw new TypeError("Order summary direction is invalid");
  }
  if (direction === "newer" && cursor === null) {
    throw new TypeError("Newer Order summary page requires a cursor");
  }
  if (direction === "newer") {
    const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      SELECT *
        FROM public.grainline_order_seller_summary_after_page(
          ${actorUserId},
          ${limit},
          ${cursor?.createdAtEpochMillis ?? null},
          ${cursor?.orderId ?? null}
        )
    `);
    return sellerOrderSummaryPageFromRows(rows, limit);
  }
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT *
      FROM public.grainline_order_seller_summary_page(
        ${actorUserId},
        ${limit},
        ${cursor?.createdAtEpochMillis ?? null},
        ${cursor?.orderId ?? null}
      )
  `);
  return sellerOrderSummaryPageFromRows(rows, limit);
}

export async function readSellerOrderGroupCounts(
  actorUserIdInput: string,
  client: OrderReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(actorUserIdInput);
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>`
    SELECT * FROM public.grainline_order_seller_group_counts(${actorUserId})
  `;
  return sellerOrderGroupCountsFromRows(rows);
}

export async function readSellerOrderGroupPage(
  input: {
    actorUserId: string;
    group: SellerOrderListGroup;
    limit: number;
    cursor?: OrderListCursor | null;
    direction?: "older" | "newer";
  },
  client: OrderReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(input.actorUserId);
  if (!(SELLER_ORDER_LIST_GROUPS as readonly string[]).includes(input.group)) {
    throw new TypeError("Seller Order group is invalid");
  }
  const limit = boundedLimit(input.limit);
  const cursor = normalizedCursor(input.cursor ?? null);
  const direction = input.direction ?? "older";
  if (direction !== "older" && direction !== "newer") {
    throw new TypeError("Order summary direction is invalid");
  }
  if (direction === "newer" && cursor === null) {
    throw new TypeError("Newer Order summary page requires a cursor");
  }
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT *
      FROM public.grainline_order_seller_group_page(
        ${actorUserId},
        ${input.group},
        ${limit},
        ${cursor?.createdAtEpochMillis ?? null},
        ${cursor?.orderId ?? null},
        ${direction === "newer"}
      )
  `);
  return sellerOrderGroupPageFromRows(rows, limit, input.group);
}
