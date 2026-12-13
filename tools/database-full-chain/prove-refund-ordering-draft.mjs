// PostgreSQL 17 only, after applying the chain to a marked, empty test DB.
// No network provider. The owner seeds and inspects. A separate runtime login
// executes the unchanged application wrapper under the database permissions.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@prisma/client";
import { loadWithStubs } from "../../tests/helpers/load-with-stubs.mjs";
import * as context from "../../src/lib/dbUserContextState.ts";
import * as orderState from "../../src/lib/orderStaffReadState.ts";
import * as sqlErrors from "../../src/lib/prismaRawSqlError.ts";
import { stripeWebhookEventReservationFromRows, stripeWebhookCompletionFromRows } from "../../src/lib/stripeWebhookEventState.ts";
import { orderPaymentRefundOutcomesFromRows } from "../../src/lib/orderPaymentEventReadState.ts";
import { workshopPaymentState, ordersAwaitingFulfillment } from "../../src/lib/workshopQueue.ts";
import { latestSuccessfulRefund } from "../../src/lib/stripeWebhookState.ts";
import { applySignedRefundWebhook, observeSignedRefund } from "../../src/lib/orderPaymentSignedWebhook.ts";
import { isFullRefundOnHold, orderPaymentPresentationState } from "../../src/lib/orderPaymentPresentation.ts";
import { compareRefundCharge } from "../../src/lib/refundChargeComparison.ts";
import { proveCaseRefundRecoveryFindings } from "./scenarios/case-refund-recovery.mjs";
import { assertDisposablePostgresTarget } from "./postgres/adapter.mjs";

const url = assertDisposablePostgresTarget(process.env.DATABASE_FULL_CHAIN_PROOF_DATABASE_URL,
  undefined, { expectedMajor: "17" });
assert.equal(url.host, "127.0.0.1:55191");
assert.equal(url.search, "?sslmode=disable");
const owner = new pg.Client({ connectionString: url.href });
const runtime = new URL(url);
runtime.username = "grainline_app_runtime";
runtime.password = randomUUID();
const app = new PrismaClient({ adapter: new PrismaPg({ connectionString: runtime.href }) });
const draft = readFileSync("docs/rls-drafts/refund-observation-order.sql", "utf8");

async function order(id) {
  await owner.query("BEGIN");
  await owner.query(`INSERT INTO public."Order" (id, "buyerId", "sellerProfileId", "createdAt",
    "paidAt","stripeSessionId","stripeChargeId",currency,"chargedTotalCents","itemsSubtotalCents",
    "shippingAmountCents","taxAmountCents","fulfillmentMethod","fulfillmentStatus")
    VALUES ($1,'buyer','shop',now()-interval '1 day',now()-interval '1 day','cs_'||$1,
      'ch_'||$1,'usd',12999,10000,999,2000,'SHIPPING','PENDING')`, [id]);
  await owner.query(`INSERT INTO public."OrderItem"
    (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
    VALUES ($1,$1,'piece','shop',1,10000,now())`, [id]);
  await owner.query(`UPDATE public."Order" SET "shippoRateObjectId"='rate_'||id,
    "quotedShippingAmountCents"=999 WHERE id=$1`, [id]);
  await owner.query("COMMIT");
}

async function begin(eventId, chargeId) {
  return stripeWebhookEventReservationFromRows(await app.$queryRaw`
    SELECT action, claim_generation FROM public.grainline_stripe_webhook_begin(
      ${eventId}, 'charge.refunded', ${chargeId})`);
}

async function complete({ eventId, chargeId, claimGeneration }) {
  assert.equal(stripeWebhookCompletionFromRows(await app.$queryRaw`
    SELECT public.grainline_stripe_webhook_complete(${eventId}, ${claimGeneration}) AS result`), "completed");
  assert.equal((await begin(eventId, chargeId)).action, "processed");
}

async function prepare(id, suffix, seconds, total, individual = null) {
  const eventId = "evt_" + id + suffix;
  const chargeId = "ch_" + id;
  const lease = await begin(eventId, chargeId);
  assert.equal(lease.action, "process");
  const input = {
    eventId, chargeId, claimGeneration: lease.claimGeneration, eventCreatedSeconds: seconds,
    amountRefundedCents: total, currency: "usd",
    refundId: individual ? "re_" + id + suffix : null, refundAmountCents: individual,
    refundStatus: individual ? "succeeded" : null, refundCreatedSeconds: individual ? seconds : null,
    refundReason: null,
  };
  return input;
}

async function observe(...params) {
  const input = await prepare(...params);
  const { eventId, amountRefundedCents: total, refundAmountCents: individual } = input;
  const [id] = params;
  const result = await app.$transaction(tx => applySignedRefundWebhook(tx, input));
  assert.equal(result.action, "inserted");
  assert.equal(result.orderId, id);
  assert.deepEqual(await applySignedRefundWebhook(app, input), {
    ...result, action: "replay", orderUpdated: false,
  });
  const { rows: [record] } = await owner.query(`SELECT e."amountCents" AS amount,
    e.metadata->>'totalRefundedCents' AS total, a.metadata->'hasOrderUpdate' AS changed
    FROM public."OrderPaymentEvent" e JOIN public."SystemAuditLog" a
      ON a.metadata->>'orderPaymentEventId'=e.id AND a.action='STRIPE_REFUND_RECORDED'
    WHERE e."stripeEventId"=$1 AND a."targetId"=e."orderId"`, [eventId]);
  assert.deepEqual(record, { amount: individual ?? total, total: String(total), changed: result.orderUpdated });
  await complete(input);
  return result.orderUpdated;
}

async function summary(id) {
  const { rows: [row] } = await owner.query(`SELECT "sellerRefundAmountCents" AS cents,
    "sellerRefundId" AS ref, "paymentRefundBlocked" AS blocked, "reviewNeeded" AS review
    FROM public."Order" WHERE id=$1`, [id]);
  assert.ok(row.blocked && row.review);
  return row;
}

async function ship(id) {
  const [{ result }] = await app.$queryRaw`SELECT public.grainline_order_seller_fulfillment_transition(
    'maker', ${id}::text, 'shipped', 'Other', 'TestOnly12345') AS result`;
  return result.outcome === "changed" ? "changed" : result.reason;
}

async function claimLabel(id) {
  const [{ result }] = await app.$queryRaw`SELECT public.grainline_order_seller_label_claim(
    'maker', ${id}::text, NULL) AS result`;
  return result;
}

async function pickup(id) {
  const [{ result }] = await app.$queryRaw`SELECT public.grainline_order_seller_fulfillment_transition(
    'maker', ${id}::text, 'ready_for_pickup', NULL, NULL) AS result`;
  return result.reason ?? result.outcome;
}

async function recurringIdentity(id, after) {
  await order(id);
  await observe(id, "a", now, 500, 500);
  if (after) {
    await owner.query(`UPDATE public."Order" SET "reviewNote"='Keep the prior transfer reference' WHERE id=$1`, [id]);
  }
  const older = { id: "re_" + id + "a", status: "succeeded", amount: 500, created: now };
  const pending = { id: "re_" + id + "b", status: "pending", amount: 12499, created: now + 1 };
  const picked = latestSuccessfulRefund([pending, older]);
  assert.equal(picked, older);
  const input = await prepare(id, "b", now + 1, 12999);
  Object.assign(input, {
    refundId: picked.id, refundAmountCents: picked.amount,
    refundStatus: picked.status, refundCreatedSeconds: picked.created,
  });
  const result = await app.$transaction(tx => applySignedRefundWebhook(tx, input));
  assert.equal((await applySignedRefundWebhook(app, input)).action, "replay");
  await assert.rejects(applySignedRefundWebhook(app, { ...input, amountRefundedCents: 12000 }),
    /Signed refund replay payload is inconsistent/);
  await complete(input);
  const stored = await summary(id);
  const outcome = await ship(id);
  console.log("Same individual ID", stored.cents, "shipment", outcome);
  assert.equal(stored.ref, older.id);
  assert.equal(stored.cents, after ? 12999 : 500);
  assert.equal(result.orderUpdated, after);
  assert.equal(outcome, after ? "refunded" : "changed");
  if (after) {
    assert.match((await owner.query(`SELECT "reviewNote" FROM public."Order" WHERE id=$1`, [id])).rows[0].reviewNote,
      /^Keep the prior transfer reference\nStripe reported a larger/);
    assert.deepEqual(await claimLabel(id), { outcome: "conflict", reason: "refunded" });
    const outcomes = orderPaymentRefundOutcomesFromRows(await app.$queryRaw`
      SELECT * FROM public.grainline_order_payment_seller_refund_outcomes('maker', ARRAY[${id}::text])`);
    const buyers = orderPaymentRefundOutcomesFromRows(await app.$queryRaw`
      SELECT * FROM public.grainline_order_payment_buyer_refund_outcomes('buyer', ARRAY[${id}::text])`);
    assert.deepEqual(outcomes, buyers);
    const { rows: [queueOrder] } = await owner.query(`SELECT id, "paidAt", "itemsSubtotalCents", "shippingAmountCents",
      "taxAmountCents", "giftWrappingPriceCents", "sellerRefundAmountCents", "fulfillmentStatus" FROM public."Order" WHERE id=$1`, [id]);
    assert.equal(workshopPaymentState(queueOrder, outcomes.get(id)), "ON_HOLD");
    assert.deepEqual(ordersAwaitingFulfillment([queueOrder], outcomes), []);
    const { rows: [raw] } = await owner.query(`SELECT status, "amountCents", metadata->>'totalRefundedCents' AS total
      FROM public."OrderPaymentEvent" WHERE "stripeEventId"=$1`, [input.eventId]);
    assert.deepEqual(raw, { status: "succeeded", amountCents: 500, total: "12999" });
    const { rows: [group] } = await owner.query("SELECT public.grainline_order_seller_list_group($1) AS state", [id]);
    assert.equal(group.state, "TO_SHIP");
  }
}

async function reordered(id, after) {
  await order(id);
  assert.equal(await observe(id, "a", now, 12999), true);
  const full = await summary(id);
  assert.equal(full.cents, 12999);
  assert.equal(await observe(id, "b", now - 37, 500), !after);
  const current = await summary(id);
  if (after) assert.deepEqual(current, full);
  else assert.equal(current.cents, 500);
  const [seller] = await app.$queryRaw`SELECT amount_cents, status FROM public.grainline_order_payment_seller_refund_outcomes('maker', ARRAY[${id}::text])`;
  const [buyer] = await app.$queryRaw`SELECT amount_cents, status FROM public.grainline_order_payment_buyer_refund_outcomes('buyer', ARRAY[${id}::text])`;
  assert.deepEqual(buyer, seller);
  if (after) assert.deepEqual(seller, { amount_cents: 12999, status: "refunded" });
  const foreign = await app.$queryRaw`SELECT * FROM public.grainline_order_payment_seller_refund_outcomes('buyer', ARRAY[${id}::text])`;
  assert.deepEqual(foreign, []);
  const state = orderPaymentPresentationState({
    paid: true, orderTotalCents: 12999, refundAmountCents: current.cents,
    refundRecorded: true, providerRefundStatus: seller.status,
  });
  assert.equal(isFullRefundOnHold(state, current.cents, 12999, "PENDING"), after);
  const outcome = await ship(id);
  console.log(after ? "Protected" : "Predecessor", current.cents, state, "hold", after, "shipment", outcome);
  assert.equal(outcome, after ? "refunded" : "changed");
}

// Exercise both real Prisma queries and the real detail decoder. Only replace
// Next's module aliases. The staff URL belongs to this disposable database.
const { readStaffOrderDetail } = loadWithStubs("src/lib/orderStaffReadAuthority.ts", {
  "@prisma/client": { Prisma }, "@/lib/dbUserContextState": context,
  "@/lib/orderStaffReadState": orderState, "@/lib/prismaRawSqlError": sqlErrors,
});
const { markStaffOrderReviewed } = loadWithStubs("src/lib/orderStaffMutationAuthority.ts", {
  "@/lib/dbUserContextState": context,
});

async function proveStaleReview(staff, staffClient, fixed) {
  const read = async () => (await staff.query(fixed
    ? `SELECT d.review_note, d.review_needed, public.grainline_order_staff_review_version('admin', d.order_id) AS version
         FROM public.grainline_order_staff_detail_v2('admin','reviewstale') d`
    : "SELECT review_note, review_needed FROM public.grainline_order_staff_detail_v2('admin','reviewstale')")).rows[0];
  const submit = async (version) => (await staff.query(fixed
    ? "SELECT public.grainline_order_staff_mark_reviewed_v2('admin','reviewstale',$1) AS result"
    : "SELECT public.grainline_order_staff_mark_reviewed('admin','reviewstale') AS result",
    fixed ? [version] : [])).rows[0].result;
  const count = async () => (await owner.query(`SELECT count(*)::int AS n FROM public."AdminAuditLog"
    WHERE action='MARK_ORDER_REVIEWED' AND "targetId"='reviewstale'`)).rows[0].n;
  await owner.query(`UPDATE public."Order" SET "reviewNeeded"=true, "reviewNote"='Original' WHERE id='reviewstale'`);
  const initial = await read();
  const display = await readStaffOrderDetail("admin", "reviewstale", staffClient);
  assert.equal(display.reviewNote, "Original");
  assert.equal(display.reviewVersion, initial.version ?? null);
  assert.equal(initial.review_note, "Original");
  const note = "SELECT public.grainline_order_staff_append_note('admin','reviewstale','Updated review evidence') AS result";
  assert.equal((await staff.query(note)).rows[0].result, "updated");
  const outcome = fixed
    ? await markStaffOrderReviewed("admin", "reviewstale", staffClient, display.reviewVersion)
    : await submit(initial.version);
  console.log(fixed ? "Protected" : "Predecessor", "stale review after new note:", outcome);
  assert.equal(outcome, fixed ? "stale" : "updated");
  const latest = await read();
  assert.equal(latest.review_needed, fixed);
  assert.match(latest.review_note, /Updated review evidence/);
  assert.equal(await count(), 1);
  if (!fixed) return;
  assert.match(latest.version, /^[0-9a-f]{64}$/);
  assert.notEqual(initial.version, latest.version);
  for (const invalid of [null, "", "a".repeat(64)]) assert.equal(await submit(invalid), "stale");
  await assert.rejects(staff.query("SELECT public.grainline_order_staff_mark_reviewed('admin','reviewstale')"), /permission denied/);
  await assert.rejects(staff.query("SELECT public.grainline_order_staff_review_version('buyer','reviewstale')"), /active staff/);
  await assert.rejects(app.$queryRaw`SELECT public.grainline_order_staff_review_version('admin','reviewstale')`, /permission denied/);
  await assert.rejects(app.$queryRaw`SELECT public.grainline_order_staff_mark_reviewed_v2('admin','reviewstale',${latest.version})`, /permission denied/);

  // A review that starts while a writer owns the row must recheck after waiting.
  await owner.query("BEGIN");
  let waiting = false;
  let submitted;
  try {
    await owner.query(`UPDATE public."Order" SET "reviewNote"=repeat('x',10000) WHERE id='reviewstale'`);
    submitted = submit(latest.version).then(result => ({ result }), error => ({ error }));
    for (let i = 0; i < 100 && !waiting; i++) {
      waiting = (await owner.query("SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting",
        [staff.processID])).rows[0].waiting;
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
    }
    await owner.query("COMMIT");
  } catch (error) {
    await owner.query("ROLLBACK");
    throw error;
  }
  assert.deepEqual(await submitted, { result: "stale" });
  assert.equal(waiting, true);
  assert.equal(await count(), 1);
  const fresh = await read();
  assert.equal(fresh.review_note.length, 10000);
  const full = await readStaffOrderDetail("admin", "reviewstale", staffClient);
  assert.equal(full.reviewVersion, fresh.version);
  await owner.query(`INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      VALUES ('reviewer','reviewer','reviewer@example.test','Reviewer','EMPLOYEE',false,now(),now())`);
  const employee = await readStaffOrderDetail("reviewer", "reviewstale", staffClient);
  assert.match(employee.reviewVersion, /^[0-9a-f]{64}$/);
  assert.notEqual(employee.reviewVersion, full.reviewVersion);
  assert.equal(await markStaffOrderReviewed("reviewer", "reviewstale", staffClient, full.reviewVersion), "stale");
  await owner.query(`UPDATE public."User" SET banned=true WHERE id='reviewer'`);
  await assert.rejects(markStaffOrderReviewed("reviewer", "reviewstale", staffClient, employee.reviewVersion), /active staff/);
  // Simulate a role refresh from an older checkout and a failed audit insert.
  // Both failures must leave the same review available to the original actor.
  await owner.query(`GRANT EXECUTE ON FUNCTION public.grainline_order_staff_mark_reviewed(text,text)
      TO grainline_staff_read_runtime;
    ALTER TABLE public."AdminAuditLog" ADD CONSTRAINT test_review_failure
      CHECK (action <> 'MARK_ORDER_REVIEWED' OR "targetId" <> 'reviewstale') NOT VALID`);
  try {
    assert.equal((await staff.query("SELECT public.grainline_order_staff_mark_reviewed('admin','reviewstale') AS result")).rows[0].result,
      "unchanged");
    await assert.rejects(submit(fresh.version), error => error.code === "23514" && error.constraint === "test_review_failure");
    assert.deepEqual(await read(), fresh);
    assert.equal(await count(), 1);
  } finally {
    await owner.query(`ALTER TABLE public."AdminAuditLog" DROP CONSTRAINT test_review_failure;
      REVOKE EXECUTE ON FUNCTION public.grainline_order_staff_mark_reviewed(text,text)
        FROM grainline_staff_read_runtime`);
  }
  assert.equal(await markStaffOrderReviewed("admin", "reviewstale", staffClient, full.reviewVersion), "updated");
  assert.equal(await submit(fresh.version), "unchanged");
  assert.equal((await read()).version, null);
  assert.equal(await count(), 2);
  assert.equal((await owner.query(`SELECT metadata->>'reviewVersion' AS version FROM public."AdminAuditLog"
    WHERE action='MARK_ORDER_REVIEWED' AND "targetId"='reviewstale' AND metadata ? 'reviewVersion'`)).rows[0].version, fresh.version);
  // Same note and flags, new review. The old approval must stay unusable.
  await owner.query(`UPDATE public."Order" SET "reviewNeeded"=true WHERE id='reviewstale'`);
  assert.equal(await submit(fresh.version), "stale");
  assert.equal(await count(), 2);
  await owner.query(`UPDATE public."Order" SET "labelClawbackStatus"='MANUAL_REVIEW' WHERE id='reviewstale'`);
  assert.equal((await read()).version, null);
  assert.equal(await submit(fresh.version), "unchanged");
  assert.equal(await count(), 2);
  console.log("Locked review race, full note, version replay, audit, label hold and staff isolation passed");
}

async function proveLateUpdates(staff, staffClient) {
  const lifecycle = readFileSync("docs/rls-drafts/refund-lifecycle.sql", "utf8");
  const id = "later";
  const event = {
    id: "evt_latefailure", type: "refund.failed", created: now,
    data: { object: { id: "re_latera", object: "refund", charge: "ch_later", payment_intent: "pi_later",
      amount: 12999, currency: "usd", created: now - 5, status: "failed" } },
  };
  const refund = event.data.object;
  const reserve = async (e) => stripeWebhookEventReservationFromRows(await app.$queryRaw`
    SELECT * FROM public.grainline_stripe_webhook_begin(${e.id}, ${e.type}, ${e.data.object.id})`);
  const finish = async (e, gen) => {
    assert.equal(stripeWebhookCompletionFromRows(await app.$queryRaw`
      SELECT public.grainline_stripe_webhook_complete(${e.id}, ${gen}) AS result`), "completed");
    assert.equal((await reserve(e)).action, "processed");
  };
  const read = async () => {
    const buyer = await app.$queryRaw`SELECT * FROM public.grainline_order_payment_buyer_refund_outcomes('buyer', ARRAY['later'])`;
    const seller = await app.$queryRaw`SELECT * FROM public.grainline_order_payment_seller_refund_outcomes('maker', ARRAY['later'])`;
    assert.deepEqual(buyer, seller);
    return orderPaymentRefundOutcomesFromRows(buyer).get(id);
  };
  await order(id);
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_later' WHERE id='later'`);
  await observe(id, "a", now - 5, 12999, 12999);
  await owner.query(`UPDATE public."Order" SET "reviewNeeded"=false, "reviewNote"='Preserve evidence' WHERE id='later'`);
  const snapshot = async () => (await owner.query(`SELECT "sellerRefundId","sellerRefundAmountCents",
    "paymentRefundBlocked","fulfillmentStatus","refundClaimId", "paidAt", "itemsSubtotalCents",
    "shippingAmountCents", "taxAmountCents", "giftWrappingPriceCents", id FROM public."Order" WHERE id='later'`)).rows[0];
  const before = await snapshot();
  assert.equal(before.refundClaimId, null);
  assert.equal(workshopPaymentState(before, await read()), "FULLY_REFUNDED");
  const { claimGeneration: gen } = await reserve(event);
  await owner.query(lifecycle);
  const [access] = await app.$queryRaw`SELECT session_user, has_table_privilege('public."RefundObservation"', 'SELECT') AS direct,
    has_table_privilege('public."RefundObservation"', 'INSERT') AS insertable,
    has_function_privilege('public.grainline_refund_needs_review(text)', 'EXECUTE') AS helper`;
  assert.deepEqual(access, { session_user: "grainline_app_runtime", direct: false, insertable: false, helper: false });
  const apply = (e, generation = gen) => observeSignedRefund(app, e, generation);
  await assert.rejects(apply(event, gen + 1n), /receipt no longer current/);
  for (const patch of [{ id: "re_else" }, { charge: "ch_other" }, { payment_intent: "pi_other" },
    { currency: "cad" }, { amount: 13000 }, { amount: 12998 }]) {
    await assert.rejects(apply({ ...event, data: { object: { ...refund, ...patch } } }),
      /receipt no longer current|payment mismatch|Conflicting refund identity/);
  }
  assert.equal((await read()).status, "succeeded");
  await Promise.all([apply(event), apply(event)]);
  await assert.rejects(apply({ ...event, created: now + 1 }), /Conflicting refund replay/);
  await finish(event, gen);
  await assert.rejects(apply(event), /receipt no longer current/);
  const pending = await read();
  assert.equal(pending.status, "needs_review");
  assert.equal(workshopPaymentState(before, pending), "ON_HOLD");
  assert.deepEqual(ordersAwaitingFulfillment([before], new Map([[id, pending]])), []);
  assert.deepEqual(await app.$queryRaw`SELECT * FROM public.grainline_order_payment_buyer_refund_outcomes('maker',ARRAY['later'])`, []);
  assert.deepEqual(await app.$queryRaw`SELECT * FROM public.grainline_order_payment_seller_refund_outcomes('buyer',ARRAY['later'])`, []);
  assert.equal((await owner.query("SELECT public.grainline_order_seller_list_group('later') AS status")).rows[0].status, "TO_SHIP");
  assert.equal(await ship(id), "refunded");
  assert.deepEqual(await claimLabel(id), { outcome: "conflict", reason: "refunded" });
  for (const [suffix, offset] of [["older", -2], ["equal", 0], ["newer", 2]]) {
    const success = { ...event, type: "refund.updated", id: "evt_" + suffix, created: now + offset,
      data: { object: { ...refund, status: "succeeded" } } };
    const lease = await reserve(success);
    await apply(success, lease.claimGeneration);
    await finish(success, lease.claimGeneration);
    assert.equal((await read()).status, "needs_review");
  }
  assert.deepEqual(await snapshot(), before);
  const flags = (await owner.query(`SELECT "reviewNeeded", "reviewNote",
    (SELECT count(*)::int FROM public."OrderPaymentEvent" WHERE "orderId"='later') AS payments,
    (SELECT count(*)::int FROM public."RefundObservation" WHERE "orderId"='later') AS observations
    FROM public."Order" WHERE id='later'`)).rows[0];
  assert.equal(flags.reviewNeeded, true);
  assert.match(flags.reviewNote, /^Preserve evidence\nStripe refund update \(failed, re_latera\)/);
  assert.equal(flags.payments, 1);
  assert.equal(flags.observations, 4);
  await proveStaleReview(staff, staffClient, true);
  // A second notice for the same amount can leave the Order row untouched.
  // The append-only event count must invalidate the old view anyway.
  const partial = await readStaffOrderDetail("admin", "partial", staffClient);
  assert.match(partial.reviewVersion, /^[0-9a-f]{64}$/);
  const repeat = await prepare("partial", "again", now + 8, 500, 500);
  repeat.refundId = "re_partiala";
  assert.equal((await applySignedRefundWebhook(app, repeat)).orderUpdated, false);
  await complete(repeat);
  assert.equal(await markStaffOrderReviewed("admin", "partial", staffClient, partial.reviewVersion), "stale");
  const next = await readStaffOrderDetail("admin", "partial", staffClient);
  assert.equal(next.reviewNote, partial.reviewNote);
  assert.equal(next.reviewNeeded, true);
  assert.notEqual(next.reviewVersion, partial.reviewVersion);
  const held = await readStaffOrderDetail("admin", "later", staffClient);
  assert.equal(held.reviewVersion, null);
  await assert.rejects(app.$queryRaw`SELECT public.grainline_order_staff_refund_snapshot('admin','later')`, /permission denied/);
  await owner.query(`UPDATE public."User" SET banned=false WHERE id='reviewer'`);
  for (const actor of ["reviewer", "buyer", "missing"]) {
    await assert.rejects(staff.query("SELECT public.grainline_order_staff_refund_snapshot($1,'later')", [actor]),
      error => error.code === "42501");
  }
  const evidence = (await staff.query("SELECT public.grainline_order_staff_refund_snapshot('admin','later') AS data")).rows[0].data;
  assert.equal(evidence.history.length, 5);
  assert.equal(evidence.history.filter(r => r.status === "failed").length, 1);
  assert.doesNotMatch(JSON.stringify(evidence), /Preserve evidence|reviewNote|example.test|metadata/);
  let calls = 0;
  const provider = {
    charges: { retrieve: async () => {
      calls++;
      return { object: "charge", id: "ch_later", payment_intent: "pi_later", currency: "usd",
        livemode: false, paid: true, captured: true, status: "succeeded", amount_captured: 12999,
        amount: 12999, amount_refunded: 12999, refunded: true, disputed: false,
        source_transfer: null, transfer_data: null };
    } },
    refunds: { list: async () => ({ object: "list", has_more: false, data: [
      { ...refund, status: "succeeded", source_transfer_reversal: null, transfer_reversal: null },
    ] }) },
    disputes: { list: async () => ({ object: "list", has_more: false, data: [] }) },
  };
  const compare = target => compareRefundCharge(staffClient, provider, "admin", target);
  assert.equal(await compare("missing"), "incomplete");
  assert.equal(calls, 0);
  assert.equal(await compare(id), "difference");
  assert.equal(calls, 2);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await readStaffOrderDetail("admin", id, staffClient)).reviewNote, flags.reviewNote);
  const original = provider.refunds.list;
  provider.refunds.list = async () => {
    const newer = { ...event, id: "evt_duringinspection", created: now + 3 };
    const lease = await reserve(newer);
    await apply(newer, lease.claimGeneration);
    await finish(newer, lease.claimGeneration);
    return original();
  };
  assert.equal(await compare(id), "changed");
  assert.deepEqual(await snapshot(), before);
  assert.equal((await read()).status, "needs_review");
  console.log("Admin-only snapshot, comparison without mutation and concurrent refund notice passed");
  console.log("Staff Prisma read and mutation, unchanged Order with new payment evidence, and blocked display passed");
  {
    const readStaff = async () => (await staff.query(`SELECT review_needed,review_note
      FROM public.grainline_order_staff_detail_v2('admin','later')`)).rows[0];
    const detail = await readStaff();
    assert.equal(detail.review_needed, true);
    assert.match(detail.review_note, /Stripe refund update/);
    await assert.rejects(staff.query('SELECT * FROM public."RefundObservation"'), /permission denied/);
    await assert.rejects(staff.query("SELECT public.grainline_refund_needs_review('later')"), /permission denied/);
    await assert.rejects(staff.query("SELECT public.grainline_order_staff_mark_reviewed_v2('buyer','later',null)"), /active staff/);
    for (const target of ["later", "fixed", "newid", "old", "oldid", "review", "normal", "missing"]) {
      const { rows: [review] } = await staff.query(`SELECT
        public.grainline_order_staff_review_version('admin',$1) AS version,
        public.grainline_order_staff_mark_reviewed_v2('admin',$1,repeat('a',64)) AS result`, [target]);
      assert.deepEqual(review, { version: null, result: "unchanged" });
    }
    assert.deepEqual(await readStaff(), detail);
  }
  console.log("Late failure, conflicting updates, duplicate receipts, permissions, fulfillment and participant views passed");
}

let staff, staffClient;
const now = Math.floor(Date.now() / 1000) - 120;
await owner.connect();
try {
  const { rows: [info] } = await owner.query(`SELECT current_user, current_database(),
    current_setting('server_version') AS version,
    current_setting('grainline.disposable_lab', true) AS marker`);
  assert.equal(info.current_user, "ci");
  assert.equal(info.current_database, "grainline_ci");
  assert.equal(info.marker, "refund_ordering");
  assertDisposablePostgresTarget(url.href, info.version, { expectedMajor: "17" });
  assert.equal((await owner.query('SELECT count(*) AS n FROM public."Order"')).rows[0].n, "0");
  await owner.query(`ALTER ROLE grainline_app_runtime LOGIN PASSWORD '${runtime.password}';
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      SELECT k,k,k||'@example.test','Fixture','USER',false,now(),now() FROM (VALUES ('buyer'),('maker')) s(k);
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      VALUES ('admin','admin','admin@example.test','Admin','ADMIN',false,now(),now());
    INSERT INTO public."SellerProfile" (id,"userId","displayName","displayNameNormalized","createdAt","updatedAt")
      VALUES ('shop','maker','Maker','maker',now(),now());
    INSERT INTO public."SellerProfilePrivate" ("sellerProfileId","updatedAt")
      VALUES ('shop',now()) ON CONFLICT DO NOTHING;
    INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
      "listingType","stockQuantity","isPrivate","createdAt","updatedAt")
      VALUES ('piece','shop','Test','Fixture',10000,'usd','ACTIVE','IN_STOCK',1,false,now(),now());`);
  async function permissions() {
    const [row] = await app.$queryRaw`SELECT session_user,
      has_table_privilege('public."Order"', 'UPDATE') AS direct,
      has_table_privilege('public."OrderPaymentEvent"', 'INSERT') AS ledger`;
    assert.deepEqual(row, { session_user: runtime.username, direct: false, ledger: false });
  }
  await permissions();
  await order("reviewstale");
  const staffUrl = new URL(url);
  staffUrl.username = "grainline_staff_read_runtime";
  staffUrl.password = randomUUID();
  await owner.query("ALTER ROLE grainline_staff_read_runtime PASSWORD '" + staffUrl.password + "'");
  staff = new pg.Client({ connectionString: staffUrl.href });
  await staff.connect();
  staffClient = new PrismaClient({ adapter: new PrismaPg({ connectionString: staffUrl.href }) });
  await proveStaleReview(staff, staffClient, false);
  await reordered("old", false);
  await recurringIdentity("oldid", false);
  // Reject a drifted third definition and roll back the first two replacements.
  const mismatch = draft.replace("7fa1844be9af9f6d", "0fa1844be9af9f6d");
  assert.notEqual(mismatch, draft);
  await assert.rejects(owner.query(mismatch), /Unexpected refund authority or privileges on .*seller_refund_outcomes/);
  await owner.query("ROLLBACK");
  await owner.query(draft);
  await permissions();
  await reordered("fixed", true);
  assert.equal((await summary("old")).cents, 500, "no silent repair of earlier orders");
  // Two open runtime transactions on distinct connections. Force the old
  // notice to wait on the same charge until the full refund commits.
  await order("race");
  const first = await prepare("race", "a", now, 12999);
  const delayed = await prepare("race", "b", now - 37, 500);
  const receipt = await app.$transaction(async tx => {
    const saved = await applySignedRefundWebhook(tx, first);
    assert.equal(saved.orderUpdated, true);
    const pending = app.$transaction(async other => applySignedRefundWebhook(other, delayed));
    // Start the second request without awaiting it inside the holder.
    const settled = Promise.resolve(pending).then(result => ({ result }), error => ({ error }));
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      const { rows } = await owner.query(`SELECT 1 FROM pg_catalog.pg_locks
        WHERE locktype='advisory' AND classid=913337 AND NOT granted`);
      waiting = rows.length > 0;
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(waiting, "second transaction waited on the charge");
    return { settled };
  });
  const outcome = await receipt.settled;
  if (outcome.error) throw outcome.error;
  assert.equal(outcome.result.orderUpdated, false);
  await complete(first);
  await complete(delayed);
  assert.equal((await summary("race")).cents, 12999);
  assert.equal(await ship("race"), "refunded");
  await order("tie");
  await observe("tie", "a", now, 500);
  assert.equal(await observe("tie", "b", now, 12999), true);
  const larger = await summary("tie");
  assert.equal(larger.cents, 12999);
  assert.equal(await observe("tie", "c", now, 500), false);
  assert.deepEqual(await summary("tie"), larger);
  assert.equal(await observe("tie", "d", now + 5, 700), false);
  assert.deepEqual(await summary("tie"), larger);
  await order("known");
  await observe("known", "a", now, 12999);
  assert.equal(await observe("known", "b", now - 10, 400, 400), false);
  assert.equal((await summary("known")).cents, 12999);
  // A delayed individual succeeded event cannot turn a newer unknown
  // full refund into a settled one or remove the seller's visible hold.
  assert.deepEqual(await app.$queryRaw`SELECT amount_cents, status
    FROM public.grainline_order_payment_seller_refund_outcomes('maker', ARRAY['known'])`,
  [{ amount_cents: 12999, status: "refunded" }]);
  assert.equal((await owner.query("SELECT public.grainline_order_seller_list_group('known') AS status")).rows[0].status, "TO_SHIP");
  assert.equal(await ship("known"), "refunded");
  assert.deepEqual(await app.$queryRaw`SELECT * FROM public.grainline_order_payment_buyer_refund_outcomes('maker', ARRAY['known'])`, []);
  const history = await app.$queryRaw`SELECT amount_cents FROM public.grainline_order_payment_staff_timeline('admin','known',25)`;
  assert.deepEqual(history.map(r => r.amount_cents).sort((a,b) => a - b), [400, 12999]);
  await assert.rejects(app.$queryRaw`SELECT * FROM public.grainline_order_payment_staff_timeline('buyer','known',25)`, /Staff payment timeline access denied/);
  assert.deepEqual(await claimLabel("known"), { outcome: "conflict", reason: "refunded" });
  const [{ result: preflight }] = await app.$queryRaw`SELECT public.grainline_order_seller_label_preflight('maker', 'known') AS result`;
  assert.deepEqual(preflight, { outcome: "conflict", reason: "refunded" });
  for (const id of ["pickup", "clear"]) {
    await order(id);
    await owner.query(`UPDATE public."Order" SET "fulfillmentMethod"='PICKUP', "shippingAmountCents"=0,
      "chargedTotalCents"=12000, "shippoRateObjectId"='pickup',"quotedShippingAmountCents"=0 WHERE id=$1`, [id]);
  }
  await observe("pickup", "a", now, 12000);
  await observe("pickup", "b", now - 1, 500);
  assert.equal(await pickup("pickup"), "refunded");
  assert.equal(await pickup("clear"), "changed");

  await order("label");
  const claim = await claimLabel("label");
  assert.equal(claim.outcome, "claimed");
  await observe("label", "a", now, 12999);
  await observe("label", "b", now - 1, 500);
  const [{ result: recorded }] = await app.$queryRaw`SELECT public.grainline_order_seller_label_provider_record(
    'maker','label',${claim.claimId}::text,${claim.claimGeneration}::bigint,'SUCCESS','txn_label',
    'https://example.test/label','rate_label',999,'usd','USPS','TestOnly12345',NULL) AS result`;
  assert.equal(recorded.outcome, "recorded");
  assert.equal(recorded.clawbackStatus, "MANUAL_REVIEW");
  assert.deepEqual((await owner.query(`SELECT "shippoTransactionId","fulfillmentStatus","trackingNumber",
    "shippedAt","reviewNeeded" FROM public."Order" WHERE id='label'`)).rows[0],
  { shippoTransactionId: "txn_label", fulfillmentStatus: "PENDING", trackingNumber: null, shippedAt: null, reviewNeeded: true });
  await order("partial");
  await observe("partial", "a", now, 500, 500);
  assert.equal(await ship("partial"), "changed");
  await order("normal");
  await observe("normal", "a", now, 500);
  await observe("normal", "b", now + 1, 12999, 12499);
  assert.equal((await summary("normal")).cents, 12999);
  assert.equal((await summary("normal")).ref, "re_normalb");
  await recurringIdentity("newid", true);
  // The same charge can contain a second, entirely successful refund.
  // A single object's success alone does not confirm that total.
  const [normal] = await app.$queryRaw`SELECT status FROM public.grainline_order_payment_buyer_refund_outcomes('buyer', ARRAY['normal'])`;
  assert.equal(normal.status, "refunded");
  // Reverse the timing and use the older timestamp for the larger notice.
  await order("backwards");
  await observe("backwards", "a", now, 500);
  await observe("backwards", "b", now - 1, 12999);
  assert.equal(await ship("backwards"), "refunded");
  await order("individual");
  await observe("individual", "a", now, 12999, 12999);
  assert.equal(await observe("individual", "b", now + 1, 500), false);
  assert.equal((await summary("individual")).cents, 12999);
  assert.equal(await ship("individual"), "refunded");
  const [final] = await app.$queryRaw`SELECT status FROM public.grainline_order_payment_buyer_refund_outcomes('buyer', ARRAY['individual'])`;
  assert.equal(final.status, "succeeded");
  await order("unchanged");
  await observe("unchanged", "a", now, 500, 500);
  const equal = await prepare("unchanged", "b", now + 1, 500, 500);
  equal.refundId = "re_unchangeda";
  assert.equal((await applySignedRefundWebhook(app, equal)).orderUpdated, false);
  await complete(equal);
  assert.equal(await ship("unchanged"), "changed");

  await order("review");
  await owner.query(`UPDATE public."Order" SET "sellerRefundId"='re_earlier',
    "sellerRefundAmountCents"=12999, "reviewNeeded"=false, "reviewNote"='Keep earlier evidence'
    WHERE id='review'`);
  assert.equal(await observe("review", "a", now, 500), true);
  assert.equal((await summary("review")).ref, "re_earlier");
  assert.match((await owner.query(`SELECT "reviewNote" FROM public."Order" WHERE id='review'`)).rows[0].reviewNote,
    /^Keep earlier evidence\nStripe reported a lower/);
  assert.equal(await ship("review"), "refunded");

  // Reuse existing Case/dispute scenarios with an actual second database login.
  // Route their runtime queries to that client, leaving seed/check queries on the owner.
  const client = new pg.Client({ connectionString: runtime.href });
  await client.connect();
  try {
    let restricted = false;
    const database = { query(sql, args) {
      if (sql === "SET SESSION AUTHORIZATION grainline_app_runtime") {
        assert.equal(restricted, false);
        restricted = true;
        return;
      }
      if (sql === "RESET SESSION AUTHORIZATION") {
        assert.equal(restricted, true);
        restricted = false;
        return;
      }
      return (restricted ? client : owner).query(sql, args);
    } };
    await proveCaseRefundRecoveryFindings({
      database, seller: { sellerProfileId: "shop" },
      expectDisputeFirstEventCase: true, scenarioNamespace: "refund_ordering",
    });
    assert.equal(restricted, false);
    console.log("Six Case refund and dispute scenarios passed on distinct logins");
  } finally {
    await client.end();
  }
  await assert.rejects(owner.query(draft), /Unexpected refund authority or privileges/);
  await owner.query("ROLLBACK");
  await proveLateUpdates(staff, staffClient);
  await permissions();
  console.log("Matched audit and ledger, replay, timestamp ties, forward updates and separate runtime grants");
} finally {
  await Promise.allSettled([app.$disconnect(), owner.end(), staff?.end(), staffClient?.$disconnect()]);
}
