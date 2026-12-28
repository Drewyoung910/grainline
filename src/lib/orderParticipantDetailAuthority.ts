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
    SELECT *
      FROM public.grainline_order_buyer_detail_v4(${actorUserId}, ${orderId})
  `);
  return buyerOrderDetailFromRows(rows);
}

export async function readSellerOrderDetail(
  actorUserIdInput: string,
  orderIdInput: string,
  client: OrderDetailReadClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(actorUserIdInput);
  const orderId = normalizedOrderId(orderIdInput);
  // A staff review can be closed while the paid checkout still requires a refund.
  // Preflight checks payment before label eligibility (including pickup). Only
  // project a hold bit, never the label payload or its additional addresses.
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT d.*,
      CASE WHEN d.fulfillment_status = 'PENDING' AND d.paid_at_epoch_millis IS NOT NULL
        THEN (
          SELECT CASE
            WHEN p.result->>'outcome' = 'ready' THEN false
            WHEN p.result->>'outcome' = 'conflict' AND p.result->>'reason' = 'state_changed'
              THEN d.fulfillment_method IS DISTINCT FROM 'PICKUP'
            WHEN p.result->>'outcome' = 'conflict' THEN p.result->>'reason' NOT IN (
              'active_case', 'seller_deauthorized', 'label_purchased',
              'label_claim_active', 'address_missing', 'package_missing'
            )
            ELSE true END
          FROM public.grainline_order_seller_label_preflight(${actorUserId}, d.order_id) AS p(result)
        )
        ELSE false END AS pending_payment_hold,
      CASE WHEN d.label_status = 'PURCHASED' AND d.fulfillment_status IN ('SHIPPED', 'DELIVERED')
        THEN COALESCE(public.grainline_order_seller_label_download(${actorUserId}, d.order_id)
          ->> 'priorShipment' = 'true', false)
        ELSE false END AS label_after_shipment
      FROM public.grainline_order_seller_detail_v5(${actorUserId}, ${orderId}) AS d
  `);
  const detail = sellerOrderDetailFromRows(rows);
  if (!detail) return null;
  return {
    ...detail,
    labelAfterShipment: rows[0]?.label_after_shipment === true,
    pendingPaymentHold: rows[0]?.pending_payment_hold !== false,
  };
}
