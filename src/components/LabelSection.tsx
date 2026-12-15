"use client";

import { useSellerOrderActions } from "@/components/SellerOrderActions";
import { carrierTrackingUrl } from "@/lib/carrierTracking";
import * as React from "react";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { storedPackageDimensionCmToIn, storedPackageWeightGramsToLb } from "@/lib/listingPackageInput";
import LocalDate from "@/components/LocalDate";

type Rate = {
  label: string;
  amountCents: number;
  currency: string;
  objectId: string;
  carrier?: string;
  service?: string;
  estDays?: number | null;
};

type LabelQuote = {
  rates: Rate[];
  parcel: {
    source: "CHECKOUT_SNAPSHOT" | "LEGACY_LIVE";
    weightGrams: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
  };
};

export type LabelSectionProps = {
  orderId: string;
  packageId?: string;
  allowDownload: boolean;
  previousCostCents?: number;
  voidedCostCents?: number;
  hasOutsidePostage?: boolean;
  labelStatus: string | null;
  labelCarrier: string | null;
  labelTrackingNumber: string | null;
  labelPurchasedAt: string | null; // ISO string
  fulfillmentStatus: string;
  shippingAmountCents: number;
  shippingTitle: string | null;
  currency: string;
};

function fmtMoney(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

const TERMINAL_STATUSES = ["SHIPPED", "DELIVERED", "PICKED_UP"];

export default function LabelSection({
  orderId,
  packageId,
  allowDownload,
  previousCostCents = 0,
  voidedCostCents = 0,
  hasOutsidePostage = false,
  labelStatus,
  labelCarrier,
  labelTrackingNumber,
  labelPurchasedAt,
  fulfillmentStatus,
  shippingAmountCents,
  shippingTitle,
  currency,
}: LabelSectionProps) {
  const actions = useSellerOrderActions();
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [quote, setQuote] = React.useState<LabelQuote | null>(null);
  const [selectedRate, setSelectedRate] = React.useState<Rate | null>(null);
  const [checkStatus, setCheckStatus] = React.useState<string | null>(null);

  // --- Purchased state ---
  if (labelStatus === "PURCHASED") {
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          {allowDownload && (
            <a
              href={`/api/orders/${orderId}/label${packageId ? "?package=" + encodeURIComponent(packageId) : ""}`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-success-solid btn-sm"
            >
              Download Label
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
          <span className="text-sm font-medium text-green-700">Label purchased</span>
        </div>
        <div className="space-y-0.5 text-xs text-neutral-500">
          {labelCarrier && <div>Carrier: {labelCarrier}</div>}
          {labelTrackingNumber && (() => {
            const url = carrierTrackingUrl(labelCarrier, labelTrackingNumber);
            return (
              <div>
                Tracking:{" "}
                {url ? (
                  <a href={url} target="_blank" rel="noopener noreferrer" className="underline hover:opacity-80">
                    {labelTrackingNumber}
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                ) : (
                  labelTrackingNumber
                )}
              </div>
            );
          })()}
          {labelPurchasedAt && (
            <div>Purchased: <LocalDate date={labelPurchasedAt} /></div>
          )}
        </div>
      </div>
    );
  }

  // Don't offer purchase if order is already in a terminal fulfillment state
  if (TERMINAL_STATUSES.includes(fulfillmentStatus)) return null;

  if (checkStatus) {
    return (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-neutral-800">
          {checkStatus} Check the order before buying more postage. If the status is still unclear, contact support.
        </p>
        <button type="button" className="btn btn-sm" onClick={() => window.location.reload()}>
          Check label status
        </button>
      </div>
    );
  }

  async function purchaseLabel(rate?: Rate) {
    if (!actions.begin()) return;
    let uncertain = !!rate;
    let message = "Couldn’t load label rates. Get rates again.";
    setError(null);
    setLoading(true);
    try {
      const body = rate
        ? { rateObjectId: rate.objectId, expectedAmountCents: rate.amountCents }
        : { preferredService: shippingTitle || undefined };
      const res = await fetch(`/api/orders/${orderId}/label`, {
        method: "POST",
        signal: AbortSignal.timeout?.(75_000),
        redirect: "manual",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(packageId ? { ...body, packageId } : body),
      });
      const data = await res.json().catch(() => null);
      if (data?.checkLabelStatus === true) {
        setCheckStatus(data.alreadyPurchased === true
          ? "A label was already purchased for this shipment."
          : "We couldn’t confirm the label purchase.");
        return;
      }
      // An older server may not distinguish a changed price from an
      // existing claim. Never infer permission to buy from the error text.
      if (res.status === 409 && data?.canRequote !== true) {
        setCheckStatus(typeof data?.error === "string" && data.error ? data.error : "Order details have changed.");
        return;
      }
      if (!rate && res.status === 202 && data?.requiresRateSelection === true) {
        const parcel = data.parcel;
        if (data.orderId !== orderId || data.packageId !== (packageId ?? null)
          || !parcel || !["CHECKOUT_SNAPSHOT", "LEGACY_LIVE"].includes(parcel.source)
          || ![parcel.weightGrams, parcel.lengthCm, parcel.widthCm, parcel.heightCm]
            .every(value => Number.isFinite(value) && value > 0)
          || !Array.isArray(data.rates) || !data.rates.length
          || new Set(data.rates.map((r: Rate) => r?.objectId)).size !== data.rates.length
          || !data.rates.every((r: Rate) =>
            typeof r?.objectId === "string" && r.objectId.trim() && typeof r.label === "string"
            && r.currency === currency.toLowerCase()
            && Number.isSafeInteger(r.amountCents) && r.amountCents >= 0
            && (r.carrier == null || typeof r.carrier === "string")
            && (r.service == null || typeof r.service === "string")
            && (r.estDays == null || Number.isSafeInteger(r.estDays)))) {
          throw new Error("Couldn’t load current label rates. Get rates again.");
        }
        setSelectedRate(null);
        setQuote({ rates: data.rates, parcel: data.parcel });
        actions.release();
        setLoading(false);
        return;
      }
      if (!res.ok) {
        const rejected = res.status === 502 && data?.rejected === true
          && data.orderId === orderId && data.packageId === (packageId ?? null);
        const refused = res.status >= 400 && res.status < 500 && res.status !== 408
          && typeof data?.error === "string" && data.error.trim() !== "";
        if (refused || rejected) uncertain = false;
        if (typeof data?.error === "string" && data.error) message = data.error;
        else if (rate) message = "Couldn’t buy the label. Get rates again.";
        throw new Error(message);
      }
      if (!rate || res.status !== 200 || data?.ok !== true ||
          data.packageId !== (packageId ?? null) || data.order?.id !== orderId || data.order.labelStatus !== "PURCHASED") {
        throw new Error("Couldn’t verify the response. Check the order again.");
      }
      // Success — reload to show updated label state
      window.location.reload();
    } catch {
      if (uncertain) {
        setCheckStatus("We couldn’t confirm the label purchase.");
        return;
      }
      setSelectedRate(null);
      setQuote(null);
      actions.release();
      setError(message);
      setLoading(false);
    }
  }

  // The package ledger retains the original purchase after a void. It
  // does not tell us what a carrier credited or what a maker paid elsewhere.
  const costSummary = packageId ? (
    <>
      Buyer paid {fmtMoney(shippingAmountCents, currency)} for all packages.{" "}
      Grainline labels so far: {fmtMoney(previousCostCents, currency)}.
      {voidedCostCents > 0 && <> This includes {fmtMoney(voidedCostCents, currency)} in voided labels before any credits.</>}
      {hasOutsidePostage && " Postage bought elsewhere is excluded."}
    </>
  ) : (
    <>The buyer paid {fmtMoney(shippingAmountCents, currency)} for shipping.{" "}
      {quote ? "If the service is missing, you can buy postage elsewhere and enter tracking manually."
        : "Your label may cost more or less."}
    </>
  );

  // --- Rate picker (after re-quote) ---
  if (quote) {
    const { rates, parcel } = quote;
    return (
      <div className="space-y-3">
        <div className="text-sm font-medium text-neutral-800">Select a shipping rate</div>
        {shippingTitle && (
          <p className="text-sm [overflow-wrap:anywhere]">Checkout option · {shippingTitle}</p>
        )}
        <p className="text-xs text-neutral-500">{costSummary}</p>
        {parcel && (
          <div className="space-y-1 rounded-md bg-[#EFEAE0] px-3 py-2 text-sm text-neutral-800">
            <p className="font-medium">
              One box · {storedPackageWeightGramsToLb(parcel.weightGrams)} lb · {[
                parcel.lengthCm, parcel.widthCm, parcel.heightCm,
              ].map(storedPackageDimensionCmToIn).join(" × ")} in
            </p>
            <p className="text-xs text-neutral-600">
              {parcel.source === "LEGACY_LIVE"
                ? "This estimate uses current package settings because the original measurements are incomplete."
                : "This estimate uses the package settings saved at checkout."}{" "}
              {packageId ? "Check this box before buying. Each label covers one item." :
                "Check your packed box before buying. If it differs or you need multiple boxes, buy postage separately. This order accepts one tracking number."}
            </p>
          </div>
        )}
        <ul className="divide-y rounded border bg-white">
          {rates.map((r) => (
            <li key={r.objectId}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-neutral-50 has-disabled:cursor-wait has-disabled:opacity-70">
                <input
                  type="radio"
                  name={`label-rate-${orderId}-${packageId ?? "order"}`}
                  value={r.objectId}
                  checked={selectedRate?.objectId === r.objectId}
                  onChange={() => setSelectedRate(r)}
                  // Locked while a label is being bought, so the highlighted
                  // service is always the one being purchased.
                  disabled={actions.busy}
                  className="shrink-0 accent-[#2C1F1A]"
                />
                <div className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
                  <span className="font-medium">{r.carrier ?? r.label}</span>
                  {r.service && r.carrier ? <span className="text-neutral-600"> {r.service}</span> : null}
                  {r.estDays ? (
                    <span className="text-neutral-500"> · {r.estDays}d est.</span>
                  ) : null}
                  {r.label === shippingTitle && (
                    <span className="block text-xs text-neutral-600">Same name as checkout</span>
                  )}
                </div>
                <div className="shrink-0 text-sm font-medium tabular-nums">
                  {fmtMoney(r.amountCents, currency)}
                </div>
              </label>
            </li>
          ))}
        </ul>
        {selectedRate && previousCostCents + selectedRate.amountCents > shippingAmountCents && (
          <p role="status" className="text-sm text-neutral-700">
            {packageId ? "Including this label, Grainline label purchases would total" : "This label costs"}{" "}
            {fmtMoney(previousCostCents + selectedRate.amountCents - shippingAmountCents, currency)} more than the buyer paid for shipping{voidedCostCents > 0 ? ", before any credits." : "."}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button"
            onClick={() => selectedRate && purchaseLabel(selectedRate)}
            disabled={actions.busy || !selectedRate}
            className="btn btn-primary btn-sm"
          >
            {loading ? "Purchasing…" : selectedRate
              ? `Purchase label for ${fmtMoney(selectedRate.amountCents, currency)}`
              : "Purchase label"}
          </button>
          <button type="button"
            onClick={() => { setQuote(null); setSelectedRate(null); setError(null); }}
            disabled={actions.busy}
            className="text-sm text-neutral-500 hover:text-neutral-800"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  // --- Default: request rates ---
  return (
    <div className="space-y-1.5">
      {error && (
        <div role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}
      <button type="button"
        onClick={() => purchaseLabel()}
        disabled={actions.busy}
        className="btn btn-primary btn-sm"
      >
        {loading ? "Getting rates…" : "Get label rates"}
      </button>
      <p className="text-xs text-neutral-500">{costSummary}</p>
    </div>
  );
}
