// src/app/cart/page.tsx
"use client";

import { validCheckoutDestination } from "@/lib/checkoutAddress";
import { checkoutSignal, checkoutViewerHeaders } from "@/lib/checkoutRequest";
import * as React from "react";
import { Suspense } from "react";
import { useUser } from "@clerk/nextjs";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import GiftNoteSection from "@/components/GiftNoteSection";
import CheckoutSteps from "@/components/CheckoutSteps";
import { isPickupRateObjectId } from "@/lib/shippingQuoteState";
import CheckoutAddressSummary, { PickupSummary } from "@/components/CheckoutAddressSummary";
import ShippingAddressForm from "@/components/ShippingAddressForm";
import ShippingRateSelector from "@/components/ShippingRateSelector";
import type { ShippingAddress, SelectedShippingRate, ShippingChoiceSummary } from "@/types/checkout";
import {
  anonymousCartLineKey,
  anonymousLineStock,
  canRestoreAnonymousCartItem,
  clearAnonymousCart,
  readAnonymousCartItems,
  updateAnonymousCartItem,
  writeAnonymousCartItems,
  type AnonymousCartItem,
} from "@/lib/anonymousCart";
import {
  clearCartSessionStorage,
  restoreCartGifts,
  saveCartGifts,
} from "@/lib/cartSessionStorage";
import { checkoutReceiptPath } from "@/lib/checkoutSuccessState";
import { checkoutRollbackOutcomes, clientSecretMatchesSession, isCheckoutFormReply, isCheckoutSessionId } from "@/lib/checkoutStockReservationRepairState";
import { localAccountSignal } from "@/lib/localAccountState";
import {
  addAnonymousCartItemWithStockFallback,
  mergeAnonymousCartItemsToAccount,
} from "@/lib/anonymousCartMerge";
import { notifyCartUpdated, subscribeCartUpdated } from "@/lib/cartEvents";
import { signInPathForRedirect } from "@/lib/internalReturnUrl";
import { publicListingPath } from "@/lib/publicPaths";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import {
  MAX_CHECKOUT_MAKERS,
  cartQuantityLimit,
  heldCheckoutFromResume,
  remainingCheckoutHold,
  reconcileSeparateCancellation,
  separatePaymentStatus,
  type HeldCheckout,
} from "@/lib/cartCheckoutHold";
import {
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
    <main data-cart-recovery data-scroll-anchor className="mx-auto max-w-2xl p-4 sm:p-8">
      <h1 className="font-display text-2xl font-semibold mb-6">Your cart</h1>
      <div className="p-10 text-center">
        <div className="float-gently mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#EFEAE0] text-[#2C1F1A]">
          <ShoppingBag size={28} />
        </div>
        <h2 data-cart-notice tabIndex={-1} className="text-lg font-medium text-neutral-900 mb-2">{title}</h2>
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

function WaitingForCartAccount() {
  const [slow, setSlow] = React.useState(false);
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 15_000);
    return () => window.clearTimeout(timer);
  }, []);
  if (!slow) return <CartLoadingSkeleton />;
  return (
    <CartEmptyState
      title="We’re still checking your sign-in"
      description="Reload to check your cart. If you’ve already paid, check your orders before trying again."
    >
      <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
        Reload cart
      </button>
      <Link href="/account/orders" className="btn btn-secondary">Check orders</Link>
    </CartEmptyState>
  );
}

export default function CartPageWrapper() {
  const { isLoaded, isSignedIn, user } = useUser();
  const [generation, resetCart] = React.useReducer(
    (value: number) => value + 1, 0,
  );
  if (!isLoaded || (isSignedIn && !user?.id)) return <WaitingForCartAccount />;
  const viewerId = isSignedIn ? user.id : null;
  return (
    <Suspense fallback={<CartLoadingSkeleton />}>
      <CartPage key={`${generation}:${viewerId ?? ""}`}
        viewerId={viewerId} resetCart={resetCart} afterClear={generation > 0}
      />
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

type Group = {
  sellerId: string;
  sellerName: string;
  currency: string;
  items: CartItem[];
  unitCount: number;
  subtotalCents: number;
};

type CheckoutStep = "review" | "address" | "shipping" | "payment";

type CheckoutAvailability = {
  newCheckoutEnabled?: boolean;
  disabledMessage?: string;
};

type ClientSecretEntry = {
  sellerId: string;
  sellerName: string;
  secret: string;
  sessionId: string;
  pickup?: true;
  unitCount?: number;
  resumed?: boolean;
  paymentSeen?: boolean;
  partialHistory?: boolean;
  skippedGiftSellerIds?: string[];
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
        offersGiftWrapping: !!item.snapshot.offersGiftWrapping,
        giftWrappingPriceCents: item.snapshot.giftWrappingPriceCents ?? null,
      },
    };
  });
}

// Both sign-in and Undo restore missing options. Never turn a retry into
// an incremental Add, including on a server predating the restore contract.
async function restoreAccountLine(viewerId: string | null, listingId: string, quantity: number, selectedVariantOptionIds?: string[]) {
  const res = await fetch("/api/cart/add", {
    redirect: "error",
    signal: checkoutSignal("standard"),
    method: "POST",
    headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
    body: JSON.stringify({ restore: { listingId, quantity, selectedVariantOptionIds } }),
  });
  const data = await res.json().catch(() => null);
  if (!data || (res.ok && data.ok !== true) || (res.status === 400 && data.error === "Invalid input")) {
    throw new Error("Saved cart restore was not confirmed.");
  }
  return {
    ok: res.ok,
    status: res.status,
    accountChanged: res.status === 409 && data.code === "ACCOUNT_CHANGED",
    keptAccountQuantity: data.keptAccountQuantity === true,
    error: typeof data.error === "string" ? data.error : undefined,
    addable: typeof data.addable === "number" ? data.addable : null,
    inCart: typeof data.inCart === "number" ? data.inCart : 0,
    lineInCart: typeof data.lineInCart === "number" ? data.lineInCart : 0,
  };
}

async function mergeAnonymousCartIntoAccount(
  items: AnonymousCartItem[],
  accountSignal: AbortSignal,
  viewerId: string | null,
): Promise<{
  accountChanged: boolean;
  mergedCount: number;
  rejectedCount: number;
  retryableFailure: boolean;
  errors: string[];
  keptAccountQuantity: boolean;
  reducedForStock: boolean;
}> {
  let keptAccountQuantity = false;
  let reducedForStock = false;
  let accountChanged = false;
  const result = await mergeAnonymousCartItemsToAccount(items, async (item) => {
    return addAnonymousCartItemWithStockFallback(item, async quantity => {
      accountSignal.throwIfAborted();
      // Other workers may still be finishing their first batch. Do not
      // dispatch queued lines or stock retries once one detects a switch.
      if (accountChanged) return { ok: false, status: 409, addable: null, inCart: 0, lineInCart: 0 };
      const attempt = await restoreAccountLine(viewerId, item.listingId, quantity, item.selectedVariantOptionIds);
      if (attempt.accountChanged) accountChanged = true;
      if (attempt.ok) {
        if (attempt.keptAccountQuantity) keptAccountQuantity = true;
        else if (quantity < item.quantity) reducedForStock = true;
      }
      return attempt;
    });
  });

  if (!accountSignal.aborted) {
    // Reconcile against current storage. A slower attempt must not resurrect
    // cleared lines or remove a new guest edit from another tab.
    const settled = new Map(items
      .filter(item => !result.remainingItems.includes(item))
      .map(item => [item.lineKey, item]));
    const current = readAnonymousCartItems();
    const remaining = current.filter(item => {
      const original = settled.get(item.lineKey);
      return !original || original.addedAt !== item.addedAt || original.quantity !== item.quantity;
    });
    if (remaining.length < current.length) {
      if (remaining.length) writeAnonymousCartItems(remaining);
      else clearAnonymousCart();
    }
  }
  return { ...result, keptAccountQuantity, reducedForStock, accountChanged };
}

type CheckoutRollbackResult = {
  restoredSessionIds: string[];
  ok: boolean;
  retrySessionIds: string[];
  completedSessionIds: string[];
  processingSessionIds: string[];
};

type ResumeCheckoutResult =
  | "resumed"
  | "processing"
  | "absent"
  | "cleanup"
  | "failed"
  | "aborted";

async function rollbackCheckoutSessions(
  sessionIds: string[],
  accountSignal: AbortSignal,
  viewerId: string | null,
): Promise<CheckoutRollbackResult> {
  const uniqueSessionIds = [...new Set(sessionIds.filter(Boolean))];
  if (uniqueSessionIds.length === 0) {
    return {
      ok: true,
      restoredSessionIds: [],
      retrySessionIds: [],
      completedSessionIds: [],
      processingSessionIds: [],
    };
  }
  const restoredSessionIds: string[] = [];
  const retrySessionIds = new Set<string>();
  const completedSessionIds = new Set<string>();
  const processingSessionIds = new Set<string>();
  let allRestored = true;

  // The server deliberately caps each rollback request at 20 sessions. A cart
  // can span more sellers than that, so preserve the bound without stranding
  // the entire checkout behind a request the route will always reject.
  for (let offset = 0; offset < uniqueSessionIds.length; offset += 20) {
    if (accountSignal.aborted) {
      allRestored = false;
      for (const id of uniqueSessionIds.slice(offset)) retrySessionIds.add(id);
      break;
    }
    const batchSessionIds = uniqueSessionIds.slice(offset, offset + 20);
    let result: unknown;
    try {
      const response = await fetch("/api/cart/checkout/rollback", {
        redirect: "error",
        signal: checkoutSignal("payment", accountSignal),
        method: "POST",
        keepalive: true,
        headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
        body: JSON.stringify({ sessionIds: batchSessionIds }),
      });
      if (response.status === 401 || response.status === 409) {
        // No authenticated result for this batch. Leave it and every
        // remaining session unresolved for the original buyer.
        allRestored = false;
        for (const id of uniqueSessionIds.slice(offset)) retrySessionIds.add(id);
        break;
      }
      if (response.ok) result = await response.json().catch(() => null);
    } catch {
      // Best effort; the Stripe expiration webhook is still a fallback.
    }
    for (const [id, outcome] of checkoutRollbackOutcomes(batchSessionIds, result)) {
      if (outcome === "restored") {
        restoredSessionIds.push(id);
        continue;
      }
      allRestored = false;
      if (outcome === "paid") completedSessionIds.add(id);
      else if (outcome === "processing") processingSessionIds.add(id);
      else retrySessionIds.add(id);
    }
  }
  return {
    ok: allRestored,
    restoredSessionIds,
    retrySessionIds: [...retrySessionIds],
    completedSessionIds: [...completedSessionIds],
    processingSessionIds: [...processingSessionIds],
  };
}

function CartPage({ resetCart, afterClear, viewerId }: {
  resetCart: () => void;
  afterClear: boolean;
  viewerId: string | null;
}) {
  const [accountSignal] = React.useState(localAccountSignal);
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
  const { drafts: stepDrafts, step: stepQuantity } = useQuantitySteps(setQuantity);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  // Set when the cart itself could not be read, so an empty list means
  // "unknown" rather than "your cart is empty".
  const [cartLoadFailed, setCartLoadFailed] = React.useState(false);
  const [needsSignIn, setNeedsSignIn] = React.useState(false);
  const [newCheckoutEnabled, setNewCheckoutEnabled] = React.useState<
    boolean | null
  >(null);
  const [checkoutDisabledMessage, setCheckoutDisabledMessage] = React.useState<
    string | null
  >(null);

  // A checkout this buyer left open, which still holds their pieces. Looked up
  // before the first paint so a held piece never flashes as out of stock.
  const [heldCheckout, setHeldCheckout] = React.useState<HeldCheckout | null>(
    null,
  );
  // A serial checkout can lose at most one reply. Remember the group
  // even if we never received a single session handle.
  const missingReplyRef = React.useRef<{ groupId: string; sellerId: string; pickup: boolean } | null>(null);
  const [enteredAtPayment] = React.useState(() => !afterClear && searchParams.get("step") === "payment");
  const [checkingHeldCheckout, setCheckingHeldCheckout] = React.useState(!enteredAtPayment);
  // One owner for the checkout hold. A suspended read still blocks
  // cancellation and edits until a fresh status check takes over.
  const heldActionRef = React.useRef<"lookup" | "suspended" | "release" | null>(null);
  const [cancellingHeldCheckout, setCancellingHeldCheckout] =
    React.useState(false);

  // A selection belongs to this visit. Never silently add unselected makers
  // after a removal brings a large cart back below the limit.
  const [chosenMakers, setChosenMakers] = React.useState<string[] | null>(null);

  // per-seller gift state
  const [giftBySeller, setGiftBySeller] = React.useState<
    Record<string, CartGiftSelection>
  >({});
  const giftDrafts = React.useRef<Record<string, CartGiftSelection>>({});
  React.useEffect(() => {
    if (accountSignal.aborted) return;
    giftDrafts.current = restoreCartGifts(viewerId);
    setGiftBySeller(giftDrafts.current);
  }, [accountSignal, viewerId]);

  // A buyer can leave between makers. Persist the change before exposing
  // the next form, even if React never gets another render in this tab.
  function saveGiftDrafts(next: Record<string, CartGiftSelection>) {
    if (accountSignal.aborted || !routeActiveRef.current) return;
    giftDrafts.current = next;
    setGiftBySeller(next);
    saveCartGifts(viewerId, next);
  }

  function retirePaidGifts(sellerIds: string[]) {
    const next = { ...giftDrafts.current };
    if (!sellerIds.some(id => Object.hasOwn(next, id))) return;
    for (const id of sellerIds) delete next[id];
    saveGiftDrafts(next);
  }

  function retireRollbackGifts(held: HeldCheckout | ClientSecretEntry[], rollback: CheckoutRollbackResult) {
    const paid = new Set(rollback.completedSessionIds);
    if (!paid.size) return;
    retirePaidGifts(Array.isArray(held)
      ? held.filter(entry => paid.has(entry.sessionId)).map(entry => entry.sellerId)
      : held.sellerIds.filter((_, i) => paid.has(held.sessionIds[i])));
  }

  // Checkout step state
  const [step, setStep] = React.useState<CheckoutStep>("review");
  const [shippingAddress, setShippingAddress] =
    React.useState<ShippingAddress | null>(null);

  // Shipping rate selection per seller
  const [selectedRates, setSelectedRates] = React.useState<
    Record<string, SelectedShippingRate>
  >({});

  const [quoteRevisions, setQuoteRevisions] = React.useState<Record<string, number>>({});
  const [previousChoices, setPreviousChoices] = React.useState<Record<string, ShippingChoiceSummary>>({});

  // Embedded checkout state
  const [clientSecrets, setClientSecrets] = React.useState<ClientSecretEntry[]>(
    [],
  );
  // The first entry is the only form we can display. A completion callback
  // retires it, but the server decides which shops still need payment.
  const submittedPaymentRef = React.useRef<string | null>(null);
  const [completedSessionIds, setCompletedSessionIds] = React.useState<
    Set<string>
  >(() => new Set());
  const [creatingSession, setCreatingSession] = React.useState(false);
  const creatingSessionRef = React.useRef<boolean | "interrupted">(false);
  // Bumped when checkout starts and whenever the buyer goes back to change
  // the address or rates, so a checkout still being prepared for the old
  // details is cancelled instead of opening payment.
  const checkoutAttemptRef = React.useRef(0);
  const interruptedStep = React.useRef<CheckoutStep | null>(null);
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
      if (heldActionRef.current !== "release") heldActionRef.current = null;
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
  const [accountChanged, setAccountChanged] = React.useState(false);
  const [resumingCheckout, setResumingCheckout] = React.useState(false);
  // Loading rows and looking up a previous payment are independent. A
  // successful cart read cannot clear an unresolved payment lookup.
  const [resumeIssue, setResumeIssue] = React.useState<
    "retry" | "delivery" | "incomplete-paid" | "limited-paid" | "interrupted" | "rate-limit" | "sign-in" | "separate-paid" | "changed-hold"
    | { recentReceipt: string | null } | { receiptPath: string } | null
  >(null);
  // Keep this reminder on manual retries and automatic history restores.
  // It does not identify any shop, session or receipt.
  const paidBanner = resumeIssue === "incomplete-paid" || resumeIssue === "limited-paid";
  const activePaymentIdRef = React.useRef<string | null>(null);
  const [paymentView, setPaymentView] = React.useState(0);
  const paymentViewRef = React.useRef(0);
  const paymentRollbackRef = React.useRef<{ id: string; completed: boolean } | null>(null);
  // The step entrance plays when the step changes, not on a reload. The content
  // wrapper is keyed by step, so the entrance is part of that step's first
  // paint and never restarts over content already on screen.
  const [loadedStep] = React.useState(step);
  const [stepChanged, setStepChanged] = React.useState(false);
  if (step !== loadedStep && !stepChanged) setStepChanged(true);

  // Only the displayed payment may advance the sequence. Retire its ID
  // before updating React state, even for two completions in one tick.
  const activePaymentId = step === "payment" && !resumeIssue && !resumingCheckout
    ? clientSecrets[0]?.sessionId ?? null
    : null;
  React.useLayoutEffect(() => {
    activePaymentIdRef.current = activePaymentId;
    return () => { activePaymentIdRef.current = null; };
  }, [activePaymentId, paymentView]);
  // A recheck replaces the entire form, even when the step stays "payment".
  // Wait for the destination to mount before moving focus. A cart reload or
  // a late quote on an already visible step must not interrupt typing.
  const showingSkeleton = (loading && !hasLoadedCart) || checkingHeldCheckout || (creatingSession && step !== "shipping");
  const openingReceipt = !!resumeIssue && typeof resumeIssue === "object" && "receiptPath" in resumeIssue;
  const showingStatus = !openingReceipt && resumingCheckout && (!clientSecrets.length || step === "payment");
  // A status check unmounts its button. Return focus to the answer,
  // without moving it on passive cart discovery or a late cart refresh.
  const wasCheckingStatus = React.useRef(false);
  const focusTarget = showingStatus ? "checking"
    : resumeIssue ? "notice"
    : showingSkeleton ? "loading"
    : step === "review" && heldCheckout
      ? heldCheckout.cancellationPending
        ? heldCheckout.processingSessionIds ? "waiting" : "cancel"
        : "hold"
      : stepChanged ? step : null;
  React.useEffect(() => {
    if (focusTarget === "loading") return;
    const checked = wasCheckingStatus.current;
    wasCheckingStatus.current = focusTarget === "checking";
    if (!focusTarget || focusTarget === "checking" || (focusTarget === "hold" && !checked)) return;
    const notice = focusTarget === "notice";
    const hold = focusTarget === "hold" || focusTarget === "waiting" || focusTarget === "cancel";
    const cart = document.querySelector(notice ? "main[data-cart-recovery]"
      : hold ? "main[data-cart-held]" : "main[data-cart-steps]");
    const target = cart?.querySelector<HTMLElement>(notice ? "[data-cart-notice]"
      : hold ? "[data-cart-hold]" : '[aria-current="step"]');
    if (!cart || !target) return;
    // A slow reload can finish while the buyer is using the site header.
    if (document.activeElement && document.activeElement !== document.body && !cart.contains(document.activeElement)) return;
    target.focus({ preventScroll: true });
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    cart.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" });
  }, [focusTarget, activePaymentId]);

  // Undo for a removed line only makes sense on the Cart step: once checkout
  // moves on, a re-added line would not match the payment sessions it opens.
  // Leaving the step takes any Undo toast with it.
  const undoToastIds = React.useRef<number[]>([]);
  const [pendingUndos, setPendingUndos] = React.useState(0);
  React.useEffect(() => {
    const ids = undoToastIds.current;
    if (step !== "review") return;
    return () => ids.splice(0).forEach(dismiss);
  }, [step, dismiss]);

  const receiptMayBePartialRef = React.useRef(false);
  const clearCompletedCheckoutSessions = React.useCallback(() => {
    submittedPaymentRef.current = null;
    receiptMayBePartialRef.current = false;
    missingReplyRef.current = null;
    setCompletedSessionIds(new Set());
  }, []);

  const markCheckoutSessionCompleted = React.useCallback(
    (sessionId: string | undefined) => {
      if (!sessionId) return;
      resumeGenerationRef.current += 1;
      setCompletedSessionIds((prev) => {
        const next = new Set(prev);
        next.add(sessionId);
        return next;
      });
    },
    [],
  );

  function replaceWithCompletedCheckout(sessionIds: string[], skippedGiftSellerIds?: readonly string[]) {
    // Back can cancel a pending route change. Retire the payment form and
    // keep the same bounded receipt URL available until navigation succeeds.
    const receiptPath = checkoutReceiptPath(
      sessionIds[sessionIds.length - 1], sessionIds, receiptMayBePartialRef.current,
    );
    setResumeIssue({ receiptPath });
    setClientSecrets([]);
    clearCartSessionStorage({ includeAddress: true });
    const keep = new Set(skippedGiftSellerIds);
    const remaining = Object.fromEntries(items
      .map(item => item.listing.sellerId)
      .filter(id => keep.has(id) && Object.hasOwn(giftDrafts.current, id))
      .map(id => [id, giftDrafts.current[id]]));
    saveGiftDrafts(remaining);
    setHeldCheckout(null);
    router.replace(receiptPath);
  }

  function applyFailedRollbackRecovery(
    rollback: CheckoutRollbackResult,
    attemptedSecrets: ClientSecretEntry[],
  ): "processing" | "retry" | "completed" | "cleared" {
    const remaining = remainingCheckoutHold({
      sellerIds: attemptedSecrets.map(entry => entry.sellerId),
      sessionIds: attemptedSecrets.map(entry => entry.sessionId),
      ...(attemptedSecrets.some(entry => entry.paymentSeen) ? { paymentSeen: true } : {}),
    }, rollback, attemptedSecrets);
    if (rollback.processingSessionIds.length || rollback.retrySessionIds.length) {
      if (rollback.completedSessionIds.length) {
        retireRollbackGifts(attemptedSecrets, rollback);
        setCompletedSessionIds(current => new Set([...current, ...rollback.completedSessionIds]));
      }
      setClientSecrets([]);
      setHeldCheckout(remaining);
      setStep("review");
      router.replace("/cart", { scroll: false });
      return rollback.processingSessionIds.length ? "processing" : "retry";
    }
    if (rollback.completedSessionIds.length > 0) {
      replaceWithCompletedCheckout(rollback.completedSessionIds, remaining.releasedGiftSellerIds);
      return "completed";
    }
    setClientSecrets([]);
    setHeldCheckout(null);
    setStep("review");
    router.replace("/cart", { scroll: false });
    return "cleared";
  }

  async function resumeOpenCartCheckout(
    signal: AbortSignal,
    source: "check" | "handoff" = "check",
  ): Promise<ResumeCheckoutResult> {
    if (accountSignal.aborted || signal.aborted || !routeActiveRef.current || heldActionRef.current) return "aborted";
    heldActionRef.current = "lookup";
    // A manual check, history restore or maker handoff retires the panel.
    // A delayed completion must not attach to a new copy of the same session.
    if (step === "payment") {
      activePaymentIdRef.current = null;
      setPaymentView(++paymentViewRef.current);
    }
    const submitted = step === "payment" ? submittedPaymentRef.current : null;
    const missingReply = missingReplyRef.current;
    const separate = !missingReply && !submitted && step === "review" &&
      heldCheckout?.multipleCheckouts && heldCheckout.processingSessionIds?.length;
    const generation = ++resumeGenerationRef.current;
    setResumingCheckout(true);
    setError(null);
    try {
      const res = await fetch("/api/cart/checkout/resume", {
        // A hint only. Never send the browser's list of paid sessions.
        headers: {
          ...checkoutViewerHeaders(viewerId),
          ...(missingReply ? { "X-Checkout-Group": missingReply.groupId }
            : separate ? { "X-Checkout-Separate": "1" }
            : source === "handoff" && submitted ? { "X-Checkout-Handoff": "1" } : {}),
        },
        cache: "no-store",
        redirect: "error",
        signal: checkoutSignal("standard", signal),
      });
      if (generation !== resumeGenerationRef.current) return "aborted";
      if (res.status === 401) {
        setResumeIssue("sign-in");
        setNeedsSignIn(true);
        return "failed";
      }
      if (res.status === 429) {
        setResumeIssue(paidBanner ? "limited-paid" : "rate-limit");
        return "failed";
      }
      const data = await res.json();
      if (generation !== resumeGenerationRef.current) return "aborted";
      if (res.status === 409 && data?.code === "ACCOUNT_CHANGED") {
        setAccountChanged(true);
        return "failed";
      }
      if (res.status === 409 && data?.code === "SEPARATE_PAID_CHECKOUTS") {
        // This conflict has no IDs and cannot resolve an observed pending payment.
        setResumeIssue(submitted || heldCheckout?.processingSessionIds?.length || (heldCheckout?.multipleCheckouts && completedSessionIds.size)
          ? "retry" : "separate-paid");
        return "failed";
      }
      if (!res.ok) throw new Error(data?.error || "Could not resume checkout.");
      // Never filter away a malformed payment and interpret what remains
      // as permission to start over. The server returns all three lists.
      // The endpoint finds the account's current attempt. Another tab may
      // have started a different one while this payment page was cached.
      const expectedId = step === "payment" ? clientSecrets[0]?.sessionId : null;
      // A banner also identifies a specific attempt. When its last hold
      // expires, the account lookup may fall back to a previous purchase.
      // A sibling can finish or expire, but an unrelated result cannot
      // replace the checkout the buyer chose to continue.
      const changedCheckout = () => {
        // A stale open banner can be refreshed deliberately. A submitted
        // or processing payment still needs an answer for its own session.
        const canReview = !expectedId && !completedSessionIds.size && !heldCheckout?.cleanupOnly &&
          !heldCheckout?.processingSessionIds && !heldCheckout?.multipleCheckouts;
        setResumeIssue(canReview ? "changed-hold" : "retry");
        return "failed" as const;
      };
      const matchesBanner = (ids: Set<string>) =>
        !heldCheckout || heldCheckout.sessionIds.some(id => ids.has(id));
      // Keep the orders reminder across refreshes. Only this group's
      // verified session IDs can affect progress, payment or receipts.
      const paymentSeen = paidBanner || data.paymentSeen === true || heldCheckout?.paymentSeen ||
        (step === "payment" && clientSecrets[0]?.paymentSeen);
      // Keep session identity and the observed choice even if another tab
      // temporarily splits the lookup across independent checkout groups.
      const previous = new Map<string, { sellerId: string; pickup?: boolean; unitCount?: number; secret?: string; resumed?: boolean }>();
      if (expectedId) {
        for (const form of clientSecrets) previous.set(form.sessionId, { ...form, pickup: form.pickup === true });
      } else if (heldCheckout) {
        heldCheckout.sessionIds.forEach((id, i) => previous.set(id, {
          sellerId: heldCheckout.sellerIds[i], pickup: heldCheckout.pickupBySession?.get(id),
        }));
      }
      const pickupBySession = new Map<string, boolean>();
      const cancellingSeparate = heldCheckout?.multipleCheckouts && completedSessionIds.size > 0;
      function reconcilePending(
        held: HeldCheckout,
        entries: { sellerId: string; sessionId: string }[],
        processing: readonly string[],
        completed: string[],
      ): ResumeCheckoutResult {
        const next = reconcileSeparateCancellation(held, entries, processing, completed);
        if (!next) throw new Error("Could not verify remaining checkouts.");
        if (completed.length) {
          retirePaidGifts(held.sellerIds.filter((_, i) => completed.includes(held.sessionIds[i])));
          setCompletedSessionIds(new Set([...completedSessionIds, ...completed]));
        }
        setHeldCheckout(next.sessionIds.length ? next : null);
        setResumeIssue(next.sessionIds.length ? null : "separate-paid");
        return processing.length ? "processing" : "cleanup";
      }
      if (data.separateStatus !== undefined) {
        const status = separate && separatePaymentStatus(heldCheckout, data);
        if (!status) return changedCheckout();
        const { paid, remaining } = status;
        retirePaidGifts(paid);
        const next = remaining.sessionIds.length ? remaining : null;
        setHeldCheckout(next && cancellingSeparate ? { ...next, multipleCheckouts: true, cleanupOnly: true } : next);
        setResumeIssue(next ? null : "separate-paid");
        return next?.processingSessionIds ? "processing" : "cleanup";
      }
      if (data.separateCheckouts !== undefined) {
        // This response has no group match. It cannot resolve a lost POST.
        if (missingReply) return changedCheckout();
        const held = heldCheckoutFromResume(data);
        if (held?.multipleCheckouts && cancellingSeparate) {
          return reconcilePending(heldCheckout, held.sessionIds.map((sessionId, i) => ({
            sessionId, sellerId: held.sellerIds[i],
          })), held.processingSessionIds ?? [], []);
        }
        if (!held?.multipleCheckouts || submitted || completedSessionIds.size ||
            (expectedId && !held.sessionIds.includes(expectedId)) ||
            heldCheckout?.processingSessionIds?.some(id => !held.processingSessionIds?.includes(id))) throw new Error("Could not verify separate checkouts.");
        if (!matchesBanner(new Set(held.sessionIds))) return changedCheckout();
        // Do not expand a cancellation to a checkout started in another tab.
        if (heldCheckout?.cancellationPending && held.sessionIds.some(id => !previous.has(id))) {
          return changedCheckout();
        }
        for (const [i, id] of held.sessionIds.entries()) {
          const known = previous.get(id);
          if (known && known.sellerId !== held.sellerIds[i]) return changedCheckout();
          if (known?.pickup !== undefined) pickupBySession.set(id, known.pickup);
        }
        setResumeIssue(null);
        setClientSecrets([]);
        clearCompletedCheckoutSessions();
        setHeldCheckout({
          ...held,
          ...(heldCheckout?.cancellationPending ? { cancellationPending: true } : {}),
          ...(paymentSeen ? { paymentSeen: true } : {}),
          ...(pickupBySession.size ? { pickupBySession } : {}),
        });
        setStep("review");
        router.replace("/cart", { scroll: false });
        return held.processingSessionIds ? "processing" : "cleanup";
      }
      const resumedSecrets: ClientSecretEntry[] = data.clientSecrets;
      const resumedCompletedIds: string[] = data.completedSessionIds;
      const resumedProcessingSessions: { sellerId: string; sessionId: string }[] = data.processingSessions;
      const ids = new Set<string>();
      function acceptId(id: string) {
        if (!isCheckoutSessionId(id) || ids.has(id)) return false;
        ids.add(id);
        return true;
      }
      const pendingSellers = new Set<string>();
      function acceptSeller(entry: { sellerId: string; sessionId: string }) {
        if (typeof entry?.sellerId !== "string" || !entry.sellerId.trim() ||
            pendingSellers.has(entry.sellerId) || !acceptId(entry.sessionId)) return false;
        pendingSellers.add(entry.sellerId);
        return true;
      }
      const address = data.shippingAddress;
      // A handle-only result can lead only to the processing or cleanup
      // paths below. Older servers return full entries even for those paths.
      const holdOnly = data.holdOnly === true;
      if (
        data.verificationRequired === true ||
        (data.holdOnly !== undefined && !holdOnly) ||
        !Array.isArray(resumedSecrets) ||
        (holdOnly && (address !== null || !resumedSecrets.length)) ||
        !resumedSecrets.every(entry => acceptSeller(entry) && (holdOnly
          ? entry.secret === undefined && entry.sellerName === undefined && entry.pickup === undefined && entry.unitCount === undefined
          : (entry.pickup === undefined || entry.pickup === true) &&
            (entry.unitCount === undefined || (Number.isSafeInteger(entry.unitCount) && entry.unitCount > 0)) &&
            typeof entry.sellerName === "string" && entry.sellerName.length > 0 &&
            clientSecretMatchesSession(entry.sessionId, entry.secret))) ||
        !Array.isArray(resumedCompletedIds) || !resumedCompletedIds.every(acceptId) ||
        !Array.isArray(resumedProcessingSessions) || !resumedProcessingSessions.every(acceptSeller) ||
        (address !== null && (!resumedSecrets.length || !validCheckoutDestination(address)))
      ) throw new Error("Could not verify checkout status.");
      if (cancellingSeparate) {
        return reconcilePending(heldCheckout, [...resumedSecrets, ...resumedProcessingSessions],
          resumedProcessingSessions.map(entry => entry.sessionId), resumedCompletedIds);
      }
      if (ids.size > 0 && (missingReply ? data.checkoutGroupMatches !== true : !matchesBanner(ids))) {
        return changedCheckout();
      }
      // Stale reads can still show a submitted form as open. Preserve
      // that submission across retries until the same payment is settled
      // or explicitly processing, even if a webhook removed its lock.
      const processing = resumedProcessingSessions.map(entry => entry.sessionId);
      const awaiting = submitted ? [submitted] : heldCheckout?.processingSessionIds ?? [];
      if ((expectedId && !ids.has(expectedId)) ||
          [...completedSessionIds].some(id => !resumedCompletedIds.includes(id)) ||
          awaiting.some(id => !resumedCompletedIds.includes(id) && !processing.includes(id))) {
        setResumeIssue("retry");
        return "failed";
      }
      // The server can reorder shops or omit an expired, unsubmitted
      // form. Do not substitute another checkout, including after a wait
      // when we have deliberately discarded the payment credentials.
      const pendingShops = [...resumedSecrets, ...resumedProcessingSessions];
      const changedShop = (previous.size > 0 || !!missingReply) && pendingShops.some(entry => {
        const known = previous.get(entry.sessionId);
        if (known) return known.sellerId !== entry.sellerId;
        return entry.sellerId !== missingReply?.sellerId;
      });
      if (changedShop) return changedCheckout();
      // A handle-only response deliberately omits pickup. Preserve a known
      // choice across waits, including a lost POST verified by group and shop.
      for (const entry of resumedSecrets) {
        const prior = previous.get(entry.sessionId);
        // changedShop already verified the only permitted unknown seller.
        let pickup = prior ? prior.pickup : missingReply?.pickup;
        if (!holdOnly) {
          if (expectedId && prior?.secret !== entry.secret) throw new Error("Could not verify checkout form.");
          if (prior?.unitCount !== undefined && entry.unitCount !== undefined && prior.unitCount !== entry.unitCount)
            throw new Error("Could not verify checkout quantity.");
          if (pickup !== undefined && pickup !== (entry.pickup === true)) {
            setResumeIssue("delivery");
            return "failed";
          }
          pickup = entry.pickup === true;
        }
        if (pickup !== undefined) pickupBySession.set(entry.sessionId, pickup);
      }
      // Separate groups have independent receipts. A missing unrelated shop
      // does not make this group's history incomplete.
      const missingShop = !heldCheckout?.multipleCheckouts && [...previous.keys()].some(id => !ids.has(id));
      receiptMayBePartialRef.current ||= missingShop || data.receiptMayBePartial === true;
      if (submitted) submittedPaymentRef.current = null;
      missingReplyRef.current = null;
      setResumeIssue(null);
      // Older servers can omit shop IDs or return a payable form for a
      // shop already paid in this group. Keep only recovery handles then.
      const participants = new Set(pendingSellers);
      const paidSellers: unknown = data.completedSellerIds;
      const verifiedSellers: string[] = Array.isArray(paidSellers) &&
        paidSellers.length <= resumedCompletedIds.length &&
        paidSellers.every(id => typeof id === "string" && id.trim() && !participants.has(id))
        ? paidSellers : [];
      const paidHere = resumedCompletedIds.flatMap(id => previous.get(id)?.sellerId ?? []);
      const paidShops = new Set([...paidHere, ...verifiedSellers]);
      const paidShopPending = paidHere.some(id => pendingSellers.has(id)) ||
        (resumedCompletedIds.length > 0 && Array.isArray(paidSellers) &&
          paidSellers.some(id => pendingSellers.has(id)));
      receiptMayBePartialRef.current ||= paidShopPending;
      if (pendingShops.length && !paidShopPending) retirePaidGifts([...paidShops]);
      for (const id of paidShops) participants.add(id);

      // Carry local expiry evidence only while the same sessions are
      // accounted for. An extra payment could belong to the released shop.
      const released = heldCheckout?.releasedGiftSellerIds &&
        ids.size === heldCheckout.sessionIds.length + completedSessionIds.size &&
        heldCheckout.sessionIds.every(id => ids.has(id))
        ? heldCheckout.releasedGiftSellerIds.filter(id => !participants.has(id)) : undefined;
      const skipped: unknown = data.skippedGiftSellerIds;
      let skippedGiftSellerIds = released;
      if (!receiptMayBePartialRef.current) {
        if (Array.isArray(skipped) && participants.size === ids.size &&
            skipped.every(id => typeof id === "string" && id.trim() && !participants.has(id))) {
          skippedGiftSellerIds = skipped;
        } else if (expectedId && ids.size === previous.size + completedSessionIds.size) {
          skippedGiftSellerIds = clientSecrets[0].skippedGiftSellerIds?.filter(id => !participants.has(id));
        }
      }
      const cancellationPending = heldCheckout?.cancellationPending;
      if (processing.length || (resumedSecrets.length && (cancellationPending || !address || paidShopPending))) {
        // Only retain handles and known delivery modes, never credentials.
        setClientSecrets([]);
        setCompletedSessionIds(new Set(resumedCompletedIds));
        setHeldCheckout({
          sellerIds: pendingShops.map(entry => entry.sellerId),
          sessionIds: pendingShops.map(entry => entry.sessionId),
          cleanupOnly: true,
          ...(cancellationPending ? { cancellationPending: true } : {}),
          ...(pickupBySession.size ? { pickupBySession } : {}),
          ...(processing.length ? { processingSessionIds: processing } : {}),
          ...(paymentSeen ? { paymentSeen: true } : {}),
          ...(skippedGiftSellerIds?.length ? { releasedGiftSellerIds: skippedGiftSellerIds } : {}),
        });
        setStep("review");
        router.replace("/cart", { scroll: false });
        if (processing.length) return "processing";
        if (cancellationPending) return "cleanup";
        setError(
          paidShopPending
            ? "A shop you’ve already paid still has an open checkout. Check your orders before cancelling."
            : "We couldn’t confirm the payment or delivery details for every shop in this checkout. Cancel it before starting again.",
        );
        return "cleanup";
      }
      if (resumedSecrets.length === 0 && resumedCompletedIds.length > 0) {
        // A fresh URL has no checkout identity. The account lookup can fall
        // back to a previous purchase after an unrelated hold expires.
        if (!expectedId && !heldCheckout && !completedSessionIds.size && !missingReply) {
          setResumeIssue({
            recentReceipt: checkoutReceiptPath(
              resumedCompletedIds[resumedCompletedIds.length - 1], resumedCompletedIds, receiptMayBePartialRef.current,
            ),
          });
          return "resumed";
        }
        // Replace, or Back from the receipt lands here and bounces straight back.
        replaceWithCompletedCheckout(resumedCompletedIds, skippedGiftSellerIds);
        return "resumed";
      }
      if (paymentSeen && !resumedSecrets.length) {
        setResumeIssue({ recentReceipt: null });
        return "failed";
      }
      if (!data.shippingAddress || resumedSecrets.length === 0) {
        // A reload loses the identity of the checkout. An empty lookup
        // cannot establish that no charge went through. Keep orders and
        // recheck available until the buyer chooses a fresh review.
        if (enteredAtPayment && !heldCheckout) {
          setResumeIssue("changed-hold");
          return "failed";
        }
        setHeldCheckout(null);
        setClientSecrets([]);
        clearCompletedCheckoutSessions();
        setStep("review");
        router.replace("/cart", { scroll: false });
        setError(
          "That checkout is no longer available. If you submitted payment, check your orders before paying again.",
        );
        // The lookup says nothing about current stock. Refresh only
        // the review, without replaying any guest-cart writes.
        refreshCartReview(true);
        return "absent";
      }
      setHeldCheckout(null);
      setShippingAddress({ ...address, line2: address.line2 ?? "", phone: address.phone ?? "" });
      setClientSecrets(resumedSecrets.map(entry => ({
        ...entry,
        ...(paymentSeen ? { paymentSeen: true } : {}),
        unitCount: entry.unitCount ?? previous.get(entry.sessionId)?.unitCount,
        resumed: !submitted || previous.get(entry.sessionId)?.resumed === true,
        partialHistory: receiptMayBePartialRef.current,
        skippedGiftSellerIds,
      })));
      setCompletedSessionIds(new Set(resumedCompletedIds));
      setStep("payment");
      if (!submitted) router.replace("/cart?step=payment", { scroll: false });
      return "resumed";
    } catch {
      if (generation !== resumeGenerationRef.current || signal.aborted || accountSignal.aborted) return "aborted";
      setResumeIssue(paidBanner ? "incomplete-paid" : "retry");
      return "failed";
    } finally {
      if (generation === resumeGenerationRef.current && !signal.aborted && !accountSignal.aborted) {
        heldActionRef.current = null;
        setResumingCheckout(false);
      }
    }
  }

  // A cached page may contain a form OR an outstanding read. Retire
  // both before the page freezes. Never cancel a session on navigation.
  React.useEffect(() => {
    function suspendPayment() {
      if (accountSignal.aborted || !routeActiveRef.current || paymentRollbackRef.current) return;
      // A POST may already have reserved stock. Keep its result for
      // verification, but don't start another shop while we're away.
      if (creatingSessionRef.current) creatingSessionRef.current = "interrupted";
      if (!activePaymentIdRef.current && heldActionRef.current !== "lookup") return;
      resumeGenerationRef.current += 1;
      heldActionRef.current = "suspended";
      activePaymentIdRef.current = null;
      setResumingCheckout(true);
    }
    function recheckPayment(event: PageTransitionEvent) {
      if (accountSignal.aborted || !routeActiveRef.current || paymentRollbackRef.current) return;
      // A persisted return can be the first event we see. Interrupt any
      // in-flight creation or lookup just as we would on pagehide.
      if (event.persisted && heldActionRef.current !== "suspended") suspendPayment();
      if (heldActionRef.current !== "suspended") return;
      heldActionRef.current = null;
      // Always fetch current status, even after a maker handoff.
      void resumeOpenCartCheckout(routeSignal());
    }
    window.addEventListener("pagehide", suspendPayment);
    window.addEventListener("pageshow", recheckPayment);
    return () => {
      window.removeEventListener("pagehide", suspendPayment);
      window.removeEventListener("pageshow", recheckPayment);
    };
  });

  async function findHeldCheckout(signal: AbortSignal, knownHold = false) {
    const attempt = checkoutAttemptRef.current;
    const current = () => !signal.aborted && routeActiveRef.current && !accountSignal.aborted &&
      attempt === checkoutAttemptRef.current;
    try {
      const res = await fetch("/api/cart/checkout/resume?open=1", {
        headers: checkoutViewerHeaders(viewerId),
        cache: "no-store",
        redirect: "error",
        signal: checkoutSignal("standard", signal),
      });
      if (res.status === 409 && (await res.json().catch(() => null))?.code === "ACCOUNT_CHANGED") {
        if (current()) setAccountChanged(true);
        return;
      }
      if (!res.ok) throw new Error("Checkout lookup failed");
      const data = await res.json();
      if (!current()) return;
      // Older discovery responses included paid IDs and could omit a shop
      // on provider failure. Recheck before offering edits or cancellation.
      const completed = data?.completedSessionIds;
      if (completed !== undefined && (!Array.isArray(completed) || completed.length > 0)) {
        // No current group binding. Require a fresh check without claiming
        // payment or using these IDs for progress, receipts or cancellation.
        setResumeIssue("retry");
        return;
      }
      const held = heldCheckoutFromResume(data);
      if (!held) {
        const empty = Array.isArray(data?.clientSecrets) && data.clientSecrets.length === 0 &&
          (data.processingSessions === undefined ||
            (Array.isArray(data.processingSessions) && data.processingSessions.length === 0));
        if (empty && data.verificationRequired === true && data.separateCheckouts === undefined) {
          if (data.paymentSeen === true) setResumeIssue("incomplete-paid");
          else if (data.paidCheckout === true) setResumeIssue({ recentReceipt: null });
          else setResumeIssue("retry");
          return;
        }
        if (knownHold || !empty || data?.verificationRequired === true || data?.separateCheckouts !== undefined) setResumeIssue("retry");
        return;
      }
      setHeldCheckout(held);
      setStep("review");
      router.replace("/cart", { scroll: false });
    } catch {
      // Optional on initial load. A known conflict needs a complete check
      // even if the short banner lookup failed or found nothing.
      if (knownHold && current()) setResumeIssue("retry");
    } finally {
      if (!signal.aborted) setCheckingHeldCheckout(false);
    }
  }

  // Cancel, quantity changes and price acceptance all release the same
  // stock. Only a fully released, unpaid checkout may proceed to a cart edit.
  async function releaseCartHold(held: HeldCheckout): Promise<boolean> {
    if (heldActionRef.current || held.processingSessionIds || !routeActiveRef.current) return false;
    heldActionRef.current = "release";
    try {
      const rollback = await rollbackCheckoutSessions([...held.sessionIds], accountSignal, viewerId);
      if (!routeActiveRef.current || accountSignal.aborted) return false;
      const finished = new Set([...completedSessionIds, ...rollback.completedSessionIds]);
      const remaining = remainingCheckoutHold(held, rollback);
      if (rollback.completedSessionIds.length) retireRollbackGifts(held, rollback);
      if (rollback.processingSessionIds.length || rollback.retrySessionIds.length) {
        for (const id of rollback.completedSessionIds) markCheckoutSessionCompleted(id);
        setHeldCheckout(remaining);
        setError(rollback.processingSessionIds.length
          ? "A payment is still processing. Check its status before changing the cart."
          : "This checkout may still be open. Try cancelling it again before changing the cart.");
        return false;
      }
      // The paid shop was deliberately omitted from the banner session IDs.
      // Releasing the others cannot identify its receipt or clear its payment.
      if (held.paymentSeen) {
        setHeldCheckout(null);
        setResumeIssue({ recentReceipt: null });
        return false;
      }
      if (finished.size) {
        if (held.multipleCheckouts) {
          // Separate attempts have separate receipts. Never combine their IDs.
          router.replace("/account/orders");
        } else {
          replaceWithCompletedCheckout([...finished], remaining.releasedGiftSellerIds);
        }
        return false;
      }
      setHeldCheckout(null);
      return true;
    } finally {
      heldActionRef.current = null;
    }
  }

  async function cancelHeldCheckout() {
    if (!heldCheckout || heldActionRef.current || !routeActiveRef.current || heldCheckout.processingSessionIds) return;
    setCancellingHeldCheckout(true);
    setError(null);
    try {
      if (!(await releaseCartHold(heldCheckout)) || !routeActiveRef.current || accountSignal.aborted) return;
      await load();
      if (routeActiveRef.current) notifyCartUpdated();
    } finally {
      setCancellingHeldCheckout(false);
    }
  }

  // Mount-time URL restoration
  React.useEffect(() => {
    if (accountSignal.aborted) return;
    const controller = new AbortController();
    clearCartSessionStorage({ includeAddress: true });

    const requestedStep = searchParams.get("step");
    const urlStep = afterClear ? null : requestedStep;
    if (afterClear && requestedStep) router.replace("/cart", { scroll: false });
    if (urlStep === "address") {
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

  React.useEffect(() => {
    function handleLocalAccountStateCleared() {
      // Invalidate continuations synchronously, then remount the entire
      // checkout, including child address, gift, rate and payment forms.
      routeActiveRef.current = false;
      routeAbortRef.current?.abort();
      loadRequestRef.current += 1;
      checkoutAttemptRef.current += 1;
      resumeGenerationRef.current += 1;
      activePaymentIdRef.current = null;
      resetCart();
    }
    if (accountSignal.aborted) {
      handleLocalAccountStateCleared();
      return;
    }
    accountSignal.addEventListener("abort", handleLocalAccountStateCleared);
    return () => accountSignal.removeEventListener("abort", handleLocalAccountStateCleared);
  }, [accountSignal, resetCart]);

  // While a reload, a quantity change or a removal is in flight, quantity
  // and Remove controls wait, so two updates (and their reloads) cannot race.
  const holdActionBusy =
    loading || creatingSession || resumingCheckout || cancellingHeldCheckout || acceptingPrices || pendingUndos > 0 ||
    removingIds.size > 0 || pendingQuantities.size > 0 || stepDrafts.size > 0;

  // Back and Forward change the URL without remounting, so the step follows it.
  const urlStep = searchParams.get("step");
  const lastUrlStepRef = React.useRef(urlStep);
  React.useEffect(() => {
    if (openingReceipt || lastUrlStepRef.current === urlStep) return;
    lastUrlStepRef.current = urlStep;
    const stepFromUrl: CheckoutStep =
      urlStep === "address" || urlStep === "shipping" || urlStep === "payment"
        ? urlStep
        : "review";
    if (interruptedStep.current) {
      // More history changes can arrive while the first cancellation settles.
      interruptedStep.current = stepFromUrl;
      setStep(stepFromUrl);
      return;
    }
    if (stepFromUrl === step) return;
    // History must respect pending edits and existing checkout holds.
    if (step === "review" && (holdActionBusy || cartLoadFailed || checkingHeldCheckout || heldCheckout || resumeIssue)) {
      router.replace("/cart", { scroll: false });
      return;
    }
    if (step === "payment") {
      // Leaving payment must release the hold, as "Back to shipping" does. Once a
      // payment has gone through, that button refuses, so stay put.
      if (completedSessionIds.size > 0 || submittedPaymentRef.current) {
        router.replace("/cart?step=payment", { scroll: false });
        return;
      }
      void handleReturnToShippingFromPayment();
      return;
    }
    if (step === "shipping" && creatingSessionRef.current) {
      // Defer the next read until any stock held by this attempt is released.
      interruptedStep.current = stepFromUrl;
      checkoutAttemptRef.current += 1;
    }
    // A history round trip must not make the old token payable while
    // the new shipping choices are still loading.
    if (step === "shipping") setSelectedRates({});
    if (stepFromUrl === "review" && !interruptedStep.current) refreshCartReview();
    setStep(stepFromUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlStep, openingReceipt]);

  // Safety guards
  React.useEffect(() => {
    if (openingReceipt) return;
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
  }, [step, shippingAddress, clientSecrets, resumingCheckout, openingReceipt]);

  // Do not let a deep link or stale client-side navigation send someone
  // through address and rate selection when new Checkout Sessions are closed.
  // Existing sessions remain resumable and payable.
  React.useEffect(() => {
    if (
      openingReceipt ||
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
    openingReceipt,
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

  async function load(mode: "restore" | "readOnly" = "restore"): Promise<CartItem[] | undefined> {
    if (!routeActiveRef.current) return;
    // Two reloads can overlap, as when Undo lands during another line's save.
    // Only the newest may write, or an older answer could hide a restored line.
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    const isStale = () =>
      !routeActiveRef.current || requestId !== loadRequestRef.current;
    setLoading(true);
    if (mode === "restore") setError(null);
    setCartLoadFailed(false);
    try {
      const anonymousItems = readAnonymousCartItems();
      const res = await fetch("/api/cart", { headers: checkoutViewerHeaders(viewerId), cache: "no-store", redirect: "error", signal: checkoutSignal("standard", accountSignal) });
      if (isStale()) return;
      if (res.status === 401) {
        setNeedsSignIn(true);
        setNewCheckoutEnabled(null);
        setCheckoutDisabledMessage(null);
        setItems(cartItemsFromAnonymous(anonymousItems));
        return;
      }
      // Cleared only once the server answers, so a reload never flashes the
      // signed-in layout over a signed-out cart.
      setNeedsSignIn(false);
      const data = await res.json().catch(() => ({}));
      if (isStale()) return;
      if (res.status === 409 && data?.code === "ACCOUNT_CHANGED") {
        setAccountChanged(true);
        return;
      }
      if (!res.ok) {
        throw new Error(data?.error || "Failed to load cart");
      }
      if (!Array.isArray(data?.items)) throw new Error("Could not verify your cart. Please retry.");
      applyCheckoutAvailability(data);

      if (mode === "restore" && anonymousItems.length > 0) {
        const mergeResult = await mergeAnonymousCartIntoAccount(anonymousItems, accountSignal, viewerId);
        if (accountSignal.aborted) return;
        // A restore already sent may have committed even after this load
        // became obsolete. Notify counts, but don't overwrite the new page.
        if (mergeResult.mergedCount > 0 || mergeResult.rejectedCount > 0) {
          notifyCartUpdated();
        }
        if (isStale()) return;
        if (mergeResult.accountChanged) {
          setAccountChanged(true);
          return;
        }
        if (mergeResult.retryableFailure) {
          setCartLoadFailed(true);
          setError(
            mergeResult.errors[0] ??
              "Saved cart items could not be restored right now.",
          );
        } else if (mergeResult.rejectedCount > 0) {
          setError(mergeResult.errors.join(" "));
        }
        const refreshed = await fetch("/api/cart", { headers: checkoutViewerHeaders(viewerId), cache: "no-store", redirect: "error", signal: checkoutSignal("standard", accountSignal) });
        if (!refreshed.ok) {
          const data = await refreshed.json().catch(() => ({}));
          if (refreshed.status === 409 && data?.code === "ACCOUNT_CHANGED") {
            if (!isStale()) setAccountChanged(true);
            return;
          }
          throw new Error(data?.error || "Failed to load cart");
        }
        const refreshedData = await refreshed.json();
        if (isStale()) return;
        if (!Array.isArray(refreshedData?.items)) throw new Error("Could not verify your cart. Please retry.");
        applyCheckoutAvailability(refreshedData);
        setItems(refreshedData.items);
        if (mergeResult.keptAccountQuantity || mergeResult.reducedForStock) {
          toast([
            mergeResult.keptAccountQuantity && "For matching items, we kept your account quantities.",
            mergeResult.reducedForStock && "Some items had less stock available.",
            "Check quantities before checkout.",
          ].filter(Boolean).join(" "), "info");
        }
        return mergeResult.retryableFailure ? undefined : refreshedData.items;
      }

      if (isStale()) return;
      setItems(data.items);
      return data.items;
    } catch (e) {
      if (isStale()) return;
      setError(e instanceof DOMException && e.name === "TimeoutError"
        ? "Your cart took too long to load. Please try again."
        : (e as Error).message || "Failed to load cart");
      setCartLoadFailed(true);
    } finally {
      if (!isStale()) {
        setLoading(false);
        setHasLoadedCart(true);
      }
    }
  }

  // A remote change may arrive mid-save or while a stale read is in
  // flight. Coalesce those events and refresh only on a settled review.
  const [remoteChange, setRemoteChange] = React.useState(false);
  const latestLoad = React.useRef(load);
  React.useEffect(() => {
    latestLoad.current = load;
  });
  React.useEffect(() => {
    void latestLoad.current();
    return subscribeCartUpdated(() => setRemoteChange(true), { remoteOnly: true });
  }, []);
  const canRefreshReview = step === "review" && !holdActionBusy && !checkingHeldCheckout &&
    !rollingBackCheckout && !resumeIssue && !cartLoadFailed;
  React.useEffect(() => {
    if (!remoteChange || !canRefreshReview) return;
    setRemoteChange(false);
    // Never retry a saved guest-cart mutation on a notification.
    void latestLoad.current("readOnly");
  }, [remoteChange, canRefreshReview]);

  function refreshCartReview(keepMessage = false) {
    // History and in-page navigation both invalidate the old review. Hide
    // stale controls while re-reading, without replaying a guest merge.
    setHasLoadedCart(false);
    setRemoteChange(false);
    if (!keepMessage) setError(null);
    void latestLoad.current("readOnly");
  }

  function invalidateCheckout() {
    clearCartSessionStorage();
    setSelectedRates({});
    setClientSecrets([]);
    clearCompletedCheckoutSessions();
  }

  // Both quantity edits and price confirmations can commit before a reply
  // is lost. Only an explicit acknowledgement permits another write.
  async function updateCartLine(body: { cartItemId: string; quantity: number } & (
    { expectedQuantity: number } | { acceptPrice: { cents: number; version: number } }
  )) {
    try {
      const res = await fetch("/api/cart/update", {
        redirect: "error",
        signal: checkoutSignal("standard", accountSignal),
        method: "POST",
        headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (res.status === 409 && data?.code === "ACCOUNT_CHANGED") setAccountChanged(true);
      if (res.ok && data?.ok === true) return { ok: true } as const;
      if (!res.ok && typeof data?.error === "string") return { ok: false, error: data.error } as const;
    } catch {
      // The cart read below is authoritative. Never replay an ambiguous edit.
    }
    return { ok: false, error: undefined } as const;
  }

  async function setQuantity(cartItemId: string, quantity: number, expectedQuantity: number) {
    if (!routeActiveRef.current) return false;
    setError(null);
    if (needsSignIn) {
      const result = updateAnonymousCartItem(cartItemId, quantity);
      if (!result.ok) {
        if (result.stockChanged) {
          setItems(cartItemsFromAnonymous(result.items));
          setError("Your cart changed. Check the available quantities and try again.");
        } else {
          setError("Could not update your saved cart in this browser.");
        }
        return false;
      }
      setItems(cartItemsFromAnonymous(result.items));
      notifyCartUpdated();
      invalidateCheckout();
      return true;
    }

    if (heldCheckout?.processingSessionIds || heldCheckout?.multipleCheckouts || heldCheckout?.paymentSeen) return false;
    setPendingQuantities((current) =>
      new Map(current).set(cartItemId, quantity),
    );
    try {
      if (heldCheckout && (!(await releaseCartHold(heldCheckout)) || !routeActiveRef.current || accountSignal.aborted)) return false;
      const result = await updateCartLine({ cartItemId, quantity, expectedQuantity });
      if (!routeActiveRef.current || accountSignal.aborted) return false;
      if (!result.ok) {
        // A dropped response can follow a committed write. Read back once,
        // without replaying this request or sending queued edits.
        invalidateCheckout();
        const latest = await load("readOnly");
        if (!latest || !routeActiveRef.current || accountSignal.aborted) return false;
        notifyCartUpdated();
        if (result.error) setError(result.error);
        else toast("Cart refreshed. Check your items before continuing.", "info");
        return false;
      }
      let removedFromStorage = true;
      if (quantity === 0) {
        // A lost restore response can leave this exact option pending in
        // browser storage. Remove it before load() can add it back.
        const removed = items.find(item => item.id === cartItemId);
        if (removed) {
          const key = anonymousCartLineKey(removed.listing.id, removed.selectedVariantOptionIds);
          const saved = readAnonymousCartItems();
          if (saved.some(item => item.lineKey === key)) {
            removedFromStorage = updateAnonymousCartItem(key, 0).ok;
          }
        }
      }
      invalidateCheckout();
      let confirmed = removedFromStorage;
      if (removedFromStorage) {
        const latest = await load();
        if (!routeActiveRef.current || accountSignal.aborted) return false;
        // Only drain more stepper presses if this write is still current.
        confirmed = !!latest && (quantity === 0
          ? !latest.some(item => item.id === cartItemId)
          : latest.some(item => item.id === cartItemId && item.quantity === quantity));
        if (latest && !confirmed) setError("Your cart changed. Check the latest quantities before continuing.");
      } else {
        setItems(current => current.filter(item => item.id !== cartItemId));
        toast("Removed from your account. A saved copy in this browser may return on refresh.", "error");
      }
      if (!routeActiveRef.current) return false;
      notifyCartUpdated();
      return confirmed;
    } catch (e) {
      if (!routeActiveRef.current || accountSignal.aborted) return false;
      setError((e as Error).message || "Could not update your cart.");
      return false;
    } finally {
      setPendingQuantities((current) => {
        const next = new Map(current);
        next.delete(cartItemId);
        return next;
      });
    }
  }

  // Restore a missing option, never increment a line already re-added by
  // another tab. A new account line uses the current listing price.
  async function restoreRemovedItem(
    removed: CartItem,
    anonymousEntry: { item: AnonymousCartItem; index: number } | null,
  ) {
    if (!routeActiveRef.current) return;
    setError(null);
    try {
      if (anonymousEntry) {
        const current = readAnonymousCartItems();
        if (
          !current.some(
            (entry) => entry.lineKey === anonymousEntry.item.lineKey,
          )
        ) {
          if (!canRestoreAnonymousCartItem(current, anonymousEntry.item)) {
            setItems(cartItemsFromAnonymous(current));
            throw new Error("Your cart changed. Check the stock and space in your cart before adding this item again.");
          }
          const next = [...current];
          next.splice(
            Math.min(anonymousEntry.index, next.length),
            0,
            anonymousEntry.item,
          );
          if (!writeAnonymousCartItems(next))
            throw new Error("Could not restore that item in this browser.");
          setItems(cartItemsFromAnonymous(next));
        }
      } else {
        let message: string | undefined;
        let keptQuantity = false;
        try {
          const result = await restoreAccountLine(viewerId, removed.listing.id, removed.quantity, removed.selectedVariantOptionIds ?? []);
          if (result.accountChanged) {
            if (routeActiveRef.current && !accountSignal.aborted) setAccountChanged(true);
            return;
          }
          if (!result.ok) message = result.error || "Could not put that item back.";
          else keptQuantity = result.keptAccountQuantity;
        } catch {
          message = "Check your cart before adding this item again.";
        }
        if (!routeActiveRef.current || accountSignal.aborted) return;
        invalidateCheckout();
        const latest = await load("readOnly");
        if (!routeActiveRef.current || accountSignal.aborted) return;
        notifyCartUpdated();
        if (latest && message) toast(message, "error");
        else if (latest && keptQuantity) toast("This item was already in your cart. We kept its current quantity.", "info");
        return;
      }
      if (!routeActiveRef.current) return;
      notifyCartUpdated();
      invalidateCheckout();
    } catch (e) {
      if (!routeActiveRef.current) return;
      toast((e as Error).message || "Could not put that item back.", "error");
    }
  }

  async function refreshChangedPrices(lines = items) {
    if (!routeActiveRef.current || heldCheckout?.processingSessionIds || heldCheckout?.multipleCheckouts || heldCheckout?.paymentSeen) return;
    const changedItems = lines.filter(
      (item) => item.priceChanged && !item.variantUnavailable,
    );
    if (changedItems.length === 0 || acceptingPricesRef.current) return;
    acceptingPricesRef.current = true;
    setAcceptingPrices(true);
    setError(null);
    try {
      // Validate the entire selection before releasing stock or saving a line.
      const valid = (item: CartItem): item is CartItem & { livePriceCents: number; livePriceVersion: number } =>
        Number.isSafeInteger(item.livePriceCents) && (item.livePriceCents ?? 0) > 0 &&
        Number.isSafeInteger(item.livePriceVersion) && (item.livePriceVersion ?? 0) > 0;
      if (!changedItems.every(valid)) {
        setCartLoadFailed(true);
        setError("Some prices are missing. Reload your cart to review them.");
        return;
      }
      if (heldCheckout && !(await releaseCartHold(heldCheckout))) return;
      let notice: string | undefined;
      for (const item of changedItems) {
        if (!routeActiveRef.current || accountSignal.aborted) return;
        const result = await updateCartLine({
          cartItemId: item.id,
          quantity: item.quantity,
          acceptPrice: { cents: item.livePriceCents, version: item.livePriceVersion },
        });
        if (!result.ok) {
          notice = result.error || "We couldn’t confirm every price update. Review the refreshed cart before continuing.";
          break;
        }
      }
      if (!routeActiveRef.current || accountSignal.aborted) return;
      invalidateCheckout();
      // Each line commits separately. Read once even on the first lost reply,
      // without retrying guest restores or hiding a failed reload.
      const latest = await load("readOnly");
      if (!routeActiveRef.current || accountSignal.aborted) return;
      notifyCartUpdated();
      if (latest && notice) setError(notice);
    } finally {
      acceptingPricesRef.current = false;
      setAcceptingPrices(false);
    }
  }

  if (accountChanged) {
    return (
      <CartEmptyState
        title="Your account changed"
        description="Reload to see your current cart. If you started a payment, sign back in to the original account and check your orders before paying again."
      >
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Reload page</button>
      </CartEmptyState>
    );
  }

  if (openingReceipt) {
    return (
      <CartEmptyState
        title="Opening your receipt…"
        description="If it doesn’t open, check this payment or view your orders before paying again."
      >
        <Link href={resumeIssue.receiptPath} replace prefetch={false} className="btn btn-primary">
          Check payment
        </Link>
        <Link href="/account/orders" prefetch={false} className="btn btn-secondary">View orders</Link>
      </CartEmptyState>
    );
  }

  if (showingStatus)
    return (
      <main className="mx-auto max-w-3xl p-4 sm:p-8" role="status">
        Checking payment status…
      </main>
    );

  if (resumeIssue === "separate-paid") {
    return (
      <CartEmptyState
        title="You paid for separate checkouts"
        description="Check your orders for each purchase. Recently paid orders may take a moment to appear."
      >
        <Link href="/account/orders" className="btn btn-primary">View orders</Link>
      </CartEmptyState>
    );
  }

  if (resumeIssue && typeof resumeIssue === "object") {
    return (
      <CartEmptyState
        title="We found a recent payment"
        description={resumeIssue.recentReceipt
          ? "It may be for a different checkout. Check your orders before paying again. If you see a charge without an order, contact support."
          : "We confirmed a payment for a shop in your cart. Orders can take a moment to appear. Check your orders before paying again. If your order is still missing, contact support."}
      >
        {resumeIssue.recentReceipt && (
          <Link href={resumeIssue.recentReceipt} prefetch={false} className="btn btn-primary">View recent receipt</Link>
        )}
        <Link href="/account/orders" prefetch={false} className={resumeIssue.recentReceipt ? "btn btn-secondary" : "btn btn-primary"}>View orders</Link>
        <button type="button" className="btn btn-secondary" onClick={resetCart}>
          {resumeIssue.recentReceipt ? "Review current cart" : "Refresh cart"}
        </button>
        <Link href="/support" className="btn btn-secondary">Contact support</Link>
      </CartEmptyState>
    );
  }

  if (resumeIssue) {
    const signIn = resumeIssue === "sign-in";
    const changedHold = resumeIssue === "changed-hold";
    const interrupted = resumeIssue === "interrupted";
    // The account lookup can lose a lock or find a newer checkout. Offer
    // a separate, read-only check of the original form or sole processing
    // payment. Never pick an unsubmitted sibling or join separate groups.
    const processing = heldCheckout?.processingSessionIds;
    const original = step === "payment" ? clientSecrets[0]?.sessionId
      : processing?.length === 1 ? processing[0] : null;
    // A processing hold can come from an open-only lookup with no history.
    // A separate cancellation may have recorded payments from other
    // attempts. Check only the pending session and suppress group discovery.
    const separate = heldCheckout?.multipleCheckouts === true;
    const statusPath = (resumeIssue === "retry" || resumeIssue === "delivery") && isCheckoutSessionId(original)
      ? checkoutReceiptPath(original, separate ? [] : [...completedSessionIds],
        separate || step !== "payment" || clientSecrets[0]?.partialHistory)
      : null;
    return (
      <CartEmptyState
        title={paidBanner ? "A payment is confirmed"
          : interrupted ? "Checkout was interrupted"
          : resumeIssue === "delivery" ? "We couldn’t confirm your delivery choice"
          : signIn ? "Sign in to check your payment"
          : changedHold ? "We couldn’t match this checkout"
          : "We couldn’t confirm your payment status"}
        description={resumeIssue === "limited-paid"
          ? "Wait a minute before checking the other shops. Check your orders before paying again."
          : paidBanner
          ? "We couldn’t verify every shop. Check payment status before paying again."
          : interrupted ? "Some shops may still be in your cart. Check which payments are ready before continuing."
          : resumeIssue === "delivery"
            ? "Pickup or shipping no longer matches your selection. Check your orders before paying again. If this continues, contact support."
            : resumeIssue === "rate-limit"
              ? "Wait a minute before checking payment status again. You can view your orders now. If you see a charge but no order, contact support."
              : "Check your orders before paying again. If you see a charge but no order, contact support."}
      >
        {signIn ? (
          <Link href={signInPathForRedirect("/cart?step=payment")} className="btn btn-primary">
            Sign in
          </Link>
        ) : (
          <button type="button" className="btn btn-primary" disabled={resumingCheckout}
            onClick={() => void resumeOpenCartCheckout(routeSignal())}>
            Check payment status
          </button>
        )}
        {statusPath && (
          <Link href={statusPath} prefetch={false} className="btn btn-secondary">
            View original payment
          </Link>
        )}
        {changedHold && (
          <button type="button" className="btn btn-secondary" onClick={resetCart} disabled={resumingCheckout}>
            Review current cart
          </button>
        )}
        <Link href="/account/orders" prefetch={false} className="btn btn-secondary">View orders</Link>
        <Link href="/support" className="btn btn-secondary">Contact support</Link>
      </CartEmptyState>
    );
  }

  if (showingSkeleton)
    return <CartLoadingSkeleton />;

  // A processing payment can still be checked, but its cart cannot be edited.
  const paidAlongsideHold = !!heldCheckout && (heldCheckout.paymentSeen || completedSessionIds.size > 0);
  const editsBlocked = !!heldCheckout?.processingSessionIds || heldCheckout?.multipleCheckouts === true || paidAlongsideHold;
  const cartBusy = holdActionBusy || editsBlocked;

  const removeItem = (cartItemId: string) => {
    if (removingIds.has(cartItemId)) return;
    const removed = items.find((item) => item.id === cartItemId);
    if (!removed) return;
    let anonymousEntry: { item: AnonymousCartItem; index: number } | null =
      null;
    if (needsSignIn) {
      const saved = readAnonymousCartItems();
      const index = saved.findIndex((entry) => entry.lineKey === cartItemId);
      if (index < 0) {
        setItems(cartItemsFromAnonymous(saved));
        setError("Your cart changed in another tab. Check your items before continuing.");
        return;
      }
      anonymousEntry = { item: saved[index], index };
    }
    const offerUndo = (ok: boolean) => {
      if (!ok || !removed || !routeActiveRef.current) return;
      const id = toast("Removed from your cart", "info", {
        action: {
          label: "Undo",
          onClick: () => {
            // A dismissed toast can still receive a click during its exit.
            const index = undoToastIds.current.indexOf(id);
            if (index < 0 || !routeActiveRef.current || accountSignal.aborted) return;
            undoToastIds.current.splice(index, 1);
            setPendingUndos(count => count + 1);
            void restoreRemovedItem(removed, anonymousEntry).finally(() => {
              setPendingUndos(count => count - 1);
            });
          },
        },
      });
      undoToastIds.current.push(id);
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

  const showEmptyCart = items.length === 0 && !heldCheckout && !clientSecrets.length;
  if (needsSignIn && showEmptyCart) {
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

  if (showEmptyCart && cartLoadFailed) {
    return (
      <CartEmptyState
        title="We couldn't load your cart"
        description="Check your connection and try again. Any pending items saved in this browser will be retried."
      >
        <button type="button" className="btn btn-primary" onClick={() => void load()}>
          Try again
        </button>
      </CartEmptyState>
    );
  }

  if (showEmptyCart) {
    return (
      <CartEmptyState description={error || undefined}>
        <Link href="/browse" className="btn btn-primary">
          Browse the workshop
        </Link>
      </CartEmptyState>
    );
  }

  // group by seller
  const cartGroups: Group[] = Object.values(
    items.reduce(
      (acc, it) => {
        const key = it.listing.sellerId;
        if (!acc[key]) {
          acc[key] = {
            sellerId: key,
            sellerName: it.listing.sellerName || "Maker",
            currency: it.listing.currency || DEFAULT_CURRENCY,
            items: [],
            unitCount: 0,
            subtotalCents: 0,
          };
        }
        acc[key].items.push(it);
        acc[key].unitCount += it.quantity;
        acc[key].subtotalCents +=
          (it.livePriceCents ?? it.priceCents) * it.quantity;
        return acc;
      },
      {} as Record<string, Group>,
    ),
  );

  const remainingMaker = paidAlongsideHold && heldCheckout.sellerIds.length === 1
    ? items.find(item => item.listing.sellerId === heldCheckout.sellerIds[0])?.listing.sellerName?.trim()
    : null;
  const choosingMakers = !heldCheckout && !needsSignIn &&
    (cartGroups.length > MAX_CHECKOUT_MAKERS || chosenMakers !== null);
  const selectedMakers = new Set(chosenMakers);
  const groups = choosingMakers
    ? cartGroups.filter(g => selectedMakers.has(g.sellerId))
    : cartGroups;
  const checkoutItems = groups.flatMap(g => g.items);
  const needsMakers = choosingMakers && groups.length === 0;
  const grandTotal = groups.reduce((s, g) => s + g.subtotalCents, 0);
  const hasUnavailable = checkoutItems.some(
    (i) =>
      (i.listing.status && i.listing.status !== "ACTIVE") ||
      i.listing.sellerVacationMode ||
      i.listing.sellerUnavailable,
  );
  const hasPriceChanged = checkoutItems.some(
    (i) => i.priceChanged && !i.variantUnavailable,
  );
  const hasVariantUnavailable = checkoutItems.some((i) => i.variantUnavailable);
  const heldSellerIds = new Set(heldCheckout?.sellerIds ?? []);
  const hasStockExceeded = checkoutItems.some(
    (i) => i.stockExceeded && !heldSellerIds.has(i.listing.sellerId),
  );
  const hasMixedCurrencies =
    new Set(
      checkoutItems.map((i) => (i.listing.currency || DEFAULT_CURRENCY).toLowerCase()),
    ).size > 1;
  const cartCurrency = checkoutItems[0]?.listing.currency || DEFAULT_CURRENCY;
  const hasBlockingCartChange =
    needsMakers ||
    groups.length > MAX_CHECKOUT_MAKERS ||
    cartLoadFailed ||
    hasUnavailable ||
    hasPriceChanged ||
    hasVariantUnavailable ||
    hasStockExceeded ||
    hasMixedCurrencies;

  // Quantities are edited in review, before requesting fresh shipping rates.
  // Preview only. Quotes and payment use the confirmed group totals.
  const reviewQuantity = (item: CartItem) =>
    stepDrafts.get(item.id) ?? (pendingQuantities.get(item.id) || item.quantity);
  const reviewSubtotal = (lines: CartItem[]) =>
    lines.reduce((sum, item) =>
      sum + (item.livePriceCents ?? item.priceCents) * reviewQuantity(item), 0);
  const sellerSections = cartGroups.map((g) => (
    <section key={g.sellerId}>
      <header className="flex items-center justify-between border-b border-neutral-200/70 pb-3">
        <div className="min-w-0 text-sm text-neutral-700">
          {choosingMakers ? (
            <label className="flex min-h-11 cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                className="size-5 shrink-0 accent-neutral-900"
                checked={selectedMakers.has(g.sellerId)}
                disabled={cartBusy || (groups.length >= MAX_CHECKOUT_MAKERS && !selectedMakers.has(g.sellerId))}
                onChange={event => {
                  const checked = event.currentTarget.checked;
                  setChosenMakers(previous => {
                    const next = cartGroups.filter(shop => previous?.includes(shop.sellerId) &&
                      shop.sellerId !== g.sellerId).map(shop => shop.sellerId);
                    if (checked && next.length < MAX_CHECKOUT_MAKERS) next.push(g.sellerId);
                    return next;
                  });
                }}
              />
              <span className="sr-only">Include in checkout </span>{g.sellerName}
            </label>
          ) : (
            <><span className="text-neutral-500">Maker:</span>{" "}
              <span className="font-medium">{g.sellerName}</span></>
          )}
        </div>
        {/* With one maker this is the order subtotal below, so show it only
              when the cart is split across makers. */}
        {cartGroups.length > 1 && !hasMixedCurrencies && (
          <div className="text-sm">
            Subtotal:{" "}
            <RollingAmount
              cents={reviewSubtotal(g.items)}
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
          const shownQuantity = reviewQuantity(i);
          const lineCents = unitPriceCents * shownQuantity;
          const listingIsActive =
            !i.listing.status || i.listing.status === "ACTIVE";

          return (
            <li
              key={i.id}
              className={`cart-row @container${removingIds.has(i.id) ? " cart-row-leaving" : ""}`}
              aria-busy={removingIds.has(i.id) || undefined}
            >
              <div className="cart-row-content flex gap-4 py-4 @max-[15rem]:flex-col">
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
                        className="line-clamp-2 min-w-0 text-sm font-medium hover:underline"
                      >
                        {i.listing.title}
                      </Link>
                    ) : (
                      <span className="line-clamp-2 min-w-0 text-sm font-medium text-neutral-700">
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
                    <p className="text-xs text-neutral-500 mt-0.5">
                      {(i.variantLabels ?? []).join(" · ")}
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
                  {i.stockExceeded && needsSignIn && (
                    <div className="text-xs text-red-600 mt-0.5">
                      Your saved quantity exceeds the last known stock. Sign in to check availability.
                    </div>
                  )}
                  {i.stockExceeded && !needsSignIn &&
                    !i.variantUnavailable &&
                    (heldSellerIds.has(i.listing.sellerId) ? (
                      <div className="text-xs text-neutral-600 mt-0.5">
                        Held for you in your checkout
                      </div>
                    ) : (
                      <div className="text-xs text-red-600 mt-0.5">
                        {i.sharedStock
                          ? `Only ${i.sharedStock.available} available across your options of this piece (${i.sharedStock.inCart} in your cart)`
                          : i.listing.maxQuantity && i.listing.maxQuantity > 0
                            ? `Only ${i.listing.maxQuantity} currently available`
                            : "This item is currently out of stock"}
                      </div>
                    ))}

                  {(shownQuantity > 1 || (i.priceChanged && !i.variantUnavailable)) && (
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

                  {/* Keep the quantity controls together when Remove wraps. */}
                  <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2 text-sm text-neutral-700">
                    {(() => {
                      const held = heldSellerIds.has(i.listing.sellerId);
                      const stockLimit = cartQuantityLimit(i.quantity, i.listing.maxQuantity, held);
                      // Explain why the buyer cannot increase a single unit.
                      // An open checkout already holds some of the stock.
                      if (i.quantity === 1 && stockLimit === 1) {
                        return (
                          <span className="min-w-0 text-xs text-neutral-500">
                            Qty {i.quantity}
                            {i.listing.listingType === "MADE_TO_ORDER"
                              ? " · Made to order, one at a time"
                              : held
                                ? heldCheckout?.processingSessionIds
                                  ? " · payment processing"
                                  : " · cancel checkout to check stock"
                                : i.stockExceeded
                                  ? ""
                                  : i.sharedStock
                                    ? " · stock shared across options"
                                    : " · only one available"}
                          </span>
                        );
                      }
                      // Busy elsewhere waits; this line's own presses keep
                      // counting and collapse into one more save.
                      const controlsWait = cartLoadFailed || editsBlocked ||
                        (cartBusy && !stepDrafts.has(i.id));
                      const atLeast = controlsWait || shownQuantity <= 1;
                      // Let buyers reduce an overstock line one unit at a time.
                      // A piece changed to made-to-order can only be reset to one.
                      const madeToOrder = i.listing.listingType === "MADE_TO_ORDER";
                      const pickerLimit = madeToOrder ? 1 : Math.max(shownQuantity, stockLimit);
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
                                <option value={shownQuantity} disabled>{shownQuantity} (in cart)</option>
                              )}
                              {Array.from({ length: pickerLimit }, (_, index) => (
                                <option key={index + 1} value={index + 1}>
                                  {index + 1}{index + 1 > stockLimit ? " (over stock)" : ""}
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
                      className="inline-flex min-h-11 shrink-0 items-center pl-4 text-xs font-medium text-red-700 underline underline-offset-2 hover:text-red-800 disabled:opacity-50"
                      disabled={cartBusy || cartLoadFailed}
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
          onChange={(note, wrapping) =>
            saveGiftDrafts({
              ...giftDrafts.current,
              [g.sellerId]: { giftNote: note, giftWrapping: wrapping },
            })
          }
        />
        {heldCheckout && (
          <p className="mt-2 text-xs text-amber-700">
            {heldCheckout.processingSessionIds
              ? "Gift options can't be changed while payment is processing. Check payment status first."
              : "Cancel this checkout before changing gift options."}
          </p>
        )}
      </div>
    </section>
  ));

  // Calculate total shipping
  const pickupCount = groups.filter(g => isPickupRateObjectId(selectedRates[g.sellerId]?.objectId)).length;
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

  const allRatesSelected = groups.length > 0 && groups.every((g) => selectedRates[g.sellerId]);

  // Create checkout sessions for all sellers
  async function handleProceedToPayment() {
    if (!routeActiveRef.current || !shippingAddress || creatingSessionRef.current) return;
    if (hasBlockingCartChange) {
      setError("Review the changes in your cart before checking out.");
      setStep("review");
      router.replace("/cart", { scroll: false });
      return;
    }
    // Check every shop before the first session can reserve stock.
    if (!allRatesSelected) return;
    creatingSessionRef.current = true;
    setCreatingSession(true);
    clearCompletedCheckoutSessions();
    setError(null);
    const attempt = checkoutAttemptRef.current + 1;
    checkoutAttemptRef.current = attempt;

    const secrets: ClientSecretEntry[] = [];
    const openedSessionIds: string[] = [];
    const checkoutGroupId = newCheckoutGroupId();
    // Even a small cart can gain another maker in a different tab.
    // Keep every payment tied to the same reviewed set.
    const checkoutSellerIds = groups.map(shop => shop.sellerId);
    // Set when the server says these pieces are held by a checkout the cart
    // did not know about (its first lookup missed it).
    let missedHeldCheckout = false;
    // Until a shop returns a definite refusal or a verified session, it may
    // have reserved stock even if the connection drops.
    let awaitingSellerId: string | undefined;
    let cleanup: CheckoutRollbackResult | undefined;
    let finishedRetry: { sellerId: string; sessionId: string; paid: boolean } | undefined;
    let viewerMismatch = false;
    let reviewCart = false;
    let refreshSeller = "";

    function requirePaymentCheck() {
      // A missing reply at one shop cannot erase a confirmed payment or
      // make a processing session at a different shop payable again.
      const paid = new Set(cleanup?.completedSessionIds);
      if (paid.size && cleanup) retireRollbackGifts(secrets, cleanup);
      if (finishedRetry?.paid) {
        paid.add(finishedRetry.sessionId);
        retirePaidGifts([finishedRetry.sellerId]);
      }
      if (paid.size) setCompletedSessionIds(paid);

      const processing = [...(cleanup?.processingSessionIds ?? [])];
      if (finishedRetry && !finishedRetry.paid) processing.push(finishedRetry.sessionId);
      // Keep only handles for unresolved holds. Reused sessions never
      // enter rollback, but still identify the checkout we must verify.
      const retrySessionIds = cleanup
        ? [...(cleanup.retrySessionIds ?? []), ...secrets.filter(entry => entry.resumed).map(entry => entry.sessionId)]
        : secrets.map(entry => entry.sessionId);
      if (processing.length || retrySessionIds.length) {
        const pending = finishedRetry ? [...secrets, finishedRetry] : secrets;
        const held = remainingCheckoutHold({
          sellerIds: pending.map(entry => entry.sellerId),
          sessionIds: pending.map(entry => entry.sessionId),
        }, { processingSessionIds: processing, retrySessionIds, recoveringCreation: true,
          restoredSessionIds: cleanup?.restoredSessionIds }, secrets);
        setHeldCheckout(held);
      }
      if (awaitingSellerId && !finishedRetry) {
        missingReplyRef.current = {
          groupId: checkoutGroupId, sellerId: awaitingSellerId,
          pickup: isPickupRateObjectId(selectedRates[awaitingSellerId]?.objectId),
        };
      }
      setResumeIssue(creatingSessionRef.current === "interrupted" && !awaitingSellerId ? "interrupted" : "retry");
    }

    try {
      for (const g of groups) {
        // An explicit Back rolls back new holds in finally. A cached
        // page keeps them for the buyer's status check instead.
        if (attempt !== checkoutAttemptRef.current || creatingSessionRef.current !== true) break;
        const rate = selectedRates[g.sellerId];
        if (!rate)
          throw new Error(`No shipping rate selected for ${g.sellerName}`);

        const gift = effectiveCartGiftSelection(
          giftBySeller[g.sellerId],
          !!g.items[0]?.listing.offersGiftWrapping,
        );

        awaitingSellerId = g.sellerId;
        const res = await fetch("/api/cart/checkout-seller", {
          redirect: "error",
          signal: checkoutSignal("payment", accountSignal),
          method: "POST",
          headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
          body: JSON.stringify({
            sellerId: g.sellerId,
            checkoutGroupId,
            checkoutSellerIds,
            shippingAddress,
            selectedRate: rate,
            giftNote: gift.giftNote,
            giftWrapping: gift.giftWrapping,
            reviewedAmounts: {
              itemsCents: g.subtotalCents,
              wrapCents: gift.giftWrapping ? (g.items[0]?.listing.giftWrappingPriceCents ?? 0) : 0,
            },
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 409 && data?.code === "ACCOUNT_CHANGED") {
            // A previous maker may already have a hold. Do not send its
            // handle to the new account. Recovery belongs to the original buyer.
            viewerMismatch = true;
            setAccountChanged(true);
            return;
          }
          const terminal = res.status === 409 &&
            (data?.code === "CHECKOUT_PAID" || data?.code === "CHECKOUT_PROCESSING");
          if (terminal && isCheckoutSessionId(data.sessionId) &&
              data.clientSecret === undefined && !secrets.some(entry => entry.sessionId === data.sessionId)) {
            finishedRetry = { sellerId: g.sellerId, sessionId: data.sessionId, paid: data.code === "CHECKOUT_PAID" };
          }
          awaitingSellerId = terminal || res.status === 408 || res.status >= 500 ? g.sellerId : undefined;
          reviewCart = data?.code === "PRICE_CHANGED" || data?.code === "CART_CHANGED";
          if (data?.code === "SHIPPING_CHANGED") refreshSeller = g.sellerId;
          if (data?.code === "CHECKOUT_HELD") missedHeldCheckout = true;
          throw new Error(data?.error || `Checkout failed for ${g.sellerName}`);
        }
        if (!isCheckoutFormReply(data) || secrets.some(entry => entry.sessionId === data.sessionId)) {
          throw new Error(`Checkout failed for ${g.sellerName}`);
        }
        const { sessionId, clientSecret } = data;
        awaitingSellerId = undefined;
        // A reused payment may still be open in a different tab. Automatic
        // cleanup owns only new sessions, even when navigation interrupts us.
        if (!data.reused) openedSessionIds.push(sessionId);
        secrets.push({
          sellerId: g.sellerId,
          sellerName: g.sellerName,
          secret: clientSecret,
          sessionId,
          unitCount: g.unitCount,
          resumed: data.reused === true,
          ...(isPickupRateObjectId(rate.objectId) ? { pickup: true as const } : {}),
        });
      }

      if (attempt !== checkoutAttemptRef.current) return;
      if (creatingSessionRef.current !== true) {
        receiptMayBePartialRef.current = secrets.length < groups.length;
        requirePaymentCheck();
        return;
      }
      if (choosingMakers && chosenMakers !== null && secrets.every(entry => !entry.resumed && selectedMakers.has(entry.sellerId))) {
        const skipped = cartGroups.map(shop => shop.sellerId).filter(id => !selectedMakers.has(id));
        for (const entry of secrets) entry.skippedGiftSellerIds = skipped;
      }
      setClientSecrets(secrets);
      setStep("payment");
      router.replace("/cart?step=payment", { scroll: false });
    } catch (e) {
      const message = (e as Error).message;
      if (openedSessionIds.length > 0 && !accountSignal.aborted) {
        cleanup = await rollbackCheckoutSessions(openedSessionIds, accountSignal, viewerId);
      }
      if (attempt !== checkoutAttemptRef.current) return;
      if (awaitingSellerId || secrets.length !== openedSessionIds.length ||
          (missedHeldCheckout && cleanup && !cleanup.ok)) {
        requirePaymentCheck();
        return;
      }
      if (cleanup && !cleanup.ok) {
        const recovery = applyFailedRollbackRecovery(cleanup, secrets);
        if (recovery === "processing") {
          setError(
            `${message} One payment is still processing. Check its status before changing the cart.`,
          );
        } else if (recovery === "retry") {
          setError(
            `${message} Checkout cleanup needs another try. Use Cancel checkout before changing the cart.`,
          );
        } else if (recovery === "cleared") {
          setError(
            `${message} The attempted checkouts are no longer payable. Review your cart and try again.`,
          );
        }
        return;
      }
      // A previous shop may still be holding the last unit. Release it before
      // reloading stock, and keep recovery in control if release failed.
      if (reviewCart) {
        await load("readOnly");
        if (attempt !== checkoutAttemptRef.current) return;
        setSelectedRates({});
        setStep("review");
        router.replace("/cart", { scroll: false });
      } else if (refreshSeller) {
        // Remount only the rejected shop. Its previous choice is display-only.
        setSelectedRates(prev => {
          const next = { ...prev };
          delete next[refreshSeller];
          return next;
        });
        setQuoteRevisions(prev => ({ ...prev, [refreshSeller]: (prev[refreshSeller] ?? 0) + 1 }));
      }
      if (reviewCart || openedSessionIds.length > 0) {
        clearCartSessionStorage();
        setClientSecrets([]);
        clearCompletedCheckoutSessions();
      }
      // An updated picker shows the old price and requests a new choice.
      // Do not leave an expired-rate alert up after that choice is made.
      if (reviewCart) setError(current => current || message);
      else if (!refreshSeller) setError(message);
      // Look the held checkout up again so its Continue and Cancel controls
      // appear; starting a new checkout cannot reach it.
      if (missedHeldCheckout) await findHeldCheckout(routeSignal(), true);
    } finally {
      if (!viewerMismatch && attempt !== checkoutAttemptRef.current && !accountSignal.aborted) {
        // A late success also owns a reservation. Never expire a reused session
        // or repeat a cleanup already started for an earlier shop.
        if (openedSessionIds.length && !cleanup) {
          cleanup = await rollbackCheckoutSessions(openedSessionIds, accountSignal, viewerId);
        }
        if (interruptedStep.current && routeActiveRef.current && !accountSignal.aborted) {
          const target = interruptedStep.current;
          interruptedStep.current = null;
          if (awaitingSellerId || missedHeldCheckout || secrets.length !== openedSessionIds.length ||
              (cleanup && !cleanup.ok)) {
            requirePaymentCheck();
          } else if (target === "review") {
            refreshCartReview();
          }
        }
      }
      creatingSessionRef.current = false;
      setCreatingSession(false);
    }
  }

  async function handleReturnToShippingFromPayment() {
    if (!routeActiveRef.current || rollingBackCheckout || paymentView !== paymentViewRef.current) return;
    if (completedSessionIds.size > 0) {
      setError(
        "One payment is already complete. Finish the remaining payments or contact support for help.",
      );
      return;
    }
    if (paymentRollbackRef.current || !activePaymentId || activePaymentIdRef.current !== activePaymentId) return;
    // Retire this panel synchronously. Stripe may still deliver completion
    // while the server is trying to expire this whole group.
    const pending = { id: activePaymentId, completed: false };
    paymentRollbackRef.current = pending;
    activePaymentIdRef.current = null;
    setRollingBackCheckout(true);
    setError(null);
    try {
      const rollback = await rollbackCheckoutSessions(
        clientSecrets
          .map((entry) => entry.sessionId)
          .filter((sessionId) => !completedSessionIds.has(sessionId)),
        accountSignal,
        viewerId,
      );
      if (!routeActiveRef.current || accountSignal.aborted) return;
      if (pending.completed && !rollback.completedSessionIds.includes(pending.id) &&
          !rollback.processingSessionIds.includes(pending.id)) {
        // Conflicting or lost responses require a fresh server status check.
        rollback.processingSessionIds.push(pending.id);
      }
      if (clientSecrets.length > 1 && (rollback.completedSessionIds.length || rollback.processingSessionIds.length) &&
          rollback.completedSessionIds.length < clientSecrets.length) {
        receiptMayBePartialRef.current = true;
      }
      if (!rollback.ok || rollback.processingSessionIds.length) {
        const recovery = applyFailedRollbackRecovery(rollback, clientSecrets);
        if (recovery === "processing") {
          setError(
            "We couldn’t confirm the final payment status. Check your orders before paying again.",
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
      clearCompletedCheckoutSessions();
      setSelectedRates({});
      if (clientSecrets.some(entry => entry.paymentSeen)) {
        setResumeIssue({ recentReceipt: null });
        setStep("review");
        router.replace("/cart", { scroll: false });
        return;
      }
      setStep("shipping");
      router.replace("/cart?step=shipping", { scroll: false });
    } finally {
      paymentRollbackRef.current = null;
      setRollingBackCheckout(false);
    }
  }

  const itemCount = checkoutItems.reduce((sum, item) => sum + reviewQuantity(item), 0);
  const currentPayment = clientSecrets[0];
  const paymentNumber = completedSessionIds.size + 1;
  const paymentCount = completedSessionIds.size + clientSecrets.length;
  const partialHistory = currentPayment?.partialHistory;
  const paymentDetail = currentPayment && step === "payment"
    ? partialHistory || paymentCount === 1
      ? "for " + currentPayment.sellerName
      : paymentNumber + " of " + paymentCount + " for " + currentPayment.sellerName
    : undefined;
  const separatePayments = groups.length > 1 && !hasMixedCurrencies && !heldCheckout ? (
    <p className="text-sm text-neutral-700">
      You’ll pay each maker separately. Each payment places an order with that maker.
    </p>
  ) : null;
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
    if (creatingSessionRef.current || !canRevisitStep(target)) return;
    if (step === "shipping") {
      checkoutAttemptRef.current += 1;
      setSelectedRates({});
      clearCartSessionStorage();
    }
    if (target === "review") {
      refreshCartReview();
      setStep("review");
      router.push("/cart", { scroll: false });
    } else {
      setStep("address");
      router.push("/cart?step=address", { scroll: false });
    }
  };

  return (
    <main
      data-scroll-anchor
      data-cart-steps={stepChanged ? "" : undefined}
      data-cart-held={heldCheckout ? "" : undefined}
      className="mx-auto max-w-4xl space-y-6 p-4 pb-10 sm:p-8 sm:pb-12"
    >
      <h1 className="font-display text-2xl font-semibold">
        {step === "review" ? "Your cart" : "Checkout"}
      </h1>

      <CheckoutSteps
        className="max-w-md"
        steps={checkoutSteps}
        current={step}
        currentDetail={paymentDetail}
        canRevisit={canRevisitStep}
        onRevisit={revisitStep}
      />

      {/* Only this part is replaced from step to step; the heading and the bar
          above stay put. */}
      <div key={step} data-step-content className="space-y-6">
      {error && (
        <div
          role="alert"
          className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {newCheckoutEnabled === false &&
        !heldCheckout &&
        clientSecrets.length === 0 &&
        !resumingCheckout && (
          <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {checkoutDisabledMessage ?? "Checkout is not open yet."} You can
            still keep pieces in your cart.
          </div>
        )}

      {/* Step 1: Review */}
      {step === "review" && (
        <>
          {heldCheckout && (
            <div className="flex flex-col gap-3 rounded-md bg-[#EFEAE0] p-4 text-sm text-neutral-800 sm:flex-row sm:items-center sm:justify-between">
              <span data-cart-hold tabIndex={-1} className="min-w-0 [overflow-wrap:anywhere]">
                {paidAlongsideHold
                  ? heldCheckout.processingSessionIds
                    ? "An order was paid and a payment is processing. Check its status before changing your cart."
                    : heldCheckout.cancellationPending
                      ? "A payment was confirmed. Try cancelling the remaining checkout again. Paid orders won’t be affected."
                      : remainingMaker && !heldCheckout.cleanupOnly
                        ? "A payment was confirmed. The open checkout is for " + remainingMaker + ". Cancelling it won’t affect paid orders."
                        : "A payment was confirmed. Cancelling open checkouts won’t cancel paid orders."
                  : heldCheckout.multipleCheckouts
                    ? heldCheckout.processingSessionIds
                      ? "You have separate checkouts and a payment is processing. Check its status before changing your cart."
                      : "You have separate checkouts. Check their status, or cancel all open checkouts in this cart to start again."
                    : heldCheckout.processingSessionIds
                      ? "Check your payment status before trying again or making changes to your cart."
                      : heldCheckout.cleanupOnly
                        ? "Checkout cleanup needs another try before you can change this cart."
                        : "Your pieces are held for checkout. Editing the cart ends this checkout. Cancel checkout to check available stock before adding more."}
              </span>
              <div className="flex flex-wrap gap-2 sm:justify-end">
                {paidAlongsideHold && (
                  <Link href="/account/orders" prefetch={false} className="btn btn-secondary btn-sm">View orders</Link>
                )}
                {heldCheckout.processingSessionIds || heldCheckout.multipleCheckouts ? (
                  <button
                    type="button"
                    onClick={() => void resumeOpenCartCheckout(routeSignal())}
                    disabled={holdActionBusy}
                    className="btn btn-secondary btn-sm"
                  >
                    {resumingCheckout ? "Checking..." : "Check payment status"}
                  </button>
                ) : !heldCheckout.cleanupOnly ? (
                  <button
                    type="button"
                    onClick={() => void resumeOpenCartCheckout(routeSignal())}
                    disabled={holdActionBusy}
                    className="btn btn-primary btn-sm"
                  >
                    Continue to payment
                  </button>
                ) : null}
                {!heldCheckout.processingSessionIds && (
                  <button
                    type="button"
                    onClick={() => void cancelHeldCheckout()}
                    disabled={holdActionBusy}
                    className="btn btn-secondary btn-sm"
                  >
                    {cancellingHeldCheckout
                      ? "Cancelling..."
                      : heldCheckout.multipleCheckouts ? "Cancel open checkouts" : "Cancel checkout"}
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
            <div className="min-w-0 flex-1 space-y-6">
              {choosingMakers && (
                <div className="rounded-xl bg-[#EFEAE0] p-4 text-sm text-neutral-800">
                  <h2 className="font-medium">Choose up to {MAX_CHECKOUT_MAKERS} makers for this checkout</h2>
                  <p>Other pieces will stay in your cart. You can check out with those makers later.</p>
                  <p role="status" className="mt-2 font-medium">{groups.length} of {MAX_CHECKOUT_MAKERS} selected</p>
                </div>
              )}
              {sellerSections}
              {cartLoadFailed && (
                <button type="button" className="btn btn-secondary" disabled={cartBusy} onClick={() => void load()}>
                  Retry loading cart
                </button>
              )}
              {hasUnavailable && (
                <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                  Some items in your cart are no longer available. Please remove
                  them before continuing.
                </div>
              )}
              {hasVariantUnavailable && (
                <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                  Some selected options are no longer available. Please remove those
                  items before continuing.
                </div>
              )}
              {hasStockExceeded && !needsSignIn && (
                <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                  Some quantities exceed current stock. Adjust those quantities
                  before continuing.
                </div>
              )}
              {hasPriceChanged && (
                <div className="flex flex-col gap-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 sm:flex-row sm:items-center sm:justify-between">
                  <span>
                    Some prices changed since the items were added to your cart.
                  </span>
                  <button
                    type="button"
                    onClick={() => void refreshChangedPrices(checkoutItems)}
                    disabled={cartBusy || cartLoadFailed}
                    className="rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                  >
                    {acceptingPrices ? "Updating prices…" : "Accept updated prices"}
                  </button>
                </div>
              )}
              {hasMixedCurrencies && (
                <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                  Items with different currencies cannot be checked out together.
                  Please check out one currency at a time.
                </div>
              )}

            </div>
            <aside className={ORDER_SUMMARY_CLASS} aria-label="Cart summary">
              <h2 className="font-medium">{choosingMakers && "Selected · "}{itemCount === 1 ? "1 item" : `${itemCount} items`}</h2>
              {paidAlongsideHold && (
                <p className="text-sm text-neutral-600">Your cart may still include items you’ve paid for. Check your orders before paying again.</p>
              )}
              {!hasMixedCurrencies && !paidAlongsideHold && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-neutral-600">Item subtotal</span>
                  <span className="font-semibold">
                    <RollingAmount cents={reviewSubtotal(checkoutItems)} currency={cartCurrency} />
                  </span>
                </div>
              )}
              {!heldCheckout && !hasMixedCurrencies && (
                <p className="text-sm text-neutral-600">
                  {totalGiftWrappingCents > 0 ? "Gift wrapping, shipping and tax come next." : "Shipping and tax come next."}
                </p>
              )}
              {separatePayments}
              {needsSignIn ? (
                <Link
                  href={signInPathForRedirect("/cart")}
                  className="btn btn-primary w-full"
                >
                  Sign in to check out
                </Link>
              ) : heldCheckout ? null : newCheckoutEnabled === false ? (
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
                    if (cartBusy || hasBlockingCartChange) return;
                    setError(null);
                    setStep("address");
                    router.push("/cart?step=address", { scroll: false });
                  }}
                  disabled={items.length === 0 || hasBlockingCartChange}
                  aria-busy={cartBusy || undefined}
                  className="group inline-flex items-center justify-center gap-1 btn btn-primary w-full"
                >
                  Continue to address
                  <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                </button>
              )}
            </aside>
          </div>
        </>
      )}

      {/* History and deep links can bypass the disabled Continue button.
          Existing payment recovery must remain available independently. */}
      {(needsMakers || hasMixedCurrencies) && (step === "address" || step === "shipping") && (
        <div className="space-y-3">
          <p role="alert">{needsMakers ? "Choose makers in your cart before checking out." :
            "Items with different currencies cannot be checked out together."}</p>
          <button type="button" className="btn btn-secondary" onClick={() => revisitStep("review")}>
            Review cart
          </button>
        </div>
      )}

      {/* Step 2: Address */}
      {step === "address" && !needsMakers && !hasMixedCurrencies && (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-10">
          <div className="min-w-0">
            <h2 className="font-display text-2xl text-neutral-900 mb-6">
              Shipping address
            </h2>
            <ShippingAddressForm
              viewerId={viewerId}
              isSignedIn={!needsSignIn}
              initialAddress={shippingAddress}
              onBack={() => revisitStep("review")}
              onConfirm={(address) => {
                if (!routeActiveRef.current) return;
                setShippingAddress(address);
                clearCartSessionStorage({ includeAddress: true });
                setSelectedRates({});
                setClientSecrets([]);
                clearCompletedCheckoutSessions();
                setStep("shipping");
                router.push("/cart?step=shipping", { scroll: false });
              }}
            />
          </div>
          <aside className={`hidden text-sm lg:block ${ORDER_SUMMARY_CLASS}`}>
            <div className="flex justify-between gap-2 font-medium">
              <span>{itemCount} {itemCount === 1 ? "item" : "items"}</span>
              <span className="tabular-nums">{formatCurrencyCents(reviewSubtotal(checkoutItems), cartCurrency)}</span>
            </div>
            <p className="mt-2 text-neutral-600">Item subtotal before shipping, gift wrap and tax.</p>
          </aside>
        </div>
      )}

      {/* Step 3: Shipping */}
      {step === "shipping" && shippingAddress && !needsMakers && !hasMixedCurrencies && (
        <>
          {/* Address summary */}
          <div className="flex items-center justify-between gap-4 mb-6 p-3 rounded-md bg-[#EFEAE0]">
            <CheckoutAddressSummary address={shippingAddress} label="Checkout address" />
            <button
              type="button"
              disabled={creatingSession}
              onClick={() => revisitStep("address")}
              className="text-sm text-neutral-500 hover:text-neutral-700 whitespace-nowrap flex-shrink-0 disabled:cursor-wait disabled:opacity-50"
            >
              Change
            </button>
          </div>

          <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
            {/* Shipping rate selectors */}
            <div className="min-w-0 flex-1 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-x-3">
                <h2 className="font-display text-xl text-neutral-900">Choose shipping</h2>
                <button
                  type="button"
                  disabled={creatingSession}
                  className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4 disabled:opacity-50"
                  onClick={() => revisitStep("review")}
                >
                  Edit cart quantities
                </button>
              </div>
              {groups.map((g) => (
                <ShippingRateSelector
                  viewerId={viewerId}
                  key={`${g.sellerId}:${quoteRevisions[g.sellerId] ?? 0}`}
                  sellerId={g.sellerId}
                  sellerDisplayName={g.sellerName}
                  address={shippingAddress}
                  selectedRate={selectedRates[g.sellerId] ?? null}
                  onReviewCart={() => revisitStep("review")}
                  previousChoice={previousChoices[g.sellerId]}
                  quoteBodyExtra={{
                    reviewedCart: g.items.map(({ id, quantity, priceVersion }) => ({ id, quantity, priceVersion })),
                  }}
                  unitCount={g.unitCount}
                  disabled={creatingSession}
                  onSelect={(rate) => {
                    if (rate) {
                      const { displayName, amountCents, currency, estDays } = rate;
                      setPreviousChoices(prev => ({ ...prev, [g.sellerId]: { displayName, amountCents, currency, estDays } }));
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
                  <span className="text-neutral-600">
                    {pickupCount === 0 ? "Shipping" : pickupCount === groups.length ? "Local pickup" : "Shipping and pickup"}
                  </span>
                  <span className="font-medium">
                    {allRatesSelected ? (
                      <RollingAmount
                        cents={totalShippingCents}
                        currency={cartCurrency}
                      />
                    ) : (
                      "Choose an option"
                    )}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-600">Tax</span>
                  <span className="text-neutral-500">
                    Calculated at checkout
                  </span>
                </div>
                <hr className="border-neutral-100" />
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

              {separatePayments}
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
                onClick={() => revisitStep("address")}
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

      {step === "payment" && currentPayment && (
        <div className="mx-auto max-w-[44rem] space-y-6">
          {shippingAddress && (
            <div className="mb-6 p-3 rounded-md bg-[#EFEAE0]">
              {currentPayment.pickup
                ? <PickupSummary />
                : <CheckoutAddressSummary address={shippingAddress} />}
            </div>
          )}

          {currentPayment.unitCount !== undefined && (
            <p className="text-sm font-medium">
              {currentPayment.unitCount === 1 ? "1 item in this payment" : `${currentPayment.unitCount} items in this payment`}
            </p>
          )}
          {currentPayment.resumed && (
            <p role="status" className="mb-3 rounded-xl bg-[#F7F5F0] px-3 py-2.5 text-sm text-neutral-700">
              You’re continuing an earlier checkout. Check the items, delivery details and total before paying.
            </p>
          )}
          {(partialHistory || currentPayment.paymentSeen) && (
            <p role="status" className="text-sm text-neutral-700">
              {partialHistory ? "Some shops may be missing from this checkout." : "We found a recent payment."} Check{" "}
              <Link href="/account/orders" prefetch={false} className="underline underline-offset-4">your orders</Link>{" "}
              before paying again.
            </p>
          )}
          <div inert={rollingBackCheckout} aria-busy={rollingBackCheckout}>
            <EmbeddedCheckoutPanel
              key={paymentView + ":" + currentPayment.sessionId}
              clientSecret={currentPayment.secret}
              sellerName={currentPayment.sellerName}
              currentIndex={paymentNumber}
              totalCount={partialHistory ? null : paymentCount}
              onComplete={() => {
                if (accountSignal.aborted || !routeActiveRef.current || !activePaymentId || paymentView !== paymentViewRef.current) return;
                const pending = paymentRollbackRef.current;
                if (pending?.id === activePaymentId) {
                  pending.completed = true;
                  return;
                }
                if (activePaymentIdRef.current !== activePaymentId) return;
                activePaymentIdRef.current = null;
                if (clientSecrets.length > 1) {
                  // A sibling may have expired, been paid in another tab,
                  // or lost its payout destination during this payment.
                  submittedPaymentRef.current = activePaymentId;
                  void resumeOpenCartCheckout(routeSignal(), "handoff");
                  return;
                }
                // The receipt page verifies the final payment directly.
                replaceWithCompletedCheckout(
                  [...completedSessionIds, activePaymentId], currentPayment.skippedGiftSellerIds,
                );
              }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-neutral-600">
            {completedSessionIds.size === 0 ? (
              <button
                onClick={handleReturnToShippingFromPayment}
                disabled={rollingBackCheckout}
                className="hover:text-neutral-900"
              >
                {currentPayment.paymentSeen
                  ? rollingBackCheckout ? "Cancelling..." : "Cancel remaining checkout"
                  : rollingBackCheckout ? "Returning..." : "← Back to shipping"}
              </button>
            ) : (
              <p>Each maker receives a separate order.</p>
            )}
            <button
              type="button"
              onClick={() => {
                if (paymentRollbackRef.current || !activePaymentId ||
                    activePaymentIdRef.current !== activePaymentId || paymentView !== paymentViewRef.current) return;
                void resumeOpenCartCheckout(routeSignal());
              }}
              disabled={resumingCheckout || rollingBackCheckout}
              className="btn btn-secondary btn-sm"
            >
              Check payment status
            </button>
          </div>
        </div>
      )}
      </div>
    </main>
  );
}
