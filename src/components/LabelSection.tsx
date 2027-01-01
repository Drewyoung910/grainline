"use client";
import { useSellerOrderActions } from "@/components/SellerOrderActions";
import * as React from "react";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import LocalDate from "@/components/LocalDate";

type Rate = {
  label: string;
  amountCents: number;
  currency: string;
  objectId: string;
  carrier?: string | null;
  service?: string | null;
  estDays?: number | null;
};

export type LabelSectionProps = {
  allowDownload: boolean;
  orderId: string;
  labelStatus: string | null;
  labelCarrier: string | null;
  labelTrackingNumber: string | null;
  labelPurchasedAt: string | null; // ISO string
  fulfillmentStatus: string;
  shippingAmountCents: number;
  currency: string;
};

function fmtMoney(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

const NO_RATES = "No current shipping label rates are available.";
const TERMINAL_STATUSES = ["SHIPPED", "DELIVERED", "PICKED_UP"];

export default function LabelSection({
  allowDownload,
  orderId,
  labelStatus,
  labelCarrier,
  labelTrackingNumber,
  labelPurchasedAt,
  fulfillmentStatus,
  shippingAmountCents,
  currency,
}: LabelSectionProps) {
  const actions = useSellerOrderActions();
  const [checkStatus, setCheckStatus] = React.useState<string | null>(null);
  const [needsSupport, setNeedsSupport] = React.useState(false);
  const [ratesUnavailable, setRatesUnavailable] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [rates, setRates] = React.useState<Rate[] | null>(null);
  const [selectedRate, setSelectedRate] = React.useState<Rate | null>(null);


  // --- Purchased state ---
  if (labelStatus === "PURCHASED") {
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          {allowDownload && (
            <a
              href={`/api/orders/${orderId}/label`}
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
            const c = (labelCarrier ?? "").toUpperCase();
            const trackingParam = encodeURIComponent(labelTrackingNumber);
            let url: string | null = null;
            if (c.includes("UPS")) url = `https://www.ups.com/track?tracknum=${trackingParam}`;
            else if (c.includes("USPS")) url = `https://tools.usps.com/go/TrackConfirmAction?tLabels=${trackingParam}`;
            else if (c.includes("FEDEX") || c.includes("FED EX")) url = `https://www.fedex.com/fedextrack/?trknbr=${trackingParam}`;
            else if (c.includes("DHL")) url = `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${trackingParam}`;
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

  if (ratesUnavailable) {
    return (
      <div role="status" className="space-y-2 text-sm">
        <p>{NO_RATES} This request did not buy a label.</p>
        <a href={`/dashboard/sales/${encodeURIComponent(orderId)}`} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
          Check order status<span className="sr-only"> (opens in a new tab)</span>
        </a>
      </div>
    );
  }

  if (checkStatus) {
    return (
      <div role="status" className="space-y-2 text-sm">
        <p>{checkStatus}</p>
        {needsSupport && (
          <a href="/support" target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm mr-2">
            Contact support<span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.location.reload()}>
          Check order status
        </button>
      </div>
    );
  }

  async function purchaseLabel(rateObjectId?: string) {
    // The initial request asks for rates. Only an explicit choice can buy postage.
    if (!actions.begin()) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/orders/${orderId}/label`, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout?.(75_000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rateObjectId }),
      });
      const data = await res.json();
      // Keep the action lock through a fresh order read, even after a
      // confirmed refusal. Another tab may have since bought postage.
      if (rateObjectId && data?.orderId === orderId && Object.keys(data).length === 3) {
        if (res.status === 502 && data.code === "LABEL_DECLINED"
          && data.error === "The carrier declined this label. Check the order before requesting fresh rates.") {
          setCheckStatus(data.error);
          return;
        }
        if (res.status === 503 && data.code === "LABEL_PURCHASE_UNAVAILABLE"
          && data.error === "Label purchases are unavailable. Contact support.") {
          setCheckStatus(data.error);
          return;
        }
      }
      // Only this exact pre-claim response confirms an empty quote. Keep the tab locked.
      if (!rateObjectId && res.status === 502 && data?.code === "LABEL_RATES_UNAVAILABLE"
        && data.orderId === orderId && data.error === NO_RATES && Object.keys(data).length === 3) {
        setRatesUnavailable(true);
        return;
      }
      if (!rateObjectId && res.status === 202 && data?.requiresRateSelection === true) {
        if (!Array.isArray(data.rates) || !data.rates.length
          || new Set(data.rates.map((r: Rate) => r?.objectId)).size !== data.rates.length
          || !data.rates.every((r: Rate) =>
            typeof r?.objectId === "string" && r.objectId.trim() && typeof r.label === "string"
            && r.currency === currency.toLowerCase()
            && Number.isSafeInteger(r.amountCents) && r.amountCents >= 0
            && (r.carrier == null || typeof r.carrier === "string")
            && (r.service == null || typeof r.service === "string")
            && (r.estDays == null || Number.isSafeInteger(r.estDays)))) {
          setCheckStatus("Couldn’t verify the current rates. Check the order before requesting a fresh quote.");
          return;
        }
        setRates(data.rates);
        setSelectedRate(null);
        actions.release();
        return;
      }
      if (res.status === 200 && data?.ok === true && data.order?.id === orderId
        && data.order.labelStatus === "PURCHASED") {
        setCheckStatus("Label purchased. Updating this order…");
        window.location.reload();
        return;
      }
      if (res.status >= 400 && res.status < 500 && typeof data?.error === "string" && data.error) {
        setNeedsSupport(res.status === 409 && data.code === "LABEL_PURCHASE_UNCONFIRMED");
        setCheckStatus(data.error);
        return;
      }
    } catch {
      // A lost purchase reply can hide a completed purchase. Keep competing writes paused.
    } finally {
      setLoading(false);
    }
    setNeedsSupport(true);
    setCheckStatus("We couldn’t confirm the label purchase. Don’t buy another label. Check the order status first. If it’s still unclear, choose “Order” in support and include the order ID from this page.");
  }

  const checkoutShipping = "Shipping charged at checkout: " + fmtMoney(shippingAmountCents, currency);

  // --- Rate picker (after re-quote) ---
  if (rates) {
    return (
      <div className="space-y-3">
        <div className="text-sm font-medium text-neutral-800">Select a shipping rate</div>
        <p className="text-xs text-neutral-500">
          {checkoutShipping}. Choose a current rate to purchase the label.
        </p>
        <ul className="divide-y divide-neutral-100 overflow-hidden rounded-xl border border-neutral-200 bg-white">
          {rates.map((r) => (
            <li key={r.objectId}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-neutral-50 has-disabled:cursor-wait has-disabled:opacity-70">
                <input
                  type="radio"
                  name="rate"
                  value={r.objectId}
                  checked={selectedRate?.objectId === r.objectId}
                  onChange={() => setSelectedRate(r)}
                  // Locked while a label is being bought, so the highlighted
                  // service is always the one being purchased.
                  disabled={actions.busy}
                  className="shrink-0 accent-[#2C1F1A]"
                />
                <div className="flex-1 text-sm">
                  <span className="font-medium">{r.carrier ?? r.label}</span>
                  {r.service && r.carrier ? <span className="text-neutral-600"> {r.service}</span> : null}
                  {r.estDays ? (
                    <span className="text-neutral-500"> · {r.estDays}d est.</span>
                  ) : null}
                </div>
                <div className="text-sm font-medium tabular-nums">
                  {fmtMoney(r.amountCents, currency)}
                </div>
              </label>
            </li>
          ))}
        </ul>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => selectedRate && purchaseLabel(selectedRate.objectId)}
            disabled={!selectedRate || actions.busy}
            className="btn btn-primary btn-sm"
          >
            {loading ? "Purchasing…" : selectedRate ? `Purchase label for ${fmtMoney(selectedRate.amountCents, currency)}` : "Purchase label"}
          </button>
          <button
            type="button"
            onClick={() => { setRates(null); setSelectedRate(null); }}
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
      <button
        type="button"
        onClick={() => purchaseLabel()}
        disabled={actions.busy}
        className="btn btn-primary btn-sm"
      >
        {loading ? "Checking rates…" : "Get label rates"}
      </button>
      <p className="text-xs text-neutral-500">
        {checkoutShipping}. The label price may differ.
      </p>
    </div>
  );
}
