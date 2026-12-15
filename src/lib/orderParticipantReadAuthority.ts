import { Prisma } from "@prisma/client";
import { sellerPostageHeld } from "@/lib/orderLabelAuthority";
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

// The historical seller functions also return buyer_email. Select only
// the fields used for order history, including on the fallback path.
const sellerListColumns = Prisma.sql`
  page.order_id, page.created_at_epoch_millis, page.paid_at_epoch_millis,
  page.currency, page.items_subtotal_cents, page.shipping_title,
  page.shipping_amount_cents, page.tax_amount_cents, page.gift_wrapping_price_cents,
  page.seller_refund_amount_cents, page.fulfillment_status, page.seller_notes_present,
  page.buyer_name, page.buyer_data_purged_at_epoch_millis, page.buyer_deleted_at_epoch_millis`;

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
    SELECT ${sellerListColumns}
      FROM public.grainline_order_seller_page(
        ${actorUserId},
        ${limit},
        ${cursor?.createdAtEpochMillis ?? null},
        ${cursor?.orderId ?? null}
      ) AS page
  `);
  return sellerOrderListPageFromRows(rows, limit);
}

// The summary amount alone cannot distinguish an ordinary sale from a
// claim before its first provider event. Keep the actor and order checks
// together and return only handoff scalars. Detail rejects >100 lines.
function summaryWithHandoff(actorUserId: string, role: "buyer" | "seller" | "group", source: Prisma.Sql) {
  const detail = role === "buyer"
    ? Prisma.sql`public.grainline_order_buyer_detail_v4`
    : Prisma.sql`public.grainline_order_seller_detail_v5`;
  const columns = role === "buyer" ? Prisma.sql`page.*` : Prisma.sql`
    ${sellerListColumns}, page.item_count, page.items
    ${role === "group" ? Prisma.sql`, page.processing_deadline_epoch_millis, page.list_group` : Prisma.empty}`;
  // The Case predicate accepts shorter IDs than the legacy order list.
  // Never treat an out-of-range ID or a refused lookup as permission to ship.
  const activeCase = role === "buyer"
    ? Prisma.sql`public.grainline_case_order_active_for_buyer`
    : Prisma.sql`public.grainline_case_order_active_for_seller`;
  const disconnected = role === "buyer"
    ? Prisma.sql`detail.deauthorized_case_access`
    : Prisma.sql`detail.deauthorized_review_hold`;
  const postage = role === "buyer" ? Prisma.sql`NULL` : Prisma.sql`
    CASE WHEN ${sellerPostageHeld(actorUserId)} THEN 'POSTAGE' END`;
  const handoffHold = Prisma.sql`
    CASE
      WHEN ${disconnected} THEN 'DEAUTHORIZED'
      WHEN detail.buyer_data_purged_at_epoch_millis IS NOT NULL
        AND detail.fulfillment_method IS DISTINCT FROM 'PICKUP' THEN 'PURGED'
      WHEN page.order_id !~ '^[A-Za-z0-9._:-]{1,128}$' THEN 'UNKNOWN'
      ELSE CASE ${activeCase}(${actorUserId}, page.order_id)
        WHEN true THEN 'CASE'
        WHEN false THEN ${postage}
        ELSE 'UNKNOWN'
      END
    END`;
  return Prisma.sql`
    SELECT ${columns},
      CASE WHEN page.fulfillment_status IN ('PENDING', 'READY_FOR_PICKUP')
             AND page.item_count <= 100 THEN (
        SELECT pg_catalog.jsonb_build_object(
          'seller_refund_state', detail.seller_refund_state,
          'seller_refund_amount_cents', detail.seller_refund_amount_cents,
          'review_needed', detail.review_needed,
          'fulfillment_method', CASE
            WHEN detail.fulfillment_method IS NULL AND page.fulfillment_status = 'PENDING'
              AND detail.buyer_data_purged_at_epoch_millis IS NULL
              AND NULLIF(pg_catalog.btrim(detail.ship_to_line_1), '') IS NOT NULL THEN 'SHIPPING'
            ELSE detail.fulfillment_method
          END,
          'handoff_hold', ${handoffHold}
        )
        FROM ${detail}(${actorUserId}, page.order_id) AS detail
        WHERE detail.order_id = page.order_id
      ) END AS handoff_payment
    FROM ${source} AS page
    ORDER BY page.created_at_epoch_millis DESC, page.order_id DESC
  `;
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
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(
    summaryWithHandoff(actorUserId, "buyer", Prisma.sql`${summary}(
      ${actorUserId}, ${limit}, ${cursor?.createdAtEpochMillis ?? null}, ${cursor?.orderId ?? null}
    )`),
  );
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
  const summary = direction === "newer"
    ? Prisma.sql`public.grainline_order_seller_summary_after_page`
    : Prisma.sql`public.grainline_order_seller_summary_page`;
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(
    summaryWithHandoff(actorUserId, "seller", Prisma.sql`${summary}(
      ${actorUserId}, ${limit}, ${cursor?.createdAtEpochMillis ?? null}, ${cursor?.orderId ?? null}
    )`),
  );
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
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(
    summaryWithHandoff(actorUserId, "group", Prisma.sql`public.grainline_order_seller_group_page(
      ${actorUserId}, ${input.group}, ${limit}, ${cursor?.createdAtEpochMillis ?? null},
      ${cursor?.orderId ?? null}, ${direction === "newer"}
    )`),
  );
  return sellerOrderGroupPageFromRows(rows, limit, input.group);
}
