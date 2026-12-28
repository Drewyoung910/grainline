import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import Stripe from "stripe";
import ts from "typescript";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as payments from "../src/lib/makerBalancePayment.ts";
import * as handles from "../src/lib/checkoutSessionHandle.ts";
import * as redirect from "../src/lib/stripeRedirect.ts";
import * as signature from "../src/lib/stripeWebhookSignatureRotation.mjs";
import * as webhookState from "../src/lib/stripeWebhookState.ts";
import * as textLength from "../src/lib/textLength.ts";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const createdAt = new Date("2026-12-28T15:00:00Z");
const row = (extra = {}) => ({ id: "pay_row_1", amountCents: 431, currency: "usd", createdAt, sessionId: null, ...extra });
const page = (extra = {}) => ({ id: "cs_1", url: "https://checkout.stripe.com/c/1", status: "open", payment_status: "unpaid", mode: "payment",
  amount_total: 431, currency: "usd", metadata: { makerBalancePaymentId: "pay_row_1" }, payment_intent: null, ...extra });
const paid = { status: "complete", payment_status: "paid", payment_intent: "pi_1" };
const expired = { status: "expired" };

function world({ rows, session = page(), bound = true }) {
  const w = { created: [], finished: [], bound: [] };
  w.stripe = { checkout: { sessions: {
    create: async (params, options) => { w.created.push([params, options]); return session; },
    retrieve: async id => { w.asked = id; return session; },
  } } };
  w.store = { start: async actor => { assert.equal(actor, "me"); return rows.shift() ?? null; },
    bind: async (...args) => { w.bound.push(args); return bound; },
    finish: async (...args) => { w.finished.push(args); return args[2]; } };
  w.start = () => payments.startMakerBalancePayment("me", "https://site.test", w.stripe, w.store);
  return w;
}

test("a maker gets one Stripe page for exactly what the database held", async () => {
  const w = world({ rows: [row()] });
  assert.equal(await w.start(), "https://checkout.stripe.com/c/1");
  const [params, options] = w.created[0];
  assert.deepEqual([params.mode, params.payment_method_types, params.line_items[0].price_data.unit_amount, params.line_items[0].quantity],
    ["payment", ["card"], 431, 1]);
  assert.deepEqual(params.metadata, { makerBalancePaymentId: "pay_row_1" });
  assert.equal(params.expires_at, createdAt.getTime() / 1000 + 2700);
  assert.equal(params.success_url, "https://site.test/dashboard/balance?paid=1");
  assert.equal(params.transfer_data, undefined);
  assert.equal(options.idempotencyKey, "maker-balance-payment:pay_row_1");
  assert.deepEqual(w.bound, [["pay_row_1", "cs_1"]]);
  // A double click sends Stripe the very same request.
  const again = world({ rows: [row()] });
  await again.start();
  assert.deepEqual(again.created, w.created);
  assert.equal(await world({ rows: [] }).start(), null);
});

test("no link is given unless the page was saved and matches", async () => {
  for (const options of [{ bound: false }, { session: page({ amount_total: 430 }) }, { session: page({ url: null }) }, { session: page({ id: "bad" }) }]) {
    await assert.rejects(world({ rows: [row()], ...options }).start(), /Could not save/);
  }
});

test("an open page is reused, a finished one is settled first", async () => {
  const saved = row({ sessionId: "cs_1" });
  const open = world({ rows: [saved] });
  assert.equal(await open.start(), "https://checkout.stripe.com/c/1");
  assert.deepEqual([open.asked, open.created], ["cs_1", []]);
  const done = world({ rows: [saved], session: page(paid) });
  assert.equal(await done.start(), null);
  assert.deepEqual(done.finished, [["pay_row_1", "cs_1", "PAID", 431, "pi_1"]]);
  assert.deepEqual(done.created, []);
  const old = world({ rows: [saved, row({ id: "pay_row_2" })], session: page(expired) });
  old.stripe.checkout.sessions.create = async params => { old.created.push(params); return page({ id: "cs_2", url: "https://checkout.stripe.com/c/2" }); };
  assert.equal(await old.start(), "https://checkout.stripe.com/c/2");
  assert.deepEqual(old.finished, [["pay_row_1", "cs_1", "EXPIRED", 431, null]]);
  await assert.rejects(world({ rows: [saved], session: page({ status: "complete" }) }).start(), /still processing/);
  // Two finished pages in a row stop rather than loop.
  assert.equal(await world({ rows: [saved, saved, saved], session: page(expired) }).start(), null);
});

test("only a page that matches the saved payment can settle it", async () => {
  for (const change of [{ id: "cs_2" }, { metadata: { makerBalancePaymentId: "other" } }, { metadata: null }, { amount_total: 430 }]) {
    const w = world({ rows: [row({ sessionId: "cs_1" })], session: page({ ...paid, ...change }) });
    await assert.rejects(w.start(), /does not match/, JSON.stringify(change));
    assert.deepEqual(w.finished, []);
  }
});

test("a payment counts only when Stripe says it is complete and paid", () => {
  const read = change => payments.makerBalancePaymentResult(page(change));
  assert.deepEqual(read(paid), { outcome: "PAID", amountCents: 431, paymentIntentId: "pi_1" });
  assert.equal(read({ ...paid, payment_intent: { id: "pi_2" } }).paymentIntentId, "pi_2");
  assert.equal(read({}), null);
  assert.equal(read({ status: "complete" }), null);
  assert.equal(read(expired).outcome, "EXPIRED");
  for (const change of [{ ...paid, status: "open" }, { ...paid, status: "expired" }, { payment_status: "no_payment_required", status: "complete" },
    { status: null }, { ...paid, payment_intent: null }, { ...paid, payment_intent: "ch_1" }, { ...paid, currency: "cad" }, { ...paid, amount_total: 0 },
    { ...paid, amount_total: null }, { ...paid, mode: "setup" }, { ...paid, id: "x" }]) {
    assert.throws(() => read(change), payments.MakerBalancePaymentError, JSON.stringify(change));
  }
  assert.equal(payments.makerBalancePaymentId({ buyerId: "b" }), null);
  assert.throws(() => payments.makerBalancePaymentId({ makerBalancePaymentId: "" }), /marker is invalid/);
});

// The real webhook, with a signed event.
const route = ts.transpileModule(readFileSync("src/app/api/stripe/webhook/route.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const webhooks = new Stripe("sk_test_fixture").webhooks;
async function deliver(type, session, finish = async (...args) => args[2]) {
  const calls = [];
  const payload = JSON.stringify({ id: "evt_1", type, created: Math.floor(Date.now() / 1000), data: { object: { object: "checkout.session", ...session } } });
  const header = webhooks.generateTestHeaderString({ payload, secret: "whsec_x" });
  const ports = {
    "next/headers": { headers: async () => new Headers({ "stripe-signature": header }) }, "next/server": { NextResponse: Response },
    "@sentry/nextjs": { captureException() {}, captureMessage() {} }, "@/lib/stripe": { stripe: { webhooks } },
    "@/lib/stripeWebhookSignatureRotation.mjs": signature, "@/lib/stripeWebhookState": webhookState, "@/lib/checkoutSessionHandle": handles,
    "@/lib/httpStatus": { HTTP_STATUS }, "@/lib/requestBody": { readBoundedText: r => r.text() }, "@/lib/stripeConnectV2": { stripeWebhookCreatedSeconds: n => n },
    "@/lib/stripeWebhookEvents": { beginStripeWebhookEvent: async () => ({ action: "process", claimGeneration: 1n }),
      markStripeWebhookEventFailed: async () => calls.push("failed"), markStripeWebhookEventProcessed: async () => calls.push("processed") },
    "@/lib/makerBalancePayment": payments,
    "@/lib/makerBalanceAuthority": { makerBalancePaymentStore: { finish: async (...args) => { calls.push(args); return finish(...args); } } },
    "@/lib/orderCheckoutExistingAuthority": { readExistingCheckoutOrder: async () => { calls.push("ORDER"); return { outcome: "complete" }; } },
    "@/lib/orderCheckoutPostpaymentAuthority": { readCheckoutPostpaymentProjection: async () => ({ outcome: "blocked" }) },
    "@/lib/checkoutStockReservationRepairState": { requireUnpaidExpiry() {} },
    "@/lib/checkoutStockRestore": { restoreUnorderedCheckoutStockOnce: async () => calls.push("STOCK") },
    "@/lib/checkoutSessionLock": { releaseCheckoutLock: async () => true }, "@/lib/emailOutboxSanitize": { sanitizeEmailOutboxError: () => "x" },
    "@/lib/webhookFailureSpike": { recordWebhookFailureSpike: async () => {} },
  };
  const out = {};
  new Function("exports", "require", "process", "console", route)(out, name => ports[name] ?? {}, { env: { STRIPE_WEBHOOK_SECRET: "whsec_x" } }, { error() {} });
  return { calls, status: (await out.POST(new Request("https://x.test", { method: "POST", body: payload }))).status };
}

test("the webhook records a balance payment and never touches orders or stock", async () => {
  const done = await deliver("checkout.session.completed", page(paid));
  assert.deepEqual(done, { status: 200, calls: [["pay_row_1", "cs_1", "PAID", 431, "pi_1"], "processed"] });
  const gone = await deliver("checkout.session.expired", page(expired));
  assert.deepEqual(gone, { status: 200, calls: [["pay_row_1", "cs_1", "EXPIRED", 431, null], "processed"] });
  const down = await deliver("checkout.session.completed", page(paid), async () => { throw new Error("database"); });
  assert.deepEqual([down.status, down.calls.at(-1)], [500, "failed"]);
  for (const bad of [page({ ...paid, metadata: { makerBalancePaymentId: "" } }), page({ status: "complete" })]) {
    assert.deepEqual(await deliver("checkout.session.completed", bad), { status: 500, calls: ["failed"] });
  }
});

test("ordinary sales still go through the order path", async () => {
  assert.deepEqual((await deliver("checkout.session.completed", page({ ...paid, metadata: { buyerId: "b" } }))).calls, ["ORDER", "processed"]);
  assert.deepEqual((await deliver("checkout.session.completed", page({ ...paid, metadata: null }))).calls, ["ORDER", "processed"]);
  assert.deepEqual((await deliver("checkout.session.expired", page({ ...expired, metadata: {} }))).calls, ["STOCK", "processed"]);
});

test("the pay request needs a signed-in, active maker and hides Stripe's errors", async () => {
  const post = async ({ signedIn = true, origin = null, allowed = true, account, start = async () => "https://checkout.stripe.com/c/1" } = {}) => {
    const seen = [];
    const json = (body, init) => Response.json(body, init);
    const { POST } = loadWithStubs("src/app/api/seller/balance/pay/route.ts", {
      "@clerk/nextjs/server": { auth: async () => ({ userId: signedIn ? "clerk" : null }) }, "@/lib/httpStatus": { HTTP_STATUS },
      "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => origin }, "@/lib/appBaseUrl": { APP_BASE_URL: "https://site.test" },
      "@/lib/ratelimit": { safeRateLimit: async () => ({ success: allowed }), rateLimitResponse: () => json({}, { status: 429 }) },
      "@/lib/privateResponse": { privateJson: json, privateResponse: r => r }, "@/lib/stripe": { stripe: {} }, "@/lib/makerBalanceAuthority": { makerBalancePaymentStore: {} },
      "@/lib/ensureUser": { ensureUserByClerkId: async () => { if (account) throw account; return { id: "me" }; } },
      "@/lib/apiAccountAccess": { accountAccessErrorResponse: e => e.banned ? json({}, { status: 403 }) : null },
      "@/lib/serverErrorLogger": { logServerError: () => seen.push("logged") },
      "@/lib/makerBalancePayment": { startMakerBalancePayment: async (...args) => { seen.push(args.slice(0, 2)); return start(); } },
    });
    const reply = await POST(new Request("https://site.test", { method: "POST" }));
    return { status: reply.status, body: await reply.json(), seen };
  };
  const ok = await post();
  assert.deepEqual(ok, { status: 200, body: { url: "https://checkout.stripe.com/c/1" }, seen: [["me", "https://site.test"]] });
  for (const [options, status] of [[{ origin: "x" }, 403], [{ signedIn: false }, 401], [{ allowed: false }, 429], [{ account: { banned: true } }, 403]]) {
    const refused = await post(options);
    assert.deepEqual([refused.status, refused.seen], [status, []]);
  }
  assert.equal((await post({ start: async () => null })).status, 409);
  const failed = await post({ start: async () => { throw new Error("acct_private"); } });
  assert.deepEqual([failed.status, failed.seen.at(-1)], [503, "logged"]);
  assert.doesNotMatch(JSON.stringify(failed.body), /acct_|haven.t been charged/);
  assert.equal(redirect.safeStripeRedirectUrl("https://checkout.stripe.com/c/1"), "https://checkout.stripe.com/c/1");
  assert.equal(redirect.safeStripeRedirectUrl("https://checkout.stripe.com.evil.test/"), null);
});

test("saved payments from the database are checked", async () => {
  let reply;
  const db = { $queryRaw: async query => { db.last = query.values; return [{ result: reply }]; } };
  const { makerBalancePaymentStore: store, staleMakerBalancePayment: stale } = loadWithStubs("src/lib/makerBalanceAuthority.ts", {
    "@prisma/client": { Prisma: { sql: (strings, ...values) => ({ values }) } }, "@/lib/db": { prisma: db }, "@/lib/textLength": textLength });
  const say = (value, call) => { reply = value; return call(); };
  const json = { ...row(), createdAt: createdAt.toISOString() };
  assert.equal(await say(null, () => store.start("me")), null);
  assert.deepEqual(await say(json, () => store.start("me")), row());
  for (const change of [{ id: "" }, { amountCents: 0 }, { currency: "US" }, { createdAt: "x" }, { createdAt: 5 }, { sessionId: "x" }, { sessionId: undefined }]) {
    await assert.rejects(say({ ...json, ...change }, () => store.start("me")), /Maker balance/, JSON.stringify(change));
  }
  await assert.rejects(say([], () => store.start("me")), /Maker balance/);
  assert.equal(await say(true, () => store.bind("p", "cs_1")), true);
  assert.equal(await say(null, () => store.bind("p", "cs_1")), false);
  assert.equal(await say("PAID", () => store.finish("p", "cs_1", "PAID", 431, "pi_1")), "PAID");
  assert.deepEqual(db.last, ["p", "cs_1", "PAID", 431, "pi_1"]);
  await assert.rejects(say("EXPIRED", () => store.finish("p", "cs_1", "PAID", 431, "pi_1")), /payment outcome/);
  assert.equal(await say(null, () => stale()), null);
  assert.equal((await say({ ...json, sessionId: "cs_1" }, () => stale())).sessionId, "cs_1");
  await assert.rejects(say(json, () => stale()), /payment page/);
});
