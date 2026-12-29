import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";
import * as payoutLimit from "../src/lib/labelPayoutLimit.ts";
import * as money from "../src/lib/money.ts";
import { paymentsAndPostageModesMatch } from "../src/lib/providerMode.ts";
import * as shippoRateEvidence from "../src/lib/shippoRateEvidence.ts";
import { isShippoObjectId, safeProviderShippingCents } from "../src/lib/shippingQuoteState.ts";

const require = createRequire(import.meta.url);
const path = "src/app/api/orders/[id]/label/route.ts";

const address = {
  name: "A", street1: "1 Main", street2: null, city: "Austin", state: "TX", zip: "78701", country: "US",
};

function fixture({ blocked = [], preflight = "ready", stored = false, claim, carrier, record, quote, transferId, transfer, modesMatch = true } = {}) {
  const spent = [];
  const state = { quotes: 0, claims: 0, preflights: 0, payoutReads: 0, alerts: [], records: [], selected: [], offers: [], transactions: [] };
  const purchaseLimiter = { name: "purchase" };
  const requestLimiter = { name: "request" };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    zod: require("zod"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "maker" }), isAccountAccessError: () => false },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/requestBody": {
      readOptionalBoundedJson: (req) => req.json(),
      isRequestBodyTooLargeError: () => false,
      isInvalidJsonBodyError: () => false,
    },
    "@/lib/ratelimit": {
      labelDownloadRatelimit: {},
      labelPurchaseRatelimit: purchaseLimiter,
      labelRequestRatelimit: requestLimiter,
      safeRateLimit: async (limiter) => {
        spent.push(limiter.name);
        return { success: !blocked.includes(limiter.name), reset: 0 };
      },
      rateLimitResponse: (_reset, message) => Response.json({ error: message }, { status: 429 }),
    },
    "@/lib/orderLabelFinalization": {
      finalizeSellerLabelProviderResult: async input => {
        state.records.push(input);
        return record ?? { outcome: "ambiguous", orderId: "order", claimId: "claim", claimGeneration: 1 };
      },
    },
    "@/lib/orderLabelAuthority": {
      sellerLabelPreflight: async () => (state.preflights += 1, preflight !== "ready"
        ? { outcome: "conflict", reason: preflight === "conflict" ? "active_case" : preflight }
        : {
        outcome: "ready", currency: "usd", storedRateUsable: stored, stripeTransferId: transferId,
        storedRateObjectId: stored ? "express1" : null, storedRateAmountCents: 900,
        packageWeightGrams: 500, packageLengthCm: 10, packageWidthCm: 10, packageHeightCm: 10,
        shipFrom: { ...address, phone: "5125550100" }, shipTo: address,
      }),
      replaceSellerLabelQuote: async ({ rates }) => {
        state.offers.push(...rates);
        return { outcome: "stored" };
      },
      claimSellerLabelPurchase: async ({ rateObjectId }) => {
        state.selected.push(rateObjectId);
        state.claims += 1;
        if (stored && rateObjectId === null) {
          return { outcome: "claimed", claimId: "second", claimGeneration: 2, rateObjectId: "express1", amountCents: 900, currency: "usd" };
        }
        return claim ?? { outcome: "conflict", reason: "rate_expired" };
      },
      isValidProviderLabelUrl: () => true,
    },
    "@/lib/shippo": {
      shippoRatesMultiPiece: async () => {
        state.quotes += 1;
        return quote ?? {
          shipmentId: "shipment",
          rates: [{ objectId: "rate", amount: 900, currency: "USD", provider: "USPS", servicelevel_name: "Ground" }],
        };
      },
      classifyShippoTransactionStatus: status => status === "SUCCESS" ? "SUCCESS" : status === "ERROR" ? "REJECTED" : "AMBIGUOUS",
      normalizeShippoRateCurrency: (value) => value.toLowerCase(),
      shippoCredentialTestMode: () => true,
      shippoRequest: async (path, options) => {
        if (path === "/transactions/") {
          const { rate } = JSON.parse(options.body);
          state.transactions.push(rate);
          if (rate === "express1") {
            return {
              status: "ERROR", test: true, object_id: "old", metadata: "second",
              rate: { object_id: rate, amount: "12.00", currency: "USD" },
            };
          }
        }
        return carrier;
      },
    },
    "@sentry/nextjs": { captureException: () => {}, captureMessage: message => state.alerts.push(message) },
    "@/lib/providerMode": { paymentsAndPostageModesMatch: () => modesMatch },
    "@/lib/labelPayoutLimit": payoutLimit, "@/lib/money": money,
    "@/lib/stripe": { stripe: { transfers: { retrieve: async id => {
      state.payoutReads += 1;
      if (transfer instanceof Error) throw transfer;
      return { id, amount: 1000, amount_reversed: 0, currency: "usd", ...transfer };
    } } } },
    "@/lib/serverErrorLogger": { logServerError: () => {} },
    "@/lib/shippoRateEvidence": shippoRateEvidence,
    "@/lib/shippingQuoteState": {
      isShippoObjectId, safeProviderShippingCents,
      isPickupRateObjectId: () => false,
      isQuoteOnlyRateObjectId: () => false,
      MAX_PROVIDER_SHIPPING_CENTS: 500_000,
    },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Response, console,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  const post = (body) => exports.POST(
    new Request("https://example.test/api/orders/order/label", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "order" }) },
  );
  return { spent, state, post };
}

test("getting label rates does not use up the label purchase limit", async () => {
  const subject = fixture();
  const response = await subject.post({});
  assert.equal(response.status, 202);
  assert.equal(subject.state.quotes, 1);
  assert.deepEqual(subject.spent, ["request"]);
});

test("no usable rates are reported for this order before any purchase claim", async () => {
  const rate = { objectId: "rate", amount: 900, currency: "USD", provider: "USPS" };
  for (const quote of [
    { shipmentId: "shipment", rates: [] },
    { shipmentId: "shipment", rates: [{ ...rate, currency: "CAD" }] },
    { shipmentId: null, rates: [rate] },
  ]) {
    const subject = fixture({ quote });
    const response = await subject.post({});
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), {
      code: "LABEL_RATES_UNAVAILABLE", orderId: "order", error: "No current shipping label rates are available.",
    });
    assert.deepEqual(subject.spent, ["request"]);
    assert.equal(subject.state.claims, 0);
  }
});

test("payments and postage must both be real or both be test", () => {
  const match = (STRIPE_SECRET_KEY, SHIPPO_API_KEY) => paymentsAndPostageModesMatch({ STRIPE_SECRET_KEY, SHIPPO_API_KEY });
  for (const kind of ["sk", "rk"]) {
    assert.equal(match(kind + "_test_x", "shippo_test_x"), true);
    assert.equal(match(kind + "_live_x", "shippo_live_x"), true);
    assert.equal(match(kind + "_live_x", "shippo_test_x"), false);
    assert.equal(match(kind + "_test_x", "shippo_live_x"), false);
  }
  for (const keys of [[undefined, "shippo_test_x"], ["sk_test_x", undefined], ["pk_test_x", "shippo_test_x"], ["sk_test_x", "test"]]) {
    assert.throws(() => match(...keys), /does not declare/);
  }
});

test("no rates and no label while payments and postage are in different modes", async () => {
  for (const body of [{}, { rateObjectId: "rate" }]) {
    const subject = fixture({ modesMatch: false });
    const response = await subject.post(body);
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /Labels are paused.*No label was bought/);
    assert.deepEqual([subject.state.quotes, subject.state.claims, subject.state.alerts.length], [0, 0, 1]);
  }
});

const services = (...amounts) => ({ shipmentId: "shipment", rates: amounts.map(amount =>
  ({ objectId: "rate" + amount, amount, currency: "USD", provider: "USPS", servicelevel_name: "Service " + amount })) });

test("only labels the order's payout can cover are offered or saved", async () => {
  // $10.00 payout with $1.00 already taken. The dearer ones would crowd out the cheap one.
  const subject = fixture({ transferId: "tr_1", transfer: { amount_reversed: 100 }, quote: services(900, 901, 2000) });
  const response = await subject.post({});
  assert.equal(response.status, 202);
  assert.deepEqual((await response.json()).rates.map(rate => rate.objectId), ["rate900"]);
  assert.deepEqual(subject.state.offers.map(rate => rate.objectId), ["rate900"]);
});

test("when no label fits the payout, the maker sees both amounts and nothing is saved", async () => {
  const subject = fixture({ transferId: "tr_1", quote: services(1450, 1001) });
  const response = await subject.post({});
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /cheapest label costs \$10\.01, but this order’s payout has \$10\.00 left.*tracking number/);
  assert.deepEqual(subject.state.offers, []);
  // An empty carrier reply is still reported as that, not as a money problem.
  assert.equal((await fixture({ transferId: "tr_1", quote: { shipmentId: "shipment", rates: [] } }).post({})).status, 502);
});

test("an order with no payout in this Stripe account never asks for rates", async () => {
  const missing = Object.assign(new Error("No such transfer"), { code: "resource_missing" });
  for (const options of [{ transferId: null }, { transferId: "tr_test", transfer: missing }, { transferId: "tr_1", transfer: { amount_reversed: 1000 } }]) {
    const subject = fixture(options);
    const response = await subject.post({});
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /no payout left.*Buy postage elsewhere/);
    assert.equal(subject.state.quotes, 0);
  }
});

test("a Stripe outage or a mismatched payout stops the quote instead of guessing", async () => {
  for (const transfer of [new Error("timeout"), { id: "tr_2" }, { currency: "cad" }, { amount_reversed: 1001 }, { amount: NaN }]) {
    const subject = fixture({ transferId: "tr_1", transfer });
    assert.equal((await subject.post({})).status, 500);
    assert.equal(subject.state.quotes, 0);
  }
});

test("labels work as before until the database names the payout", async () => {
  const subject = fixture({ quote: services(900, 99_000) });
  assert.equal((await subject.post({})).status, 202);
  assert.deepEqual([subject.state.payoutReads, subject.state.offers.length], [0, 2]);
});

test("buying a chosen rate spends one purchase token", async () => {
  const subject = fixture();
  await subject.post({ rateObjectId: "rate" });
  assert.equal(subject.state.claims, 1);
  assert.deepEqual(subject.spent, ["request", "purchase"]);
});

test("a request the first check refuses is still rate limited", async () => {
  const subject = fixture({ preflight: "conflict" });
  const response = await subject.post({ rateObjectId: "rate" });
  assert.equal(response.status, 409);
  assert.deepEqual(subject.spent, ["request"]);
  const limited = fixture({ blocked: ["request"] });
  assert.equal((await limited.post({ rateObjectId: "rate" })).status, 429);
  assert.equal(limited.state.preflights, 0);
});

test("a maker over the purchase limit cannot start a purchase", async () => {
  const subject = fixture({ blocked: ["purchase"] });
  const response = await subject.post({ rateObjectId: "rate" });
  assert.equal(response.status, 429);
  assert.equal(subject.state.claims, 0);
});

test("a maker over the request limit makes no Shippo rate call", async () => {
  const subject = fixture({ blocked: ["request"] });
  const response = await subject.post({});
  assert.equal(response.status, 429);
  assert.equal(subject.state.quotes, 0);
});

for (const [name, fields, expected] of [
  ["a different amount", { amount: "9.01" }, "AMBIGUOUS"],
  ["a different currency", { currency: "CAD" }, "AMBIGUOUS"],
  ["a different mode", { test: false }, "AMBIGUOUS"],
  ["only the matching rate ID", {}, "REJECTED"],
  ["matching evidence", { test: true, amount: "9.00", currency: "USD", provider: "UPS" }, "REJECTED"],
]) {
  test("carrier rejection with " + name + " records " + expected, async () => {
    const claim = {
      outcome: "claimed", orderId: "order", claimId: "claim", claimGeneration: 1,
      rateObjectId: "rate", amountCents: 900, currency: "usd",
    };
    const carrier = {
      status: "ERROR", test: true, metadata: claim.claimId, object_id: "transaction",
      rate: { object_id: claim.rateObjectId, ...fields }, label_url: null, tracking_number: null,
    };
    const subject = fixture({ claim, carrier });
    const reply = await subject.post({ rateObjectId: "rate" });
    assert.equal(reply.status, 502);
    assert.equal(subject.state.claims, 1);
    assert.deepEqual(subject.state.records.map(row => row.outcome), [expected]);
    assert.match((await reply.json()).error, /unclear.*reconcile/);
  });
}

test("only a committed claim release invites another carrier-label attempt", async () => {
  const claim = {
    outcome: "claimed",
    orderId: "order",
    claimId: "claim",
    claimGeneration: 1,
    rateObjectId: "rate",
    amountCents: 900,
    currency: "usd",
  };
  const carrier = {
    status: "ERROR",
    test: true,
    metadata: claim.claimId,
    object_id: "transaction",
    rate: claim.rateObjectId,
    label_url: null,
    tracking_number: null,
  };
  const released = fixture({ claim, carrier, record: { outcome: "released", orderId: "order" } });
  const releasedResponse = await released.post({ rateObjectId: "rate" });
  assert.equal(releasedResponse.status, 502);
  assert.match((await releasedResponse.json()).error, /declined.*fresh rates/);
  assert.equal(released.state.records[0].outcome, "REJECTED");

  const held = fixture({
    claim,
    carrier,
    record: { outcome: "conflict", reason: "stale_claim" },
  });
  const heldResponse = await held.post({ rateObjectId: "rate" });
  assert.equal(heldResponse.status, 502);
  assert.match((await heldResponse.json()).error, /unclear.*reconcile/);
  assert.equal(held.state.records[0].outcome, "REJECTED");
});

test("a retained label rate never buys postage before a fresh selection", async () => {
  // A released rate can outlive its claim alongside the checkout price.
  const subject = fixture({
    stored: true,
    quote: { shipmentId: "new", rates: [{ objectId: "ground2", amount: 815, currency: "USD", provider: "UPS" }] },
    claim: { outcome: "claimed", claimId: "second", claimGeneration: 2, rateObjectId: "ground2", amountCents: 815, currency: "usd" },
    carrier: {
      status: "SUCCESS", test: true, metadata: "second", object_id: "tx", label_url: "https://example.test/label",
      rate: { object_id: "ground2", amount: "8.15", currency: "USD", provider: "UPS" },
    },
    record: { outcome: "recorded", orderId: "order" },
  });
  const quote = await subject.post({});
  assert.deepEqual(subject.state.transactions, []);
  assert.equal(quote.status, 202);
  const { requiresRateSelection, rates } = await quote.json();
  assert.equal(requiresRateSelection, true);
  assert.deepEqual(rates, subject.state.offers.map(row => ({ ...row })));
  assert.deepEqual(rates.map(row => [row.objectId, row.amountCents]), [["ground2", 815]]);
  assert.deepEqual(subject.state.selected, []);
  assert.deepEqual(subject.spent, ["request"]);
  const bought = await subject.post({ rateObjectId: rates[0].objectId });
  assert.equal(bought.status, 200);
  assert.equal((await bought.json()).order.labelStatus, "PURCHASED");
  assert.equal(subject.state.quotes, 1);
  assert.deepEqual(subject.state.selected, ["ground2"]);
  assert.deepEqual(subject.state.transactions, ["ground2"]);
  assert.deepEqual(subject.state.records.map(r => [r.outcome, r.amountCents]), [["SUCCESS", 815]]);
  assert.deepEqual(subject.spent, ["request", "request", "purchase"]);
});

test("no new rate, an expired explicit choice and an active claim never buy the stored rate", async () => {
  const empty = fixture({ stored: true, quote: { shipmentId: "new", rates: [] } });
  const failed = await empty.post({ rateObjectId: null });
  assert.equal(empty.state.claims, 0);
  assert.equal(failed.status, 502);
  assert.equal((await failed.json()).code, "LABEL_RATES_UNAVAILABLE");
  const stale = fixture({ stored: true });
  assert.equal((await stale.post({ rateObjectId: "expired" })).status, 409);
  assert.deepEqual(stale.state.selected, ["expired"]);
  const held = fixture({ stored: true, preflight: "label_claim_active" });
  assert.equal((await held.post({})).status, 409);
  assert.equal(held.state.quotes, 0);
  assert.equal(held.state.claims, 0);
  for (const subject of [empty, stale, held]) assert.deepEqual(subject.state.transactions, []);
});
