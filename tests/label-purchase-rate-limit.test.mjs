import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { shippoJson } from "../src/lib/shippoHttp.ts";
import * as shippoRateEvidence from "../src/lib/shippoRateEvidence.ts";
import * as shippingQuoteState from "../src/lib/shippingQuoteState.ts";
import { normalizeShippoRateCurrency, classifyShippoTransactionStatus } from "../src/lib/shippo.ts";
import { sanitizeShippoProviderErrorBody } from "../src/lib/shippoErrorSanitize.ts";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const require = createRequire(import.meta.url);
const path = "src/app/api/orders/[id]/label/route.ts";

const address = {
  name: "A", street1: "1 Main", street2: null, city: "Austin", state: "TX", zip: "78701", country: "US",
};

function fixture({ invalidMode, settlement, reportFailure, releaseConflict = false, packageId, fulfillment = false, blocked = [], preflight = "ready", storedRateUsable = false, rates, transaction, evidence } = {}) {
  const spent = [];
  const state = { quotes: 0, claims: 0, preflights: 0 };
  const purchaseLimiter = { name: "purchase" };
  const requestLimiter = { name: "request" };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    zod: require("zod"),
    "@/lib/labelClawbackProvider": { settleLabelClawback: async () => {
      state.deductions = (state.deductions ?? 0) + 1;
      return settlement();
    } },
    "@/lib/serverErrorLogger": { logServerError: (error, context) => {
      state.report = [error.message, context.source];
      if (reportFailure) throw new Error("reporting offline");
    } },
    "@/lib/shipping-token": { PACKAGE_FULFILLMENT: fulfillment },
    "@/lib/db": { prisma: { $transaction: async run => {
      const before = state.claims;
      try {
        state.inTransaction = true;
        return await run({ fixtureTx: true });
      } catch (error) {
        state.claims = before;
        state.rolledBack = true;
        throw error;
      } finally {
        state.inTransaction = false;
      }
    } } },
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
    "@/lib/orderLabelAuthority": {
      sellerLabelPreflight: async () => (state.preflights += 1, preflight !== "ready"
        ? { outcome: "conflict", reason: preflight === "conflict" ? "active_case" : preflight }
        : {
        outcome: "ready", currency: "usd", storedRateUsable, packageId,
        packageSource: "CHECKOUT_SNAPSHOT",
        packageWeightGrams: 500, packageLengthCm: 10, packageWidthCm: 10, packageHeightCm: 10,
        shipFrom: { ...address, phone: "5125550100" }, shipTo: address,
      }),
      replaceSellerLabelQuote: async (quote) => {
        state.stored = JSON.parse(JSON.stringify(quote.rates));
        return { outcome: "changed" };
      },
      claimSellerLabelPurchase: async (_input, tx) => {
        state.usedTx = tx?.fixtureTx === true;
        state.claims += 1;
        if (transaction !== undefined) return {
          outcome: "claimed", orderId: "order", claimId: "claim", claimGeneration: 1,
          rateObjectId: "rate", amountCents: 900, currency: "usd",
        };
        return { outcome: "conflict", reason: "rate_expired" };
      },
      isValidProviderLabelUrl: () => true,
    },
    "@/lib/labelClawbackState": { labelClawbackErrorMessage: error => error.message },
    "@/lib/shippoErrorSanitize": { sanitizeShippoProviderErrorBody },
    "@/lib/orderLabelFinalization": {
      finalizeSellerLabelProviderResult: async (result) => {
        (state.recorded ??= []).push(result);
        if (result.outcome === "REJECTED") return { outcome: releaseConflict ? "conflict" : "released" };
        return { outcome: "recorded", orderId: "order", carrier: result.carrier,
          ...(settlement ? { stripeTransferId: "tr_fixture", clawbackStatus: "RETRYING" } : {}) };
      },
    },
    "@/lib/shippo": {
      shippoCredentialTestMode: () => {
        if (invalidMode) throw new Error("Unknown credential mode");
        return true;
      },
      classifyShippoTransactionStatus,
      shippoRequest: async (path, options) => {
        (state.calls ??= []).push(path);
        if (state.inTransaction) state.providerInsideTransaction = true;
        if (path === "/rates/rate") return evidence;
        assert.equal(path, "/transactions/");
        assert.equal(JSON.parse(options.body).metadata, "claim");
        if (transaction instanceof Response) {
          return shippoJson("https://api.goshippo.com" + path, options, { timeoutMs: 1000 }, async () => transaction);
        }
        return transaction;
      },
      shippoRatesMultiPiece: async ({ parcels }) => {
        state.parcels = JSON.parse(JSON.stringify(parcels));
        state.quotes += 1;
        return {
          shipmentId: "shipment",
          rates: rates ?? [{ objectId: "rate", amount: 900, currency: "USD", provider: "USPS", servicelevel_name: "Ground" }],
        };
      },
      normalizeShippoRateCurrency,
    },
    "@/lib/shippoRateEvidence": shippoRateEvidence,
    "@/lib/shippingQuoteState": shippingQuoteState,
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
  const result = await response.json();
  assert.equal(result.packageId, null);
  assert.equal(result.orderId, "order");
  assert.deepEqual(result.parcel, {
    source: "CHECKOUT_SNAPSHOT", weightGrams: 500, lengthCm: 10, widthCm: 10, heightCm: 10,
  });
  assert.deepEqual(subject.state.parcels, [{
    weight: { value: result.parcel.weightGrams, unit: "g" },
    length: String(result.parcel.lengthCm), width: String(result.parcel.widthCm), height: String(result.parcel.heightCm),
  }]);
  assert.doesNotMatch(JSON.stringify(result), /1 Main|5125550100|78701|shipFrom|shipTo/);
  assert.deepEqual(subject.spent, ["request"]);
});

test("retrying without an explicit choice only quotes, even when a prior label rate is stored", async () => {
  for (const body of [{}, { rateObjectId: null }]) {
    const subject = fixture({ storedRateUsable: true });
    const response = await subject.post(body);
    assert.equal(response.status, 202);
    const result = await response.json();
    assert.equal(result.requiresRateSelection, true);
    assert.deepEqual(subject.state.stored, result.rates);
    assert.equal(subject.state.quotes, 1);
    assert.equal(subject.state.claims, 0);
    assert.deepEqual(subject.spent, ["request"]);
  }
});

test("the four cheapest distinct label services are shown and stored, with faster ties first", async () => {
  const rates = [
    ["expensive", "UPS", "Ground", 27000, 5],
    ["slow", "USPS", "Ground", 6100, 5],
    ["duplicate", "USPS", "Air", 8000, 1],
    ["fast", "USPS", "Air", 6100, 2],
    ["saver", "UPS", "Saver", 6500, 3],
    ["other", "FedEx", "Ground", 7000, 4],
  ].map(([objectId, provider, servicelevel_name, amount, est_days]) =>
    ({ objectId, provider, servicelevel_name, amount, est_days, currency: "USD" }));
  const subject = fixture({ rates });
  const response = await subject.post({});
  assert.equal(response.status, 202);
  const result = await response.json();
  assert.deepEqual(result.rates.map(rate => rate.objectId), ["fast", "slow", "saver", "other"]);
  assert.deepEqual(subject.state.stored, result.rates);
});

test("a checkout name can keep a fifth service in the four current choices without setting its price", async () => {
  const rates = ["Ground", "Saver", "Two Day", "Air", "Express", "Express"].map((servicelevel_name, i) => ({
    objectId: "rate" + i, provider: "UPS", servicelevel_name, currency: "USD", amount: 600 + i * 100,
  }));
  for (const [hint, expected] of [
    ["UPS Express", "rate4"], ["UPS Ground", "rate3"], ["Express", "rate3"], ["UPS Ex", "rate3"],
    ["USPS Express", "rate3"], ["UPS Next Day", "rate3"], [undefined, "rate3"],
  ]) {
    const subject = fixture({ rates, packageId: secondBox, fulfillment: true });
    const reply = await subject.post({ packageId: secondBox, preferredService: hint, expectedAmountCents: 1 });
    assert.equal(reply.status, 202);
    const body = await reply.json();
    assert.deepEqual(body.rates.map(rate => rate.objectId), ["rate0", "rate1", "rate2", expected]);
    assert.equal(body.rates.at(-1).amountCents, expected === "rate4" ? 1000 : 900);
    assert.deepEqual(subject.state.stored, body.rates.map(rate => ({ ...rate, packageId: secondBox })));
    assert.equal(subject.state.claims, 0);
    assert.deepEqual(subject.spent, ["request"]);
  }
});

test("buying a chosen rate spends one purchase token", async () => {
  const subject = fixture();
  await subject.post({ rateObjectId: "rate", expectedAmountCents: 900 });
  assert.equal(subject.state.claims, 1);
  assert.deepEqual(subject.spent, ["request", "purchase"]);
});

test("a request the first check refuses is still rate limited", async () => {
  const subject = fixture({ preflight: "conflict" });
  const response = await subject.post({ rateObjectId: "rate", expectedAmountCents: 900 });
  assert.equal(response.status, 409);
  assert.deepEqual(subject.spent, ["request"]);
  const limited = fixture({ blocked: ["request"] });
  assert.equal((await limited.post({ rateObjectId: "rate", expectedAmountCents: 900 })).status, 429);
  assert.equal(limited.state.preflights, 0);
});

test("a maker over the purchase limit cannot start a purchase", async () => {
  const subject = fixture({ blocked: ["purchase"] });
  const response = await subject.post({ rateObjectId: "rate", expectedAmountCents: 900 });
  assert.equal(response.status, 429);
  assert.equal(subject.state.claims, 0);
});

test("a maker over the request limit makes no Shippo rate call", async () => {
  const subject = fixture({ blocked: ["request"] });
  const response = await subject.post({});
  assert.equal(response.status, 429);
  assert.equal(subject.state.quotes, 0);
});

const fullRate = { object_id: "rate", amount: "9.00", currency: "USD", provider: "UPS", test: true };
const success = {
  object_id: "tx", test: true, metadata: "claim", status: "SUCCESS",
  rate: fullRate, label_url: "https://labels.example/label.pdf",
};

test("a refreshed price under the same rate ID cannot charge the maker or leave a pending claim", async () => {
  for (const expectedAmountCents of [725, 0, 1000]) {
    const subject = fixture({ transaction: success });
    const response = await subject.post({ rateObjectId: "rate", expectedAmountCents });
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.match(body.error, /price changed/i);
    assert.equal(body.canRequote, true);
    assert.equal(subject.state.usedTx, true);
    assert.equal(subject.state.rolledBack, true);
    assert.equal(subject.state.claims, 0);
    assert.equal(subject.state.calls, undefined);
  }
});

test("invalid price acknowledgements fail before claim or purchase", async () => {
  for (const expectedAmountCents of [-1, 900.5, null, "900", 500001]) {
    const subject = fixture({ transaction: success });
    const response = await subject.post({ rateObjectId: "rate", expectedAmountCents });
    assert.equal(response.status, 400);
    assert.equal(subject.state.claims, 0);
    assert.equal(subject.state.calls, undefined);
  }
});

test("an older label picker must refresh before it can purchase without a reviewed amount", async () => {
  const subject = fixture({ transaction: success });
  const response = await subject.post({ rateObjectId: "rate" });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /reload/i);
  assert.deepEqual(subject.spent, ["request"]);
  assert.equal(subject.state.claims, 0);
  assert.equal(subject.state.calls, undefined);
});

test("purchase holds contradictory transactions for reconciliation without recording a label", async () => {
  for (const transaction of [
    { ...success, rate: { ...fullRate, object_id: "different" } },
    { ...success, rate: null }, { ...success, rate: "/unrelated/rate" },
    { ...success, rate: { object_id: "rate", amount: "61" } },
    { ...success, rate: { ...fullRate, test: false } },
    { ...success, rate: { ...fullRate, provider: "UPS\0" } },
    { ...success, rate: { ...fullRate, provider: "🪵".repeat(101) } },
    { ...success, status: "ERROR", rate: { ...fullRate, test: false } },
    { ...success, tracking_number: "bad\0number" }, { ...success, tracking_number: "x".repeat(101) },
    { ...success, metadata: "other-claim" }, { ...success, metadata: null },
    { ...success, metadata: undefined }, { ...success, object_id: ".." },
    { ...success, object_id: " tx " }, { ...success, object_id: "bad id" }, null,
  ]) {
    const subject = fixture({ transaction, evidence: fullRate });
    const response = await subject.post({ rateObjectId: "rate", expectedAmountCents: 900 });
    assert.equal(response.status, 502, JSON.stringify(transaction));
    assert.equal((await response.json()).checkLabelStatus, true);
    assert.equal(subject.state.deductions ?? 0, 0);
    assert.deepEqual(subject.state.recorded.map(row => row.outcome), ["AMBIGUOUS"]);
    assert.deepEqual(subject.state.calls, ["/transactions/"]);
  }
});

test("purchase accepts a matching rate and verifies missing fields through the fixed ID", async () => {
  const unicode = { ...fullRate, provider: "🪵".repeat(100) };
  for (const rate of [fullRate, unicode, "rate", { object_id: "rate", amount: "9.00", currency: "USD" }]) {
    const subject = fixture({ transaction: { ...success, rate }, evidence: fullRate });
    const response = await subject.post({ rateObjectId: "rate", expectedAmountCents: 900 });
    assert.equal(response.status, 200, JSON.stringify(rate));
    assert.deepEqual(subject.state.recorded.map(row => row.outcome), ["SUCCESS"]);
    assert.equal(subject.state.recorded[0].amountCents, 900);
    assert.equal(subject.state.calls.length, rate.provider ? 1 : 2);
    assert.equal(subject.state.usedTx, true);
    assert.equal(subject.state.providerInsideTransaction, undefined);
  }
});

test("purchase rejects contradictory fetched rates and scrubs provider errors before recording", async () => {
  for (const evidence of [{ ...fullRate, test: false }, { ...fullRate, provider: "USPS" }]) {
    const rate = { object_id: "rate", provider: "UPS" };
    const subject = fixture({ transaction: { ...success, rate }, evidence });
    assert.equal((await subject.post({ rateObjectId: "rate", expectedAmountCents: 900 })).status, 502);
    assert.deepEqual(subject.state.recorded.map(row => row.outcome), ["AMBIGUOUS"]);
  }
  const messages = [null, { text: "Contact buyer@example.test" }];
  const subject = fixture({ transaction: { ...success, label_url: null, status: "ERROR", messages } });
  const response = await subject.post({ rateObjectId: "rate", expectedAmountCents: 900 });
  assert.equal(response.status, 502);
  assert.deepEqual(subject.state.recorded.map(row => row.outcome), ["REJECTED"]);
  assert.doesNotMatch(JSON.stringify(subject.state.recorded) + await response.text(), /buyer@example/);
});

const firstBox = "311bdd68-3e39-4474-8d23-485d4387db6b";
const secondBox = "83e94282-33a1-4603-a275-25421d9b6201";
const selected = { rateObjectId: "rate", expectedAmountCents: 900 };

test("a stale package selector cannot quote or buy a label for another box", async () => {
  for (const packageId of [undefined, firstBox]) {
    const subject = fixture({ packageId: secondBox, fulfillment: true, transaction: success });
    for (const body of [{ packageId }, { ...selected, packageId }]) {
      assert.equal((await subject.post(body)).status, 409);
    }
    assert.equal(subject.state.claims, 0);
    assert.equal(subject.state.quotes, 0);
    assert.equal(subject.state.calls, undefined);
  }
  const subject = fixture({ packageId: secondBox, fulfillment: true, transaction: success });
  const quote = await subject.post({ packageId: secondBox });
  assert.equal(quote.status, 202);
  assert.equal((await quote.json()).packageId, secondBox);
  assert.equal(subject.state.stored[0].packageId, secondBox);
  assert.equal((await subject.post({ ...selected, packageId: secondBox })).status, 200);
  assert.deepEqual(subject.state.calls, ["/transactions/"]);
});

test("only a matched rejection with no purchase evidence permits another label", async () => {
  const rejection = { ...success, label_url: null, status: "ERROR" };
  for (const patch of [{ label_url: success.label_url }, { tracking_number: "TRACK" },
    { tracking_number: 1 }, { metadata: null }, { object_id: "" }, { object_id: "." }, { rate: null }, {}]) {
    const subject = fixture({ packageId: secondBox, fulfillment: true, transaction: { ...rejection, ...patch } });
    const response = await subject.post({ ...selected, packageId: secondBox });
    assert.equal(response.status, 502);
    const held = Object.keys(patch).length > 0;
    assert.deepEqual(subject.state.recorded.map(row => row.outcome), [held ? "AMBIGUOUS" : "REJECTED"]);
    const body = await response.json();
    assert.equal(body.checkLabelStatus === true, held);
    assert.equal(body.rejected === true, !held);
    if (!held) assert.deepEqual([body.orderId, body.packageId], ["order", secondBox]);
    if (held) assert.match(body.error, /reconcile/);
    assert.deepEqual(subject.state.calls, ["/transactions/"]);
  }
});

test("a provider rejection alone does not confirm the database released the purchase", async () => {
  const subject = fixture({ releaseConflict: true, transaction: { ...success, status: "ERROR", label_url: null } });
  const body = await (await subject.post(selected)).json();
  assert.equal(body.checkLabelStatus, true);
  assert.equal(body.rejected, undefined);
});

test("payment recovery never reopens a committed label or repeats the provider purchase", async () => {
  for (const packageId of [undefined, firstBox]) {
    for (const outcome of ["finalized", "recorded_failure", "conflict", "lost"]) {
      const subject = fixture({
        transaction: success, packageId, fulfillment: !!packageId, reportFailure: outcome === "lost",
        settlement: () => {
          if (outcome === "lost") throw new Error("private provider response");
          return { finalized: { outcome }, providerFailed: outcome === "recorded_failure" };
        },
      });
      const response = await subject.post({ ...selected, packageId });
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.ok, true);
      assert.equal(data.packageId, packageId ?? null);
      assert.equal(data.order.labelStatus, "PURCHASED");
      assert.deepEqual(subject.state.calls, ["/transactions/"]);
      assert.deepEqual(subject.state.recorded.map(r => r.outcome), ["SUCCESS"]);
      assert.equal(subject.state.deductions, 1);
      assert.deepEqual(subject.state.report, outcome === "finalized" ? undefined :
        ["Postage deduction needs follow-up", "label_cost_clawback"]);
    }
  }
});

test("a purchased or changed label tells a stale tab to check status before buying", async () => {
  for (const preflight of ["label_purchased", "stale_claim"]) {
    const subject = fixture({ preflight });
    const response = await subject.post(selected);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).checkLabelStatus, true);
    assert.equal(subject.state.claims, 0);
    assert.equal(subject.state.calls, undefined);
  }
});

test("an incomplete or oversized purchase response cannot authorize a second purchase or deduction", async () => {
  for (const transaction of [
    Response.json({ ...success, status: "ERROR", label_url: null }, { status: 206 }),
    new Response(JSON.stringify(success) + " ".repeat(2 * 1024 * 1024)),
    new Response('{"label_url":"https://private.example/shipping.pdf",'),
  ]) {
    const subject = fixture({ transaction });
    const response = await subject.post(selected);
    assert.equal(response.status, 502);
    assert.equal((await response.json()).checkLabelStatus, true);
    assert.deepEqual(subject.state.calls, ["/transactions/"]);
    assert.deepEqual(subject.state.recorded.map(r => r.outcome), ["AMBIGUOUS"]);
    assert.doesNotMatch(subject.state.recorded[0].errorSummary, /private\.example/);
    assert.equal(subject.state.deductions, undefined);
  }
});

test("stale order conflicts require a fresh order but expired rates allow a new quote", async () => {
  for (const preflight of ["active_case", "state_changed", "refunded", "seller_deauthorized", "open_dispute", "rate_expired"]) {
    const subject = fixture({ preflight });
    const response = await subject.post(selected);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).canRequote === true, preflight === "rate_expired");
    assert.equal(subject.state.claims, 0);
    assert.equal(subject.state.calls, undefined);
  }
});

test("reserved and malformed label IDs never create a purchase claim", async () => {
  for (const rateObjectId of ["fallback", "pickup", "quote-only:ground", "rate id", "..", "."]) {
    const subject = fixture({ transaction: success });
    const response = await subject.post({ rateObjectId, expectedAmountCents: 900 });
    assert.equal(response.status, 400, rateObjectId);
    assert.equal(subject.state.claims, 0);
    assert.equal(subject.state.calls, undefined);
    assert.deepEqual(subject.spent, ["request"]);
  }
});

test("an unknown credential mode fails before claiming a purchase or contacting a carrier", async () => {
  const subject = fixture({ invalidMode: true, transaction: success });
  const response = await subject.post(selected);
  assert.equal(response.status, 500);
  assert.equal(subject.state.claims, 0);
  assert.equal(subject.state.calls, undefined);
});
