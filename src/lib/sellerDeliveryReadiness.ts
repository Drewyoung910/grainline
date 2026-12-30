import type { ListingPackageStorageValues } from "./listingPackageInput.ts";
import { checkoutShippingPackageSnapshot } from "./orderItemSnapshot.ts";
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
  if (safeSellerShippingCents(settings.shippingFlatRateCents) !== null) return settings.useCalculatedShipping === true;
  // A maker setting up live rates can measure a piece before adding the origin.
  return checkoutShippingOrigin(settings) !== null
    || (settings.useCalculatedShipping === true && !settings.allowLocalPickup);
}

// One packed item, before any carrier lookup. An invalid listing override
// still takes precedence at checkout until the maker clears or corrects it.
export function listingPackageAdvice(
  shop: Pick<SellerDeliverySettings,
    "defaultPkgWeightGrams" | "defaultPkgLengthCm" | "defaultPkgWidthCm" | "defaultPkgHeightCm">,
  listing?: ListingPackageStorageValues,
) {
  const defaults = checkoutShippingPackageSnapshot({
    shippingWeightGrams: shop.defaultPkgWeightGrams,
    shippingLengthCm: shop.defaultPkgLengthCm,
    shippingWidthCm: shop.defaultPkgWidthCm,
    shippingHeightCm: shop.defaultPkgHeightCm,
  });
  const measurements = {
    shippingWeightGrams: listing?.packagedWeightGrams ?? defaults.shippingWeightGrams,
    shippingLengthCm: listing?.packagedLengthCm ?? defaults.shippingLengthCm,
    shippingWidthCm: listing?.packagedWidthCm ?? defaults.shippingWidthCm,
    shippingHeightCm: listing?.packagedHeightCm ?? defaults.shippingHeightCm,
  };
  const parcel = checkoutShippingPackageSnapshot(measurements);
  const mustCorrect: string[] = [];
  const needsValue: string[] = [];
  const canClear: string[] = [];
  for (const [key, label] of [
    ["shippingWeightGrams", "weight"], ["shippingLengthCm", "length"],
    ["shippingWidthCm", "width"], ["shippingHeightCm", "height"],
  ] as const) {
    if (parcel[key] !== null) continue;
    if (defaults[key] !== null) canClear.push(label);
    else if (measurements[key] !== null) mustCorrect.push(label);
    else needsValue.push(label);
  }
  return { complete: parcel.shippingPackageComplete, needsValue, canClear, mustCorrect };
}
