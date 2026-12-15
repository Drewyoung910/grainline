import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

export type SellerCheckoutPrivateState = {
  id: string;
  stripeAccountId: string;
  stripeAccountVersion: string | null;
  defaultPkgWeightGrams: number | null;
  defaultPkgLengthCm: number | null;
  defaultPkgWidthCm: number | null;
  defaultPkgHeightCm: number | null;
};

function nullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

export async function sellerCheckoutPrivateState(
  input: {
    buyerUserId: string;
    sellerProfileId: string;
    cartId: string | null;
    listingId: string | null;
  },
  client: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
) {
  const rows = await client.$queryRaw<SellerCheckoutPrivateState[]>`
    SELECT id, "stripeAccountId", "stripeAccountVersion", "defaultPkgWeightGrams",
           "defaultPkgLengthCm", "defaultPkgWidthCm", "defaultPkgHeightCm"
      FROM public.grainline_seller_checkout_private_state(
        ${input.buyerUserId}::text,
        ${input.sellerProfileId}::text,
        ${input.cartId}::text,
        ${input.listingId}::text
      )
  `;
  const row = rows[0];
  const valid = row
    && row.id === input.sellerProfileId
    && typeof row.stripeAccountId === "string"
    && row.stripeAccountId.length > 0
    && (row.stripeAccountVersion === null || typeof row.stripeAccountVersion === "string")
    && nullableNumber(row.defaultPkgWeightGrams)
    && nullableNumber(row.defaultPkgLengthCm)
    && nullableNumber(row.defaultPkgWidthCm)
    && nullableNumber(row.defaultPkgHeightCm);
  if (rows.length > 1 || (row && !valid)) {
    throw new Error("Seller checkout private-state authority returned an invalid result");
  }
  return valid ? row : null;
}

export type CheckoutDestination = {
  sellerId: string;
  sellerStripeAccountId?: string;
  listingIds: readonly string[];
};

// Cart eligibility checks available quantity before reservation. A held checkout
// can own the last unit, so use listing eligibility for every distinct piece.
// Verify all shops in one statement without reading private tables directly.
export async function checkoutDestinationsMatch(
  buyerId: string,
  shops: readonly CheckoutDestination[],
  client: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
): Promise<boolean> {
  if (!buyerId || !shops.length) return false;
  const lines = [];
  for (const { sellerId, sellerStripeAccountId, listingIds } of shops) {
    if (!sellerId || !sellerStripeAccountId?.trim() || !listingIds.length) return false;
    for (const listing of new Set(listingIds)) {
      if (!listing || lines.length >= 50) return false;
      lines.push({ seller: sellerId, listing, destination: sellerStripeAccountId });
    }
  }
  const rows = await client.$queryRaw<Array<{ matched: number }>>`
    SELECT count(*)::integer AS matched
    FROM pg_catalog.jsonb_to_recordset(${JSON.stringify(lines)}::jsonb)
      AS line(seller text, listing text, destination text)
    WHERE (
      SELECT eligible."stripeAccountId"
      FROM public.grainline_seller_checkout_private_state(
        ${buyerId}::text, line.seller, NULL::text, line.listing
      ) AS eligible
      WHERE eligible.id = line.seller
    ) = line.destination
  `;
  return rows.length === 1 && rows[0].matched === lines.length;
}
