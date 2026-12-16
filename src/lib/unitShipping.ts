import type { ShippingQuoteProviderParcel } from "./shippingQuoteProvider.ts";
import {
  filterShippoRatesForCheckout, hasShippoRateShape, MAX_PROVIDER_SHIPPING_CENTS,
  quoteOnlyRateObjectId, shippingQuoteLabel, type CompletedShippoShipment, type NormalizedCheckoutShippoRate,
} from "./shippingQuoteState.ts";
import { shippingRateSubjectHash } from "./shipping-token.ts";

export type ParcelLine = ShippingQuoteProviderParcel & { quantity: number };

// Bound provider fan-out per buyer request. Repeated units never add requests.
// Only share a price lookup. A rate for purchasing a label is always single-use.
const MAX_DISTINCT_LOOKUPS = 6;

export async function quoteUnitShipping(
  lines: readonly ParcelLine[],
  lookup: (parcel: ShippingQuoteProviderParcel) => Promise<CompletedShippoShipment | null>,
  currency: string,
  preferredCarriers: string[],
) {
  const groups = new Map<string, ParcelLine>();
  for (const line of lines) {
    const { weightGrams, lengthCm, widthCm, heightCm, quantity } = line;
    if (!Number.isSafeInteger(quantity) || ![weightGrams, lengthCm, widthCm, heightCm, quantity].every(n => Number.isFinite(n) && n > 0)
        || quantity > 99 || weightGrams > 500000 || Math.max(lengthCm, widthCm, heightCm) > 1000) {
      return { error: "invalid" } as const;
    }
    const key = [weightGrams, lengthCm, widthCm, heightCm].join(":");
    const current = groups.get(key);
    if (current) current.quantity += quantity;
    else groups.set(key, { ...line });
  }
  if (!groups.size) return { error: "invalid" } as const;
  if (groups.size > MAX_DISTINCT_LOOKUPS) return { error: "limit" } as const;

  // Identical units already share one lookup. Different boxes must have
  // independent shipments, even if the provider sent different rate IDs.
  const shipments = new Set<string>();
  const results = await Promise.all(Array.from(groups.values(), async ({ quantity, ...parcel }) => {
    let shipment: CompletedShippoShipment | null;
    try {
      shipment = await lookup(parcel);
    } catch (cause) {
      return { error: "unavailable", cause } as const;
    }
    if (!shipment || shipments.has(shipment.shipmentId)) return { error: "invalid" } as const;
    shipments.add(shipment.shipmentId);
    const raw = shipment.rates;
    const { rates, blockedByCarrierPreference } =
      filterShippoRatesForCheckout({ rates: raw, currency, preferredCarriers });
    if (blockedByCarrierPreference) return { error: "filtered" } as const;
    // Only a genuinely empty list permits a shop fallback. A nonempty
    // response without a usable price must not be treated as an outage.
    if (!rates.length) return { error: raw.length ? "invalid" : "empty" } as const;

    // Two different boxes must offer the same carrier and service. Never
    // join on truncated display text or combine Ground with an air service.
    const tokens = new Map<string, string | null>();
    if (groups.size > 1) {
      for (const row of raw) {
        if (!hasShippoRateShape(row)) continue;
        const id = quoteOnlyRateObjectId(row.object_id);
        const token: unknown = (row.servicelevel as { token?: unknown } | null)?.token;
        const value = typeof token === "string" && /^[A-Za-z0-9_.:-]{1,100}$/.test(token) ? token : null;
        tokens.set(id, tokens.has(id) && tokens.get(id) !== value ? null : value);
      }
    }
    const byService = new Map<string, NormalizedCheckoutShippoRate | null>();
    for (const rate of rates) {
      const token = groups.size === 1 ? rate.objectId : tokens.get(rate.objectId);
      if (!token) continue;
      const key = JSON.stringify([rate.carrier, rate.service, token]);
      byService.set(key, byService.has(key) ? null : rate);
    }
    // Check each box before another lookup's timeout can select a backup.
    if (![...byService.values()].some(Boolean)) return { error: "invalid" } as const;
    return { quantity, byService };
  }));

  // A timeout or empty response can allow the maker's fallback price.
  // Neither may hide a malformed or disallowed rate on another box.
  // Do not attribute a failed cart to the maker's preferences when a
  // different box would still fail without them. Cart order is incidental.
  if (results.some(result => result.error === "invalid")) return { error: "invalid" } as const;
  if (results.some(result => result.error === "filtered")) return { error: "filtered" } as const;
  const offers = [];
  let unavailable: { error: "unavailable"; cause: unknown } | undefined;
  for (const result of results) {
    if (result.error === "unavailable") unavailable = result;
    if (result.byService) offers.push(result);
  }
  // With no offers there is nothing to reconcile. Otherwise apply the
  // same service, unique ID and price rules to every responding box
  // before permitting a maker backup. Never sign a partial carrier total.
  const incomplete = unavailable ?? { error: "empty" } as const;
  if (!offers.length) return incomplete;
  const rates: NormalizedCheckoutShippoRate[] = [];
  for (const [key, first] of offers[0].byService) {
    if (!first) continue;
    let amountCents = 0;
    let estDays: number | null = first.estDays;
    const components: [string, number, number][] = [];
    for (const { quantity, byService } of offers) {
      const rate = byService.get(key);
      if (!rate || components.some(([id]) => id === rate.objectId)) break;
      amountCents += rate.amountCents * quantity;
      estDays = estDays === null || rate.estDays === null ? null : Math.max(estDays, rate.estDays);
      components.push([rate.objectId, quantity, rate.amountCents]);
    }
    if (components.length !== offers.length || !Number.isSafeInteger(amountCents) ||
        amountCents > MAX_PROVIDER_SHIPPING_CENTS) continue;
    const name = `${first.carrier} ${first.service}`;
    if (name.length > 100) continue;
    const label = shippingQuoteLabel(name, estDays);
    if (offers.length !== groups.size) return incomplete;
    rates.push({ ...first, label, estDays, amountCents,
      objectId: `quote-only:unit-v1:${shippingRateSubjectHash(components)}` });
  }
  if (!rates.length) return { error: "no-common-rate" } as const;
  return { rates: rates.sort((a, b) => a.amountCents - b.amountCents).slice(0, 12) };
}
