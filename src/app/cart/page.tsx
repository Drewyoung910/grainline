// src/app/cart/page.tsx
"use client";

import { isCheckoutFormReply, isCheckoutSessionId } from "@/lib/checkoutSessionHandle";
import * as React from "react";
import { Suspense } from "react";
import { flushSync } from "react-dom";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import CheckoutAddressSummary, { PickupSummary } from "@/components/CheckoutAddressSummary";
import CheckoutSteps from "@/components/CheckoutSteps";
import { useUser } from "@clerk/nextjs";
import { checkoutSignal, checkoutViewerHeaders } from "@/lib/checkoutRequest";
import GiftNoteSection from "@/components/GiftNoteSection";
import ShippingAddressForm from "@/components/ShippingAddressForm";
import ShippingRateSelector from "@/components/ShippingRateSelector";
import type { ShippingAddress, SelectedShippingRate } from "@/types/checkout";
import {
  anonymousCartLineKey,
  anonymousLineStock,
  canRestoreAnonymousCartItem,
  clearAnonymousCart,
  readAnonymousCartItems,
  tryReadAnonymousCartItems,
  updateAnonymousCartItem,
  writeAnonymousCartItems,
  type AnonymousCartItem,
} from "@/lib/anonymousCart";
import {
  clearCartGiftNotes,
  clearCartSessionStorage,
  restoreCartGifts,
  saveCartGifts,
} from "@/lib/cartSessionStorage";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "@/lib/localAccountState";
import {
  addAnonymousCartItemWithStockFallback,
  mergeAnonymousCartItemsToAccount,
  remainingGuestLines,
  sameGuestChoice,
} from "@/lib/anonymousCartMerge";
import { notifyCartUpdated } from "@/lib/cartEvents";
import { signInPathForRedirect } from "@/lib/internalReturnUrl";
import { publicListingPath } from "@/lib/publicPaths";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import {
  cartResumeGroup,
  heldCheckoutFromResume,
  type HeldCheckout,
} from "@/lib/cartCheckoutHold";
import {
  canOfferGiftWrapping,
  effectiveCartGiftSelection,
  type CartGiftSelection,
} from "@/lib/cartGiftSelection";
import { ChevronRight, ShoppingBag } from "@/components/icons";
import RollingAmount from "@/components/RollingAmount";
import RollingNumber from "@/components/RollingNumber";
import { useToast } from "@/components/Toast";
import { useQuantitySteps } from "@/lib/useQuantitySteps";

// Keep Stripe.js out of ordinary browsing and cart-prefetch traffic. The
// payment integration is fetched only after the buyer reaches payment.
const EmbeddedCheckoutPanel = dynamic(
  () => import("@/components/EmbeddedCheckoutPanel"),
  {
    ssr: false,
    loading: () => (
      <div className="rounded-md border border-neutral-200 bg-[#F7F5F0] p-4 text-sm text-neutral-600">
        Loading secure checkout...
      </div>
    ),
  },
);

const QUANTITY_STEP_CLASS =
  "inline-flex size-9 touch-manipulation items-center justify-center text-base text-neutral-700 transition-colors hover:bg-[#EFEAE0] aria-disabled:cursor-not-allowed aria-disabled:text-neutral-300 aria-disabled:hover:bg-transparent [@media(pointer:coarse)]:size-11";

// One place for the total and the next step, on every step that has them.
const ORDER_SUMMARY_CLASS =
  "h-fit space-y-4 rounded-2xl bg-[#EFEAE0] p-5 lg:w-72 lg:shrink-0";

function CartLoadingSkeleton() {
  return (
    <main
      className="mx-auto max-w-4xl space-y-6 p-4 pb-10 sm:p-8 sm:pb-12"
      aria-busy="true"
      aria-label="Loading cart"
    >
      <div className="h-8 w-28 animate-pulse rounded-md bg-[#EFEAE0]" />

      {/* Mirrors the Cart / Address / Shipping / Payment progress pill. */}
      <div className="h-10 w-full max-w-md animate-pulse rounded-xl bg-[#EFEAE0]" />

      <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
      <section className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-4 border-b border-neutral-200/70 pb-3">
          <div className="h-4 w-36 animate-pulse rounded bg-[#EFEAE0]" />
          <div className="h-4 w-24 animate-pulse rounded bg-[#EFEAE0]" />
        </div>

        <ul className="divide-y divide-neutral-200/60">
          {[0, 1].map((item) => (
            <li key={item} className="flex gap-4 py-4">
              <div className="size-20 shrink-0 animate-pulse rounded-xl bg-[#EFEAE0] sm:size-24" />
              <div className="min-w-0 flex-1 space-y-2">
                <div
                  className={`h-4 animate-pulse rounded bg-[#EFEAE0] ${item === 0 ? "w-3/4" : "w-2/3"}`}
                />
                <div className="h-3 w-28 animate-pulse rounded bg-[#EFEAE0]" />
                <div className="flex items-center gap-2 pt-1">
                  <div className="h-7 w-20 animate-pulse rounded-md bg-[#EFEAE0]" />
                  <div className="h-7 w-16 animate-pulse rounded-md bg-[#EFEAE0]" />
                </div>
              </div>
              <div className="h-4 w-16 shrink-0 animate-pulse rounded bg-[#EFEAE0]" />
            </li>
          ))}
        </ul>

        <div className="space-y-2 border-t border-neutral-200/60 py-4">
          <div className="h-4 w-24 animate-pulse rounded bg-[#EFEAE0]" />
          <div className="h-3 w-52 max-w-full animate-pulse rounded bg-[#EFEAE0]" />
        </div>
      </section>

      <div className={ORDER_SUMMARY_CLASS}>
        <div className="h-4 w-28 animate-pulse rounded bg-[#E3DCCB]" />
        <div className="h-5 w-full animate-pulse rounded bg-[#E3DCCB]" />
        <div className="h-11 w-full animate-pulse rounded-full bg-[#E3DCCB]" />
      </div>
      </div>
    </main>
  );
}

function CartEmptyState({
  children,
  title = "Your cart is empty",
  description = "Pieces you add to your cart will appear here.",
}: {
  children: React.ReactNode;
  title?: string;
  description?: string;
}) {
  return (
    <main className="mx-auto max-w-2xl p-4 sm:p-8">
      <h1 className="font-display text-2xl font-semibold mb-6">Your cart</h1>
      <div className="p-10 text-center">
        <div className="float-gently mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#EFEAE0] text-[#2C1F1A]">
          <ShoppingBag size={28} />
        </div>
        <h2 className="text-lg font-medium text-neutral-900 mb-2">{title}</h2>
        <p className="text-sm text-neutral-500 max-w-sm mx-auto mb-6">
          {description}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          {children}
        </div>
      </div>
    </main>
  );
}

export default function CartPageWrapper() {
  // A new account gets a fresh checkout, including request refs, held
  // payments, child form drafts and the initial cart load.
  const { isLoaded, user } = useUser();
  const viewerId = user?.id ?? null;
  const [accountRevision, resetCart] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    window.addEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, resetCart);
    return () => window.removeEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, resetCart);
  }, []);
  return (
    <Suspense fallback={<CartLoadingSkeleton />}>
      {isLoaded ? <CartPage key={`${accountRevision}:${viewerId ?? ""}`} viewerId={viewerId} /> : <CartLoadingSkeleton />}
    </Suspense>
  );
}

type CartItem = {
  id: string;
  quantity: number;
  priceCents: number;
  priceVersion: number;
  livePriceCents?: number;
  livePriceVersion?: number;
  priceChanged?: boolean;
  variantUnavailable?: boolean;
  stockExceeded?: boolean;
  // A cached quantity cap can outlive the request that set the sign-in prompt.
  fromSnapshot?: true;
  sharedStock?: { available: number; inCart: number } | null;
  variantLabels?: string[];
  // Used to put a removed line back exactly as it was (Undo).
  selectedVariantOptionIds?: string[];
  listing: {
    id: string;
    title: string;
    sellerId: string;
    currency?: string;
    listingType?: string;
    processingLabel?: string | null;
    maxQuantity?: number;
    status?: string;
    sellerName?: string;
    sellerVacationMode?: boolean;
    sellerUnavailable?: boolean;
    photos?: { url: string }[];
    offersGiftWrapping?: boolean;
    giftWrappingPriceCents?: number | null;
  };
};

function cartStockMessage({ listing, quantity, sharedStock, fromSnapshot }: CartItem) {
  if (listing.listingType === "MADE_TO_ORDER") {
    return quantity > 1
      ? "Reduce the quantity to one for this made-to-order piece."
      : "Remove the extra option to keep one selection for this custom piece.";
  }
  if (fromSnapshot) {
    if ((sharedStock?.available ?? listing.maxQuantity) === 0) return "This piece may be out of stock.";
    return sharedStock
      ? `Try ${sharedStock.available} across all options (${sharedStock.inCart} in your cart).`
      : `There may be fewer than ${quantity} available.`;
  }
  if ((sharedStock?.available ?? listing.maxQuantity) === 0) {
    return "None available right now";
  }
  if (sharedStock) {
    return `Only ${sharedStock.available} available across your options of this piece (${sharedStock.inCart} in your cart)`;
  }
  return listing.maxQuantity
    ? `Only ${listing.maxQuantity} currently available`
    : "Check the available quantity";
}

type Group = {
  sellerId: string;
  sellerName: string;
  currency: string;
  items: CartItem[];
  subtotalCents: number;
};

type CheckoutStep = "review" | "address" | "shipping" | "payment";

type CheckoutAvailability = {
  newCheckoutEnabled?: boolean;
  disabledMessage?: string;
};

type ClientSecretEntry = {
  pickup?: boolean;
  sellerId: string;
  sellerName: string;
  secret: string;
  sessionId: string;
};

function newCheckoutGroupId() {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    const nibble = char === "x" ? value : (value & 0x3) | 0x8;
    return nibble.toString(16);
  });
}

function cartItemsFromAnonymous(items: AnonymousCartItem[]): CartItem[] {
  return items.map((item) => {
    const { maxQuantity, sharedStock } = anonymousLineStock(items, item);
    return {
      id: item.lineKey,
      quantity: item.quantity,
      priceCents: item.snapshot.priceCents,
      livePriceCents: item.snapshot.priceCents,
      livePriceVersion: 1,
      priceVersion: 1,
      priceChanged: false,
      variantUnavailable: false,
      stockExceeded: item.quantity > maxQuantity,
      fromSnapshot: true,
      sharedStock,
      variantLabels: item.snapshot.variantLabels ?? [],
      selectedVariantOptionIds: item.selectedVariantOptionIds,
      listing: {
        id: item.listingId,
        title: item.snapshot.title,
        sellerId: item.snapshot.sellerId,
        currency: item.snapshot.currency ?? DEFAULT_CURRENCY,
        listingType: item.snapshot.listingType ?? undefined,
        maxQuantity,
        status: "ACTIVE",
        sellerName: item.snapshot.sellerName,
        sellerVacationMode: false,
        sellerUnavailable: false,
        photos: item.snapshot.imageUrl ? [{ url: item.snapshot.imageUrl }] : [],
        offersGiftWrapping: canOfferGiftWrapping(item.snapshot),
        giftWrappingPriceCents: item.snapshot.giftWrappingPriceCents ?? null,
      },
    };
  });
}

async function mergeAnonymousCartIntoAccount(
  viewerId: string | null,
  items: AnonymousCartItem[],
  isStale: () => boolean,
): Promise<{
  adjusted: boolean;
  mergedCount: number;
  rejectedCount: number;
  retryableFailure: boolean;
  remainingItems: AnonymousCartItem[];
  errors: string[];
}> {
  let adjusted = false;
  const result = await mergeAnonymousCartItemsToAccount(items, async (item) => {
    // A reply can arrive after unmount. Persist the uncertainty before sending,
    // without saving an account identifier or overwriting a newer guest choice.
    if (isStale()) throw new Error("Cart changed during restore.");
    const current = readAnonymousCartItems();
    const copy = current.find(row => sameGuestChoice(row, item));
    if (!copy || copy.restorePending !== item.restorePending) {
      return { ok: false, status: 409, error: "Your saved cart changed. Check it again." };
    }
    if (!copy.restorePending) {
      copy.restorePending = true;
      if (!writeAnonymousCartItems(current)) {
        return { ok: false, status: 503, error: "We couldn't update the saved cart on this device." };
      }
    }
    const add = async (quantity: number) => {
      if (isStale()) throw new Error("Cart changed during restore.");
      const res = await fetch("/api/cart/add", {
        method: "POST",
        redirect: "error",
        headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
        body: JSON.stringify({ restore: {
          listingId: item.listingId,
          quantity,
          selectedVariantOptionIds: item.selectedVariantOptionIds,
        } }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok !== true) throw new Error("Cannot verify cart restore.");
      if (res.ok && (quantity !== item.quantity || (data.keptAccountQuantity && data.item?.quantity !== item.quantity))) adjusted = true;
      return {
        res,
        error: typeof data?.error === "string" ? data.error : undefined,
        addable: typeof data?.addable === "number" ? data.addable : null,
        inCart: typeof data?.inCart === "number" ? data.inCart : 0,
        lineInCart: typeof data?.lineInCart === "number" ? data.lineInCart : 0,
      };
    };
    return addAnonymousCartItemWithStockFallback(item, async (quantity) => {
      // A smaller quantity is a new request. While the first one waited,
      // another tab could have discarded or replaced this pending choice.
      if (quantity !== item.quantity && !readAnonymousCartItems().some(
        row => row.restorePending && sameGuestChoice(row, item),
      )) {
        return {
          ok: false, status: 409, error: "Your saved cart changed. Check it again.",
          addable: null, inCart: 0, lineInCart: 0,
        };
      }
      const attempt = await add(quantity);
      return {
        ok: attempt.res.ok,
        status: attempt.res.status,
        error: attempt.error,
        addable: attempt.addable,
        inCart: attempt.inCart,
        lineInCart: attempt.lineInCart,
      };
    });
  });

  if (!isStale()) {
    const current = readAnonymousCartItems();
    const remaining = remainingGuestLines(items, result.remainingItems, current);
    if (remaining.length !== current.length) {
      const saved = remaining.length ? writeAnonymousCartItems(remaining) : clearAnonymousCart();
      if (!saved) {
        result.retryableFailure = true;
        result.errors.push("We couldn't clear restored items from this browser.");
      }
    }
  }
  return { ...result, adjusted };
}

type CheckoutRollbackResult = {
  ok: boolean;
  openSessionIds: string[];
  retrySessionIds: string[];
  completedSessionIds: string[];
  processingSessionIds: string[];
};

type ResumeCheckoutResult =
  | "held"
  | "resumed"
  | "processing"
  | "absent"
  | "cleanup"
  | "failed"
  | "aborted";

async function rollbackCheckoutSessions(
  sessionIds: readonly string[],
  viewerId: string | null,
): Promise<CheckoutRollbackResult> {
  const uniqueSessionIds = [...new Set(sessionIds.filter(Boolean))];
  if (uniqueSessionIds.length === 0) {
    return {
      ok: true,
      openSessionIds: [],
      retrySessionIds: [],
      completedSessionIds: [],
      processingSessionIds: [],
    };
  }
  const openSessionIds = new Set<string>();
  const retrySessionIds = new Set<string>();
  const completedSessionIds = new Set<string>();
  const processingSessionIds = new Set<string>();
  let allRestored = true;

  // The server deliberately caps each rollback request at 20 sessions. A cart
  // can span more sellers than that, so preserve the bound without stranding
  // the entire checkout behind a request the route will always reject.
  for (let offset = 0; offset < uniqueSessionIds.length; offset += 20) {
    const batchSessionIds = uniqueSessionIds.slice(offset, offset + 20);
    let result: { results?: unknown } | null = null;
    try {
      const response = await fetch("/api/cart/checkout/rollback", {
        method: "POST",
        keepalive: true,
        // A different signed-in buyer cannot confirm that this checkout ended.
        headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
        body: JSON.stringify({ sessionIds: batchSessionIds }),
      });
      if (response.ok) result = await response.json().catch(() => null);
    } catch {
      // Best effort; the Stripe expiration webhook is still a fallback.
    }
    if (!Array.isArray(result?.results)) {
      allRestored = false;
      for (const sessionId of batchSessionIds) retrySessionIds.add(sessionId);
      continue;
    }

    const requestedIds = new Set(batchSessionIds);
    const resultsBySessionId = new Map<
      string,
      Array<{ status?: unknown; reason?: unknown }>
    >();
    for (const entry of result.results as unknown[]) {
      if (!entry || typeof entry !== "object") continue;
      const candidate = entry as {
        sessionId?: unknown;
        status?: unknown;
        reason?: unknown;
      };
      if (
        typeof candidate.sessionId !== "string" ||
        !requestedIds.has(candidate.sessionId)
      )
        continue;
      const entries = resultsBySessionId.get(candidate.sessionId) ?? [];
      entries.push({ status: candidate.status, reason: candidate.reason });
      resultsBySessionId.set(candidate.sessionId, entries);
    }

    for (const sessionId of batchSessionIds) {
      const entries = resultsBySessionId.get(sessionId) ?? [];
      if (entries.length !== 1) {
        allRestored = false;
        retrySessionIds.add(sessionId);
        continue;
      }
      const [candidate] = entries;
      if (candidate.status === "restored") continue;
      allRestored = false;
      if (candidate.status !== "failed") {
        retrySessionIds.add(sessionId);
        continue;
      }
      if (candidate.reason === "expire_failed") {
        // The expire request can time out after succeeding or race payment.
        // Without a fresh server-side read, the old secret is not proved payable.
        retrySessionIds.add(sessionId);
      } else if (candidate.reason === "already_paid") {
        completedSessionIds.add(sessionId);
      } else if (candidate.reason === "already_completed") {
        // A complete-but-unpaid Session can still settle asynchronously. It
        // is no longer payable, but it is not a receipt until Stripe says paid.
        processingSessionIds.add(sessionId);
      } else if (
        candidate.reason !== "not_found" &&
        candidate.reason !== "not_restorable"
      ) {
        // Retrieval, stock restoration, and unknown failures need another
        // server-side attempt, but are not known-payable checkout sessions.
        retrySessionIds.add(sessionId);
      }
    }
  }
  return {
    ok: allRestored,
    openSessionIds: [...openSessionIds],
    retrySessionIds: [...retrySessionIds],
    completedSessionIds: [...completedSessionIds],
    processingSessionIds: [...processingSessionIds],
  };
}

type RestoreFailure = { message: string; retry: AnonymousCartItem[]; review?: boolean };
type CartError = string | RestoreFailure | { message: string; viewOrders: true };
type CartReadFailure = "access" | "temporary" | "background";

// The toast lives in the layout. On a client-side return to Cart, route its
// action to the current review screen and wait for any earlier writes before
// reading the cart. Only client effects and click handlers touch these.
type RemovedGuestLine = { item: AnonymousCartItem; index: number } | null;
let mountedCart: {
  viewerId: string | null;
  channel: React.RefObject<BroadcastChannel | null>;
  restore: (item: CartItem, guest: RemovedGuestLine) => Promise<"refused" | void>;
} | null = null;
let checkoutRevision = 0;
const pendingRestores = new Set<{ viewerId: string | null; done: Promise<void> }>();

function stillGuest() {
  const clerk = (window as Window & { Clerk?: { loaded: boolean; user?: unknown } }).Clerk;
  return clerk?.loaded && clerk.user === null;
}

function CartPage({ viewerId }: { viewerId: string | null }) {
  const searchParams = useSearchParams();
  const router = useRouter();

  const [items, setItems] = React.useState<CartItem[]>([]);
  const { toast, dismiss } = useToast();
  // The full skeleton is for the first load only. Later reloads (quantity
  // changes, price refreshes) keep the cart on screen so totals can roll to
  // their new values instead of the whole page flashing.
  const [hasLoadedCart, setHasLoadedCart] = React.useState(false);
  // Rows fade out briefly before a removal is sent.
  // Accepting updated prices posts one line at a time; while it runs, the
  // other cart controls (and a second click) wait.
  const [acceptingPrices, setAcceptingPrices] = React.useState(false);
  const acceptingPricesRef = React.useRef(false);
  const [removingIds, setRemovingIds] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Lines whose quantity change is still being saved, mapped to the value
  // picked, so the select shows it instead of snapping back meanwhile.
  const [pendingQuantities, setPendingQuantities] = React.useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const loadRequestRef = React.useRef(0);
  const { drafts: stepDrafts, step: stepQuantity } = useQuantitySteps(
    (itemId, quantity, expected) => setQuantity(itemId, quantity, expected),
  );
  const [loading, setLoading] = React.useState(true);
  const [cartError, setCartError] = React.useState<string | RestoreFailure | null>(null);
  const [orderReminder, setOrderReminder] = React.useState<string | null>(null);
  // This cart remounts on account changes. A background read must not lose
  // the remaining retry choices or broaden them to the entire browser cart.
  const pendingRestoreRef = React.useRef<RestoreFailure | null>(null);
  // Set when the cart itself could not be read, so an empty list means
  // "unknown" rather than "your cart is empty".
  const [cartReadFailure, setCartReadFailure] = React.useState<CartReadFailure | null>(null);
  const [needsSignIn, setNeedsSignIn] = React.useState(false);
  const [newCheckoutEnabled, setNewCheckoutEnabled] = React.useState<
    boolean | null
  >(null);
  const [checkoutDisabledMessage, setCheckoutDisabledMessage] = React.useState<
    string | null
  >(null);

  // A checkout this buyer left open, which still holds their pieces. Looked up
  // before the first paint so a held piece never flashes as out of stock.
  const [accountHold, setHeldCheckout] = React.useState<HeldCheckout | null>(null);
  const heldCheckout = needsSignIn ? null : accountHold;
  const [checkingHeldCheckout, setCheckingHeldCheckout] = React.useState(
    () => searchParams.get("step") !== "payment",
  );
  const [cancellingHeldCheckout, setCancellingHeldCheckout] =
    React.useState(false);

  // per-seller gift state
  const [giftBySeller, setGiftBySeller] = React.useState<
    Record<string, CartGiftSelection>
  >({});
  const giftDrafts = React.useRef(giftBySeller);
  React.useEffect(() => {
    const restored = restoreCartGifts(viewerId);
    giftDrafts.current = restored;
    setGiftBySeller(restored);
  }, [viewerId]);

  // Checkout step state
  const [step, setStep] = React.useState<CheckoutStep>("review");
  const [oneTimeAddress, setOneTimeAddress] = React.useState(false);
  const [shippingAddress, setShippingAddress] =
    React.useState<ShippingAddress | null>(null);

  // Requote only the affected shop after a server refusal.
  const [quoteRevisions, setQuoteRevisions] = React.useState<Record<string, number>>({});
  const [rateReview, setRateReview] = React.useState<{
    sellerIds: string[];
    message: string;
    cartMessage?: string;
  } | null>(null);
  // Cart restoration and payment recovery can finish in either order.
  // Neither a failed attempt nor an error reset settles a prior payment.
  // A confirmed receipt takes over this page. Only an opened payment form
  // can retire the reminder while the same buyer stays in this cart.
  function setError(next: CartError | null, source?: "cart" | "access" | "opened") {
    if (next && typeof next === "object" && "viewOrders" in next) {
      setOrderReminder(next.message);
      return;
    }
    // A parallel cart read may already have returned an access refusal.
    if (source === "opened") setOrderReminder(null);
    else setCartError(next);
  }
  const reviewingSavedItems = typeof cartError === "object" && !!cartError?.review;
  // Hide the warning until this viewer can read the cart again. A different
  // account gets a fresh CartPage, and stale lookups cannot set a reminder.
  const reminder = !viewerId || needsSignIn || cartReadFailure === "access" ? null : orderReminder;
  // Return to cart and Undo can clear a message without confirming the rows.
  const retryableRead = cartReadFailure === "temporary" || cartReadFailure === "background";
  const retryRead = step === "review" && items.length > 0 && !loading && !needsSignIn
    && !heldCheckout && retryableRead;
  const error = cartError ?? (step === "shipping" ? rateReview?.message
    : retryRead ? "We couldn’t refresh your cart." : null);
  // Shipping rate selection per seller
  const [selectedRates, setSelectedRates] = React.useState<
    Record<string, SelectedShippingRate>
  >({});

  // Embedded checkout state
  const [clientSecrets, setClientSecrets] = React.useState<ClientSecretEntry[]>(
    [],
  );
  const [currentPaymentIndex, setCurrentPaymentIndex] = React.useState(0);
  const [completedSessionIds, setCompletedSessionIds] = React.useState<
    Set<string>
  >(() => new Set());
  const [creatingSession, setCreatingSession] = React.useState(false);
  const creatingSessionRef = React.useRef(false);
  // Bumped when checkout starts and whenever the buyer goes back to change
  // the address or rates, so a checkout still being prepared for the old
  // details is cancelled instead of opening payment.
  const checkoutAttemptRef = React.useRef(0);
  // Checkout requests outlive a click. Leaving the cart aborts them and voids
  // a session-creation attempt, so a late answer can't install payment
  // sessions or navigate after the buyer has gone elsewhere.
  const routeAbortRef = React.useRef<AbortController | null>(null);
  const routeActiveRef = React.useRef(false);
  React.useEffect(() => {
    const controller = new AbortController();
    routeAbortRef.current = controller;
    routeActiveRef.current = true;
    return () => {
      routeActiveRef.current = false;
      controller.abort();
      loadRequestRef.current += 1;
      checkoutAttemptRef.current += 1;
      resumeGenerationRef.current += 1;
    };
  }, []);
  const routeSignal = () => routeAbortRef.current?.signal ?? new AbortController().signal;
  // Each status check is numbered; a payment finished on this page meanwhile
  // makes an older answer stale, so it can't reopen a session just paid.
  const resumeGenerationRef = React.useRef(0);
  const [rollingBackCheckout, setRollingBackCheckout] = React.useState(false);
  const [resumingCheckout, setResumingCheckout] = React.useState(false);
  const [receipt, setReceipt] = React.useState<{ path: string; recovered: boolean } | null>(null);
  const clientSecretsRef = React.useRef<ClientSecretEntry[]>([]);
  // The step entrance plays when the step changes, not on a reload. The main
  // element is keyed by step, so the entrance is part of that step's first
  // paint and never restarts over content already on screen.
  const [loadedStep] = React.useState(step);
  const [stepChanged, setStepChanged] = React.useState(false);
  if (step !== loadedStep && !stepChanged) setStepChanged(true);
  React.useEffect(() => {
    if (!stepChanged) return;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    document
      .querySelector("main[data-cart-steps]")
      ?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" });
  }, [stepChanged, step]);

  // Only the first remaining form can complete. Both completion and Back
  // retire it synchronously, including before React renders the next step.
  React.useLayoutEffect(() => {
    clientSecretsRef.current = step === "payment" && !rollingBackCheckout
      ? clientSecrets.slice(currentPaymentIndex)
      : [];
    return () => { clientSecretsRef.current = []; };
  }, [clientSecrets, currentPaymentIndex, step, rollingBackCheckout]);
  // Starting checkout retires unused actions. Browsing elsewhere does not.
  // Removing a toast cannot retire an Undo request that already started.
  // Multiple lines may have their own pending action.
  const undoRequests = React.useRef(new Set<string | symbol>());
  const peerRefreshPending = React.useRef(false);
  const cartChannelRef = React.useRef<BroadcastChannel | null>(null);
  const [undoBusy, setUndoBusy] = React.useState(false);
  // A toast from an earlier Cart can outlive its owner. Retire it even
  // if checkout starts in a different mount and the shopper navigates away.
  React.useLayoutEffect(() => {
    if (step !== "review" || resumingCheckout) checkoutRevision++;
  }, [step, resumingCheckout]);
  const [undoToastIds, setUndoToastIds] = React.useState<number[]>([]);
  React.useEffect(() => {
    if (step === "review" || undoToastIds.length === 0) return;
    undoToastIds.forEach(dismiss);
    setUndoToastIds([]);
  }, [step, undoToastIds, dismiss]);

  const clearCompletedCheckoutSessions = React.useCallback(() => {
    setCompletedSessionIds(new Set());
  }, []);

  const markCheckoutSessionCompleted = React.useCallback(
    (sessionId: string | undefined) => {
      if (!sessionId) return;
      resumeGenerationRef.current += 1;
      setResumingCheckout(false);
      setCompletedSessionIds((prev) => {
        const next = new Set(prev);
        next.add(sessionId);
        return next;
      });
    },
    [],
  );

  function replaceWithCompletedCheckout(sessionIds: string[], source: "recovery" | "form" = "recovery") {
    clearCartSessionStorage({ includeAddress: true });
    clearCartGiftNotes();
    setHeldCheckout(null);
    const params = new URLSearchParams({
      session_id: sessionIds[sessionIds.length - 1],
      session_ids: sessionIds.join(","),
    });
    const path = `/checkout/success?${params.toString()}`;
    // Another navigation can interrupt replace and leave this cart mounted.
    // Keep the confirmed receipt available without reopening the old lines.
    setReceipt({ path, recovered: source === "recovery" });
    router.replace(path);
  }

  function applyFailedRollbackRecovery(
    rollback: CheckoutRollbackResult,
    attemptedSecrets: ClientSecretEntry[],
  ): "payment" | "processing" | "retry" | "completed" | "cleared" {
    const openSessionIds = new Set(rollback.openSessionIds);
    const retrySessionIds = new Set(rollback.retrySessionIds);
    const processingSessionIds = new Set(rollback.processingSessionIds);
    const openSecrets = attemptedSecrets.filter((entry) =>
      openSessionIds.has(entry.sessionId),
    );
    const retryOnlySecrets = attemptedSecrets.filter(
      (entry) =>
        retrySessionIds.has(entry.sessionId) &&
        !openSessionIds.has(entry.sessionId),
    );

    if (rollback.completedSessionIds.length > 0) {
      setCompletedSessionIds(
        (current) => new Set([...current, ...rollback.completedSessionIds]),
      );
    }
    if (processingSessionIds.size > 0) {
      const unresolvedSecrets = attemptedSecrets.filter(
        (entry) =>
          processingSessionIds.has(entry.sessionId) ||
          retrySessionIds.has(entry.sessionId) ||
          openSessionIds.has(entry.sessionId),
      );
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      setHeldCheckout({
        sellerIds: unresolvedSecrets.map((entry) => entry.sellerId),
        sessionIds: unresolvedSecrets.map((entry) => entry.sessionId),
        cleanupOnly: true,
        processing: rollback.processingSessionIds,
      });
      setStep("review");
      router.replace("/cart", { scroll: false });
      return "processing";
    }
    if (retryOnlySecrets.length > 0) {
      const retrySecrets = attemptedSecrets.filter((entry) =>
        retrySessionIds.has(entry.sessionId),
      );
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      setHeldCheckout({
        sellerIds: retrySecrets.map((entry) => entry.sellerId),
        sessionIds: retrySecrets.map((entry) => entry.sessionId),
        cleanupOnly: true,
      });
      setStep("review");
      router.replace("/cart", { scroll: false });
      return "retry";
    }
    if (openSecrets.length > 0) {
      setHeldCheckout(null);
      setClientSecrets(openSecrets);
      setCurrentPaymentIndex(0);
      setError(null, "opened");
      setStep("payment");
      router.replace("/cart?step=payment", { scroll: false });
      return "payment";
    }

    setClientSecrets([]);
    setCurrentPaymentIndex(0);
    const retrySecrets = attemptedSecrets.filter((entry) =>
      retrySessionIds.has(entry.sessionId),
    );
    if (retrySecrets.length > 0) {
      setHeldCheckout({
        sellerIds: retrySecrets.map((entry) => entry.sellerId),
        sessionIds: retrySecrets.map((entry) => entry.sessionId),
        cleanupOnly: true,
      });
      setStep("review");
      router.replace("/cart", { scroll: false });
      return "retry";
    }
    if (rollback.completedSessionIds.length > 0) {
      replaceWithCompletedCheckout(rollback.completedSessionIds);
      return "completed";
    }

    setHeldCheckout(null);
    setStep("review");
    router.replace("/cart", { scroll: false });
    return "cleared";
  }

  async function resumeOpenCartCheckout(
    lifetime: AbortSignal,
    displayedForms: readonly ClientSecretEntry[] = [],
    returnToCart = false,
  ): Promise<ResumeCheckoutResult> {
    const expectedIds = () => heldCheckout?.reviewSessionIds ?? heldCheckout?.sessionIds ??
      displayedForms.map(entry => entry.sessionId);
    // Leaving the cart is silent. A deadline while still here must unlock
    // status retry without reopening a payment form.
    const signal = checkoutSignal("standard", lifetime);
    const generation = ++resumeGenerationRef.current;
    setResumingCheckout(true);
    setError(null);
    try {
      const res = await fetch("/api/cart/checkout/resume", {
        cache: "no-store",
        headers: checkoutViewerHeaders(viewerId),
        signal,
      });
      if (generation !== resumeGenerationRef.current) return "aborted";
      if (signal?.aborted) throw signal.reason;
      if (res.status === 401) {
        setClientSecrets([]);
        // Hide the hold until the same buyer regains access. Keep an
        // unresolved status, never a stale cancel or payment action.
        const expected = expectedIds();
        setHeldCheckout(heldCheckout?.processing || heldCheckout?.unverified
          ? heldCheckout
          : expected.length ? { sellerIds: [], sessionIds: [], unverified: true, reviewSessionIds: expected } : null);
        setStep("review");
        setNeedsSignIn(true);
        router.replace("/cart", { scroll: false });
        return "failed";
      }
      const data = await res.json();
      if (generation !== resumeGenerationRef.current) return "aborted";
      if (signal?.aborted) throw signal.reason;
      if (!res.ok) throw new Error(data?.error || "Could not resume checkout.");
      const group = cartResumeGroup(data);
      if (!group) throw new Error("Could not verify every payment. Check your orders before trying again.");
      const {
        clientSecrets: resumedSecrets,
        completedSessionIds: resumedCompletedIds,
        processingSessions: resumedProcessingSessions,
      } = group;
      // A missing lock (or another checkout for the same shop) does not
      // establish what happened to a previously processing payment.
      const confirmed = new Set(resumedCompletedIds);
      const pending = new Set(resumedProcessingSessions.map(entry => entry.sessionId));
      const priorPayments = [...completedSessionIds, ...(heldCheckout?.processing ?? [])];
      if (priorPayments.some(id => !confirmed.has(id) && !pending.has(id))) {
        throw new Error("We couldn’t confirm the earlier payment. Check your orders before paying again.");
      }
      // Every prior payment matched above. The current group still needs
      // a verified lock or an open form to resolve an ambiguous older reply.
      const activeGroup = group.checkoutSource === "active" || resumedSecrets.length > 0;
      const unbound = heldCheckout?.recentProcessing && !activeGroup;
      if (resumedProcessingSessions.length > 0) {
        setClientSecrets([]);
        setCurrentPaymentIndex(0);
        setCompletedSessionIds(new Set(resumedCompletedIds));
        const hold = heldCheckoutFromResume(group);
        const expected = expectedIds();
        const recentProcessing = unbound ||
          (!activeGroup && !priorPayments.length &&
            !expected.some(id => confirmed.has(id) || pending.has(id)));
        // A processing response may omit another shop whose line disappeared.
        const missing = expected.filter(id => !confirmed.has(id) && !hold?.sessionIds.includes(id) &&
          !group.expiredSessionIds?.includes(id));
        setHeldCheckout(hold && (recentProcessing || missing.length) ? {
          ...hold, sellerIds: [], sessionIds: [], unverified: true, recentProcessing,
          reviewSessionIds: [...hold.sessionIds, ...missing],
        } : hold);
        setStep("review");
        router.replace("/cart", { scroll: false });
        return "processing";
      }
      if (resumedSecrets.length === 0 && resumedCompletedIds.length > 0) {
        // With no visible seller lock the reader can return a different recent
        // checkout. A bare link has no session ID. Keep its receipt available
        // without claiming success, erasing gifts, or reopening payment.
        const expected = expectedIds();
        const expired = new Set(group.expiredSessionIds);
        const matched = priorPayments.length > 0 || expected.some(id => confirmed.has(id));
        const settled = expected.every(id => confirmed.has(id) || expired.has(id));
        if (matched && settled && !unbound) {
          replaceWithCompletedCheckout(resumedCompletedIds);
          return "resumed";
        }
        if (!expected.length || !settled || unbound) {
          const params = new URLSearchParams({
            session_id: resumedCompletedIds[resumedCompletedIds.length - 1],
            session_ids: resumedCompletedIds.join(","),
          });
          const recentReceipt = `/checkout/success?${params.toString()}`;
          // History only includes completed reservations. The receipt page
          // can recheck the missing form itself, including an expired form,
          // and independently match the earlier payment to the same cart.
          const missing = expected.filter(id => !confirmed.has(id) && !expired.has(id));
          const paid = resumedCompletedIds[0];
          const shopStatus = group.checkoutSource === "history" && !unbound && !heldCheckout?.processing?.length &&
            resumedCompletedIds.length === 1 && completedSessionIds.has(paid) &&
            missing.length === 1 && isCheckoutSessionId(missing[0])
            ? "/checkout/success?" + new URLSearchParams({ session_id: missing[0], session_ids: paid })
            : undefined;
          // An old payment URL has no session ID. Only dismiss the same
          // history after a second verified read and an explicit buyer action.
          const canReturnToCart = group.checkoutSource === "history" && !expected.length &&
            !priorPayments.length && !unbound;
          if (returnToCart && canReturnToCart && heldCheckout?.canReturnToCart &&
              heldCheckout.recentReceipt === recentReceipt) {
            setHeldCheckout(null);
            setStep("review");
            router.replace("/cart", { scroll: false });
            return "absent";
          }
          setClientSecrets([]);
          setCurrentPaymentIndex(0);
          setHeldCheckout({
            sellerIds: [], sessionIds: [], unverified: true,
            reviewSessionIds: expected.filter(id => !expired.has(id)),
            processing: heldCheckout?.processing,
            recentProcessing: unbound,
            recentReceipt,
            ...(shopStatus ? { shopStatus } : {}),
            ...(canReturnToCart ? { canReturnToCart: true } : {}),
          });
          setStep("review");
          router.replace("/cart", { scroll: false });
          return "failed";
        }
        // Every expected session was verified expired and unpaid. The
        // historical payment isn't ours. Fall through to the absent state.
      }
      if (!data.shippingAddress && resumedSecrets.length > 0) {
        setClientSecrets([]);
        setCurrentPaymentIndex(0);
        setCompletedSessionIds(new Set(resumedCompletedIds));
        setHeldCheckout({
          sellerIds: resumedSecrets.map((entry) => entry.sellerId),
          sessionIds: resumedSecrets.map((entry) => entry.sessionId),
          cleanupOnly: true,
        });
        setStep("review");
        router.replace("/cart", { scroll: false });
        setError(
          "That checkout is missing its delivery details. Cancel it before starting checkout again.",
        );
        return "cleanup";
      }
      if (!data.shippingAddress || resumedSecrets.length === 0) {
        setHeldCheckout(null);
        setClientSecrets([]);
        setCurrentPaymentIndex(0);
        clearCompletedCheckoutSessions();
        setStep("review");
        router.replace("/cart", { scroll: false });
        setError({
          message: "That checkout is no longer available. Check your orders before paying again.",
          viewOrders: true,
        });
        return "absent";
      }
      if (returnToCart) {
        // A different tab may have started checkout since the first read.
        // Recover its controls without opening a payment form on this click.
        setClientSecrets([]);
        setCurrentPaymentIndex(0);
        setCompletedSessionIds(new Set(resumedCompletedIds));
        setHeldCheckout(heldCheckoutFromResume(group));
        setStep("review");
        router.replace("/cart", { scroll: false });
        return "held";
      }
      setShippingAddress(data.shippingAddress);
      setClientSecrets(resumedSecrets);
      setCurrentPaymentIndex(0);
      setCompletedSessionIds(new Set(resumedCompletedIds));
      setError(null, "opened");
      setStep("payment");
      router.replace("/cart?step=payment", { scroll: false });
      return "resumed";
    } catch (err) {
      if (lifetime.aborted || generation !== resumeGenerationRef.current ||
          (!signal?.aborted && err instanceof DOMException && err.name === "AbortError")) return "aborted";
      // A failed recheck must not leave an old form or cancel action active.
      if (!heldCheckout?.processing) {
        setClientSecrets([]);
        setCurrentPaymentIndex(0);
        const expected = expectedIds();
        setHeldCheckout({
          sellerIds: [], sessionIds: [], unverified: true,
          ...(expected.length ? { reviewSessionIds: expected } : {}),
        });
        setStep("review");
        router.replace("/cart", { scroll: false });
      }
      setError(signal?.aborted ? "The payment status check timed out. Try again." : (err as Error).message);
      return "failed";
    } finally {
      if (!lifetime.aborted && generation === resumeGenerationRef.current) setResumingCheckout(false);
    }
  }

  async function findHeldCheckout(
    lifetime: AbortSignal,
    { requireVerification = false }: { requireVerification?: boolean } = {},
  ) {
    try {
      const signal = checkoutSignal("standard", lifetime);
      const res = await fetch("/api/cart/checkout/resume?open=1", {
        cache: "no-store",
        headers: checkoutViewerHeaders(viewerId),
        signal,
      });
      if (signal?.aborted) throw signal.reason;
      if (res.status === 401) return;
      // This is a passive convenience check on page load. A transient read
      // failure must not create a client-side payment hold; checkout creation
      // remains the authority that refuses an actual duplicate.
      if (!res.ok && !requireVerification) return;
      const group = res.ok ? cartResumeGroup(await res.json()) : null;
      if (signal?.aborted) throw signal.reason;
      const held = group
        ? heldCheckoutFromResume(group)
        : { sellerIds: [], sessionIds: [], unverified: true };
      if (lifetime.aborted || !routeActiveRef.current) return;
      if (!held) return;
      if (group?.completedSessionIds.length) setCompletedSessionIds(new Set(group.completedSessionIds));
      setHeldCheckout(held);
      setStep("review");
      router.replace("/cart", { scroll: false });
    } catch {
      if (lifetime.aborted || !routeActiveRef.current) return;
      if (requireVerification) {
        setHeldCheckout({ sellerIds: [], sessionIds: [], unverified: true });
        setStep("review");
        router.replace("/cart", { scroll: false });
      }
    } finally {
      if (!lifetime.aborted) setCheckingHeldCheckout(false);
    }
  }

  async function continueHeldCheckout() {
    const outcome = await resumeOpenCartCheckout(routeSignal());
    if (outcome === "resumed" || outcome === "absent") {
      setHeldCheckout(null);
    }
  }

  async function cancelHeldCheckout() {
    if (!heldCheckout || heldCheckout.processing || heldCheckout.unverified || cancellingHeldCheckout) return;
    setCancellingHeldCheckout(true);
    setError(null);
    try {
      const rollback = await rollbackCheckoutSessions(heldCheckout.sessionIds, viewerId);
      // The buyer left while this was cancelling: don't navigate them back.
      if (!routeActiveRef.current) return;
      const finishedSessionIds = [
        ...new Set([...completedSessionIds, ...rollback.completedSessionIds]),
      ];
      if (!rollback.ok) {
        if (rollback.completedSessionIds.length > 0) {
          setCompletedSessionIds(new Set(finishedSessionIds));
        }
        if (rollback.processingSessionIds.length > 0) {
          setHeldCheckout({
            ...heldCheckout,
            cleanupOnly: true,
            processing: rollback.processingSessionIds,
          });
          setError(
            "That payment is still processing. Check its status before changing the cart.",
          );
          return;
        }
        if (rollback.retrySessionIds.length > 0) {
          setError(
            "We couldn't cancel that checkout yet. Your pieces may still be held; try again shortly.",
          );
          return;
        }
      }
      if (finishedSessionIds.length > 0) {
        replaceWithCompletedCheckout(finishedSessionIds);
        return;
      }
      setHeldCheckout(null);
      await load();
      notifyCartUpdated(cartChannelRef.current);
    } finally {
      setCancellingHeldCheckout(false);
    }
  }

  // Mount-time URL restoration
  React.useEffect(() => {
    const controller = new AbortController();
    clearCartSessionStorage({ includeAddress: true });

    const urlStep = searchParams.get("step");
    if ((urlStep === "address" || urlStep === "shipping") &&
        [...pendingRestores].some(r => r.viewerId === viewerId)) {
      router.replace("/cart", { scroll: false });
    } else if (urlStep === "address") {
      setStep("address");
    } else if (urlStep === "shipping") {
      setStep("address");
      router.replace("/cart?step=address", { scroll: false });
    } else if (urlStep === "payment") {
      void resumeOpenCartCheckout(controller.signal);
    }
    if (urlStep !== "payment") void findHeldCheckout(controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back and Forward change the URL without remounting, so the step follows it.
  const urlStep = searchParams.get("step");
  const lastUrlStepRef = React.useRef(urlStep);
  React.useEffect(() => {
    // A stale step URL can arrive while the receipt navigation is pending.
    if (receipt || lastUrlStepRef.current === urlStep) return;
    lastUrlStepRef.current = urlStep;
    const stepFromUrl: CheckoutStep =
      urlStep === "address" || urlStep === "shipping" || urlStep === "payment"
        ? urlStep
        : "review";
    if ((heldCheckout || undoRequests.current.size) && stepFromUrl !== "review") {
      router.replace("/cart", { scroll: false });
      return;
    }
    if (stepFromUrl === step) return;
    if (step === "payment") {
      // Leaving payment must release the hold, as "Back to shipping" does. Once a
      // payment has gone through, that button refuses, so stay put.
      if (completedSessionIds.size > 0)
        router.replace("/cart?step=payment", { scroll: false });
      void handleReturnToShippingFromPayment();
      return;
    }
    if (step === "shipping" && creatingSessionRef.current) {
      // Browser Back/Forward bypasses the disabled in-page controls. Retire
      // the in-flight generation before showing another step so its late
      // response can only clean up sessions opened for the old address/rates.
      checkoutAttemptRef.current += 1;
    }
    setStep(stepFromUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlStep, receipt]);

  // History can reach an address step without pressing Continue. Return to
  // review before the address form mounts, leaving payment recovery alone.
  const blockedAddressStep = (needsSignIn || cartReadFailure === "access"
    || (retryableRead && !heldCheckout && clientSecrets.length === 0))
    && (step === "address" || step === "shipping") && !creatingSession;
  React.useEffect(() => {
    if (receipt) return;
    if (blockedAddressStep) {
      setStep("review");
      router.replace("/cart", { scroll: false });
      return;
    }
    if (step === "shipping" && !shippingAddress) {
      setStep("address");
      router.replace("/cart?step=address", { scroll: false });
    }
    if (
      step === "payment" &&
      !resumingCheckout &&
      (!shippingAddress || clientSecrets.length === 0)
    ) {
      setStep("shipping");
      router.replace("/cart?step=shipping", { scroll: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, shippingAddress, clientSecrets, resumingCheckout, receipt, blockedAddressStep]);

  // Do not let a deep link or stale client-side navigation send someone
  // through address and rate selection when new Checkout Sessions are closed.
  // Existing sessions remain resumable and payable.
  React.useEffect(() => {
    if (
      receipt ||
      newCheckoutEnabled !== false ||
      step === "review" ||
      heldCheckout ||
      resumingCheckout ||
      clientSecrets.length > 0
    ) {
      return;
    }
    setStep("review");
    router.replace("/cart", { scroll: false });
  }, [
    clientSecrets.length,
    heldCheckout,
    newCheckoutEnabled,
    receipt,
    resumingCheckout,
    router,
    step,
  ]);

  function applyCheckoutAvailability(data: {
    checkoutAvailability?: CheckoutAvailability;
  }) {
    const availability = data.checkoutAvailability;
    setNewCheckoutEnabled(
      typeof availability?.newCheckoutEnabled === "boolean"
        ? availability.newCheckoutEnabled
        : null,
    );
    setCheckoutDisabledMessage(
      typeof availability?.disabledMessage === "string" &&
        availability.disabledMessage.trim()
        ? availability.disabledMessage
        : null,
    );
  }

  async function load(mode: "refresh" | "background" | "restore" | "discard" = "refresh", retry?: AnonymousCartItem[]) {
    if (!routeActiveRef.current) return;
    // A fresh read covers peer changes received before this request.
    peerRefreshPending.current = false;
    // Two reloads can overlap, as when Undo lands during another line's save.
    // Only the newest may write, or an older answer could hide a restored line.
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    const isStale = () =>
      !routeActiveRef.current || requestId !== loadRequestRef.current;
    setLoading(true);
    // Keep the saved-item choices mounted when another tab refreshes the cart.
    // The response will reconcile them against the latest cart.
    const refreshing = mode === "refresh" || mode === "background";
    if (!refreshing || !reviewingSavedItems) setError(null, "cart");
    // Keep the last successful details during a passive refresh. A failed
    // read stays unconfirmed until its replacement actually succeeds.
    let failure: CartReadFailure | null = null;
    try {
      const anonymousItems = readAnonymousCartItems();
      // Bound each GET separately. Restoring saved items may take time
      // between the first read and the confirmation of a partial write.
      const readCart = () => fetch("/api/cart", {
        headers: checkoutViewerHeaders(viewerId), cache: "no-store",
        signal: checkoutSignal("standard"),
      });
      const res = await readCart();
      if (isStale()) return;
      if (res.status === 401) {
        setError(null, "access");
        pendingRestoreRef.current = null;
        setNeedsSignIn(true);
        setNewCheckoutEnabled(null);
        setCheckoutDisabledMessage(null);
        setItems(cartItemsFromAnonymous(anonymousItems));
        return;
      }
      const data = await res.json().catch(() => null);
      if (isStale()) return;
      if (!res.ok) {
        if (res.status === 403 || res.status === 409) failure = "access";
        // A completed background error cannot invalidate a separate, buyer-bound
        // payment confirmation. Keep the rows stale for all cart operations.
        else if (mode === "background" && viewerId && !needsSignIn && items.length > 0 &&
          !pendingRestoreRef.current && (res.status === 429 || res.status >= 500)) {
          failure = "background";
        }
        throw new Error(data?.error || "Failed to load cart");
      }
      if (!Array.isArray(data?.items)) throw new Error("We couldn’t confirm your cart. Try again.");
      // An HTTP error is not evidence that a guest signed in.
      setNeedsSignIn(false);
      applyCheckoutAvailability(data);

      // Only a fresh account read after the attempt can confirm a lost reply.
      // Retire that exact browser copy or a remount could undo a later removal.
      let cleanupWarning: string | null = null;
      function reconcile(
        saved: AnonymousCartItem[], account: CartItem[], phase: "before" | "after" | "resume" | "discard",
        current = readAnonymousCartItems(),
      ) {
        if (!Array.isArray(account)) throw new Error("We couldn't verify your cart.");
        const present = new Map(account.map(item => [
          anonymousCartLineKey(item.listing.id, item.selectedVariantOptionIds), item.quantity,
        ] as const));
        const local = new Map(current.map(item => [item.lineKey, item]));
        const missing: AnonymousCartItem[] = [];
        const confirmed = new Set<AnonymousCartItem>();
        for (const item of saved) {
          const copy = local.get(item.lineKey);
          if (!copy || !sameGuestChoice(copy, item)) continue;
          if ((phase === "resume" || phase === "discard") && copy.restorePending !== item.restorePending) continue;
          if (phase === "discard") {
            confirmed.add(copy);
          } else if (!present.has(item.lineKey)) {
            missing.push(copy);
          } else if (phase === "resume" && viewerId) {
            // The account already has this option. Never POST it a second time.
            if (present.get(item.lineKey) !== item.quantity) {
              cleanupWarning = "Some quantities changed to match your account cart. Check them before paying.";
            }
            confirmed.add(copy);
          } else if (phase === "after" && viewerId && item.addedAt > 0
            && present.get(item.lineKey) === item.quantity) {
            confirmed.add(copy);
          }
        }
        if (confirmed.size) {
          const keep = current.filter(item => !confirmed.has(item));
          if (!(keep.length ? writeAnonymousCartItems(keep) : clearAnonymousCart())) {
            cleanupWarning = "We couldn't clear restored items from this browser.";
          }
        }
        return { missing, confirmed: confirmed.size };
      }
      const previous = pendingRestoreRef.current;
      const requested = previous?.retry ?? retry;
      if (mode === "discard") {
        if (previous?.review && retry) {
          const current = tryReadAnonymousCartItems();
          if (!current) throw new Error("We couldn't read your saved cart. Try discarding the items again.");
          reconcile(retry, data.items, "discard", current);
          pendingRestoreRef.current = cleanupWarning
            ? { ...previous, message: "We couldn't discard the saved items. Try again." }
            : null;
        }
        setItems(data.items);
        setError(pendingRestoreRef.current, "cart");
        return;
      }
      // If a restore was interrupted, an absent row can mean either an unsent
      // draft or a deliberate removal on another device. Only the buyer knows.
      const resumed = mode === "restore" && !requested ? anonymousItems.filter(item => item.restorePending) : [];
      // Keep the choice if the saved cart became unreadable during the account request.
      // An empty result is conclusive only when the storage read succeeded.
      const review = previous?.review && requested ? requested : resumed;
      const current = review.length ? tryReadAnonymousCartItems() : [];
      if (!current) {
        // This read stopped the initial merge, including any fresh guest lines.
        // Later attempts must stay scoped to the choices already shown.
        pendingRestoreRef.current = {
          review: true, retry: requested ?? anonymousItems,
          message: "We couldn't read your saved items. Please try again.",
        };
        setItems(data.items);
        setError(pendingRestoreRef.current, "cart");
        return;
      }
      const waiting = resumed.length ? reconcile(resumed, data.items, "resume", current).missing : [];
      const toRestore = requested
        ? reconcile(requested, data.items, previous?.review ? "resume" : "after", previous?.review ? current : undefined).missing
        : anonymousItems.filter(item => !item.restorePending);
      function pending(lines: AnonymousCartItem[], message: string): RestoreFailure | null {
        if (waiting.length) return {
          message: [message, cleanupWarning, "These items are saved on this device but missing from your account cart."].filter(Boolean).join(" "),
          retry: [...waiting, ...lines], review: true,
        };
        return lines.length ? { message, retry: lines } : null;
      }
      if (previous || waiting.length || cleanupWarning) {
        pendingRestoreRef.current = previous
          ? (toRestore.length ? { ...previous, retry: toRestore } : null)
          : pending([], "");
        if (refreshing || cleanupWarning || waiting.length || (previous?.review && !retry)) {
          setError(pendingRestoreRef.current ?? cleanupWarning, "cart");
        }
      }
      // Refreshing after removal or payment must never add that line back.
      if (mode === "restore" && toRestore.length > 0 && (!previous?.review || retry)) {
        const mergeResult = await mergeAnonymousCartIntoAccount(viewerId, toRestore, isStale);
        // A restore already sent may have committed even after this load
        // became obsolete. Notify counts, but don't overwrite the new page.
        if (mergeResult.mergedCount > 0 || mergeResult.rejectedCount > 0) {
          notifyCartUpdated(cartChannelRef.current);
        }
        if (isStale()) return;
        // Verification can itself fail. Keep only the uncertain lines from
        // this attempt, even if more items arrive in the browser meanwhile.
        const adjustment = mergeResult.adjusted
          ? "Some quantities changed to match available stock or your account cart. Check them before paying."
          : "";
        const notice = [...mergeResult.errors, adjustment].filter(Boolean).join(" ");
        const message = notice || "Saved cart items could not be restored right now.";
        const uncertain = mergeResult.retryableFailure ? reconcile(mergeResult.remainingItems, data.items, "before").missing : [];
        pendingRestoreRef.current = pending(uncertain, notice || (uncertain.length ? message : ""));
        const refreshed = await readCart();
        if (!refreshed.ok) {
          if ([401, 403, 409].includes(refreshed.status)) failure = "access";
          const data = await refreshed.json().catch(() => ({}));
          throw new Error(data?.error || "Failed to load cart");
        }
        const refreshedData = await refreshed.json();
        if (isStale()) return;
        if (!Array.isArray(refreshedData?.items)) throw new Error("We couldn’t confirm your cart. Try again.");
        if (mergeResult.retryableFailure) {
          const { missing, confirmed } = reconcile(uncertain, refreshedData.items, "after");
          const verified = confirmed > 0 && confirmed === mergeResult.remainingItems.length
            && !mergeResult.rejectedCount && !mergeResult.adjusted;
          pendingRestoreRef.current = pending(missing, verified ? "" : message);
          setError(pendingRestoreRef.current ?? cleanupWarning ?? (verified ? null : message), "cart");
        } else if (waiting.length) {
          setError(pendingRestoreRef.current, "cart");
        } else if (notice || cleanupWarning) {
          setError(notice || cleanupWarning, "cart");
        }
        applyCheckoutAvailability(refreshedData);
        setItems(refreshedData.items || []);
        return;
      }

      if (isStale()) return;
      setItems(data.items || []);
    } catch (e) {
      if (isStale()) return;
      const message = e instanceof DOMException && e.name === "TimeoutError"
        ? "The cart check timed out. Try again."
        : e instanceof TypeError
          ? "We couldn’t load your cart. Check your connection and try again."
          : (e as Error).message || "Failed to load cart";
      const remaining = pendingRestoreRef.current?.retry ?? retry;
      failure ??= "temporary";
      setError(remaining ? { ...pendingRestoreRef.current, message, retry: remaining } : message,
        failure === "access" ? "access" : "cart");
    } finally {
      if (!isStale()) {
        // A subsequent network error cannot confirm that access returned.
        setCartReadFailure(previous => previous === "access" && failure ? previous : failure);
        setLoading(false);
        setHasLoadedCart(true);
      }
    }
  }

  // Another tab changed the cart (added, removed or changed a quantity):
  // reload so this page shows the same cart that checkout will use. Only on
  // the review step and when nothing here is mid-save; later steps check the
  // cart again on the server before charging.
  const crossTabStateRef = React.useRef({ step, busy: false, load });
  React.useLayoutEffect(() => {
    crossTabStateRef.current = {
      step,
      busy: loading || undoBusy || removingIds.size > 0 || pendingQuantities.size > 0 || stepDrafts.size > 0,
      load,
    };
    // A busy tab may have read its snapshot before a later peer edit.
    // Coalesce those notifications and reconcile once the draft is idle.
    if (step !== "review") peerRefreshPending.current = false;
    else if (peerRefreshPending.current && !crossTabStateRef.current.busy && !undoRequests.current.size) {
      void crossTabStateRef.current.load("background");
    }
  });
  React.useLayoutEffect(() => {
    const cart = { viewerId, restore: restoreRemovedItem, channel: cartChannelRef };
    mountedCart = cart;
    return () => { if (mountedCart === cart) mountedCart = null; };
  });
  React.useEffect(() => {
    const pending = [...pendingRestores].filter(r => r.viewerId === viewerId);
    if (!pending.length) {
      void crossTabStateRef.current.load("restore");
      return;
    }
    // A restore started on another page owns its deadline. Ignore its result
    // if this mount has also gone away, including during a change of account.
    let active = true;
    const requests = undoRequests.current;
    const mounting = Symbol();
    requests.add(mounting);
    setUndoBusy(true);
    void Promise.allSettled(pending.map(r => r.done)).then(async () => {
      if (!active) return;
      await crossTabStateRef.current.load("restore");
      if (!active) return;
      requests.delete(mounting);
      if (!requests.size) setUndoBusy(false);
    });
    return () => {
      active = false;
      requests.delete(mounting);
    };
  }, [viewerId]);
  React.useEffect(() => {
    if (!("BroadcastChannel" in window)) return;
    const channel = new BroadcastChannel("grainline-cart");
    cartChannelRef.current = channel;
    channel.onmessage = (event) => {
      if (event.data?.type !== "cart:updated") return;
      const current = crossTabStateRef.current;
      if (current.step !== "review") return;
      if (current.busy || undoRequests.current.size) peerRefreshPending.current = true;
      else void current.load("background");
    };
    return () => {
      cartChannelRef.current = null;
      channel.close();
    };
  }, []);

  async function setQuantity(cartItemId: string, quantity: number, expectedQuantity: number) {
    if (heldCheckout?.processing || heldCheckout?.unverified) return false;
    setError(null, "cart");
    if (needsSignIn) {
      const result = updateAnonymousCartItem(cartItemId, quantity, undefined, expectedQuantity);
      if (!result.ok) {
        setItems(cartItemsFromAnonymous(result.items));
        setError(result.stockChanged ? "Your cart changed. Check the quantities and try again." : "Could not update your saved cart in this browser.", "cart");
        return false;
      }
      setItems(cartItemsFromAnonymous(result.items));
      notifyCartUpdated(cartChannelRef.current);
      clearCartSessionStorage();
      setSelectedRates({});
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      clearCompletedCheckoutSessions();
      return true;
    }

    setPendingQuantities((current) =>
      new Map(current).set(cartItemId, quantity),
    );
    let updateSent = false;
    try {
      // Changing the cart ends the checkout built from it. Release its hold
      // first, or the update is judged against stock this buyer is holding.
      if (heldCheckout) {
        const rollback = await rollbackCheckoutSessions(heldCheckout.sessionIds, viewerId);
        if (rollback.processingSessionIds.length > 0) {
          setHeldCheckout({
            ...heldCheckout,
            cleanupOnly: true,
            processing: rollback.processingSessionIds,
          });
          throw new Error(
            "We couldn't update this cart while its payment is still processing. Check its status first.",
          );
        }
        if (rollback.retrySessionIds.length > 0) {
          throw new Error(
            "We couldn't update this cart while its checkout may still be open. Try again shortly.",
          );
        }
        const finishedSessionIds = [
          ...new Set([...completedSessionIds, ...rollback.completedSessionIds]),
        ];
        if (finishedSessionIds.length > 0) {
          replaceWithCompletedCheckout(finishedSessionIds);
          return false;
        }
        setHeldCheckout(null);
      }
      updateSent = true;
      const res = await fetch("/api/cart/update", {
        method: "POST",
        redirect: "error",
        headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
        body: JSON.stringify({ cartItemId, quantity, expectedQuantity }),
      });
      const data = await res.json();
      if (!res.ok || data?.ok !== true) {
        throw new Error(data?.error || "Failed to update cart");
      }
      await load();
      notifyCartUpdated(cartChannelRef.current);
      if (!routeActiveRef.current) return true;
      // Reset checkout state on cart change
      clearCartSessionStorage();
      setSelectedRates({});
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      clearCompletedCheckoutSessions();
      return true;
    } catch (e) {
      if (updateSent && routeActiveRef.current) await load();
      setError(e instanceof TypeError
        ? "We couldn’t confirm that change. Check your cart before trying again."
        : (e as Error).message, "cart");
      return false;
    } finally {
      setPendingQuantities((current) => {
        const next = new Map(current);
        next.delete(cartItemId);
        return next;
      });
    }
  }

  // Undo for a removed line: the saved browser cart gets the exact entry
  // back in its old place; an account cart re-adds the same piece, options
  // and quantity (at today's price).
  async function restoreRemovedItem(
    removed: CartItem,
    anonymousEntry: RemovedGuestLine,
  ) {
    const stillReviewing = () => routeActiveRef.current && crossTabStateRef.current.step === "review";
    if (crossTabStateRef.current.step !== "review" || undoRequests.current.has(removed.id)) return;
    undoRequests.current.add(removed.id);
    if (stillReviewing()) {
      setUndoBusy(true);
      setError(null, "cart");
    }
    let recount = false;
    let refused = false;
    let stockRefusal = false;
    try {
      if (anonymousEntry) {
        const current = readAnonymousCartItems();
        if (
          !current.some(
            (entry) => entry.lineKey === anonymousEntry.item.lineKey,
          )
        ) {
          if (!canRestoreAnonymousCartItem(current, anonymousEntry.item)) {
            throw new Error("That quantity no longer fits in your cart.");
          }
          const next = [...current];
          next.splice(
            Math.min(anonymousEntry.index, next.length),
            0,
            anonymousEntry.item,
          );
          if (!writeAnonymousCartItems(next))
            throw new Error("Could not restore that item in this browser.");
          if (stillReviewing()) setItems(cartItemsFromAnonymous(next));
        }
      } else {
        // Leaving Cart cannot cancel an add already committed on the server.
        // Keep the deadline even in browsers without AbortSignal.any.
        const signal = checkoutSignal("standard");
        recount = true;
        const res = await fetch("/api/cart/add", {
          method: "POST",
          signal,
          redirect: "error",
          headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
          body: JSON.stringify({ restore: {
            listingId: removed.listing.id,
            quantity: removed.quantity,
            selectedVariantOptionIds: removed.selectedVariantOptionIds ?? [],
          } }),
        });
        const data = await res.json();
        if (signal?.aborted) throw signal.reason;
        if (!res.ok || data?.ok !== true) {
          refused = !res.ok && typeof data?.error === "string";
          if (res.status >= 400 && res.status < 500) recount = false;
          stockRefusal = res.status === 400 && Number.isSafeInteger(data?.addable);
          throw new Error(data?.error || "Could not put that item back.");
        }
        if (!stillReviewing()) return;
        await load();
      }
      if (anonymousEntry) notifyCartUpdated(cartChannelRef.current);
      if (!stillReviewing()) return;
      clearCartSessionStorage();
      setSelectedRates({});
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      clearCompletedCheckoutSessions();
    } catch (e) {
      if (!stillReviewing()) {
        // This toast can outlive the original buyer's page. Don't echo account details.
        const message = recount
          ? "Check your cart. We couldn’t confirm the restore."
          : stockRefusal
            ? "That quantity is no longer available. Check your cart."
            : "We couldn’t put the item back. Check your cart.";
        toast(message, "error");
        return;
      }
      if (recount) {
        toast("We couldn’t confirm the restore. Check your cart before continuing.", "error");
        await load();
      } else {
        toast((e as Error).message || "Could not put that item back.", "error");
      }
      if (refused) return "refused" as const;
    } finally {
      if (stillReviewing() && undoRequests.current.size === 1 && peerRefreshPending.current) {
        await load("background");
      }
      undoRequests.current.delete(removed.id);
      if (routeActiveRef.current && !undoRequests.current.size) setUndoBusy(false);
      if (recount) {
        // A returning Cart for this buyer already waits for this write before
        // reading. Notify the header and other tabs without echoing it back.
        const receiver = mountedCart?.viewerId === viewerId ? mountedCart.channel.current : null;
        notifyCartUpdated(cartChannelRef.current ?? receiver);
      }
    }
  }

  async function refreshChangedPrices() {
    if (heldCheckout?.processing || heldCheckout?.unverified) return;
    const changedItems = items.filter(
      (item) => item.priceChanged && !item.variantUnavailable,
    );
    if (changedItems.length === 0 || acceptingPricesRef.current) return;
    acceptingPricesRef.current = true;
    setAcceptingPrices(true);
    setError(null, "cart");
    let requestedPrice = false;
    try {
      // The open checkout has the old price, and it holds the stock this is judged against.
      if (heldCheckout) {
        const rollback = await rollbackCheckoutSessions(heldCheckout.sessionIds, viewerId);
        if (rollback.processingSessionIds.length > 0) {
          setHeldCheckout({
            ...heldCheckout,
            cleanupOnly: true,
            processing: rollback.processingSessionIds,
          });
          throw new Error(
            "We couldn't update prices while this payment is still processing. Check its status first.",
          );
        }
        if (rollback.retrySessionIds.length > 0) {
          throw new Error(
            "We couldn't update prices while this checkout may still be open. Try again shortly.",
          );
        }
        const finishedSessionIds = [
          ...new Set([...completedSessionIds, ...rollback.completedSessionIds]),
        ];
        if (finishedSessionIds.length > 0) {
          replaceWithCompletedCheckout(finishedSessionIds);
          return;
        }
        setHeldCheckout(null);
      }
      for (const item of changedItems) {
        requestedPrice = true;
        const res = await fetch("/api/cart/update", {
          method: "POST",
          redirect: "error",
          headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
          body: JSON.stringify({
            cartItemId: item.id,
            quantity: item.quantity,
            acceptPrice: { cents: item.livePriceCents, version: item.livePriceVersion },
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || data?.ok !== true)
          throw new Error(data?.error || "Failed to refresh cart prices");
      }
      await load();
      notifyCartUpdated(cartChannelRef.current);
      clearCartSessionStorage();
      setSelectedRates({});
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      clearCompletedCheckoutSessions();
    } catch (e) {
      const message = (e as Error).message;
      setError(message, "cart");
      // Each line saves on its own, so some may already be accepted: reload
      // so the cart shows which, and a retry starts from the rest. The reload
      // clears errors, so the refusal is shown again after it.
      if (requestedPrice) {
        await load().catch(() => {});
        setError(message, "cart");
      }
    } finally {
      acceptingPricesRef.current = false;
      setAcceptingPrices(false);
    }
  }

  // Delay only the help link. A slow read doesn't grant access or settle payment.
  const hasPayment = step === "payment" && clientSecrets.length > 0;
  const waitingForCart = hasPayment && loading && !!viewerId && !needsSignIn && cartReadFailure !== "access";
  const [showOrderHelp, setShowOrderHelp] = React.useState(false);
  if (!waitingForCart && showOrderHelp) setShowOrderHelp(false);
  React.useEffect(() => {
    if (!waitingForCart) return;
    const timer = setTimeout(() => setShowOrderHelp(true), 5_000);
    return () => clearTimeout(timer);
  }, [waitingForCart]);

  if (receipt) {
    return (
      <main className="mx-auto max-w-3xl space-y-4 px-4 py-10">
        <p role="status">
          {receipt.recovered ? "Check your receipt or orders before paying again." : "Opening your receipt…"}
        </p>
        <div className="flex flex-wrap gap-3">
          <Link href={receipt.path} replace prefetch={false} className="btn btn-primary">View receipt</Link>
          <Link href="/account/orders" prefetch={false} className="btn btn-secondary">View orders</Link>
        </div>
      </main>
    );
  }

  const separateOrdersLink = (
    <Link href="/account/orders" prefetch={false} target="_blank" rel="noopener noreferrer"
      className="underline underline-offset-2">
      View orders (opens in a new tab)
    </Link>
  );
  if (waitingForCart && showOrderHelp) {
    return (
      <main className="mx-auto max-w-2xl space-y-4 p-4 sm:p-8">
        <p role="status">We’re still checking your cart. If you already paid, check your orders before paying again.</p>
        {separateOrdersLink}
      </main>
    );
  }

  if (loading && !hasLoadedCart && undoBusy) {
    return (
      <main className="mx-auto max-w-2xl p-4 sm:p-8">
        <p role="status">Putting it back…</p>
      </main>
    );
  }

  if ((loading && !hasLoadedCart) || checkingHeldCheckout || blockedAddressStep)
    return <CartLoadingSkeleton />;

  // A cart read can overlap a payment resume. Wait for it before mounting
  // the form. A refusal hides this checkout without cancelling the session.
  if (hasPayment && (needsSignIn || cartReadFailure === "access")) {
    return (
      <main className="mx-auto max-w-2xl space-y-4 p-4 sm:p-8">
        <h1 className="font-display text-2xl font-semibold">Check your account</h1>
        <p role="alert" className="wrap-anywhere">
          {needsSignIn ? "Sign in with the account you used at checkout."
            : (typeof error === "string" ? error : error?.message) || "We couldn’t confirm access to your cart."}
        </p>
        <p>If you already paid, check your orders before paying again.</p>
        {needsSignIn ? (
          <Link href={signInPathForRedirect("/cart")} className="btn btn-primary">Sign in</Link>
        ) : (
          <button type="button" className="btn btn-primary" disabled={loading}
            onClick={() => void load()}>
            Check cart again
          </button>
        )}
      </main>
    );
  }
  if (hasPayment && loading) return <CartLoadingSkeleton />;
  // An unresolved read, transport failure or failed initial load still blocks.
  // Only the existing payment can continue after a failed background refresh.
  if (hasPayment && cartReadFailure === "temporary") {
    return (
      <main className="mx-auto max-w-2xl space-y-4 p-4 sm:p-8">
        <h1 className="font-display text-2xl font-semibold">We couldn’t check your cart</h1>
        <p role="alert">Check your orders before paying again.</p>
        {separateOrdersLink}
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn btn-primary" onClick={() => void load()}>
            Check cart again
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => {
            // Leave the sessions alone. A fresh status check must account
            // for these forms before we offer another checkout.
            setHeldCheckout({
              sellerIds: [], sessionIds: [], unverified: true,
              reviewSessionIds: clientSecrets.map(entry => entry.sessionId),
            });
            setClientSecrets([]);
            setCurrentPaymentIndex(0);
            setStep("review");
            router.replace("/cart", { scroll: false });
          }}>
            Back to cart
          </button>
        </div>
      </main>
    );
  }

  // While a reload, a quantity change or a removal is in flight, quantity
  // and Remove controls wait, so two updates (and their reloads) cannot race.
  const holdControlsBusy = undoBusy || resumingCheckout || cancellingHeldCheckout || acceptingPrices ||
    pendingQuantities.size > 0 || removingIds.size > 0 || stepDrafts.size > 0;
  const cartBusy = loading || holdControlsBusy || Boolean(heldCheckout?.processing || heldCheckout?.unverified);

  // Native disabled drops keyboard focus. A passive read must still block both actions.
  const preserveReviewFocus = loading && reviewingSavedItems;
  const removeItem = (cartItemId: string) => {
    if (removingIds.has(cartItemId)) return;
    const removed = items.find((item) => item.id === cartItemId);
    if (!removed) return;
    let anonymousEntry: { item: AnonymousCartItem; index: number } | null =
      null;
    if (needsSignIn) {
      const saved = readAnonymousCartItems();
      const index = saved.findIndex((entry) => entry.lineKey === cartItemId);
      if (index >= 0) anonymousEntry = { item: saved[index], index };
    }
    const revision = checkoutRevision;
    const offerUndo = (ok: boolean) => {
      if (!ok || !removed || checkoutRevision !== revision || crossTabStateRef.current.step !== "review") return;
      let used = false;
      const id = toast("Removed from your cart", "info", {
        action: {
          label: "Undo",
          onClick: () => {
            if (used) return;
            used = true;
            // A signed-in restore also sends the original viewer precondition.
            // A guest restore is local, so confirm sign-out before writing away from Cart.
            const cart = mountedCart;
            if ((cart && cart.viewerId !== viewerId) || (!cart && anonymousEntry && !stillGuest())) {
              toast("Your account changed. Check your cart before continuing.", "error");
              return;
            }
            if (checkoutRevision !== revision) {
              toast("Checkout has started. Review your cart before making changes.", "info");
              return;
            }
            const restore = cart?.restore ?? restoreRemovedItem;
            const done = restore(removed, anonymousEntry).then(result => {
              // Only an explicit refusal on the same review allows another click.
              if (result === "refused" && routeActiveRef.current) used = false;
            });
            const request = { viewerId, done };
            pendingRestores.add(request);
            void request.done.finally(() => pendingRestores.delete(request));
          },
        },
      });
      if (routeActiveRef.current) setUndoToastIds((ids) => [...ids, id]);
    };
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reduceMotion) {
      void setQuantity(cartItemId, 0, removed.quantity).then(offerUndo);
      return;
    }
    setRemovingIds((current) => new Set(current).add(cartItemId));
    window.setTimeout(() => {
      void setQuantity(cartItemId, 0, removed.quantity)
        .then(offerUndo)
        .finally(() => {
          setRemovingIds((current) => {
            const next = new Set(current);
            next.delete(cartItemId);
            return next;
          });
        });
    }, 240);
  };

  if (needsSignIn && items.length === 0) {
    return (
      <CartEmptyState>
        <Link href="/browse" className="btn btn-primary">
          Browse the workshop
        </Link>
        <Link
          href={signInPathForRedirect("/cart")}
          className="btn btn-secondary"
        >
          Sign in
        </Link>
      </CartEmptyState>
    );
  }

  const reloadCart = step === "review" && !needsSignIn && !heldCheckout && cartReadFailure === "access" && (
    <button type="button" className="btn btn-secondary" disabled={cartBusy}
      onClick={() => {
        if (!cartBusy && window.confirm("Reload the page? You may lose unsaved changes.")) {
          window.location.reload();
        }
      }}>
      Reload page
    </button>
  );

  // An empty cart cannot tell us whether the other shop's payment finished.
  const emptyPaymentHelp = viewerId && !needsSignIn && cartReadFailure !== "access" && !reminder &&
    (hasPayment || heldCheckout?.recentReceipt || heldCheckout?.processing || heldCheckout?.unverified) && (
      <>
        <p role="status">Check your orders before paying again.</p>
        {separateOrdersLink}
      </>
    );

  // A failed restore needs its own retry/discard actions, even for an empty cart.
  if (items.length === 0 && cartReadFailure && typeof error === "string") {
    return (
      <CartEmptyState
        title="We couldn't load your cart"
        description="We couldn’t confirm what’s in your cart. Try again."
      >
        {reminder && (
          <p role="alert">
            {reminder} <Link href="/account/orders" prefetch={false} className="underline">View orders</Link>
          </p>
        )}
        {emptyPaymentHelp}
        <button type="button" className="btn btn-primary" disabled={loading} onClick={() => void load("restore")}>
          Try again
        </button>
        {reloadCart}
      </CartEmptyState>
    );
  }

  if (items.length === 0 && !heldCheckout && !resumingCheckout && !error && !reminder) {
    return (
      <CartEmptyState>
        {emptyPaymentHelp}
        <Link href="/browse" className="btn btn-primary">
          Browse the workshop
        </Link>
      </CartEmptyState>
    );
  }

  // group by seller
  const groups: Group[] = Object.values(
    items.reduce(
      (acc, it) => {
        const key = it.listing.sellerId;
        if (!acc[key]) {
          acc[key] = {
            sellerId: key,
            sellerName: it.listing.sellerName || "Maker",
            currency: it.listing.currency || DEFAULT_CURRENCY,
            items: [],
            subtotalCents: 0,
          };
        }
        acc[key].items.push(it);
        acc[key].subtotalCents +=
          (it.livePriceCents ?? it.priceCents) * it.quantity;
        return acc;
      },
      {} as Record<string, Group>,
    ),
  );

  const grandTotal = groups.reduce((s, g) => s + g.subtotalCents, 0);
  const hasUnavailable = items.some(
    (i) =>
      (i.listing.status && i.listing.status !== "ACTIVE") ||
      i.listing.sellerVacationMode ||
      i.listing.sellerUnavailable,
  );
  const hasPriceChanged = items.some(
    (i) => i.priceChanged && !i.variantUnavailable,
  );
  const hasVariantUnavailable = items.some((i) => i.variantUnavailable);
  const heldSellerIds = new Set(heldCheckout?.sellerIds ?? []);
  // A cross-tab refresh can leave the last good rows visible beside a load
  // error. Preserve the cart and its controls without claiming current terms.
  const cartDetailsCurrent = !cartReadFailure;
  const hasStockExceeded = items.some(
    (i) => i.stockExceeded && !heldSellerIds.has(i.listing.sellerId),
  );
  const guestStockReview = items.filter(i => i.fromSnapshot && i.stockExceeded);
  const hasMixedCurrencies =
    new Set(
      items.map((i) => (i.listing.currency || DEFAULT_CURRENCY).toLowerCase()),
    ).size > 1;
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);
  const cartCurrency = items[0]?.listing.currency || DEFAULT_CURRENCY;
  const hasBlockingCartChange =
    hasUnavailable ||
    hasPriceChanged ||
    hasVariantUnavailable ||
    hasStockExceeded ||
    hasMixedCurrencies;

  // Render seller item list (used in review and shipping steps)
  const sellerSections = groups.map((g) => (
    <section key={g.sellerId}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-neutral-200/70 pb-3">
        <div className="min-w-0 wrap-anywhere text-sm text-neutral-700">
          <span className="text-neutral-500">Maker:</span>{" "}
          <span className="font-medium">{g.sellerName}</span>
        </div>
        {/* With one maker this is the order subtotal below, so show it only
              when the cart is split across makers. */}
        {groups.length > 1 && (
          <div className="ml-auto text-sm">
            Subtotal:{" "}
            <RollingAmount
              cents={g.subtotalCents}
              currency={g.currency}
              className="font-semibold"
            />
          </div>
        )}
      </header>

      <ul className="divide-y divide-neutral-200/60">
        {g.items.map((i) => {
          const img = i.listing.photos?.[0]?.url;
          const unitPriceCents = i.livePriceCents ?? i.priceCents;
          const lineCents = unitPriceCents * i.quantity;
          const suggestedQuantity = needsSignIn && i.fromSnapshot && i.stockExceeded
            ? i.listing.maxQuantity : undefined;
          const listingIsActive =
            !i.listing.status || i.listing.status === "ACTIVE";

          return (
            <li
              key={i.id}
              className={`cart-row${removingIds.has(i.id) ? " cart-row-leaving" : ""}`}
              aria-busy={removingIds.has(i.id) || undefined}
              tabIndex={i.fromSnapshot ? -1 : undefined}
            >
              <div className="cart-row-content flex gap-4 py-4">
                {img ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={img}
                    alt=""
                    className="size-20 shrink-0 rounded-xl object-cover sm:size-24"
                  />
                ) : (
                  <div className="size-20 shrink-0 rounded-xl bg-neutral-100 sm:size-24" />
                )}

                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex items-start justify-between gap-3">
                  {listingIsActive ? (
                    <Link
                      href={publicListingPath(i.listing.id, i.listing.title)}
                      className="line-clamp-2 min-w-0 wrap-anywhere text-sm font-medium hover:underline"
                    >
                      {i.listing.title}
                    </Link>
                  ) : (
                    <span className="line-clamp-2 min-w-0 wrap-anywhere text-sm font-medium text-neutral-700">
                      {i.listing.title}
                    </span>
                  )}
                    <div className="shrink-0 text-sm font-medium">
                      <RollingAmount
                        cents={lineCents}
                        currency={i.listing.currency}
                      />
                    </div>
                  </div>
                  {(i.variantLabels ?? []).length > 0 && (
                    <p className="wrap-anywhere text-xs text-neutral-500 mt-0.5">
                      {(i.variantLabels ?? []).join(" · ")}
                    </p>
                  )}

                  {cartDetailsCurrent && i.listing.processingLabel && !heldSellerIds.has(i.listing.sellerId) && (
                    <p className="mt-0.5 text-xs text-neutral-600">
                      {i.listing.processingLabel}
                    </p>
                  )}

                  {!listingIsActive && (
                    <div className="text-xs text-red-600 mt-0.5">
                      This item is no longer available
                    </div>
                  )}
                  {listingIsActive && i.listing.sellerVacationMode && (
                    <div className="text-xs text-amber-700 mt-0.5">
                      Maker is on vacation
                    </div>
                  )}
                  {listingIsActive &&
                    i.listing.sellerUnavailable &&
                    !i.listing.sellerVacationMode && (
                      <div className="text-xs text-red-600 mt-0.5">
                        This maker is not currently accepting orders
                      </div>
                    )}
                  {i.variantUnavailable && (
                    <div className="text-xs text-red-600 mt-0.5">
                      Selected options are no longer available
                    </div>
                  )}
                  {i.stockExceeded &&
                    !i.variantUnavailable &&
                    (heldSellerIds.has(i.listing.sellerId) ? (
                      <div className="text-xs text-neutral-600 mt-0.5">
                        Held for you in your checkout
                      </div>
                    ) : (
                      <div className="text-xs text-red-600 mt-0.5">
                        {cartDetailsCurrent || i.fromSnapshot ? cartStockMessage(i) : "Stock not confirmed"}
                        {suggestedQuantity !== undefined && suggestedQuantity > 0 && (
                          <button
                            type="button"
                            aria-label={`Change to ${suggestedQuantity} for ${[i.listing.title, ...(i.variantLabels ?? [])].join(", ")}`}
                            aria-disabled={cartBusy || undefined}
                            className="block min-h-11 font-medium underline underline-offset-2 aria-disabled:opacity-50"
                            onClick={(event) => {
                              if (cartBusy) return;
                              // The suggestion disappears after a successful keyboard choice.
                              if (event.detail === 0) event.currentTarget.closest("li")?.focus({ preventScroll: true });
                              void stepQuantity(i.id, suggestedQuantity, i.quantity);
                            }}
                          >
                            Change to {suggestedQuantity}
                          </button>
                        )}
                      </div>
                    ))}

                  {(i.quantity > 1 || (i.priceChanged && !i.variantUnavailable)) && (
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-neutral-600">
                    <span className="shrink-0">
                      {formatCurrencyCents(unitPriceCents, i.listing.currency)}{" "}
                      each
                    </span>
                    {i.priceChanged && !i.variantUnavailable && (
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-800">
                        Updated from{" "}
                        {formatCurrencyCents(i.priceCents, i.listing.currency)}
                      </span>
                    )}
                  </div>
                  )}

                  {/* Quantity on the left, Remove under the price: the same two
                      edges on every row, whatever the title wraps to. */}
                  <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2 text-sm text-neutral-700">
                    {(() => {
                      const maxQty = Math.max(
                        1,
                        i.quantity,
                        i.listing.maxQuantity ?? 99,
                      );
                      // When the listing's max is 1 (MADE_TO_ORDER or a single
                      // remaining in-stock unit), the dropdown only has one
                      // option which is confusing. Show a static label instead.
                      if (maxQty === 1) {
                        return (
                          <span className="min-w-0 text-xs text-neutral-500">
                            Qty {i.quantity}
                            {i.listing.listingType === "MADE_TO_ORDER"
                              ? " · Made to order"
                              : cartDetailsCurrent && !i.fromSnapshot && listingIsActive && i.listing.maxQuantity === 1 && !i.sharedStock &&
                                  !i.stockExceeded && !i.variantUnavailable && !i.listing.sellerUnavailable &&
                                  !i.listing.sellerVacationMode && !heldSellerIds.has(i.listing.sellerId)
                                ? " · only one available"
                                : ""}
                          </span>
                        );
                      }
                      const shownQuantity =
                        stepDrafts.get(i.id) ??
                        (pendingQuantities.get(i.id) || i.quantity);
                      // Busy elsewhere waits; this line's own presses keep
                      // counting and collapse into one more save.
                      const controlsWait = cartBusy && !stepDrafts.has(i.id);
                      const atLeast = controlsWait || shownQuantity <= 1;
                      const madeToOrder = i.listing.listingType === "MADE_TO_ORDER";
                      const stockLimit = madeToOrder ? 1 : Math.min(99, i.listing.maxQuantity ?? 99);
                      // Keep the original quantity selected until the shopper chooses a change.
                      const pickerLimit = madeToOrder || (i.fromSnapshot && stockLimit > 0)
                        ? stockLimit : Math.max(shownQuantity, stockLimit);
                      const atMost =
                        controlsWait || shownQuantity >= stockLimit;
                      return (
                        <div
                          role="group"
                          aria-label={`Quantity of ${i.listing.title}`}
                          className="inline-flex shrink-0 items-center overflow-hidden rounded-full border border-neutral-300 bg-white"
                        >
                          {/* aria-disabled rather than disabled, so a keyboard
                              user keeps focus on the button while it saves. */}
                          <button
                            type="button"
                            aria-label="One fewer"
                            aria-disabled={atLeast || undefined}
                            className={QUANTITY_STEP_CLASS}
                            onClick={() => {
                              if (!atLeast)
                                void stepQuantity(
                                  i.id,
                                  madeToOrder ? 1 : shownQuantity - 1,
                                  i.quantity,
                                );
                            }}
                          >
                            <span aria-hidden="true">−</span>
                          </button>
                          <label className="relative flex min-h-11 min-w-11 items-center justify-center gap-1 text-sm font-medium text-neutral-900 focus-within:bg-[#EFEAE0] focus-within:ring-2 focus-within:ring-inset focus-within:ring-neutral-600">
                            <span aria-live="polite" aria-atomic="true">
                              <RollingNumber
                                value={shownQuantity}
                                grouped={false}
                              />
                            </span>
                            <ChevronRight aria-hidden="true" size={13} className="rotate-90" />
                            <select
                              aria-label={`Change quantity of ${i.listing.title}`}
                              value={shownQuantity}
                              disabled={controlsWait}
                              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                              onChange={(event) => void stepQuantity(i.id, Number(event.target.value), i.quantity)}
                            >
                              {shownQuantity > pickerLimit && (
                                <option value={shownQuantity} disabled hidden={i.fromSnapshot}>{shownQuantity} (in cart)</option>
                              )}
                              {Array.from({ length: pickerLimit }, (_, index) => (
                                <option key={index + 1} value={index + 1}>
                                  {index + 1}{!i.fromSnapshot && index + 1 > stockLimit && (!cartDetailsCurrent ? " (over saved limit)" : " (over stock)")}
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            type="button"
                            aria-label="One more"
                            aria-disabled={atMost || undefined}
                            className={QUANTITY_STEP_CLASS}
                            onClick={() => {
                              if (!atMost)
                                void stepQuantity(i.id, shownQuantity + 1, i.quantity);
                            }}
                          >
                            <span aria-hidden="true">+</span>
                          </button>
                        </div>
                      );
                    })()}

                    <button
                      type="button"
                      className="ml-auto inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end text-xs font-medium text-red-700 sm:pl-4 underline underline-offset-2 hover:text-red-800 disabled:opacity-50"
                      disabled={cartBusy}
                      onClick={() => removeItem(i.id)}
                    >
                      Remove
                    </button>
                  </div>
                </div>

              </div>
            </li>
          );
        })}
      </ul>

      {/* Gift note */}
      <div className="border-t border-neutral-200/60 py-4">
        <GiftNoteSection
          offersGiftWrapping={!!g.items[0]?.listing.offersGiftWrapping}
          giftWrappingPriceCents={
            g.items[0]?.listing.giftWrappingPriceCents ?? null
          }
          giftNote={
            effectiveCartGiftSelection(
              giftBySeller[g.sellerId],
              !!g.items[0]?.listing.offersGiftWrapping,
            ).giftNote
          }
          giftWrapping={
            effectiveCartGiftSelection(
              giftBySeller[g.sellerId],
              !!g.items[0]?.listing.offersGiftWrapping,
            ).giftWrapping
          }
          currency={g.currency}
          disabled={heldCheckout !== null}
          onChange={(note, wrapping) => {
            if (!routeActiveRef.current) return;
            const drafts = { ...giftDrafts.current };
            if (note || wrapping) {
              drafts[g.sellerId] = { giftNote: note, giftWrapping: wrapping };
            } else {
              delete drafts[g.sellerId];
            }
            giftDrafts.current = drafts;
            setGiftBySeller(drafts);
            saveCartGifts(viewerId, drafts);
          }}
        />
        {heldCheckout && (
          <p className="mt-2 text-xs text-amber-700">
            {heldCheckout.unverified || heldCheckout.processing
              ? "Check payment status before changing gift options."
              : "Cancel this checkout before changing gift options."}
          </p>
        )}
      </div>
    </section>
  ));

  // Calculate total shipping
  const totalShippingCents = groups.reduce((sum, g) => {
    const rate = selectedRates[g.sellerId];
    return sum + (rate ? rate.amountCents : 0);
  }, 0);
  const totalGiftWrappingCents = groups.reduce((sum, g) => {
    const gift = effectiveCartGiftSelection(
      giftBySeller[g.sellerId],
      !!g.items[0]?.listing.offersGiftWrapping,
    );
    if (!gift.giftWrapping) return sum;
    return sum + (g.items[0]?.listing.giftWrappingPriceCents ?? 0);
  }, 0);

  const allRatesSelected = groups.every((g) => selectedRates[g.sellerId]);

  // Create checkout sessions for all sellers
  async function handleProceedToPayment() {
    if (!shippingAddress || creatingSessionRef.current || heldCheckout) return;
    if (hasBlockingCartChange) {
      setError("Review the changes in your cart before checking out.");
      setStep("review");
      router.replace("/cart", { scroll: false });
      return;
    }
    creatingSessionRef.current = true;
    setCreatingSession(true);
    clearCompletedCheckoutSessions();
    setError(null);
    const attempt = checkoutAttemptRef.current + 1;
    checkoutAttemptRef.current = attempt;

    const secrets: ClientSecretEntry[] = [];
    const openedSessionIds: string[] = [];
    const checkoutGroupId = newCheckoutGroupId();
    // Set when the server says these pieces are held by a checkout the cart
    // did not know about (its first lookup missed it).
    let missedHeldCheckout = false;
    let refusedSeller: string | null = null;
    let reviewChanged = false;
    let shopLimitReached = false;
    try {
      const reviewedCart = groups.flatMap(group =>
        group.items.map(({ id, quantity, priceVersion }) => ({ id, quantity, priceVersion })),
      );
      for (const g of groups) {
        // Left the cart or went back: stop opening sessions; the check below
        // rolls back the ones already opened.
        if (attempt !== checkoutAttemptRef.current) break;
        const rate = selectedRates[g.sellerId];
        if (!rate)
          throw new Error(`No shipping rate selected for ${g.sellerName}`);

        const gift = effectiveCartGiftSelection(
          giftBySeller[g.sellerId],
          !!g.items[0]?.listing.offersGiftWrapping,
        );

        const res = await fetch("/api/cart/checkout-seller", {
          method: "POST",
          headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
          body: JSON.stringify({
            sellerId: g.sellerId,
            checkoutGroupId,
            reviewedCart,
            shippingAddress,
            selectedRate: rate,
            giftNote: gift.giftNote,
            giftWrapping: gift.giftWrapping,
            reviewedTitles: g.items.map(({ id, listing }) => ({ id, title: listing.title })),
            reviewedAmounts: {
              itemsCents: g.subtotalCents,
              wrapCents: gift.giftWrapping ? (g.items[0]?.listing.giftWrappingPriceCents ?? 0) : 0,
            },
          }),
        });
        const data = await res.json();
        // A late error from an abandoned attempt must not reload the cart,
        // overwrite its draft or navigate back from the buyer's next page.
        if (!res.ok && attempt !== checkoutAttemptRef.current) break;
        if (!res.ok) {
          if (data?.code === "SHIPPING_CHANGED") {
            refusedSeller = g.sellerId;
            setSelectedRates(previous => {
              const next = { ...previous };
              delete next[g.sellerId];
              return next;
            });
            setQuoteRevisions(previous => ({ ...previous, [g.sellerId]: (previous[g.sellerId] ?? 0) + 1 }));
          }
          reviewChanged = data?.code === "PRICE_CHANGED" || data?.code === "CART_CHANGED";
          shopLimitReached = res.status === 429 && data?.code === "RATE_LIMITED" && openedSessionIds.length > 0;
          if (data?.code === "CHECKOUT_HELD") missedHeldCheckout = true;
          throw new Error(data?.error || `Checkout failed for ${g.sellerName}`);
        }
        if (!isCheckoutFormReply(data)) {
          throw new Error(`Checkout failed for ${g.sellerName}`);
        }
        const { clientSecret, sessionId } = data;
        openedSessionIds.push(sessionId);
        secrets.push({
          sellerId: g.sellerId,
          sellerName: g.sellerName,
          secret: clientSecret,
          pickup: rate.objectId === "pickup",
          sessionId,
        });
      }

      if (attempt !== checkoutAttemptRef.current) {
        // The buyer went back while this was being prepared.
        // Keep the creation lock until bounded server cleanup settles, so a
        // replacement checkout cannot race the old sessions' release.
        if (openedSessionIds.length > 0) await rollbackCheckoutSessions(openedSessionIds, viewerId);
        return;
      }
      setClientSecrets(secrets);
      setCurrentPaymentIndex(0);
      setError(null, "opened");
      setStep("payment");
      router.replace("/cart?step=payment", { scroll: false });
    } catch (e) {
      if (attempt !== checkoutAttemptRef.current) {
        if (openedSessionIds.length > 0) await rollbackCheckoutSessions(openedSessionIds, viewerId);
        return;
      }
      const message = (e as Error).message;
      const showReviewError = (cartMessage: string) => {
        setError(cartMessage);
        // Keep the specific refusal on Cart. A changed cart drops every quote,
        // so require fresh choices at the same destination, including pickup.
        if (reviewChanged) setRateReview({
          cartMessage,
          message: "Choose shipping again for your updated cart.",
          sellerIds: groups.map(g => g.sellerId),
        });
      };
      if (openedSessionIds.length > 0) {
        const rollback = await rollbackCheckoutSessions(openedSessionIds, viewerId);
        if (attempt !== checkoutAttemptRef.current) return;
        if (!rollback.ok) {
          const recovery = applyFailedRollbackRecovery(rollback, secrets);
          if (recovery === "payment") {
            setError(
              `${message} One checkout is still open; finish it or try returning to shipping again.`,
            );
          } else if (recovery === "processing") {
            setError(
              `${message} One payment is still processing. Check its status before changing the cart.`,
            );
          } else if (recovery === "retry") {
            setError(
              `${message} Checkout cleanup needs another try. Use Cancel checkout before changing the cart.`,
            );
          } else if (recovery === "cleared") {
            if (reviewChanged) {
              await load();
              if (attempt !== checkoutAttemptRef.current) return;
              clearCartSessionStorage();
              setSelectedRates({});
            }
            showReviewError(
              `${message} The attempted checkouts are no longer payable. Review your cart and try again.`,
            );
          }
          return;
        }
      }
      // An earlier shop's checkout can hold its last unit. Read fresh stock
      // only after releasing it, and let unresolved payments keep their recovery UI.
      if (reviewChanged) {
        await load();
        if (attempt !== checkoutAttemptRef.current) return;
        setSelectedRates({});
        setStep("review");
        router.replace("/cart", { scroll: false });
      }
      if (reviewChanged || openedSessionIds.length > 0) {
        clearCartSessionStorage();
        setClientSecrets([]);
        setCurrentPaymentIndex(0);
        clearCompletedCheckoutSessions();
      }
      if (refusedSeller) setRateReview({ sellerIds: [refusedSeller], message });
      else if (shopLimitReached) {
        // Any earlier sessions have now cleared, so it is safe to suggest editing the cart.
        showReviewError(`${message} Each shop counts as a checkout attempt. If this keeps happening, check out with fewer shops at a time.`);
      } else showReviewError(message);
      // Look the held checkout up again so its Continue and Cancel controls
      // appear; starting a new checkout cannot reach it.
      if (missedHeldCheckout) {
        void findHeldCheckout(routeSignal(), { requireVerification: true });
      }
    } finally {
      creatingSessionRef.current = false;
      setCreatingSession(false);
    }
  }

  async function handleReturnToShippingFromPayment() {
    if (rollingBackCheckout || clientSecretsRef.current[0] !== clientSecrets[currentPaymentIndex]) return;
    if (completedSessionIds.size > 0) {
      setError(
        "One payment is already complete. Finish the remaining payments or contact support for help.",
      );
      return;
    }
    clientSecretsRef.current = [];
    setRollingBackCheckout(true);
    setError(null);
    try {
      const rollback = await rollbackCheckoutSessions(
        clientSecrets
          .map((entry) => entry.sessionId)
          .filter((sessionId) => !completedSessionIds.has(sessionId)),
        viewerId,
      );
      if (!routeActiveRef.current) return;
      if (!rollback.ok) {
        const recovery = applyFailedRollbackRecovery(rollback, clientSecrets);
        if (recovery === "payment") {
          setError(
            "We couldn't cancel one checkout yet. It is still open; try returning to shipping again shortly.",
          );
        } else if (recovery === "processing") {
          setError(
            "One payment is still processing. Check its status before changing the cart.",
          );
        } else if (recovery === "retry") {
          setError(
            "Checkout cleanup needs another try. Use Cancel checkout before changing the cart.",
          );
        } else if (recovery === "cleared") {
          setError(
            "Those checkout sessions are no longer payable. Review your cart and start checkout again.",
          );
        }
        return;
      }
      clearCartSessionStorage();
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      clearCompletedCheckoutSessions();
      setStep("shipping");
      router.replace("/cart?step=shipping", { scroll: false });
      // The cart may have been read while this buyer's own hold had taken the
      // last piece. Read it again now that the hold is released.
      await load();
    } finally {
      setRollingBackCheckout(false);
    }
  }

  const checkoutSteps = [
    { key: "review", label: "Cart" },
    { key: "address", label: "Address" },
    { key: "shipping", label: "Shipping" },
    { key: "payment", label: "Payment" },
  ] as const;
  const currentStepIndex = Math.max(
    0,
    checkoutSteps.findIndex((entry) => entry.key === step),
  );
  // Finished steps are links back, using the same resets as each step's own
  // Back button. Payment is excluded: leaving it must go through
  // rollbackCheckoutSessionsToShipping, so its steps stay plain text.
  const canRevisitStep = (target: (typeof checkoutSteps)[number]["key"]) =>
    (step === "address" || step === "shipping")
    && !creatingSession
    && checkoutSteps.findIndex((entry) => entry.key === target) < currentStepIndex;
  const revisitStep = (target: (typeof checkoutSteps)[number]["key"]) => {
    if (!canRevisitStep(target)) return;
    if (step === "shipping") {
      checkoutAttemptRef.current += 1;
      setSelectedRates({});
      clearCartSessionStorage();
    }
    if (target === "review") {
      setStep("review");
      router.push("/cart", { scroll: false });
    } else {
      setStep("address");
      router.push("/cart?step=address", { scroll: false });
    }
  };

  const addressSummary = shippingAddress && (
    <CheckoutAddressSummary address={shippingAddress} label="Checkout address" />
  );
  const payingShop = clientSecrets[currentPaymentIndex];

  return (
    <main
      data-scroll-anchor
      data-cart-steps={stepChanged ? "" : undefined}
      className="mx-auto max-w-4xl space-y-6 p-4 pb-10 sm:p-8 sm:pb-12"
    >
      <h1 className="font-display text-2xl font-semibold">
        {step === "review" ? "Your cart" : "Checkout"}
      </h1>

      <CheckoutSteps
        className="max-w-md"
        steps={checkoutSteps}
        current={step}
        canRevisit={canRevisitStep}
        onRevisit={revisitStep}
      />

      {/* Only this part is replaced from step to step; the heading and the bar
          above stay put. */}
      <div key={step} data-step-content className="space-y-6">
      {(reminder || error) && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {!heldCheckout && (reminder || (step === "review" && typeof error === "string" && items.length === 0)) && (
            <Link href="/account/orders" prefetch={false} className="mr-2 underline">View orders</Link>
          )}
          {reminder}
          {reminder && error && <br />}
          {!error || typeof error === "string" ? error : (
            <>
              {error.message}
              {error.review && <ul className="my-2 wrap-anywhere">
                {error.retry.map(item => <li key={item.lineKey}>
                  {item.quantity} × {item.snapshot.title} {item.snapshot.variantLabels?.join(", ")}
                </li>)}
              </ul>}
              {error.review && error.retry.some(item => !item.restorePending) && step === "review" && !heldCheckout && (
                <p>Discarding removes all items listed above from this device, including new ones. Your account cart stays the same.</p>
              )}
              {step === "review" && !heldCheckout && (
                <>
                  <button type="button" className="btn btn-secondary ml-2 aria-disabled:opacity-50"
                    disabled={cartBusy && !preserveReviewFocus} aria-disabled={cartBusy || undefined}
                    onClick={() => { if (!cartBusy) void load("restore", error.retry); }}>
                    {error.review ? "Restore saved items" : "Try again"}
                  </button>
                  {error.review && (
                    <button type="button" className="btn btn-secondary ml-2 aria-disabled:opacity-50"
                      disabled={cartBusy && !preserveReviewFocus} aria-disabled={cartBusy || undefined}
                      onClick={() => { if (!cartBusy) void load("discard", error.retry); }}>
                      Discard saved items
                    </button>
                  )}
                </>
              )}
            </>
          )}
          {step === "review" && !heldCheckout && retryableRead && typeof error === "string" && (
            <button type="button" className="btn btn-secondary ml-2" disabled={cartBusy}
              onClick={() => void load()}>
              Try again
            </button>
          )}
        </div>
      )}

      {newCheckoutEnabled === false &&
        !heldCheckout &&
        clientSecrets.length === 0 &&
        !resumingCheckout && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {checkoutDisabledMessage ?? "Checkout is not open yet."} You can
            still keep pieces in your cart.
          </div>
        )}

      {/* Step 1: Review */}
      {step === "review" && (
        <>
          {heldCheckout && (
            <div className="flex flex-col gap-3 rounded-xl bg-[#EFEAE0] p-4 text-sm text-neutral-800 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <span>
                {heldCheckout.shopStatus
                  ? "We confirmed one payment. Check the other shop’s payment before paying again."
                  : heldCheckout.recentReceipt
                  ? "We found a recent receipt but couldn’t verify this checkout. Check your orders before paying again."
                  : heldCheckout.unverified
                  ? "We couldn’t verify every payment. Check your orders before paying again."
                  : heldCheckout.cleanupOnly
                  ? heldCheckout.processing
                    ? "A payment was processing. Check its status before paying again."
                    : "Checkout cleanup needs another try before you can change this cart."
                  : "You have a checkout in progress. Your pieces are held for you until it finishes or expires."}
              </span>
              <div className="flex max-w-full flex-wrap gap-2">
                {heldCheckout.shopStatus && (
                  <Link href={heldCheckout.shopStatus} target="_blank" rel="noopener noreferrer" prefetch={false} className="btn btn-secondary btn-sm">
                    Check both shops (opens in a new tab)
                  </Link>
                )}
                {heldCheckout.recentReceipt && (
                  <Link href={heldCheckout.recentReceipt} target="_blank" rel="noopener noreferrer" prefetch={false} className="btn btn-secondary btn-sm">
                    View recent receipt (opens in a new tab)
                  </Link>
                )}
                {heldCheckout.canReturnToCart && (
                  <button
                    type="button"
                    disabled={holdControlsBusy}
                    onClick={() => void resumeOpenCartCheckout(routeSignal(), [], true)}
                    className="btn btn-secondary btn-sm"
                  >
                    Return to cart
                  </button>
                )}
                {(heldCheckout.unverified || heldCheckout.processing) && (
                  <Link href="/dashboard/orders" className="btn btn-secondary btn-sm">View orders</Link>
                )}
                {heldCheckout.unverified || heldCheckout.processing ? (
                  <button
                    type="button"
                    onClick={() => void continueHeldCheckout()}
                    disabled={holdControlsBusy}
                    className="btn btn-secondary btn-sm"
                  >
                    {resumingCheckout ? "Checking..." : "Check payment status"}
                  </button>
                ) : !heldCheckout.cleanupOnly ? (
                  <button
                    type="button"
                    onClick={() => void continueHeldCheckout()}
                    disabled={holdControlsBusy}
                    className="btn btn-primary btn-sm"
                  >
                    Continue to payment
                  </button>
                ) : null}
                {!heldCheckout.unverified && !heldCheckout.processing && (
                  <button
                    type="button"
                    onClick={() => void cancelHeldCheckout()}
                    disabled={holdControlsBusy}
                    className="btn btn-secondary btn-sm"
                  >
                    {cancellingHeldCheckout
                      ? "Cancelling..."
                      : "Cancel checkout"}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* A cart loaded before the first payment can include pieces
              already paid for. Wait for verification before showing a total. */}
          {!(heldCheckout?.unverified && completedSessionIds.size > 0) && (
          <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
          <div className="min-w-0 flex-1 space-y-6">
          {sellerSections}

          {hasUnavailable && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              Some items in your cart are no longer available. Please remove
              them before continuing.
            </div>
          )}
          {hasVariantUnavailable && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              Some selected options are no longer available. Please remove those
              items before continuing.
            </div>
          )}
          {hasStockExceeded && (cartDetailsCurrent || guestStockReview.length > 0) && (
            <div className="wrap-anywhere rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {guestStockReview.length
                ? guestStockReview.length === 1
                  ? `Sign in to check availability for ${guestStockReview[0].listing.title}.`
                  : "Sign in to check availability for these items."
                : "Some quantities exceed current stock. Adjust those quantities before continuing."}
            </div>
          )}
          {hasPriceChanged && (
            <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 sm:flex-row sm:items-center sm:justify-between">
              <span>
                Some prices changed since the items were added to your cart.
              </span>
              <button
                type="button"
                onClick={refreshChangedPrices}
                disabled={cartBusy}
                className="rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
              >
                {acceptingPrices ? "Updating prices…" : "Accept updated prices"}
              </button>
            </div>
          )}
          {hasMixedCurrencies && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              Items with different currencies cannot be checked out together.
              Please check out one currency at a time.
            </div>
          )}

          </div>
          <div className={ORDER_SUMMARY_CLASS}>
            <h2 className="text-sm font-medium text-neutral-900">Order summary</h2>
            <div className="space-y-2 text-sm">
              <div className="flex items-baseline justify-between gap-4 text-base">
                <span className="text-neutral-900">Subtotal</span>
                <span className="font-semibold">
                  <RollingAmount cents={grandTotal} currency={cartCurrency} />
                </span>
              </div>
              {!heldCheckout && (
                <p className="text-neutral-600">
                  {totalGiftWrappingCents > 0
                    ? "Gift wrapping, shipping and tax come next."
                    : "Shipping and tax come next."}
                </p>
              )}
            </div>
          {needsSignIn ? (
            <Link
              href={signInPathForRedirect("/cart")}
              className="btn btn-primary w-full"
            >
              Sign in to check out
            </Link>
          ) : heldCheckout ? null : cartReadFailure === "access" ? (
            <button
              type="button"
              disabled={holdControlsBusy}
              aria-disabled={cartBusy || undefined}
              aria-busy={loading || undefined}
              className="btn btn-secondary w-full"
              onClick={() => { if (!cartBusy) void load(); }}
            >
              Check cart again
            </button>
          ) : newCheckoutEnabled === false ? (
            <button
              type="button"
              disabled
              className="btn btn-primary w-full"
            >
              Checkout opens soon
            </button>
          ) : (
            <button
              onClick={() => {
                // Waits for a running save without dimming, so the button
                // doesn't blink on every quantity press.
                if (undoRequests.current.size) return;
                if (cartBusy || retryableRead) return;
                setStep("address");
                // A round trip through Cart is still the same checkout. Keep
                // any unresolved rate choice until the destination is known.
                if (rateReview?.cartMessage && cartError === rateReview.cartMessage) setError(null);
                router.push("/cart?step=address", { scroll: false });
              }}
              disabled={items.length === 0 || retryableRead || hasBlockingCartChange}
              aria-busy={cartBusy || undefined}
              className="group inline-flex items-center justify-center gap-1 btn btn-primary w-full"
            >
              Continue to address
              <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </button>
          )}
          {undoBusy && <p role="status" className="mt-2 text-sm text-neutral-700">Putting it back…</p>}
          {reloadCart}
          </div>
          </div>
          )}
        </>
      )}

      {/* Step 2: Address */}
      {step === "address" && (
        <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
        <div className="min-w-0 flex-1">
          <h2 className="mb-5 font-display text-xl text-neutral-900">
            Shipping address
          </h2>
          <ShippingAddressForm
            viewerId={viewerId}
            isSignedIn={!needsSignIn}
            initialAddress={shippingAddress}
            oneTimeAddress={oneTimeAddress}
            onChooseOneTime={() => setOneTimeAddress(true)}
            onBack={() => {
              setStep("review");
              router.push("/cart", { scroll: false });
            }}
            onConfirm={(address) => {
              // Returning to the same quote destination after a refusal discards
              // every token. Don't replace a sibling's pickup with paid shipping.
              const sameDestination = shippingAddress &&
                address.postalCode === shippingAddress.postalCode &&
                address.state === shippingAddress.state &&
                address.city === shippingAddress.city;
              setRateReview(sameDestination && rateReview
                ? { ...rateReview, sellerIds: groups.map(g => g.sellerId) }
                : null);
              setShippingAddress(address);
              clearCartSessionStorage({ includeAddress: true });
              setSelectedRates({});
              setClientSecrets([]);
              setCurrentPaymentIndex(0);
              clearCompletedCheckoutSessions();
              setStep("shipping");
              router.push("/cart?step=shipping", { scroll: false });
            }}
          />
        </div>
          {/* On a phone the form comes straight after the cart, so repeating
              the total above the keyboard only pushes it down. */}
          <div className={`${ORDER_SUMMARY_CLASS} hidden lg:block`}>
            <h3 className="text-sm font-medium text-neutral-900">Order summary</h3>
            <div className="flex items-baseline justify-between gap-4 text-sm">
              <span className="text-neutral-600">
                {itemCount === 1 ? "1 item" : `${itemCount} items`}
              </span>
              <span className="font-medium">{formatCurrencyCents(grandTotal, cartCurrency)}</span>
            </div>
            <p className="text-sm text-neutral-600">Shipping and tax come next.</p>
          </div>
        </div>
      )}

      {/* Step 3: Shipping */}
      {step === "shipping" && shippingAddress && (
        <>
          <div className="flex items-center justify-between gap-4 rounded-xl bg-[#EFEAE0] px-4 py-3">
            {addressSummary}
            <button
              type="button"
              disabled={creatingSession}
              onClick={() => {
                checkoutAttemptRef.current += 1;
                setSelectedRates({});
                clearCartSessionStorage();
                setStep("address");
                router.push("/cart?step=address", { scroll: false });
              }}
              className="-mx-2 inline-flex min-h-11 shrink-0 items-center px-2 text-sm text-neutral-700 underline underline-offset-2 hover:text-neutral-900 disabled:cursor-wait disabled:opacity-50"
            >
              Change
            </button>
          </div>

          <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
            {/* Shipping rate selectors */}
            <div className="min-w-0 flex-1 space-y-5">
              <h2 className="font-display text-xl text-neutral-900">
                Choose shipping
              </h2>
              {groups.map((g) => (
                <ShippingRateSelector
                  viewerId={viewerId}
                  quoteRevision={quoteRevisions[g.sellerId] ?? 0}
                  initialChoiceRequired={rateReview?.sellerIds.includes(g.sellerId)}
                  quoteBodyExtra={{
                    reviewedCart: g.items.map(({ id, quantity, priceVersion }) => ({ id, quantity, priceVersion })),
                  }}
                  key={g.sellerId}
                  sellerId={g.sellerId}
                  sellerDisplayName={g.sellerName}
                  address={shippingAddress}
                  selectedRate={selectedRates[g.sellerId] ?? null}
                  disabled={creatingSession}
                  onSelect={(rate) => {
                    if (rate && rateReview?.sellerIds.includes(g.sellerId)) {
                      setRateReview(current => {
                        if (!current) return null;
                        const sellerIds = current.sellerIds.filter(id => id !== g.sellerId);
                        return sellerIds.length ? { ...current, sellerIds } : null;
                      });
                    }
                    setSelectedRates((prev) => {
                      const next = { ...prev };
                      if (rate) next[g.sellerId] = rate;
                      else delete next[g.sellerId];
                      return next;
                    });
                  }}
                />
              ))}
            </div>

            {/* Order summary sidebar */}
            <div className={ORDER_SUMMARY_CLASS}>
              <h3 className="text-sm font-medium text-neutral-900">
                Order summary
              </h3>
              <ul className="space-y-1 text-sm text-neutral-700">
                {items.map(item => (
                  <li key={item.id} className="[overflow-wrap:anywhere]">
                    {item.quantity} × {item.listing.title}
                  </li>
                ))}
              </ul>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-neutral-600">Items</span>
                  <span className="font-medium">
                    {formatCurrencyCents(grandTotal, cartCurrency)}
                  </span>
                </div>
                {groups.some(
                  (g) =>
                    effectiveCartGiftSelection(
                      giftBySeller[g.sellerId],
                      !!g.items[0]?.listing.offersGiftWrapping,
                    ).giftWrapping,
                ) && (
                  <div className="flex justify-between text-sm text-neutral-600">
                    <span>Gift wrapping</span>
                    <RollingAmount
                      cents={totalGiftWrappingCents}
                      currency={cartCurrency}
                    />
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-neutral-600">Shipping</span>
                  <span className="font-medium">
                    {allRatesSelected ? (
                      <RollingAmount
                        cents={totalShippingCents}
                        currency={cartCurrency}
                      />
                    ) : (
                      "Choose one"
                    )}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-600">Tax</span>
                  <span className="text-neutral-600">Added at payment</span>
                </div>
                <hr className="border-[#2C1F1A]/10" />
                <div className="flex justify-between text-base">
                  <span className="text-neutral-900">Estimated total</span>
                  <span className="font-semibold">
                    {allRatesSelected ? (
                      <RollingAmount
                        cents={
                          grandTotal +
                          totalShippingCents +
                          totalGiftWrappingCents
                        }
                        currency={cartCurrency}
                      />
                    ) : (
                      `${formatCurrencyCents(grandTotal + totalGiftWrappingCents, cartCurrency)}+`
                    )}
                  </span>
                </div>
              </div>

              <button
                onClick={handleProceedToPayment}
                disabled={
                  !allRatesSelected || creatingSession || hasBlockingCartChange
                }
                className="group inline-flex items-center justify-center gap-1 btn btn-primary w-full"
              >
                {creatingSession
                  ? "Preparing checkout..."
                  : (
                    <>
                      Continue to payment
                      <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                    </>
                  )}
              </button>

              <button
                type="button"
                disabled={creatingSession}
                onClick={() => {
                  checkoutAttemptRef.current += 1;
                  setSelectedRates({});
                  clearCartSessionStorage();
                  setStep("address");
                  router.push("/cart?step=address", { scroll: false });
                }}
                className="w-full text-sm text-neutral-500 hover:text-neutral-700 disabled:cursor-wait disabled:opacity-50"
              >
                ← Back to address
              </button>
            </div>
          </div>
        </>
      )}

      {/* Step 4: Payment */}
      {resumingCheckout && (
        <div className="p-6 text-sm text-neutral-600">
          Restoring checkout...
        </div>
      )}

      {step === "payment" && clientSecrets.length > 0 && (
        <>
          {payingShop && (
            <div className="max-w-[704px] rounded-xl bg-[#EFEAE0] px-4 py-3">
              {payingShop.pickup === true ? <PickupSummary />
                : payingShop.pickup === false && shippingAddress
                  ? <CheckoutAddressSummary address={shippingAddress} />
                  : addressSummary}
            </div>
          )}

          {/* As wide as it has always been: Stripe's form picks its own layout
              from this. */}
          <div className="max-w-[704px]">
          {rollingBackCheckout ? null : currentPaymentIndex < clientSecrets.length ? (
            <EmbeddedCheckoutPanel
              key={clientSecrets[currentPaymentIndex].sessionId}
              clientSecret={clientSecrets[currentPaymentIndex].secret}
              sellerName={clientSecrets[currentPaymentIndex].sellerName}
              currentIndex={currentPaymentIndex + 1}
              totalCount={clientSecrets.length}
              onComplete={() => {
                if (!routeActiveRef.current || clientSecretsRef.current[0] !== payingShop) return;
                clientSecretsRef.current = [];
                flushSync(() => {
                  markCheckoutSessionCompleted(
                    clientSecrets[currentPaymentIndex]?.sessionId,
                  );
                });
                if (currentPaymentIndex < clientSecrets.length - 1) {
                  setCurrentPaymentIndex((prev) => prev + 1);
                } else {
                  const sessionIds = [
                    ...Array.from(completedSessionIds),
                    ...clientSecrets.map((entry) => entry.sessionId),
                  ];
                  // Earlier forms in this checkout also appear in completedSessionIds.
                  replaceWithCompletedCheckout([...new Set(sessionIds)], "form");
                }
              }}
            />
          ) : (
            <div className="text-center py-8">
              <p className="text-neutral-600">
                All payments complete. Redirecting...
              </p>
            </div>
          )}
          </div>

          {completedSessionIds.size === 0 ? (
            <button
              onClick={handleReturnToShippingFromPayment}
              disabled={rollingBackCheckout}
              className="text-sm text-neutral-500 hover:text-neutral-700"
            >
              {rollingBackCheckout ? "Returning..." : "← Back to shipping"}
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-neutral-500">
              <p>Finish the remaining payments to complete checkout.</p>
              {viewerId && !needsSignIn && cartReadFailure !== "access" &&
                payingShop && !completedSessionIds.has(payingShop.sessionId) && separateOrdersLink}
              {/* Each maker's payment expires about 31 minutes after checkout
                  opened, so a later one can lapse while earlier ones are paid.
                  This re-reads them: paid ones stay paid, expired ones drop out,
                  and if nothing is left it goes to the receipt. */}
              <button
                type="button"
                onClick={() => void resumeOpenCartCheckout(routeSignal(), clientSecrets)}
                aria-busy={resumingCheckout || undefined}
                disabled={resumingCheckout}
                className="btn btn-secondary btn-sm"
              >
                {resumingCheckout ? "Checking…" : "Check payment status"}
              </button>
            </div>
          )}
        </>
      )}
      </div>
    </main>
  );
}
