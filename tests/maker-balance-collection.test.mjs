import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { collectMakerBalance } from "../src/lib/makerBalanceCollection.ts";
import * as money from "../src/lib/money.ts";
import * as textLength from "../src/lib/textLength.ts";

const claim = (extra = {}) => ({
  orderId: "order_1", generation: 1, attempts: 1, transferId: "tr_1", currency: "usd", reservedCents: 2000, savedCents: null, savedAgeMs: null, ...extra,
});

// Stripe keeps the transfer, remembers keys and can lose or refuse a reply.
function world({ transfer = {}, loseReply = false, refuse = false, saves = true, failFinish = 0 } = {}) {
  const w = { reversals: [], keys: new Map(), used: [], saved: null, finished: [], reads: 0 };
  const reversed = () => w.reversals.reduce((sum, r) => sum + r.amount, 0);
  w.stripe = { transfers: {
    retrieve: async id => { w.reads += 1; return { id, amount: 9000, amount_reversed: reversed(), currency: "usd", ...transfer }; },
    listReversals: async () => ({ data: w.reversals, has_more: false }),
    createReversal: async (id, params, options) => {
      assert.equal(id, "tr_1");
      assert.equal(w.saved, params.amount, "amount saved before Stripe is asked");
      w.used.push(options.idempotencyKey);
      if (refuse || params.amount > (transfer.amount ?? 9000) - reversed()) throw new Error("refused for acct_private");
      if (!w.keys.has(options.idempotencyKey)) {
        const made = { id: "trr_" + (w.reversals.length + 1), currency: "usd", source_refund: null, ...params };
        w.reversals.push(made); w.keys.set(options.idempotencyKey, made);
      }
      if (loseReply) { loseReply = false; throw new Error("socket hang up"); }
      return w.keys.get(options.idempotencyKey);
    },
  } };
  w.store = {
    saveAmount: async (_, cents) => { if (saves) w.saved = cents; return saves; },
    finish: async (_, ...rest) => { if (failFinish-- > 0) throw new Error("database down"); w.finished.push(rest); return rest[0]; },
  };
  w.run = extra => collectMakerBalance(claim(extra), w.stripe, w.store);
  return w;
}

test("a sale pays the held amount once, marked for its order", async () => {
  const w = world();
  assert.equal((await w.run()).outcome, "TAKEN");
  assert.deepEqual(w.finished, [["TAKEN", "trr_1", null]]);
  assert.deepEqual(w.reversals.map(r => [r.amount, r.metadata]), [[2000, { orderId: "order_1", reason: "maker_balance" }]]);
  assert.deepEqual(w.used, ["maker-balance:order_1"]);
});

test("it takes only what the sale has left, and nothing from an empty one", async () => {
  const some = world({ transfer: { amount: 1500 } });
  assert.equal((await some.run()).outcome, "TAKEN");
  assert.equal(some.reversals[0].amount, 1500);
  const none = world({ transfer: { amount: 900, amount_reversed: 900 } });
  assert.equal((await none.run()).outcome, "RELEASED");
  assert.deepEqual([none.saved, none.used], [null, []]);
});

test("an unexpected transfer or a lost claim moves nothing", async () => {
  for (const transfer of [{ id: "tr_2" }, { currency: "cad" }, { amount_reversed: 9001 }, { amount: NaN }]) {
    const w = world({ transfer });
    assert.equal((await w.run()).outcome, "RETRY", JSON.stringify(transfer));
    assert.deepEqual([w.saved, w.used], [null, []]);
    assert.match(w.finished[0][2], /does not match/);
  }
  const lost = world({ saves: false });
  assert.equal((await lost.run()).outcome, "RETRY");
  assert.deepEqual(lost.used, []);
});

test("a lost reply or a failed save is found, not paid twice", async () => {
  const lost = world({ loseReply: true });
  assert.equal((await lost.run()).outcome, "RETRY");
  lost.keys.clear();
  assert.equal((await lost.run({ attempts: 2, savedAgeMs: 600_000, savedCents: lost.saved })).outcome, "TAKEN");
  assert.equal(lost.reversals.length, 1);
  // The second try reuses the saved amount. It must not measure the transfer again.
  assert.equal(lost.reads, 1);

  const unsaved = world({ failFinish: 1 });
  await assert.rejects(unsaved.run(), /database down/);
  assert.equal((await unsaved.run({ attempts: 2, savedAgeMs: 600_000, savedCents: unsaved.saved })).outcome, "TAKEN");
  assert.equal(unsaved.reversals.length, 1);
});

test("an unanswered payment keeps one key and its hold for a day, then frees the debt for the next sale", async () => {
  const w = world({ refuse: true });
  assert.equal((await w.run()).outcome, "RETRY");
  assert.doesNotMatch(w.finished[0][2], /acct_/);
  const hour = 3_600_000;
  for (const [savedAgeMs, outcome, asked] of [[600_000, "RETRY", 2], [23 * hour, "RETRY", 2], [25 * hour, "RELEASED", 2]]) {
    assert.equal((await w.run({ attempts: 9, savedCents: 2000, savedAgeMs })).outcome, outcome);
    assert.equal(w.used.length, asked);
  }
  assert.deepEqual([...new Set(w.used)], ["maker-balance:order_1"]);
  // A payment that shows up later is still found.
  const late = world({ loseReply: true });
  await late.run();
  assert.equal((await late.run({ attempts: 9, savedCents: 2000, savedAgeMs: 90 * hour })).outcome, "TAKEN");
  assert.equal(late.reversals.length, 1);
});

test("this order's own fee is never mistaken for a debt payment", async () => {
  const w = world();
  w.reversals.push({ id: "trr_fee", amount: 2000, currency: "usd", metadata: { orderId: "order_1", reason: "stripe_fees" } });
  assert.equal((await w.run()).outcome, "TAKEN");
  assert.deepEqual(w.reversals.map(r => r.metadata.reason), ["stripe_fees", "maker_balance"]);
});

test("a Stripe deduction that does not match exactly is never recorded as this payment", async () => {
  const right = { id: "trr_1", amount: 2000, currency: "usd", source_refund: null, metadata: { orderId: "order_1", reason: "maker_balance" } };
  for (const change of [{ id: "re_1" }, { amount: 1999 }, { currency: "cad" }, { source_refund: "re_1" }]) {
    const w = world();
    w.reversals.push({ ...right, ...change });
    assert.equal((await w.run({ attempts: 2, savedAgeMs: 600_000, savedCents: 2000 })).outcome, "RETRY", JSON.stringify(change));
    assert.deepEqual(w.used, []);
  }
  const other = world();
  other.reversals.push({ ...right, metadata: { ...right.metadata, orderId: "order_2" } });
  assert.equal((await other.run()).outcome, "TAKEN");
  assert.equal(other.reversals.length, 2);
});

const replies = [];
const db = { $queryRaw: async query => { db.last = query; return replies.shift(); } };
const authority = loadWithStubs("src/lib/makerBalanceAuthority.ts", {
  "@prisma/client": { Prisma: { sql: (strings, ...values) => ({ text: strings.join("?"), values }) } },
  "@/lib/db": { prisma: db }, "@/lib/textLength": textLength,
});
const ask = (rows, call) => { replies.length = 0; replies.push(rows); return call(); };
const one = result => [{ result }];

test("claims and answers from the database are checked before money moves", async () => {
  const good = claim();
  assert.equal(await ask(one(null), () => authority.claimMakerBalance()), null);
  assert.deepEqual(await ask(one(good), () => authority.claimMakerBalance()), good);
  const saved = await ask(one({ ...good, savedCents: 2000, savedAgeMs: 5 }), () => authority.claimMakerBalance());
  assert.deepEqual([saved.savedCents, saved.savedAgeMs], [2000, 5]);
  for (const savedAgeMs of [undefined, null, -1, 1.5, "5"]) {
    await assert.rejects(ask(one({ ...good, savedCents: 2000, savedAgeMs }), () => authority.claimMakerBalance()), /Maker balance/);
  }
  for (const change of [{ orderId: "a/b" }, { generation: 0 }, { attempts: "1" }, { transferId: "ch_1" }, { currency: "USD" },
    { reservedCents: 0 }, { reservedCents: null }, { savedCents: 0 }, { savedCents: 2001 }, { savedCents: undefined }]) {
    await assert.rejects(ask(one({ ...good, ...change }), () => authority.claimMakerBalance()), /Maker balance/, JSON.stringify(change));
  }
  for (const rows of [[], one([]), one("x"), [...one(good), ...one(good)]]) {
    await assert.rejects(ask(rows, () => authority.claimMakerBalance()), /Maker balance/);
  }
  const { saveAmount, finish } = authority.makerBalanceStore;
  assert.equal(await ask(one(true), () => saveAmount(good, 1500)), true);
  assert.deepEqual(db.last.values, ["order_1", 1, 1500]);
  assert.equal(await ask(one("true"), () => saveAmount(good, 1500)), false);
  for (const outcome of ["TAKEN", "RETRY", "RELEASED", "STALE"]) assert.equal(await ask(one(outcome), () => finish(good, "TAKEN", "trr_1", null)), outcome);
  assert.deepEqual(db.last.values, ["order_1", 1, "TAKEN", "trr_1", null]);
  await assert.rejects(ask(one(null), () => finish(good, "TAKEN", "trr_1", null)), /outcome is invalid/);
  assert.equal(await ask(one(0), () => authority.makerBalancePaidByOrder("me", "o")), 0);
  assert.equal(await ask(one(650), () => authority.makerBalancePaidByOrder("me", "o")), 650);
  for (const bad of [-1, null, "1"]) await assert.rejects(ask(one(bad), () => authority.makerBalancePaidByOrder("me", "o")), /order payment/);
});

function cron({ fees = [], balances = [], payments = [], authorized = true, acquired = true, balanceError } = {}) {
  const log = { order: [], done: null, failed: null, alerts: [] };
  const { GET } = loadWithStubs("src/app/api/cron/maker-fees/route.ts", {
    "next/server": { NextResponse: Response }, "@/lib/httpStatus": { HTTP_STATUS: { UNAUTHORIZED: 401, INTERNAL_SERVER_ERROR: 500 } },
    "@sentry/nextjs": { captureMessage: m => log.alerts.push(m), captureException: () => log.alerts.push("exception") },
    "@/lib/cronAuth": { verifyCronRequest: () => authorized },
    "@/lib/cronMonitor": { withSentryCronMonitor: (_, __, run) => run() },
    "@/lib/cronRun": { beginCronRun: async () => ({ acquired }), completeCronRun: async (_, r) => { log.done = r; },
      failCronRun: async (_, e) => { log.failed = e.message; }, skippedCronRunResponse: () => ({ skipped: true }) },
    "@/lib/makerFeeAuthority": { claimMakerFee: async () => { log.order.push("fee"); return fees.shift() ?? null; } },
    "@/lib/makerFeeProvider": { settleMakerFee: async c => c },
    "@/lib/makerBalanceAuthority": { claimMakerBalance: async () => {
      log.order.push("balance"); if (balanceError) throw balanceError; return balances.shift() ?? null; },
      staleMakerBalancePayment: async () => { log.order.push("payment"); return payments.shift() ?? null; } },
    "@/lib/makerBalancePayment": { reconcileMakerBalancePayment: async p => { if (p.error) throw p.error; return p; } },
    "@/lib/makerBalanceCollection": { collectMakerBalance: async c => c }, "@/lib/stripe": { stripe: {} },
  });
  return { log, run: () => GET({}) };
}

test("the job settles new fees first, then debts, and reports both", async () => {
  const c = cron({ fees: [{ outcome: "TAKEN" }, { outcome: "RETRY", failure: new Error("x") }],
    balances: [{ outcome: "TAKEN" }, { outcome: "RELEASED", savedCents: null }, { outcome: "RETRY", failure: new Error("x") }, { outcome: "STALE" }, { outcome: "STALE" }] });
  assert.equal((await c.run()).status, 200);
  assert.deepEqual(c.log.order, ["fee", "fee", "fee", ...Array(6).fill("balance"), "payment"]);
  assert.deepEqual([c.log.done.taken, c.log.done.failed], [1, 2]);
  assert.deepEqual(c.log.done.balances, { scanned: 5, taken: 1, released: 1, failed: 1, other: 2 });
  assert.deepEqual(c.log.alerts, ["Maker fee deduction unconfirmed", "Maker debt was not collected"]);
  const pay = cron({ payments: [{ settled: true }, { error: new Error("x"), id: "p2" }, { settled: false }] });
  await pay.run();
  assert.deepEqual([pay.log.done.payments, pay.log.done.failed], [{ scanned: 3, settled: 1, failed: 1 }, 1]);
  assert.deepEqual(pay.log.alerts, ["Maker balance payment could not be checked"]);
  const unclear = cron({ balances: [{ outcome: "RELEASED", savedCents: 2000 }, { outcome: "RELEASED", savedCents: null }] });
  await unclear.run();
  assert.deepEqual(unclear.log.alerts, ["Maker debt was not collected"]);
  const broken = cron({ fees: [{ outcome: "TAKEN" }], balanceError: new Error("missing") });
  assert.equal((await broken.run()).status, 500);
  assert.deepEqual([broken.log.done, broken.log.failed], [null, "missing"]);
  const staff = cron({ fees: [{ outcome: "OWED", refunded: false }, { outcome: "OWED", refunded: true }, { outcome: "SKIPPED" }, { outcome: "SKIPPED" }] });
  await staff.run();
  assert.deepEqual([staff.log.done.manualReview, staff.log.done.owed, staff.log.done.failed, staff.log.done.other], [1, 1, 0, 2]);
  assert.equal(staff.log.alerts.length, 1);
  const stranger = cron({ authorized: false });
  assert.equal((await stranger.run()).status, 401);
  const twice = cron({ acquired: false });
  await twice.run();
  assert.deepEqual([...stranger.log.order, ...twice.log.order], []);
});

test("an order shows what went toward the debt and asks the maker to ship", () => {
  const { default: Fees } = loadWithStubs("src/components/SellerOrderFees.tsx", {
    "@/lib/money": money, "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
  });
  const show = balancePaidCents => renderToStaticMarkup(React.createElement(Fees, { balancePaidCents, beforeFeesCents: 11000, taxCents: 800,
    currency: "usd", fee: { status: "TAKEN", platformFeeCents: 500, cardFeeCents: 372, taxFeeCents: 59 } }));
  assert.match(show(2000), /Toward what you owe.*\$20\.00.*Your share.*\$80\.69.*href="\/dashboard\/balance".*still ship/);
  const owed = change => renderToStaticMarkup(React.createElement(Fees, { balancePaidCents: 0, beforeFeesCents: 11000, taxCents: 800,
    currency: "usd", fee: { status: "OWED", platformFeeCents: 500, cardFeeCents: 372, taxFeeCents: 59, ...change } }));
  assert.match(owed(), /Your share<.*\$105\.00.*tax costs \(\$4\.31\) from this.*href="\/dashboard\/balance"/);
  assert.match(owed({ cardFeeCents: null, taxFeeCents: null }), /tax costs from this/);
  assert.doesNotMatch(owed(), /still ship|before card costs/);
  assert.match(show(0), /Your share.*\$100\.69/);
  assert.doesNotMatch(show(0), /owe/);
});

test("the job stops at its order and time limits, so it can always finish", async t => {
  const many = () => Array.from({ length: 40 }, () => ({ outcome: "TAKEN" }));
  const full = cron({ fees: many(), balances: many(), payments: many() });
  await full.run();
  assert.deepEqual([full.log.done.scanned, full.log.done.balances.scanned, full.log.done.payments.scanned], [25, 25, 5]);
  // Each claim takes seven seconds of a 60 second limit.
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const slow = cron({ fees: many(), balances: many(), payments: many() });
  const push = slow.log.order.push.bind(slow.log.order);
  slow.log.order.push = name => { t.mock.timers.tick(7_000); return push(name); };
  await slow.run();
  assert.deepEqual([slow.log.done.scanned, slow.log.done.balances.scanned, slow.log.done.payments.scanned], [4, 2, 0]);
});
