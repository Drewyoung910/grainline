"use client";

import { useEffect, useRef, useState } from "react";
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
  className?: string;
  children?: React.ReactNode;
};

export default function BuyNowButton({
  variantSelectionComplete = true,
  autoOpen = false,
  signedIn,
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
  const openedFromRedirect = useRef(false);
  const { isSignedIn } = useUser();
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
    if (!autoOpen || openedFromRedirect.current || !signedInNow) return;
    if (!variantSelectionComplete) return;
    openedFromRedirect.current = true;
    setHasOpened(localAccountSignal());
    setOpenSelection(purchase);
  }, [autoOpen, signedInNow, variantSelectionComplete, purchase]);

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

      {hasOpened && (
        <BuyNowCheckoutModal
          {...piece}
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
