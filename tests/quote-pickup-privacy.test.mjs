import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const helpers = { zod: { z } };
for (const name of [
  "usStates", "locationDisplay", "shippingQuoteState", "sellerOrderState", "addressFields",
  "requestBody", "privateResponse", "httpStatus", "shippingQuoteProvider", "listingVariants",
]) helpers["@/lib/" + name] = await import("../src/lib/" + name + ".ts");

const listing = {
  id: "piece", sellerId: "maker", seller: {
    userId: "owner", chargesEnabled: true, stripeAccountSupported: true,
    ownerAccountActive: true, acceptingNewOrders: true,
  },
  title: "Box", priceCents: 24000, currency: "usd", priceVersion: 1, listingType: "IN_STOCK",
  status: "ACTIVE", stockQuantity: 5, variantGroups: [], packagedWeightGrams: 200,
  packagedWidthCm: 20, packagedLengthCm: 30, packagedHeightCm: 10,
};

for (const mode of ["cart", "single"]) {
  for (const scenario of ["flat", "carrier down", "disabled", "blocked", "signed out"]) {
    test(`pickup locality stays private for ${mode} when ${scenario}`, async () => {
      const calculated = scenario === "carrier down";
      const seller = {
        shipFromCity: "Originville", shipFromName: "PrivateDemoName",
        shipFromLine1: "100 ExampleOrigin Street", shipFromState: "Texas",
        shipFromCountry: "US", shipFromPostal: "77777", city: "Publicville",
        allowLocalPickup: scenario !== "disabled", shippingFlatRateCents: calculated ? null : 750,
        freeShippingOverCents: null, useCalculatedShipping: calculated,
      };
      const cart = async () => ({ id: "cart", items: [{ id: "i", priceCents: 24000, quantity: 1, listing }] });
      let outage = false;
      const signed = [];
      const { POST } = loadWithStubs("src/app/api/shipping/quote/route.ts", {
        ...helpers,
        "@clerk/nextjs/server": { auth: async () => ({ userId: scenario === "signed out" ? null : "auth" }) },
        "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
        "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
        "@/lib/cartOwnerAccess": { ownerCartForShippingQuote: cart, ownerCartForShippingQuoteById: cart },
        "@/lib/checkoutBlockState": { checkoutPairIsBlocked: async () => scenario === "blocked" },
        "@/lib/sellerTransactionAccess": { sellerListingTransactionSource: async () => listing },
        "@/lib/sellerShippingPrivateAccess": { sellerShippingQuoteState: async () => seller },
        "@/lib/money": { DEFAULT_CURRENCY: "usd" },
        "@/lib/shipping-token": {
          signRate: (fields) => { signed.push(fields); return { token: "signature", expiresAt: 1 }; },
          shippingRateSubjectHash: () => "subject",
        },
        "@/lib/shippo": { shippoRequest: async () => { outage = true; throw new Error("carrier unavailable"); } },
      });
      const response = await POST(new Request("https://example.invalid/api/shipping/quote", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode, listingId: listing.id, sellerId: "maker",
          toCity: "Sampleton", toPostal: "55555", toState: "IL", toCountry: "US" }),
      }));
      assert.equal(response.status, scenario === "signed out" ? 401 : scenario === "blocked" ? 400 : 200);
      assert.match(response.headers.get("cache-control"), /private, no-store/);
      const data = await response.json();
      const pickup = data.rates?.find((rate) => rate.objectId === "pickup");
      assert.equal(Boolean(pickup), response.ok && seller.allowLocalPickup);
      if (pickup) {
        assert.equal(pickup.amountCents, 0);
        assert.equal(pickup.token, "signature");
        assert.ok(signed.some((rate) => rate.objectId === "pickup" && rate.buyerId === "buyer"));
      }
      assert.equal(outage, calculated);
      assert.doesNotMatch(JSON.stringify({ data, signed }), /pickupArea|Originville|Publicville|ExampleOrigin|PrivateDemoName|77777/);
    });
  }
}
