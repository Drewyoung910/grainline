"use client";

import { useEffect, useRef, useState } from "react";
import { EmbeddedCheckout, EmbeddedCheckoutProvider } from "@stripe/react-stripe-js";
import { loadStripe, type Stripe } from "@stripe/stripe-js";

const stripePublishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
let cachedStripe: ReturnType<typeof loadStripe> | null = null;

// Reuse a successful load across makers. Stripe.js can retry a failed
// script, but only on a fresh mount after the parent verifies the session.
function checkoutStripe() {
  if (!stripePublishableKey) return null;
  cachedStripe ??= loadStripe(stripePublishableKey).catch(() => {
    cachedStripe = null;
    return null;
  });
  return cachedStripe;
}

// Stripe's form arrives as an iframe that grows from nothing; until it has
// drawn, a shimmer holds its place so the step does not look empty.
const STRIPE_FORM_DRAWN_PX = 160;
const PLACEHOLDER_GIVE_UP_MS = 10_000;

function CheckoutFormPlaceholder({ leaving }: { leaving: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-x-0 top-0 space-y-4${leaving ? " checkout-placeholder-out" : ""}`}
    >
      {[
        "h-11 w-full",
        "h-11 w-full",
        "h-4 w-1/3",
        "h-11 w-full",
        "h-11 w-2/3",
        "h-12 w-full",
      ].map((size, index) => (
        <div key={index} className={`card-shimmer relative rounded-md bg-[#EFEAE0] ${size}`} />
      ))}
    </div>
  );
}

type Props = {
  clientSecret: string;
  onComplete: () => void;
  sellerName: string;
  currentIndex: number;
  totalCount: number | null;
};

export default function EmbeddedCheckoutPanel({ clientSecret, onComplete, sellerName, currentIndex, totalCount }: Props) {
  // Both parents remount the panel for every verified payment view. The
  // provider accepts its options once, including that view's completion.
  const [options] = useState(() => ({ clientSecret, onComplete }));
  const [stripe, setStripe] = useState<Stripe | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const [placeholder, setPlaceholder] = useState<"loading" | "leaving" | "drawn">("loading");
  const [formMissing, setFormMissing] = useState(false);

  useEffect(() => {
    const stripePromise = checkoutStripe();
    if (!stripePromise) return;
    let disposed = false;
    const form = formRef.current;
    let done = false;
    let leaveTimer = 0;
    let observer: ResizeObserver | null = null;
    const markDrawn = () => {
      if (done) return;
      done = true;
      setPlaceholder("leaving");
      leaveTimer = window.setTimeout(() => setPlaceholder("drawn"), 320);
    };
    const giveUpTimer = window.setTimeout(() => {
      if (done) return;
      if (!form || form.offsetHeight < STRIPE_FORM_DRAWN_PX) setFormMissing(true);
      markDrawn();
    }, PLACEHOLDER_GIVE_UP_MS);
    // Never hand a pending script promise to a provider that may be
    // unmounted before it resolves. A late load can still recover in place.
    void stripePromise.then(loaded => {
      if (disposed) return;
      if (loaded) setStripe(loaded);
      else {
        setFormMissing(true);
        markDrawn();
      }
    });
    if (form && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        if (form.offsetHeight < STRIPE_FORM_DRAWN_PX) return;
        observer?.disconnect();
        setFormMissing(false);
        markDrawn();
      });
      observer.observe(form);
    }
    return () => {
      disposed = true;
      done = true;
      observer?.disconnect();
      window.clearTimeout(giveUpTimer);
      window.clearTimeout(leaveTimer);
    };
  }, []);

  if (!stripePublishableKey) {
    return (
      <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700" role="alert">
        Checkout is unavailable right now. Please try again later.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="pb-3 border-b border-neutral-100">
        <p className="text-sm font-medium text-neutral-900">{sellerName}</p>
        {totalCount !== null && totalCount > 1 && (
          <p className="text-xs text-neutral-500 mt-0.5">Payment {currentIndex} of {totalCount}</p>
        )}
      </div>
      <div className={`relative${placeholder === "drawn" ? "" : " min-h-[22rem]"}`}>
        {placeholder !== "drawn" && <CheckoutFormPlaceholder leaving={placeholder === "leaving"} />}
        {formMissing && (
          <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-neutral-700">
            We couldn&apos;t load secure checkout. Check your connection or content blocker,
            then choose <strong>Check payment status</strong> below to retry.
          </p>
        )}
        <div ref={formRef} className="relative">
          {stripe && (
            <EmbeddedCheckoutProvider stripe={stripe} options={options}>
              <EmbeddedCheckout />
            </EmbeddedCheckoutProvider>
          )}
        </div>
      </div>
    </div>
  );
}
