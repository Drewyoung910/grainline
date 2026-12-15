import { PACKAGE_FULFILLMENT } from "@/lib/shipping-token";
import { parseOrderShipping, participantOrderColumns, sellerPostageHeld } from "@/lib/orderLabelAuthority";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalizeDbUserContextUserId } from "@/lib/dbUserContextState";
import {
  buyerOrderDetailFromRows,
  sellerOrderDetailFromRows,
} from "@/lib/orderParticipantDetailState";

type OrderDetailReadClient = Pick<Prisma.TransactionClient, "$queryRaw">;
const ORDER_ID_PATTERN = /^[A-Za-z0-9._:-]{1,191}$/;

function normalizedOrderId(value: string) {
  if (typeof value !== "string" || !ORDER_ID_PATTERN.test(value)) {
    throw new TypeError("Order detail order id is invalid");
  }
  return value;
}

export async function readBuyerOrderDetail(
  actorUserIdInput: string,
  orderIdInput: string,
  client: OrderDetailReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(actorUserIdInput);
  const orderId = normalizedOrderId(orderIdInput);
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT ${participantOrderColumns(actorUserId)}
      FROM public.grainline_order_buyer_detail_v4(${actorUserId}, ${orderId}) AS d
  `);
  const detail = buyerOrderDetailFromRows(rows);
  if (!detail) return null;
  return { ...detail, packages: PACKAGE_FULFILLMENT === true ? parseOrderShipping(rows[0].shipping).packages : [] };
}

export async function readSellerOrderDetail(
  actorUserIdInput: string,
  orderIdInput: string,
  client: OrderDetailReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(actorUserIdInput);
  const orderId = normalizedOrderId(orderIdInput);
  // Legacy detail lacks the package projection's hold flag.
  const shippingFields = PACKAGE_FULFILLMENT === true
    ? Prisma.sql`public.grainline_order_packages(${actorUserId}::text, detail.order_id)`
    : Prisma.sql`pg_catalog.jsonb_build_object(
      'packages', '[]'::jsonb,
      'downloadAllowed', detail.label_status IS NOT DISTINCT FROM 'PURCHASED',
      'held', ${sellerPostageHeld(actorUserId)}
    )`;
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT detail.*, ${shippingFields} AS shipping
      FROM public.grainline_order_seller_detail_v5(${actorUserId}, ${orderId}) AS detail
  `);
  const detail = sellerOrderDetailFromRows(rows);
  if (!detail) return null;
  return { ...detail, ...parseOrderShipping(rows[0].shipping) };
}
