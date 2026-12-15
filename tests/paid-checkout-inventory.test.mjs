import assert from "node:assert/strict";
import test from "node:test";
import Stripe from "stripe";
import { inspectPaidCheckouts } from "../scripts/paid-checkout-inventory.mjs";
import { fixture, session, start } from "./helpers/paid-checkout-inventory.mjs";

const page = (data, more = false) => ({ object: "list", data, has_more: more });
const refusal = { message: "Paid checkout inventory incomplete. No result is available." };

function connection({ visible = true, counts = {}, fail } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (fail && sql.includes(fail)) throw new Error("private database error");
      if (sql.includes("AS visible")) return { rows: [{ visible }] };
      if (!sql.includes("jsonb_to_recordset")) return { rows: [] };
      return { rows: [{
        matched: JSON.parse(params[0]).length, noOrder: 0, conflicting: 0, incomplete: 0,
        noReservation: 0, stockRestored: 0, refundObserved: 0, disputeObserved: 0, ...counts,
      }] };
    },
  };
}

async function refuseBeforeDatabase(input) {
  const database = connection();
  await assert.rejects(inspectPaidCheckouts({ ...input, database }), refusal);
  assert.equal(database.calls.length, 0);
}

test("installed SDK sends only account and bounded Checkout GETs, including timestamp ties", async () => {
  const requests = [];
  const first = session("cs_first", { created: start + 1, customer_email: "private@example.invalid",
    metadata: { private: "omit" }, client_secret: "never send this" });
  const replies = [{ object: "account", id: "acct_fixture" },
    page([first, session("cs_tie")], true), page([session("cs_last")])];
  const database = connection();
  const stripe = new Stripe("local_fixture", {
    httpClient: Stripe.createFetchHttpClient(async (url, init) => {
      requests.push({ url: new URL(url), method: init.method, open: database.calls.length });
      return Response.json(replies.shift());
    }),
  });
  const result = await inspectPaidCheckouts({ ...fixture([]), stripe, database });
  assert.equal(result.paid, 3);
  assert.equal(result.matched, 3);
  assert.equal(result.modeObserved, true);
  assert.deepEqual(requests.map(r => [r.method, r.url.pathname, r.open]), [
    ["GET", "/v1/account", 0], ["GET", "/v1/checkout/sessions", 0], ["GET", "/v1/checkout/sessions", 0],
  ]);
  for (const [index, { url }] of requests.slice(1).entries()) {
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      "created[gte]": String(start), "created[lt]": String(start + 3600), status: "complete",
      limit: "100", "expand[0]": "data.payment_intent.latest_charge",
      ...(index ? { starting_after: "cs_tie" } : {}),
    });
  }
  assert.match(database.calls[0].sql, /^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY$/);
  assert.equal(database.calls.at(-1).sql, "ROLLBACK");
  assert.deepEqual(JSON.parse(database.calls.at(-2).params[0])[0], {
    session: "cs_first", intent: "pi_first", charge: "ch_first", currency: "usd",
    cents: 12999, refunded: false, disputed: false,
  });
  assert.doesNotMatch(JSON.stringify(database.calls), /private|never send this|omit/);
  assert.doesNotMatch(JSON.stringify(result), /cs_|pi_|ch_|acct_|private/);
});

test("empty result discloses unobserved mode and nonpayment sessions are counted separately", async () => {
  const database = connection();
  const empty = await inspectPaidCheckouts({ ...fixture([]), database });
  assert.equal(empty.modeObserved, false);
  assert.equal(empty.paid, 0);
  const pending = session("cs_pending", { payment_status: "unpaid" });
  Object.assign(pending.payment_intent, { status: "processing", latest_charge: null, amount_received: 0 });
  await refuseBeforeDatabase(fixture([{ ...pending, payment_intent: {
    ...pending.payment_intent, amount_received: 12999,
  } }]));
  const result = await inspectPaidCheckouts({ ...fixture([
    pending, session("cs_free", { payment_status: "no_payment_required", payment_intent: null }),
    session("cs_setup", { mode: "setup" }), session("cs_sub", { mode: "subscription" }),
  ]), database });
  assert.equal(result.modeObserved, true);
  assert.equal(result.scope, "window");
  assert.equal(result.unpaid, 1);
  assert.equal(result.noPaymentRequired, 1);
  assert.equal(result.otherModes, 2);
  assert.equal(result.paid, 0);
});

test("known-session scope requires a paid session and never skips subsequent pages", async () => {
  const data = [session("cs_keep"), session("cs_other")];
  const database = connection();
  const single = await inspectPaidCheckouts({ ...fixture(data), focusSession: "cs_keep", database });
  assert.equal(single.scope, "one_session");
  assert.equal(single.paid, 1);
  assert.equal("unpaid" in single, false);
  assert.doesNotMatch(JSON.stringify(single), /cs_keep/);
  assert.doesNotMatch(JSON.stringify(database.calls), /other/);
  await refuseBeforeDatabase({ ...fixture(data), focusSession: "cs_unknown" });
  await refuseBeforeDatabase({ ...fixture(data), focusSession: "cs_keep_secret_value" });
  let count = 0;
  await refuseBeforeDatabase({ ...fixture([], async () => {
    if (count++ === 0) return page(data, true);
    throw new Error("network timeout at cs_keep");
  }), focusSession: "cs_keep" });
  assert.equal(count, 2);
});

test("wrong account, wrong mode, unbounded or reversed dates and out-of-window rows stop inspection", async () => {
  for (const override of [{ login: "" }, { live: "false" }, { live: true }, { account: "acct_other" },
    { from: start + 3600 }, { until: start + 86401 }, { from: start - 0.1 },
    { from: 0 }, { until: start - 1 }]) {
    await refuseBeforeDatabase({ ...fixture([session("cs_here")]), ...override });
  }
  for (const override of [{ created: start - 1 }, { created: start + 3600 }, { id: "cs_live_wrong" },
    { status: "open" }, { mode: "unexpected" }, { object: "charge" }, { payment_status: "unknown" },
    { payment_status: "unpaid" }, { payment_status: "no_payment_required", payment_intent: "pi_here" }]) {
    await refuseBeforeDatabase(fixture([session("cs_here", override)]));
  }
});

test("partial, duplicate, backwards and over-budget pages never reach the comparison", async () => {
  const row = session("cs_one");
  for (const replies of [
    [page([], true)], [page([row], true), page([])], [page([row], true), page([row])],
    [page([row, row])], [page([row, session("cs_later", { created: start + 1 })])],
    [page(Array.from({ length: 101 }, (_, i) => session("cs_n" + i)))],
    [{ object: "list", data: [row] }], [{ ...page([]), data: null }], [undefined],
  ]) await refuseBeforeDatabase(fixture([], async () => replies.shift()));
  let pages = 0;
  await refuseBeforeDatabase(fixture([], async () => page([session("cs_n" + ++pages)], true)));
  assert.equal(pages, 20);
  const reused = session("cs_two");
  reused.payment_intent.latest_charge.id = row.payment_intent.latest_charge.id;
  await refuseBeforeDatabase(fixture([row, reused]));
  await refuseBeforeDatabase(fixture([row, { ...row, id: "cs_new" }]));
});

test("paid evidence must agree across the checkout, expanded intent and captured charge", async () => {
  for (const [target, badFields] of [
    ["session", { amount_total: 1.5, currency: "USD", payment_intent: "pi_unexpanded" }],
    ["intent", { id: "pi_one_secret_value", object: "wrong", status: "processing", livemode: true,
      amount: 1, amount_received: 0, currency: "cad", latest_charge: "ch_unexpanded" }],
    ["charge", { id: null, object: null, payment_intent: "pi_wrong", paid: false, captured: false,
      livemode: true, status: "failed", amount: 1, amount_captured: 10, currency: "cad", disputed: null, amount_refunded: 13000 }],
  ]) {
    for (const [field, value] of Object.entries(badFields)) {
      const row = session("cs_one");
      const intent = row.payment_intent;
      ({ session: row, intent, charge: intent.latest_charge })[target][field] = value;
      await refuseBeforeDatabase(fixture([row]));
    }
  }
});

test("filtered visibility, inconsistent totals, database errors and failed rollback return no report", async () => {
  for (const options of [{ visible: false }, { fail: "AS visible" }, { fail: "jsonb_to_recordset" },
    { fail: "ROLLBACK" }, { counts: { matched: 0 } }, { counts: { incomplete: 1 } },
    { counts: { noReservation: 1 } }, { counts: { stockRestored: -1 } },
    { counts: { unexpected: "cs_one" } }, { counts: { refundObserved: 1 } },
    { counts: { disputeObserved: 1 } }]) {
    const database = connection(options);
    await assert.rejects(inspectPaidCheckouts({ ...fixture([session("cs_one")]), database }), refusal);
    assert.equal(database.calls.at(-1).sql, "ROLLBACK");
  }
});
