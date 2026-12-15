import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalizeDbUserContextUserId } from "@/lib/dbUserContextState";
import { buyerRefundOutcomes } from "@/lib/orderPaymentEventReadAuthority";
import { orderCheckoutReceiptsFromRows, presentCheckoutReceipt } from "@/lib/orderCheckoutReceiptState";

type OrderCheckoutReceiptClient = Pick<Prisma.TransactionClient, "$queryRaw">;
const CHECKOUT_SESSION_ID_PATTERN = /^cs_.{1,252}$/;

function normalizedSessionIds(values: readonly string[]) {
  if (
    values.length < 1
    || values.length > 50
    || new Set(values).size !== values.length
    || values.some((value) => (
      typeof value !== "string"
      || !CHECKOUT_SESSION_ID_PATTERN.test(value)
      || value.trim() !== value
    ))
  ) {
    throw new TypeError("Checkout receipt session ids are invalid");
  }
  return [...values];
}

export async function readBuyerCheckoutReceipts(
  actorUserIdInput: string,
  sessionIdInputs: readonly string[],
  client: OrderCheckoutReceiptClient = prisma,
) {
  const actorUserId = normalizeDbUserContextUserId(actorUserIdInput);
  const sessionIds = normalizedSessionIds(sessionIdInputs);
  const sessionIdsSql = Prisma.sql`ARRAY[${Prisma.join(sessionIds)}]::text[]`;
  // The receipt projection intentionally omits Stripe IDs. Keep the position
  // of each verified input even if a sibling is absent or rows sort differently.
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT session.position - 1 AS payment_index,
           r.order_id, r.created_at_epoch_millis, r.paid_at_epoch_millis,
           r.currency, r.items_subtotal_cents, r.shipping_title,
           r.shipping_amount_cents, r.tax_amount_cents,
           r.gift_wrapping_price_cents, r.buyer_label, r.items,
           d.review_needed, d.seller_refund_state, d.seller_refund_amount_cents
      FROM pg_catalog.unnest(${sessionIdsSql}) WITH ORDINALITY AS session(id, position)
      CROSS JOIN LATERAL public.grainline_order_buyer_receipts_by_sessions(
        ${actorUserId}, ARRAY[session.id]::text[]
      ) AS r
      LEFT JOIN LATERAL public.grainline_order_buyer_detail_v4(
        ${actorUserId}, r.order_id
      ) AS d ON d.order_id = r.order_id
     ORDER BY r.created_at_epoch_millis DESC, r.order_id DESC
  `);
  const receipts = orderCheckoutReceiptsFromRows(rows);
  const positions = new Set(receipts.map(r => r.paymentIndex));
  if (positions.size !== receipts.length || receipts.some(r => r.paymentIndex >= sessionIds.length)) {
    throw new Error("Unexpected receipt position");
  }
  const refunds = await buyerRefundOutcomes(actorUserId, receipts.map(r => r.id), client);
  return receipts.map(receipt => presentCheckoutReceipt(receipt, refunds.get(receipt.id)));
}
