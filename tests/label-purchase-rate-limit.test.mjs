import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";
import { settleLabelClawback } from "../src/lib/labelClawbackProvider.ts";
import * as shippoRateEvidence from "../src/lib/shippoRateEvidence.ts";
import { isShippoObjectId, safeProviderShippingCents } from "../src/lib/shippingQuoteState.ts";

const require = createRequire(import.meta.url);
const path = "src/app/api/orders/[id]/label/route.ts";

const address = {
  name: "A", street1: "1 Main", street2: null, city: "Austin", state: "TX", zip: "78701", country: "US",
};

function fixture({ blocked = [], preflight = "ready", stored = false, claim, carrier, record, quote, createReversal, finalizeLabelClawback, credentialMode = () => true } = {}) {
  const spent = [];
  const state = { reports: [], quotes: 0, claims: 0, preflights: 0, records: [], selected: [], offers: [], transactions: [] };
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
    "@sentry/nextjs": {
      captureException: (error, context) => state.reports.push([error.message, context.tags.source]),
    },
    "@/lib/labelClawbackProvider": { settleLabelClawback },
    "@/lib/stripe": { stripe: { transfers: { createReversal } } },
    "@/lib/orderLabelAuthority": {
      finalizeLabelClawback,
      sellerLabelPreflight: async () => (state.preflights += 1, preflight !== "ready"
        ? { outcome: "conflict", reason: preflight === "conflict" ? "active_case" : preflight }
        : {
        outcome: "ready", currency: "usd", storedRateUsable: stored,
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
      shippoCredentialTestMode: credentialMode,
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

test("a receipt-based label request cannot replace rates or purchase through the older handler", async () => {
  const review = {
    quoteId: "order-label-quote:00000000-0000-4000-8000-000000000012",
    rate: { objectId: "rate", amountCents: 900, currency: "usd", label: "USPS Ground",
      carrier: "USPS", service: "Ground", estDays: null },
  };
  for (const body of [{ requestRates: true }, { review }, { review, rateObjectId: "rate" },
    { requestRates: true, rateObjectId: "rate" }]) {
    const { post, state, spent } = fixture({ stored: true });
    const response = await post(body);
    assert.equal(response.status, 400);
    assert.deepEqual(spent, ["request"]);
    assert.deepEqual([state.preflights, state.quotes, state.claims], [0, 0, 0]);
    assert.deepEqual(state.transactions, []);
  }
});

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

test("unavailable local carrier configuration cannot strand a claim or spend the rate", async () => {
  const subject = fixture({
    credentialMode: () => { throw new Error("private configuration detail"); },
    claim: { outcome: "claimed", rateObjectId: "rate", claimId: "claim", claimGeneration: 1 },
  });
  const response = await subject.post({ rateObjectId: "rate" });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    code: "LABEL_PURCHASE_UNAVAILABLE", orderId: "order", error: "Label purchases are unavailable. Contact support.",
  });
  assert.deepEqual(subject.spent, ["request", "purchase"]);
  assert.equal(subject.state.claims, 0);
  assert.deepEqual(subject.state.transactions, []);
  assert.deepEqual(subject.state.records, []);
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
    assert.equal(subject.state.records[0].transactionId ?? null, expected === "REJECTED" ? carrier.object_id : null);
    assert.match((await reply.json()).error, /unclear.*reconcile/);
  });
}

test("a missing or nonterminal carrier receipt cannot release a label claim", async () => {
  const claim = {
    outcome: "claimed", orderId: "order", claimId: "claim", claimGeneration: 1,
    rateObjectId: "rate", amountCents: 900, currency: "usd",
  };
  for (const fields of [
    { status: "ERROR", object_id: null },
    { status: "ERROR", object_id: "transaction", tracking_number: "USPS123" },
    { status: "WAITING", object_id: "transaction" },
  ]) {
    const carrier = { ...fields, test: true, metadata: claim.claimId, rate: claim.rateObjectId };
    const subject = fixture({ claim, carrier });
    const reply = await subject.post({ rateObjectId: "rate" });
    assert.equal(reply.status, 502);
    assert.match((await reply.json()).error, /unclear.*reconcile/);
    assert.deepEqual(subject.state.records.map(row => [row.outcome, row.transactionId ?? null]), [["AMBIGUOUS", null]]);
  }
});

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
  assert.deepEqual(await releasedResponse.json(), {
    code: "LABEL_DECLINED", orderId: "order",
    error: "The carrier declined this label. Check the order before requesting fresh rates.",
  });
  const wrong = fixture({ claim, carrier, record: { outcome: "released", orderId: "other" } });
  const mismatch = await wrong.post({ rateObjectId: "rate" });
  assert.equal(mismatch.status, 502);
  assert.match((await mismatch.json()).error, /unclear.*reconcile/);
  assert.equal(released.state.records[0].outcome, "REJECTED");
  assert.equal(released.state.records[0].transactionId, carrier.object_id);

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

test("prior label claims give purchase-safe instructions without a new carrier request", async () => {
  for (const reason of ["label_claim_active", "stale_claim", "state_changed", "label_purchased"]) {
    const preflight = fixture({ preflight: reason });
    const racing = fixture({ claim: { outcome: "conflict", reason } });
    for (const subject of [preflight, racing]) {
      const response = await subject.post({ rateObjectId: "rate" });
      assert.equal(response.status, 409);
      const { code, error } = await response.json();
      assert.doesNotMatch(error, /try again|retrying|already being reconciled/i);
      if (reason === "state_changed") assert.match(error, /contact support first/);
      else if (reason === "label_purchased") assert.match(error, /already purchased.*don’t buy another/);
      else {
        assert.equal(code, "LABEL_PURCHASE_UNCONFIRMED");
        assert.match(error, /don’t buy another label.*“Order”.*full order ID/);
      }
      assert.deepEqual(subject.state.transactions, []);
      assert.deepEqual(subject.state.records, []);
      assert.equal(subject.state.quotes, 0);
      assert.equal(subject.state.claims, subject === preflight ? 0 : 1);
    }
  }
});

for (const result of ["lost write", "stale claim", "confirmed", "provider failure", "unverified label"]) {
  test("a label purchase reports its own outcome independently of postage recovery: " + result, async () => {
    const charges = [];
    const writes = [];
    const now = Date.now();
    const subject = fixture({
      claim: { outcome: "claimed", claimId: "second", claimGeneration: 2, rateObjectId: "ground2", amountCents: 815, currency: "usd" },
      carrier: {
        status: "SUCCESS", test: true, metadata: "second", object_id: "tx", label_url: "https://example.test/label",
        rate: { object_id: "ground2", amount: "8.15", currency: "USD", provider: "UPS" },
      },
      record: result === "unverified label" ? { outcome: "conflict", reason: "stale_claim" } : {
        outcome: "recorded", orderId: "order", claimId: "second", claimGeneration: 2, clawbackGeneration: 1,
        stripeTransferId: "tr_one", transactionId: "tx", rateObjectId: "ground2", amountCents: 815, currency: "usd",
        clawbackStatus: "RETRYING", labelPurchasedAt: new Date(now - 1000).toISOString(),
        fulfillmentStatus: "SHIPPED", carrier: "UPS", trackingNumber: "test1",
      },
      createReversal: async (transfer, params) => {
        charges.push([transfer, params.amount]);
        if (result === "provider failure") throw new Error("provider details");
        return { object: "transfer_reversal", id: "trr_one", transfer, amount: 815, currency: "usd",
          created: Math.floor(now / 1000), metadata: params.metadata, source_refund: null };
      },
      finalizeLabelClawback: async input => {
        writes.push(input.outcome);
        if (result === "lost write") throw new Error("private database detail");
        if (result === "stale claim") return { outcome: "conflict" };
        return { outcome: input.outcome === "SUCCESS" ? "finalized" : "recorded_failure" };
      },
    });
    const response = await subject.post({ rateObjectId: "ground2" });
    const body = await response.json();
    assert.deepEqual(subject.state.transactions, ["ground2"]);
    if (result === "unverified label") {
      assert.equal(response.status, 502);
      assert.deepEqual(subject.state.records.map(r => r.outcome), ["SUCCESS", "AMBIGUOUS"]);
      assert.deepEqual(charges, []);
      assert.deepEqual(writes, []);
      return;
    }
    assert.deepEqual(charges, [["tr_one", 815]]);
    assert.deepEqual(writes, [result === "provider failure" ? "FAILED" : "SUCCESS"]);
    assert.deepEqual(subject.state.records.map(r => r.outcome), ["SUCCESS"]);
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.order.labelStatus, "PURCHASED");
    assert.equal(body.order.fulfillmentStatus, "SHIPPED");
    assert.doesNotMatch(JSON.stringify([body, subject.state.reports]), /private database detail|provider details|trr_one|tr_one/);
    const expected = result === "confirmed" ? [] : [
      result === "provider failure" ? "label_cost_clawback" : "label_cost_clawback_acknowledgement",
    ];
    assert.deepEqual(subject.state.reports.map(([, source]) => source), expected);
  });
}
