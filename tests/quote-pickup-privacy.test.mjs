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
  for (const scenario of [
    "flat", "carrier down", "carrier rates", "carrier filtered", "missing amount", "blank origin", "disabled", "blocked", "signed out", "free fallback", "missing height",
    ...(mode === "cart" ? ["mixed weight", "mixed dimension", "mixed pickup", "mixed defaults"] : []),
  ]) {
    test(`pickup locality stays private for ${mode} when ${scenario}`, async () => {
      const mixed = scenario.startsWith("mixed");
      const incomplete = scenario === "missing height" || scenario === "free fallback" || mixed;
      const carrierResponds = ["carrier rates", "carrier filtered", "missing amount"].includes(scenario);
      const calculated = scenario === "carrier down" || carrierResponds || scenario === "blank origin" || incomplete;
      const selected = incomplete ? { ...listing, packagedHeightCm: null } : listing;
      const seller = {
        shipFromCity: scenario === "blank origin" ? "   " : "Originville", shipFromName: "PrivateDemoName",
        preferredCarriers: scenario === "carrier filtered" ? ["FedEx"] : [],
        shipFromLine1: "100 ExampleOrigin Street", shipFromState: "Texas",
        shipFromCountry: "US", shipFromPostal: "77777", city: "Publicville",
        allowLocalPickup: incomplete ? scenario === "mixed pickup" : scenario !== "disabled",
        shippingFlatRateCents: scenario === "free fallback" ? 0 : calculated ? null : 750,
        defaultPkgHeightCm: scenario === "mixed defaults" ? 9 : null,
        freeShippingOverCents: null, useCalculatedShipping: calculated,
      };
      const primary = scenario === "mixed weight" ? { ...listing, packagedWeightGrams: null } : selected;
      const cart = async () => ({ id: "cart", items: [
        { id: "i", priceCents: 24000, quantity: 1, listing: primary },
        ...(mixed ? [{ id: "j", priceCents: 24000, quantity: 1, listing: { ...listing, id: "second" } }] : []),
      ] });
      const parcels = [];
      const signed = [];
      const { POST } = loadWithStubs("src/app/api/shipping/quote/route.ts", {
        ...helpers,
        "@clerk/nextjs/server": { auth: async () => ({ userId: scenario === "signed out" ? null : "auth" }) },
        "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
        "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
        "@/lib/cartOwnerAccess": { ownerCartForShippingQuote: cart, ownerCartForShippingQuoteById: cart },
        "@/lib/checkoutBlockState": { checkoutPairIsBlocked: async () => scenario === "blocked" },
        "@/lib/sellerTransactionAccess": { sellerListingTransactionSource: async () => selected },
        "@/lib/sellerShippingPrivateAccess": { sellerShippingQuoteState: async () => seller },
        "@/lib/money": { DEFAULT_CURRENCY: "usd" },
        "@/lib/shipping-token": {
          signRate: (fields) => { signed.push(fields); return { token: "signature", expiresAt: 1 }; },
          shippingRateSubjectHash: () => "subject",
        },
        "@/lib/shippo": { shippoRequest: async (_url, options) => {
          parcels.push(JSON.parse(options.body));
          if (!carrierResponds) throw new Error("carrier unavailable");
          return { rates: [{
            amount: scenario === "missing amount" ? null : "8.75", currency: "USD", provider: "UPS", servicelevel: { name: "Ground" },
            object_id: "synthetic", messages: ["Originville"], address_from: seller,
          }] };
        } },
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
      const expectsParcel = carrierResponds || scenario === "carrier down" || scenario === "mixed defaults";
      assert.equal(parcels.length, expectsParcel ? 1 : 0, "only request a rate for a complete parcel");
      if (expectsParcel) {
        assert.equal(parcels[0].address_from.city, "Originville");
        assert.equal(parcels[0].address_to.street1, "Rate quote only");
        assert.equal(parcels[0].parcels[0].weight, mixed ? 400 : 200);
      }
      if (scenario === "carrier rates") {
        assert.deepEqual(data.rates.map(rate => rate.objectId), ["pickup", "quote-only:synthetic"]);
        assert.equal(data.rates[1].amountCents, 875);
        assert.equal(data.rates[1].token, "signature");
        assert.equal(data.pickupOnly, undefined);
      }
      if (["carrier filtered", "blank origin", "missing amount"].includes(scenario)) {
        assert.deepEqual(data.rates.map(rate => rate.objectId), ["pickup"]);
        assert.equal(data.pickupOnly, true);
        assert.deepEqual(signed.map(rate => rate.objectId), ["pickup"]);
      }
      if (scenario === "free fallback") {
        assert.deepEqual(data.rates.map((rate) => rate.amountCents), [0]);
        assert.equal(signed[0]?.objectId, "quote-only:seller-flat");
      }
      if (["missing height", "mixed weight", "mixed dimension"].includes(scenario)) {
        assert.deepEqual(data.rates, []);
        assert.match(data.error, /contact the maker/i);
        assert.doesNotMatch(data.error, /your address/i);
        assert.equal(signed.length, 0);
      }
      if (scenario === "mixed pickup") assert.equal(data.pickupOnly, true);
      assert.doesNotMatch(JSON.stringify({ data, signed }), /pickupArea|Originville|Publicville|ExampleOrigin|PrivateDemoName|77777/);
    });
  }
}
