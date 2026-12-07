// Whether a buyer can get at least one delivery option at checkout. Mirrors
// the shipping quote: a flat rate or local pickup always gives an option;
// calculated rates need a full ship-from address. The package size can come
// from each listing's own packaged dimensions, so a missing shop default does
// not by itself leave buyers without an option.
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
    && settings.shipFromPostal && settings.shipFromCountry,
  );
}
