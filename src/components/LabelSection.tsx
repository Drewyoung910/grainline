"use client";
import * as React from "react";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import LocalDate from "@/components/LocalDate";

type Rate = {
  label: string;
  amountCents: number;
  objectId: string;
  carrier?: string;
  service?: string;
  estDays?: number | null;
};

export type LabelSectionProps = {
  orderId: string;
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
  labelStatus,
  labelCarrier,
  labelTrackingNumber,
  labelPurchasedAt,
  fulfillmentStatus,
  shippingAmountCents,
  shippingTitle,
  currency,
}: LabelSectionProps) {
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [rates, setRates] = React.useState<Rate[] | null>(null);
  const [selectedRate, setSelectedRate] = React.useState<Rate | null>(null);
  const [confirming, setConfirming] = React.useState(false);

  // --- Purchased state ---
  if (labelStatus === "PURCHASED") {
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <a
            href={`/api/orders/${orderId}/label`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-success-solid btn-sm"
          >
            Download Label
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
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

  async function purchaseLabel(rateObjectId?: string) {
    setError(null);
    setLoading(true);
    try {
      const body: Record<string, unknown> = {};
      if (rateObjectId) body.rateObjectId = rateObjectId;
      const res = await fetch(`/api/orders/${orderId}/label`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (res.status === 202 && data.requiresRateSelection) {
        setSelectedRate(null);
        setRates(data.rates as Rate[]);
        setLoading(false);
        return;
      }
      if (!res.ok) throw new Error(data?.error || "Label purchase failed");
      // Success — reload to show updated label state
      window.location.reload();
    } catch (e) {
      // A rejected or uncertain attempt must go through preflight again.
      setSelectedRate(null);
      setRates(null);
      setError((e as Error).message);
      setLoading(false);
    }
  }

  async function confirmRate() {
    if (!selectedRate) return;
    setConfirming(true);
    await purchaseLabel(selectedRate.objectId);
    setConfirming(false);
  }

  // --- Rate picker (after re-quote) ---
  if (rates) {
    return (
      <div className="space-y-3">
        <div className="text-sm font-medium text-neutral-800">Select a shipping rate</div>
        {shippingTitle && (
          <p className="text-sm [overflow-wrap:anywhere]">Checkout option · {shippingTitle}</p>
        )}
        <p className="text-xs text-neutral-500">
          The buyer paid {fmtMoney(shippingAmountCents, currency)} for shipping. Check the service and label cost before purchase.
          If the service is missing, you can buy a label elsewhere and enter tracking manually.
        </p>
        <ul className="divide-y rounded border bg-white">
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
                  disabled={loading || confirming}
                  className="shrink-0 accent-[#2C1F1A]"
                />
                <div className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
                  <span className="font-medium">{r.carrier ?? r.label}</span>
                  {r.service && r.carrier ? <span className="text-neutral-600"> {r.service}</span> : null}
                  {r.estDays ? (
                    <span className="text-neutral-500"> · {r.estDays}d est.</span>
                  ) : null}
                </div>
                <div className="shrink-0 text-sm font-medium tabular-nums">
                  {fmtMoney(r.amountCents, currency)}
                </div>
              </label>
            </li>
          ))}
        </ul>
        <div className="flex items-center gap-3">
          <button
            onClick={confirmRate}
            disabled={!selectedRate || confirming}
            className="rounded-full bg-[#2C1F1A] px-4 py-2 text-sm font-medium text-white hover:bg-[#3A2A24] disabled:opacity-50"
          >
            {confirming ? "Purchasing…" : "Purchase label"}
          </button>
          <button
            onClick={() => { setRates(null); setSelectedRate(null); setError(null); }}
            disabled={confirming}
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
      <button
        onClick={() => purchaseLabel()}
        disabled={loading}
        className="rounded-full bg-[#2C1F1A] px-4 py-2 text-sm font-medium text-white hover:bg-[#3A2A24] disabled:opacity-50"
      >
        {loading ? "Getting rates…" : "Get label rates"}
      </button>
      <p className="text-xs text-neutral-500">
        The buyer paid {fmtMoney(shippingAmountCents, currency)} for shipping. Your label may cost more or less.
      </p>
    </div>
  );
}
