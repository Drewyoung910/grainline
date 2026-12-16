import { checkoutShippingOrigin, safeSellerShippingCents } from "./shippingQuoteState.ts";

// Shop-level configuration only. A calculated quote also needs the packed
// dimensions of the specific listing or defaults, and a carrier response.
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
  return settings.allowLocalPickup
    || safeSellerShippingCents(settings.shippingFlatRateCents) !== null
    || checkoutShippingOrigin(settings) !== null;
}
