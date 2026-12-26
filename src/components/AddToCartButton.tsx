"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { addAnonymousCartItem, type AnonymousCartSnapshot } from "@/lib/anonymousCart";
import { checkoutViewerHeaders } from "@/lib/checkoutRequest";
import { notifyCartUpdated } from "@/lib/cartEvents";
import { publicListingPath } from "@/lib/publicPaths";
import { signInPathForRedirect } from "@/lib/internalReturnUrl";
import { flyToCart } from "@/lib/flyToCart";

export default function AddToCartButton({
  listingId,
  listingTitle,
  viewerId,
  className = "",
  redirectToCart = false,
  selectedVariantOptionIds = [],
  variantSelectionComplete = true,
  anonymousSnapshot,
}: {
  listingId: string;
  listingTitle: string;
  viewerId: string | null;
  className?: string;
  redirectToCart?: boolean;
  selectedVariantOptionIds?: string[];
  variantSelectionComplete?: boolean;
  anonymousSnapshot?: AnonymousCartSnapshot;
}) {
  const [loading, setLoading] = React.useState(false);
  const loadingRef = React.useRef(false);
  // Briefly confirms a successful add with a drawn check, then returns to
  // the normal label. Bumped on each add so the check redraws every time.
  const [addedCount, setAddedCount] = React.useState(0);
  const [showAdded, setShowAdded] = React.useState(false);
  const addedTimerRef = React.useRef<number | null>(null);
  React.useEffect(() => () => {
    if (addedTimerRef.current !== null) window.clearTimeout(addedTimerRef.current);
  }, []);
  const confirmAdded = () => {
    flyToCart();
    setAddedCount((count) => count + 1);
    setShowAdded(true);
    if (addedTimerRef.current !== null) window.clearTimeout(addedTimerRef.current);
    addedTimerRef.current = window.setTimeout(() => {
      setShowAdded(false);
      addedTimerRef.current = null;
    }, 1800);
  };
  const router = useRouter();
  // The toast shows straight away: under the header on phones, at the
  // bottom edge from 640px.
  const showAddedToast = () => {
    toast("Added to your cart", "success", { action: { label: "View cart", onClick: () => router.push("/cart") } });
  };
  const { toast } = useToast();
  const listingPath = publicListingPath(listingId, listingTitle);

  async function add() {
    if (loadingRef.current) return;
    // The listing panel flags the missing option next to the options.
    if (!variantSelectionComplete) return;
    if (!viewerId) {
      if (!anonymousSnapshot) {
        router.push(signInPathForRedirect(listingPath));
        return;
      }
      const result = addAnonymousCartItem({
        listingId,
        quantity: 1,
        selectedVariantOptionIds,
        snapshot: anonymousSnapshot,
      });
      if (!result.ok) {
        router.push(signInPathForRedirect(listingPath));
        return;
      }
      if (result.unchanged) {
        toast("Your cart already holds every one that's in stock.", "info");
        return;
      }
      notifyCartUpdated();
      if (redirectToCart) {
        router.push("/cart");
      } else {
        confirmAdded();
        showAddedToast();
      }
      return;
    }

    try {
      loadingRef.current = true;
      setLoading(true);
      const res = await fetch("/api/cart/add", {
        method: "POST",
        redirect: "error",
        headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
        body: JSON.stringify({
          listingId,
          quantity: 1,
          selectedVariantOptionIds,
        }),
      });
      if (res.status === 401) {
        // Signed out since the page loaded: sign in and come back to this piece.
        router.push(signInPathForRedirect(listingPath));
        return;
      }
      const text = await res.text();
      let data: { ok?: boolean; error?: string; code?: string; raw?: string } = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      if (res.status === 409 && data.code === "CUSTOM_OPTION_IN_CART") {
        toast("Remove the other option from your cart before switching.", "info", {
          action: { label: "View cart", onClick: () => router.push("/cart") },
        });
        return;
      }
      if (!res.ok || data?.ok !== true) throw new Error(data?.error || "Check your cart before trying again.");
      notifyCartUpdated();
      if (redirectToCart) {
        router.push("/cart");
      } else {
        confirmAdded();
        showAddedToast();
      }
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }

  return (
    <button
      type="button"
      data-purchase-action="cart"
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      onClick={add}
      className={className || "rounded border px-3 py-1.5 text-sm"}
    >
      {loading ? (
        "Adding…"
      ) : showAdded ? (
        <span key={addedCount} className="inline-flex items-center justify-center gap-2">
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="check-draw h-[18px] w-[18px]"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 12.5l4.5 4.5L19 7.5" pathLength={1} />
          </svg>
          Added
        </span>
      ) : (
        "Add to cart"
      )}
    </button>
  );
}
