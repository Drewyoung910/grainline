// src/lib/shippo.ts
import { shippoJson } from "./shippoHttp.ts";
import { requiredProductionEnv } from "./env.ts";
import { DEFAULT_CURRENCY, normalizeCurrencyCode } from "./money.ts";
import { isTextWithinCodePointRange } from "./textLength.ts";
import {
  completedShippoShipment, hasShippoRateShape, isShippoObjectId, safeProviderShippingCents,
  safeShippingEstimatedDays, type ShippoShipment,
} from "./shippingQuoteState.ts";

const SHIPPO_API_KEY = requiredProductionEnv("SHIPPO_API_KEY");
const SHIPPO_BASE = "https://api.goshippo.com";
// Shippo requires a sender email before it will purchase a label. The platform
// support address satisfies that provider contract without disclosing a
// seller's personal account email. The sender phone remains seller-owned.
const SHIPPO_LABEL_SENDER_EMAIL = "support@thegrainline.com";
const ISO_CURRENCY_CODE = /^[A-Z]{3}$/i;

export function shippoCredentialTestMode(apiKey = SHIPPO_API_KEY) {
  if (apiKey.startsWith("shippo_test_")) return true;
  if (apiKey.startsWith("shippo_live_")) return false;
  throw new Error("SHIPPO_API_KEY does not declare a reviewed test/live mode");
}

// The smoke runner can receive an explicit env, while the HTTP client
// captures its key once at import. Never send using a different credential.
export function assertShippoTestCredential(expected: string) {
  if (expected !== SHIPPO_API_KEY || !shippoCredentialTestMode()) {
    throw new Error("Shippo quote smoke requires the configured test-mode credential");
  }
}

export function classifyShippoTransactionStatus(status: unknown) {
  if (status === "SUCCESS") return "SUCCESS" as const;
  if (status === "ERROR") return "REJECTED" as const;
  return "AMBIGUOUS" as const;
}

type Address = {
  name?: string;
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip: string;
  country: string; // "US"
};

type SenderAddress = Address & { phone: string };

type Parcel = {
  weight: { value: number; unit: "g" };
  length?: string;
  width?: string;
  height?: string;
};

export type NormalizedShippoRate = {
  objectId: string;
  provider?: string | null;
  servicelevel_name?: string | null;
  amount: number;
  currency: string;
  est_days?: number | null;
};

export function normalizeShippoRateCurrency(value: unknown, fallback = DEFAULT_CURRENCY) {
  if (value != null && typeof value !== "string") return null;
  if (value == null) {
    return normalizeCurrencyCode(fallback).toLowerCase();
  }
  const raw = value.trim();
  return ISO_CURRENCY_CODE.test(raw) ? raw.toLowerCase() : null;
}

export function normalizeShippoShipmentRates(rates: unknown): NormalizedShippoRate[] {
  if (!Array.isArray(rates)) return [];
  // The quote writer checks the entire array. Exclude malformed rows before
  // ranking so they cannot crowd out a selectable service or reject the batch.
  const byId = new Map<string, NormalizedShippoRate | null>();
  for (const rate of rates) {
    if (!hasShippoRateShape(rate) || rate.currency == null) continue;
    const objectId = typeof rate.object_id === "string" ? rate.object_id.trim() : "";
    const amount = safeProviderShippingCents(rate.amount);
    const currency = normalizeShippoRateCurrency(rate.currency);
    const provider = rate.provider || rate.carrier || null;
    const service = rate.servicelevel?.name || rate.service || null;
    const estDays = safeShippingEstimatedDays(rate.estimated_days);
    const label = `${provider ?? "Carrier"} ${service ?? "service"}`.trim();
    if (!isShippoObjectId(objectId) || amount === null || !currency
      || !isTextWithinCodePointRange(provider ?? "", 0, 100)
      || !isTextWithinCodePointRange(service ?? "", 0, 100)
      || !isTextWithinCodePointRange(label, 1, 200)
      || !label.isWellFormed() || label.includes("\0")) continue;

    const previous = byId.get(objectId);
    if (previous !== undefined) {
      // Never choose between conflicting prices or services for the same ID.
      if (previous && (previous.amount !== amount || previous.currency !== currency
        || previous.provider !== provider || previous.servicelevel_name !== service || previous.est_days !== estDays)) byId.set(objectId, null);
      continue;
    }
    byId.set(objectId, {
      objectId, provider, servicelevel_name: service, amount, currency,
      est_days: estDays,
    });
  }
  return [...byId.values()].filter(rate => rate !== null);
}

export async function shippoRequest<T = unknown>(
  path: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<T> {
  if (!SHIPPO_API_KEY) throw new Error("Missing SHIPPO_API_KEY");
  const headers = new Headers(init.headers);
  headers.set("Authorization", `ShippoToken ${SHIPPO_API_KEY}`);
  headers.set("Content-Type", "application/json");
  return shippoJson<T>(`${SHIPPO_BASE}${path}`, { ...init, headers }, { timeoutMs });
}

export async function shippoRatesMultiPiece(opts: {
  from: SenderAddress;
  to: Address;
  parcels: Parcel[];
}) {
  const { from, to, parcels } = opts;

  const shipment = {
    address_from: {
      name: from.name,
      email: SHIPPO_LABEL_SENDER_EMAIL,
      phone: from.phone,
      street1: from.street1,
      street2: from.street2,
      city: from.city,
      state: from.state,
      zip: from.zip,
      country: from.country,
    },
    address_to: {
      name: to.name,
      street1: to.street1,
      street2: to.street2,
      city: to.city,
      state: to.state,
      zip: to.zip,
      country: to.country,
    },
    parcels: parcels.map((p) => ({
      weight: String(p.weight.value),
      mass_unit: "g",
      ...(p.length && { length: p.length }),
      ...(p.width && { width: p.width }),
      ...(p.height && { height: p.height }),
      distance_unit: "cm",
    })),
  };

  const testMode = shippoCredentialTestMode();
  const shipmentObj = await shippoRequest<ShippoShipment>("/shipments/", {
    method: "POST",
    body: JSON.stringify({ ...shipment, async: false }),
  }, 20_000);
  const completed = completedShippoShipment(shipmentObj, testMode);
  if (!completed) return { shipmentId: null, rates: [] };
  return { shipmentId: completed.shipmentId, rates: normalizeShippoShipmentRates(completed.rates) };
}
