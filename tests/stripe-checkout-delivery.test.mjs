import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import Stripe from "stripe";
import * as signature from "../src/lib/stripeWebhookSignatureRotation.mjs";
import * as repair from "../src/lib/checkoutStockReservationRepairState.ts";
import * as state from "../src/lib/stripeWebhookState.ts";
import * as handles from "../src/lib/checkoutSessionHandle.ts";
import * as status from "../src/lib/httpStatus.ts";

const code = ts.transpileModule(readFileSync("src/app/api/stripe/webhook/route.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const webhooks = new Stripe("sk_test_fixture").webhooks;
const secret = "whsec_local_fixture";

function delivery(type, session, { lookup, retrieve, restore } = {}) {
  const payload = JSON.stringify({
    id: "evt_fixture", type, created: Math.floor(Date.now() / 1000),
    data: { object: { object: "checkout.session", id: "cs_fixture", metadata: {}, ...session } },
  });
  const header = webhooks.generateTestHeaderString({ payload, secret });
  const calls = [];
  const ports = {
    "next/headers": { headers: async () => new Headers({ "stripe-signature": header }) },
    "next/server": { NextResponse: Response },
    "@sentry/nextjs": { captureException() {}, captureMessage() {} },
    "@/lib/stripe": { stripe: { webhooks, checkout: { sessions: {
      retrieve, listLineItems: async () => { calls.push("lines"); return { data: [] }; },
    } } } },
    "@/lib/stripeWebhookSignatureRotation.mjs": signature,
    "@/lib/stripeWebhookState": state,
    "@/lib/checkoutSessionHandle": handles,
    "@/lib/httpStatus": status,
    "@/lib/requestBody": { readBoundedText: req => req.text() },
    "@/lib/stripeConnectV2": { stripeWebhookCreatedSeconds: n => n },
    "@/lib/stripeWebhookEvents": {
      beginStripeWebhookEvent: async () => ({ action: "process", claimGeneration: 3n }),
      markStripeWebhookEventFailed: async () => calls.push("failed"),
      markStripeWebhookEventProcessed: async () => calls.push("processed"),
    },
    "@/lib/orderCheckoutExistingAuthority": { readExistingCheckoutOrder: lookup },
    "@/lib/orderCheckoutPostpaymentAuthority": { readCheckoutPostpaymentProjection: async () => ({ outcome: "blocked" }) },
    "@/lib/checkoutSessionLock": { releaseCheckoutLock: async () => { calls.push("unlock"); return true; } },
    "@/lib/checkoutStockReservationRepairState": repair,
    "@/lib/checkoutStockRestore": { restoreUnorderedCheckoutStockOnce: async input => {
      calls.push("restore");
      assert.equal(input.sessionId, "cs_fixture");
      await restore?.();
    } },
    "@/lib/emailOutboxSanitize": { sanitizeEmailOutboxError: () => "fixture" },
    "@/lib/webhookFailureSpike": { recordWebhookFailureSpike: async ({ kind }) => calls.push(kind) },
  };
  const route = {};
  new Function("exports", "require", "process", "console", code)(
    route, name => ports[name] ?? {}, { env: { STRIPE_WEBHOOK_SECRET: secret } }, { error() {} },
  );
  return { calls, run: () => route.POST(new Request("https://example.test", { method: "POST", body: payload })) };
}

test("a stock reservation conflict is retryable, never proof of a completed order", async () => {
  let first = true;
  const d = delivery("checkout.session.expired", { status: "expired", payment_status: "unpaid" }, {
    restore: async () => {
      if (first) {
        first = false;
        throw { code: "P2002", meta: { target: ["stripeSessionId"], modelName: "CheckoutStockReservation" } };
      }
    },
  });
  assert.equal((await d.run()).status, 500);
  assert.deepEqual(d.calls, ["restore", "failed", "handler"]);
  assert.equal((await d.run()).status, 200);
  assert.deepEqual(d.calls.slice(3), ["restore", "processed"]);
});

test("paid checkout retries use the existing order authority and release the lock once per attempt", async () => {
  let first = true;
  const d = delivery("checkout.session.completed", { payment_status: "paid" }, {
    lookup: async () => {
      if (first) { first = false; throw new Error("offline"); }
      return { outcome: "complete" };
    },
  });
  assert.equal((await d.run()).status, 500);
  assert.deepEqual(d.calls, ["failed", "unlock", "handler"]);
  assert.equal((await d.run()).status, 200);
  assert.deepEqual(d.calls.slice(3), ["unlock", "processed"]);
});

test("wrong session never supplies the paid order or its line items", async () => {
  const d = delivery("checkout.session.completed", { payment_status: "paid" }, {
    lookup: async () => ({ outcome: "absent" }),
    retrieve: async () => ({ id: "cs_another", payment_status: "paid" }),
  });
  assert.equal((await d.run()).status, 500);
  assert.deepEqual(d.calls, ["failed", "unlock", "handler"]);
});

test("signed stock events require consistent evidence for the event type", async () => {
  for (const [type, status, payment_status, accepted] of [
    ["expired", "expired", "unpaid", true],
    ["expired", "expired", "paid", false],
    ["expired", "expired", undefined, false],
    ["expired", "open", "unpaid", false],
    ["async_payment_failed", "complete", "unpaid", true],
    ["async_payment_failed", "complete", "paid", false],
  ]) {
    const d = delivery("checkout.session." + type, { status, payment_status });
    assert.equal((await d.run()).status, accepted ? 200 : 500);
    assert.deepEqual(d.calls, accepted ? ["restore", "processed"] : ["failed", "handler"]);
  }
});

test("a blocked checkout still processing its refund stays retryable", async () => {
  const d = delivery("checkout.session.completed", { payment_status: "paid" }, {
    lookup: async () => ({ outcome: "processing" }),
  });
  assert.equal((await d.run()).status, 500);
  assert.deepEqual(d.calls, ["failed", "unlock", "handler"]);
});

test("a unique error on paid checkout is retried before acknowledging the real order", async () => {
  let existing = false;
  const d = delivery("checkout.session.async_payment_succeeded", { payment_status: "paid" }, {
    lookup: async () => {
      if (!existing) throw { code: "P2002", meta: { target: "Order_stripeSessionId_key" } };
      return { outcome: "complete" };
    },
  });
  assert.equal((await d.run()).status, 500);
  assert.deepEqual(d.calls, ["failed", "unlock", "handler"]);
  existing = true;
  assert.equal((await d.run()).status, 200);
  assert.deepEqual(d.calls.slice(3), ["unlock", "processed"]);
});
