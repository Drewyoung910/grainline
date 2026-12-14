import { PACKAGE_FULFILLMENT } from "@/lib/shipping-token";
import { parseOrderShipping, participantOrderColumns } from "@/lib/orderLabelAuthority";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalizeDbUserContextUserId } from "@/lib/dbUserContextState";
import {
  buyerOrderExportPageFromRows,
  sellerOrderExportPageFromRows,
  type BuyerOrderExport,
  type OrderExportCursor,
  type SellerOrderExport,
} from "@/lib/orderParticipantExportState";

type OrderExportClient = Pick<Prisma.TransactionClient, "$queryRaw">;
const PAGE_LIMIT = 25;

async function exportPages<T extends { id: string }>(input: {
  actorUserId: string;
  participant: "buyer" | "seller";
  client: OrderExportClient;
  parse: (
    rows: Array<Record<string, unknown>>,
    limit: number,
  ) => { values: T[]; cursor: OrderExportCursor | null };
}) {
  const exported: T[] = [];
  const ids = new Set<string>();
  let before: OrderExportCursor | null = null;

  const columns = participantOrderColumns(input.actorUserId);
  const source = input.participant === "buyer"
    ? Prisma.sql`public.grainline_order_buyer_export_page`
    : Prisma.sql`public.grainline_order_seller_export_page`;
  for (;;) {
    const rows = await input.client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      SELECT ${columns}
        FROM ${source}(
          ${input.actorUserId}, ${PAGE_LIMIT},
          ${before?.createdAtEpochMillis ?? null}, ${before?.orderId ?? null}
        ) AS d
    `);
    const page = input.parse(rows, PAGE_LIMIT);
    for (const [index, value] of page.values.entries()) {
      const row = rows[index];
      if (row.order_id !== value.id) throw new TypeError("Order export shipping id mismatch");
      if (ids.has(value.id)) throw new TypeError("Order export repeated an order id");
      ids.add(value.id);
      // An export can still include order history when the actor no longer
      // qualifies for tracking. Never include the hold or provider identifiers.
      const parcels = PACKAGE_FULFILLMENT === true && row.shipping !== null
        ? parseOrderShipping(row.shipping).packages : [];
      exported.push(parcels.length ? { ...value, packages: parcels.map((parcel, unitIndex) => ({
        packageNumber: unitIndex + 1, labelVoided: parcel.voided, replacementTracking: parcel.replacement,
        trackingCarrier: parcel.carrier, trackingNumber: parcel.tracking,
        ...(input.participant === "seller" ? { postageCents: parcel.cents } : {}),
      })) } : value);
    }
    if (page.values.length < PAGE_LIMIT) return exported;
    if (
      page.cursor == null
      || (before != null
        && page.cursor.createdAtEpochMillis === before.createdAtEpochMillis
        && page.cursor.orderId === before.orderId)
    ) throw new TypeError("Order export cursor did not advance");
    before = page.cursor;
  }
}

export async function exportBuyerOrders(
  actorUserIdInput: string,
  client: OrderExportClient = prisma,
): Promise<BuyerOrderExport[]> {
  return exportPages({
    actorUserId: normalizeDbUserContextUserId(actorUserIdInput),
    participant: "buyer",
    client,
    parse: buyerOrderExportPageFromRows,
  });
}

export async function exportSellerOrders(
  actorUserIdInput: string,
  client: OrderExportClient = prisma,
): Promise<SellerOrderExport[]> {
  return exportPages({
    actorUserId: normalizeDbUserContextUserId(actorUserIdInput),
    participant: "seller",
    client,
    parse: sellerOrderExportPageFromRows,
  });
}
