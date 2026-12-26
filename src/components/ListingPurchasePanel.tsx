"use client";

import { useState, useCallback, useMemo, useEffect, useRef } from "react";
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
  // Phones: once the buy buttons scroll above the screen, a bar at the bottom
  // offers them again. Its buttons press the real ones, so sign-in, option
  // reminders and checkout all behave exactly as they do in the panel.
  const purchaseButtonsRef = useRef<HTMLDivElement | null>(null);
  // The buttons can mount after the first render (checkout state settles on
  // the client), so observe whichever element is current.
  const [purchaseButtonsElement, setPurchaseButtonsElement] = useState<HTMLDivElement | null>(null);
  const attachPurchaseButtons = useCallback((element: HTMLDivElement | null) => {
    purchaseButtonsRef.current = element;
    setPurchaseButtonsElement(element);
  }, []);
  const [buyBarVisible, setBuyBarVisible] = useState(false);
  useEffect(() => {
    const element = purchaseButtonsElement;
    if (!element) {
      setBuyBarVisible(false);
      return;
    }
    // A scroll check rather than an IntersectionObserver: the observer only
    // fires on crossing the screen edge, so a jump past the buttons (an
    // anchor link, a fast fling) could skip it entirely.
    let frame = 0;
    const update = () => {
      frame = 0;
      setBuyBarVisible(element.getBoundingClientRect().bottom < 0);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [purchaseButtonsElement]);
  const pressPurchaseButton = (action: "buy" | "cart") => {
    const wrapper = purchaseButtonsRef.current;
    const button = wrapper?.querySelector<HTMLButtonElement>(`[data-purchase-action="${action}"]`);
    if (!wrapper || !button) return;
    // A missing option is flagged beside the options, so bring them into view.
    if (!variantSelectionComplete) wrapper.scrollIntoView({ behavior: "smooth", block: "center" });
    button.click();
  };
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
        {/* This piece's own reviews. The maker's shop rating sits with the
            maker card below. The average always shows; under three reviews
            it is one star and the number, with the count right beside it. */}
        {ratingCount > 0 && (
          <a href="#reviews" className="group flex items-center gap-1.5 text-sm text-neutral-700">
            {ratingDisplay && ratingCount >= 3 ? (
              <>
                <span className="relative inline-block leading-none" role="img" aria-label={`${ratingDisplay} out of 5 stars`}>
                  <span className="text-neutral-300" aria-hidden="true">★★★★★</span>
                  <span
                    className="absolute inset-0 overflow-hidden text-amber-500"
                    style={{ width: `${Math.min(100, Math.max(0, (Math.round(Number(ratingDisplay) * 4) / 4 / 5) * 100))}%` }}
                    aria-hidden="true"
                  >
                    ★★★★★
                  </span>
                </span>
                <span className="font-medium">{ratingDisplay}</span>
                <span className="text-neutral-400" aria-hidden="true">·</span>
              </>
            ) : (
              <>
                <span className="text-amber-500" aria-hidden="true">★</span>
                {ratingDisplay && (
                  <>
                    <span className="font-medium">
                      {ratingDisplay}
                      <span className="sr-only"> out of 5 stars</span>
                    </span>
                    <span className="text-neutral-400" aria-hidden="true">·</span>
                  </>
                )}
              </>
            )}
            <span className="text-neutral-600 group-hover:underline">
              {ratingCount === 1 ? "1 review" : `${ratingCount} reviews`} of this piece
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
          viewerId={userId}
        />
      )}

      {/* Buy buttons. A click on one before every option is chosen flags the
          missing choice next to the options. Only the buttons count, not
          clicks inside the Buy now dialog, which renders in this wrapper. */}
      {canPurchase && (
        <div
          ref={attachPurchaseButtons}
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
                viewerId={userId}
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
                data-purchase-action="buy"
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
              viewerId={userId}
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

      {canPurchase && (newCheckoutEnabled || checkoutHeld) && (
        <div
          aria-hidden={!buyBarVisible}
          inert={!buyBarVisible}
          // A floating pill, never a bottom bar in Safari's eyes: iOS paints a
          // solid strip behind its toolbar for any pinned element that touches
          // the bottom edge and spans 90% of the width, even for one frame. So
          // it is 88% wide and rises a few pixels in place instead of sliding
          // up through the edge. Hidden means invisible, not just transparent.
          className={`fixed inset-x-[6vw] bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-40 rounded-[1.75rem] bg-white/90 p-2 shadow-[0_18px_40px_-20px_rgba(44,31,26,0.55)] ring-1 ring-stone-200/80 backdrop-blur-md transition-[translate,opacity,visibility] duration-300 ease-out motion-reduce:transition-none md:hidden ${
            buyBarVisible ? "visible translate-y-0 opacity-100" : "pointer-events-none invisible translate-y-2 opacity-0"
          }`}
        >
          <div className="flex gap-2">
            <button type="button" onClick={() => pressPurchaseButton("buy")} className="btn btn-primary min-h-[46px] flex-1">
              {checkoutHeld ? "Finish checkout" : "Buy now"}
            </button>
            {!checkoutHeld && (
              <button type="button" onClick={() => pressPurchaseButton("cart")} className="btn btn-secondary min-h-[46px] flex-1">
                Add to cart
              </button>
            )}
          </div>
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
