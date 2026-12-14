// src/app/cart/page.tsx
"use client";

import * as React from "react";
import { Suspense } from "react";
import { flushSync } from "react-dom";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import GiftNoteSection from "@/components/GiftNoteSection";
import CheckoutSteps from "@/components/CheckoutSteps";
import CheckoutAddressSummary from "@/components/CheckoutAddressSummary";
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
  CART_GIFTS_KEY,
  clearCartGiftNotes,
  clearCartSessionStorage,
  readCartSessionJson,
  writeCartSessionJson,
} from "@/lib/cartSessionStorage";
import { checkoutReceiptPath } from "@/lib/checkoutSuccessState";
import { clientSecretMatchesSession } from "@/lib/checkoutStockReservationRepairState";
import { localAccountSignal } from "@/lib/localAccountState";
import {
  addAnonymousCartItemWithStockFallback,
  mergeAnonymousCartItemsToAccount,
} from "@/lib/anonymousCartMerge";
import { notifyCartUpdated } from "@/lib/cartEvents";
import { signInPathForRedirect } from "@/lib/internalReturnUrl";
import { publicListingPath } from "@/lib/publicPaths";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import {
  cartQuantityLimit,
  heldCheckoutFromResume,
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
  const [generation, resetCart] = React.useReducer(
    (value: number) => value + 1, 0,
  );
  return (
    <Suspense fallback={<CartLoadingSkeleton />}>
      <CartPage key={generation} resetCart={resetCart} afterClear={generation > 0} />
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
  resumed?: boolean;
};

function sessionIdFromClientSecret(secret: string) {
  return secret.includes("_secret_") ? secret.split("_secret_")[0] : "";
}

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

async function mergeAnonymousCartIntoAccount(
  items: AnonymousCartItem[],
  accountSignal: AbortSignal,
): Promise<{
  mergedCount: number;
  rejectedCount: number;
  retryableFailure: boolean;
  errors: string[];
  keptAccountQuantity: boolean;
  reducedForStock: boolean;
}> {
  let keptAccountQuantity = false;
  let reducedForStock = false;
  const result = await mergeAnonymousCartItemsToAccount(items, async (item) => {
    const add = async (quantity: number) => {
      accountSignal.throwIfAborted();
      const res = await fetch("/api/cart/add", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          restore: {
            listingId: item.listingId,
            quantity,
            selectedVariantOptionIds: item.selectedVariantOptionIds,
          },
        }),
      });
      const data = await res.json().catch(() => null);
      // An interrupted success or a server predating the restore contract
      // must leave the local line available for another attempt.
      if (!data || (res.ok && data.ok !== true) || (res.status === 400 && data.error === "Invalid input")) {
        throw new Error("Saved cart restore was not confirmed.");
      }
      if (res.ok) {
        if (data.keptAccountQuantity === true) keptAccountQuantity = true;
        else if (quantity < item.quantity) reducedForStock = true;
      }
      return {
        res,
        error: typeof data?.error === "string" ? data.error : undefined,
        addable: typeof data?.addable === "number" ? data.addable : null,
        inCart: typeof data?.inCart === "number" ? data.inCart : 0,
        lineInCart: typeof data?.lineInCart === "number" ? data.lineInCart : 0,
      };
    };
    return addAnonymousCartItemWithStockFallback(item, async (quantity) => {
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
  return { ...result, keptAccountQuantity, reducedForStock };
}

type CheckoutRollbackResult = {
  ok: boolean;
  openSessionIds: string[];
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
    if (accountSignal.aborted) {
      allRestored = false;
      for (const id of uniqueSessionIds.slice(offset)) retrySessionIds.add(id);
      break;
    }
    const batchSessionIds = uniqueSessionIds.slice(offset, offset + 20);
    let result: { results?: unknown } | null = null;
    try {
      const response = await fetch("/api/cart/checkout/rollback", {
        method: "POST",
        keepalive: true,
        headers: { "content-type": "application/json" },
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
      } else if (candidate.reason !== "not_found") {
        // Older servers also return not_restorable for an unknown status.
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

function CartPage({ resetCart, afterClear }: { resetCart: () => void; afterClear: boolean }) {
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
  const [checkingHeldCheckout, setCheckingHeldCheckout] = React.useState(
    () => afterClear || searchParams.get("step") !== "payment",
  );
  const [cancellingHeldCheckout, setCancellingHeldCheckout] =
    React.useState(false);

  // per-seller gift state
  const [giftBySeller, setGiftBySeller] = React.useState<
    Record<string, CartGiftSelection>
  >({});
  const [giftStorageLoaded, setGiftStorageLoaded] = React.useState(false);
  React.useEffect(() => {
    setGiftBySeller(
      readCartSessionJson<Record<string, CartGiftSelection>>(
        CART_GIFTS_KEY,
        {},
      ),
    );
    setGiftStorageLoaded(true);
  }, []);
  React.useEffect(() => {
    if (giftStorageLoaded && !accountSignal.aborted) writeCartSessionJson(CART_GIFTS_KEY, giftBySeller);
  }, [giftBySeller, giftStorageLoaded, accountSignal]);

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
  // Loading rows and looking up a previous payment are independent. A
  // successful cart read cannot clear an unresolved payment lookup.
  const [resumeIssue, setResumeIssue] = React.useState<
    "retry" | "sign-in" | "receipt" | "separate-paid" | null
  >(null);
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
  React.useEffect(() => {
    if (!stepChanged) return;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const cart = document.querySelector("main[data-cart-steps]");
    // The previous step's submit button has unmounted. Announce the new
    // step without opening the mobile keyboard or jumping past the form.
    cart?.querySelector<HTMLElement>('[aria-current="step"]')?.focus({ preventScroll: true });
    cart?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" });
  }, [stepChanged, step]);

  // Only the displayed payment may advance the sequence. Retire its ID
  // before updating React state, even for two completions in one tick.
  const activePaymentId = step === "payment" && !resumeIssue && !resumingCheckout
    ? clientSecrets[currentPaymentIndex]?.sessionId ?? null
    : null;
  React.useLayoutEffect(() => {
    activePaymentIdRef.current = activePaymentId;
    return () => { activePaymentIdRef.current = null; };
  }, [activePaymentId, paymentView]);
  // Undo for a removed line only makes sense on the Cart step: once checkout
  // moves on, a re-added line would not match the payment sessions it opens.
  // Leaving the step takes any Undo toast with it.
  const undoToastIds = React.useRef<number[]>([]);
  React.useEffect(() => {
    const ids = undoToastIds.current;
    if (step !== "review") return;
    return () => ids.splice(0).forEach(dismiss);
  }, [step, dismiss]);

  const receiptMayBePartialRef = React.useRef(false);
  const clearCompletedCheckoutSessions = React.useCallback(() => {
    receiptMayBePartialRef.current = false;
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

  function replaceWithCompletedCheckout(sessionIds: string[]) {
    setResumeIssue("receipt");
    clearCartSessionStorage({ includeAddress: true });
    clearCartGiftNotes();
    setHeldCheckout(null);
    router.replace(checkoutReceiptPath(
      sessionIds[sessionIds.length - 1], sessionIds, receiptMayBePartialRef.current,
    ));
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
        processingSessionIds: [...processingSessionIds],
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
      setStep("payment");
      router.replace("/cart?step=payment", { scroll: false });
      return "payment";
    }

    if (rollback.completedSessionIds.length > 0) {
      replaceWithCompletedCheckout(rollback.completedSessionIds);
      return "completed";
    }
    setClientSecrets([]);
    setCurrentPaymentIndex(0);
    setHeldCheckout(null);
    setStep("review");
    router.replace("/cart", { scroll: false });
    return "cleared";
  }

  async function resumeOpenCartCheckout(
    signal: AbortSignal,
  ): Promise<ResumeCheckoutResult> {
    if (accountSignal.aborted || signal.aborted || !routeActiveRef.current) return "aborted";
    // Both manual and browser-restore checks retire the mounted panel.
    // A delayed completion must not attach to a new copy of the same session.
    if (step === "payment") {
      activePaymentIdRef.current = null;
      setPaymentView(++paymentViewRef.current);
    }
    const generation = ++resumeGenerationRef.current;
    setResumingCheckout(true);
    setError(null);
    try {
      const res = await fetch("/api/cart/checkout/resume", {
        cache: "no-store",
        signal,
      });
      if (generation !== resumeGenerationRef.current) return "aborted";
      if (res.status === 401) {
        setResumeIssue("sign-in");
        setNeedsSignIn(true);
        return "failed";
      }
      const data = await res.json();
      if (generation !== resumeGenerationRef.current) return "aborted";
      if (res.status === 409 && data?.code === "SEPARATE_PAID_CHECKOUTS") {
        setResumeIssue("separate-paid");
        return "failed";
      }
      if (!res.ok) throw new Error(data?.error || "Could not resume checkout.");
      // Never filter away a malformed payment and interpret what remains
      // as permission to start over. The server returns all three lists.
      // The endpoint finds the account's current attempt. Another tab may
      // have started a different one while this payment page was cached.
      const expectedId = step === "payment" ? clientSecrets[currentPaymentIndex]?.sessionId : null;
      if (data.separateCheckouts !== undefined) {
        const held = heldCheckoutFromResume(data);
        if (!held?.multipleCheckouts || completedSessionIds.size ||
            (expectedId && !held.sessionIds.includes(expectedId)) ||
            heldCheckout?.processingSessionIds?.some(id => !held.processingSessionIds?.includes(id))) throw new Error("Could not verify separate checkouts.");
        setResumeIssue(null);
        setClientSecrets([]);
        setCurrentPaymentIndex(0);
        clearCompletedCheckoutSessions();
        setHeldCheckout(held);
        setStep("review");
        router.replace("/cart", { scroll: false });
        return held.processingSessionIds ? "processing" : "cleanup";
      }
      const resumedSecrets: ClientSecretEntry[] = data.clientSecrets;
      const resumedCompletedIds: string[] = data.completedSessionIds;
      const resumedProcessingSessions: { sellerId: string; sessionId: string }[] = data.processingSessions;
      const ids = new Set<string>();
      function acceptId(id: string) {
        if (typeof id !== "string" || !/^cs_[A-Za-z0-9_]{1,252}$/.test(id) || ids.has(id)) return false;
        ids.add(id);
        return true;
      }
      function acceptSeller(entry: { sellerId: string; sessionId: string }) {
        return typeof entry?.sellerId === "string" && entry.sellerId.length > 0 && acceptId(entry.sessionId);
      }
      const address = data.shippingAddress;
      if (
        data.verificationRequired === true ||
        !Array.isArray(resumedSecrets) ||
        !resumedSecrets.every(entry => acceptSeller(entry) &&
          typeof entry.sellerName === "string" && entry.sellerName.length > 0 &&
          clientSecretMatchesSession(entry.sessionId, entry.secret)) ||
        !Array.isArray(resumedCompletedIds) || !resumedCompletedIds.every(acceptId) ||
        !Array.isArray(resumedProcessingSessions) || !resumedProcessingSessions.every(acceptSeller) ||
        (address !== null && (
          !address || !resumedSecrets.length ||
          ![address.name, address.line1, address.city, address.state, address.postalCode].every(
            field => typeof field === "string" && field.trim().length > 0,
          ) ||
          ![address.line2, address.phone].every(field => field == null || typeof field === "string")
        ))
      ) throw new Error("Could not verify checkout status.");
      // A sibling shop can still be open after a processing payment disappears
      // from the lookup. Only a paid or still-processing result accounts for it.
      if ((expectedId && ids.size && !ids.has(expectedId)) ||
          [...completedSessionIds].some(id => !resumedCompletedIds.includes(id)) ||
          heldCheckout?.processingSessionIds?.some(id =>
            !resumedCompletedIds.includes(id) && !resumedProcessingSessions.some(entry => entry.sessionId === id)
          )) {
        setResumeIssue("retry");
        return "failed";
      }
      receiptMayBePartialRef.current ||= data.receiptMayBePartial === true;
      setResumeIssue(null);
      if (resumedProcessingSessions.length > 0) {
        const heldEntries = [
          ...resumedSecrets.map((entry) => ({
            sellerId: entry.sellerId,
            sessionId: entry.sessionId,
          })),
          ...resumedProcessingSessions,
        ];
        setClientSecrets([]);
        setCurrentPaymentIndex(0);
        setCompletedSessionIds(new Set(resumedCompletedIds));
        setHeldCheckout({
          sellerIds: heldEntries.map((entry) => entry.sellerId),
          sessionIds: heldEntries.map((entry) => entry.sessionId),
          cleanupOnly: true,
          processingSessionIds: resumedProcessingSessions.map(entry => entry.sessionId),
        });
        setStep("review");
        router.replace("/cart", { scroll: false });
        return "processing";
      }
      if (resumedSecrets.length === 0 && resumedCompletedIds.length > 0) {
        // Replace, or Back from the receipt lands here and bounces straight back.
        replaceWithCompletedCheckout(resumedCompletedIds);
        return "resumed";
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
          "We couldn’t confirm the delivery details for every shop in this checkout. Cancel it before starting again.",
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
        setError(
          "That checkout is no longer available. Review your cart and start checkout again.",
        );
        return "absent";
      }
      setShippingAddress({ ...address, line2: address.line2 ?? "", phone: address.phone ?? "" });
      setClientSecrets(resumedSecrets.map(entry => ({ ...entry, resumed: true })));
      setCurrentPaymentIndex(0);
      setCompletedSessionIds(new Set(resumedCompletedIds));
      setStep("payment");
      router.replace("/cart?step=payment", { scroll: false });
      return "resumed";
    } catch {
      if (generation !== resumeGenerationRef.current || signal.aborted || accountSignal.aborted) return "aborted";
      setResumeIssue("retry");
      return "failed";
    } finally {
      if (!signal.aborted && !accountSignal.aborted) setResumingCheckout(false);
    }
  }

  // The browser can revive a mounted payment form without running the initial
  // status lookup. Invalidate its callbacks even if the same session returns.
  React.useEffect(() => {
    if (!activePaymentId) return;
    function recheckPayment(event: PageTransitionEvent) {
      if (!event.persisted || !activePaymentIdRef.current || paymentRollbackRef.current ||
          accountSignal.aborted || !routeActiveRef.current) return;
      void resumeOpenCartCheckout(routeSignal());
    }
    window.addEventListener("pageshow", recheckPayment);
    return () => window.removeEventListener("pageshow", recheckPayment);
  });

  async function findHeldCheckout(signal: AbortSignal, knownHold = false) {
    const attempt = checkoutAttemptRef.current;
    const current = () => !signal.aborted && routeActiveRef.current && !accountSignal.aborted &&
      attempt === checkoutAttemptRef.current;
    try {
      const res = await fetch("/api/cart/checkout/resume?open=1", {
        cache: "no-store",
        signal,
      });
      if (!res.ok) throw new Error("Checkout lookup failed");
      const data = await res.json();
      if (!current()) return;
      const held = heldCheckoutFromResume(data);
      if (!held) {
        const empty = Array.isArray(data?.clientSecrets) && data.clientSecrets.length === 0 &&
          (data.processingSessions === undefined ||
            (Array.isArray(data.processingSessions) && data.processingSessions.length === 0));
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

  async function continueHeldCheckout() {
    const outcome = await resumeOpenCartCheckout(routeSignal());
    if (outcome === "resumed" || outcome === "absent") {
      setHeldCheckout(null);
    }
  }

  async function cancelHeldCheckout() {
    if (!routeActiveRef.current || !heldCheckout || heldCheckout.processingSessionIds || cancellingHeldCheckout) return;
    setCancellingHeldCheckout(true);
    setError(null);
    try {
      const rollback = await rollbackCheckoutSessions([...heldCheckout.sessionIds], accountSignal);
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
            processingSessionIds: rollback.processingSessionIds,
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
        if (heldCheckout.multipleCheckouts) {
          // Separate attempts have separate receipts. Never combine their IDs.
          router.replace("/account/orders");
          return;
        }
        replaceWithCompletedCheckout(finishedSessionIds);
        return;
      }
      setHeldCheckout(null);
      await load();
      if (!routeActiveRef.current) return;
      notifyCartUpdated();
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
    loading || resumingCheckout || cancellingHeldCheckout || acceptingPrices ||
    removingIds.size > 0 || pendingQuantities.size > 0 || stepDrafts.size > 0;

  // Back and Forward change the URL without remounting, so the step follows it.
  const urlStep = searchParams.get("step");
  const lastUrlStepRef = React.useRef(urlStep);
  React.useEffect(() => {
    if (lastUrlStepRef.current === urlStep) return;
    lastUrlStepRef.current = urlStep;
    const stepFromUrl: CheckoutStep =
      urlStep === "address" || urlStep === "shipping" || urlStep === "payment"
        ? urlStep
        : "review";
    if (stepFromUrl === step) return;
    // History must respect pending edits and existing checkout holds.
    if (step === "review" && (holdActionBusy || cartLoadFailed || checkingHeldCheckout || heldCheckout || resumeIssue)) {
      router.replace("/cart", { scroll: false });
      return;
    }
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
    // A history round trip must not make the old token payable while
    // the new shipping choices are still loading.
    if (step === "shipping") setSelectedRates({});
    setStep(stepFromUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlStep]);

  // Safety guards
  React.useEffect(() => {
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
  }, [step, shippingAddress, clientSecrets, resumingCheckout]);

  // Do not let a deep link or stale client-side navigation send someone
  // through address and rate selection when new Checkout Sessions are closed.
  // Existing sessions remain resumable and payable.
  React.useEffect(() => {
    if (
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
    setError(null);
    setCartLoadFailed(false);
    try {
      const anonymousItems = readAnonymousCartItems();
      const res = await fetch("/api/cart", { cache: "no-store" });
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
      if (!res.ok) {
        throw new Error(data?.error || "Failed to load cart");
      }
      if (!Array.isArray(data?.items)) throw new Error("Could not verify your cart. Please retry.");
      applyCheckoutAvailability(data);

      if (mode === "restore" && anonymousItems.length > 0) {
        const mergeResult = await mergeAnonymousCartIntoAccount(anonymousItems, accountSignal);
        if (accountSignal.aborted) return;
        // A restore already sent may have committed even after this load
        // became obsolete. Notify counts, but don't overwrite the new page.
        if (mergeResult.mergedCount > 0 || mergeResult.rejectedCount > 0) {
          notifyCartUpdated();
        }
        if (isStale()) return;
        if (mergeResult.retryableFailure) {
          setCartLoadFailed(true);
          setError(
            mergeResult.errors[0] ??
              "Saved cart items could not be restored right now.",
          );
        } else if (mergeResult.rejectedCount > 0) {
          setError(mergeResult.errors.join(" "));
        }
        const refreshed = await fetch("/api/cart", { cache: "no-store" });
        if (!refreshed.ok) {
          const data = await refreshed.json().catch(() => ({}));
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
      setError((e as Error).message || "Failed to load cart");
      setCartLoadFailed(true);
    } finally {
      if (!isStale()) {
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
  React.useEffect(() => {
    crossTabStateRef.current = {
      step,
      busy: loading || removingIds.size > 0 || pendingQuantities.size > 0 || stepDrafts.size > 0,
      load,
    };
  });
  React.useEffect(() => {
    void crossTabStateRef.current.load();
    if (!("BroadcastChannel" in window)) return;
    const channel = new BroadcastChannel("grainline-cart");
    channel.onmessage = (event) => {
      if (event.data?.type !== "cart:updated") return;
      const current = crossTabStateRef.current;
      if (current.step === "review" && !current.busy) void current.load();
    };
    return () => channel.close();
  }, []);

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
      clearCartSessionStorage();
      setSelectedRates({});
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      clearCompletedCheckoutSessions();
      return true;
    }

    if (heldCheckout?.processingSessionIds || heldCheckout?.multipleCheckouts) return false;
    setPendingQuantities((current) =>
      new Map(current).set(cartItemId, quantity),
    );
    let submitted = false;
    let refusal: string | undefined;
    const invalidateCheckout = () => {
      clearCartSessionStorage();
      setSelectedRates({});
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      clearCompletedCheckoutSessions();
    };
    try {
      // Changing the cart ends the checkout built from it. Release its hold
      // first, or the update is judged against stock this buyer is holding.
      if (heldCheckout) {
        const rollback = await rollbackCheckoutSessions([...heldCheckout.sessionIds], accountSignal);
        if (!routeActiveRef.current) return false;
        if (rollback.processingSessionIds.length || rollback.retrySessionIds.length) {
          for (const id of rollback.completedSessionIds) markCheckoutSessionCompleted(id);
        }
        if (rollback.processingSessionIds.length > 0) {
          setHeldCheckout({
            ...heldCheckout,
            cleanupOnly: true,
            processingSessionIds: rollback.processingSessionIds,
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
      submitted = true;
      const res = await fetch("/api/cart/update", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cartItemId, quantity, expectedQuantity }),
      });
      const data = await res.json();
      if (!res.ok || data?.ok !== true) {
        if (!res.ok && typeof data?.error === "string") refusal = data.error;
        throw new Error("Could not confirm the cart update.");
      }
      submitted = false;
      if (!routeActiveRef.current || accountSignal.aborted) return false;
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
      if (submitted) {
        // A dropped response can follow a committed write. Read back once,
        // without replaying this request or sending queued edits.
        invalidateCheckout();
        const latest = await load("readOnly");
        if (!latest || !routeActiveRef.current || accountSignal.aborted) return false;
        notifyCartUpdated();
        if (refusal) setError(refusal);
        else toast("Cart refreshed. Check your items before continuing.", "info");
        return false;
      }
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

  // Undo for a removed line: the saved browser cart gets the exact entry
  // back in its old place; an account cart re-adds the same piece, options
  // and quantity (at today's price).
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
        const res = await fetch("/api/cart/add", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            listingId: removed.listing.id,
            quantity: removed.quantity,
            selectedVariantOptionIds: removed.selectedVariantOptionIds ?? [],
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok)
          throw new Error(data?.error || "Could not put that item back.");
        await load();
      }
      if (!routeActiveRef.current) return;
      notifyCartUpdated();
      clearCartSessionStorage();
      setSelectedRates({});
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      clearCompletedCheckoutSessions();
    } catch (e) {
      if (!routeActiveRef.current) return;
      toast((e as Error).message || "Could not put that item back.", "error");
    }
  }

  async function refreshChangedPrices() {
    if (!routeActiveRef.current || heldCheckout?.processingSessionIds || heldCheckout?.multipleCheckouts) return;
    const changedItems = items.filter(
      (item) => item.priceChanged && !item.variantUnavailable,
    );
    if (changedItems.length === 0 || acceptingPricesRef.current) return;
    acceptingPricesRef.current = true;
    setAcceptingPrices(true);
    setError(null);
    let needsReload = false;
    try {
      // The open checkout has the old price, and it holds the stock this is judged against.
      if (heldCheckout) {
        const rollback = await rollbackCheckoutSessions([...heldCheckout.sessionIds], accountSignal);
        if (!routeActiveRef.current) return;
        if (rollback.processingSessionIds.length || rollback.retrySessionIds.length) {
          for (const id of rollback.completedSessionIds) markCheckoutSessionCompleted(id);
        }
        if (rollback.processingSessionIds.length > 0) {
          setHeldCheckout({
            ...heldCheckout,
            cleanupOnly: true,
            processingSessionIds: rollback.processingSessionIds,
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
        if (!routeActiveRef.current) return;
        const res = await fetch("/api/cart/update", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            cartItemId: item.id,
            quantity: item.quantity,
            acceptPrice: { cents: item.livePriceCents, version: item.livePriceVersion },
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          if (res.status === 409) needsReload = true;
          throw new Error(data?.error || "Failed to refresh cart prices");
        }
        needsReload = true;
      }
      await load();
      if (!routeActiveRef.current) return;
      notifyCartUpdated();
      clearCartSessionStorage();
      setSelectedRates({});
      setClientSecrets([]);
      setCurrentPaymentIndex(0);
      clearCompletedCheckoutSessions();
    } catch (e) {
      const message = (e as Error).message;
      setError(message);
      // Each line saves on its own, so some may already be accepted: reload
      // so the cart shows which, and a retry starts from the rest. The reload
      // clears errors, so the refusal is shown again after it.
      if (needsReload && routeActiveRef.current) {
        await load().catch(() => {});
        if (routeActiveRef.current) setError(message);
      }
    } finally {
      acceptingPricesRef.current = false;
      setAcceptingPrices(false);
    }
  }

  if (resumeIssue === "receipt" || (resumingCheckout && (!clientSecrets.length || step === "payment")))
    return (
      <main className="mx-auto max-w-3xl p-4 sm:p-8" role="status">
        {resumeIssue === "receipt" ? "Opening your receipt…" : "Checking payment status…"}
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

  if (resumeIssue) {
    const signIn = resumeIssue === "sign-in";
    return (
      <CartEmptyState
        title={signIn ? "Sign in to check your payment" : "We couldn’t confirm your payment status"}
        description="Check your previous checkout before starting another payment."
      >
        {signIn ? (
          <Link href={signInPathForRedirect("/cart?step=payment")} className="btn btn-primary">
            Sign in
          </Link>
        ) : (
          <button type="button" className="btn btn-primary" disabled={resumingCheckout}
            onClick={() => void continueHeldCheckout()}>
            Check payment status
          </button>
        )}
        <Link href="/account/orders" className="btn btn-secondary">View orders</Link>
      </CartEmptyState>
    );
  }

  if ((loading && !hasLoadedCart) || checkingHeldCheckout)
    return <CartLoadingSkeleton />;

  // A processing payment can still be checked, but its cart cannot be edited.
  const editsBlocked = !!heldCheckout?.processingSessionIds || heldCheckout?.multipleCheckouts === true;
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
          onClick: () => void restoreRemovedItem(removed, anonymousEntry),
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
  const hasStockExceeded = items.some(
    (i) => i.stockExceeded && !heldSellerIds.has(i.listing.sellerId),
  );
  const hasMixedCurrencies =
    new Set(
      items.map((i) => (i.listing.currency || DEFAULT_CURRENCY).toLowerCase()),
    ).size > 1;
  const cartCurrency = items[0]?.listing.currency || DEFAULT_CURRENCY;
  const hasBlockingCartChange =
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
  const sellerSections = groups.map((g) => (
    <section key={g.sellerId}>
      <header className="flex items-center justify-between border-b border-neutral-200/70 pb-3">
        <div className="text-sm text-neutral-700">
          <span className="text-neutral-500">Maker:</span>{" "}
          <span className="font-medium">{g.sellerName}</span>
        </div>
        {/* With one maker this is the order subtotal below, so show it only
              when the cart is split across makers. */}
        {groups.length > 1 && !hasMixedCurrencies && (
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
            setGiftBySeller((prev) => ({
              ...prev,
              [g.sellerId]: { giftNote: note, giftWrapping: wrapping },
            }))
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
    // Set when the server says these pieces are held by a checkout the cart
    // did not know about (its first lookup missed it).
    let missedHeldCheckout = false;
    // Until a shop returns a definite refusal or a verified session, it may
    // have reserved stock even if the connection drops.
    let needsStatusCheck = false;
    let reviewCart = false;
    let refreshSeller = "";
    try {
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

        needsStatusCheck = true;
        const res = await fetch("/api/cart/checkout-seller", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            sellerId: g.sellerId,
            checkoutGroupId,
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
        // A late error from an abandoned attempt must not reload the cart,
        // overwrite its draft or navigate back from the buyer's next page.
        if (!res.ok && attempt !== checkoutAttemptRef.current) break;
        if (!res.ok) {
          needsStatusCheck = res.status === 408 || res.status >= 500;
          reviewCart = data?.code === "PRICE_CHANGED" || data?.code === "CART_CHANGED";
          if (data?.code === "SHIPPING_CHANGED") refreshSeller = g.sellerId;
          if (data?.code === "CHECKOUT_HELD") missedHeldCheckout = true;
          throw new Error(data?.error || `Checkout failed for ${g.sellerName}`);
        }
        const clientSecret =
          typeof data.clientSecret === "string" ? data.clientSecret : "";
        const sessionId =
          data.sessionId || sessionIdFromClientSecret(clientSecret);
        if (typeof sessionId !== "string" || !/^cs_[A-Za-z0-9_]{1,252}$/.test(sessionId) ||
            !clientSecretMatchesSession(sessionId, clientSecret) ||
            secrets.some(entry => entry.sessionId === sessionId)) {
          throw new Error(`Checkout failed for ${g.sellerName}`);
        }
        needsStatusCheck = false;
        // A reused payment may still be open in a different tab. Automatic
        // cleanup owns only new sessions, even when navigation interrupts us.
        if (!data.reused) openedSessionIds.push(sessionId);
        secrets.push({
          sellerId: g.sellerId,
          sellerName: g.sellerName,
          secret: clientSecret,
          sessionId,
          resumed: data.reused === true,
        });
      }

      if (attempt !== checkoutAttemptRef.current) {
        // The buyer went back while this was being prepared.
        // Keep the creation lock until bounded server cleanup settles, so a
        // replacement checkout cannot race the old sessions' release.
        if (openedSessionIds.length > 0 && !accountSignal.aborted) {
          await rollbackCheckoutSessions(openedSessionIds, accountSignal);
        }
        return;
      }
      setClientSecrets(secrets);
      setCurrentPaymentIndex(0);
      setStep("payment");
      router.replace("/cart?step=payment", { scroll: false });
    } catch (e) {
      if (attempt !== checkoutAttemptRef.current) {
        if (openedSessionIds.length > 0 && !accountSignal.aborted) {
          await rollbackCheckoutSessions(openedSessionIds, accountSignal);
        }
        return;
      }
      const message = (e as Error).message;
      if (openedSessionIds.length > 0) {
        const rollback = await rollbackCheckoutSessions(openedSessionIds, accountSignal);
        if (attempt !== checkoutAttemptRef.current) return;
        if (!rollback.ok && missedHeldCheckout) needsStatusCheck = true;
        if (!rollback.ok && !needsStatusCheck && secrets.length === openedSessionIds.length) {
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
            setError(
              `${message} The attempted checkouts are no longer payable. Review your cart and try again.`,
            );
          }
          return;
        }
      }
      // A partial rollback cannot tell us what happened at a shop whose
      // reply was lost. Check every shop before showing a payment or retry.
      if (needsStatusCheck || secrets.length !== openedSessionIds.length) {
        setResumeIssue("retry");
        return;
      }
      // A previous shop may still be holding the last unit. Release it before
      // reloading stock, and keep recovery in control if release failed.
      if (reviewCart) {
        await load();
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
        setCurrentPaymentIndex(0);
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
      creatingSessionRef.current = false;
      setCreatingSession(false);
    }
  }

  async function handleReturnToShippingFromPayment() {
    if (!routeActiveRef.current || rollingBackCheckout) return;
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
        if (recovery === "payment") {
          setError(
            "We couldn't cancel one checkout yet. It is still open; try returning to shipping again shortly.",
          );
        } else if (recovery === "processing") {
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
      setCurrentPaymentIndex(0);
      clearCompletedCheckoutSessions();
      setSelectedRates({});
      setStep("shipping");
      router.replace("/cart?step=shipping", { scroll: false });
    } finally {
      paymentRollbackRef.current = null;
      setRollingBackCheckout(false);
    }
  }

  const itemCount = items.reduce((sum, item) => sum + reviewQuantity(item), 0);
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
      // The cart may have changed in another tab or while fetching a quote.
      // Refresh stock, choices and price confirmations before the next edit.
      void load();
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
              <span>
                {heldCheckout.multipleCheckouts
                  ? heldCheckout.processingSessionIds
                    ? "You have separate checkouts and a payment is processing. Check its status before changing your cart."
                    : "You have separate checkouts. Check their status, or cancel all open checkouts in this cart to start again."
                  : heldCheckout.processingSessionIds
                    ? "Check your payment status before trying again or making changes to your cart."
                    : heldCheckout.cleanupOnly
                      ? "Checkout cleanup needs another try before you can change this cart."
                      : "Your pieces are held for checkout. Editing the cart ends this checkout. Cancel checkout to check available stock before adding more."}
              </span>
              <div className="flex shrink-0 flex-wrap gap-2">
                {heldCheckout.processingSessionIds || heldCheckout.multipleCheckouts ? (
                  <button
                    type="button"
                    onClick={() => void continueHeldCheckout()}
                    disabled={holdActionBusy}
                    className="btn btn-secondary btn-sm"
                  >
                    {resumingCheckout ? "Checking..." : "Check payment status"}
                  </button>
                ) : !heldCheckout.cleanupOnly ? (
                  <button
                    type="button"
                    onClick={() => void continueHeldCheckout()}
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
                    onClick={refreshChangedPrices}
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
              <h2 className="font-medium">{itemCount === 1 ? "1 item" : `${itemCount} items`}</h2>
              {!hasMixedCurrencies && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-neutral-600">Item subtotal</span>
                  <span className="font-semibold">
                    <RollingAmount cents={reviewSubtotal(items)} currency={cartCurrency} />
                  </span>
                </div>
              )}
              {!heldCheckout && !hasMixedCurrencies && (
                <p className="text-sm text-neutral-600">
                  {totalGiftWrappingCents > 0 ? "Gift wrapping, shipping and tax come next." : "Shipping and tax come next."}
                </p>
              )}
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
                    if (cartBusy) return;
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
      {hasMixedCurrencies && (step === "address" || step === "shipping") && (
        <div className="space-y-3">
          <p role="alert">Items with different currencies cannot be checked out together.</p>
          <button type="button" className="btn btn-secondary" onClick={() => revisitStep("review")}>
            Review cart
          </button>
        </div>
      )}

      {/* Step 2: Address */}
      {step === "address" && !hasMixedCurrencies && (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-10">
          <div className="min-w-0">
            <h2 className="font-display text-2xl text-neutral-900 mb-6">
              Shipping address
            </h2>
            <ShippingAddressForm
              isSignedIn={!needsSignIn}
              initialAddress={shippingAddress}
              onBack={() => revisitStep("review")}
              onConfirm={(address) => {
                if (!routeActiveRef.current) return;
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
          <aside className={`hidden text-sm lg:block ${ORDER_SUMMARY_CLASS}`}>
            <div className="flex justify-between gap-2 font-medium">
              <span>{itemCount} {itemCount === 1 ? "item" : "items"}</span>
              <span className="tabular-nums">{formatCurrencyCents(reviewSubtotal(items), cartCurrency)}</span>
            </div>
            <p className="mt-2 text-neutral-600">Item subtotal before shipping, gift wrap and tax.</p>
          </aside>
        </div>
      )}

      {/* Step 3: Shipping */}
      {step === "shipping" && shippingAddress && !hasMixedCurrencies && (
        <>
          {/* Address summary */}
          <div className="flex items-center justify-between gap-4 mb-6 p-3 rounded-md bg-[#EFEAE0]">
            <CheckoutAddressSummary address={shippingAddress} />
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
                  key={`${g.sellerId}:${quoteRevisions[g.sellerId] ?? 0}`}
                  sellerId={g.sellerId}
                  sellerDisplayName={g.sellerName}
                  address={shippingAddress}
                  selectedRate={selectedRates[g.sellerId] ?? null}
                  previousChoice={previousChoices[g.sellerId]}
                  quoteBodyExtra={{
                    reviewedCart: g.items.map(({ id, quantity, priceVersion }) => ({ id, quantity, priceVersion })),
                  }}
                  unitCount={g.items.reduce((total, item) => total + item.quantity, 0)}
                  disabled={creatingSession}
                  onSelect={(rate) => {
                    if (rate) {
                      const { displayName, amountCents, currency } = rate;
                      setPreviousChoices(prev => ({ ...prev, [g.sellerId]: { displayName, amountCents, currency } }));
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
                  <span className="text-neutral-600">Shipping</span>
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

      {step === "payment" && clientSecrets.length > 0 && (
        <div className="mx-auto max-w-[44rem] space-y-6">
          {shippingAddress && (
            <div className="mb-6 p-3 rounded-md bg-[#EFEAE0]">
              <CheckoutAddressSummary address={shippingAddress} />
            </div>
          )}

          {clientSecrets[currentPaymentIndex]?.resumed && (
            <p role="status" className="mb-3 rounded-xl bg-[#F7F5F0] px-3 py-2.5 text-sm text-neutral-700">
              You’re continuing an earlier checkout. Check the items, delivery details and total before paying.
            </p>
          )}
          {currentPaymentIndex < clientSecrets.length ? (
            <div inert={rollingBackCheckout} aria-busy={rollingBackCheckout}>
              <EmbeddedCheckoutPanel
                key={paymentView + ":" + clientSecrets[currentPaymentIndex].sessionId}
                clientSecret={clientSecrets[currentPaymentIndex].secret}
                sellerName={clientSecrets[currentPaymentIndex].sellerName}
                currentIndex={currentPaymentIndex + 1}
                totalCount={clientSecrets.length}
                onComplete={() => {
                  if (accountSignal.aborted || !routeActiveRef.current || !activePaymentId || paymentView !== paymentViewRef.current) return;
                  const pending = paymentRollbackRef.current;
                  if (pending?.id === activePaymentId) {
                    pending.completed = true;
                    return;
                  }
                  if (activePaymentIdRef.current !== activePaymentId) return;
                  activePaymentIdRef.current = null;
                  flushSync(() => {
                    markCheckoutSessionCompleted(
                      clientSecrets[currentPaymentIndex]?.sessionId,
                    );
                  });
                  if (currentPaymentIndex < clientSecrets.length - 1) {
                    setCurrentPaymentIndex((prev) => prev + 1);
                  } else {
                    // All payments complete — clean up and redirect
                    const sessionIds = [...new Set([
                      ...Array.from(completedSessionIds),
                      ...clientSecrets.map((entry) => entry.sessionId),
                    ])];
                    replaceWithCompletedCheckout(sessionIds);
                  }
                }}
              />
            </div>
          ) : (
            <div className="text-center py-8">
              <p className="text-neutral-600">
                All payments complete. Redirecting...
              </p>
            </div>
          )}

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
              {/* Each maker's payment expires about 31 minutes after checkout
                  opened, so a later one can lapse while earlier ones are paid.
                  This re-reads them: paid ones stay paid, expired ones drop out,
                  and if nothing is left it goes to the receipt. */}
              <button
                type="button"
                onClick={() => void resumeOpenCartCheckout(routeSignal())}
                aria-busy={resumingCheckout || undefined}
                disabled={resumingCheckout}
                className="btn btn-secondary btn-sm"
              >
                {resumingCheckout ? "Checking…" : "Check payment status"}
              </button>
            </div>
          )}
        </div>
      )}
      </div>
    </main>
  );
}
