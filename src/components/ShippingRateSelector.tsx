"use client";

import { checkoutViewerHeaders } from "@/lib/checkoutRequest";

import { useState, useEffect, useRef } from "react";
import { readApiErrorMessage } from "@/lib/apiError";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { preferredAutomaticShippingRate } from "@/lib/shippingQuoteState";
import {
  SHIPPING_RATE_TOKEN_TTL_SECONDS,
  shippingRateExpiresAtIsTooFarFuture,
  shippingServiceTitle,
} from "@/lib/shippingRateBounds";
import type { ShippingAddress, SelectedShippingRate } from "@/types/checkout";

type QuoteRate = {
  label: string;
  amountCents: number;
  currency?: string;
  carrier: string;
  service: string;
  estDays: number | null;
  objectId?: string | null;
  subjectHash?: string;
  token?: string;
  expiresAt?: number;
};

function rateTitle(rate: SelectedShippingRate): string {
  if (rate.objectId === "pickup") return "Local pickup";
  return shippingServiceTitle(rate);
}

function transitTime(days: number) {
  return days === 1 ? "1 business day" : `${days} business days`;
}

// Only descriptive text survives a quote refresh. Never reuse a previous token.
function choiceSummary(rate: SelectedShippingRate) {
  const price = rate.amountCents === 0 ? "Free" : formatCurrencyCents(rate.amountCents, rate.currency);
  const transit = rate.objectId !== "pickup" && rate.estDays != null
    ? ` · ${transitTime(rate.estDays)} in transit` : "";
  return `${rateTitle(rate)} · ${price}${transit}`;
}

type Props = {
  viewerId: string | null;
  quoteRevision?: number;
  initialChoiceRequired?: boolean;
  sellerId: string;
  sellerDisplayName: string;
  address: ShippingAddress;
  onSelect: (rate: SelectedShippingRate | null) => void;
  selectedRate: SelectedShippingRate | null;
  // Optional: extra fields merged into quote body.
  // For Buy Now: { mode: "single", listingId: "xxx", quantity: 2 }
  // Omit for cart (default cart behavior preserved).
  quoteBodyExtra?:
    | { mode: "single"; listingId: string; quantity: number; selectedVariantOptionIds: string[] }
    | { reviewedCart: { id: string; quantity: number; priceVersion: number }[] };
  /** Locks the choice while checkout is being prepared with it. A scheduled
   * re-quote waits until then, so it can't swap the rate under the session. */
  disabled?: boolean;
};

function toSelectedRate(r: QuoteRate): SelectedShippingRate {
  return {
    objectId: r.objectId ?? "",
    amountCents: r.amountCents,
    currency: (r.currency ?? DEFAULT_CURRENCY).toLowerCase(),
    displayName: r.label,
    carrier: r.carrier,
    estDays: r.estDays,
    subjectHash: r.subjectHash ?? "",
    // Unsigned rates get empty token — checkout verification fails closed.
    token: r.token ?? "",
    expiresAt: r.expiresAt ?? 0,
  };
}

export default function ShippingRateSelector({
  viewerId,
  quoteRevision = 0,
  initialChoiceRequired = false,
  sellerId,
  sellerDisplayName,
  address,
  onSelect,
  selectedRate,
  quoteBodyExtra,
  disabled = false,
}: Props) {
  const [rates, setRates] = useState<SelectedShippingRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [errorMessage, setErrorMessage] = useState("Unable to get shipping rates. Check the address or try again before continuing.");
  const [warningMessage, setWarningMessage] = useState("");
  const [requestRevision, setRequestRevision] = useState(0);
  const [hadSelection, setHadSelection] = useState(initialChoiceRequired || !!selectedRate);
  const [previousChoice, setPreviousChoice] = useState("");
  const selectedRateRef = useRef<SelectedShippingRate | null>(selectedRate);

  const quoteBodyStr = JSON.stringify(quoteBodyExtra ?? null);

  useEffect(() => {
    setPreviousChoice("");
  }, [viewerId, sellerId, address.postalCode, address.state, address.city, quoteBodyStr]);

  useEffect(() => {
    selectedRateRef.current = selectedRate;
    if (selectedRate) {
      setHadSelection(true);
      setPreviousChoice(choiceSummary(selectedRate));
    }
  }, [selectedRate]);

  const disabledRef = useRef(disabled);
  const refreshDueRef = useRef(false);
  useEffect(() => {
    disabledRef.current = disabled;
    if (!disabled && refreshDueRef.current) {
      refreshDueRef.current = false;
      setRequestRevision((revision) => revision + 1);
    }
  }, [disabled]);

  useEffect(() => {
    const ac = new AbortController();
    let requestTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshAt: number | undefined;
    // A suspended tab can wake before its queued timer runs. Hidden tabs keep
    // the refresh due until they are visible instead of spending a request the
    // buyer cannot use.
    const renew = () => {
      if (ac.signal.aborted || refreshAt === undefined || globalThis.document?.hidden) return;
      refreshAt = undefined;
      if (disabledRef.current) refreshDueRef.current = true;
      else setRequestRevision((revision) => revision + 1);
    };
    const onWake = () => {
      if (refreshAt !== undefined && Date.now() >= refreshAt) renew();
    };
    // While checkout is being prepared with the chosen rate, a quote that
    // arrives late must not swap that choice; look again once unlocked.
    const selectFromQuote = (rate: SelectedShippingRate | null) => {
      if (ac.signal.aborted) return;
      if (disabledRef.current) {
        refreshDueRef.current = true;
        return;
      }
      if (rate) setHadSelection(true);
      onSelect(rate);
    };
    async function fetchRates() {
      if (disabledRef.current) {
        refreshDueRef.current = true;
        return;
      }
      // The previous token is not payable while we check the new quote.
      const previousSelection = selectedRateRef.current;
      if (previousSelection) selectFromQuote(null);
      setLoading(true);
      setError(false);
      setErrorMessage("Unable to get shipping rates. Check the address or try again before continuing.");
      setWarningMessage("");
      setRates([]);
      // The route has a 30 second budget. Bound slow connections and body reads too.
      const deadline = Date.now() + 35_000;
      const timeOut = () => {
        if (ac.signal.aborted) return;
        selectFromQuote(null);
        ac.abort();
        setErrorMessage("Shipping options took too long to load. Please try again.");
        setError(true);
        setLoading(false);
      };
      requestTimer = setTimeout(timeOut, 35_000);
      try {
        const res = await fetch("/api/shipping/quote", {
          method: "POST",
          redirect: "error",
          headers: { ...checkoutViewerHeaders(viewerId), "Content-Type": "application/json" },
          signal: ac.signal,
          body: JSON.stringify({
            mode: "cart",
            sellerId,
            ...quoteBodyExtra,
            toPostal: address.postalCode,
            toState: address.state,
            toCity: address.city,
            toCountry: "US",
          }),
        });
        if (ac.signal.aborted) return;
        if (!res.ok) {
          const message = await readApiErrorMessage(
            res,
            "Unable to get shipping rates. Check the address or try again before continuing.",
          );
          if (ac.signal.aborted) return;
          setErrorMessage(message);
          selectFromQuote(null);
          setError(true);
          return;
        }
        const receivedAt = Date.now();
        const data = await res.json();
        if (ac.signal.aborted) return;
        if (disabledRef.current) {
          refreshDueRef.current = true;
          return;
        }
        if (Date.now() >= deadline) {
          timeOut();
          return;
        }
        const quoteRates: QuoteRate[] = data.rates ?? [];
        if (quoteRates.length === 0) {
          if (typeof data.error === "string") setErrorMessage(data.error);
          selectFromQuote(null);
          setError(true);
          return;
        }
        if (typeof data.warning === "string") setWarningMessage(data.warning);
        const mapped = quoteRates.map(toSelectedRate).filter(rate =>
          typeof rate.objectId === "string" && rate.objectId.trim() &&
          typeof rate.token === "string" && rate.token.trim() &&
          typeof rate.displayName === "string" && rate.displayName.trim());
        const responseTime = Date.parse(res.headers?.get("date") ?? "");
        const serverClock = Number.isFinite(responseTime);
        if (mapped.length !== quoteRates.length ||
          new Set(mapped.map(rate => rate.objectId)).size !== mapped.length ||
          mapped.some(rate => !Number.isSafeInteger(rate.amountCents) || rate.amountCents < 0 ||
            !Number.isSafeInteger(rate.expiresAt) || rate.expiresAt <= 0 ||
            (serverClock && shippingRateExpiresAtIsTooFarFuture(
              rate.expiresAt,
              Math.floor(responseTime / 1000),
            )) ||
            !/^[a-z]{3}$/.test(rate.currency) || rate.currency !== mapped[0].currency ||
            (rate.objectId === "pickup" && rate.amountCents !== 0))) {
          selectFromQuote(null);
          setError(true);
          return;
        }
        const earliestExpiry = Math.min(...mapped.map((rate) => rate.expiresAt));
        const now = Date.now();
        const remaining = serverClock
          ? earliestExpiry - Math.floor(responseTime / 1000) - Math.floor(Math.max(0, now - receivedAt) / 1000)
          : earliestExpiry - Math.floor(now / 1000);
        if (remaining <= 60) {
          selectFromQuote(null);
          setErrorMessage(remaining <= 0
            ? "These shipping options have expired. Refresh them before paying."
            : "These shipping options expire soon. Refresh them before paying.");
          setError(true);
          return;
        }
        setRates(mapped);
        // Provider IDs can rotate or be reused. Renew a choice only on identical terms.
        const matching = previousSelection && mapped.find(rate =>
          (rate.objectId === "pickup") === (previousSelection.objectId === "pickup") &&
          rate.amountCents === previousSelection.amountCents &&
          rate.currency === previousSelection.currency &&
          rate.carrier === previousSelection.carrier &&
          rate.displayName === previousSelection.displayName &&
          rate.estDays === previousSelection.estDays &&
          rate.subjectHash === previousSelection.subjectHash);
        const next = matching ?? (hadSelection ? null : preferredAutomaticShippingRate(mapped));
        selectFromQuote(next);

        // Refresh one minute before the first signed rate expires. A buyer can
        // legitimately spend longer than 30 minutes reviewing a cart; do not
        // leave a visibly selected but already-expired token waiting for the
        // checkout route to reject it.
        const refreshDelayMs = (Math.min(remaining, SHIPPING_RATE_TOKEN_TTL_SECONDS) - 60) * 1_000;
        refreshAt = now + refreshDelayMs;
        refreshTimer = setTimeout(renew, refreshDelayMs);
        globalThis.document?.addEventListener?.("visibilitychange", onWake);
        globalThis.window?.addEventListener?.("pageshow", onWake);
      } catch {
        if (ac.signal.aborted) return;
        setErrorMessage("We couldn’t refresh shipping options. Please try again.");
        selectFromQuote(null);
        setError(true);
      } finally {
        clearTimeout(requestTimer);
        if (!ac.signal.aborted) setLoading(false);
      }
    }
    fetchRates();
    return () => {
      ac.abort();
      globalThis.document?.removeEventListener?.("visibilitychange", onWake);
      globalThis.window?.removeEventListener?.("pageshow", onWake);
      clearTimeout(requestTimer);
      if (refreshTimer) clearTimeout(refreshTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerId, quoteRevision, sellerId, address.postalCode, address.state, address.city, quoteBodyStr, requestRevision]);

  if (loading) {
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium text-neutral-500">Shipping from {sellerDisplayName}</p>
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex min-h-[3.75rem] items-center justify-between rounded-xl border border-neutral-200 px-3.5 animate-pulse">
            <div className="flex items-center gap-3">
              <div className="h-4 w-4 rounded-full bg-neutral-200" />
              <div className="h-4 w-28 bg-neutral-200 rounded" />
            </div>
            <div className="h-4 w-14 bg-neutral-200 rounded" />
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium text-neutral-500">Shipping from {sellerDisplayName}</p>
        <div className="flex items-center justify-between gap-3 rounded-xl border border-neutral-200 px-3.5 py-3 text-sm text-neutral-600">
          <span role="alert">{errorMessage}</span>
          <button
            type="button"
            onClick={() => setRequestRevision((revision) => revision + 1)}
            className="btn btn-secondary btn-sm shrink-0"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <fieldset className="space-y-2" disabled={disabled} aria-busy={disabled || undefined}>
      <legend className="text-sm font-medium text-neutral-500">Shipping from {sellerDisplayName}</legend>
      {warningMessage && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {warningMessage}
        </div>
      )}
      {hadSelection && !selectedRate && (
        <p role="status" className="wrap-anywhere text-sm text-amber-900">
          We refreshed your shipping options. {previousChoice && `You had ${previousChoice}. `}
          Choose again before paying.
        </p>
      )}
      {rates.map((rate) => {
        const isSelected = selectedRate?.objectId === rate.objectId;
        return (
          <label
            key={rate.objectId}
            className={`flex min-h-[3.75rem] items-center justify-between gap-4 rounded-xl border px-3.5 py-2.5 transition-[background-color,border-color,box-shadow] ${disabled ? "cursor-default opacity-70" : "cursor-pointer"} ${
              isSelected
                ? "border-[#2C1F1A] bg-[#FBF8F3] shadow-[inset_0_0_0_1px_#2C1F1A]"
                : "bg-white border-neutral-200 hover:border-neutral-300"
            }`}
          >
            <div className="flex min-w-0 items-center gap-3">
              <input
                type="radio"
                name={`shipping-${sellerId}`}
                checked={isSelected}
                onChange={() => onSelect(rate)}
                className="radio-spring shrink-0"
              />
              <span className="min-w-0 text-sm font-medium text-neutral-900">
                {rateTitle(rate)}
                {rate.objectId === "pickup" ? (
                  <span className="block text-xs font-normal text-neutral-600">
                    Confirm the pickup location with the maker by message before paying.
                  </span>
                ) : rate.estDays != null && (
                  <span className="block text-xs font-normal text-neutral-600">
                    In transit after shipping · {transitTime(rate.estDays)}
                  </span>
                )}
              </span>
            </div>
            <span className="shrink-0 text-sm font-medium text-neutral-900">
              {rate.amountCents === 0
                ? "Free"
                : formatCurrencyCents(rate.amountCents, rate.currency)}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
