"use client";

import { useEffect, useState } from "react";
import { useUser } from "@clerk/nextjs";
import dynamic from "next/dynamic";
import { signUpPathForRedirect } from "@/lib/internalReturnUrl";
import { localAccountSignal } from "@/lib/localAccountState";
import { DEFAULT_CURRENCY } from "@/lib/money";

const BuyNowCheckoutModal = dynamic(() => import("./BuyNowCheckoutModal"), {
  ssr: false,
});

type Props = {
  listingId: string;
  listingTitle: string;
  listingImageUrl?: string;
  sellerName: string;
  sellerId: string;
  priceCents: number;
  currency?: string | null;
  quantity?: number;
  offersGiftWrapping?: boolean;
  giftWrappingPriceCents?: number | null;
  selectedVariantOptionIds?: string[];
  variantSelectionComplete?: boolean;
  autoOpen?: boolean;
  // Opened to finish a checkout the page saw. If it has ended, refresh instead.
  resumeOnly?: boolean;
  signedIn: boolean;
  viewerId: string;
  className?: string;
  children?: React.ReactNode;
};

export default function BuyNowButton({
  variantSelectionComplete = true,
  autoOpen = false,
  signedIn,
  viewerId,
  className = "",
  children,
  ...purchase
}: Props) {
  // A listing refresh must not swap options or prices in an open checkout.
  // The server still checks stock, options, signed rates and current prices.
  const [openSelection, setOpenSelection] = useState<typeof purchase | null>(null);
  const {
    currency = DEFAULT_CURRENCY,
    quantity = 1,
    offersGiftWrapping = false,
    giftWrappingPriceCents = null,
    ...piece
  } = openSelection ?? purchase;
  const [hasOpened, setHasOpened] = useState<AbortSignal | null>(null);
  const [reviewSelection, setReviewSelection] = useState(false);
  const { isSignedIn, user } = useUser();
  const viewerChanged = !!user?.id && user.id !== viewerId;
  // The server renders this control only for an authenticated account. Clerk
  // may still be hydrating, but that should not turn the first tap into a no-op.
  const signedInNow = isSignedIn ?? signedIn;

  useEffect(() => {
    if (!hasOpened) return;
    // Ordinarily retain a closed dialog for payment recovery. Never carry
    // that state, including a draft address, into the next account.
    const signal = hasOpened;
    function forgetCheckout() {
      setOpenSelection(null);
      setHasOpened(null);
    }
    if (signal.aborted) return forgetCheckout();
    signal.addEventListener("abort", forgetCheckout);
    return () => signal.removeEventListener("abort", forgetCheckout);
  }, [hasOpened]);

  useEffect(() => {
    if (!autoOpen || viewerChanged || !signedInNow) return;
    // Read and consume this visit's intent once, even if sign-in outlasted
    // an option. Keep choices and the anchor across refresh and Back.
    const url = new URL(window.location.href);
    const intents = url.searchParams.getAll("buy_now");
    if (intents[0] !== "1") return;
    url.searchParams.delete("buy_now");
    window.history.replaceState(null, "", url.href);

    const options = url.searchParams.getAll("variant_options");
    const requested = options[0]?.split(",") ?? [];
    const selected = purchase.selectedVariantOptionIds ?? [];
    if (!variantSelectionComplete || intents.length !== 1 || options.length > 1 ||
        requested.length !== selected.length || !selected.every(id => requested.includes(id))) {
      setReviewSelection(true);
      return;
    }
    setHasOpened(localAccountSignal());
    setOpenSelection(purchase);
  }, [autoOpen, viewerChanged, signedInNow, variantSelectionComplete, purchase]);

  if (viewerChanged) {
    return (
      <button type="button" className={className || "btn btn-primary"} onClick={() => window.location.reload()}>
        Reload to update account
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        data-purchase-action=""
        onClick={() => {
          // The listing panel flags the missing option next to the options.
          if (!variantSelectionComplete) return;
          if (!signedInNow) {
            window.location.href = signUpPathForRedirect(window.location.pathname + window.location.search);
            return;
          }
          setReviewSelection(false);
          setHasOpened(localAccountSignal());
          setOpenSelection(purchase);
        }}
        className={
          className ||
          "inline-flex min-h-11 items-center justify-center rounded bg-black px-4 py-2 text-sm text-white disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
        }
      >
        {children ?? "Buy now"}
      </button>

      {reviewSelection && (
        <p role="status" className="text-sm text-neutral-700">
          Your options changed during sign-in. Review your selection and price before continuing.
        </p>
      )}

      {hasOpened && (
        <BuyNowCheckoutModal
          {...piece}
          viewerId={viewerId}
          currency={currency}
          quantity={quantity}
          offersGiftWrapping={offersGiftWrapping}
          giftWrappingPriceCents={giftWrappingPriceCents}
          isOpen={openSelection !== null}
          onClose={() => setOpenSelection(null)}
          isSignedIn={signedInNow}
        />
      )}
    </>
  );
}
