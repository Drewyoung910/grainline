"use client";

import { useState, useCallback, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import VariantSelector, { type VariantGroupForSelector } from "./VariantSelector";
import BuyNowButton from "./BuyNowButton";
import AddToCartButton from "./AddToCartButton";
import NotifyMeButton from "./NotifyMeButton";
import RollingAmount from "./RollingAmount";
import { Gift } from "./icons";
import { publicListingPath } from "@/lib/publicPaths";
import { signUpPathForRedirect } from "@/lib/internalReturnUrl";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { isListingVariantSelectionComplete } from "@/lib/listingVariantSelection";

function selectedOptionIdsFromIntent(groups: VariantGroupForSelector[], rawValue: string | null) {
  if (!rawValue) return [];
  const requested = new Set(rawValue.split(",").map((id) => id.trim()).filter(Boolean));
  const selected: string[] = [];
  for (const group of groups) {
    const option = group.options.find((opt) => requested.has(opt.id) && opt.inStock);
    if (option) selected.push(option.id);
  }
  return selected;
}

function priceForSelectedOptions(groups: VariantGroupForSelector[], basePriceCents: number, selectedOptionIds: string[]) {
  const selected = new Set(selectedOptionIds);
  const adjustment = groups.reduce((sum, group) => {
    const option = group.options.find((opt) => selected.has(opt.id));
    return sum + (option?.priceAdjustCents ?? 0);
  }, 0);
  return basePriceCents + adjustment;
}

export default function ListingPurchasePanel({
  basePriceCents,
  variantGroups,
  listingId,
  listingTitle,
  listingImageUrl,
  currency,
  sellerId,
  sellerName,
  userId,
  canBuy,
  sellerAcceptingNewOrders,
  isOwnListing,
  isOutOfStock,
  checkoutHeld,
  newCheckoutEnabled,
  checkoutDisabledMessage,
  canSubscribeForStockNotification,
  isNotified,
  listingType,
  stockQuantity,
  processingLabel,
  offersGiftWrapping,
  giftWrappingPriceCents,
  ratingDisplay,
  ratingCount,
}: {
  basePriceCents: number;
  variantGroups: VariantGroupForSelector[];
  listingId: string;
  listingTitle: string;
  listingImageUrl?: string;
  currency?: string | null;
  sellerId: string;
  sellerName: string;
  userId: string | null;
  canBuy: boolean;
  sellerAcceptingNewOrders: boolean;
  isOwnListing: boolean;
  isOutOfStock: boolean;
  // This buyer's own open Buy Now is what holds the last unit.
  checkoutHeld: boolean;
  // This is only an early UX signal. The checkout POST remains authoritative,
  // so a runtime gate change still stops a stale page from opening a session.
  newCheckoutEnabled: boolean;
  checkoutDisabledMessage: string;
  canSubscribeForStockNotification: boolean;
  isNotified: boolean;
  listingType: string;
  stockQuantity: number | null;
  processingLabel: string | null;
  offersGiftWrapping: boolean;
  giftWrappingPriceCents: number | null;
  ratingDisplay: string | null;
  ratingCount: number;
}) {
  const searchParams = useSearchParams();
  const hasVariants = variantGroups.length > 0;
  const intentSelectedOptionIds = useMemo(
    () => selectedOptionIdsFromIntent(variantGroups, searchParams.get("variant_options")),
    [searchParams, variantGroups],
  );
  const [selectedOptionIds, setSelectedOptionIds] = useState<string[]>(intentSelectedOptionIds);
  // Worked out from the current base price and options every render, so a
  // refreshed page with a new price shows it (and Buy now uses it).
  const totalPriceCents = useMemo(
    () => priceForSelectedOptions(variantGroups, basePriceCents, selectedOptionIds),
    [basePriceCents, selectedOptionIds, variantGroups],
  );
  // An open checkout already has its options; the dialog resumes it as it stands.
  const variantSelectionComplete = checkoutHeld || isListingVariantSelectionComplete(variantGroups, selectedOptionIds);
  const [blockedVariantAttempts, setBlockedVariantAttempts] = useState(0);
  const canPurchase = canBuy && sellerAcceptingNewOrders;
  const displayCurrency = currency ?? DEFAULT_CURRENCY;
  const selectedVariantLabels = useMemo(() => {
    const selected = new Set(selectedOptionIds);
    return variantGroups.flatMap((group) => {
      const option = group.options.find((opt) => selected.has(opt.id));
      return option ? [`${group.name}: ${option.label}`] : [];
    });
  }, [selectedOptionIds, variantGroups]);
  const listingPath = publicListingPath(listingId, listingTitle);
  const buyNowRedirectPath = useMemo(() => {
    const url = new URL(listingPath, "https://thegrainline.com");
    url.searchParams.set("buy_now", "1");
    if (selectedOptionIds.length > 0) {
      url.searchParams.set("variant_options", selectedOptionIds.join(","));
    }
    return `${url.pathname}${url.search}`;
  }, [listingPath, selectedOptionIds]);
  const shouldAutoOpenBuyNow = userId != null && searchParams.get("buy_now") === "1" && variantSelectionComplete;

  const handleSelectionChange = useCallback(
    (ids: string[]) => {
      setSelectedOptionIds(ids);
    },
    []
  );

  return (
    <div className="min-w-0 space-y-4 overflow-x-hidden">
      {/* Price + rating */}
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div className="min-w-0 text-3xl font-semibold">
          {/* Rolls to the new total when an option changes the price. */}
          <RollingAmount cents={totalPriceCents} currency={displayCurrency} />
          {/* Options change the price; they aren't a discount, so the base
              price is not crossed out like a sale. */}
          {hasVariants && variantSelectionComplete && totalPriceCents !== basePriceCents && (
            <span className="ml-2 text-sm font-normal text-neutral-500">
              with your options
            </span>
          )}
        </div>
        {ratingDisplay && ratingCount > 0 && (
          <a href="#reviews" className="flex items-center gap-1.5 group">
            <span className="text-sm text-neutral-700 group-hover:underline">
              {ratingDisplay} <span className="text-neutral-500">({ratingCount})</span>
            </span>
          </a>
        )}
      </div>

      {/* Variant selector */}
      {hasVariants && (
        <VariantSelector
          groups={variantGroups}
          basePriceCents={basePriceCents}
          currency={displayCurrency}
          onSelectionChange={handleSelectionChange}
          initialSelectedOptionIds={intentSelectedOptionIds}
          blockedAttemptCount={blockedVariantAttempts}
        />
      )}

      {/* Stock status */}
      {listingType === "IN_STOCK" ? (
        checkoutHeld ? (
          <div className="inline-flex items-center gap-1.5 bg-[#F7F5F0] border border-neutral-200 rounded-full px-3 py-1 text-sm font-medium text-neutral-700">
            Held for you in your checkout
          </div>
        ) : isOutOfStock ? (
          <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 rounded-full px-3 py-1 text-sm font-medium text-red-700">
            Out of Stock
          </div>
        ) : (
          <div className="inline-flex items-center gap-1.5 bg-green-50 border border-green-200 rounded-full px-3 py-1 text-sm font-medium text-green-700">
            {stockQuantity != null ? `In Stock · ${stockQuantity} available` : "In Stock"}
          </div>
        )
      ) : (
        <p className="text-sm text-neutral-700">
          Made to order{processingLabel ? ` · ${processingLabel}` : ""}
        </p>
      )}

      {listingType === "IN_STOCK" && processingLabel && (
        <p className="text-sm text-neutral-600">{processingLabel}</p>
      )}

      {/* Notify when back in stock */}
      {!isOwnListing && canSubscribeForStockNotification && !checkoutHeld && (
        <NotifyMeButton
          listingId={listingId}
          listingTitle={listingTitle}
          initialSubscribed={isNotified}
          signedIn={!!userId}
        />
      )}

      {/* Buy buttons. A click on one before every option is chosen flags the
          missing choice next to the options. Only the buttons count, not
          clicks inside the Buy now dialog, which renders in this wrapper. */}
      {canPurchase && (
        <div
          className="flex flex-col gap-2"
          onClickCapture={(event) => {
            if (variantSelectionComplete) return;
            if (!(event.target as Element).closest?.("[data-purchase-action]")) return;
            setBlockedVariantAttempts((count) => count + 1);
          }}
        >
          {!newCheckoutEnabled && !checkoutHeld && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {checkoutDisabledMessage} You can still save this piece in your cart.
            </p>
          )}
          {(newCheckoutEnabled || checkoutHeld) &&
            (userId ? (
              <BuyNowButton
                signedIn
                listingId={listingId}
                listingTitle={listingTitle}
                listingImageUrl={listingImageUrl}
                sellerName={sellerName}
                sellerId={sellerId}
                priceCents={totalPriceCents}
                currency={displayCurrency}
                offersGiftWrapping={offersGiftWrapping}
                giftWrappingPriceCents={giftWrappingPriceCents}
                selectedVariantOptionIds={selectedOptionIds}
                variantSelectionComplete={variantSelectionComplete}
                autoOpen={shouldAutoOpenBuyNow}
                resumeOnly={checkoutHeld}
                className="btn btn-primary w-full min-h-[50px] disabled:opacity-100"
              >
                {checkoutHeld ? "Finish your checkout" : "Buy now"}
              </BuyNowButton>
            ) : (
              <button
                type="button"
                data-purchase-action=""
                onClick={() => {
                  if (!variantSelectionComplete) return;
                  window.location.href = signUpPathForRedirect(buyNowRedirectPath);
                }}
                className="btn btn-primary w-full min-h-[50px]"
              >
                Buy now
              </button>
            ))}
          {!checkoutHeld && (
            <AddToCartButton
              listingId={listingId}
              listingTitle={listingTitle}
              signedIn={!!userId}
              selectedVariantOptionIds={selectedOptionIds}
              variantSelectionComplete={variantSelectionComplete}
              anonymousSnapshot={{
                title: listingTitle,
                sellerId,
                sellerName,
                priceCents: totalPriceCents,
                imageUrl: listingImageUrl ?? null,
                variantLabels: selectedVariantLabels,
                listingType,
                currency: displayCurrency,
                maxQuantity:
                  listingType === "MADE_TO_ORDER" ? 1 : stockQuantity,
                offersGiftWrapping,
                giftWrappingPriceCents,
              }}
              className="btn btn-secondary w-full min-h-[50px]"
            />
          )}
        </div>
      )}

      {/* Gift wrapping */}
      {offersGiftWrapping && canPurchase && (
        <p className="text-xs text-neutral-500 flex items-center gap-1">
          <Gift size={13} className="text-neutral-500" /> Gift wrapping available
          {giftWrappingPriceCents
            ? ` · ${formatCurrencyCents(giftWrappingPriceCents, displayCurrency)}`
            : ""}
        </p>
      )}
    </div>
  );
}
