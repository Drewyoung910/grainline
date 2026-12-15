import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRefundCharge } from "../src/lib/refundChargeComparison.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function fixture() {
  const transfer = {
    object: "transfer", id: "tr_shop", amount: 900, amount_reversed: 500, source_transaction: "ch_paid",
    livemode: false, currency: "usd",
  };
  const charge = {
    object: "charge", id: "ch_paid", source_transfer: null, payment_intent: "pi_buyer", transfer,
    amount: 1000, amount_captured: 1000, amount_refunded: 600, currency: "usd", refunded: false,
    disputed: false, paid: true, captured: true, status: "succeeded", livemode: false,
  };
  const refunds = [100, 500].map((amount, i) => ({
    object: "refund", id: "re_" + i, charge: charge.id, payment_intent: charge.payment_intent,
    amount, currency: "usd", status: "succeeded", balance_transaction: null, source_transfer_reversal: null,
    transfer_reversal: i === 0 ? null : {
      object: "transfer_reversal", id: "trr_return", amount: 500, currency: "usd",
      transfer: transfer.id, source_refund: "re_1",
    },
  }));
  const history = refunds.map((r, i) => ({
    kind: "ledger", event: "event" + i, refund: r.id, amount: r.amount, currency: "usd",
    status: "succeeded", total: i === 0 ? "100" : "600",
    reversal: r.transfer_reversal?.id ?? null, reversed: i === 0 ? null : "500",
  }));
  const evidence = {
    revision: "11", intent: charge.payment_intent, charge: charge.id, transfer: transfer.id,
    charged: 1000, recorded: 600, currency: "usd", reference: "re_1", disputed: false, history,
  };
  const list = { object: "list", has_more: false, data: refunds };
  const disputes = { object: "list", has_more: false, data: [] };
  const calls = [];
  const check = { evidence, list, disputes, charge, transfer, refunds, history, calls };
  const client = { async $queryRaw(parts, ...params) {
    if (parts.join("?").includes("grainline_order_staff_match_test_refunds")) {
      assert.deepEqual(params, ["admin", "order", check.evidence.inspection?.version ?? check.evidence.matchVersion]);
      calls.push("record");
      return [{ result: check.writeResult }];
    }
    assert.match(parts.join("?"), /grainline_order_staff_refund_snapshot/);
    assert.deepEqual(params, ["admin", "order"]);
    calls.push("staff");
    return [{ evidence: structuredClone(check.evidence) }];
  } };
  const provider = {
    charges: { async retrieve(id, params, options) {
      assert.equal(id, "ch_paid");
      assert.deepEqual(params.expand, ["transfer"]);
      assert.equal(options.maxNetworkRetries, 0);
      calls.push("charge");
      return structuredClone(charge);
    } },
    refunds: { async list(params) {
      assert.deepEqual(params, { charge: "ch_paid", limit: 100,
        expand: ["data.failure_balance_transaction", "data.transfer_reversal"] });
      calls.push("refunds");
      return list;
    } },
    disputes: { async list(params) {
      assert.deepEqual(params, { charge: "ch_paid", limit: 1 });
      calls.push("disputes");
      return disputes;
    } },
  };
  return Object.assign(check, { client, provider, run: () => compareRefundCharge(client, provider, "admin", "order") });
}

test("refund review requires explicit settlement currency before contacting Stripe", async () => {
  for (const currency of [undefined, null, "", "USD", " usd", "cad"]) {
    const f = fixture();
    f.evidence.currency = currency;
    assert.equal(await f.run(), "incomplete");
    assert.deepEqual(f.calls, ["staff"]);
  }
});

function interruptedFixture(f = fixture(), source = "SELLER") {
  const claim = "order_refund_claim_12345678-1234-4321-8123-123456789abc";
  const scope = (source === "SELLER" ? "seller" : "blocked-checkout") + "-refund:" + claim + ":FULL:1000";
  f.evidence.transfer = f.charge.transfer = f.charge.transfer_data = null;
  f.refunds.pop();
  f.history.pop();
  f.charge.refunded = true;
  f.charge.amount_refunded = f.evidence.recorded = f.history[0].amount = f.refunds[0].amount = 1000;
  f.history[0].total = null;
  f.evidence.reference = f.refunds[0].id;
  f.evidence.matchVersion = null;
  f.evidence.inspection = { version: "f".repeat(64), claim, generation: "1", source, scope };
  f.refunds[0].metadata = {
    grainline_refund_claim_id: claim, grainline_refund_claim_generation: "1",
    grainline_refund_claim_source: source, grainline_refund_idempotency_scope: scope,
    grainline_refund_component: "platform",
  };
  return f;
}

function pendingUpdate(f = interruptedFixture()) {
  f.evidence.inspection = null;
  f.history.push({ ...f.history[0], kind: "notice", event: "update" });
  f.history[0].status = "pending";
  return f;
}

test("a pending record and one matching success update explain status only", async () => {
  const f = pendingUpdate();
  f.history.reverse();
  assert.equal(await f.run(), "updated");
  assert.deepEqual(f.calls, ["staff", "charge", "refunds", "disputes", "charge", "staff"]);
});

for (const [name, change, expected] of [
  ["no notice", f => f.history.pop(), "difference"],
  ["wrong amount", f => f.history[0].amount--, "difference"],
  ["wrong refund", f => f.history[1].refund = "re_other", "difference"],
  ["failed notice", f => f.history[1].status = "failed", "difference"],
  ["different currency", f => f.history[1].currency = "cad", "difference"],
  ["older failure", f => f.history[0].status = "failed", "difference"],
  ["extra notice", f => f.history.push({ ...f.history[1], event: "more" }), "difference"],
  ["refund still pending", f => f.refunds[0].status = "pending", "pending"],
  ["disputed charge", f => f.charge.disputed = true, "dispute"],
  ["incomplete list", f => f.list.has_more = true, "incomplete"],
  ["conflicting decision", f => f.evidence.matchVersion = "a".repeat(64), "difference"],
  ["changed order", f => { f.provider.refunds.list = async () => { f.evidence.revision = "12"; return f.list; }; }, "changed"],
]) {
  test("pending refund update excludes " + name, async () => {
    const f = pendingUpdate();
    change(f);
    assert.equal(await f.run(), expected);
    assert.ok(!f.calls.includes("record"));
  });
}

for (const source of ["SELLER", "BLOCKED_CHECKOUT"]) {
  test(source + " interruption needs exact refund metadata and one successful full refund", async () => {
    const f = interruptedFixture(fixture(), source);
    assert.deepEqual(await f.run(), { status: "consistent", interrupted: true, count: 1, cents: 1000,
      version: f.evidence.inspection.version });
    for (const key of Object.keys(f.refunds[0].metadata)) {
      const row = interruptedFixture(fixture(), source);
      delete row.refunds[0].metadata[key];
      assert.equal(await row.run(), "difference");
    }
  });
}

for (const [name, change] of [
  ["missing transfer field", f => delete f.charge.transfer],
  ["incomplete provider history", f => f.list.has_more = true],
  ["additional history", f => f.history.push({ ...f.history[0], event: "other" })],
  ["pending status", f => f.refunds[0].status = "pending"],
  ["claim generation drift", f => f.evidence.inspection.generation = "2"],
  ["inconsistent local authorities", f => f.evidence.matchVersion = "a".repeat(64)],
  ["wrong scope", f => f.refunds[0].metadata.grainline_refund_idempotency_scope = f.evidence.inspection.scope = "wrong"],
  ["partial refund", f => { f.charge.amount_captured = f.charge.amount = f.evidence.charged = 1500; f.charge.refunded = false; }],
  ["dispute", f => f.charge.disputed = true],
  ["stale inspection", f => { f.provider.disputes.list = async () => {
    f.evidence.inspection.version = "e".repeat(64);
    return f.disputes;
  }; }],
]) test("no interrupted decision with " + name, async () => {
  const f = interruptedFixture();
  change(f);
  assert.equal(typeof await f.run(), "string");
});

test("counts distinct partial refunds once across repeated ledger entries and notices", async () => {
  const f = fixture();
  f.history.push({ ...f.history[0], event: "repeat" }, { ...f.history[0], kind: "notice", event: "notice" });
  assert.equal(await f.run(), "consistent");
  assert.deepEqual(f.calls, ["staff", "charge", "refunds", "disputes", "charge", "staff"]);
});

for (const [name, change, expected] of [
  ["incomplete pagination", f => f.list.has_more = true, "incomplete"],
  ["missing end marker", f => delete f.list.has_more, "incomplete"],
  ["duplicate refund", f => f.refunds.push(f.refunds[0]), "incomplete"],
  ["unrecorded refund", f => f.history.shift(), "difference"],
  ["unrecorded reversal amount", f => f.history[1].reversed = null, "reversal"],
  ["no local reversal record", f => {
    f.history[1].reversal = null;
    f.history[1].reversed = null;
  }, "reversal"],
  ["malformed reversal ID", f => {
    f.refunds[1].transfer_reversal.id = f.history[1].reversal = ["trr_return"];
  }, "reversal"],
  ["live transfer in test mode", f => f.transfer.livemode = true, "incomplete"],
  ["charge mismatch", f => f.refunds[0].charge = "ch_other", "incomplete"],
  ["account scope", f => f.charge.source_transfer = "tr_other", "incomplete"],
  ["live charge in test mode", f => f.charge.livemode = true, "incomplete"],
  ["wrong intent", f => f.charge.payment_intent = "pi_other", "incomplete"],
  ["charged amount", f => f.charge.amount_captured--, "incomplete"],
  ["currency", f => f.refunds[0].currency = "cad", "incomplete"],
  ["unexpected charge total", f => f.charge.amount_refunded++, "difference"],
  ["unknown local total", f => f.evidence.recorded = null, "difference"],
  ["historical status disagreement", f => f.history[1].status = "failed", "difference"],
  ["impossible two-refund subtotal", f => f.history[0].total = "150", "difference"],
  ["impossible subtotal hidden by a repeat", f => {
    f.history.push({ ...f.history[0], event: "later", total: "600" });
    f.history[0].total = "150";
  }, "difference"],
  ["historical total decreased", f => f.history[0].total = "900", "difference"],
  ["unknown status", f => f.refunds[1].status = null, "incomplete"],
  ["pending refund", f => f.refunds[1].status = "pending", "pending"],
  ["requires action", f => f.refunds[1].status = "requires_action", "pending"],
  ["canceled refund", f => f.refunds[0].status = "canceled", "failed"],
  ["transfer mismatch", f => f.transfer.source_transaction = "ch_other", "incomplete"],
  ["missing expansion", f => f.refunds[1].transfer_reversal = "trr_return", "reversal"],
  ["other refund reversal", f => f.refunds[1].transfer_reversal.source_refund = "re_0", "reversal"],
  ["other transfer", f => f.refunds[1].transfer_reversal.transfer = "tr_other", "reversal"],
  ["unexplained reversal", f => f.transfer.amount_reversed++, "reversal"],
  ["local dispute", f => f.evidence.disputed = true, "dispute"],
  ["dispute list", f => f.disputes.data.push({}), "dispute"],
  ["partial dispute list", f => f.disputes.has_more = true, "dispute"],
  ["disputed charge", f => f.charge.disputed = true, "dispute"],
  ["canceled with an unverified debit", f => Object.assign(f.refunds[0], { status: "canceled", balance_transaction: "txn_debit" }), "credit"],
  ["canceled with no balance field", f => Object.assign(f.refunds[0], { status: "canceled", balance_transaction: undefined }), "credit"],
  ["missing failure credit", f => f.refunds[0].status = "failed", "credit"],
  ["conflicting credit", f => f.refunds[0].failure_balance_transaction = "txn_unknown", "credit"],
]) test("keeps review open for " + name, async () => {
  const f = fixture();
  change(f);
  assert.equal(await f.run(), expected);
});

test("a matched failure credit still requires a human decision", async () => {
  const f = fixture();
  f.refunds[0].status = "failed";
  const credit = f.refunds[0].failure_balance_transaction = {
    object: "balance_transaction", type: "refund_failure", source: "re_0",
    id: "txn_failure", amount: 100, currency: "usd",
  };
  assert.equal(await f.run(), "failed");
  credit.source = "re_1";
  assert.equal(await f.run(), "credit");
  credit.source = "re_0";
  credit.amount = 99;
  assert.equal(await f.run(), "credit");
  f.refunds[0].failure_reason = "charge_for_pending_refund_disputed";
  assert.equal(await f.run(), "dispute");
});

test("closed or excessive local history never calls Stripe", async () => {
  for (const evidence of [null, { ...fixture().evidence, history: Array(101).fill({}) }]) {
    const f = fixture();
    f.evidence = evidence;
    assert.equal(await f.run(), "incomplete");
    assert.deepEqual(f.calls, ["staff"]);
  }
});

for (const source of ["order", "charge", "transfer"]) {
  test("discards the result after a change to the " + source, async () => {
    const f = fixture();
    f.provider.disputes.list = async () => {
      if (source === "order") f.evidence.revision = "12";
      if (source === "charge") f.charge.amount_refunded++;
      if (source === "transfer") f.transfer.amount_reversed++;
      return f.disputes;
    };
    assert.equal(await f.run(), "changed");
  });
}

test("a valid intermediate total is possible with three refunds in any delivery order", async () => {
  const f = fixture();
  f.refunds.push({ ...f.refunds[0], id: "re_2", amount: 50 });
  f.history.push({ ...f.history[0], refund: "re_2", event: "third", amount: 50, total: "150" });
  f.charge.amount_refunded = f.evidence.recorded = 650;
  f.history[1].total = "650";
  f.history.reverse();
  assert.equal(await f.run(), "consistent");
});

function partialHistory(amounts, totals) {
  const f = fixture();
  const sum = amounts.reduce((a, b) => a + b, 0);
  f.evidence.matchVersion = "b".repeat(64);
  f.charge.transfer = f.charge.transfer_data = f.evidence.transfer = null;
  f.charge.amount_refunded = f.evidence.recorded = sum;
  f.charge.refunded = sum === f.charge.amount;
  const refunds = amounts.map((amount, i) => ({ ...f.refunds[0], id: "re_" + i, amount }));
  f.list.data = refunds;
  f.evidence.history = refunds.map((r, i) => ({
    ...f.history[0], event: "evt" + i, refund: r.id, amount: r.amount,
    total: totals[i] === null ? null : String(totals[i]),
  }));
  return f;
}

for (const [name, amounts, totals] of [
  ["a cent invented between partials", [100, 50, 500], [100, 151, 650]],
  ["two individually plausible but incompatible totals", [100, 50, 500], [100, 550, 650]],
  ["an amount counted twice", [100, 100, 500], [100, 100, 700]],
  ["two partials each recorded as the only one", [100, 500], [100, 500]],
  ["a missing intermediate total", [100, 50, 500], [100, null, 650]],
]) {
  test("no staff match with " + name, async () => {
    const f = partialHistory(amounts, totals);
    assert.ok(["difference", "incomplete"].includes(await f.run()));
  });
}

test("count equal amounts by ID and permit repeated and batched totals in any arrival order", async () => {
  const f = partialHistory([100, 100, 100, 500], [200, 200, 300, 800]);
  const history = f.evidence.history;
  history.push({ ...history[0], event: "again", total: "300" });
  history.reverse();
  f.list.data.reverse();
  assert.deepEqual(await f.run(), { status: "consistent", version: f.evidence.matchVersion, count: 4, cents: 800 });
  history[0].total = "301";
  assert.equal(await f.run(), "difference");
});

test("repeated notices do not contribute to cumulative amounts at the history limit", async () => {
  const f = partialHistory(Array(99).fill(1), Array.from({ length: 99 }, (_, i) => i + 1));
  f.evidence.history.push({ ...f.evidence.history[0], kind: "notice", event: "notice", total: null });
  assert.deepEqual(await f.run(), { status: "consistent", version: f.evidence.matchVersion, count: 99, cents: 99 });
});

test("only platform charges with eligible database evidence offer a decision", async () => {
  const f = fixture();
  f.evidence.matchVersion = "a".repeat(64);
  assert.equal(await f.run(), "consistent");
  f.evidence.transfer = null;
  f.charge.transfer = null;
  f.charge.transfer_data = null;
  f.refunds[1].transfer_reversal = null;
  f.history[1].reversal = f.history[1].reversed = null;
  assert.deepEqual(await f.run(), { status: "consistent", version: f.evidence.matchVersion, count: 2, cents: 600 });
  f.evidence.matchVersion = "invalid";
  assert.equal(await f.run(), "consistent");
});

test("the comparison requires an admin PIN, explicit test mode and test credentials, and returns only fixed copy", async () => {
  const f = fixture();
  let role = "ADMIN", pin = true;
  const env = {};
  const action = loadWithStubs("src/app/admin/orders/[id]/refundReconciliationActions.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk", sessionId: "session" }) },
    "next/headers": { cookies: async () => ({ get: () => ({ value: "cookie" }) }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "admin", role }) },
    "@/lib/adminPin": { verifyAdminPinCookieValue: async () => pin },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => f.client },
    "@/lib/refundChargeComparison": { compareRefundCharge },
    "@/lib/stripe": { stripe: f.provider },
  }).inspectClosedRefund;
  // Per-file test process only. The Stripe module is replaced with the reader above.
  for (const key of ["ADMIN_REFUND_COMPARISON", "STRIPE_SECRET_KEY"]) env[key] = process.env[key];
  try {
    delete process.env.ADMIN_REFUND_COMPARISON;
    process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
    assert.equal((await action("order")).ok, false);
    process.env.ADMIN_REFUND_COMPARISON = "test";
    process.env.STRIPE_SECRET_KEY = "sk_live_fixture";
    assert.equal((await action("order")).ok, false);
    process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
    role = "EMPLOYEE";
    assert.equal((await action("order")).ok, false);
    role = "ADMIN";
    pin = false;
    assert.equal((await action("order")).ok, false);
    pin = true;
    assert.equal((await action("../bad")).ok, false);
    assert.equal(f.calls.length, 0);
    const state = await action("order", { charge: "ch_untrusted" });
    assert.equal(state.ok, true);
    assert.match(state.message, /separate verification/);
    assert.doesNotMatch(JSON.stringify(state), /ch_paid|re_1|trr_return|pi_buyer/);
    f.provider.charges.retrieve = async () => { throw new Error("ch_sensitive"); };
    const failed = await action("order");
    assert.equal(failed.ok, false);
    assert.doesNotMatch(JSON.stringify(failed), /ch_sensitive/);
  } finally {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("recording requires a fresh match, PIN, confirmation and a successful database decision", async () => {
  const f = fixture();
  const seen = "a".repeat(64);
  f.evidence.matchVersion = seen;
  f.evidence.transfer = f.charge.transfer = f.charge.transfer_data = null;
  f.refunds[1].transfer_reversal = f.history[1].reversal = f.history[1].reversed = null;
  let pin = true;
  const paths = [];
  const inspect = loadWithStubs("src/app/admin/orders/[id]/refundReconciliationActions.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk", sessionId: "session" }) },
    "next/headers": { cookies: async () => ({ get: () => ({ value: "cookie" }) }) },
    "next/cache": { revalidatePath: value => paths.push(value) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "admin", role: "ADMIN" }) },
    "@/lib/adminPin": { verifyAdminPinCookieValue: async () => pin },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => f.client },
    "@/lib/refundChargeComparison": { compareRefundCharge },
    "@/lib/stripe": { stripe: f.provider },
  }).inspectClosedRefund;
  const env = {};
  for (const key of ["ADMIN_REFUND_COMPARISON", "STRIPE_SECRET_KEY"]) env[key] = process.env[key];
  try {
    process.env.ADMIN_REFUND_COMPARISON = "test";
    process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
    const preview = await inspect("order", {}, new FormData());
    assert.equal(preview.matchVersion, seen);
    assert.match(preview.message, /2 test refunds totaling \$6\.00/);
    assert.doesNotMatch(JSON.stringify(preview), /re_1|ch_paid|pi_buyer/);
    const form = new FormData();
    const submit = () => inspect("order", { ok: true, matchVersion: seen }, form);
    form.append("matchVersion", seen);
    assert.equal((await submit()).ok, false);
    form.append("confirmed", "yes");
    form.append("matchVersion", seen);
    assert.equal((await submit()).ok, false);
    form.set("matchVersion", seen);
    pin = false;
    assert.equal((await submit()).ok, false);
    pin = true;
    process.env.STRIPE_SECRET_KEY = "sk_live_fixture";
    assert.equal((await submit()).ok, false);
    process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
    assert.equal(f.calls.length, 6);
    f.evidence.matchVersion = "b".repeat(64);
    assert.match((await submit()).error, /changed/);
    f.evidence.matchVersion = seen;
    f.refunds[0].status = "pending";
    assert.equal((await submit()).ok, false);
    f.refunds[0].status = "succeeded";
    assert.ok(!f.calls.includes("record"));
    assert.deepEqual(paths, []);
    f.writeResult = "stale";
    assert.match((await submit()).error, /changed/);
    assert.deepEqual(paths, []);
    f.writeResult = "recorded";
    const state = await submit();
    assert.equal(state.ok, true);
    assert.match(state.message, /Match recorded/);
    assert.equal(state.matchVersion, undefined);
    assert.deepEqual(f.calls.slice(-7), ["staff", "charge", "refunds", "disputes", "charge", "staff", "record"]);
    assert.deepEqual(paths, ["/admin/orders/order", "/admin/audit"]);

    // Exclude the two writes from the multi-refund case (stale and recorded).
    f.calls.length = 0;
    interruptedFixture(f);
    const recovery = await inspect("order", {}, new FormData());
    assert.equal(recovery.interrupted, true);
    assert.match(recovery.message, /seller transfers/);
    assert.doesNotMatch(JSON.stringify(recovery), /claim_|re_0|pi_buyer|ch_paid|FULL:/);
    form.set("matchVersion", recovery.matchVersion);
    assert.equal((await submit()).ok, false);
    form.append("transfers", "checked");
    form.append("transfers", "checked");
    assert.equal((await submit()).ok, false);
    form.set("transfers", "checked");
    f.refunds[0].metadata.grainline_refund_claim_generation = "2";
    assert.equal((await submit()).ok, false);
    assert.equal(f.calls.filter(call => call === "record").length, 0);
    f.refunds[0].metadata.grainline_refund_claim_generation = "1";
    assert.match((await submit()).message, /stays on hold/);
    assert.equal(f.calls.filter(call => call === "record").length, 1);

    pendingUpdate(f);
    f.calls.length = 0;
    const update = await inspect("order", {}, new FormData());
    assert.match(update.message, /recorded as pending.*stays on hold/);
    assert.doesNotMatch(JSON.stringify(update), /claim_|re_0|pi_buyer|ch_paid|FULL:/);
    assert.equal(update.matchVersion, undefined);
    assert.equal((await submit()).ok, false);
    assert.ok(!f.calls.includes("record"));
  } finally {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
