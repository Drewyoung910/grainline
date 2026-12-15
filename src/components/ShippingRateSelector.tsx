"use client";

import { checkoutSignal, checkoutViewerHeaders } from "@/lib/checkoutRequest";
import { useState, useEffect, useRef } from "react";
import { readApiErrorMessage } from "@/lib/apiError";
import { formatCurrencyCents } from "@/lib/money";
import {
  MAX_ORDER_RATE_ID_LENGTH, SHIPPING_ESTIMATED_DAYS_MAX,
  SHIPPING_RATE_TOKEN_TTL_SECONDS, shippingServiceTitle, titleImpliesLocalPickup,
} from "@/lib/shippingRateBounds";
import { preferredAutomaticShippingRate } from "@/lib/shippingQuoteState";
import type { ShippingAddress, SelectedShippingRate, ShippingChoiceSummary } from "@/types/checkout";

type QuoteRate = Omit<SelectedShippingRate, "displayName"> & { label: string };

// Validate the response as a set before choosing the cheapest rate or renewing
// a previous choice. Only the checkout server can verify the signature itself.
function consistentQuote(rates: QuoteRate[]) {
  const ids = new Set<string>();
  for (const rate of rates) {
    if (typeof rate?.objectId !== "string" || !rate.objectId.trim()
      || rate.objectId.length > MAX_ORDER_RATE_ID_LENGTH || ids.has(rate.objectId)) return false;
    if (typeof rate.label !== "string" || !rate.label.trim() || rate.label.length > 100
      || typeof rate.carrier !== "string" || !rate.carrier.trim() || rate.carrier.length > 100) return false;
    if (!Number.isSafeInteger(rate.amountCents) || rate.amountCents < 0
      || typeof rate.currency !== "string" || !/^[a-z]{3}$/i.test(rate.currency)
      || rate.currency !== rates[0].currency) return false;
    if (typeof rate.subjectHash !== "string" || !rate.subjectHash.trim() || rate.subjectHash.length > 64
      || rate.subjectHash !== rates[0].subjectHash || typeof rate.token !== "string" || !rate.token.trim()
      || !Number.isSafeInteger(rate.expiresAt) || rate.expiresAt <= 0) return false;
    if (rate.estDays !== null && (!Number.isSafeInteger(rate.estDays)
      || rate.estDays < 1 || rate.estDays > SHIPPING_ESTIMATED_DAYS_MAX)) return false;
    const pickup = rate.objectId === "pickup";
    if (titleImpliesLocalPickup(rate.label) !== pickup
      || (pickup && (rate.amountCents !== 0 || rate.carrier !== "pickup"))) return false;
    ids.add(rate.objectId);
  }
  return true;
}

function transitEstimate(days: number) {
  return days === 1 ? "1 business day after shipment" : `${days} business days after shipment`;
}

type Props = {
  sellerId: string;
  sellerDisplayName: string;
  onReviewCart?: () => void;
  onReturnToListing?: () => void;
  previousChoice?: ShippingChoiceSummary;
  unitCount?: number;
  viewerId: string | null;
  address: ShippingAddress;
  onSelect: (rate: SelectedShippingRate | null, chosenByBuyer?: boolean) => void;
  selectedRate: SelectedShippingRate | null;
  quoteBodyExtra?:
    | { mode: "single"; listingId: string; quantity: number; selectedVariantOptionIds: string[] }
    | { reviewedCart: { id: string; quantity: number; priceVersion: number }[] };
  /** Locks the choice while checkout is being prepared with it. A scheduled
   * re-quote waits until then, so it can't swap the rate under the session. */
  disabled?: boolean;
};

function toSelectedRate(r: QuoteRate): SelectedShippingRate {
  return {
    objectId: r.objectId,
    amountCents: r.amountCents,
    currency: r.currency.toLowerCase(),
    displayName: r.label,
    carrier: r.carrier,
    estDays: r.estDays,
    subjectHash: r.subjectHash,
    token: r.token,
    expiresAt: r.expiresAt,
  };
}

export default function ShippingRateSelector({
  sellerId,
  sellerDisplayName,
  previousChoice,
  onReviewCart,
  onReturnToListing,
  unitCount = 1,
  viewerId,
  address,
  onSelect,
  selectedRate,
  quoteBodyExtra,
  disabled = false,
}: Props) {
  const [rates, setRates] = useState<SelectedShippingRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<"review" | "edit" | "retry" | "reload" | null>(null);
  const [errorMessage, setErrorMessage] = useState("Unable to get shipping rates. Check the address or try again before continuing.");
  const [warningMessage, setWarningMessage] = useState("");
  const [requestRevision, setRequestRevision] = useState(0);
  const retryRequested = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const options = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (loading || !retryRequested.current) return;
    retryRequested.current = false;
    // Only restore focus lost with the Retry button. Background renewal
    // and buyers who moved to a different control keep their focus.
    if (document.activeElement !== document.body) return;
    const target = error ? retryButton.current : options.current?.querySelector<HTMLInputElement>(
      'input[type="radio"]:checked',
    ) ?? options.current?.querySelector<HTMLInputElement>('input[type="radio"]');
    target?.focus();
  }, [loading, error]);

  const selectedRateRef = useRef<SelectedShippingRate | null>(selectedRate);
  // Once the buyer has seen a selection, a retry with a cleared selection
  // must not behave like the first quote and choose a new service for them.
  const [hadSelection, setHadSelection] = useState(selectedRate !== null || previousChoice !== undefined);

  const quoteBodyStr = JSON.stringify(quoteBodyExtra ?? null);

  useEffect(() => {
    selectedRateRef.current = selectedRate;
    if (selectedRate) setHadSelection(true);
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
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    // While checkout is being prepared with the chosen rate, a quote that
    // arrives late must not swap that choice; look again once unlocked.
    const ignoreReply = () => {
      if (ac.signal.aborted) return true;
      if (!disabledRef.current) return false;
      // Defer the visible response too. A reused ID could make the new
      // price appear selected while payment still holds the original.
      refreshDueRef.current = true;
      return true;
    };
    async function fetchRates() {
      setLoading(true);
      setError(null);
      setErrorMessage("Unable to get shipping rates. Check the address or try again before continuing.");
      setWarningMessage("");
      setRates([]);
      try {
        const startedAt = performance.now();
        const res = await fetch("/api/shipping/quote", {
          method: "POST",
          headers: { ...checkoutViewerHeaders(viewerId), "Content-Type": "application/json" },
          redirect: "error",
          signal: checkoutSignal("standard", ac.signal),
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
        if (ignoreReply()) return;
        if (!res.ok) {
          const conflict = res.status === 409 ? await res.json().catch(() => null) : null;
          const fallback = "Unable to get shipping rates. Check the address or try again before continuing.";
          const message = res.status === 409
            ? (typeof conflict?.error === "string" && conflict.error.trim()) || fallback
            : await readApiErrorMessage(res, fallback);
          if (ignoreReply()) return;
          setErrorMessage(message);
          onSelect(null);
          setError(conflict?.code === "ACCOUNT_CHANGED" ? "reload" : res.status === 409 && onReviewCart ? "review" : "retry");
          return;
        }
        const data = await res.json();
        if (ignoreReply()) return;
        const quoteRates: QuoteRate[] = data.rates ?? [];
        if (!Array.isArray(quoteRates) || quoteRates.length === 0 || !consistentQuote(quoteRates)) {
          if (typeof data.error === "string") setErrorMessage(data.error);
          onSelect(null);
          setError(Array.isArray(quoteRates) && quoteRates.length === 0 && data.code === "EDIT_ORDER"
            && (onReviewCart || onReturnToListing) ? "edit" : "retry");
          return;
        }
        if (typeof data.warning === "string") setWarningMessage(data.warning);
        const mapped = quoteRates.map(toSelectedRate);
        setRates(mapped);
        const previousSelection = selectedRateRef.current;
        if (previousSelection) {
          // A provider can rotate IDs or reuse an ID for a changed quote.
          // Only renew the same delivery terms for the same checkout.
          const matches = mapped.filter(rate =>
            (rate.objectId === "pickup") === (previousSelection.objectId === "pickup") &&
            rate.amountCents === previousSelection.amountCents &&
            rate.currency === previousSelection.currency &&
            rate.carrier === previousSelection.carrier &&
            rate.displayName === previousSelection.displayName &&
            rate.estDays === previousSelection.estDays &&
            rate.subjectHash === previousSelection.subjectHash);
          onSelect(matches.find(rate => rate.objectId === previousSelection.objectId) ?? matches[0] ?? null);
        } else {
          onSelect(hadSelection ? null : preferredAutomaticShippingRate(mapped));
        }

        // The server signs fresh rates during this request. Measure from its
        // start, so a fast device clock cannot trigger paid quotes every second.
        // After sleep the server still checks the absolute signed expiry.
        const refreshDelayMs = Math.max(
          60_000,
          (SHIPPING_RATE_TOKEN_TTL_SECONDS - 60) * 1_000 - (performance.now() - startedAt),
        );
        refreshTimer = setTimeout(() => {
          if (disabledRef.current) refreshDueRef.current = true;
          else setRequestRevision((revision) => revision + 1);
        }, refreshDelayMs);
      } catch {
        // Only our own cancelled request is stale. An interrupted current
        // response must clear the old token and leave a retry action.
        if (ignoreReply()) return;
        setErrorMessage("We couldn’t refresh shipping options. Please try again.");
        onSelect(null);
        setError("retry");
      } finally {
        if (!ignoreReply()) setLoading(false);
      }
    }
    fetchRates();
    return () => {
      ac.abort();
      if (refreshTimer) clearTimeout(refreshTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerId, sellerId, address.postalCode, address.state, address.city, quoteBodyStr, requestRevision]);

  if (loading) {
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium text-neutral-500 [overflow-wrap:anywhere]">Shipping from {sellerDisplayName}</p>
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex min-h-[3.75rem] items-center justify-between rounded-xl border border-neutral-200 px-3.5 animate-pulse">
            <div className="flex min-w-0 items-center gap-3">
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
    const action = {
      reload: { label: "Reload page", run: () => window.location.reload() },
      review: { label: "Review updated cart", run: onReviewCart },
      edit: { label: onReviewCart ? "Edit cart" : "Back to listing", run: onReviewCart ?? onReturnToListing },
      retry: { label: "Retry", run: () => {
        retryRequested.current = true;
        setLoading(true);
        setRequestRevision((revision) => revision + 1);
      } },
    }[error];
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium text-neutral-500 [overflow-wrap:anywhere]">Shipping from {sellerDisplayName}</p>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-200 px-3.5 py-3 text-sm text-neutral-600 [overflow-wrap:anywhere]">
          <span role="alert">{errorMessage}</span>
          <button
            type="button"
            ref={retryButton}
            disabled={disabled}
            onClick={action.run}
            className="btn btn-secondary btn-sm shrink-0"
          >
            {action.label}
          </button>
        </div>
      </div>
    );
  }

  const showPackageDetails = unitCount > 1 && selectedRate?.objectId !== "pickup";
  return (
    <fieldset ref={options} className="@container min-w-0 space-y-2" disabled={disabled} aria-busy={disabled || undefined}>
      <legend className="text-sm font-medium text-neutral-500 [overflow-wrap:anywhere]">
        Shipping from {sellerDisplayName}{unitCount > 1 && ` · ${unitCount} items`}
      </legend>
      {showPackageDetails && rates.some(rate => rate.objectId.startsWith("quote-only:unit-v1:")) ? (
        <p className="text-xs text-neutral-600">
          Each item ships separately. Shipping prices cover all {unitCount} packages.
        </p>
      ) : showPackageDetails && rates.some(rate =>
        !["pickup", "seller-free", "seller-flat", "fallback"].includes(rate.carrier)
      ) && (
        <p className="text-xs text-neutral-600">
          Carrier quotes use the combined weight of these items. Changing the quantity can change which services are available.
        </p>
      )}
      {hadSelection && !selectedRate && (
        <p role="status" className="text-sm font-medium text-neutral-800">
          {previousChoice && (
            <span className="block font-normal [overflow-wrap:anywhere]">
              Previous choice: {shippingServiceTitle(previousChoice)} · {formatCurrencyCents(previousChoice.amountCents, previousChoice.currency)}
              {previousChoice.estDays != null && ` · Estimated transit · ${transitEstimate(previousChoice.estDays)}`}
            </span>
          )}
          Shipping was updated. Please choose a delivery option again.
        </p>
      )}
      {warningMessage && (
        <div role="status" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {warningMessage}
        </div>
      )}
      {rates.map((rate) => {
        const isSelected = selectedRate?.objectId === rate.objectId;
        return (
          <label
            key={rate.objectId}
            className={`flex min-h-[3.75rem] items-center justify-between gap-3 @max-[16rem]:flex-col @max-[16rem]:items-stretch @max-[16rem]:gap-1 rounded-xl border px-3.5 py-2.5 transition-[background-color,border-color,box-shadow] ${disabled ? "cursor-default opacity-70" : "cursor-pointer"} ${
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
                onChange={() => onSelect(rate, true)}
                className="radio-spring shrink-0"
              />
              <span className="min-w-0 text-sm font-medium text-neutral-900 [overflow-wrap:anywhere]">
                {rate.objectId === "pickup" ? "Local pickup" : shippingServiceTitle(rate)}
                {rate.objectId === "pickup" ? (
                  <span className="block text-xs font-normal text-neutral-600">
                    Confirm the pickup location with the maker by message before paying.
                  </span>
                ) : rate.estDays != null && (
                  <span className="block text-xs font-normal text-neutral-600">
                    Estimated transit · {transitEstimate(rate.estDays)}
                  </span>
                )}
              </span>
            </div>
            <span className="ml-2 shrink-0 text-right text-sm font-medium tabular-nums text-neutral-900 [overflow-wrap:anywhere]">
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
