import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { signRate, verifyRate, shippingRateSubjectHash } from "../src/lib/shipping-token.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

process.env.SHIPPING_RATE_SECRET = "quote-test-only";
delete process.env.SHIPPING_RATE_SECRET_PREVIOUS;

const helpers = { zod: { z } };
for (const name of [
  "stockMutationState", "cartPriceReviewState", "usStates", "locationDisplay", "shippingQuoteState", "sellerOrderState", "checkoutAddress", "addressFields",
  "requestBody", "privateResponse", "httpStatus", "checkoutRequest", "shippingQuoteProvider", "listingVariants", "orderItemSnapshot",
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

const unusableText = {
  "prefixed id too long": { object_id: "x".repeat(245) },
  "carrier pickup service": { servicelevel: { name: "Parcel PICKUP Point" } },
  "carrier pickup name": { provider: "Pickup Carrier" },
  "missing id": { object_id: null },
  "invalid id": { object_id: "rate id" },
  "blank service": { servicelevel: { name: "  " } },
  "missing carrier": { provider: null },
  "missing currency": { currency: null },
  "blank currency": { currency: " " },
  "broken service": { service: "bad\ud800", servicelevel: null },
  "empty row": {},
};

for (const mode of ["cart", "single"]) {
  for (const scenario of [
    "duplicate price", "duplicate reversed", "duplicate flat", "duplicate pickup", "duplicate neighbor",
    "duplicate currency", "duplicate excluded", "duplicate identical",
    "oversize", "oversize pickup", "oversize flat", "oversize edge", "weight boundary",
    "filtered with invalid match", "filtered with flat", "filtered with pickup", "filtered with usable match",
    ...Object.keys(unusableText), "invalid amount", "malformed container", "empty rates", "empty pickup", "empty flat", "malformed sibling", "malformed filtered", "malformed only", "malformed pickup",
    "gpc", "counter down", "signing error", "filter only", "carrier fallback", "carrier outage flat", "flat", "carrier down", "carrier rates", "two units", "carrier filtered", "missing amount", "blank origin", "disabled", "blocked", "signed out", "free fallback", "missing height",
    ...(mode === "cart" ? ["mixed weight", "mixed dimension", "mixed pickup", "mixed defaults"] : []),
  ]) {
    test(`pickup locality stays private for ${mode} when ${scenario}`, async () => {
      const mixed = scenario.startsWith("mixed");
      const incomplete = scenario === "missing height" || scenario === "free fallback" || mixed;
      const badText = Object.hasOwn(unusableText, scenario);
      const carrierResponds = badText || scenario.startsWith("duplicate") || scenario.startsWith("filtered with") || scenario === "invalid amount" || scenario.startsWith("malformed")
        || ["weight boundary", "empty rates", "empty pickup", "empty flat", "filter only", "carrier rates", "two units", "carrier filtered", "missing amount"].includes(scenario);
      const calculated = scenario.startsWith("oversize") || ["carrier down", "carrier fallback", "carrier outage flat"].includes(scenario) || carrierResponds || scenario === "blank origin" || incomplete;
      const selected = incomplete ? { ...listing, packagedHeightCm: null }
        : scenario === "oversize edge" ? { ...listing, packagedWidthCm: 1001 }
        : scenario === "weight boundary" ? { ...listing, packagedWeightGrams: 125000, packagedLengthCm: 1000 }
        : scenario.startsWith("oversize") ? { ...listing, packagedWeightGrams: 200000 }
        : listing;
      const seller = {
        shipFromCity: scenario === "blank origin" ? "   " : "Originville", shipFromName: "PrivateDemoName",
        preferredCarriers: scenario.startsWith("filtered with") || ["filter only", "carrier filtered", "malformed filtered"].includes(scenario)
          ? ["FedEx"] : ["malformed sibling", "duplicate excluded"].includes(scenario) ? ["UPS"] : [],
        shipFromLine1: "100 ExampleOrigin Street", shipFromState: "Texas",
        shipFromCountry: scenario === "carrier rates" ? null : "US", shipFromPostal: "77777", city: "Publicville",
        allowLocalPickup: scenario.startsWith("duplicate") ? scenario === "duplicate pickup" : scenario.startsWith("oversize") ? scenario === "oversize pickup" : incomplete ? scenario === "mixed pickup" : !badText && ![
          "filtered with invalid match", "filtered with flat", "filtered with usable match", "invalid amount", "disabled", "signing error", "filter only", "carrier fallback",
          "malformed only", "malformed container", "empty rates",
        ].includes(scenario),
        shippingFlatRateCents: scenario === "free fallback" ? 0 : calculated && !["oversize flat", "empty flat", "carrier outage flat", "filtered with flat", "duplicate flat"].includes(scenario) ? null : 750,
        defaultPkgHeightCm: scenario === "mixed defaults" ? 9 : null,
        freeShippingOverCents: null, useCalculatedShipping: calculated,
      };
      const primary = scenario === "mixed weight" ? { ...listing, packagedWeightGrams: null } : selected;
      const quantity = scenario === "two units" ? 2 : scenario === "weight boundary" ? 4
        : scenario.startsWith("oversize") ? 3 : 1;
      const cart = async () => ({ id: "cart", items: [
        { id: "i", listingId: listing.id, variantKey: "", priceVersion: 1, priceCents: 24000, quantity, listing: primary },
        ...(mixed ? [{ id: "j", listingId: "second", variantKey: "", priceVersion: 1, priceCents: 24000,
          quantity: 1, listing: { ...listing, id: "second" } }] : []),
      ] });
      const parcels = [];
      const outcomes = [];
      const signed = [];
      const { POST } = loadWithStubs("src/app/api/shipping/quote/route.ts", {
        ...helpers,
        "@/lib/quoteReliability": { countQuoteOutcome: (...args) => {
          outcomes.push(args);
          if (scenario === "counter down") throw new Error("measurement unavailable");
        } },
        "@/lib/db": { prisma: { siteConfig: { findUnique: async () => ({ fallbackShippingCents: 975 }) } } },
        "@clerk/nextjs/server": { auth: async () => ({ userId: scenario === "signed out" ? null : "auth" }) },
        "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
        "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
        "@/lib/cartOwnerAccess": { ownerCartForShippingQuote: cart, ownerCartForShippingQuoteById: cart },
        "@/lib/checkoutBlockState": { checkoutPairIsBlocked: async () => scenario === "blocked" },
        "@/lib/sellerTransactionAccess": { sellerListingTransactionSource: async () => selected },
        "@/lib/sellerShippingPrivateAccess": { sellerShippingQuoteState: async () => seller },
        "@/lib/money": { DEFAULT_CURRENCY: "usd" },
        "@/lib/shipping-token": {
          signRate: (fields) => {
            if (scenario === "signing error") throw new Error("signing failed");
            signed.push(fields);
            return signRate(fields);
          },
          shippingRateSubjectHash,
        },
        "@/lib/shippoHttp": await import("../src/lib/shippoHttp.ts"),
        "@/lib/shippo": { shippoCredentialTestMode: () => true, shippoRequest: async (_url, options) => {
          parcels.push(JSON.parse(options.body));
          if (!carrierResponds) throw new Error("carrier unavailable");
          const shipment = { status: "SUCCESS", object_id: "shipment", test: true };
          if (scenario === "malformed container") return { ...shipment, rates: {} };
          if (["empty rates", "empty pickup", "empty flat"].includes(scenario)) return { ...shipment, rates: [] };
          const rate = {
            amount: scenario === "missing amount" ? null : "8.75", currency: "USD", provider: "UPS", servicelevel: { name: "Ground" },
            object_id: "synthetic", test: true, shipment: "shipment", messages: ["Originville"], address_from: seller,
          };
          if (scenario.startsWith("duplicate")) {
            const other = {
              "duplicate currency": { ...rate, currency: "CAD" },
              "duplicate excluded": { ...rate, provider: "FedEx" },
              "duplicate identical": { ...rate, currency: "usd", amount: "8.750" },
            }[scenario] ?? { ...rate, amount: "27.00" };
            const rates = [rate, other];
            if (scenario === "duplicate reversed") rates.reverse();
            if (scenario === "duplicate neighbor") rates.push(rate, { ...rate, object_id: "independent" });
            return { ...shipment, rates };
          }
          if (scenario === "two units") {
            return { ...shipment, rates: [
              ...Array.from({ length: 12 }, (_, n) => ({ ...rate, object_id: `premium${n}`, amount: "270.00" })),
              { ...rate, object_id: "economy", amount: "122.00" },
            ] };
          }
          if (scenario.startsWith("filtered with")) {
            const preferred = { ...rate, provider: "FedEx", object_id: "preferred", amount: null };
            const rates = [rate, preferred];
            if (scenario === "filtered with usable match") {
              rates.push({ ...preferred, object_id: "allowed", amount: "9.50" });
            }
            return { ...shipment, rates };
          }
          if (badText) return { ...shipment, rates: [scenario === "empty row" ? {} : { ...rate, ...unusableText[scenario] }] };
          if (scenario === "invalid amount") return { ...shipment, rates: [{ ...rate, amount: null }] };
          if (scenario.startsWith("malformed")) {
            const invalid = [null, { ...rate, provider: {} }, { ...rate, object_id: 3 },
              { ...rate, servicelevel: { name: "   " } },
              { ...rate, object_id: "bad", currency: ["USD"] }];
            if (scenario === "malformed sibling" || scenario === "malformed filtered") {
              invalid.push({ ...rate, object_id: "x".repeat(245) },
                { ...rate, object_id: "nearby", servicelevel: { name: "Shop Pickup" } }, rate);
            }
            return { ...shipment, rates: invalid };
          }
          return { ...shipment, rates: [rate] };
        } },
      });
      const response = await POST(new Request("https://example.invalid/api/shipping/quote", {
        method: "POST", headers: { "content-type": "application/json", ...(scenario === "gpc" ? { "Sec-GPC": "1" } : {}) },
        body: JSON.stringify({ mode, ...(mode === "single" ? { quantity } : {}), listingId: listing.id, sellerId: "maker",
          toCity: "Sampleton", toPostal: "55555", toState: "IL", toCountry: "US" }),
      }));
      assert.equal(response.status, scenario === "signed out" ? 401 : scenario === "blocked" ? 400 : 200);
      assert.match(response.headers.get("cache-control"), /private, no-store/);
      const data = await response.json();
      const expected = {
        "duplicate price": "invalid", "duplicate reversed": "invalid", "duplicate flat": "invalid",
        "duplicate currency": "invalid", "duplicate excluded": "invalid", "duplicate pickup": "pickup",
        "duplicate neighbor": "carrier", "duplicate identical": "carrier",
        oversize: "packageLimit", "oversize edge": "packageLimit", "oversize flat": "seller", "weight boundary": "carrier",
        "carrier rates": "carrier", "two units": "carrier", "malformed sibling": "carrier", "mixed defaults": "fallback",
        "counter down": "seller", "free fallback": "seller", "empty flat": "seller", "carrier outage flat": "seller", flat: "seller", disabled: "seller",
        "invalid amount": "invalid", "empty rates": "fallback", "carrier fallback": "fallback",
        "missing height": "setup", "mixed weight": "setup", "mixed dimension": "setup",
        "malformed container": "invalid", "malformed only": "invalid",
        "filtered with invalid match": "filtered", "filtered with flat": "filtered", "filtered with pickup": "pickup", "filtered with usable match": "carrier",
        "filter only": "filtered", "signing error": "error",
      }[scenario] ?? (badText ? "invalid" : "pickup");
      if (scenario.startsWith("duplicate")) {
        const ids = {
          "duplicate pickup": ["pickup"],
          "duplicate neighbor": ["quote-only:independent"],
          "duplicate identical": ["quote-only:synthetic"],
        }[scenario] ?? [];
        assert.deepEqual(data.rates.map(rate => rate.objectId), ids);
        assert.deepEqual(signed.map(rate => rate.objectId), ids);
        if (!ids.length) assert.match(data.error, /try again/i);
        else assert.ok(verifyRate(signed[0], data.rates[0].token, data.rates[0].expiresAt).ok);
      }
      if (scenario === "filtered with invalid match" || scenario === "filtered with flat") {
        assert.deepEqual(signed.map(rate => [rate.objectId, rate.amountCents]), []);
        assert.deepEqual(data.rates, []);
        assert.match(data.error, /carrier preferences/i);
      }
      if (scenario === "filtered with usable match") {
        assert.deepEqual(signed.map(rate => [rate.objectId, rate.amountCents]), [["quote-only:allowed", 950]]);
        assert.deepEqual(data.rates.map(rate => rate.objectId), ["quote-only:allowed"]);
      }
      if (badText) assert.deepEqual(signed.map(rate => [rate.objectId, rate.amountCents]), []);
      assert.deepEqual(outcomes, response.ok && scenario !== "gpc" ? [[expected]] : []);
      if (scenario === "counter down") {
        assert.ok(data.rates.some(rate => rate.objectId === "quote-only:seller-flat" && rate.amountCents === 750));
      }
      if (scenario === "signing error" || scenario === "filter only") {
        assert.deepEqual(data.rates, []);
        assert.equal(signed.length, 0);
      }
      const pickup = data.rates?.find((rate) => rate.objectId === "pickup");
      assert.equal(Boolean(pickup), response.ok && seller.allowLocalPickup);
      if (pickup) {
        assert.equal(pickup.amountCents, 0);
        const fields = signed.find(rate => rate.objectId === "pickup");
        assert.ok(verifyRate(fields, pickup.token, pickup.expiresAt).ok);
        assert.ok(signed.some((rate) => rate.objectId === "pickup" && rate.buyerId === "buyer"));
      }
      const expectsParcel = carrierResponds ||
        ["carrier down", "carrier fallback", "carrier outage flat", "mixed defaults"].includes(scenario);
      assert.equal(parcels.length, expectsParcel ? 1 : 0, "only request a rate for a complete parcel");
      if (expectsParcel) {
        assert.equal(parcels[0].address_from.city, "Originville");
        assert.equal(parcels[0].address_from.country, "US");
        assert.equal(parcels[0].address_to.street1, "Rate quote only");
        assert.equal(parcels[0].parcels[0].weight, mixed ? 400 : quantity * selected.packagedWeightGrams);
      }
      if (["empty rates", "mixed defaults", "carrier fallback"].includes(scenario)) {
        assert.deepEqual(signed.map(rate => [rate.objectId, rate.amountCents]), [["fallback", 975]]);
      }
      if (badText || scenario === "invalid amount" || scenario === "malformed only" || scenario === "malformed container") {
        assert.deepEqual(data.rates, []);
        assert.match(data.error, /try again/i);
        assert.equal(signed.length, 0);
      }
      if (scenario === "two units") {
        const shipping = data.rates.filter(rate => rate.objectId !== "pickup");
        assert.equal(shipping.length, 12);
        const chosen = helpers["@/lib/shippingQuoteState"].preferredAutomaticShippingRate(data.rates);
        assert.equal(chosen.objectId, "quote-only:economy");
        assert.equal(chosen.amountCents, 12200);
        assert.ok(verifyRate(signed[0], chosen.token, chosen.expiresAt).ok);
        assert.equal(signed.some(rate => rate.objectId === "quote-only:premium11"), false);
      }
      if (scenario === "carrier rates" || scenario === "malformed sibling") {
        assert.deepEqual(signed.map(rate => rate.objectId), ["quote-only:synthetic", "pickup"]);
        assert.equal(signed[0].amountCents, 875);
        assert.equal(signed[0].buyerId, "buyer");
        assert.equal(signed[0].currency, "usd");
        assert.equal(signed[0].contextId, mode === "cart" ? "maker" : listing.id);
        assert.deepEqual(data.rates.map(rate => rate.objectId), ["pickup", "quote-only:synthetic"]);
        assert.equal(data.rates[1].amountCents, 875);
        const { token, expiresAt, subjectHash } = data.rates[1];
        assert.ok(verifyRate({ ...signed[0], subjectHash }, token, expiresAt).ok);
        assert.equal(verifyRate({ ...signed[0], amountCents: 0 }, token, expiresAt).ok, false);
        assert.equal(data.pickupOnly, undefined);
      }
      if (["filtered with pickup", "carrier filtered", "malformed filtered", "malformed pickup", "blank origin", "missing amount"].includes(scenario)) {
        assert.deepEqual(data.rates.map(rate => rate.objectId), ["pickup"]);
        assert.equal(data.pickupOnly, true);
        assert.deepEqual(signed.map(rate => rate.objectId), ["pickup"]);
      }
      if (["carrier down", "empty pickup"].includes(scenario)) {
        assert.equal(data.pickupOnly, true);
        assert.match(data.warning, /pick up the order in person/);
        assert.deepEqual(signed.map(rate => rate.objectId), ["pickup"]);
      }
      if (["carrier outage flat", "empty flat"].includes(scenario)) {
        assert.equal(data.pickupOnly, undefined);
        assert.deepEqual(signed.map(rate => [rate.objectId, rate.amountCents]),
          [["quote-only:seller-flat", 750], ["pickup", 0]]);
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
      if (scenario === "oversize" || scenario === "oversize edge") {
        assert.deepEqual(data.rates, []);
        assert.match(data.error, /single shipping label/i);
        assert.equal(data.code, "EDIT_ORDER");
        assert.equal(/reduce|fewer/i.test(data.error), scenario === "oversize");
        assert.equal(signed.length, 0);
      }
      if (scenario === "oversize flat") assert.deepEqual(data.rates.map(rate => rate.amountCents), [750]);
      if (scenario === "mixed pickup" || scenario === "oversize pickup") assert.equal(data.pickupOnly, true);
      assert.doesNotMatch(JSON.stringify({ data, signed }), /pickupArea|Originville|Publicville|ExampleOrigin|PrivateDemoName|77777/);
    });
  }
}
