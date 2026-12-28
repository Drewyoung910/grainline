import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as presentation from "../src/lib/orderPaymentPresentation.ts";
import * as rawSqlError from "../src/lib/prismaRawSqlError.ts";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const require = createRequire(import.meta.url);

function compile(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
}

class ReconciliationRequired extends Error {}
class TerminalStatus extends Error {}

const confirm = { type: "CONFIRM_FULL", expectedAmountCents: 5000, currency: "usd" };
const retry = { ...confirm, type: "RETRY" };
const claim = {
  currency: "usd", claimId: "order_refund_claim_1", claimGeneration: 1, refundAmountCents: 5000,
  idempotencyScope: "seller-refund:order_refund_claim_1:FULL:5000",
  paymentIntentId: "pi_example", itemsSubtotalCents: 4500, shippingAmountCents: 500,
  taxAmountCents: 0, giftWrappingPriceCents: null, canReverseTransfer: true, action: "replay",
};
const refund = { primaryRefundId: "re_1", refundIds: ["re_1"] };

// The real route, with the database and Stripe replaced. Which state the order
// is in comes from these answers, as it would from the fixed SQL functions.
function fixture({ decisions, claimResult = { ...claim, action: decisions[0] === "PROCESSING" ? "replay" : "claimed" }, provider = async () => refund, finalize, claimError }) {
  const path = "src/app/api/orders/[id]/refund/route.ts";
  const state = { claims: 0, providerCalls: 0, finalized: 0, ambiguous: [] };
  const queue = [...decisions];
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  // Use the real claim parser and transaction callback. Only the database responses
  // and commit/rollback are simulated. No provider call may happen in this scope.
  const tx = {
    async $queryRaw(_sql, actor, order) {
      assert.equal(actor, "maker");
      assert.equal(order, "order");
      state.claims++;
      if (claimError) throw claimError;
      return [{ claim: claimResult }];
    },
  };
  const prisma = {
    ...tx,
    async $transaction(operation) {
      try {
        const result = await operation(tx);
        state.transaction = "committed";
        return result;
      } catch (error) {
        state.transaction = "rolled back";
        throw error;
      }
    },
  };
  const dependencies = {
    zod: require("zod"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "maker" }) },
    "@/lib/apiAccountAccess": { accountAccessErrorResponse: () => null },
    "@/lib/ratelimit": {
      refundRatelimit: {},
      safeRateLimit: async () => ({ success: true, reset: 0 }),
      rateLimitResponse: () => Response.json({}, { status: 429 }),
    },
    "@/lib/refundRouteState": {
      ORDER_FEES_UNCONFIRMED_MESSAGE: "FEES_UNCONFIRMED",
      sellerRefundPreflightConflictResponse: (decision) => (
        decision === "READY" ? null : { status: 409, error: decision }
      ),
    },
    "@/lib/requestBody": {
      readBoundedJson: (request) => request.json(),
      isRequestBodyTooLargeError: () => false,
      isInvalidJsonBodyError: () => false,
    },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/orderPaymentPresentation": presentation,
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/prismaRawSqlError": rawSqlError,
    "@/lib/orderSellerRefundPreflightAuthority": { sellerRefundPreflight: async () => queue.shift() },
    "@/lib/orderRefundClaimAuthority": loadWithStubs("src/lib/orderRefundClaimAuthority.ts", {
      "@/lib/db": { prisma },
    }),
    "@/lib/orderRefundRecordAuthority": { orderRefundProviderEvidence: value => ({ refundStatus: value.refundStatuses?.[0] ?? null }) },
    "@/lib/orderRefundFinalization": {
      finalizeSellerOrderRefund: async () => {
        state.finalized += 1;
        return finalize ? finalize() : { restoredActiveListingCount: 0 };
      },
    },
    "@/lib/marketplaceRefunds": { StripeRefundTerminalStatusError: TerminalStatus },
    "@/lib/orderRefundProviderReconciliation": {
      isOrderRefundProviderReconciliationRequiredError: (error) => error instanceof ReconciliationRequired,
      resolveOrderRefundProviderOutcome: async () => {
        state.providerCalls += 1;
        state.transactionAtProvider = state.transaction;
        return provider();
      },
    },
    "@/lib/orderRefundReconciliationAuthority": {
      markOrderRefundClaimAmbiguous: async (input) => state.ambiguous.push(input.reason),
    },
  };
  const exports = {};
  vm.runInNewContext(compile(readFileSync(path, "utf8")), {
    exports, Response, String, console,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  return {
    state,
    post: (body = decisions[0] === "PROCESSING" ? retry : confirm) => exports.POST(
      new Request("https://example.test/api/orders/order/refund", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: "order" }) },
    ),
  };
}

test("retrying an unconfirmed refund finishes it, as the 503 promises", async () => {
  const subject = fixture({ decisions: ["PROCESSING"] });
  const response = await subject.post();
  assert.equal(response.status, 200);
  assert.equal(subject.state.providerCalls, 1);
  assert.equal(subject.state.finalized, 1);
  assert.equal(subject.state.transactionAtProvider, "committed");
});

test("a refund someone else is running gets the conflict and no Stripe call", async () => {
  const subject = fixture({ decisions: ["PROCESSING", "PROCESSING"], claimResult: null });
  const response = await subject.post();
  assert.equal(response.status, 409);
  assert.equal(subject.state.providerCalls, 0);
});

test("a recorded refund is still refused before any claim", async () => {
  const subject = fixture({ decisions: ["RECORDED"] });
  const response = await subject.post();
  assert.equal(response.status, 409);
  assert.equal(subject.state.claims, 0);
});

test("a refund Stripe says failed goes to staff at once, not back to the maker", async () => {
  const subject = fixture({
    decisions: ["READY"],
    provider: async () => {
      throw new TerminalStatus("Stripe refund re_1 returned failed status.");
    },
  });
  const response = await subject.post();
  assert.equal(response.status, 409);
  assert.deepEqual(subject.state.ambiguous, ["SELLER_PROVIDER_AMBIGUOUS"]);
});

test("a dropped connection stays retryable and does not bother staff", async () => {
  const subject = fixture({
    decisions: ["READY"],
    provider: async () => {
      throw new Error("connection dropped");
    },
  });
  const response = await subject.post();
  assert.equal(response.status, 503);
  assert.deepEqual(subject.state.ambiguous, []);
});

test("only a succeeded provider refund can produce final seller confirmation", async () => {
  for (const status of ["pending", "requires_action", null, "succeeded"]) {
    const subject = fixture({ decisions: ["READY"], provider: async () => ({
      ...refund, refundStatuses: [status],
    }) });
    const reply = await subject.post();
    assert.equal(reply.status, 200);
    assert.equal(subject.state.transactionAtProvider, "committed");
    assert.deepEqual(await reply.json(), {
      ok: true, orderId: "order", currency: "usd", refundAmountCents: 5000, refundPending: status !== "succeeded",
    });
  }
});

test("staff review of uncertain evidence does not claim Stripe rejected the refund", async () => {
  const subject = fixture({ decisions: ["PROCESSING"], provider: async () => {
    throw new ReconciliationRequired("incomplete scan");
  } });
  const response = await subject.post();
  assert.equal(response.status, 409);
  const { error } = await response.json();
  assert.doesNotMatch(error, /rejected/i);
  assert.match(error, /staff/i);
  assert.deepEqual(subject.state.ambiguous, ["SELLER_PROVIDER_AMBIGUOUS"]);
});

test("an interrupted local write retries only the record and reports uncertainty if it stays unavailable", async () => {
  for (const failures of [1, 2]) {
    let attempts = 0;
    const subject = fixture({
      decisions: ["READY"],
      finalize: () => {
        if (++attempts <= failures) throw new Error("commit unknown");
        return { restoredActiveListingCount: 0 };
      },
    });
    const reply = await subject.post();
    assert.equal(reply.status, failures === 1 ? 200 : 503);
    assert.equal(subject.state.finalized, 2);
    assert.equal(subject.state.providerCalls, 1);
    if (failures === 2) {
      assert.equal(reply.headers.get("Retry-After"), "30");
      assert.match((await reply.json()).error, /check the order/i);
    }
  }
});

test("an old refund button cannot authorize a new refund, even on a ready order", async () => {
  for (const bad of [
    { type: "FULL" }, {}, { ...confirm, type: "FULL" }, { ...confirm, currency: undefined },
    { ...confirm, expectedAmountCents: undefined }, { ...confirm, expectedAmountCents: 0 },
    { ...confirm, expectedAmountCents: 5000.5 }, { ...confirm, currency: "USD" },
    { ...confirm, restoreStock: [{ listingId: "a", quantity: 1 }] },
    { type: "PARTIAL", amountCents: 1000 },
  ]) {
    const subject = fixture({ decisions: ["READY"] });
    const response = await subject.post(bad);
    assert.equal(response.status, bad.type === "FULL" && !bad.currency ? 409 : 400);
    assert.equal(subject.state.claims, 0);
    assert.equal(subject.state.providerCalls, 0);
  }
});

test("a stale retry or new confirmation stops at preflight when the action changed", async () => {
  for (const [decision, body] of [["READY", retry], ["PROCESSING", confirm]]) {
    const subject = fixture({ decisions: [decision] });
    assert.equal((await subject.post(body)).status, 409);
    assert.equal(subject.state.claims, 0);
    assert.equal(subject.state.providerCalls, 0);
  }
});

test("claim changes after preflight roll back before any refund or receipt", async () => {
  for (const [decision, body, action] of [
    ["PROCESSING", retry, "claimed"], // a staff or seller claim was released
    ["READY", confirm, "replay"], // another tab started a refund
    ["PROCESSING", { ...retry, expectedAmountCents: 4900 }, "replay"],
    ["READY", { ...confirm, expectedAmountCents: 5100 }, "claimed"],
    ["PROCESSING", { ...retry, currency: "cad" }, "replay"],
    ["READY", { ...confirm, currency: "cad" }, "claimed"],
  ]) {
    const subject = fixture({ decisions: [decision, "READY"], claimResult: { ...claim, action } });
    const response = await subject.post(body);
    assert.equal(response.status, 409);
    assert.equal(subject.state.claims, 1);
    assert.equal(subject.state.transaction, "rolled back");
    assert.equal(subject.state.providerCalls, 0);
    assert.equal(subject.state.finalized, 0);
    assert.doesNotMatch(JSON.stringify(await response.json()), /claimId|idempotency|pi_example/);
  }
});

test("a label bought while a refund starts is explained, and any other database refusal stays an error", async () => {
  const refusal = code => ({
    name: "PrismaClientKnownRequestError", code: "P2010", clientVersion: "7",
    meta: { driverAdapterError: { name: "DriverAdapterError", cause: { kind: "postgres", code, originalCode: code } } },
  });
  assert.equal(rawSqlError.getPrismaRawSqlState(refusal("23514")), "23514");
  const label = fixture({ decisions: ["READY", "LABEL_BLOCKED"], claimError: refusal("23514") });
  const reply = await label.post();
  assert.equal(reply.status, 409);
  assert.equal((await reply.json()).error, "LABEL_BLOCKED");
  assert.equal(label.state.providerCalls, 0);
  // The order's fees are unconfirmed: the maker is told, and Stripe is not asked.
  const fees = fixture({ decisions: ["READY"], claimError: refusal("55P03") });
  const wait = await fees.post();
  assert.deepEqual([wait.status, (await wait.json()).error, fees.state.providerCalls], [409, "FEES_UNCONFIRMED", 0]);
  for (const [decisions, claimError] of [
    [["READY", "READY"], refusal("23514")],
    [["READY", "RECORDED"], refusal("23514")],
    [["READY", "LABEL_BLOCKED"], refusal("40001")],
  ]) {
    const other = fixture({ decisions, claimError });
    let status;
    try { status = (await other.post()).status; } catch { status = 500; }
    assert.equal(status, 500);
    assert.equal(other.state.providerCalls, 0);
  }
});
