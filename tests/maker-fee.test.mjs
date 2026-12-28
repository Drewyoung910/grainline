import assert from "node:assert/strict";
import { test } from "node:test";
import { MAKER_FEE_POLICY, makerFeeQuote } from "../src/lib/makerFeeState.ts";
import { settleMakerFee } from "../src/lib/makerFeeProvider.ts";

const source = { sessionId: "cs_1", chargeId: "ch_1", currency: "usd", chargedTotalCents: 11800 };
function session({ fee = 372, reason = "standard_rated", policy = MAKER_FEE_POLICY, amount = 11800, details = [] } = {}) {
  return {
    id: "cs_1", currency: "usd", amount_total: 11800, payment_status: "paid",
    metadata: policy ? { makerFeePolicy: policy } : {},
    total_details: { breakdown: { taxes: reason ? [{ taxability_reason: reason }] : [] } },
    payment_intent: { latest_charge: { id: "ch_1", balance_transaction: { amount, currency: "usd", fee, fee_details: details } } },
  };
}
const claim = (extra = {}) => ({ ...source, orderId: "order_1", generation: 1, attempts: 1, transferId: "tr_1", savedQuote: null, ...extra });

// Stripe remembers reversals and idempotency keys, and can lose its reply.
function world({ checkout = session(), loseReply = false, refuse = false, failFinish = 0 } = {}) {
  const w = { reversals: [], keys: new Map(), used: [], creates: 0, saved: null, finished: [], failFinish };
  w.stripe = {
    checkout: { sessions: { retrieve: async () => checkout } },
    transfers: {
      listReversals: async () => ({ data: w.reversals, has_more: false }),
      createReversal: async (id, params, options) => {
        assert.deepEqual(w.saved && w.saved.cardFeeCents + w.saved.taxFeeCents, params.amount, "amount saved before Stripe is asked");
        w.creates += 1;
        w.used.push(options.idempotencyKey);
        // Stripe replays the first reply for a key, failures included.
        if (refuse === "once") { refuse = false; w.keys.set(options.idempotencyKey, new Error("api error")); }
        if (w.keys.get(options.idempotencyKey) instanceof Error) throw w.keys.get(options.idempotencyKey);
        if (refuse) throw new Error("insufficient funds in acct_private");
        if (!w.keys.has(options.idempotencyKey)) {
          const made = { id: `trr_${w.reversals.length + 1}`, currency: "usd", source_refund: null, ...params };
          w.reversals.push(made); w.keys.set(options.idempotencyKey, made);
        }
        if (loseReply) { loseReply = false; throw new Error("socket hang up"); }
        return w.keys.get(options.idempotencyKey);
      },
    },
  };
  w.store = {
    saveQuote: async (_claim, quote) => { w.saved = quote; return true; },
    finish: async (_claim, ...rest) => {
      if (w.failFinish-- > 0) throw new Error("database down");
      w.finished.push(rest); return rest[0];
    },
  };
  return w;
}

test("passes on Stripe's real card cost and the tax cost", () => {
  assert.deepEqual(makerFeeQuote(session(), source), { cardFeeCents: 372, taxFeeCents: 59 });
  assert.deepEqual(makerFeeQuote(session({ fee: 549 }), source), { cardFeeCents: 549, taxFeeCents: 59 });
});

test("charges no tax cost where Grainline does not collect tax", () => {
  assert.equal(makerFeeQuote(session({ reason: "not_collecting" }), source).taxFeeCents, 0);
  assert.equal(makerFeeQuote(session({ reason: null }), source).taxFeeCents, 0);
  assert.equal(makerFeeQuote(session({ details: [{ description: "Automatic tax", amount: 59 }] }), source).taxFeeCents, 0);
});

test("orders sold under the old terms pay nothing", async () => {
  assert.equal(makerFeeQuote(session({ policy: null }), source), null);
  const w = world({ checkout: session({ policy: null }) });
  assert.equal((await settleMakerFee(claim(), w.stripe, w.store)).outcome, "NOT_APPLICABLE");
  assert.equal(w.creates, 0);
});

test("a mismatched or unposted charge never moves money", async () => {
  const unposted = session(); unposted.payment_intent.latest_charge.balance_transaction = null;
  const missingTax = session(); missingTax.total_details = null;
  for (const checkout of [session({ amount: 11799 }), session({ fee: 0 }), unposted, missingTax]) {
    const w = world({ checkout });
    assert.equal((await settleMakerFee(claim(), w.stripe, w.store)).outcome, "RETRY");
    assert.equal(w.creates, 0);
    assert.equal(w.saved, null);
  }
  // Older orders have no saved total, so Stripe's own two totals must agree.
  assert.throws(() => makerFeeQuote(session({ amount: 11799 }), { ...source, chargedTotalCents: null }), /does not match/);
});

test("a lost Stripe reply is found, not repeated", async () => {
  const w = world({ loseReply: true });
  assert.equal((await settleMakerFee(claim(), w.stripe, w.store)).outcome, "RETRY");
  // Past Stripe's 24 hour key window the list is the only protection.
  w.keys.clear();
  const second = await settleMakerFee(claim({ attempts: 2, savedQuote: w.saved }), w.stripe, w.store);
  assert.equal(second.outcome, "TAKEN");
  assert.equal(w.reversals.length, 1);
  assert.equal(w.creates, 1);
});

test("a failed database write after payment is recovered once", async () => {
  const w = world({ failFinish: 1 });
  await assert.rejects(settleMakerFee(claim(), w.stripe, w.store), /database down/);
  assert.equal((await settleMakerFee(claim({ attempts: 2, savedQuote: w.saved }), w.stripe, w.store)).outcome, "TAKEN");
  assert.equal(w.reversals.length, 1);
});

test("repeated refusals go to staff only after checking Stripe, without Stripe's text", async () => {
  const w = world({ refuse: true });
  assert.equal((await settleMakerFee(claim(), w.stripe, w.store)).outcome, "RETRY");
  assert.doesNotMatch(w.finished[0][2], /acct_/);
  assert.equal((await settleMakerFee(claim({ attempts: 7, savedQuote: w.saved }), w.stripe, w.store)).outcome, "MANUAL_REVIEW");
  assert.equal(w.creates, 1);
});

test("a failure Stripe keeps replaying is retried with a fresh key once nothing was taken", async () => {
  const w = world({ refuse: "once" });
  const outcomes = [];
  for (const attempts of [1, 2, 3, 4]) {
    outcomes.push((await settleMakerFee(claim({ attempts, savedQuote: w.saved }), w.stripe, w.store)).outcome);
  }
  assert.deepEqual(outcomes, ["RETRY", "RETRY", "RETRY", "TAKEN"]);
  assert.deepEqual(w.used, ["maker-fee:order_1", "maker-fee:order_1", "maker-fee:order_1", "maker-fee:order_1:again"]);
  assert.equal(w.reversals.length, 1);
});

test("two matching deductions stop everything for a person to look", async () => {
  const w = world();
  for (const id of ["trr_a", "trr_b"]) w.reversals.push({ id, amount: 431, currency: "usd", metadata: { orderId: "order_1", reason: "stripe_fees" } });
  assert.equal((await settleMakerFee(claim(), w.stripe, w.store)).outcome, "RETRY");
  assert.match(w.finished[0][2], /more than once/);
  assert.equal(w.creates, 0);
});

test("another deduction on the same transfer is left alone", async () => {
  const w = world();
  w.reversals.push({ id: "trr_label", amount: 900, currency: "usd", metadata: { orderId: "order_1", reason: "label_cost_deduction" } });
  assert.equal((await settleMakerFee(claim(), w.stripe, w.store)).outcome, "TAKEN");
  assert.equal(w.reversals.length, 2);
});
