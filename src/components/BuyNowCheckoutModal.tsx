"use client";

import { checkoutSignal, checkoutViewerHeaders } from "@/lib/checkoutRequest";
import { useState, useCallback, useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isPickupRateObjectId } from "@/lib/shippingQuoteState";
import CheckoutAddressSummary, { PickupSummary } from "@/components/CheckoutAddressSummary";
import CheckoutSteps from "./CheckoutSteps";
import ShippingAddressForm from "./ShippingAddressForm";
import ShippingRateSelector from "./ShippingRateSelector";
import GiftNoteSection from "./GiftNoteSection";
import type { ShippingAddress, SelectedShippingRate, ShippingChoiceSummary } from "@/types/checkout";
import { useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { ChevronRight } from "@/components/icons";
import { checkoutRollbackOutcomes, clientSecretMatchesSession, isCheckoutFormReply, isCheckoutSessionId, type RollbackOutcome } from "@/lib/checkoutStockReservationRepairState";
import { localAccountSignal } from "@/lib/localAccountState";
import { emitToast } from "@/components/Toast";

const EmbeddedCheckoutPanel = dynamic(() => import("./EmbeddedCheckoutPanel"), {
  ssr: false,
  loading: () => (
    <div className="rounded-md border border-neutral-200 bg-[#F7F5F0] p-4 text-sm text-neutral-600">
      Loading secure checkout...
    </div>
  ),
});

type PaymentContext = Readonly<{
  sessionId: string;
  pickup: boolean;
  quantity?: number;
  origin: "created" | "reused" | "resumed";
}>;

// Installing a form creates a new identity even when Stripe returns the
// same session after browser history restoration.
type PaymentForm = Readonly<{
  clientSecret: string;
  context: PaymentContext;
}>;

type ModalStep = "address" | "shipping" | "payment";

const BUY_NOW_STEPS = [
  { key: "address", label: "Address" },
  { key: "shipping", label: "Shipping" },
  { key: "payment", label: "Payment" },
] as const;

type Props = {
  listingId: string;
  listingTitle: string;
  listingImageUrl?: string;
  sellerName: string;
  sellerId: string;
  priceCents: number;
  currency?: string | null;
  quantity: number;
  offersGiftWrapping: boolean;
  giftWrappingPriceCents: number | null;
  selectedVariantOptionIds?: string[];
  isOpen: boolean;
  onClose: () => void;
  isSignedIn: boolean;
  viewerId: string;
  resumeOnly?: boolean;
};

// The order writer can clear the ready lock before the next resume lookup.
// Keep the exact Session's result, even when the request itself returned 200.
async function rollbackCheckoutSessions(sessionIds: [string], viewerId: string): Promise<RollbackOutcome> {
  try {
    const response = await fetch("/api/cart/checkout/rollback", {
      redirect: "error",
      signal: checkoutSignal("payment"),
      method: "POST",
      keepalive: true,
      headers: { ...checkoutViewerHeaders(viewerId), "content-type": "application/json" },
      body: JSON.stringify({ sessionIds }),
    });
    if (!response.ok) return "unknown";
    return checkoutRollbackOutcomes(sessionIds, await response.json()).get(sessionIds[0]) ?? "unknown";
  } catch {
    // A lost cancellation response does not prove that the payment stopped.
  }
  return "unknown";
}

const ROLLBACK_FAILED_MESSAGE =
  "We couldn't confirm cancellation. Check your orders before trying to pay again.";

export default function BuyNowCheckoutModal({
  listingId,
  listingTitle,
  listingImageUrl,
  sellerName,
  sellerId,
  priceCents,
  currency = DEFAULT_CURRENCY,
  quantity,
  offersGiftWrapping,
  giftWrappingPriceCents,
  selectedVariantOptionIds = [],
  isOpen,
  onClose,
  isSignedIn,
  viewerId,
  resumeOnly = false,
}: Props) {
  const router = useRouter();
  const [accountSignal] = useState(localAccountSignal);

  const [rawStep, setStep] = useState<ModalStep>("address");
  const [shippingAddress, setShippingAddress] =
    useState<ShippingAddress | null>(null);
  // A resumed checkout has no address in this dialog. Once it is cancelled
  // the dialog drops back a step, and "shipping" without an address would
  // render nothing: show the address form instead.
  const step: ModalStep = rawStep === "shipping" && !shippingAddress ? "address" : rawStep;
  const [selectedRate, setSelectedRate] = useState<SelectedShippingRate | null>(
    null,
  );
  const [quoteRevision, setQuoteRevision] = useState(0);
  const [accountChanged, setAccountChanged] = useState(false);
  const [reviewListing, setReviewListing] = useState(false);
  const [previousChoice, setPreviousChoice] = useState<ShippingChoiceSummary | undefined>(undefined);
  const [paymentForm, setPaymentForm] = useState<PaymentForm | null>(null);
  const resumedEarlierSession = paymentForm?.context.origin === "resumed";
  const [giftNote, setGiftNote] = useState("");
  const [giftWrapping, setGiftWrapping] = useState(false);
  const [creatingSession, setCreatingSession] = useState(false);
  const [resumingSession, setResumingSession] = useState(true);
  const [resumeFailed, setResumeFailed] = useState<{ sessionId: string | null } | null>(null);
  const [resumeAttempt, setResumeAttempt] = useState(0);
  const [waitingForReturn, setWaitingForReturn] = useState(false);
  const lookupInterruptedRef = useRef(false);
  // The embedded form can finish before the provider confirms payment.
  // Keep the exact session in this account's dialog until navigation commits.
  const [rollbackNotice, setRollbackNotice] = useState<{
    id: string;
    outcome: Exclude<RollbackOutcome, "restored"> | "cancel_only" | "submitted";
  } | null>(null);
  const receiptPath = rollbackNotice?.outcome === "paid" || rollbackNotice?.outcome === "submitted"
    ? `/checkout/success?session_id=${encodeURIComponent(rollbackNotice.id)}`
    : null;
  const [rollingBackSession, setRollingBackSession] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!isOpen || !dialog) return;
    // The old button disappears on step changes. Keep keyboard focus in
    // the modal and reveal the new content even on short screens.
    if (errorRef.current) return;
    const target = dialog.querySelector<HTMLElement>('[aria-current="step"]');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [isOpen, step, rollbackNotice, paymentForm]);
  useEffect(() => {
    if (!isOpen || !error) return;
    errorRef.current?.focus({ preventScroll: true });
    errorRef.current?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [isOpen, error]);
  const creatingSessionRef = useRef<boolean | "interrupted">(false);
  const createSessionRequestRef = useRef(0);
  const resumeSessionRequestRef = useRef(0);
  const completedRef = useRef(false);
  const isOpenRef = useRef(isOpen);
  const onCloseRef = useRef(onClose);
  const resumeOnlyRef = useRef(resumeOnly);
  const mountedRef = useRef(true);
  // Retire a panel synchronously before another effect or callback can act.
  const activeFormRef = useRef<PaymentForm | null>(null);
  // A retry keeps the payment and delivery method together, without a secret.
  const historySessionRef = useRef<PaymentContext | null>(null);
  const rollbackSessionPromiseRef = useRef<Promise<RollbackOutcome> | null>(null);

  // The parent passes an inline state setter. Keep the latest callback without
  // making the checkout-resume effect restart and refetch on every render.
  useEffect(() => {
    onCloseRef.current = onClose;
    resumeOnlyRef.current = resumeOnly;
  }, [onClose, resumeOnly]);

  const visible = isOpen && isSignedIn && !accountSignal.aborted;
  useDialogFocus(visible, dialogRef, onClose);
  useBodyScrollLock(visible);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  const rollbackEstablishedSession = useCallback((currentSessionId: string) => {
    if (accountSignal.aborted) return Promise.resolve<RollbackOutcome>("unknown");
    const existing = rollbackSessionPromiseRef.current;
    if (existing) return existing;

    setRollingBackSession(true);
    const rollback = rollbackCheckoutSessions([currentSessionId], viewerId);
    rollbackSessionPromiseRef.current = rollback;
    void rollback
      .then((outcome) => {
        if (accountSignal.aborted || !mountedRef.current || rollbackSessionPromiseRef.current !== rollback) return;
        if (outcome === "restored") {
          setRollbackNotice(null);
          setStep((current) => current === "payment" ? "shipping" : current);
          return;
        }
        setRollbackNotice({ id: currentSessionId, outcome });
        setStep("payment");
        if (!isOpenRef.current) {
          const message = outcome === "paid"
            ? "Payment received. Check your orders."
            : outcome === "processing" ? "Your payment is still processing." : ROLLBACK_FAILED_MESSAGE;
          emitToast(message, outcome === "unknown" ? "error" : "info");
        }
      })
      .finally(() => {
        if (rollbackSessionPromiseRef.current !== rollback) return;
        rollbackSessionPromiseRef.current = null;
        if (mountedRef.current) setRollingBackSession(false);
      });
    return rollback;
  }, [accountSignal, viewerId]);

  const resetCheckoutState = useCallback(
    ({ rollback, keepError = false }: { rollback: boolean; keepError?: boolean }) => {
      createSessionRequestRef.current += 1;
      resumeSessionRequestRef.current += 1;

      const current = activeFormRef.current;
      activeFormRef.current = null;
      if (rollback && !completedRef.current && current) {
        void rollbackEstablishedSession(current.context.sessionId);
      }
      setPaymentForm(null);
      setSelectedRate(null);
      // Closing may invalidate a request, but it can still create a Session.
      // Do not allow another creation until that request has settled/rolled back.
      setCreatingSession(!!creatingSessionRef.current);
      setResumingSession(false);
      if (!keepError) setError(null);
      setStep((currentStep) =>
        currentStep === "payment" ? "shipping" : currentStep,
      );
    },
    [rollbackEstablishedSession],
  );

  const handleAddressConfirmed = useCallback(
    (address: ShippingAddress) => {
      if (creatingSessionRef.current) return;
      resetCheckoutState({ rollback: true });
      setShippingAddress(address);
      setStep("shipping");
    },
    [resetCheckoutState],
  );

  const handleReturnToAddress = useCallback(() => {
    if (creatingSessionRef.current) return;
    resetCheckoutState({ rollback: true });
    setStep("address");
  }, [resetCheckoutState]);

  const handleRateSelected = useCallback(
    (rate: SelectedShippingRate | null, chosenByBuyer = false) => {
      if (creatingSessionRef.current) return;
      // An automatic quote refresh must not dismiss a payment refusal.
      resetCheckoutState({ rollback: true, keepError: !chosenByBuyer });
      if (rate) {
        const { displayName, amountCents, currency, estDays } = rate;
        setPreviousChoice({ displayName, amountCents, currency, estDays });
      }
      setSelectedRate(rate);
    },
    [resetCheckoutState],
  );

  const handleGiftNoteChange = useCallback(
    (note: string, wrapping: boolean) => {
      if (creatingSessionRef.current) return;
      createSessionRequestRef.current += 1;
      setCreatingSession(false);
      setGiftNote(note);
      setGiftWrapping(wrapping);
    },
    [],
  );

  // Reset payment/rate state when modal closes. Shipping rates are signed and
  // short-lived, so preserving selectedRate across re-open can create HMAC
  // failures even when the address did not change.
  useEffect(() => {
    if (!isOpen) {
      // Reopening may bring different options. Keep the payment identity,
      // but never show this dialog's new choices beside the earlier payment.
      if (historySessionRef.current) {
        historySessionRef.current = { ...historySessionRef.current, origin: "resumed" };
      }
      lookupInterruptedRef.current = false;
      setWaitingForReturn(false);
      // Recheck a cancellation-only hold on reopen. Keep submitted and
      // unresolved outcomes even after the server removes its hold.
      setRollbackNotice(current => current?.outcome === "cancel_only" ? null : current);
      setPreviousChoice(undefined);
      setReviewListing(false);
      resetCheckoutState({ rollback: true });
      setResumeFailed(null);
      setResumingSession(true);
      // A later opening may have a different price or no wrapping offer.
      setGiftWrapping(false);
    }
  }, [isOpen, resetCheckoutState]);

  useEffect(() => {
    // A late paid reply can arrive between pagehide and pageshow. Keep
    // the receipt until the browser can actually perform the navigation.
    if (!visible || accountSignal.aborted || waitingForReturn || !receiptPath || completedRef.current) return;
    // Back can interrupt replace after the webhook has removed the hold.
    // Reopening must offer the same status link without redirecting again.
    completedRef.current = true;
    router.replace(receiptPath);
  }, [accountSignal, visible, receiptPath, router, waitingForReturn]);

  // A response can be lost after the server has already reserved the last
  // unit. Recover that buyer/listing-scoped Stripe Session before asking for a
  // fresh quote so the buyer is not stranded behind their own reservation.
  useEffect(() => {
    // Reopening while creation is still cancelling must wait for that cleanup;
    // otherwise resume can install the very Session the old answer will void.
    if (
      accountSignal.aborted ||
      !isOpen ||
      !isSignedIn ||
      accountChanged ||
      waitingForReturn ||
      creatingSession ||
      rollingBackSession ||
      rollbackNotice ||
      rollbackSessionPromiseRef.current ||
      paymentForm
    ) return;

    const requestId = resumeSessionRequestRef.current + 1;
    resumeSessionRequestRef.current = requestId;
    const controller = new AbortController();
    setResumingSession(true);
    setResumeFailed(null);

    void fetch(
      `/api/cart/checkout/single/resume?listingId=${encodeURIComponent(listingId)}`,
      {
        headers: checkoutViewerHeaders(viewerId),
        cache: "no-store",
        redirect: "error",
        signal: checkoutSignal("standard", controller.signal),
      },
    )
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (
          accountSignal.aborted ||
          controller.signal.aborted ||
          !mountedRef.current ||
          !isOpenRef.current ||
          requestId !== resumeSessionRequestRef.current
        )
          return;

        if (response.status === 409 && data?.code === "ACCOUNT_CHANGED") {
          setAccountChanged(true);
          return;
        }
        // Only the explicit empty response means there is no held checkout.
        // Missing, mixed or partial state must not offer a new payment.
        const context = historySessionRef.current;
        const restoredId = context?.sessionId;
        if (response.status === 409 && data?.code === "CANCEL_ONLY" &&
            isCheckoutSessionId(data.cancellationSessionId) && (!restoredId || restoredId === data.cancellationSessionId) &&
            data.sessionId === undefined && data.clientSecret === undefined &&
            data.quantity === undefined && data.pickup === undefined &&
            data.completedSessionId === undefined && data.processingSessionId === undefined) {
          setError(null);
          historySessionRef.current = null;
          setRollbackNotice({ id: data.cancellationSessionId, outcome: "cancel_only" });
          return;
        }
        if (!response.ok || !data || data.cancellationSessionId !== undefined ||
            data.error !== undefined || data.code !== undefined)
          throw new Error(typeof data?.error === "string" ? data.error : "We couldn’t check your previous checkout.");
        const noForm = data.sessionId === null && data.clientSecret === null;
        if (noForm && (data.pickup !== undefined || data.quantity !== undefined)) throw new Error("We couldn’t verify your previous checkout.");
        if (restoredId && ![data.sessionId, data.completedSessionId, data.processingSessionId].includes(restoredId)) {
          throw new Error("Your earlier checkout may have changed in another tab.");
        }
        if (noForm && isCheckoutSessionId(data.completedSessionId) && data.processingSessionId === null) {
          setError(null);
          setRollbackNotice({ id: data.completedSessionId, outcome: "paid" });
          return;
        }

        if (noForm && isCheckoutSessionId(data.processingSessionId) && data.completedSessionId === null) {
          setError(null);
          // Keep the exact pending payment even if the webhook clears the
          // lookup lock before this dialog is reopened.
          setRollbackNotice({ id: data.processingSessionId, outcome: "processing" });
          setStep("payment");
          return;
        }

        if (data.completedSessionId !== null || data.processingSessionId !== null)
          throw new Error("We couldn’t verify your previous checkout.");
        if (!noForm) {
          if ((data.pickup !== undefined && data.pickup !== true) ||
              !isCheckoutSessionId(data.sessionId) || !clientSecretMatchesSession(data.sessionId, data.clientSecret))
            throw new Error("We couldn’t verify your previous checkout.");
          if (data.quantity !== undefined && (!Number.isSafeInteger(data.quantity) ||
              data.quantity < 1 || data.quantity > 99 ||
              (context?.quantity !== undefined && context.quantity !== data.quantity)))
            throw new Error("We couldn’t verify the quantity for your payment.");
          if (context && context.pickup !== (data.pickup === true))
            throw new Error("We couldn’t verify the delivery method for your payment.");
          setError(null);
          historySessionRef.current = null;
          const form: PaymentForm = {
            clientSecret: data.clientSecret,
            context: {
              sessionId: data.sessionId, origin: context?.origin ?? "resumed",
              pickup: data.pickup === true, quantity: data.quantity ?? context?.quantity,
            },
          };
          activeFormRef.current = form;
          setPaymentForm(form);
          setStep("payment");
          return;
        }

        // The held checkout ended before this click, and the page skipped option
        // selection for it. Start again from the refreshed page.
        if (resumeOnlyRef.current) {
          onCloseRef.current();
          router.refresh();
        }
      })
      .catch((resumeError: unknown) => {
        if (
          accountSignal.aborted ||
          controller.signal.aborted ||
          !mountedRef.current ||
          !isOpenRef.current ||
          requestId !== resumeSessionRequestRef.current
        )
          return;
        setResumeFailed({ sessionId: historySessionRef.current?.sessionId ?? null });
        setError(
          resumeError instanceof Error && !(resumeError instanceof DOMException)
            ? resumeError.message
            : "Could not resume checkout.",
        );
      })
      .finally(() => {
        if (
          mountedRef.current &&
          isOpenRef.current &&
          requestId === resumeSessionRequestRef.current
        ) {
          setResumingSession(false);
        }
      });

    return () => controller.abort();
  }, [
    accountSignal,
    isOpen,
    isSignedIn,
    accountChanged,
    viewerId,
    listingId,
    router,
    creatingSession,
    rollingBackSession,
    rollbackNotice,
    paymentForm,
    resumeAttempt,
    waitingForReturn,
  ]);

  useEffect(() => {
    // Set on every mount: React can run cleanup then mount again (Strict Mode,
    // a reused tree), and a ref left false makes every later answer look stale,
    // stranding the dialog on "Checking for an open checkout...".
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      createSessionRequestRef.current += 1;
      const current = activeFormRef.current;
      activeFormRef.current = null;
      if (!accountSignal.aborted && !completedRef.current && current && current.context.origin === "created") {
        void rollbackCheckoutSessions([current.context.sessionId], viewerId);
      }
    };
  }, [accountSignal, viewerId]);

  const recheckPayment = useCallback((form: PaymentForm) => {
    if (accountSignal.aborted || !mountedRef.current || !isOpenRef.current ||
        activeFormRef.current !== form || rollbackSessionPromiseRef.current) return;
    // Retire the old callbacks synchronously. Only keep the payment ID and
    // its delivery/ownership context while waiting for fresh credentials.
    activeFormRef.current = null;
    historySessionRef.current = form.context;
    setError(null);
    setResumingSession(true);
    setPaymentForm(null);
  }, [accountSignal]);

  useEffect(() => {
    function suspendPayment(event: PageTransitionEvent) {
      if (accountSignal.aborted || !isOpenRef.current || rollbackNotice) return;
      const current = activeFormRef.current;
      if (!completedRef.current && current) {
        if (current.context.origin === "created" && !event.persisted) {
          resetCheckoutState({ rollback: true });
          return;
        }
        recheckPayment(current);
      } else if (creatingSessionRef.current) {
        if (!event.persisted) return;
        creatingSessionRef.current = "interrupted";
      } else if (!historySessionRef.current && !resumingSession) {
        return;
      }

      // A read may settle while the page is frozen, before React cleans
      // up its effect. Invalidate it synchronously, even on first open.
      resumeSessionRequestRef.current += 1;
      lookupInterruptedRef.current = true;
      setWaitingForReturn(true);
      setResumingSession(true);
    }

    function recheckOnReturn(event: PageTransitionEvent) {
      // The browser can restore an entry before this listener observed its
      // departure. Treat the persisted return itself as evidence of a break.
      if (event.persisted && !lookupInterruptedRef.current) suspendPayment(event);
      if (lookupInterruptedRef.current && isOpenRef.current) {
        lookupInterruptedRef.current = false;
        // pagehide and pageshow state updates can arrive in one batch.
        setWaitingForReturn(false);
        setResumeAttempt((previous) => previous + 1);
      }
    }
    window.addEventListener("pagehide", suspendPayment);
    window.addEventListener("pageshow", recheckOnReturn);
    return () => {
      window.removeEventListener("pagehide", suspendPayment);
      window.removeEventListener("pageshow", recheckOnReturn);
    };
  }, [accountSignal, recheckPayment, resetCheckoutState, resumingSession, rollbackNotice]);

  async function handleProceedToPayment() {
    if (
      accountSignal.aborted ||
      !shippingAddress ||
      !selectedRate ||
      accountChanged ||
      reviewListing ||
      resumingSession ||
      resumeFailed ||
      resumeOnlyRef.current ||
      rollbackNotice ||
      creatingSessionRef.current ||
      rollbackSessionPromiseRef.current
    ) return;
    creatingSessionRef.current = true;
    const requestId = createSessionRequestRef.current + 1;
    createSessionRequestRef.current = requestId;
    setCreatingSession(true);
    setError(null);
    let needsStatusCheck = true;
    let refusal: string | undefined;
    try {
      const res = await fetch("/api/cart/checkout/single", {
        redirect: "error",
        signal: checkoutSignal("payment", accountSignal),
        method: "POST",
        headers: { ...checkoutViewerHeaders(viewerId), "Content-Type": "application/json" },
        body: JSON.stringify({
          listingId,
          quantity,
          shippingAddress,
          selectedRate,
          giftNote: giftNote || "",
          giftWrapping,
          reviewedAmounts: { itemsCents: priceCents * quantity, wrapCents: giftWrapAmountCents },
          selectedVariantOptionIds,
        }),
      });
      const data = await res.json();
      if (accountSignal.aborted) return;
      if (!res.ok) {
        if (res.status === 409 && data?.code === "ACCOUNT_CHANGED") {
          if (mountedRef.current) setAccountChanged(true);
          return;
        }
        // A verified retry can finish while the form is being requested.
        // Preserve its result even when the ready lock has already gone.
        if (res.status === 409 && (data?.code === "CHECKOUT_PAID" || data?.code === "CHECKOUT_PROCESSING") &&
            isCheckoutSessionId(data.sessionId) &&
            data.clientSecret === undefined) {
          if (mountedRef.current) {
            setRollbackNotice({ id: data.sessionId, outcome: data.code === "CHECKOUT_PAID" ? "paid" : "processing" });
            setStep("payment");
          }
          return;
        }
        needsStatusCheck = res.status === 408 || res.status >= 500 || res.status === 409;
        if (typeof data?.error === "string") refusal = data.error;
        if (mountedRef.current && isOpenRef.current && requestId === createSessionRequestRef.current) {
          if (data?.code === "SHIPPING_CHANGED") {
            setSelectedRate(null);
            setQuoteRevision(previous => previous + 1);
          } else if (data?.code === "PRICE_CHANGED" || data?.code === "LISTING_CHANGED") {
            // The dialog holds the price and options from the opening click.
            setSelectedRate(null);
            setReviewListing(true);
          }
        }
        throw new Error(data?.error ?? "Failed to create payment session");
      }
      if (!isCheckoutFormReply(data)) throw new Error("Failed to create payment session");
      const { sessionId: nextSessionId, clientSecret: nextClientSecret } = data;
      const context: PaymentContext = {
        sessionId: nextSessionId,
        quantity,
        origin: data.reused ? "reused" : "created",
        pickup: isPickupRateObjectId(selectedRate.objectId),
      };
      if (
        !mountedRef.current ||
        !isOpenRef.current ||
        requestId !== createSessionRequestRef.current
      ) {
        // Closing before the reply is not consent to cancel another tab's
        // payment. Recheck that exact session if the dialog opens again.
        if (data.reused) {
          if (mountedRef.current) historySessionRef.current = { ...context, origin: "resumed" };
        } else if (mountedRef.current) await rollbackEstablishedSession(nextSessionId);
        else await rollbackCheckoutSessions([nextSessionId], viewerId);
        return;
      }
      if (creatingSessionRef.current !== true) {
        // This reply can arrive on either side of pageshow. The buyer may
        // already have paid elsewhere while this page was cached.
        historySessionRef.current = context;
        setResumingSession(true);
        setResumeAttempt(previous => previous + 1);
        return;
      }
      const form = { clientSecret: nextClientSecret, context };
      activeFormRef.current = form;
      setPaymentForm(form);
      setStep("payment");
    } catch {
      if (
        !mountedRef.current ||
        !isOpenRef.current ||
        requestId !== createSessionRequestRef.current ||
        accountSignal.aborted
      )
        return;
      if (needsStatusCheck) {
        // Even if React batches both creatingSession updates, run the
        // buyer/listing lookup before another payment can start.
        setResumingSession(true);
        setResumeAttempt(previous => previous + 1);
      }
      setError(refusal || (needsStatusCheck
        ? "We couldn’t confirm checkout. Check your orders before trying again."
        : "Could not start checkout. Please try again."));
    } finally {
      creatingSessionRef.current = false;
      if (mountedRef.current) setCreatingSession(false);
    }
  }

  if (!visible) return null;

  const giftWrapAmountCents = giftWrapping ? (giftWrappingPriceCents ?? 0) : 0;
  const displayCurrency = currency ?? DEFAULT_CURRENCY;
  const checking = resumingSession && !rollingBackSession && !rollbackNotice;
  const needsReview = reviewListing && step !== "payment" && !rollbackNotice;
  // A recovered session may have different choices from this dialog.
  const pickup = paymentForm?.context.pickup ?? isPickupRateObjectId(selectedRate?.objectId);
  const heldQuantity = resumedEarlierSession ? paymentForm.context.quantity : undefined;
  const previousPayment = rollbackNotice || resumedEarlierSession || resumeFailed || rollingBackSession || resumeOnly;
  const showSteps = !accountChanged && !needsReview && !checking && !resumeFailed && !rollingBackSession && !rollbackNotice &&
    (!resumeOnly || step === "payment");

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-[#14100D]/45 p-4 pt-12 modal-backdrop-in"
      onClick={(e) => {
        // A backdrop tap should not throw away a live Stripe session and the
        // card details the buyer has already entered.
        if (e.target === e.currentTarget && step !== "payment") onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Buy ${listingTitle}`}
        tabIndex={-1}
        className="modal-card modal-card-in @container relative mx-auto mb-8 w-full max-w-lg rounded-2xl bg-white"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header: item summary + close */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-100">
          <div className="flex items-center gap-3 min-w-0">
            {listingImageUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={listingImageUrl}
                alt=""
                className="h-10 w-10 rounded-md object-cover flex-shrink-0 border border-neutral-200"
              />
            )}
            <div className="min-w-0">
              <p className="text-sm font-medium text-neutral-900 truncate">
                {listingTitle}
              </p>
              <p className="text-xs text-neutral-500">
                {checking ? "Checking for an open checkout…"
                  : heldQuantity !== undefined ? `Your earlier checkout · Quantity ${heldQuantity}`
                  : previousPayment ? "Your earlier checkout"
                  : <>
                      {formatCurrencyCents(priceCents, displayCurrency)}
                      {quantity > 1 && ` × ${quantity}`}
                    </>}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            type="button"
            className="-mr-2.5 ml-3 inline-flex size-11 flex-shrink-0 items-center justify-center rounded-full text-neutral-600 hover:bg-[#EFEAE0] hover:text-neutral-900"
            aria-label="Close"
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <path
                d="M15 5L5 15M5 5l10 10"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        <div className="px-5 pt-4">
          <CheckoutSteps
            steps={BUY_NOW_STEPS}
            current={rollbackNotice ? "payment" : step}
            canRevisit={(key) => key === "address" && step === "shipping" && !creatingSession && showSteps}
            onRevisit={handleReturnToAddress}
          />
        </div>

        {/* Step content */}
        <div className="px-5 pb-5 pt-5">
          {accountChanged && (
            <div role="alert" className="space-y-3 text-sm">
              <p>Your account changed. Reload this page before continuing.</p>
              <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Reload page</button>
            </div>
          )}
          {!accountChanged && error && (
            <div ref={errorRef} tabIndex={-1} role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700 mb-4">
              {error}
            </div>
          )}

          {resumeFailed && !checking && (
            <div className="space-y-3 text-sm text-neutral-700">
              <p>Check your orders before paying again.</p>
              <div className="flex flex-wrap gap-3">
                <button type="button" className="btn btn-primary" onClick={() => {
                  setError(null);
                  setResumingSession(true);
                  setResumeAttempt((previous) => previous + 1);
                }}>Check again</button>
                {resumeFailed.sessionId && (
                  <Link href={`/checkout/success?session_id=${encodeURIComponent(resumeFailed.sessionId)}`}
                    prefetch={false} className="btn btn-secondary">Check original payment</Link>
                )}
                <Link href="/account/orders" className="btn btn-secondary">View my orders</Link>
              </div>
            </div>
          )}

          {checking && (
            <div role="status" className="rounded-md border border-neutral-200 bg-[#F7F5F0] p-4 text-sm text-neutral-600">
              Checking for an open checkout...
            </div>
          )}

          {rollingBackSession && (
            <div role="status" className="rounded-md border border-neutral-200 bg-[#F7F5F0] p-4 text-sm text-neutral-600">
              Closing your earlier checkout...
            </div>
          )}

          {!rollingBackSession && rollbackNotice && (
            <div role="status" className="space-y-3 text-sm text-neutral-700">
              {receiptPath ? (
                <>
                  <p>Checkout submitted. Check your payment or view your orders before paying again.</p>
                  <div className="flex flex-wrap gap-3">
                    <Link href={receiptPath} replace prefetch={false} className="btn btn-primary">Check payment</Link>
                    <Link href="/account/orders" prefetch={false} className="btn btn-secondary">View orders</Link>
                  </div>
                </>
              ) : rollbackNotice.outcome === "cancel_only" ? (
                <>
                  <p>We couldn’t confirm the shop’s payment details for this checkout. Cancel it to release the hold, or wait about 30 minutes for it to expire.</p>
                  <div className="flex flex-wrap gap-3">
                    <button type="button" className="btn btn-primary"
                      onClick={() => rollbackEstablishedSession(rollbackNotice.id)}>Cancel checkout</button>
                    <Link href="/account/orders" className="btn btn-secondary">View my orders</Link>
                  </div>
                </>
              ) : (
                <>
                  <p>{rollbackNotice.outcome === "processing"
                    ? "Your payment is still processing. Check your orders before paying again."
                    : ROLLBACK_FAILED_MESSAGE}</p>
                  <Link href="/account/orders" className="btn btn-primary">View my orders</Link>
                  {rollbackNotice.outcome === "processing" && (
                    <Link href={`/checkout/success?session_id=${encodeURIComponent(rollbackNotice.id)}`}
                      prefetch={false} className="btn btn-secondary">Check payment status</Link>
                  )}
                  {rollbackNotice.outcome === "unknown" && (
                    <button type="button" className="btn btn-secondary"
                      onClick={() => rollbackEstablishedSession(rollbackNotice.id)}>
                      Retry cancellation
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          {needsReview && !checking && !resumeFailed && (
            <button type="button" className="btn btn-primary w-full" onClick={() => {
              onClose();
              router.refresh();
            }}>
              Review updated listing
            </button>
          )}

          {/* Step 1: Address */}
          {showSteps && step === "address" && (
            <ShippingAddressForm
              viewerId={viewerId}
              isSignedIn={isSignedIn}
              initialAddress={shippingAddress}
              onConfirm={handleAddressConfirmed}
            />
          )}

          {/* Step 2: Shipping */}
          {showSteps && step === "shipping" && shippingAddress && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-4 @max-[16rem]:flex-col @max-[16rem]:items-start @max-[16rem]:gap-1 rounded-xl bg-[#EFEAE0] px-4 py-2 text-sm">
                <CheckoutAddressSummary address={shippingAddress} label="Checkout address" />
                <button
                  onClick={handleReturnToAddress}
                  disabled={creatingSession}
                  className="-mx-2 inline-flex min-h-11 shrink-0 items-center px-2 text-sm text-neutral-700 underline underline-offset-2 hover:text-neutral-900 disabled:opacity-50"
                >
                  Change
                </button>
              </div>

              <ShippingRateSelector
                viewerId={viewerId}
                key={quoteRevision}
                sellerId={sellerId}
                sellerDisplayName={sellerName}
                address={shippingAddress}
                selectedRate={selectedRate}
                previousChoice={previousChoice}
                unitCount={quantity}
                onSelect={handleRateSelected}
                onReturnToListing={onClose}
                disabled={creatingSession}
                quoteBodyExtra={{
                  mode: "single",
                  listingId,
                  quantity,
                  selectedVariantOptionIds,
                }}
              />

              {/* Gift notes work for every maker; wrapping only shows when offered. */}
              {(
                <div className="pt-3 border-t border-neutral-100">
                  <GiftNoteSection
                    offersGiftWrapping={offersGiftWrapping}
                    giftWrappingPriceCents={giftWrappingPriceCents}
                    giftNote={giftNote}
                    giftWrapping={giftWrapping}
                    currency={displayCurrency}
                    onChange={handleGiftNoteChange}
                    disabled={creatingSession}
                  />
                </div>
              )}

              {/* Order summary */}
              <div className="space-y-2 rounded-xl bg-[#F7F5F0] p-4 text-sm ring-1 ring-stone-200/70">
                <div className="flex flex-wrap justify-between gap-x-2 text-neutral-600">
                  <span>Items</span>
                  <span>
                    {formatCurrencyCents(
                      priceCents * quantity,
                      displayCurrency,
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap justify-between gap-x-2 text-neutral-600">
                  <span>{pickup ? "Local pickup" : "Shipping"}</span>
                  <span>
                    {selectedRate ? (
                      selectedRate.amountCents === 0 ? (
                        "Free"
                      ) : (
                        formatCurrencyCents(
                          selectedRate.amountCents,
                          selectedRate.currency,
                        )
                      )
                    ) : (
                      "Choose one"
                    )}
                  </span>
                </div>
                {giftWrapAmountCents > 0 && (
                  <div className="flex flex-wrap justify-between gap-x-2 text-neutral-600">
                    <span>Gift wrapping</span>
                    <span>
                      {formatCurrencyCents(
                        giftWrapAmountCents,
                        displayCurrency,
                      )}
                    </span>
                  </div>
                )}
                <div className="flex flex-wrap justify-between gap-x-2 text-neutral-600">
                  <span>Tax</span>
                  <span>Added at payment</span>
                </div>
                {selectedRate && (
                  <div className="flex flex-wrap justify-between gap-x-2 font-medium text-neutral-900 pt-2 border-t border-neutral-200 text-sm">
                    <span>Estimated total</span>
                    <span>
                      {formatCurrencyCents(
                        priceCents * quantity +
                          selectedRate.amountCents +
                          giftWrapAmountCents,
                        displayCurrency,
                      )}
                    </span>
                  </div>
                )}
              </div>

              <button
                onClick={handleProceedToPayment}
                disabled={!selectedRate || creatingSession}
                className="group btn btn-primary w-full inline-flex items-center justify-center gap-1"
              >
                {creatingSession ? (
                  "Preparing payment..."
                ) : (
                  <>
                    <span>Continue to payment</span>
                    <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                  </>
                )}
              </button>

              <button
                onClick={handleReturnToAddress}
                disabled={creatingSession}
                className="min-h-11 w-full text-sm text-neutral-600 hover:text-neutral-900"
              >
                ← Back to address
              </button>
            </div>
          )}

          {/* Step 3: Payment */}
          {showSteps &&
            step === "payment" &&
            paymentForm && (
              <>
              {resumedEarlierSession && (
                <p role="status" className="mb-3 rounded-xl bg-[#F7F5F0] px-3 py-2.5 text-sm text-neutral-700 ring-1 ring-stone-200/70">
                  {heldQuantity !== undefined && !resumeOnly && heldQuantity !== quantity && (
                    <strong>This checkout has a different quantity from your current selection. </strong>
                  )}
                  This payment uses your earlier choices. Check the items and total before paying.
                  To change your choices, close this dialog to request cancellation first.
                </p>
              )}
              {pickup ? (
                <PickupSummary />
              ) : !resumedEarlierSession && shippingAddress ? (
                <CheckoutAddressSummary address={shippingAddress} />
              ) : null}
              <EmbeddedCheckoutPanel
                clientSecret={paymentForm.clientSecret}
                sellerName={sellerName}
                currentIndex={1}
                totalCount={1}
                onComplete={() => {
                  // Back or close may already have retired this embedded form.
                  if (accountSignal.aborted || !mountedRef.current || !isOpenRef.current || activeFormRef.current !== paymentForm) return;
                  activeFormRef.current = null;
                  setPaymentForm(null);
                  setRollbackNotice({ id: paymentForm.context.sessionId, outcome: "submitted" });
                }}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm mt-2"
                onClick={() => recheckPayment(paymentForm)}
              >
                Check payment status
              </button>
              {/* A resumed payment has no address here to go back to. */}
              {!resumedEarlierSession && shippingAddress && (
                <button
                  type="button"
                  onClick={() => {
                    if (activeFormRef.current === paymentForm) resetCheckoutState({ rollback: true });
                  }}
                  className="mt-2 min-h-11 w-full text-sm text-neutral-600 hover:text-neutral-900"
                >
                  ← Back to shipping
                </button>
              )}
              </>
            )}
        </div>
      </div>
    </div>
  );
}
