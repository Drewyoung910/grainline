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

function delivery(type, session, { lookup, retrieve, restore, lines = [], extra } = {}) {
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
      retrieve, listLineItems: async () => { calls.push("lines"); return { data: lines }; },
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
    ...extra?.(calls),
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

const refs = { paymentIntentId: "pi_1", stripeChargeId: "ch_1", stripeApplicationFeeId: null, stripeTransferId: "tr_1" };
const claim = { claimId: "claim" };
const stripeRefund = { primaryRefundId: "re_1", refundIds: ["re_1"] };

// The order was paid, but its buyer, maker or piece became ineligible.
function blocked({ fresh = false, payment = refs, ports = {} } = {}) {
  const seen = [], alerts = [];
  const step = (name, result) => async input => {
    seen.push([name, input]);
    const next = ports[name];
    return next ? next(input, seen.filter(([n]) => n === name).length) : result;
  };
  const d = delivery("checkout.session.completed", { payment_status: "paid" }, {
    lookup: async () => fresh ? { outcome: "absent" }
      : { outcome: "retry", orderId: "order", retryReason: "seller_banned", sellerUserIds: ["maker"] },
    retrieve: async () => ({ id: "cs_fixture", payment_status: "paid", currency: "usd", amount_total: 12_000,
      amount_subtotal: 10_000, metadata: { buyerId: "buyer", listingId: "piece", checkoutReservationId: "hold" } }),
    lines: [{ quantity: 1, price: { unit_amount: 10_000, product: { metadata: { listingId: "piece" } } } }],
    extra: () => ({
      "@sentry/nextjs": { captureException() {}, captureMessage: message => alerts.push(message) },
      "@/lib/security": { logSecurityEvent: (_, { userId, reason }) => seen.push(["logged", { userId, reason }]) },
      "@/lib/checkoutPaymentIntentRefs": { assertCheckoutPaymentReference() {}, resolveCheckoutPaymentIntentRefs: async () => payment },
      "@/lib/shippingQuoteState": { isPickupRateObjectId: () => false },
      "@/lib/orderPaidCheckoutAuthority": { createOrderFromPaidCheckout: step("create",
        { outcome: "created", orderId: "order", invalidReason: "seller_banned", invalidSellerUserIds: ["maker"] }) },
      "@/lib/orderCheckoutPostpaymentAuthority": { readCheckoutPostpaymentProjection: step("confirm order", { outcome: "blocked" }) },
      "@/lib/blockedCheckoutTransferAuthority": { bindBlockedCheckoutTransfer: step("bind") },
      "@/lib/orderLegacyRefundLockAuthority": { releaseBlockedCheckoutLegacyRefundLock: step("release") },
      "@/lib/orderRefundClaimAuthority": { claimBlockedCheckoutOrderRefund: step("claim", claim) },
      "@/lib/orderRefundProviderReconciliation": {
        resolveOrderRefundProviderOutcome: step("stripe", stripeRefund),
        isOrderRefundProviderReconciliationRequiredError: error => error.unknown === true,
      },
      "@/lib/orderRefundRecordAuthority": { orderRefundProviderEvidence: value => {
        if (value.bad) throw new Error("bad evidence");
        return { refundId: value.primaryRefundId };
      } },
      "@/lib/orderRefundFinalization": { finalizeBlockedCheckoutOrderRefund: step("save", { orderId: "order" }) },
      "@/lib/orderRefundReconciliationAuthority": { markOrderRefundClaimAmbiguous: step("mark unknown") },
      "@/lib/orderCheckoutRefundReviewAuthority": { recordCheckoutRefundReview: step("review", "recorded") },
    }),
  });
  return { ...d, seen, alerts, names: () => seen.map(([name, input]) => name === "review" ? "review: " + input.action : name) };
}
const done = d => d.calls.includes("processed") && !d.calls.includes("failed");
const fail = extra => { throw Object.assign(new Error("offline"), extra); };

test("a blocked checkout is refunded in full once and saved, on first delivery or retry", async () => {
  for (const fresh of [true, false]) {
    const d = blocked({ fresh });
    assert.equal((await d.run()).status, 200);
    assert.deepEqual(d.names(), [...(fresh ? ["create"] : []), "logged", "bind", "release", "claim", "stripe", "save"]);
    const at = name => d.seen.find(([n]) => n === name)[1];
    assert.equal(at("bind").transferId, "tr_1");
    assert.equal(at("claim").expectedAmountCents, 12_000);
    assert.deepEqual(at("save"), { orderId: "order", claim, evidence: { refundId: "re_1" } });
    assert.ok(done(d));
  }
});

test("a blocked checkout refund never reaches Stripe until the maker's transfer is known", async () => {
  for (const missing of ["stripeChargeId", "stripeTransferId"]) {
    const d = blocked({ payment: { ...refs, [missing]: null } });
    assert.equal((await d.run()).status, 500);
    assert.deepEqual(d.names(), ["logged"]);
    assert.ok(!done(d));
  }
  const noPayment = blocked({ payment: { ...refs, paymentIntentId: null } });
  assert.equal((await noPayment.run()).status, 200);
  assert.deepEqual(noPayment.names(), ["logged", "review: missing_payment_intent"]);
});

test("a save that fails after Stripe refunded is saved again without a second refund", async () => {
  const once = blocked({ ports: { save: (_, n) => n === 1 ? fail() : { orderId: "order" } } });
  assert.equal((await once.run()).status, 200);
  assert.deepEqual(once.names().slice(-3), ["stripe", "save", "save"]);
  assert.ok(done(once));

  const still = blocked({ ports: { save: () => fail() } });
  assert.equal((await still.run()).status, 500);
  // No staff "provider failure": the money has already gone back.
  assert.deepEqual(still.names().slice(-3), ["stripe", "save", "save"]);
  assert.ok(!done(still));

  const badEvidence = blocked({ ports: { stripe: () => ({ ...stripeRefund, bad: true }) } });
  assert.equal((await badEvidence.run()).status, 500);
  assert.equal(badEvidence.names().at(-1), "stripe");
  assert.ok(!done(badEvidence));

  const unsaved = blocked({ ports: { save: () => null } });
  assert.equal((await unsaved.run()).status, 500);
  assert.ok(!done(unsaved));
});

test("an unclear or missing refund reply stays retryable and is never saved as refunded", async () => {
  const unnamed = blocked({ ports: { stripe: () => ({ primaryRefundId: null, refundIds: [] }) } });
  assert.equal((await unnamed.run()).status, 500);
  assert.equal(unnamed.names().at(-1), "stripe");
  const lost = blocked({ ports: { stripe: () => fail({ unknown: true }) } });
  assert.equal((await lost.run()).status, 500);
  assert.deepEqual(lost.names().slice(-2), ["stripe", "mark unknown"]);
  assert.deepEqual(lost.seen.at(-1)[1], { claim, reason: "BLOCKED_CHECKOUT_PROVIDER_AMBIGUOUS" });
  const refused = blocked({ ports: { stripe: () => fail() } });
  assert.equal((await refused.run()).status, 500);
  assert.equal(refused.names().at(-1), "stripe");
  for (const d of [unnamed, lost, refused]) assert.ok(!done(d));
});

test("a refund that never started asks for staff review, and a claim held elsewhere is left alone", async () => {
  for (const name of ["release", "claim"]) {
    const d = blocked({ ports: { [name]: () => fail() } });
    assert.equal((await d.run()).status, 500);
    assert.deepEqual(d.names().slice(-2), [name, "review: provider_failure"]);
    assert.ok(!done(d));
  }
  const held = blocked({ ports: { claim: () => null } });
  assert.equal((await held.run()).status, 200);
  assert.deepEqual(held.names().slice(-2), ["claim", "review: claim_conflict"]);
  assert.deepEqual(held.alerts, []);
  const disputed = blocked({ ports: { claim: () => null, review: () => "open_dispute" } });
  await disputed.run();
  assert.match(disputed.alerts.join(), /open Stripe dispute/);
});

test("makers hear about low stock once per piece, only at one or two left", async () => {
  const item = (id, listingId, currentStockQuantity, listingType = "IN_STOCK") => ({
    id, listingId, currentStockQuantity, quantity: 1, priceCents: 100, snapshot: { title: listingId, listingType },
  });
  const notices = [];
  const d = delivery("checkout.session.completed", { payment_status: "paid" }, {
    lookup: async () => ({ outcome: "complete" }),
    extra: () => ({
      "@/lib/orderCheckoutPostpaymentAuthority": { readCheckoutPostpaymentProjection: async () => ({ outcome: "ready",
        projection: { orderId: "order", buyerId: "buyer", sellerUserId: "maker", items: [
          item("2", "last", 1), item("1", "last", 1), item("3", "two", 2), item("4", "three", 3),
          item("5", "gone", 0), item("6", "unknown", null), item("7", "custom", 1, "MADE_TO_ORDER"),
        ] } }) },
      "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: {} },
      "@/lib/notifications": { createNotificationOrThrow: async n => notices.push(n), shouldSendEmail: async () => false },
      "@/lib/shippingQuoteState": { isPickupRateObjectId: () => false },
      "@/lib/email": { renderOrderConfirmedBuyerEmail: () => ({}) },
      "@/lib/emailOutbox": { enqueueEmailOutboxOnce: async () => ({ created: true }) },
      "@/lib/emailOutboxImmediate": { processNewlyEnqueuedEmailOutboxJob: async () => {} },
    }),
  });
  assert.equal((await d.run()).status, 200);
  assert.deepEqual(notices.filter(n => n.type === "LOW_STOCK").map(n => [n.userId, n.title, n.sourceId, n.body]), [
    ["maker", "last is running low", "1", "Only 1 left in stock"],
    ["maker", "two is running low", "3", "Only 2 left in stock"],
  ]);
});
