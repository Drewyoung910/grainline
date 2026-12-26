"use client";

import { useEffect, useRef, useState } from "react";
import { useUser } from "@clerk/nextjs";
import dynamic from "next/dynamic";
import { signUpPathForRedirect } from "@/lib/internalReturnUrl";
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
  viewerId: string;
  signedIn: boolean;
  className?: string;
  children?: React.ReactNode;
};

export default function BuyNowButton(props: Props) {
  const { user, isSignedIn } = useUser();
  // Use the server identity during hydration only. A different account needs
  // its own listing permissions and reservation before it can start checkout.
  const signedInNow = isSignedIn ?? props.signedIn;
  if (user && user.id !== props.viewerId) {
    return (
      <button type="button" data-purchase-action="buy" className={props.className} onClick={() => window.location.reload()}>
        Reload to buy with this account
      </button>
    );
  }
  return (
    <BuyNowForViewer
      key={JSON.stringify([props.viewerId, props.listingId, signedInNow])}
      {...props}
      signedIn={signedInNow}
    />
  );
}

function BuyNowForViewer({
  viewerId,
  listingId,
  listingTitle,
  listingImageUrl,
  sellerName,
  sellerId,
  priceCents,
  currency = DEFAULT_CURRENCY,
  quantity = 1,
  offersGiftWrapping = false,
  giftWrappingPriceCents = null,
  selectedVariantOptionIds = [],
  variantSelectionComplete = true,
  autoOpen = false,
  resumeOnly = false,
  signedIn: signedInNow,
  className = "",
  children,
}: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const openedFromRedirect = useRef(false);
  useEffect(() => {
    if (!autoOpen || openedFromRedirect.current || !signedInNow) return;
    if (!variantSelectionComplete) return;
    openedFromRedirect.current = true;
    setHasOpened(true);
    setIsOpen(true);
  }, [autoOpen, signedInNow, variantSelectionComplete]);

  return (
    <>
      <button
        type="button"
        data-purchase-action="buy"
        onClick={() => {
          // The listing panel flags the missing option next to the options.
          if (!variantSelectionComplete) return;
          if (!signedInNow) {
            window.location.href = signUpPathForRedirect(window.location.pathname + window.location.search);
            return;
          }
          setHasOpened(true);
          setIsOpen(true);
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
          viewerId={viewerId}
          listingId={listingId}
          listingTitle={listingTitle}
          listingImageUrl={listingImageUrl}
          sellerName={sellerName}
          sellerId={sellerId}
          priceCents={priceCents}
          currency={currency}
          quantity={quantity}
          offersGiftWrapping={offersGiftWrapping}
          giftWrappingPriceCents={giftWrappingPriceCents}
          selectedVariantOptionIds={selectedVariantOptionIds}
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          isSignedIn={signedInNow}
          resumeOnly={resumeOnly}
        />
      )}
    </>
  );
}
