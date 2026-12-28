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
const claim = (extra = {}) => ({ ...source, orderId: "order_1", generation: 1, attempts: 1, transferId: "tr_1", savedQuote: null, savedAgeMs: null, refunded: false, ...extra });
const HOUR = 3_600_000;
// A later attempt, with what the first one saved.
const later = (w, savedAgeMs = 600_000, extra = {}) => claim({ attempts: 2, savedQuote: w.saved, savedAgeMs, ...extra });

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
  const second = await settleMakerFee(later(w), w.stripe, w.store);
  assert.equal(second.outcome, "TAKEN");
  assert.equal(w.reversals.length, 1);
  assert.equal(w.creates, 1);
});

test("a failed database write after payment is recovered once", async () => {
  const w = world({ failFinish: 1 });
  await assert.rejects(settleMakerFee(claim(), w.stripe, w.store), /database down/);
  assert.equal((await settleMakerFee(later(w), w.stripe, w.store)).outcome, "TAKEN");
  assert.equal(w.reversals.length, 1);
});

test("an unanswered deduction keeps one key, waits, and only after a day becomes a debt", async () => {
  const w = world({ refuse: "once" });
  assert.equal((await settleMakerFee(claim(), w.stripe, w.store)).outcome, "RETRY");
  for (const [age, outcome, creates] of [[600_000, "RETRY", 2], [23 * HOUR - 1, "RETRY", 3], [23 * HOUR, "RETRY", 3],
    [25 * HOUR - 1, "RETRY", 3], [25 * HOUR, "OWED", 3]]) {
    assert.equal((await settleMakerFee(later(w, age, { attempts: 50 }), w.stripe, w.store)).outcome, outcome, String(age));
    assert.equal(w.creates, creates, String(age));
  }
  assert.deepEqual([...new Set(w.used)], ["maker-fee:order_1"]);
  assert.match(w.finished.at(-2)[2], /Waiting for Stripe/);
  assert.equal(w.reversals.length, 0);
});

test("a deduction that shows up late is recorded, whatever its age", async () => {
  for (const age of [600_000, 24 * HOUR, 90 * HOUR]) {
    const w = world({ loseReply: true });
    await settleMakerFee(claim(), w.stripe, w.store);
    w.keys.clear();
    assert.equal((await settleMakerFee(later(w, age), w.stripe, w.store)).outcome, "TAKEN");
    assert.deepEqual([w.creates, w.finished.at(-1)[1]], [1, "trr_1"]);
  }
});

// Found by Codex: a new key on the fourth attempt took the fee twice.
for (const late of ["the list is behind", "the first request finishes after the list is read"]) {
  test(`the maker pays once when ${late}`, async () => {
    const w = world({ loseReply: late === "the list is behind" });
    const { listReversals, createReversal } = w.stripe.transfers;
    let waiting = null;
    if (late !== "the list is behind") {
      w.stripe.transfers.createReversal = async (...args) => { waiting = () => createReversal(...args); throw new Error("timeout"); };
    }
    assert.equal((await settleMakerFee(claim({ attempts: 3 }), w.stripe, w.store)).outcome, "RETRY");
    w.stripe.transfers.createReversal = createReversal;
    w.stripe.transfers.listReversals = async () => { const seen = { data: [], has_more: false }; if (waiting) await waiting(); return seen; };
    assert.equal((await settleMakerFee(later(w, 600_000, { attempts: 4 }), w.stripe, w.store)).outcome, "TAKEN");
    assert.equal(w.reversals.length, 1);
    assert.equal((await listReversals()).data[0].amount, 431);
  });
}

test("nothing is saved until Stripe's list has been read, and Stripe's text is never kept", async () => {
  const w = world({ refuse: true });
  const { listReversals } = w.stripe.transfers;
  for (const listing of [async () => { throw new Error("down"); }, async () => ({ data: [], has_more: true })]) {
    w.stripe.transfers.listReversals = listing;
    assert.equal((await settleMakerFee(claim({ attempts: 9 }), w.stripe, w.store)).outcome, "RETRY");
    assert.deepEqual([w.saved, w.creates], [null, 0]);
  }
  w.stripe.transfers.listReversals = listReversals;
  await settleMakerFee(claim(), w.stripe, w.store);
  assert.doesNotMatch(w.finished.at(-1)[2], /acct_/);
  const lost = world();
  lost.store.saveQuote = async () => false;
  assert.equal((await settleMakerFee(claim(), lost.stripe, lost.store)).outcome, "RETRY");
  assert.equal(lost.creates, 0);
});

test("a fee missed by an early refund becomes a debt, and no money moves", async () => {
  const w = world();
  w.stripe.transfers.listReversals = async () => assert.fail("nothing to deduct from");
  assert.equal((await settleMakerFee(claim({ refunded: true }), w.stripe, w.store)).outcome, "OWED");
  assert.deepEqual([w.saved, w.creates, w.finished], [{ cardFeeCents: 372, taxFeeCents: 59 }, 0, [["OWED", null, null]]]);
  // A crash after saving finishes with the same amount, without asking Stripe again.
  w.stripe.checkout.sessions.retrieve = async () => assert.fail("already saved");
  w.store.saveQuote = async () => assert.fail("already saved");
  assert.equal((await settleMakerFee(later(w, 90 * HOUR, { refunded: true }), w.stripe, w.store)).outcome, "OWED");
  const old = world({ checkout: session({ policy: null }) });
  assert.equal((await settleMakerFee(claim({ refunded: true }), old.stripe, old.store)).outcome, "NOT_APPLICABLE");
  const lost = world();
  lost.store.saveQuote = async () => false;
  assert.equal((await settleMakerFee(claim({ refunded: true }), lost.stripe, lost.store)).outcome, "RETRY");
});

test("two matching deductions stop everything for a person to look", async () => {
  const w = world();
  for (const id of ["trr_a", "trr_b"]) w.reversals.push({ id, amount: 431, currency: "usd", metadata: { orderId: "order_1", reason: "stripe_fees" } });
  assert.equal((await settleMakerFee(claim(), w.stripe, w.store)).outcome, "RETRY");
  assert.match(w.finished[0][2], /more than once/);
  assert.equal(w.creates, 0);
});

test("a deduction that differs from the saved amount is never recorded as this fee", async () => {
  const right = { id: "trr_1", amount: 431, currency: "usd", source_refund: null, metadata: { orderId: "order_1", reason: "stripe_fees" } };
  for (const change of [{ id: "re_1" }, { amount: 430 }, { currency: "cad" }, { source_refund: "re_1" }]) {
    const w = world();
    w.saved = { cardFeeCents: 372, taxFeeCents: 59 };
    w.reversals.push({ ...right, ...change });
    assert.equal((await settleMakerFee(later(w), w.stripe, w.store)).outcome, "RETRY", JSON.stringify(change));
    assert.match(w.finished[0][2], /does not match/);
    assert.equal(w.creates, 0);
  }
  const other = world();
  other.reversals.push({ ...right, metadata: { orderId: "order_2", reason: "stripe_fees" } });
  assert.equal((await settleMakerFee(claim(), other.stripe, other.store)).outcome, "TAKEN");
  assert.equal(other.reversals.length, 2);
});

test("another deduction on the same transfer is left alone", async () => {
  const w = world();
  w.reversals.push({ id: "trr_label", amount: 900, currency: "usd", metadata: { orderId: "order_1", reason: "label_cost_deduction" } });
  assert.equal((await settleMakerFee(claim(), w.stripe, w.store)).outcome, "TAKEN");
  assert.equal(w.reversals.length, 2);
});
