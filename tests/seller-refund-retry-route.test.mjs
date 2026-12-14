import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import vm from "node:vm";
import ts from "typescript";
import * as sqlErrors from "../src/lib/prismaRawSqlError.ts";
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

const fresh = { type: "FULL", intent: "START", amountCents: 5000, currency: "usd" };
const retry = { ...fresh, intent: "RETRY" };
const claim = { currency: "usd", claimId: "order_refund_claim_1", claimGeneration: 1n, refundAmountCents: 5000, action: "replay" };
const refund = { primaryRefundId: "re_1", refundIds: ["re_1"] };

// The real route, with the database and Stripe replaced. Which state the order
// is in comes from these answers, as it would from the fixed SQL functions.
function fixture({ decisions, claimResult = { ...claim, action: decisions[0] === "PROCESSING" ? "replay" : "claimed" }, provider = async () => refund, finalizeErrors = [], cacheFailures }) {
  const path = "src/app/api/orders/[id]/refund/route.ts";
  const state = { claims: 0, providerCalls: 0, finalized: 0, ambiguous: [] };
  const queue = [...decisions];
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    "@/lib/searchCache": loadWithStubs("src/lib/searchCache.ts", {
      "next/cache": { revalidateTag(tag, mode) {
        cacheFailures.push([tag, mode]);
        throw new Error("sensitive fixture");
      } },
      "@/lib/serverErrorLogger": { logServerError(e, ctx) {
        cacheFailures.push([ctx.tags.tag, e.message]);
      } },
    }),
    zod: require("zod"),
    "@/lib/prismaRawSqlError": sqlErrors,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "maker" }) },
    "@/lib/apiAccountAccess": { accountAccessErrorResponse: () => null },
    "@/lib/ratelimit": {
      refundRatelimit: {},
      safeRateLimit: async () => ({ success: true, reset: 0 }),
      rateLimitResponse: () => Response.json({}, { status: 429 }),
    },
    "@/lib/refundRouteState": {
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
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/orderSellerRefundPreflightAuthority": { sellerRefundPreflight: async () => queue.shift() },
    "@/lib/orderRefundClaimAuthority": {
      SellerRefundConfirmationChanged: class extends Error {},
      claimSellerOrderRefund: async () => {
        state.claims += 1;
        return claimResult;
      },
    },
    "@/lib/orderRefundRecordAuthority": { orderRefundProviderEvidence: value => ({ refundStatus: value.status ?? null }) },
    "@/lib/orderRefundFinalization": {
      finalizeSellerOrderRefund: async () => {
        state.finalized += 1;
        if (finalizeErrors.length) throw finalizeErrors.shift();
        return { restoredActiveListingCount: cacheFailures ? 1 : 0 };
      },
    },
    "@/lib/marketplaceRefunds": { StripeRefundTerminalStatusError: TerminalStatus },
    "@/lib/orderRefundProviderReconciliation": {
      isOrderRefundProviderReconciliationRequiredError: (error) => error instanceof ReconciliationRequired,
      resolveOrderRefundProviderOutcome: async () => {
        state.providerCalls += 1;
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
    post: (body = decisions[0] === "PROCESSING" ? retry : fresh) => exports.POST(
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

test("a conflicting late receipt goes to staff without another refund or a success response", async () => {
  for (const transient of [false, true]) {
    const error = { name: "PrismaClientKnownRequestError", code: "P2010", clientVersion: "test",
      meta: { code: "G1301" } };
    const subject = fixture({ decisions: ["READY"], finalizeErrors: transient ? [new Error("disconnect"), error] : [error] });
    const response = await subject.post();
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /Do not retry or ship/);
    assert.equal(subject.state.finalized, transient ? 2 : 1);
    assert.equal(subject.state.providerCalls, 1);
    assert.deepEqual(subject.state.ambiguous, ["SELLER_PROVIDER_AMBIGUOUS"]);
  }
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

test("old tabs and a missing or incomplete confirmation cannot start a refund", async () => {
  for (const body of [{}, { type: "FULL" }, { ...fresh, currency: undefined }, { ...fresh, intent: undefined },
    { ...fresh, type: undefined }, { ...fresh, amountCents: null }, { ...fresh, currency: "US" }]) {
    const subject = fixture({ decisions: ["READY"] });
    assert.ok([400, 409].includes((await subject.post(body)).status));
    assert.equal(subject.state.claims, 0);
    assert.equal(subject.state.providerCalls, 0);
  }
});

test("a stale refund button must never turn retry into start or the reverse", async () => {
  for (const [decision, body] of [["READY", retry], ["PROCESSING", fresh]]) {
    const subject = fixture({ decisions: [decision] });
    assert.equal((await subject.post(body)).status, 409);
    assert.equal(subject.state.claims, 0);
    assert.equal(subject.state.providerCalls, 0);
  }
});

test("a durable record only reports completion for a confirmed refund, without provider identifiers", async () => {
  for (const status of ["pending", "requires_action", null, "succeeded"]) {
    const subject = fixture({ decisions: ["READY"], provider: async () => ({ ...refund, status }) });
    const response = await subject.post();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true, orderId: "order", refundAmountCents: 5000, currency: "usd", refundFinal: status === "succeeded",
    });
    assert.equal(subject.state.finalized, 1);
  }
});

test("cache failures after a durable seller refund cannot retry or hide it", async () => {
  for (const transient of [false, true]) {
    const cacheFailures = [];
    const subject = fixture({ decisions: ["READY"], cacheFailures,
      finalizeErrors: transient ? [new Error("disconnect")] : [] });
    const result = await subject.post();
    assert.equal(result.status, 200);
    assert.equal((await result.json()).ok, true);
    assert.equal(subject.state.providerCalls, 1);
    assert.equal(subject.state.finalized, transient ? 2 : 1);
    assert.deepEqual(cacheFailures, ["popular-listing-tags", "home-featured-maker"].flatMap(tag =>
      [[tag, "max"], [tag, "Inventory cache refresh failed"]]));
  }
});
