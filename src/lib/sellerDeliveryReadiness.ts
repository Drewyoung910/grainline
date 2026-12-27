import { checkoutShippingOrigin, safeSellerShippingCents } from "./shippingQuoteState.ts";

// Shop-level configuration only. A calculated quote also needs the packed
// dimensions of the specific listing or defaults, and a carrier response.
export type SellerDeliverySettings = Readonly<{
  shippingFlatRateCents: number | null;
  useCalculatedShipping?: boolean;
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

// A flat price can be a fallback. Older shops without a flat price still
// use carrier quotes when they have an origin. Pickup stays independent.
export function reviewListingPackages(settings: SellerDeliverySettings | null): boolean {
  if (!settings) return false;
  return safeSellerShippingCents(settings.shippingFlatRateCents) === null
    ? checkoutShippingOrigin(settings) !== null
    : settings.useCalculatedShipping === true;
}
