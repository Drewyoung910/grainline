// Whether a buyer can get at least one delivery option at checkout. Mirrors
// the shipping quote: a flat rate or local pickup always gives an option;
// calculated rates need a full ship-from address and a package size. Listings
// can carry their own package size, but a shop with no default is the usual
// way a new maker ends up with no option at checkout, so this asks for one.
export type SellerDeliverySettings = Readonly<{
  shippingFlatRateCents: number | null;
  allowLocalPickup: boolean;
  shipFromLine1: string | null;
  shipFromCity: string | null;
  shipFromState: string | null;
  shipFromPostal: string | null;
  shipFromCountry: string | null;
  defaultPkgWeightGrams: number | null;
  defaultPkgLengthCm: number | null;
  defaultPkgWidthCm: number | null;
  defaultPkgHeightCm: number | null;
}>;

export function sellerDeliveryReady(settings: SellerDeliverySettings): boolean {
  if (settings.shippingFlatRateCents != null || settings.allowLocalPickup) return true;
  return Boolean(
    settings.shipFromLine1 && settings.shipFromCity && settings.shipFromState
    && settings.shipFromPostal && settings.shipFromCountry
    && settings.defaultPkgWeightGrams && settings.defaultPkgLengthCm
    && settings.defaultPkgWidthCm && settings.defaultPkgHeightCm,
  );
}
