import { PACKAGE_FULFILLMENT } from "@/lib/shipping-token";
import { parseOrderPackages } from "@/lib/orderLabelAuthority";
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

async function exportPages<T>(input: {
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

  for (;;) {
    const rows = input.participant === "buyer"
      ? await input.client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
          SELECT *
            FROM public.grainline_order_buyer_export_page(
              ${input.actorUserId}, ${PAGE_LIMIT},
              ${before?.createdAtEpochMillis ?? null}, ${before?.orderId ?? null}
            )
        `)
      : await input.client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
          SELECT *
            FROM public.grainline_order_seller_export_page(
              ${input.actorUserId}, ${PAGE_LIMIT},
              ${before?.createdAtEpochMillis ?? null}, ${before?.orderId ?? null}
            )
        `);
    const page = input.parse(rows, PAGE_LIMIT);
    // Fetch package tracking in the same bounded groups as the export.
    // Never export label URLs, provider ids or a seller's costs to the buyer.
    const packages = new Map<string, ReturnType<typeof parseOrderPackages>>();
    if (PACKAGE_FULFILLMENT === true && page.values.length > 0) {
      const orderIds = page.values.map(value => (value as { id: string }).id);
      const groups = await input.client.$queryRaw<Array<{ id: string; parcels: unknown }>>(Prisma.sql`
        SELECT id, public.grainline_order_packages(${input.actorUserId}::text, id) AS parcels
          FROM unnest(ARRAY[${Prisma.join(orderIds)}]::text[]) AS orders(id)
      `);
      if (groups.length !== orderIds.length) throw new TypeError("Incomplete package export");
      for (const group of groups) packages.set(group.id, parseOrderPackages(group.parcels));
    }
    for (const value of page.values) {
      const valueId = (value as { id: string }).id;
      if (ids.has(valueId)) throw new TypeError("Order export repeated an order id");
      ids.add(valueId);
      const parcels = packages.get(valueId);
      exported.push(parcels?.length ? { ...value, packages: parcels.map((parcel, index) => ({
        packageNumber: index + 1, labelVoided: parcel.voided, replacementTracking: parcel.replacement, trackingCarrier: parcel.carrier, trackingNumber: parcel.tracking,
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
