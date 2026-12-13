import assert from "node:assert/strict";
import test from "node:test";
import Stripe from "stripe";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as signature from "../src/lib/stripeWebhookSignatureRotation.mjs";
import * as webhook from "../src/lib/stripeWebhookState.ts";
import * as payment from "../src/lib/orderPaymentSignedWebhook.ts";
import * as body from "../src/lib/requestBody.ts";
import * as statuses from "../src/lib/httpStatus.ts";
import * as connect from "../src/lib/stripeConnectV2State.ts";

const stripe = new Stripe("sk_test_signature_fixture");
const secret = "whsec_local_only";
const now = Math.floor(Date.now() / 1000);
const refund = {
  object: "refund", id: "re_fixture", status: "failed", amount: 12499, currency: "usd",
  charge: "ch_example", payment_intent: "pi_example", created: now - 600,
  metadata: { private: "unused" }, failure_reason: "declined",
};
const event = { id: "evt_late", type: "refund.failed", object: "event", livemode: false,
  created: now, data: { object: refund } };

async function deliver(payload, options = {}) {
  const calls = [];
  const requestBody = JSON.stringify(payload);
  const header = stripe.webhooks.generateTestHeaderString({ payload: requestBody, secret });
  const db = {
    async $queryRaw(strings, ...args) {
      calls.push(["observe", strings.join("?"), ...args]);
      return options.rows ?? [{ result: "recorded" }];
    },
  };
  const { POST } = loadWithStubs("src/app/api/stripe/webhook/route.ts", {
    "next/headers": { headers: async () => new Headers({ "stripe-signature": options.bad ? "bad" : header }) },
    "next/server": { NextResponse: Response },
    "@/lib/db": { prisma: { ...db, $transaction: (run) => run(db) } },
    "@/lib/stripe": { stripe: { webhooks: stripe.webhooks, events: { retrieve: async () => options.full } } },
    "@/lib/stripeWebhookState": webhook,
    "@/lib/orderPaymentSignedWebhook": payment,
    "@/lib/stripeWebhookSignatureRotation.mjs": signature,
    "@/lib/httpStatus": statuses, "@/lib/requestBody": body, "@/lib/stripeConnectV2": connect,
    "@/lib/stripeWebhookEvents": {
      beginStripeWebhookEvent: async (...args) => {
        calls.push(["reserve", ...args]);
        return { action: options.action ?? "process", claimGeneration: 3n };
      },
      markStripeWebhookEventProcessed: async (...args) => calls.push(["complete", ...args]),
      markStripeWebhookEventFailed: async (id, generation) => calls.push(["fail", id, generation]),
    },
  });
  const previous = { ...process.env };
  try {
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    delete process.env.STRIPE_WEBHOOK_SECRET_NEXT;
    process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
    const result = await POST(new Request("http://localhost", { method: "POST", body: requestBody }));
    return { status: result.status, calls };
  } finally {
    for (const key of ["STRIPE_WEBHOOK_SECRET", "STRIPE_WEBHOOK_SECRET_NEXT", "STRIPE_SECRET_KEY"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

for (const status of ["failed", "canceled", "requires_action", "pending", "succeeded"]) {
  test(`a signed ${status} refund is recorded before acknowledging it`, async () => {
    const type = status === "failed" ? "refund.failed" : "refund.updated";
    const { calls, status: code } = await deliver({ ...event, type, data: { object: {
      ...refund, charge: { id: refund.charge, object: "charge" }, status,
    } } });
    assert.equal(code, 200);
    assert.deepEqual(calls.map(row => row[0]), ["reserve", "observe", "complete"]);
    assert.deepEqual(calls[0], ["reserve", event.id, type, refund.id]);
    assert.match(calls[1][1], /public\.grainline_order_refund_observe/);
    assert.deepEqual(calls[1].slice(2), [event.id, 3n, type, now, refund.id, refund.charge,
      refund.payment_intent, refund.amount, refund.currency, status]);
    assert.deepEqual(calls[2], ["complete", event.id, 3n]);
  });
}

for (const [name, patch] of Object.entries({
  "contradictory failure": { status: "succeeded" }, "missing amount": { amount: null },
  "invalid amount": { amount: -1 }, "object type": { object: "charge" },
  "foreign currency shape": { currency: "usd " }, "unknown payment": { payment_intent: null },
  "wrong charge": { charge: "pi_abc" }, "bad ID": { id: "ch_other" },
  "future refund": { created: now + 1 }, "missing status": { status: null },
})) {
  test(`invalid signed refund stays retryable — ${name}`, async () => {
    const { status, calls } = await deliver({ ...event, data: { object: { ...refund, ...patch } } });
    assert.ok(status >= 400);
    assert.deepEqual(calls.map(row => row[0]), ["reserve", "fail"]);
  });
}

test("thin event hydration cannot change the refund identity or mode", async () => {
  const thin = { ...event, data: { object: { object: "refund", id: refund.id } } };
  for (const full of [{ ...event, data: { object: { ...refund, id: "re_other" } } },
    { ...event, livemode: true }]) {
    const rejected = await deliver(thin, { full });
    assert.ok(rejected.status >= 400);
    assert.deepEqual(rejected.calls.map(row => row[0]), ["reserve", "fail"]);
  }
  assert.deepEqual((await deliver(thin, { full: event })).calls.map(r => r[0]), ["reserve","observe","complete"]);
});

test("bad signatures, mode mismatch, and Connect scope never reach observation", async () => {
  assert.deepEqual((await deliver(event, { bad: true })).calls, []);
  for (const patch of [{ livemode: true }, { account: "acct_connected" }, { context: "connected" }]) {
    const rejected = await deliver({ ...event, ...patch });
    assert.ok(rejected.status >= 400);
    assert.deepEqual(rejected.calls, []);
  }
});

test("a failed observation is not completed and processed leases skip delivery", async () => {
  for (const rows of [[], [{ result: "unknown" }], [{ result: "recorded" }, { result: "replay" }]]) {
    const response = await deliver(event, { rows });
    assert.equal(response.status, 500);
    assert.deepEqual(response.calls.map(r => r[0]), ["reserve", "observe", "fail"]);
  }
  assert.equal((await deliver(event, { rows: [{ result: "replay" }] })).status, 200);
  assert.deepEqual((await deliver(event, { action: "processed" })).calls.map(r => r[0]), ["reserve"]);
});
