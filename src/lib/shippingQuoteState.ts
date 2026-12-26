import { MAX_ORDER_RATE_ID_LENGTH, SHIPPING_ESTIMATED_DAYS_MAX, titleImpliesLocalPickup } from "./shippingRateBounds.ts";

export const DEFAULT_FALLBACK_SHIPPING_CENTS = 1500;
export const MIN_FALLBACK_SHIPPING_CENTS = 500;
export const MAX_FALLBACK_SHIPPING_CENTS = 5000;
export const MAX_PROVIDER_SHIPPING_CENTS = 500_000;
export const PICKUP_RATE_OBJECT_ID = "pickup";
export const SHIPPO_QUOTE_ONLY_RATE_PREFIX = "quote-only:";
export const SELLER_FLAT_RATE_OBJECT_ID = `${SHIPPO_QUOTE_ONLY_RATE_PREFIX}seller-flat`;
export const SELLER_FREE_RATE_OBJECT_ID = `${SHIPPO_QUOTE_ONLY_RATE_PREFIX}seller-free`;
// Signed separately from the rate ID, which also encodes the fulfillment plan.
export const SELLER_BACKUP_CARRIER = "seller-backup";

export function isShippoObjectId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,255}$/.test(value)
    && value !== "." && value !== "..";
}

export type ShippoShipment = {
  object_id?: unknown;
  status?: unknown;
  test?: unknown;
  rates?: unknown;
};

export type CompletedShippoShipment = { shipmentId: string; rates: unknown[] };

// Shared by checkout, label quotes and the non-charging test-mode check.
// Only a completed shipment can offer postage. Shippo's mode fields are
// optional, but a supplied flag must agree with the configured credential.
export function completedShippoShipment(
  shipment: ShippoShipment | null, testMode: boolean,
): CompletedShippoShipment | null {
  const id = shipment?.object_id;
  if (!isShippoObjectId(id)
      || shipment?.status !== "SUCCESS" || (shipment.test !== undefined && shipment.test !== testMode)
      || !Array.isArray(shipment.rates)) return null;

  // A rate from another box invalidates every copy of its ID. Keep other
  // offers and distinguish rejected rows from a genuinely empty reply.
  const disputed = new Set<string>();
  const rates: unknown[] = shipment.rates;
  for (const row of rates) {
    if (!row || typeof row !== "object" || !("object_id" in row) || typeof row.object_id !== "string") continue;
    if (!("shipment" in row) || row.shipment !== id || ("test" in row && row.test !== testMode)) {
      disputed.add(row.object_id.trim());
    }
  }
  if (!disputed.size) return { shipmentId: id, rates };
  // Keep a malformed row marker. If the rest are also unusable, checkout
  // must not mistake this for an empty shipment or an amount-only failure.
  const checked = rates.map(row => row && typeof row === "object" && "object_id" in row
    && typeof row.object_id === "string" && !disputed.has(row.object_id.trim()) ? row : null);
  return { shipmentId: id, rates: checked };
}

export type ShippoQuoteRate = {
  currency?: string | null;
  provider?: string | null;
  carrier?: string | null;
  servicelevel?: { name?: string | null } | null;
  service?: string | null;
  estimated_days?: unknown;
  amount?: unknown;
  object_id?: string | null;
};

// Both quote paths read provider JSON. Check the fields used as text before
// filtering or trimming them. Amounts and delivery estimates have separate bounds.
export function hasShippoRateShape(value: unknown): value is ShippoQuoteRate {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rate = value as ShippoQuoteRate;
  const level = rate.servicelevel;
  if (level != null && (typeof level !== "object" || Array.isArray(level))) return false;
  return [rate.object_id, rate.currency, rate.provider, rate.carrier, rate.service, level?.name]
    .every(part => part == null || typeof part === "string");
}

export function safeFallbackShippingCents(value: number | null | undefined) {
  if (value == null) return DEFAULT_FALLBACK_SHIPPING_CENTS;
  if (!Number.isFinite(value)) return DEFAULT_FALLBACK_SHIPPING_CENTS;
  return Math.min(MAX_FALLBACK_SHIPPING_CENTS, Math.max(MIN_FALLBACK_SHIPPING_CENTS, Math.round(value)));
}

export function safeProviderShippingCents(value: unknown) {
  // The provider must explicitly quote zero. Number(null), Number("") and
  // sub-cent values must never silently become a free rate or label.
  if (typeof value !== "number" && typeof value !== "string") return null;
  const text = String(value).trim();
  if (!/^\d+(?:\.\d+)?$/u.test(text)) return null;

  // Round the provider's decimal once, half-up. Multiplying a binary float
  // (for example 1.005) before rounding can lose a cent on every package.
  const [units, fraction = ""] = text.split(".");
  const cents = Number(units) * 100
    + Number(fraction.slice(0, 2).padEnd(2, "0"))
    + (fraction.charAt(2) >= "5" ? 1 : 0);
  if (cents === 0 && /[1-9]/u.test(text)) return null;
  return Number.isSafeInteger(cents) && cents <= MAX_PROVIDER_SHIPPING_CENTS ? cents : null;
}

// Keep checkout and seller setup on the same origin requirements. Only a
// missing country gets the legacy US default. Keep provider input unchanged.
export function checkoutShippingOrigin(seller: {
  shipFromName?: string | null;
  shipFromLine1: string | null;
  shipFromLine2?: string | null;
  shipFromCity: string | null;
  shipFromState: string | null;
  shipFromPostal: string | null;
  shipFromCountry: string | null;
}) {
  const { shipFromLine1: line1, shipFromCity: city, shipFromState: state, shipFromPostal: postal } = seller;
  const country = seller.shipFromCountry ?? "US";
  if (!line1?.trim() || !city?.trim() || !state?.trim() || !postal?.trim() || !country.trim()) return null;
  return { name: seller.shipFromName, line1, line2: seller.shipFromLine2, city, state, postal, country };
}

export function safeSellerShippingCents(value: number | null | undefined) {
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value >= 0
    && value <= MAX_PROVIDER_SHIPPING_CENTS
    ? value
    : null;
}

export type SellerConfiguredShippingRate = {
  objectId: typeof SELLER_FLAT_RATE_OBJECT_ID | typeof SELLER_FREE_RATE_OBJECT_ID;
  amountCents: number;
  label: "Flat shipping" | "Free shipping";
  carrier: "seller-flat" | "seller-free";
  service: "flat" | "free";
};

function configuredSellerRate(
  flatRateCents: number | null | undefined,
  freeShippingOverCents: number | null | undefined,
  itemsSubtotalCents: number,
): SellerConfiguredShippingRate | null {
  const flat = safeSellerShippingCents(flatRateCents);
  const freeOver = safeSellerShippingCents(freeShippingOverCents);
  const subtotal = Number.isSafeInteger(itemsSubtotalCents) && itemsSubtotalCents >= 0
    ? itemsSubtotalCents
    : 0;
  const freeApplies = flat !== null && freeOver !== null && subtotal >= freeOver;
  return flat === null
    ? null
    : freeApplies
      ? {
          objectId: SELLER_FREE_RATE_OBJECT_ID,
          amountCents: 0,
          label: "Free shipping",
          carrier: "seller-free",
          service: "free",
        }
      : {
          objectId: SELLER_FLAT_RATE_OBJECT_ID,
          amountCents: flat,
          label: "Flat shipping",
          carrier: "seller-flat",
          service: "flat",
        };
}

function makerRateId(objectId: string) {
  const id = objectId.replace(/^quote-only:unit-v1:/, SHIPPO_QUOTE_ONLY_RATE_PREFIX);
  return id === SELLER_FLAT_RATE_OBJECT_ID || id === SELLER_FREE_RATE_OBJECT_ID ? id : null;
}

function usesCarrierQuotes(calculated: boolean, flatRateCents: number | null | undefined) {
  // Legacy shops without a flat price still use calculated shipping.
  return calculated || safeSellerShippingCents(flatRateCents) === null;
}

export function carrierChoiceChanged(
  selected: { objectId: string; carrier: string },
  policy: { useCalculatedShipping: boolean; shippingFlatRateCents: number | null; preferredCarriers: string[] },
) {
  if (makerRateId(selected.objectId)) {
    // An unchanged flat price can become backup-only. Older unmarked backups
    // look identical to primary prices and need a fresh quote in calculated mode.
    return safeSellerShippingCents(policy.shippingFlatRateCents) === null
      || policy.useCalculatedShipping !== (selected.carrier === SELLER_BACKUP_CARRIER);
  }
  if (!usesCarrierQuotes(policy.useCalculatedShipping, policy.shippingFlatRateCents)) return true;
  // The platform fallback must never displace a maker's configured backup.
  if (selected.objectId === "fallback") return policy.shippingFlatRateCents !== null;
  const preferred = policy.preferredCarriers.filter(c => c.trim());
  return preferred.length > 0 && !preferred.some(c => carrierMatchesPreference(selected, c));
}

// The signature authenticates the earlier quote. Reprice only maker rates,
// including maker backups when the carrier was unavailable. The transaction
// projection supplies the price and threshold. The mode is checked separately.
export function sellerShippingRateChanged(
  selected: { objectId: string; amountCents: number },
  seller: { shippingFlatRateCents: number | null; freeShippingOverCents: number | null },
  itemsSubtotalCents: number,
) {
  const id = makerRateId(selected.objectId);
  if (!id) return false;
  const current = configuredSellerRate(seller.shippingFlatRateCents, seller.freeShippingOverCents, itemsSubtotalCents);
  return !current || current.objectId !== id || current.amountCents !== selected.amountCents;
}

/**
 * Restores the seller-facing shipping contract without breaking legacy shops.
 * A configured flat rate is authoritative when calculated shipping is off.
 * Shops with no flat rate retain the historically deployed calculated-rate
 * behavior even if the old checkbox was never selected. A free-shipping
 * threshold modifies a configured flat rate; it is not a standalone mode.
 */
export function resolveSellerCheckoutShippingPolicy({
  useCalculatedShipping,
  flatRateCents,
  freeShippingOverCents,
  itemsSubtotalCents,
}: {
  useCalculatedShipping: boolean;
  flatRateCents: number | null | undefined;
  freeShippingOverCents: number | null | undefined;
  itemsSubtotalCents: number;
}) {
  const configuredRate = configuredSellerRate(flatRateCents, freeShippingOverCents, itemsSubtotalCents);
  return {
    // No flat rate is the legacy-compatible calculated-shipping posture. This
    // avoids turning old default-false seller rows into checkout outages.
    useCalculatedShipping: usesCarrierQuotes(useCalculatedShipping, flatRateCents),
    configuredRate,
    ignoredStandaloneFreeThreshold: configuredRate === null && safeSellerShippingCents(freeShippingOverCents) !== null,
  };
}

export function isPickupRateObjectId(value: string | null | undefined) {
  return value?.trim().toLowerCase() === PICKUP_RATE_OBJECT_ID;
}

export function quoteOnlyRateObjectId(objectId: string | null | undefined) {
  const trimmed = objectId?.trim();
  // The paid-order trigger reads unit-v1 from the persisted rate ID. Only
  // Grainline can assign package plans and seller policy IDs.
  if (trimmed?.startsWith("unit-v1:") || trimmed === "seller-flat" || trimmed === "seller-free") return "";
  return trimmed && trimmed.length + SHIPPO_QUOTE_ONLY_RATE_PREFIX.length <= MAX_ORDER_RATE_ID_LENGTH
    && isShippoObjectId(trimmed)
    ? `${SHIPPO_QUOTE_ONLY_RATE_PREFIX}${trimmed}`
    : "";
}

export function isQuoteOnlyRateObjectId(value: string | null | undefined) {
  return typeof value === "string" && value.startsWith(SHIPPO_QUOTE_ONLY_RATE_PREFIX);
}

export function safeShippingEstimatedDays(value: unknown) {
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value >= 1
    && value <= SHIPPING_ESTIMATED_DAYS_MAX
    ? value
    : null;
}

// Checkout validates UTF-16 length. Never sign half a surrogate pair at
// the boundary, either in a single part or in the combined display name.
function checkoutTextLimit(text: string) {
  const bounded = text.slice(0, 100);
  return bounded.isWellFormed() ? bounded : bounded.slice(0, -1);
}

function safeProviderLabelPart(value: string | null | undefined) {
  if (!value?.isWellFormed()) return "";
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return checkoutTextLimit(normalized);
}

// A missing rate ID or an empty label is just as unusable as a wrong
// field type. Keep this separate from amount validation and label purchase.
function checkoutRateText(value: ShippoQuoteRate) {
  if (!value.currency || !/^[a-z]{3}$/i.test(value.currency)) return null;
  const objectId = quoteOnlyRateObjectId(value.object_id);
  const carrier = safeProviderLabelPart(value.provider || value.carrier);
  const service = safeProviderLabelPart(value.servicelevel?.name || value.service);
  if (!objectId || !carrier || !service) return null;
  if (titleImpliesLocalPickup(carrier) || titleImpliesLocalPickup(service)) return null;
  return { objectId, carrier, service, currency: value.currency.toLowerCase(), amount: value.amount, estimatedDays: value.estimated_days };
}

export type NormalizedCheckoutShippoRate = {
  objectId: string;
  amountCents: number;
  carrier: string;
  service: string;
  estDays: number | null;
  label: string;
};

export function preferredAutomaticShippingRate<
  T extends { objectId: string; amountCents: number },
>(rates: readonly T[]): T | null {
  // Pickup requires a trip to the maker, even when it is the only free option.
  let cheapest: T | null = null;
  for (const rate of rates) {
    if (isPickupRateObjectId(rate.objectId)) continue;
    if (!cheapest || rate.amountCents < cheapest.amountCents) cheapest = rate;
  }
  return cheapest;
}

// Never cut a parenthesized estimate in half. The numeric field is authoritative.
export function shippingQuoteLabel(name: string, estDays: number | null) {
  const estimate = estDays === null ? "" : ` (${estDays}d)`;
  return name.length + estimate.length <= 100 ? name + estimate : name;
}

function normalizeCarrier(value: string) {
  return value.trim().toLowerCase();
}

export function carrierMatchesPreference(rate: ShippoQuoteRate, preferredCarrier: string) {
  const carrier = normalizeCarrier(rate.provider || rate.carrier || "");
  const preferred = normalizeCarrier(preferredCarrier);
  if (!carrier || !preferred) return false;
  return carrier === preferred || carrier.startsWith(`${preferred} `);
}

// Check identity before filtering. An excluded carrier or currency can
// otherwise hide a conflicting price behind the same provider rate ID.
export function filterShippoRatesForCheckout(input: {
  rates: readonly unknown[];
  currency: string;
  preferredCarriers?: string[] | null;
}) {
  const currency = input.currency.toLowerCase();
  const preferred = (input.preferredCarriers ?? []).filter(carrier => carrier.trim().length > 0);
  const byId = new Map<string, { currency: string; allowed: boolean; rate: NormalizedCheckoutShippoRate } | null>();
  let invalidResponse = false;
  let excluded = false;
  let matched = false;

  for (const value of input.rates) {
    if (!hasShippoRateShape(value)) {
      invalidResponse = true;
      continue;
    }
    // Preserve the preference refusal even if an excluded row lacks a price.
    const allowed = !preferred.length || preferred.some(c => carrierMatchesPreference(value, c));
    if (value.currency?.toLowerCase() === currency) {
      if (allowed) matched = true;
      else excluded = true;
    }
    const text = checkoutRateText(value);
    if (!text) {
      invalidResponse = true;
      continue;
    }
    const amountCents = safeProviderShippingCents(text.amount);
    if (amountCents === null) continue;
    const { objectId, carrier, service } = text;
    const estDays = safeShippingEstimatedDays(text.estimatedDays);
    const previous = byId.get(objectId);
    if (previous !== undefined) {
      // A third copy cannot restore an already disputed rate.
      if (previous && (previous.allowed !== allowed || previous.currency !== text.currency
        || previous.rate.amountCents !== amountCents || previous.rate.carrier !== carrier
        || previous.rate.service !== service || previous.rate.estDays !== estDays)) {
        byId.set(objectId, null);
        invalidResponse = true;
      }
      continue;
    }
    const name = checkoutTextLimit(`${carrier} ${service}`).trimEnd();
    const label = shippingQuoteLabel(name, estDays);
    byId.set(objectId, {
      currency: text.currency, allowed,
      rate: { objectId, amountCents, carrier, service, estDays, label },
    });
  }

  const rates: NormalizedCheckoutShippoRate[] = [];
  let usableExcluded = false;
  for (const item of byId.values()) {
    if (!item || item.currency !== currency) continue;
    if (!item.allowed) {
      usableExcluded = true;
      continue;
    }
    rates.push(item.rate);
  }
  // Rank eligible services before the route's 12-option cap, keeping ties stable.
  rates.sort((a, b) => a.amountCents - b.amountCents);
  const blockedByCarrierPreference = !rates.length && (usableExcluded || (excluded && !matched));
  return { rates, blockedByCarrierPreference, invalidResponse };
}
