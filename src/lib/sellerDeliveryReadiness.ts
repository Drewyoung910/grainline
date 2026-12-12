// Only the database has the shop defaults and all current listing overrides.
// A delivery configuration does not guarantee rates for a particular address.
import { withDbUserContext } from "@/lib/dbUserContext";

type DeliveryState = Readonly<{
  deliveryReady: boolean;
  hasListing: boolean;
  hasPublicStock: boolean;
}>;

export function sellerOwnerDeliveryState(sellerProfileId: string, userId: string) {
  return withDbUserContext(userId, async (tx): Promise<DeliveryState | null> => {
    const rows = await tx.$queryRaw<DeliveryState[]>`
      SELECT "deliveryReady", "hasListing", "hasPublicStock"
        FROM public.grainline_seller_owner_delivery_state(${sellerProfileId}::text)
    `;
    if (rows.length === 0) return null;
    const row = rows[0];
    if (rows.length !== 1 || typeof row?.deliveryReady !== "boolean"
      || typeof row.hasListing !== "boolean" || typeof row.hasPublicStock !== "boolean"
      || (row.hasPublicStock && !row.hasListing)) {
      throw new Error("Invalid owner delivery state");
    }
    return row;
  });
}
