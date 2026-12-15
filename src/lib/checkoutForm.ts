import { createHash } from "node:crypto";
import { shippingServiceTitle } from "./shippingRateBounds.ts";
import type { SelectedShippingRate } from "../types/checkout.ts";

// Both entry points submit one verified rate per shop. Transit starts at
// shipment. Only the order writer also accounts for the maker's prep time.
export function checkoutShippingOption(rate: SelectedShippingRate, currency: string) {
  return {
    shipping_rate_data: {
      type: "fixed_amount" as const,
      fixed_amount: { amount: rate.amountCents, currency },
      display_name: shippingServiceTitle(rate),
      tax_behavior: "exclusive" as const,
      metadata: {
        objectId: rate.objectId,
        estDays: rate.estDays === null ? "" : String(rate.estDays),
      },
    },
  };
}

// Bind the actual order inputs separately from the request hash echoed by
// Stripe. Empty metadata values can disappear on the wire. Key order is
// immaterial, but an extra nonempty field can override a webhook fallback.
// Keep the address and gift note out of Redis and diagnostic context.
export function checkoutFormHash(metadata: Record<string, string>, expiresAt: number, currency: string) {
  const fields = Object.keys(metadata).sort()
    .filter(key => metadata[key] !== "")
    .map(key => [key, metadata[key]]);
  return createHash("sha256").update(JSON.stringify([expiresAt, currency, fields])).digest("base64url");
}

export type CheckoutForm = {
  expires_at?: unknown;
  metadata?: Record<string, string> | null;
  currency?: string | null;
  amount_subtotal?: number | null;
  shipping_cost?: { amount_subtotal: number } | null;
};

export function matchesCheckoutForm(lock: { formHash?: unknown }, session: CheckoutForm) {
  // Already-open checkouts from the previous release have no fingerprint.
  if (lock.formHash === undefined) return true;
  const { metadata, currency, expires_at, amount_subtotal, shipping_cost } = session;
  if (!metadata || !currency || typeof expires_at !== "number" || !Number.isSafeInteger(expires_at) ||
      checkoutFormHash(metadata, expires_at, currency) !== lock.formHash) return false;

  // Stripe may still be calculating shipping and tax. Compare only the
  // independent pre-tax amounts it supplies. Wrap is a separate line item.
  const items = Number(metadata.itemsSubtotalCents) + Number(metadata.giftWrappingPriceCents || 0);
  return (amount_subtotal == null || amount_subtotal === items) &&
    (shipping_cost == null || shipping_cost.amount_subtotal === Number(metadata.quotedShippingAmountCents));
}
