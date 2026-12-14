import assert from "node:assert/strict";
import test from "node:test";
import Stripe from "stripe";
import * as sqlErrors from "../src/lib/prismaRawSqlError.ts";
import * as refs from "../src/lib/checkoutPaymentIntentRefs.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as signature from "../src/lib/stripeWebhookSignatureRotation.mjs";
import * as lease from "../src/lib/stripeWebhookEventState.ts";
import * as repair from "../src/lib/checkoutStockReservationRepairState.ts";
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
  let failedError;
  let existingReads = 0;
  const requestBody = JSON.stringify(payload);
  const header = stripe.webhooks.generateTestHeaderString({ payload: requestBody, secret });
  const db = {
    async $queryRaw(strings, ...args) {
      calls.push(["observe", strings.join("?"), ...args]);
      return options.rows ?? [{ result: "recorded" }];
    },
  };
  const { POST } = loadWithStubs("src/app/api/stripe/webhook/route.ts", {
    "@/lib/searchCache": loadWithStubs("src/lib/searchCache.ts", {
      "next/cache": { revalidateTag(tag) { calls.push([tag]); throw new Error("offline"); } },
      "@/lib/serverErrorLogger": { logServerError() { throw new Error("telemetry offline"); } },
    }),
    "next/headers": { headers: async () => new Headers({ "stripe-signature": options.bad ? "bad" : header }) },
    "next/server": { NextResponse: Response },
    "@/lib/db": { prisma: { ...db, $transaction: (run) => run(db) } },
    "@/lib/stripe": { stripe: {
      webhooks: stripe.webhooks, events: { retrieve: async () => options.full },
      checkout: { sessions: {
        retrieve: async () => options.session ?? payload.data.object,
        listLineItems: async (id, params) => options.page
          ? options.page(id, params) : { data: options.lines ?? [], has_more: false },
      } },
    } },
    "@/lib/stripeWebhookState": webhook,
    "@/lib/stripeWebhookEventState": lease,
    "@/lib/checkoutStockReservationRepairState": repair,
    "@/lib/checkoutSessionLock": { releaseCheckoutLock: async (key, id) => {
      if (key) calls.push(["release", key, id]);
    } },
    "@/lib/prismaRawSqlError": sqlErrors,
    ...(options.lines ? {
      "@/lib/checkoutPaymentIntentRefs": refs,
      "@/lib/orderCheckoutExistingAuthority": { readExistingCheckoutOrder: async () => ({ outcome: options.existing?.[existingReads++] ?? "absent" }) },
      "@/lib/orderPaidCheckoutAuthority": { createOrderFromPaidCheckout: async input => {
        calls.push(["write", input]);
        if (options.writeError) throw options.writeError;
        return { outcome: options.writeOutcome ?? "created" };
      } },
      "@/lib/orderCheckoutPostpaymentAuthority": { readCheckoutPostpaymentProjection: async () => ({ outcome: "blocked" }) },
    } : {}),
    ...(options.checkout ? {
      "@/lib/security": { logSecurityEvent: () => {} },
      "@/lib/checkoutPaymentIntentRefs": refs,
      "@/lib/orderCheckoutExistingAuthority": { readExistingCheckoutOrder: async () => ({
        outcome: "retry", orderId: "order", retryReason: "blocked", sellerUserIds: [],
      }) },
      "@/lib/orderRefundClaimAuthority": { claimBlockedCheckoutOrderRefund: async () => ({
        claimId: "claim", claimGeneration: 2n, source: "BLOCKED_CHECKOUT",
      }) },
      "@/lib/orderRefundProviderReconciliation": {
        resolveOrderRefundProviderOutcome: async () => {
          calls.push(["provider"]);
          return { primaryRefundId: "re_fixture", refundIds: ["re_fixture"] };
        },
      },
      "@/lib/orderRefundRecordAuthority": { orderRefundProviderEvidence: () => ({ refundStatus: "pending" }) },
      "@/lib/orderRefundFinalization": { finalizeBlockedCheckoutOrderRefund: async () => {
        calls.push(["record"]);
        if (options.errors.length) throw options.errors.shift();
        return { restoredActiveListingCount: options.restock ? 1 : 0 };
      } },
      "@/lib/orderRefundReconciliationAuthority": { markOrderRefundClaimAmbiguous: async ({ claim, reason }) =>
        calls.push(["review", claim.claimId, claim.claimGeneration, reason]) },
    } : {}),
    "@/lib/orderPaymentSignedWebhook": payment,
    "@/lib/stripeWebhookSignatureRotation.mjs": signature,
    "@/lib/httpStatus": statuses, "@/lib/requestBody": body, "@/lib/stripeConnectV2": connect,
    "@/lib/stripeWebhookEvents": {
      beginStripeWebhookEvent: async (...args) => {
        calls.push(["reserve", ...args]);
        return { action: options.action ?? "process", claimGeneration: 3n };
      },
      markStripeWebhookEventProcessed: async (...args) => calls.push(["complete", ...args]),
      markStripeWebhookEventFailed: async (id, generation, error) => { failedError = error; calls.push(["fail", id, generation]); },
    },
  });
  const previous = { ...process.env };
  try {
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    delete process.env.STRIPE_WEBHOOK_SECRET_NEXT;
    process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
    const response = POST(new Request("http://localhost", { method: "POST", body: requestBody }));
    const result = await response;
    if (options.expectedError) {
      assert.equal(result.status, 500);
      assert.equal(failedError, options.expectedError);
    }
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

for (const mode of ["single", "cart"]) {
  test(`signed ${mode} completion preserves the charged shipping amount and local pickup decision`, async () => {
    for (const [selectedRateObjectId, display_name, expectedTitle, expectedId, cents] of [
      ["quote-only:" + "x".repeat(255), "Express", "Express", null, 27000],
      ["quote-only:point", "Carrier Pickup Point", "Carrier collection Point", "quote-only:point", 6100],
      ["pickup", undefined, "Local pickup", null, 0],
      ["quote-only:normal", "Ground", "Ground", "quote-only:normal", 6100],
    ]) {
      const metadata = { buyerId: "buyer", checkoutReservationId: "reservation", selectedRateObjectId,
        ...(mode === "cart" ? { cartId: "cart" } : { listingId: "piece" }),
        quotedShippingAmountCents: String(cents), quotedToLine1: "1 Main", quotedToCity: "Austin",
        quotedToState: "TX", quotedToPostalCode: "78701" };
      const lines = [{ id: "li_one", quantity: 2, price: { unit_amount: 5500,
        product: { metadata: { listingId: "piece", cartItemId: "line", variantKey: "oak" } } } }];
      const session = { id: "cs_paid", object: "checkout.session", mode: "payment", livemode: false, status: "complete", payment_status: "paid", currency: "usd",
        metadata, amount_total: 11000 + cents, amount_subtotal: 11000,
        shipping_cost: { amount_subtotal: cents, shipping_rate: { display_name } },
        payment_intent: { id: "pi_paid", latest_charge: { id: "ch_paid", transfer: "tr_paid" } } };
      const { status, calls } = await deliver({ ...event, id: "evt_paid", type: "checkout.session.completed",
        data: { object: session } }, { lines });
      assert.equal(status, 200);
      assert.deepEqual(calls.map(row => row[0]), ["reserve", "write", "complete"]);
      const { provider } = calls[1][1];
      assert.equal(provider.shippingTitle, expectedTitle);
      assert.equal(provider.shippoRateObjectId, expectedId);
      assert.equal(provider.shippingAmountCents, cents);
      assert.equal(provider.chargedTotalCents, 11000 + cents);
      assert.deepEqual(provider.paidItems, [{ sourceKey: mode === "cart" ? "line" : "single:piece",
        listingId: "piece", quantity: 2, unitAmountCents: 5500, variantKey: "oak" }]);
    }
  });
}

test("a blocked checkout holds a mismatched receipt and keeps the signed lease retryable", async () => {
  const checkout = { ...event, id: "evt_checkout", type: "checkout.session.completed",
    data: { object: { id: "cs_fixture", object: "checkout.session", mode: "payment", livemode: false, status: "complete", amount_total: 12999, amount_subtotal: 12999,
      payment_status: "paid", currency: "usd", metadata: {}, payment_intent: {
        id: "pi_example", latest_charge: { id: "ch_example", transfer: "tr_example" },
      } } } };
  const error = { name: "PrismaClientKnownRequestError", code: "P2010", clientVersion: "test", meta: { code: "G1301" } };
  for (const transient of [false, true]) {
    const { calls } = await deliver(checkout, { checkout: true, expectedError: error,
      errors: transient ? [new Error("disconnect"), error] : [error] });
    assert.deepEqual(calls.map(row => row[0]), ["reserve", "provider", "record", ...(transient ? ["record"] : []), "review", "fail"]);
    assert.deepEqual(calls.at(-2), ["review", "claim", 2n, "BLOCKED_CHECKOUT_PROVIDER_AMBIGUOUS"]);
  }
  const stale = await deliver(checkout, { checkout: true, errors: [], restock: true });
  assert.equal(stale.status, 200);
  assert.deepEqual(stale.calls.map(row => row[0]), ["reserve", "provider", "record",
    "popular-listing-tags", "home-featured-maker", "complete"]);
  const retry = await deliver(checkout, { checkout: true, errors: [new Error("disconnect")] });
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.calls.map(row => row[0]), ["reserve", "provider", "record", "record", "complete"]);
});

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

const session = {
  id: "cs_paid", object: "checkout.session", mode: "payment", status: "complete", payment_status: "paid",
  livemode: false, currency: "usd", amount_total: 11000, amount_subtotal: 11000,
  metadata: { buyerId: "buyer", checkoutReservationId: "reservation", checkoutLockKey: "lock", cartId: "cart" },
  payment_intent: { id: "pi_paid", latest_charge: { id: "ch_paid", transfer: "tr_paid" } },
};
const lines = [{ id: "li_one", quantity: 2, price: { unit_amount: 5500,
  product: { metadata: { listingId: "piece", cartItemId: "line", variantKey: "oak" } } } }];
const completion = { ...event, id: "evt_checkout", type: "checkout.session.completed", data: { object: session } };
const pending = { ...session, payment_status: "unpaid" };
const orderRace = { code: "P2002", meta: { target: ["stripeSessionId"] } };
const steps = result => result.calls.map(row => row[0]);

test("a pending checkout stays discoverable until a paid delivery commits the order", async () => {
  let pages = 0;
  const first = await deliver({ ...completion, data: { object: pending } }, {
    lines, page: () => { pages++; return { data: lines, has_more: false }; },
  });
  assert.deepEqual(steps(first), ["reserve", "complete"]);
  assert.equal(pages, 0);
  const paid = await deliver({ ...completion, id: "evt_paid", type: "checkout.session.async_payment_succeeded" }, { lines });
  assert.deepEqual(steps(paid), ["reserve", "write", "release", "complete"]);
  assert.deepEqual(paid.calls[2], ["release", "lock", "cs_paid"]);
  const again = await deliver(completion, { lines, existing: ["complete"] });
  assert.deepEqual(steps(again), ["reserve", "release", "complete"]);
  assert.deepEqual(steps(await deliver(completion, { lines, action: "processed" })), ["reserve"]);
});

for (const [name, patch] of Object.entries({
  "wrong session": { id: "cs_other" }, "different environment": { livemode: true },
  "incomplete": { status: "open" }, "non-payment": { mode: "setup" },
  "paid event ahead of provider": { payment_status: "unpaid" },
})) test("unexpected checkout lookup remains retryable — " + name, async () => {
  const result = await deliver(completion, { lines, session: { ...session, ...patch } });
  assert.equal(result.status, 500);
  assert.deepEqual(steps(result), ["reserve", "fail"]);
});

test("an order write failure leaves the hold for a later retry", async () => {
  const result = await deliver(completion, { lines, writeError: new Error("offline") });
  assert.equal(result.status, 500);
  assert.deepEqual(steps(result), ["reserve", "write", "fail"]);
  assert.deepEqual(steps(await deliver(completion, { lines })), ["reserve", "write", "release", "complete"]);
});

for (const outcome of ["complete", "absent", "processing"]) {
  test("a competing checkout write verifies the committed order before acknowledgment — " + outcome, async () => {
    const result = await deliver(completion, { lines, writeError: orderRace, existing: ["absent", outcome] });
    assert.equal(result.status, outcome === "complete" ? 200 : 500);
    assert.deepEqual(steps(result), outcome === "complete"
      ? ["reserve", "write", "release", "complete"] : ["reserve", "write", "fail"]);
  });
}

test("async success cannot acknowledge a lookup that still shows a pending payment", async () => {
  const result = await deliver({ ...completion, type: "checkout.session.async_payment_succeeded",
    data: { object: pending } }, { lines, session: pending });
  assert.equal(result.status, 500);
  assert.deepEqual(steps(result), ["reserve", "fail"]);
});

test("paid checkout reads every line page once before writing the order", async () => {
  const cursors = [];
  const result = await deliver(completion, { lines, page: (id, params) => {
    assert.equal(id, session.id);
    cursors.push(params.starting_after);
    const first = cursors.length === 1;
    return { data: [{ id: first ? "li_one" : "li_two", quantity: 1,
      price: { unit_amount: 5500, product: { metadata: { listingId: "piece",
        cartItemId: first ? "line" : "other", variantKey: first ? "oak" : "ash" } } } }], has_more: first };
  } });
  assert.deepEqual(cursors, [undefined, "li_one"]);
  assert.deepEqual(steps(result), ["reserve", "write", "release", "complete"]);
  assert.deepEqual(result.calls[1][1].provider.paidItems.map(item => item.sourceKey), ["line", "other"]);
});

for (const [name, last] of Object.entries({
  "duplicate": { data: lines, has_more: false },
  "empty": { data: [], has_more: false },
  "missing cursor": { data: [{ ...lines[0], id: undefined }], has_more: true },
  "missing pagination flag": { data: [{ ...lines[0], id: "li_two" }] },
})) test("incomplete paid items keep checkout retryable — " + name, async () => {
  let reads = 0;
  const result = await deliver(completion, { lines, page: () => {
    if (++reads > 2) throw new Error("unexpected extra read");
    return reads === 1 ? { data: lines, has_more: true } : last;
  } });
  assert.equal(reads, 2);
  assert.equal(result.status, 500);
  assert.deepEqual(steps(result), ["reserve", "fail"]);
});

for (const outcome of ["complete", "absent", "processing", "retry"]) {
  test("database replay verifies the order and outstanding refund state — " + outcome, async () => {
    const result = await deliver(completion, { lines, writeOutcome: "replayed", existing: ["absent", outcome] });
    assert.equal(result.status, outcome === "complete" ? 200 : 500);
    assert.deepEqual(steps(result), outcome === "complete"
      ? ["reserve", "write", "release", "complete"] : ["reserve", "write", "fail"]);
  });
}

test("a different unique constraint cannot acknowledge a checkout", async () => {
  const result = await deliver(completion, { lines, existing: ["absent", "complete"],
    writeError: { code: "P2002", meta: { target: ["orderNumber"] } } });
  assert.equal(result.status, 500);
  assert.deepEqual(steps(result), ["reserve", "write", "fail"]);
});

test("a paid session with no lines cannot create an order", async () => {
  const result = await deliver(completion, { lines: [] });
  assert.equal(result.status, 500);
  assert.deepEqual(steps(result), ["reserve", "fail"]);
});
