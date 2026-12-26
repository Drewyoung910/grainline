import "server-only";
import Link from "next/link";
import type { ListingOwnerEditorState } from "@/lib/listingOwnerAccess";
import { checkoutShippingPackageSnapshot } from "@/lib/orderItemSnapshot";
import { sellerDeliveryReady } from "@/lib/sellerDeliveryReadiness";
import { sellerOwnerShopSettingsState } from "@/lib/sellerOwnerPrivateAccess";
import { logServerError } from "@/lib/serverErrorLogger";
import { safeSellerShippingCents } from "@/lib/shippingQuoteState";

type PackedItem = Pick<ListingOwnerEditorState,
  "packagedWeightGrams" | "packagedLengthCm" | "packagedWidthCm" | "packagedHeightCm"
>;

// One piece, using the saved listing and current shop defaults. This is guidance
// when the form opens. Checkout still checks the destination and actual order.
export default async function ListingDeliveryHint({ sellerId, userId, listing }: {
  sellerId: string;
  userId: string;
  listing?: PackedItem;
}) {
  const shop = await sellerOwnerShopSettingsState(sellerId, userId).catch((error) => {
    logServerError(error, { source: "listing_delivery_hint", level: "warning" });
    return null;
  });

  let message: string;
  if (!shop) {
    message = "We couldn’t check delivery settings. Review them before publishing.";
  } else if (!sellerDeliveryReady(shop)) {
    message = "To offer delivery, set a flat rate, allow local pickup, or add a ship-from address and packed measurements.";
  } else {
    // A flat rate, including zero, can also serve as the calculated-rate fallback.
    if (shop.allowLocalPickup || safeSellerShippingCents(shop.shippingFlatRateCents) !== null) return null;
    const parcel = checkoutShippingPackageSnapshot({
      shippingWeightGrams: listing?.packagedWeightGrams ?? shop.defaultPkgWeightGrams,
      shippingLengthCm: listing?.packagedLengthCm ?? shop.defaultPkgLengthCm,
      shippingWidthCm: listing?.packagedWidthCm ?? shop.defaultPkgWidthCm,
      shippingHeightCm: listing?.packagedHeightCm ?? shop.defaultPkgHeightCm,
    });
    if (parcel.shippingPackageComplete) return null;
    const missing = [
      parcel.shippingWeightGrams === null && "weight",
      parcel.shippingLengthCm === null && "length",
      parcel.shippingWidthCm === null && "width",
      parcel.shippingHeightCm === null && "height",
    ].filter((field): field is string => typeof field === "string");
    message = `For calculated shipping, enter the packed ${new Intl.ListFormat("en-US").format(missing)} of one item above. To use a shop default, leave that field blank.`;
  }

  return (
    <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      {message}{" "}
      <Link className="underline" href="/dashboard/seller?section=shipping" target="_blank" rel="noopener noreferrer">
        Review shipping and pickup (opens in a new tab)
      </Link>
    </p>
  );
}
