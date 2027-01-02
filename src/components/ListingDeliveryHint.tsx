import "server-only";
import Link from "next/link";
import { Suspense } from "react";
import ReusePackageSize from "@/components/ReusePackageSize";
import { listingOwnerRecentPackageSizes, type ListingOwnerEditorState } from "@/lib/listingOwnerAccess";
import { listingPackageAdvice, reviewListingPackages, sellerDeliveryReady } from "@/lib/sellerDeliveryReadiness";
import { sellerOwnerShopSettingsState } from "@/lib/sellerOwnerPrivateAccess";
import { logServerError } from "@/lib/serverErrorLogger";
import { checkoutShippingOrigin, safeSellerShippingCents } from "@/lib/shippingQuoteState";

export async function RecentPackageSizes({ actorId, sellerId, viewerId }: {
  actorId: string; sellerId: string; viewerId: string;
}) {
  const recent = await listingOwnerRecentPackageSizes(actorId, sellerId).catch(error => {
    logServerError(error, { source: "listing_recent_package_sizes", level: "warning" });
    return [];
  });
  return recent.length ? <ReusePackageSize key={JSON.stringify(recent)} viewerId={viewerId} recent={recent} /> : null;
}

type PackedItem = Pick<ListingOwnerEditorState,
  "packagedWeightGrams" | "packagedLengthCm" | "packagedWidthCm" | "packagedHeightCm"
>;

function packageGuidance({ needsValue, mustCorrect, canClear }: ReturnType<typeof listingPackageAdvice>) {
  const fields = new Intl.ListFormat("en-US");
  const advice: string[] = [];
  if (needsValue.length) {
    advice.push(`Enter the packed ${fields.format(needsValue)} for one item or set ${needsValue.length === 1 ? "a shop default" : "shop defaults"} for calculated shipping.`);
  }
  if (mustCorrect.length) {
    advice.push(`Correct the packed ${fields.format(mustCorrect)} on this listing for calculated shipping.`);
  }
  if (canClear.length) {
    advice.push(`Correct the packed ${fields.format(canClear)} or clear ${canClear.length === 1 ? "that field" : "those fields"} to use your shop defaults.`);
  }
  return advice.join(" ");
}

// One piece, using the saved listing and current shop defaults. This is guidance
// when the form opens. Checkout still checks the destination and actual order.
export default async function ListingDeliveryHint({ sellerId, userId, listing, review = false, sizeViewerId }: {
  sellerId: string;
  userId: string;
  listing?: PackedItem;
  review?: boolean;
  sizeViewerId?: string;
}) {
  const shop = await sellerOwnerShopSettingsState(sellerId, userId).catch((error) => {
    logServerError(error, { source: "listing_delivery_hint", level: "warning" });
    return null;
  });

  const sizes = sizeViewerId && listing && shop && reviewListingPackages(shop)
    && listingPackageAdvice(shop, listing).needsValue.some(field => field !== "weight") ? (
      <Suspense fallback={null}>
        <RecentPackageSizes actorId={userId} sellerId={sellerId} viewerId={sizeViewerId} />
      </Suspense>
    ) : null;

  let message: string;
  let needsAttention = true;
  let focusShipFrom = false;
  if (!shop) {
    message = "We couldn’t check delivery settings. Review them before publishing.";
  } else if (!sellerDeliveryReady(shop)) {
    const parcel = listingPackageAdvice(shop, listing);
    focusShipFrom = !!listing || parcel.complete;
    if (parcel.complete) {
      const summary = listing ? "Your saved package has all four measurements." : "Your shop defaults cover all four measurements.";
      message = `${summary} Complete your ship-from address for calculated shipping, set a flat rate, or allow local pickup.`;
    } else {
      const options = listing
        ? "To offer delivery, set a flat rate, allow local pickup, or add a ship-from address and packed measurements."
        : "Set a flat rate or allow local pickup. Live rates need a ship-from address.";
      message = `${options} ${packageGuidance(parcel)}`;
    }
  } else {
    // A fallback or pickup is enough for the ordinary editor. In an explicit
    // review the maker wants to know whether the package itself is complete.
    if (!review && (shop.allowLocalPickup || safeSellerShippingCents(shop.shippingFlatRateCents) !== null)) return sizes;
    if (review && !reviewListingPackages(shop)) {
      const flat = safeSellerShippingCents(shop.shippingFlatRateCents);
      needsAttention = false;
      if (flat === null) {
        const parcel = listingPackageAdvice(shop, listing);
        focusShipFrom = !!listing;
        message = parcel.complete
          ? "Your shop offers pickup. Add a ship-from address to offer calculated shipping."
          : `Your shop offers pickup. Live rates need a ship-from address. ${packageGuidance(parcel)}`;
      } else {
        message = flat === 0 ? "Your shop offers free shipping." : "Your shop uses a flat rate.";
      }
    } else {
      const parcel = listingPackageAdvice(shop, listing);
      if (!review && parcel.complete) return null;
      message = parcel.complete
        ? "The saved package has all four measurements, including any shop defaults. Rates depend on the destination."
        : packageGuidance(parcel);
      const missingOrigin = !checkoutShippingOrigin(shop);
      needsAttention = !parcel.complete || missingOrigin;
      focusShipFrom = !!listing && missingOrigin;
      if (missingOrigin) message += " Live rates also need a ship-from address in Shop settings.";
    }
  }

  // Keep the current editor mounted. No listing ID or unsaved field travels with this link.
  const settings = listing ? "/dashboard/seller?section=shipping&from=listing" : "/dashboard/seller?section=shipping";

  const notice = (
    <p role="status" className={needsAttention
      ? "rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
      : "px-1 text-sm text-neutral-700"}>
      {message}{" "}
      <Link className="underline" href={focusShipFrom ? `${settings}#ship-from` : settings}
        prefetch={false} target="_blank" rel="noopener noreferrer">
        Review shipping and pickup<span className="sr-only"> (opens in a new tab)</span>
      </Link>
    </p>
  );
  return sizes ? <>{notice}{sizes}</> : notice;
}
