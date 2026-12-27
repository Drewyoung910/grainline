import "server-only";
import Link from "next/link";
import type { ListingOwnerEditorState } from "@/lib/listingOwnerAccess";
import { checkoutShippingPackageSnapshot } from "@/lib/orderItemSnapshot";
import { reviewListingPackages, sellerDeliveryReady } from "@/lib/sellerDeliveryReadiness";
import { sellerOwnerShopSettingsState } from "@/lib/sellerOwnerPrivateAccess";
import { logServerError } from "@/lib/serverErrorLogger";
import { checkoutShippingOrigin, safeSellerShippingCents } from "@/lib/shippingQuoteState";

type PackedItem = Pick<ListingOwnerEditorState,
  "packagedWeightGrams" | "packagedLengthCm" | "packagedWidthCm" | "packagedHeightCm"
>;

// One piece, using the saved listing and current shop defaults. This is guidance
// when the form opens. Checkout still checks the destination and actual order.
export default async function ListingDeliveryHint({ sellerId, userId, listing, review = false }: {
  sellerId: string;
  userId: string;
  listing?: PackedItem;
  review?: boolean;
}) {
  const shop = await sellerOwnerShopSettingsState(sellerId, userId).catch((error) => {
    logServerError(error, { source: "listing_delivery_hint", level: "warning" });
    return null;
  });

  let message: string;
  let needsAttention = true;
  if (!shop) {
    message = "We couldn’t check delivery settings. Review them before publishing.";
  } else if (!sellerDeliveryReady(shop)) {
    message = "To offer delivery, set a flat rate, allow local pickup, or add a ship-from address and packed measurements.";
  } else {
    // A fallback or pickup is enough for the ordinary editor. In an explicit
    // review the maker wants to know whether the package itself is complete.
    if (!review && (shop.allowLocalPickup || safeSellerShippingCents(shop.shippingFlatRateCents) !== null)) return null;
    const parcel = checkoutShippingPackageSnapshot({
      shippingWeightGrams: listing?.packagedWeightGrams ?? shop.defaultPkgWeightGrams,
      shippingLengthCm: listing?.packagedLengthCm ?? shop.defaultPkgLengthCm,
      shippingWidthCm: listing?.packagedWidthCm ?? shop.defaultPkgWidthCm,
      shippingHeightCm: listing?.packagedHeightCm ?? shop.defaultPkgHeightCm,
    });
    if (!review && parcel.shippingPackageComplete) return null;
    const missing = [
      parcel.shippingWeightGrams === null && "weight",
      parcel.shippingLengthCm === null && "length",
      parcel.shippingWidthCm === null && "width",
      parcel.shippingHeightCm === null && "height",
    ].filter((field): field is string => typeof field === "string");
    if (review && !reviewListingPackages(shop)) {
      const flat = safeSellerShippingCents(shop.shippingFlatRateCents);
      needsAttention = false;
      message = flat === null
        ? "Your shop offers pickup. Add a ship-from address to offer calculated shipping."
        : flat === 0 ? "Your shop offers free shipping." : "Your shop uses a flat rate.";
    } else {
      message = missing.length
        ? `For calculated shipping, enter the packed ${new Intl.ListFormat("en-US").format(missing)} of one item above. To use a shop default, leave that field blank.`
        : "The saved package has all four measurements, including any shop defaults. Rates depend on the destination.";
      const missingOrigin = !checkoutShippingOrigin(shop);
      needsAttention = missing.length > 0 || missingOrigin;
      if (missingOrigin) message += " Live rates also need a ship-from address in Shop settings.";
    }
  }

  return (
    <p role="status" className={needsAttention
      ? "rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
      : "px-1 text-sm text-neutral-700"}>
      {message}{" "}
      <Link className="underline" href="/dashboard/seller?section=shipping" target="_blank" rel="noopener noreferrer">
        Review shipping and pickup (opens in a new tab)
      </Link>
    </p>
  );
}
