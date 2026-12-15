import { z } from "zod";
import * as shippingToken from "../../src/lib/shipping-token.ts";
import * as shippoHttp from "../../src/lib/shippoHttp.ts";
import { loadWithStubs } from "./load-with-stubs.mjs";

export const modules = { zod: { z } };
for (const name of [
  "unitShipping", "usStates", "checkoutAddressSchema", "shippingQuoteState", "sellerOrderState", "checkoutAddress", "addressFields", "requestBody",
  "privateResponse", "httpStatus", "checkoutRequest", "shippingQuoteProvider", "listingVariants", "orderItemSnapshot",
  "stockMutationState", "cartPriceReviewState",
]) modules["@/lib/" + name] = await import("../../src/lib/" + name + ".ts");

export async function quote(items, request = {}, plan = {}) {
  const calls = [];
  const outcomes = [];
  const cart = async () => ({ id: "cart", items });
  const { POST } = loadWithStubs("src/app/api/shipping/quote/route.ts", {
    ...modules,
    "@/lib/quoteReliability": { countQuoteOutcome: (...args) => outcomes.push(args) },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: plan.buyerId ?? "buyer" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/cartOwnerAccess": { ownerCartForShippingQuote: cart, ownerCartForShippingQuoteById: cart },
    "@/lib/sellerTransactionAccess": { sellerListingTransactionSource: async () => items[0].listing },
    "@/lib/checkoutBlockState": { checkoutPairIsBlocked: async () => false },
    "@/lib/sellerShippingPrivateAccess": { sellerShippingQuoteState: async () => {
      calls.push("private");
      return { shipFromLine1: "1 Example", shipFromCity: "Sample", shipFromState: "TX",
        shipFromPostal: "77777", shipFromCountry: "US", useCalculatedShipping: true, ...plan.seller };
    } },
    "@/lib/db": { prisma: { siteConfig: { findUnique: async () => ({ fallbackShippingCents: 975 }) } } },
    "@/lib/money": { DEFAULT_CURRENCY: "usd" },
    "@/lib/shipping-token": plan.token ?? shippingToken,
    "@/lib/shippoHttp": shippoHttp,
    "@/lib/shippo": { shippoCredentialTestMode: () => {
      if (plan.invalidMode) throw new Error("Unrecognized carrier mode");
      return plan.testMode ?? true;
    }, shippoRequest: async (_path, options) => {
      const payload = JSON.parse(options.body);
      calls.push(payload.parcels);
      const parcel = payload.parcels[0];
      if (plan.response) return plan.response(parcel);
      const ground = { object_id: "ground", amount: "61.00", currency: "USD", provider: "UPS", service: "Ground" };
      const air = { ...ground, object_id: "air", amount: "270.00", service: "Air" };
      // Synthetic service cutoff, not a claim about any carrier's tariff.
      const reply = plan.lookup ? await plan.lookup(parcel) : { rates: parcel.weight > 9000 ? [air] : [air, ground] };
      if (!Array.isArray(reply?.rates)) return reply;
      const object_id = "shipment-" + Object.values(parcel).join("-");
      return { status: "SUCCESS", test: true, object_id, rates: reply.rates.map(rate =>
        rate && { test: true, shipment: object_id, ...rate }) };
    } },
  });
  const response = await POST(new Request("https://example.test/api/shipping/quote", {
    method: "POST", headers: { "content-type": "application/json", ...plan.headers },
    body: JSON.stringify({ mode: "cart", sellerId: "seller", toCity: "Austin", toState: "TX",
      toPostal: "78701", toCountry: "US", ...request }),
  }));
  return { status: response.status, calls, outcomes, ...await response.json() };
}
