// PostgreSQL 17 only, after applying the chain to a marked, empty test DB.
// No network provider. The owner seeds and inspects. A separate runtime login
// executes the unchanged application wrapper under the database permissions.
import { buyerPages } from "../../tests/helpers/buyer-order-page.mjs";
import { receiptPage } from "../../tests/helpers/checkout-receipt-page.mjs";
import * as staffForm from "../../src/lib/staffFormText.ts";
import assert from "node:assert/strict";
import * as pin from "../../src/lib/adminPin.ts";
import { packageSwitches } from "../../src/lib/packageStage.mjs";
import * as lengths from "../../src/lib/textLength.ts";
import * as sanitize from "../../src/lib/sanitize.ts";
import * as money from "../../src/lib/money.ts";
import * as messageRows from "../../src/lib/caseMessagePageResult.ts";
import * as amounts from "../../src/lib/checkoutAmounts.ts";
import * as decisions from "../../src/lib/orderRefundReconciliationState.ts";
import * as crypto from "node:crypto";
import * as scan from "../../src/lib/refundProviderScan.ts";
import { inspectOrderRefundProviderEffect } from "../../src/lib/orderRefundProviderReconciliation.ts";
import * as providerErrors from "../../src/lib/stripeRefundProviderErrors.ts";
import * as marketplace from "../../src/lib/marketplaceRefunds.ts";
import * as notificationSources from "../../src/lib/notificationSources.ts";
import { localRefundEvidenceEventId } from "../../src/lib/localRefundEvidenceCore.ts";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { serialize } from "node:v8";
import { readFileSync } from "node:fs";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@prisma/client";
import { staffPaymentView } from "../../tests/helpers/staff-payment-view.mjs";
import * as paymentState from "../../src/lib/orderPaymentEventReadState.ts";
import { loadWithStubs } from "../../tests/helpers/load-with-stubs.mjs";
import * as context from "../../src/lib/dbUserContextState.ts";
import { inspectPaidCheckouts } from "../../scripts/paid-checkout-inventory.mjs";
import { fixture as paidFixture, session as paidSession } from "../../tests/helpers/paid-checkout-inventory.mjs";
import { executeOrderRefund648Inventory } from "../../scripts/order-refund-648-production-inventory.mjs";
import * as checkoutReview from "../../src/lib/orderCheckoutRefundReviewState.ts";
import * as participantState from "../../src/lib/orderParticipantDetailState.ts";
import { orderTotalCents } from "../../src/lib/orderTotals.ts";
import * as orderState from "../../src/lib/orderStaffReadState.ts";
import * as sqlErrors from "../../src/lib/prismaRawSqlError.ts";
import { stripeWebhookEventReservationFromRows, stripeWebhookCompletionFromRows } from "../../src/lib/stripeWebhookEventState.ts";
import { orderPaymentRefundOutcomesFromRows } from "../../src/lib/orderPaymentEventReadState.ts";
import { workshopPayment, ordersAwaitingFulfillment } from "../../src/lib/workshopQueue.ts";
import { latestSuccessfulRefund } from "../../src/lib/stripeWebhookState.ts";
import { applySignedDisputeWebhook, applySignedRefundWebhook, observeSignedRefund } from "../../src/lib/orderPaymentSignedWebhook.ts";
import { refundPausesHandoff, orderPaymentPresentationState } from "../../src/lib/orderPaymentPresentation.ts";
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

const receipts = receiptPage(app);
async function assertBuyerReceipt(id, expected) {
  const html = await receipts.render("buyer", ["cs_" + id], 12999);
  assert.match(html, expected);
  assert.match(html, /Original charge/);
  assert.doesNotMatch(html, /href="\/cart"|Thanks for buying handmade|has been paid/);
}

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

async function proveParticipantHistory() {
  const history = buyerPages(app);
  const id = "historyclaim";
  await order(id);
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id,
    "createdAt"=now()+interval '1 day' WHERE id=$1`, [id]);
  const [{ claim }] = await app.$queryRaw`SELECT public.grainline_seller_refund_claim('maker',${id}) AS claim`;
  assert.equal(claim.action, "claimed");
  const buyer = { actorUserId: "buyer", limit: 1 };
  const first = await history.read(buyer);
  assert.equal(first.rows[0].id, id);
  assert.equal(first.rows[0].sellerRefundState, "PROCESSING");
  assert.equal(first.rows[0].sellerRefundAmountCents, null);
  const sales = loadWithStubs("src/lib/orderParticipantReadAuthority.ts", {
    "@/lib/orderLabelAuthority": loadWithStubs("src/lib/orderLabelAuthority.ts", { "@prisma/client": { Prisma } }),
    "@/lib/db": { prisma: app }, "@prisma/client": { Prisma },
    "@/lib/dbUserContextState": await import("../../src/lib/dbUserContextState.ts"),
    "@/lib/orderParticipantReadState": await import("../../src/lib/orderParticipantReadState.ts"),
  });
  const seller = { actorUserId: "maker", limit: 1 };
  for (const read of [sales.readSellerOrderSummaryPage, sales.readSellerOrderGroupPage]) {
    const input = { ...seller, group: "ALL" };
    const page = await read(input);
    assert.equal(page.rows[0].id, id);
    assert.equal(page.rows[0].sellerRefundState, "PROCESSING");
    assert.equal(page.rows[0].sellerRefundAmountCents, null);
    assert.deepEqual(ordersAwaitingFulfillment(page.rows, new Map()), []);
    const older = await read({ ...input, cursor: page.cursor });
    assert.notEqual(older.rows[0].id, id);
    assert.deepEqual(await read({ ...input, cursor: older.cursor, direction: "newer" }), page);
    assert.deepEqual((await read({ ...input, actorUserId: "buyer" })).rows, []);
  }
  const second = await history.read({ ...buyer, cursor: first.cursor });
  assert.notEqual(second.rows[0].id, id);
  const back = await history.read({ ...buyer, cursor: second.cursor, direction: "newer" });
  assert.deepEqual(back, first);
  assert.equal((await history.read({ ...buyer, actorUserId: "maker" })).rows.length, 0);
  for (const path of ["src/app/account/page.tsx", "src/app/account/orders/page.tsx", "src/app/dashboard/orders/page.tsx"]) {
    const html = await history.render("buyer", path);
    const row = html.split(/<li\b/).find(part => part.includes("/dashboard/orders/" + id));
    assert.ok(row?.includes("Refund processing"), path);
    assert.doesNotMatch(row, /Preparing|Ready for pickup/);
    if (path === "src/app/account/page.tsx") {
      assert.equal(html.split("Recent orders")[0].includes("/dashboard/orders/" + id), false);
    }
  }
  // Detail deliberately refuses a legacy order above its 100-item ceiling.
  // One such order must not take down a page of otherwise valid history.
  await owner.query(`INSERT INTO public."OrderItem"
    (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
    SELECT 'olditem'||i,$1,'piece','shop',1,100,now() FROM generate_series(1,100) AS i`, [id]);
  const legacy = await history.read(buyer);
  assert.equal(legacy.rows[0].itemCount, 101);
  assert.equal(legacy.rows[0].items.length, 5);
  assert.equal(legacy.rows[0].sellerRefundState, null);
  assert.match(await history.render("buyer", "src/app/account/orders/page.tsx"), /Check order details/);
  // Read through the real application client, checking the projection before
  // the decoder can discard a field. Staff setup uses only synthetic rows.
  const client = { async $queryRaw(query) {
    const rows = await app.$queryRaw(query);
    assert.ok(rows.length > 0);
    for (const row of rows) assert.equal(Object.hasOwn(row, "buyer_email"), false);
    return rows;
  } };
  const ids = ["pausedshop", "removedaddress", "disputed", "eligible", "queuepickup", "long" + "x".repeat(126)];
  for (const key of ids) await order(key);
  await owner.query("BEGIN");
  await owner.query(`UPDATE public."Order"
    SET "createdAt"=now()+CASE WHEN id='disputed' THEN interval '3 days' ELSE interval '2 days' END,
        "buyerEmail"='fixture@example.invalid'
    WHERE id=ANY($1::text[])`, [ids]);
  await owner.query(`UPDATE public."Order" SET "sellerDeauthorizedAt"=now(),
    "sellerDeauthorizationEventId"='evt_queue', "reviewNeeded"=false WHERE id='pausedshop'`);
  await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=now(), "buyerEmail"=NULL
    WHERE id IN ('removedaddress','queuepickup')`);
  await owner.query(`UPDATE public."Order" SET "fulfillmentMethod"='PICKUP',
    "shippoRateObjectId"=NULL, "quotedShippingAmountCents"=NULL WHERE id='queuepickup'`);
  await owner.query(`INSERT INTO public."Case" (id,"orderId","buyerId","sellerId",reason,description,status,"sellerRespondBy","updatedAt")
    VALUES ('queueCase','disputed','buyer','maker','OTHER','An open case before fulfillment.','OPEN',now()+interval '1 day',now())`);
  await owner.query(`INSERT INTO public."CaseMessage" (id,"caseId","authorId","authorKind",body)
    VALUES ('queueMessage','queueCase','buyer','BUYER','An open case before fulfillment.')`);
  await owner.query("COMMIT");
  const buyerHolds = async () => new Map((await history.read({ ...buyer, limit: ids.length }))
    .rows.map(row => [row.id, row.handoffHold]));
  const initial = await buyerHolds();
  assert.equal(initial.get("disputed"), "CASE");
  assert.equal(initial.get("pausedshop"), "DEAUTHORIZED");
  assert.equal(initial.get("removedaddress"), "PURGED");
  assert.equal(initial.get("queuepickup"), null);
  assert.equal(initial.get(ids.at(-1)), "UNKNOWN");
  for (const path of ["src/app/account/page.tsx", "src/app/account/orders/page.tsx"]) {
    const html = await history.render("buyer", path);
    if (path === "src/app/account/page.tsx") {
      assert.equal(html.split("Recent orders")[0].includes("/dashboard/orders/disputed"), false);
    }
    const row = html.split(/<li\b/).find(part => part.includes("/dashboard/orders/disputed"));
    assert.ok(row?.includes("Open case"), path);
    assert.doesNotMatch(row, /Preparing|Ready for pickup/);
  }
  const input = { ...seller, limit: ids.length, group: "TO_SHIP" };
  await sales.readSellerOrderPage(input, client);
  for (const read of [sales.readSellerOrderSummaryPage, sales.readSellerOrderGroupPage]) {
    const { rows } = await read(input, client);
    const holds = new Map(rows.map(row => [row.id, row.handoffHold]));
    assert.equal(holds.get("pausedshop"), "DEAUTHORIZED");
    assert.equal(holds.get("removedaddress"), "PURGED");
    assert.equal(holds.get("disputed"), "CASE");
    assert.equal(holds.get(ids.at(-1)), "UNKNOWN");
    assert.deepEqual(ordersAwaitingFulfillment(rows, new Map()).map(row => row.id).sort(), ["eligible", "queuepickup"]);
  }
  const mark = async actor => (await app.$queryRaw`
    SELECT public.grainline_case_mark_resolved(${actor}, 'queueCase') AS result
  `)[0].result.status;
  assert.equal(await mark("buyer"), "PENDING_CLOSE");
  assert.equal((await buyerHolds()).get("disputed"), "CASE");
  const waiting = await sales.readSellerOrderGroupPage(input, client);
  assert.equal(waiting.rows.find(row => row.id === "disputed").handoffHold, "CASE");
  assert.equal(await mark("maker"), "RESOLVED");
  assert.equal((await buyerHolds()).get("disputed"), null);
  const resumed = await sales.readSellerOrderGroupPage(input, client);
  assert.deepEqual(ordersAwaitingFulfillment(resumed.rows, new Map()).map(row => row.id).sort(),
    ["disputed", "eligible", "queuepickup"]);
  const methods = async () => new Map((await history.read({ ...buyer, limit: ids.length }))
    .rows.map(row => [row.id, row.fulfillmentMethod]));
  const stored = await methods();
  assert.equal(stored.get("queuepickup"), "PICKUP");
  assert.equal(stored.get("eligible"), "SHIPPING");
  await owner.query(`UPDATE public."Order" SET "fulfillmentMethod"=NULL,
    "shippoRateObjectId"=NULL, "quotedShippingAmountCents"=NULL WHERE id='eligible'`);
  assert.equal((await buyerHolds()).get("eligible"), "UNKNOWN");
  const uncertain = await sales.readSellerOrderGroupPage(input, client);
  assert.equal(uncertain.rows.find(row => row.id === "eligible").handoffHold, "UNKNOWN");
  assert.deepEqual(ordersAwaitingFulfillment(uncertain.rows, new Map()).map(row => row.id).sort(),
    ["disputed", "queuepickup"]);
  await owner.query(`UPDATE public."Order" SET "shipToLine1"='Private fixture street' WHERE id='eligible'`);
  assert.equal((await methods()).get("eligible"), "SHIPPING");
  assert.equal((await buyerHolds()).get("eligible"), null);
  const restored = await sales.readSellerOrderGroupPage(input, client);
  assert.doesNotMatch(JSON.stringify(restored.rows), /Private fixture street/);
  console.log("Verified stored pickup, ambiguous historic orders and address-free handoff projection");
  console.log("Verified held sales, restored work after Case closure, pickup and seller list privacy");
  console.log("Verified participant history and Workshop before provider events, both cursors, isolation and oversized orders");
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
    const { rows: [queueOrder] } = await owner.query(`SELECT id, currency, "paidAt", "itemsSubtotalCents", "shippingAmountCents",
      "taxAmountCents", "giftWrappingPriceCents", "sellerRefundAmountCents", "fulfillmentStatus" FROM public."Order" WHERE id=$1`, [id]);
    const workshop = workshopPayment(queueOrder, outcomes.get(id));
    assert.equal(workshop.onHold, true);
    assert.equal(workshop.refundAmountCents, null);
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
  assert.equal(refundPausesHandoff(state, current.cents, 12999, "PENDING", seller.status), after);
  const outcome = await ship(id);
  console.log(after ? "Protected" : "Predecessor", current.cents, state, "hold", after, "shipment", outcome);
  assert.equal(outcome, after ? "refunded" : "changed");
}

// Exercise both real Prisma queries and the real detail decoder. Only replace
// Next's module aliases. The staff URL belongs to this disposable database.
const { readStaffOrderDetail, readStaffOrderPage } = loadWithStubs("src/lib/orderStaffReadAuthority.ts", {
  "@prisma/client": { Prisma }, "@/lib/dbUserContextState": context,
  "@/lib/orderStaffReadState": orderState, "@/lib/prismaRawSqlError": sqlErrors,
});
const { markStaffOrderReviewed } = loadWithStubs("src/lib/orderStaffMutationAuthority.ts", {
  "@/lib/dbUserContextState": context,
});

async function proveExternalReviewNotes(fixed) {
  const prefix = fixed ? "preserve" : "before";
  const disputeOrder = prefix + "dispute";
  await order(disputeOrder);
  await owner.query(`UPDATE public."Order" SET "reviewNeeded"=true, "reviewNote"='Preserve shipping evidence' WHERE id=$1`, [disputeOrder]);
  const disputeId = "du_" + disputeOrder;
  for (const [suffix, status, expected] of [["first", "needs_response", "applied"], ["next", "under_review", "conflict_recorded"]]) {
    const eventId = "evt_" + disputeOrder + suffix;
    const lease = stripeWebhookEventReservationFromRows(await app.$queryRaw`
      SELECT * FROM public.grainline_stripe_webhook_begin(${eventId}, 'charge.dispute.updated', ${disputeId})`);
    assert.equal(lease.action, "process");
    const result = await applySignedDisputeWebhook(app, {
      eventId, claimGeneration: lease.claimGeneration, disputeId, status, chargeId: "ch_" + disputeOrder,
      amountCents: 1300, currency: "usd", reason: "fraudulent", eventCreatedSeconds: now,
    });
    assert.equal(result.action, expected);
    const [{ result: done }] = await app.$queryRaw`SELECT public.grainline_stripe_webhook_complete(
      ${eventId}, ${lease.claimGeneration}) AS result`;
    assert.equal(done, "completed");
    const { rows: [record] } = await owner.query(`SELECT "reviewNote" AS note FROM public."Order" WHERE id=$1`, [disputeOrder]);
    assert.equal(record.note.startsWith("Preserve shipping evidence"), fixed);
    if (fixed) assert.match(record.note, /Stripe dispute charge.dispute.updated/);
    if (suffix === "next") assert.match(record.note, /conflicting dispute states/);
  }
  console.log(fixed ? "Protected" : "Predecessor", "dispute note preserved", fixed);
  for (const [kind, note] of [["short", "Check the shipping address"], ["full", "🪵".repeat(10000)]]) {
    const id = prefix + kind;
    await order(id);
    const read = async () => (await owner.query(`SELECT "reviewNote" AS note FROM public."Order" WHERE id=$1`, [id])).rows[0].note;
    await owner.query(`UPDATE public."Order" SET "reviewNeeded"=true, "reviewNote"=$2 WHERE id=$1`, [id, note]);
    await observe(id, "a", now, 500, 500);
    const first = await read();
    assert.equal(first.startsWith(note), fixed);
    await observe(id, "b", now + 1, 12999, 12499);
    const second = await read();
    assert.equal(second.startsWith(first), fixed);
    assert.equal((await summary(id)).cents, 12999);
    if (fixed) {
      if (kind === "full") assert.equal(second, note);
      else assert.match(second, /shipping address\nStripe refund.*\nAdditional Stripe refund/);
      await observe(id, "c", now + 2, 12999, 100);
      assert.equal(await read(), second);
    }
    console.log(fixed ? "Protected" : "Predecessor", kind, "review note after first and additional refund", first.startsWith(note), second.startsWith(note));
  }
}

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

async function proveMatchDecision(staff, staffClient) {
  const id = "matched";
  await order(id);
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_matched',
    "reviewNote"=repeat('x',10000),"reviewNeeded"=true WHERE id='matched'`);
  await observe(id, "a", now, 500, 500);
  await observe(id, "b", now + 1, 12999, 12499);
  const read = async (actor = "admin") => readStaffOrderDetail(actor, id, staffClient);
  const original = await read();
  assert.equal(original.reviewVersion, null);
  assert.equal(original.reviewNote.length, 10000);
  assert.match(original.reviewReason, /partial refunds/);
  const snapshot = async (target = id, actor = "admin") => (await staff.query(
    "SELECT public.grainline_order_staff_refund_snapshot($1,$2) AS s", [actor, target])).rows[0].s;
  const submit = async (seen, actor = "admin", target = id) => (await staff.query(
    "SELECT public.grainline_order_staff_match_test_refunds($1,$2,$3) AS result", [actor, target, seen])).rows[0].result;
  const count = async () => (await owner.query(`SELECT count(*)::int AS n FROM public."AdminAuditLog"
    WHERE action='MATCH_TEST_REFUNDS' AND "targetId"='matched'`)).rows[0].n;
  const { matchVersion: version } = await snapshot();
  assert.equal(typeof version, "string");
  assert.equal(version.length, 64);
  // Two distinct successful refunds can only report the individual
  // amount or their combined amount, even if updates arrive out of order.
  await order("oddtotal");
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_oddtotal',
    "reviewNeeded"=true WHERE id='oddtotal'`);
  await observe("oddtotal", "a", now, 501, 500);
  await observe("oddtotal", "b", now + 1, 12999, 12499);
  const inconsistent = await snapshot("oddtotal");
  assert.equal(inconsistent.recorded, 12999);
  assert.equal(inconsistent.history.length, 2);
  assert.equal(inconsistent.matchVersion, null, "501 cannot be formed from 500 and 12499");
  assert.equal(await submit(version, "admin", "oddtotal"), "stale");
  // A final sum can conceal a missing or impossible earlier payment.
  // Equal amounts are distinct when they have different refund IDs.
  for (const [target, first, second, eligible] of [
    ["threeexact", 500, 1000, true],
    ["threetied", 1000, 1000, true],
    ["threeodd", 500, 1001, false],
    ["threeoverlap", 500, 500, false],
  ]) {
    await order(target);
    await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id,
      "reviewNeeded"=true WHERE id=$1`, [target]);
    await observe(target, "a", now, first, 500);
    await observe(target, "b", now + 1, second, 500);
    await observe(target, "c", now + 2, 12999, 11999);
    const state = await snapshot(target);
    assert.equal(state.recorded, 12999);
    assert.equal(state.history.length, 3);
    assert.equal(state.matchVersion !== null, eligible, target);
    assert.equal((await readStaffOrderDetail("admin", target, staffClient)).reviewVersion, null);
    if (!eligible) {
      assert.equal(await submit(version, "admin", target), "stale");
      assert.equal((await owner.query(`SELECT FROM public."AdminAuditLog"
        WHERE action='MATCH_TEST_REFUNDS' AND "targetId"=$1`, [target])).rowCount, 0);
    }
  }
  console.log("Three-refund running totals, equal amounts, grouped updates and conflicts passed");
  await assert.rejects(app.$queryRaw`SELECT public.grainline_order_staff_match_test_refunds(
    'admin','matched',${version})`, /permission denied/);
  await assert.rejects(staff.query("SELECT public.grainline_refund_match_version('admin','matched')"), /permission denied/);
  await assert.rejects(staff.query("SELECT public.grainline_refund_warning('','')"), /permission denied/);
  await assert.rejects(submit(version, "buyer"), e => e.code === "42501");
  assert.equal(await submit(version, "second"), "stale");
  for (const target of ["later","partial","preservefull","normal","missing","preservedispute"]) {
    assert.equal((await snapshot(target))?.matchVersion ?? null, null);
    assert.equal(await submit(version, "admin", target), "stale");
  }
  assert.equal(await submit(null), "stale");
  assert.equal(await submit("bad"), "stale");
  assert.equal(await count(), 0);
  // An uncommitted change must invalidate a decision after the row lock wait.
  await owner.query("BEGIN");
  let waiting = false;
  let result;
  try {
    await owner.query(`UPDATE public."Order" SET "labelClawbackStatus"='MANUAL_REVIEW' WHERE id='matched'`);
    result = submit(version).then(value => ({ value }), error => ({ error }));
    for (let i = 0; i < 100 && !waiting; i++) {
      waiting = (await owner.query("SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting",
        [staff.processID])).rows[0].waiting;
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
    }
    await owner.query("COMMIT");
  } finally {
    if (!waiting) await owner.query("ROLLBACK");
  }
  assert.deepEqual(await result, { value: "stale" });
  assert.ok(waiting);
  assert.equal((await snapshot()).matchVersion, null);
  assert.match((await read()).reviewReason, /label cost/);
  await owner.query(`UPDATE public."Order" SET "labelClawbackStatus"=NULL WHERE id='matched'`);
  assert.equal(await submit(version), "stale");
  const fresh = (await snapshot()).matchVersion;
  const repeat = await prepare(id, "again", now + 2, 12999, 500);
  repeat.refundId = "re_matcheda";
  assert.equal((await applySignedRefundWebhook(app, repeat)).orderUpdated, false);
  await complete(repeat);
  assert.equal(await submit(fresh), "stale");
  assert.equal(await count(), 0);
  const seen = (await snapshot()).matchVersion;
  await owner.query(`ALTER TABLE public."AdminAuditLog" ADD CONSTRAINT refuse_test_match
    CHECK (action <> 'MATCH_TEST_REFUNDS') NOT VALID`);
  try {
    await assert.rejects(submit(seen), e => e.code === "23514" && e.constraint === "refuse_test_match");
    assert.equal(await count(), 0);
    assert.equal((await read()).reviewVersion, null);
  } finally {
    await owner.query(`ALTER TABLE public."AdminAuditLog" DROP CONSTRAINT refuse_test_match`);
  }
  const refunds = [500,12499].map((amount,i) => ({
    id: i ? "re_matchedb" : "re_matcheda", object: "refund", amount, payment_intent: "pi_matched",
    charge: "ch_matched", currency: "usd", status: "succeeded", transfer_reversal: null, source_transfer_reversal: null,
  }));
  const provider = {
    charges: { retrieve: async () => ({
      object: "charge", id: "ch_matched", payment_intent: "pi_matched", currency: "usd",
      livemode: false, paid: true, captured: true, status: "succeeded", amount_captured: 12999,
      amount: 12999, amount_refunded: 12999, refunded: true, disputed: false,
      source_transfer: null, transfer_data: null,
    }) },
    refunds: { list: async () => ({ object: "list", has_more: false, data: refunds }) },
    disputes: { list: async () => ({ object: "list", has_more: false, data: [] }) },
  };
  const preview = await compareRefundCharge(staffClient, provider, "admin", id);
  assert.deepEqual(preview, { status: "consistent", version: seen, count: 2, cents: 12999 });
  const orderState = async () => (await owner.query(`SELECT to_jsonb(o) AS record FROM public."Order" o WHERE id='matched'`)).rows[0].record;
  const before = await orderState();
  const outcomes = await Promise.all([submit(seen), staffClient.$queryRaw`
    SELECT public.grainline_order_staff_match_test_refunds('admin','matched',${seen}) AS result`.then(rows => rows[0].result)]);
  assert.deepEqual(outcomes.sort(), ["already_recorded", "recorded"]);
  assert.equal(await count(), 1);
  assert.deepEqual(await orderState(), before);
  assert.equal((await read("second")).reviewVersion, null);
  const next = await read();
  assert.equal(next.reviewNeeded, true);
  assert.equal(typeof next.reviewVersion, "string");
  assert.equal(await submit(seen), "already_recorded");
  const last = await prepare(id, "final", now + 3, 12999, 500);
  last.refundId = "re_matcheda";
  assert.equal((await applySignedRefundWebhook(app, last)).orderUpdated, false);
  await complete(last);
  assert.equal((await read()).reviewVersion, null);
  assert.equal(await markStaffOrderReviewed("admin", id, staffClient, next.reviewVersion), "unchanged");
  assert.equal(await submit(seen), "stale");
  assert.equal(await submit((await snapshot()).matchVersion), "recorded");
  const expired = await read();
  // Rehearse a decision expiring *during* a lock wait, without a ten-minute sleep.
  await owner.query("BEGIN");
  let dismissal;
  try {
    await owner.query(`SELECT id FROM public."Order" WHERE id='matched' FOR UPDATE`);
    dismissal = staff.query("SELECT public.grainline_order_staff_mark_reviewed_v2($1,$2,$3) AS result",
      ["admin", id, expired.reviewVersion])
      .then(({ rows }) => ({ value: rows[0].result }), error => ({ error }));
    let blocked = false;
    for (let i = 0; i < 100 && !blocked; i++) {
      blocked = (await owner.query("SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting",
        [staff.processID])).rows[0].waiting;
      if (!blocked) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(blocked);
    await owner.query("SELECT pg_sleep(0.025)");
    const adjusted = await owner.query(`UPDATE public."AdminAuditLog" a
      SET "createdAt"=(s.query_start AT TIME ZONE 'UTC') - interval '10 minutes' + interval '5 milliseconds'
      FROM pg_stat_activity s WHERE s.pid=$1 AND a.action='MATCH_TEST_REFUNDS' AND a."targetId"='matched'`,
      [staff.processID]);
    assert.equal(adjusted.rowCount, 2);
    await owner.query("COMMIT");
  } catch (error) {
    await owner.query("ROLLBACK");
    throw error;
  }
  assert.deepEqual(await dismissal, { value: "unchanged" });
  assert.equal((await read()).reviewVersion, null);
  assert.equal(await submit((await snapshot()).matchVersion), "recorded");
  const current = await read();
  assert.notEqual(current.reviewVersion, expired.reviewVersion);
  assert.equal(await markStaffOrderReviewed("admin", id, staffClient, expired.reviewVersion), "stale");
  assert.equal(await markStaffOrderReviewed("admin", id, staffClient, current.reviewVersion), "updated");
  assert.equal((await read()).reviewNeeded, false);
  assert.equal(await count(), 3);
  assert.equal(await ship(id), "refunded");
  assert.equal((await orderState()).sellerRefundAmountCents, 12999);
  assert.equal((await orderState()).reviewNote, original.reviewNote);
  console.log("Two-admin match, independent dismissal, audit failure, label race, stale and repeated decisions and fulfillment passed");
}

// Prove the second request actually waited for the first transaction, without
// relying on launch order or sleeps for correctness. Both callers use runtime.
async function raceDecisions(first, second) {
  const { winner, pending } = await app.$transaction(async tx => {
    const [{ pid }] = await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
    const winner = await first(tx);
    const pending = app.$transaction(second).then(result => ({ result }), error => ({ error }));
    for (let i = 0; i < 150; i++) {
      const waiting = await owner.query(`SELECT FROM pg_stat_activity
        WHERE usename=$1 AND $2::int=ANY(pg_blocking_pids(pid))`, [runtime.username,pid]);
      if (waiting.rowCount === 1) return { winner, pending };
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail("second runtime did not wait on the first");
  });
  return { winner, ...await pending };
}

// Insert historical, immutable evidence once, without changing any existing
// audit row or replacing the clock used by the actual recovery functions.
async function priorRetry(id) {
  const prior = "order-refund-reconcile:" + randomUUID();
  await owner.query(`WITH audit AS (
    INSERT INTO public."AdminAuditLog" (id,"adminId",action,"targetType","targetId",reason,metadata,undone,"createdAt")
    SELECT $2,'second','RETRY_EXISTING_SCOPE','ORDER_REFUND_CLAIM',"refundClaimId",
      'Check original payment.', '{}', false,"sellerRefundLockedAt" FROM public."Order" WHERE id=$1
    RETURNING id
  )
  INSERT INTO public."OrderRefundReconciliation" (id,"orderId","claimId","claimGeneration","claimSource",
    "claimSourceId","claimSourceGeneration","idempotencyScope",action,"actorUserId","providerInspectedAt",
    "providerDisposition","providerEvidenceSha256",reason,"auditLogId","createdAt")
  SELECT $3,o.id,o."refundClaimId",o."refundClaimGeneration",o."refundClaimSource",
    o."refundClaimSourceId",o."refundClaimSourceGeneration",o."refundClaimIdempotencyScope",
    'RETRY_EXISTING_SCOPE','second',o."sellerRefundLockedAt",'ABSENT',repeat('d',64),'Check original payment.',
    audit.id,o."sellerRefundLockedAt" FROM public."Order" o CROSS JOIN audit WHERE o.id=$1`,
  [id, "order-refund-reconcile-audit:" + randomUUID(), prior]);
  return prior;
}

async function refundInventory() {
  await owner.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    return await executeOrderRefund648Inventory(owner, process.cwd());
  } finally {
    await owner.query("ROLLBACK");
  }
}

async function proveHistoricalInventory() {
  const id = "splitreceipt";
  await order(id);
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id WHERE id=$1`, [id]);
  const { claimSellerOrderRefund } = loadWithStubs("src/lib/orderRefundClaimAuthority.ts", {
    "@/lib/db": { prisma: app }, "@prisma/client": { Prisma },
  });
  const claim = await claimSellerOrderRefund({ actorUserId: "maker", orderId: id,
    currency: "usd", amountCents: 12999, intent: "START" });
  assert.equal(claim.refundAmountCents, 12999);
  // A full charge snapshot with a $4 latest refund does not identify a
  // $129.99 provider effect belonging to this particular seller claim.
  await observe(id, "part", now, 12999, 400);
  const { claimSummary, amountSummary } = await refundInventory();
  assert.equal(claimSummary.length, 1);
  assert.equal(claimSummary[0].repair_class, "REVIEW_CUMULATIVE_ONLY");
  assert.equal(Number(amountSummary[0].active_seller_claims), 1);
  assert.equal(Number(amountSummary[0].unmatched_success_orders), 1);
  await observe(id, "full", now + 1, 12999, 12999);
  const next = await refundInventory();
  assert.equal(next.claimSummary[0].repair_class, "REVIEW_INDIVIDUAL_SUCCESS");
  assert.equal(Number(next.amountSummary[0].unmatched_success_orders), 1);
}

async function provePaidSessions() {
  const inspect = (rows, database = owner, login = "ci") =>
    inspectPaidCheckouts({ ...paidFixture(rows), database, login });
  const matched = paidSession("cs_splitreceipt");
  const missing = paidSession("cs_absent");
  missing.payment_intent.latest_charge.amount_refunded = 400;
  const restored = paidSession("cs_restored");
  restored.payment_intent.latest_charge.disputed = true;
  const before = await refundInventory();
  await owner.query(`INSERT INTO public."CheckoutStockReservation" (id, "checkoutLockKey",
      "payloadHash", "buyerId", "sellerId", "reservedItems", "stripeSessionId", status,
      "expiresAt", "restoredAt", "restoreReason", "createdAt", "updatedAt")
    VALUES ('gap', 'checkout:fixture', repeat('7',32), 'buyer', 'shop',
      '[{"listingId":"piece","sellerId":"shop","quantity":1}]', 'cs_restored', 'RESTORED',
      now()-interval '2 hours', now()-interval '1 hour', 'expired', now()-interval '3 hours', now())`);
  try {
    assert.deepEqual(await refundInventory(), before);
    const report = await inspect([matched, missing, restored]);
    const { from, until } = paidFixture([]);
    assert.deepEqual(report, {
      from, until, live: false, modeObserved: true, scope: "window",
      paid: 3, matched: 1, noOrder: 2, unpaid: 0, noPaymentRequired: 0, otherModes: 0,
      conflicting: 0, incomplete: 0, noReservation: 1, stockRestored: 1,
      refundObserved: 1, disputeObserved: 1,
    });
    const focus = await inspectPaidCheckouts({ ...paidFixture([matched, missing, restored]),
      database: owner, focusSession: restored.id });
    assert.equal(focus.noOrder, 1);
    assert.equal(focus.stockRestored, 1);
    assert.equal(focus.disputeObserved, 1);
    assert.equal(focus.refundObserved, 0);
    const amount = paidSession(matched.id, { amount_total: 12998 });
    const currency = paidSession(matched.id, { currency: "cad" });
    for (const row of [
      amount, currency,
      { ...matched, id: "cs_different" },
      { ...missing, id: matched.id },
      { ...matched, payment_intent: { ...matched.payment_intent,
        latest_charge: { ...matched.payment_intent.latest_charge, id: "ch_different" } } },
    ]) {
      const conflict = await inspect([row]);
      assert.equal(conflict.conflicting, 1);
      assert.equal(conflict.noOrder, 0);
    }
    await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=NULL WHERE id='splitreceipt'`);
    try {
      const legacy = await inspect([matched]);
      assert.equal(legacy.incomplete, 1);
      assert.equal(legacy.matched, 0);
      assert.equal(legacy.noOrder, 0);
    } finally {
      await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=12999 WHERE id='splitreceipt'`);
    }
    await assert.rejects(inspect([matched], owner, "wrong"), /inventory incomplete/);
    await assert.rejects(inspect([matched], staff, "grainline_staff_read_runtime"), /inventory incomplete/);
    const runtimeClient = new pg.Client({ connectionString: runtime.href });
    await runtimeClient.connect();
    try {
      await assert.rejects(inspect([matched], runtimeClient, runtime.username), /inventory incomplete/);
    } finally {
      await runtimeClient.end();
    }
    assert.deepEqual(await refundInventory(), before);
  } finally {
    await owner.query(`DELETE FROM public."CheckoutStockReservation" WHERE id='gap'`);
  }
  console.log("Session inventory found synthetic payments outside the refund report and refused filtered logins");
}

async function proveOrderAmounts(fixed) {
  // This history predates package preparation. Execute the actual detail
  // projection for that stage, including the Prisma column fragment.
  const modules = { "@/lib/db": { prisma: app }, "@prisma/client": { Prisma },
    "@/lib/shipping-token": packageSwitches("legacy"), "@/lib/money": money, "@/lib/textLength": lengths,
    "@/lib/dbUserContextState": context, "@/lib/orderParticipantDetailState": participantState };
  const { readSellerOrderDetail } = loadWithStubs("src/lib/orderParticipantDetailAuthority.ts", {
    ...modules, "@/lib/orderLabelAuthority": loadWithStubs("src/lib/orderLabelAuthority.ts", modules),
  });
  const claims = loadWithStubs("src/lib/orderRefundClaimAuthority.ts", modules);
  const { sellerRefundPreflight } = loadWithStubs("src/lib/orderSellerRefundPreflightAuthority.ts", modules);
  const samples = fixed
    ? [["high",13999,10000], ["low",11999,10000], ["zero",0,10000], ["extras",null,0], ["legacy",null,10000]]
    : [["original",13999,10000]];
  for (const [name, charged, subtotal] of samples) {
    const id = "amount" + name;
    await order(id);
    await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id,
      "chargedTotalCents"=$2, "itemsSubtotalCents"=$3 WHERE id=$1`, [id, charged, subtotal]);
    const input = { actorUserId: "maker", orderId: id };
    const total = orderTotalCents(await readSellerOrderDetail("maker", id));
    assert.equal(total, 12999);
    const allow = !fixed || name === "legacy";
    assert.equal(await sellerRefundPreflight(input), allow ? "READY" : "AMBIGUOUS");
    const claim = await claims.claimSellerOrderRefund({ ...input, currency: "usd", amountCents: total, intent: "START" });
    if (allow) {
      assert.equal(claim.refundAmountCents, total);
    } else {
      assert.equal(claim, null);
      assert.equal((await owner.query(`SELECT FROM public."Order" WHERE id=$1 AND "refundClaimId" IS NULL
        AND "sellerRefundId" IS NULL AND "refundClaimGeneration"=0`, [id])).rowCount, 1);
    }
  }

  const priorWork = await workload();
  const id = fixed ? "blockedhigh" : "blockedoriginal";
  await order(id);
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id,
    "chargedTotalCents"=13999, "blockedCheckoutRefundRequiredAt"=now() WHERE id=$1`, [id]);
  const lease = stripeWebhookEventReservationFromRows(await app.$queryRaw`
    SELECT * FROM public.grainline_stripe_webhook_begin(${"evt_" + id},'checkout.session.completed',${"cs_" + id})`);
  const claim = await claims.claimBlockedCheckoutOrderRefund({ eventId: "evt_" + id,
    eventClaimGeneration: lease.claimGeneration, sessionId: "cs_" + id, orderId: id, expectedAmountCents: 12999 });
  if (!fixed) {
    assert.equal(claim.refundAmountCents, 12999);
    return;
  }
  assert.equal(claim, null);
  assert.equal((await owner.query(`SELECT FROM public."Order" WHERE id=$1 AND "refundClaimId" IS NULL
    AND "blockedCheckoutRefundRequiredAt" IS NOT NULL`, [id])).rowCount, 1);
  const heldWork = await workload();
  assert.equal(heldWork.blocked, priorWork.blocked + 1, "missing claim must not hide a required refund");
  assert.equal(heldWork.outsideQueue, priorWork.outsideQueue + 1);
  const { recordCheckoutRefundReview } = loadWithStubs("src/lib/orderCheckoutRefundReviewAuthority.ts", {
    ...modules, "./orderCheckoutRefundReviewState": checkoutReview,
  });
  const review = () => recordCheckoutRefundReview({ eventId: "evt_" + id, claimGeneration: lease.claimGeneration,
    sessionId: "cs_" + id, orderId: id, action: "claim_conflict" });
  const note = async () => (await owner.query('SELECT "reviewNote" FROM public."Order" WHERE id=$1',[id])).rows[0].reviewNote;
  for (const previous of ["Order was held for staff review. Keep shipping warning.",
    "Order was held for staff review.".padEnd(10000, "x")]) {
    await owner.query(`UPDATE public."Order" SET "reviewNeeded"=true, "reviewNote"=$2 WHERE id=$1`, [id,previous]);
    assert.equal(await review(), "state_changed");
    const updated = await note();
    assert.ok(updated.startsWith(previous));
    if (previous.length === 10000) assert.equal(updated, previous);
    else assert.match(updated, /amounts need review/);
    assert.equal(await review(), "state_changed");
    assert.equal(await note(), updated);
  }

  const cleanNote = "Order was held for staff review. Keep shipping warning.";
  await owner.query(`UPDATE public."Order" SET "reviewNote"=$2, "chargedTotalCents"=12999 WHERE id=$1`, [id,cleanNote]);
  await assert.rejects(recordCheckoutRefundReview({ eventId: "evt_" + id, claimGeneration: lease.claimGeneration + 1n,
    sessionId: "cs_" + id, orderId: id, action: "claim_conflict" }), err => sqlErrors.getPrismaRawSqlState(err) === "42501");
  assert.equal(await note(), cleanNote);
  assert.equal(await review(), "state_changed");
  assert.ok((await note()).startsWith(cleanNote));
  assert.match(await note(), /refund or dispute state changed/);

  assert.deepEqual(await workload(), { ...heldWork, outsideQueue: priorWork.outsideQueue });
  for (const old of ["amountoriginal", "blockedoriginal"]) {
    const { refundClaimId, refundClaimIdempotencyScope } = (await owner.query(
      `SELECT "refundClaimId", "refundClaimIdempotencyScope" FROM public."Order" WHERE id=$1`, [old])).rows[0];
    const [{ allowed }] = await app.$queryRaw`SELECT public.grainline_refund_create_allowed(
      ${refundClaimId}, ${refundClaimIdempotencyScope}) AS allowed`;
    assert.equal(allowed, false);
  }
  console.log("Protected seller and blocked checkout amounts, including pre-existing claims");
}

// Exercise the actual action across two distinct, PIN-verified staff sessions.
// No Stripe credentials or create-capable client are loaded.
async function proveStaffPreview(id, modules, recovery, recording) {
  const queue = await readStaffOrderPage("admin", "REVIEW_NEEDED", 1, 50, staffClient);
  assert.ok(queue.orders.some(row => row.id === id), "held refund must be visible to staff");
  let sessionId = "first";
  let scans = 0;
  const { reconcileAmbiguousOrderRefund } = loadWithStubs("src/app/admin/orders/[id]/refundReconciliationActions.ts", {
    ...modules,
    "next/cache": { revalidatePath: () => {} },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => staffClient },
    "@/lib/orderStaffReadAuthority": { readStaffOrderDetail },
    "@/lib/orderRefundReconciliationAuthority": recovery,
    "@/lib/orderRefundRecordAuthority": recording,
    "@/lib/orderRefundProviderReconciliation": { inspectOrderRefundProviderEffect: (claim, options) =>
      inspectOrderRefundProviderEffect(claim, { ...options, conflictClient: app, client: {
        list: async () => { scans++; return { data: [], has_more: false }; },
      } }),
    },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "staff", sessionId }) },
    "next/headers": { cookies: async () => {
      const value = await pin.createAdminPinSessionCookieValue("staff", sessionId);
      return { get: () => ({ value }) };
    } },
    "@/lib/adminPin": pin, "@/lib/money": money,
    "@/lib/adminPinApi": { adminPinExpiredActionState: error => { throw error; } },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/staffFormText": staffForm,
    "@/lib/sanitize": sanitize,
    "@/lib/textLength": lengths,
    "@/lib/userIdentityAccess": { userClerkGate: () => ({ role: "ADMIN", id: "admin" }) },
  });
  const data = new FormData();
  const before = await workload();
  const check = await reconcileAmbiguousOrderRefund(id, null, data);
  assert.equal(check.proposal?.label, "Retry $129.99 refund", JSON.stringify(check));
  data.set("version", check.proposal.version);
  data.set("confirmed", "yes");
  data.set("confirmationReason", "📦".repeat(5));
  assert.match((await reconcileAmbiguousOrderRefund(id, check, data)).error, /enter a reason/);
  assert.equal(scans, 1);
  sessionId = "second";
  data.set("confirmationReason", "Test another session");
  const rejected = await reconcileAmbiguousOrderRefund(id, check, data);
  assert.match(rejected.error, /expired or the refund changed/);
  assert.equal(scans, 2);
  assert.equal((await owner.query('SELECT 1 FROM public."OrderRefundReconciliation" WHERE "orderId"=$1', [id])).rowCount, 0);
  sessionId = "first";
  if (id.endsWith("disputed")) {
    const eventId = "evt_" + id + "dispute";
    const disputeId = "du_" + id;
    const lease = stripeWebhookEventReservationFromRows(await app.$queryRaw`
      SELECT * FROM public.grainline_stripe_webhook_begin(${eventId}, 'charge.dispute.updated', ${disputeId})`);
    assert.equal(lease.action, "process");
    const result = await applySignedDisputeWebhook(app, {
      eventId, claimGeneration: lease.claimGeneration, disputeId, status: "needs_response", chargeId: "ch_" + id,
      amountCents: 1300, currency: "usd", reason: "fraudulent", eventCreatedSeconds: now,
    });
    assert.equal(result.action, "applied");
    await app.$queryRaw`SELECT public.grainline_stripe_webhook_complete(${eventId}, ${lease.claimGeneration})`;
    assert.match((await readStaffOrderDetail("admin", id, staffClient)).reviewReason, /dispute/);
    const disputed = await reconcileAmbiguousOrderRefund(id, null, new FormData());
    assert.equal(disputed.proposal, undefined, "do not offer a retry when staff must check a dispute");
    assert.match(disputed.error, /on hold/);
    assert.equal((await reconcileAmbiguousOrderRefund(id, check, data)).ok, false);
    assert.equal((await owner.query('SELECT 1 FROM public."OrderRefundReconciliation" WHERE "orderId"=$1', [id])).rowCount, 0);
    console.log("Verified staff preview suppressed during dispute", id);
    return;
  }
  // Move the fixture past the release window between reads. The old
  // permission to retry cannot become permission to release.
  await owner.query(`UPDATE public."Order" SET "sellerRefundLockedAt"=now()-interval '26 hours',
    "refundClaimProviderAuthorizedAt"=now()-interval '26 hours' WHERE id=$1`, [id]);
  assert.match((await reconcileAmbiguousOrderRefund(id, check, data)).error, /expired or the refund changed/);
  const next = await reconcileAmbiguousOrderRefund(id, null, new FormData());
  assert.equal(next.proposal?.label, "Release $129.99 claim");
  assert.equal((await owner.query('SELECT 1 FROM public."OrderRefundReconciliation" WHERE "orderId"=$1', [id])).rowCount, 0);
  data.set("version", next.proposal.version);
  data.set("confirmationReason", "Confirmed no effect after waiting");
  assert.deepEqual(await workload(), before, "checks and rejected decisions cannot inflate totals");
  const result = await reconcileAmbiguousOrderRefund(id, null, data);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.message, /claim was released/);
  assert.equal((await reconcileAmbiguousOrderRefund(id, next, data)).ok, false);
  assert.deepEqual((await owner.query(`SELECT r.action, a."adminId" FROM public."OrderRefundReconciliation" r
    JOIN public."AdminAuditLog" a ON a.id=r."auditLogId" WHERE r."orderId"=$1`, [id])).rows,
    [{ action: "CONFIRMED_NO_PROVIDER_EFFECT", adminId: "admin" }]);
  assert.equal((await owner.query('SELECT 1 FROM public."OrderPaymentEvent" WHERE "orderId"=$1', [id])).rowCount, 0);
  const after = await workload();
  if (id.includes("blockedcheckout")) {
    assert.equal(after.blocked, before.blocked, "release does not satisfy the blocked-checkout requirement");
    assert.equal(after.orders, before.orders);
  } else {
    assert.equal(after.orders, before.orders - 1);
    assert.equal(after.makers, before.makers - 1);
  }
  console.log("Verified staff preview, queue, session rejection, changed decision and one audited release", id);
}

// The test runner and container clocks can straddle a second boundary.
// Date from the database keeps this fixture on the claim authority clock.
async function inspectionTime() {
  return (await owner.query("SELECT clock_timestamp() AS observed")).rows[0].observed;
}

async function proveConcurrentReconciliation(fixed) {
  const modules = {
    "@/lib/db": { prisma: app }, "@/lib/orderRefundReconciliationState": decisions,
    "@/lib/prismaRawSqlError": sqlErrors, "@/lib/checkoutAmounts": amounts, "@prisma/client": { Prisma },
    "node:crypto": crypto, "./refundProviderScan.ts": scan, "./marketplaceRefunds.ts": marketplace,
    "./stripeRefundProviderErrors.ts": providerErrors,
  };
  const recovery = loadWithStubs("src/lib/orderRefundReconciliationAuthority.ts", modules);
  const claims = loadWithStubs("src/lib/orderRefundClaimAuthority.ts", modules);
  const recording = loadWithStubs("src/lib/orderRefundRecordAuthority.ts", modules);
  const disputedReads = ["divergent", "lateconflict", "lostconflict", "missingagain", "interruptedread"];
  const modes = fixed ? ["ambiguous", "stalled", ...disputedReads, "release", "staff", "disputed"] : ["ambiguous"];
  for (const source of ["SELLER", "BLOCKED_CHECKOUT"]) {
    for (const mode of modes) {
      const disputedRead = disputedReads.includes(mode);
      const id = (fixed ? "after" : "before") + source.toLowerCase().replace("_", "") + mode;
      await order(id);
      const purchasedType = mode === "stalled" ? "IN_STOCK" : "MADE_TO_ORDER";
      await owner.query(`UPDATE public."OrderItem" SET "listingSnapshot"=jsonb_build_object('listingType',$2::text)
        WHERE "orderId"=$1`, [id, purchasedType]);
      await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id WHERE id=$1`, [id]);
      let claim;
      if (source === "SELLER") {
        claim = await claims.claimSellerOrderRefund({ actorUserId: "maker", orderId: id,
          currency: "usd", amountCents: 12999, intent: "START" });
      } else {
        await owner.query(`UPDATE public."Order" SET "blockedCheckoutRefundRequiredAt"=now() WHERE id=$1`, [id]);
        const lease = stripeWebhookEventReservationFromRows(await app.$queryRaw`
          SELECT * FROM public.grainline_stripe_webhook_begin(${"evt_" + id},'checkout.session.completed',${"cs_" + id})`);
        claim = await claims.claimBlockedCheckoutOrderRefund({ eventId: "evt_" + id,
          eventClaimGeneration: lease.claimGeneration, sessionId: "cs_" + id, orderId: id, expectedAmountCents: 12999 });
        const [{ result }] = await app.$queryRaw`SELECT public.grainline_stripe_webhook_fail(
          ${claim.sourceId}, ${claim.sourceGeneration}, 'Refund needs review') AS result`;
        assert.equal(result, "failed");
      }
      if (mode === "ambiguous" || mode === "staff" || mode === "disputed") {
        await recovery.markOrderRefundClaimAmbiguous({ claim, reason: source + "_PROVIDER_AMBIGUOUS" });
        if (mode === "staff" || mode === "disputed") {
          await proveStaffPreview(id, modules, recovery, recording);
          continue;
        }
      } else {
        // An initial provider attempt is still in progress. Even with no
        // previous admin audit, staff cannot authorize a second request.
        const live = await recovery.prepareOrderRefundReconciliation({ actorUserId: "admin", orderId: id });
        await assert.rejects(recovery.reconcileOrderRefundClaim({
          actorUserId: "admin", claim: live, action: "RETRY_EXISTING_SCOPE",
          reason: "Inspect the still-active attempt.",
          inspection: await inspectOrderRefundProviderEffect(live, {
            client: { list: async () => ({ data: [], has_more: false }) },
            now: await inspectionTime(), providerAuthorizedAtSeconds: live.providerAuthorizedAtSeconds,
          }),
        }), err => sqlErrors.getPrismaRawSqlState(err) === "G1302");
        await owner.query(`UPDATE public."Order" SET "sellerRefundLockedAt"=now()-interval '16 minutes',
          "refundClaimProviderAuthorizedAt"=now()-$2::interval WHERE id=$1`, [id, mode === "release" ? "26 hours" : "17 minutes"]);
      }
      const prior = mode === "stalled" ? await priorRetry(id) : null;
      const creates = [];
      let visible = [];
      const resolver = loadWithStubs("src/lib/orderRefundProviderReconciliation.ts", {
        ...modules,
        "@/lib/stripe": { stripe: { refunds: { list: async () => ({ data: visible, has_more: false }) } } },
      });
      const retry = reconciliationId => resolver.resolveOrderRefundProviderOutcome({ ...claim, action: "replay" }, {
        reconciliationId,
        createRefund: async request => {
          assert.equal(request.idempotencyKeyBase, claim.idempotencyScope);
          creates.push(reconciliationId);
          throw new Error("synthetic create");
        },
      });
      const denied = resolver.isOrderRefundProviderReconciliationRequiredError;
      if (prior) await assert.rejects(retry(prior), denied);
      const request = async (actorUserId, seconds) => {
        const prepared = await recovery.prepareOrderRefundReconciliation({ actorUserId, orderId: id });
        assert.equal(prepared.claimId, claim.claimId);
        const inspection = await inspectOrderRefundProviderEffect(prepared, {
          client: { list: async () => ({ data: [], has_more: false }) },
          now: new Date(seconds * 1000), providerAuthorizedAtSeconds: prepared.providerAuthorizedAtSeconds,
        });
        return tx => recovery.reconcileOrderRefundClaim({
          actorUserId, claim: prepared, action: mode === "release" ? "CONFIRMED_NO_PROVIDER_EFFECT" : "RETRY_EXISTING_SCOPE", inspection,
          reason: "Check provider on the original scope.",
        }, tx);
      };
      const seconds = Math.floor((await inspectionTime()).getTime() / 1000);
      const first = await request("admin", seconds);
      const second = await request("second", seconds + 1);
      if (fixed) {
        await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=13999 WHERE id=$1`, [id]);
        await assert.rejects(first(app), err => sqlErrors.getPrismaRawSqlState(err) === "G1301");
        await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=12999 WHERE id=$1`, [id]);
      }
      const { winner, result, error } = await raceDecisions(first, second);
      assert.equal(winner.action, mode === "release" ? "released_no_provider_effect" : "retry_authorized");
      const records = async () => (await owner.query(`SELECT r.id, r."actorUserId", a."adminId"
        FROM public."OrderRefundReconciliation" r JOIN public."AdminAuditLog" a ON a.id=r."auditLogId"
        WHERE r."claimId"=$1 AND a."targetId"=$1 AND r.id IS DISTINCT FROM $2::text`, [claim.claimId, prior])).rows;
      console.log(fixed ? "Protected" : "Predecessor", source, mode, "concurrent decisions", (await records()).length);
      if (!fixed) {
        if (error) throw error;
        assert.equal(result.action, "retry_authorized");
        assert.equal((await records()).length, 2);
        await recovery.markOrderRefundClaimAmbiguous({ claim, reason: "ADMIN_RECONCILIATION_INTERRUPTED" });
        const overwritten = await recovery.prepareOrderRefundReconciliation({ actorUserId: "admin", orderId: id });
        assert.equal(overwritten.state, "RECONCILIATION_REQUIRED");
        continue;
      }
      assert.equal(sqlErrors.getPrismaRawSqlState(error), mode === "release" ? "40001" : "G1302");
      assert.deepEqual(await records(), [{ id: winner.reconciliationId, actorUserId: "admin", adminId: "admin" }]);
      assert.deepEqual(await first(app), { ...winner, action: "replay" });
      const prepare = () => recovery.prepareOrderRefundReconciliation({ actorUserId: "second", orderId: id });
      assert.equal((await owner.query(`SELECT FROM public."OrderPaymentEvent" WHERE "orderId"=$1`, [id])).rowCount, 0);
      if (mode === "release") {
        assert.equal(await prepare(), null);
        continue;
      }
      const active = await prepare();
      assert.equal(active.state, "RETRY_PENDING");
      assert.equal(active.idempotencyScope, claim.idempotencyScope);
      // A delayed retry and the original seller/webhook cannot use the new
      // decision, even though all attempts share a provider idempotency key.
      await assert.rejects(retry(prior ?? "order-refund-reconcile:" + randomUUID()), denied);
      await assert.rejects(retry(undefined), denied);
      for (const reason of ["ADMIN_RECONCILIATION_INTERRUPTED", source + "_PROVIDER_AMBIGUOUS"]) {
        // The previous app executes the same three-argument SQL after a rejected decision.
        await assert.rejects(app.$queryRaw`SELECT public.grainline_order_refund_claim_mark_ambiguous(
          ${claim.claimId},${claim.claimGeneration},${reason})`,
          err => sqlErrors.getPrismaRawSqlState(err) === "G1302");
        assert.deepEqual(await recovery.markOrderRefundClaimAmbiguous({ claim, reason }), { action: "under_review" });
      }
      assert.equal((await prepare()).state, "RETRY_PENDING");
      await owner.query(`UPDATE public."User" SET banned=true WHERE id='admin'`);
      await assert.rejects(retry(winner.reconciliationId), denied);
      await owner.query(`UPDATE public."User" SET banned=false WHERE id='admin'`);
      // Revalidate after staff authorization, even if a legacy charge lacks a total.
      await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=13999 WHERE id=$1`, [id]);
      await assert.rejects(retry(winner.reconciliationId), denied);
      await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=NULL, "taxAmountCents"=2001 WHERE id=$1`, [id]);
      await assert.rejects(retry(winner.reconciliationId), denied);
      await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=12999, "taxAmountCents"=2000 WHERE id=$1`, [id]);
      await assert.rejects(retry(winner.reconciliationId), /synthetic create/);
      assert.deepEqual(creates, [winner.reconciliationId]);
      await assert.rejects(second(app), err => sqlErrors.getPrismaRawSqlState(err) === "G1302");
      assert.equal((await records()).length, 1);
      if (source === "BLOCKED_CHECKOUT" && prior) {
        // A new delivery can reclaim the event before it resumes the order.
        const next = stripeWebhookEventReservationFromRows(await app.$queryRaw`
          SELECT * FROM public.grainline_stripe_webhook_begin(${claim.sourceId},'checkout.session.completed',${"cs_" + id})`);
        assert.ok(next.claimGeneration > claim.sourceGeneration);
        await assert.rejects(retry(winner.reconciliationId), denied);
        claim = await claims.claimBlockedCheckoutOrderRefund({ eventId: claim.sourceId,
          eventClaimGeneration: next.claimGeneration, sessionId: "cs_" + id, orderId: id, expectedAmountCents: 12999 });
        assert.equal(claim.action, "replay");
        await assert.rejects(retry(winner.reconciliationId), denied);
        await assert.rejects(retry(undefined), denied);
        const [{ result: failed }] = await app.$queryRaw`SELECT public.grainline_stripe_webhook_fail(
          ${claim.sourceId}, ${claim.sourceGeneration}, 'Refund needs review') AS result`;
        assert.equal(failed, "failed");
      }
      // A fresh inspection can still record the original payment after a
      // lost response, including when a new webhook delivery changed leases.
      const current = await prepare();
      assert.equal(current.sourceGeneration, claim.sourceGeneration);
      const refund = { object: "refund", id: "re_" + id, created: seconds + 1,
        amount: 12999, currency: "usd", payment_intent: current.paymentIntentId, charge: "ch_" + id,
        status: disputedRead ? "succeeded" : "pending", transfer_reversal: null, source_transfer_reversal: null,
        metadata: { grainline_refund_claim_id: claim.claimId, grainline_refund_claim_generation: String(claim.claimGeneration),
          grainline_refund_claim_source: source, grainline_refund_idempotency_scope: claim.idempotencyScope,
          grainline_refund_component: "platform" } };
      if (mode === "ambiguous") {
        // The authorized worker saw a separate partial effect after losing a
        // create response. Even that same decision cannot issue another call.
        visible = [{ ...refund, id: "re_external" + id, amount: 200, metadata: {} }];
        await assert.rejects(retry(winner.reconciliationId), denied);
        visible = [];
        await assert.rejects(retry(winner.reconciliationId), denied);
        assert.deepEqual(creates, [winner.reconciliationId]);
      }
      const inspection = await inspectOrderRefundProviderEffect(current, {
        conflictClient: app,
        client: { list: async () => ({ data: [refund], has_more: false }), retrieve: async () => refund },
        providerAuthorizedAtSeconds: current.providerAuthorizedAtSeconds, now: new Date((seconds + 2) * 1000),
      });
      if (mode === "stalled" || mode === "divergent") {
        const inspectAgain = row => inspectOrderRefundProviderEffect(current, {
          conflictClient: app, providerAuthorizedAtSeconds: current.providerAuthorizedAtSeconds,
          client: { list: async () => ({ data: [row], has_more: false }), retrieve: async () => row },
        });
        if (mode === "divergent") {
          const [repeat] = await app.$queryRaw`SELECT public.grainline_refund_inspection_begin(
            ${claim.claimId}, ${claim.idempotencyScope}) AS key`;
          assert.match(repeat.key, /^recheck:[0-9a-f]{64}:[a-f0-9-]{36}$/);
          const holdKey = repeat.key.split(":").at(-1);
          const finish = async (key, scope, conflict, ref = null) =>
            (await app.$queryRaw`SELECT public.grainline_refund_inspection_finish(
              ${claim.claimId}, ${scope}, ${key}::uuid, ${conflict}, ${ref}::text) AS ok`)[0].ok;
          assert.equal(await finish(null, claim.idempotencyScope, true), false);
          assert.equal(await finish(randomUUID(), claim.idempotencyScope, true), false);
          assert.equal(await finish(holdKey, "stale", true), false);
          assert.equal(await finish(holdKey, claim.idempotencyScope, false), false);
          assert.equal(await finish(holdKey, claim.idempotencyScope, false, "re_another"), false);
          assert.equal(await finish(holdKey, claim.idempotencyScope, true, "re_another"), false);
          await assert.rejects(inspectAgain(refund), /already in progress/);
          assert.equal(await finish(holdKey, claim.idempotencyScope, false, refund.id), true);
          await assert.rejects(inspectAgain({ ...refund, id: "re_different" }), /differs from the earlier/);
          assert.equal(await finish(holdKey, claim.idempotencyScope, true), false);
          assert.equal(await finish(randomUUID(), claim.idempotencyScope, true), false);
          await assert.rejects(inspectAgain({ ...refund, id: "re_different" }), /differs from the earlier/);
        }
        assert.equal((await inspectAgain(refund)).providerResult.primaryRefundId, refund.id);
      }
      // Lose the worker between a valid discovery and the staff decision.
      // A missing provider row on restart must not permit a second create.
      const [afterDiscovery] = await app.$queryRaw`SELECT public.grainline_refund_create_allowed(
        ${claim.claimId}, ${claim.idempotencyScope}, ${winner.reconciliationId}) AS allowed`;
      assert.equal(afterDiscovery.allowed, false);
      const missing = mode === "ambiguous" || mode === "missingagain";
      if (missing) await assert.rejects(retry(winner.reconciliationId), denied);
      const discovery = await recovery.reconcileOrderRefundClaim({
        actorUserId: "second", claim: current, action: "CONFIRMED_PROVIDER_EFFECT",
        reason: "An existing refund was discovered.", inspection,
      });
      assert.equal(discovery.action, "provider_effect_authorized");
      if (missing) {
        await assert.rejects(retry(winner.reconciliationId), denied);
        await assert.rejects(retry(discovery.reconciliationId), denied);
      }
      assert.deepEqual(creates, [winner.reconciliationId]);
      const [{ allowed }] = await app.$queryRaw`SELECT public.grainline_refund_create_allowed(
        ${claim.claimId},${claim.idempotencyScope}) AS allowed`;
      assert.equal(allowed, false);
      const input = { orderId: id, claim: current, reconciliationId: discovery.reconciliationId,
        actorUserId: current.sourceId, evidence: recording.orderRefundProviderEvidence(inspection.providerResult) };
      const record = () => source === "SELLER" ? recording.recordSellerOrderRefund(input)
        : recording.recordReconciledBlockedCheckoutOrderRefund(input);
      // The provider effect is real, but a late receipt cannot certify a
      // different total or return stock. Preserve the exact staff decision.
      const snapshot = async () => (await owner.query(`SELECT to_jsonb(o) AS purchase,
        (SELECT "stockQuantity" FROM public."Listing" WHERE id='piece') AS stock,
        (SELECT count(*) FROM public."OrderPaymentEvent" WHERE "orderId"=o.id) AS payments,
        (SELECT action FROM public."OrderRefundReconciliation" WHERE id=$2) AS decision
        FROM public."Order" o WHERE o.id=$1`, [id, input.reconciliationId])).rows[0];
      for (const [total,tax] of [[13999,2000],[null,2001]]) {
        await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=$2, "taxAmountCents"=$3 WHERE id=$1`,
          [id,total,tax]);
        const before = await snapshot();
        assert.equal(before.decision, "CONFIRMED_PROVIDER_EFFECT");
        await assert.rejects(record(), err => sqlErrors.getPrismaRawSqlState(err) === "G1301");
        assert.deepEqual(await snapshot(), before);
      }
      const [interrupted] = (await refundInventory()).amountSummary;
      assert.ok(Number(interrupted.confirmed_active_claims) > 0);
      // Reset only this fixture, then exercise a matching receipt and its replay.
      await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=12999, "taxAmountCents"=2000 WHERE id=$1`, [id]);
      const stockBefore = (await snapshot()).stock;
      // The receipt may commit while the provider read is in flight. A
      // conflicting reply must reopen the same review even after claim cleanup.
      if (mode === "interruptedread") {
        // Terminate a separate runtime process inside list(), after the
        // database commits the stop but before any completion is possible.
        const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
          import { readFileSync } from "node:fs";
          import { deserialize } from "node:v8";
          import { PrismaClient } from "@prisma/client";
          import { PrismaPg } from "@prisma/adapter-pg";
          import { inspectOrderRefundProviderEffect } from "./src/lib/orderRefundProviderReconciliation.ts";
          const [connectionString, claim] = deserialize(readFileSync(0));
          const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
          await inspectOrderRefundProviderEffect(claim, {
            providerAuthorizedAtSeconds: claim.providerAuthorizedAtSeconds, conflictClient: db,
            client: { list: async () => process.exit(72) },
          });
        `], { input: serialize([runtime.href, current]), env: {}, timeout: 15000 });
        assert.equal(child.status, 72, "Worker never reached its provider lookup");
        const restart = () => inspectOrderRefundProviderEffect(current, {
          conflictClient: app, providerAuthorizedAtSeconds: current.providerAuthorizedAtSeconds,
          client: { list: async () => ({ data: [refund], has_more: false }), retrieve: async () => refund },
        });
        await assert.rejects(restart(), /already in progress/);
        await owner.query(`UPDATE public."RefundInspection" SET "recordedAt"=now()-interval '12 minutes',
          "recheckStartedAt"=(SELECT ("createdAt" AT TIME ZONE 'UTC') - interval '10 minutes' + interval '1 millisecond'
            FROM public."OrderRefundReconciliation" WHERE "orderId"=$1 AND action='CONFIRMED_PROVIDER_EFFECT')
          WHERE "orderId"=$1`, [id]);
        assert.equal((await restart()).providerResult.primaryRefundId, refund.id);
        assert.equal((await record()).action, "recorded");
      } else if (mode === "lostconflict") {
        const secondId = { ...refund, id: "re_missing" };
        let attempts = 0;
        await assert.rejects(inspectOrderRefundProviderEffect(current, {
          providerAuthorizedAtSeconds: current.providerAuthorizedAtSeconds,
          conflictClient: {
            async $queryRaw(sql, ...args) {
              if (sql.join("").includes("grainline_refund_inspection_finish")) {
                attempts++;
                throw new Error("database offline before conflict commit");
              }
              return app.$queryRaw(sql, ...args);
            },
          },
          client: {
            list: async () => {
              assert.equal((await record()).action, "recorded");
              assert.equal((await readStaffOrderDetail("admin", id, staffClient)).reviewVersion, null);
              return { data: [secondId], has_more: false };
            },
            retrieve: async () => secondId,
          },
        }), /Unable to confirm/);
        assert.equal(attempts, 2);
        await owner.query(`UPDATE public."RefundInspection" SET "recordedAt"=now()-interval '12 minutes',
          "recheckStartedAt"=(SELECT ("createdAt" AT TIME ZONE 'UTC') - interval '10 minutes' + interval '1 millisecond'
            FROM public."OrderRefundReconciliation" WHERE "orderId"=$1 AND action='CONFIRMED_PROVIDER_EFFECT')
          WHERE "orderId"=$1`, [id]);
      } else if (mode === "lateconflict") {
        const secondId = { ...refund, id: "re_different" };
        await assert.rejects(inspectOrderRefundProviderEffect(current, {
          conflictClient: app, providerAuthorizedAtSeconds: current.providerAuthorizedAtSeconds,
          client: {
            list: async () => {
              assert.equal((await record()).action, "recorded");
              assert.equal((await readStaffOrderDetail("admin", id, staffClient)).reviewVersion, null);
              return { data: [secondId], has_more: false };
            },
            retrieve: async () => secondId,
          },
        }), /differs from the earlier/);
      } else {
        assert.equal((await record()).action, "recorded");
      }
      assert.equal((await record()).action, "replay");
      assert.equal((await snapshot()).stock, stockBefore + (purchasedType === "IN_STOCK" ? 1 : 0),
        source + " must only restore inventory deducted at purchase, once");
      const [resumed] = (await refundInventory()).amountSummary;
      assert.equal(Number(resumed.confirmed_active_claims), Number(interrupted.confirmed_active_claims) - 1);
      const { rows: [held] } = await owner.query(`SELECT "reviewNeeded", public.grainline_refund_needs_review(id) AS held
        FROM public."Order" WHERE id=$1`, [id]);
      if (disputedRead) {
        const detail = await readStaffOrderDetail("admin", id, staffClient);
        assert.equal(detail.reviewVersion, null, "A receipt cannot settle a disputed or interrupted recheck");
        if (mode === "lostconflict" || mode === "interruptedread") {
          assert.match(detail.reviewReason, /has not finished/);
        }
        assert.match(detail.reviewReason, /Do not retry or release/);
        const [inspectionSnapshot] = await staffClient.$queryRaw`SELECT public.grainline_order_staff_refund_snapshot('admin',${id}) AS evidence`;
        assert.equal(inspectionSnapshot.evidence.inspection, null, "A prior discovery must not resolve a later interrupted check");
        const outcomes = await app.$queryRaw`SELECT * FROM public.grainline_order_payment_buyer_refund_outcomes(
          'buyer', ARRAY[${id}])`;
        assert.equal(orderPaymentRefundOutcomesFromRows(outcomes).get(id)?.status, "needs_review");
        assert.deepEqual(await app.$queryRaw`SELECT * FROM public.grainline_order_payment_seller_refund_outcomes(
          'maker', ARRAY[${id}])`, outcomes);
      }
      assert.deepEqual(held, { reviewNeeded: true, held: mode === "ambiguous" || disputedRead });
      if (mode === "ambiguous") {
        const [late] = await app.$queryRaw`SELECT public.grainline_refund_inspection_begin(
          ${claim.claimId}, ${claim.idempotencyScope}) AS accepted`;
        assert.equal(late.accepted, null);
      }
      assert.equal(await recovery.orderRefundReconciliationCommitted({
        orderId: id, claimId: claim.claimId, claimGeneration: claim.claimGeneration,
      }), true);
      const entries = await owner.query(`SELECT "stripeObjectId" AS ref,status FROM public."OrderPaymentEvent"
        WHERE "orderId"=$1 AND "eventType"='REFUND'`, [id]);
      assert.deepEqual(entries.rows, [{ ref: refund.id, status: refund.status }]);
      await proveRefundNotification(id, refund, source);
      if (mode === "stalled") await provePendingUpdate(id, refund, staffClient);
    }
  }
}

async function buyerRefundNotice(id, sourceType, sourceId, relatedUserId) {
  const { createNotificationServiceRow } = loadWithStubs("src/lib/notificationServiceAccess.ts", {
    "@/lib/db": { prisma: app }, "@/lib/notificationSources": notificationSources,
  });
  const input = { userId: "buyer", relatedUserId, type: "REFUND_ISSUED", sourceType, sourceId };
  const send = () => createNotificationServiceRow({ ...input, notificationId: randomUUID() }, app);
  await send();
  await send();
  const { rows } = await owner.query(`SELECT title,body,link,"userId" FROM public."Notification"
    WHERE "sourceType"=$2 AND "sourceId"=$1`, [sourceId, sourceType]);
  assert.equal(rows.length, 1);
  const [notice] = rows;
  assert.equal(notice.userId, "buyer");
  assert.equal(notice.link, "/dashboard/orders/" + id);
  return notice;
}

async function proveCaseNotice(result, kind) {
  const notice = await buyerRefundNotice(result.orderId, notificationSources.NOTIFICATION_SOURCE_TYPES.CASE,
    result.caseId, "admin");
  assert.equal(notice.title, kind + " refund approved");
  assert.match(notice.body, /approved.*payment status/);
  assert.doesNotMatch(notice.body, /issued|was refunded/);
  if (kind === "Partial") assert.match(notice.body, /\$\d+\.\d{2}/);
}

async function proveRefundNotification(id, refund, source) {
  const seller = source === "SELLER";
  const notice = await buyerRefundNotice(id, notificationSources.NOTIFICATION_SOURCE_TYPES.ORDER_PAYMENT,
    localRefundEvidenceEventId(source + "_REFUND_RECORDED", refund.id), seller ? "maker" : null);
  if (refund.status === "succeeded") {
    assert.equal(notice.title, seller ? "Refund from maker" : "Payment refunded");
    assert.match(notice.body, seller ? /issued a refund/ : /payment was refunded/);
  } else {
    assert.equal(notice.title, "Refund submitted", source + " " + notice.body);
    assert.match(notice.body, /awaiting confirmation/);
    assert.doesNotMatch(notice.body, /issued|was refunded/);
    if (!seller) assert.match(notice.body, /could not complete/);
  }
}

function fullRefundReader(refund) {
  return {
    charges: { retrieve: async () => ({
      object: "charge", id: refund.charge, payment_intent: refund.payment_intent, currency: "usd",
      livemode: false, paid: true, captured: true, status: "succeeded", amount_captured: 12999,
      amount: 12999, amount_refunded: 12999, refunded: true, disputed: false,
      source_transfer: null, transfer: null, transfer_data: null,
    }) },
    refunds: { list: async () => ({ object: "list", has_more: false, data: [refund] }) },
    disputes: { list: async () => ({ object: "list", has_more: false, data: [] }) },
  };
}

async function provePendingUpdate(id, refund, staffClient) {
  const success = { ...refund, status: "succeeded" };
  const provider = fullRefundReader(success);
  const preview = () => compareRefundCharge(staffClient, provider, "admin", id);
  const deliver = async (type, status, offset) => {
    const event = { id: "evt_" + status + id, type, created: refund.created + offset,
      data: { object: { ...refund, status } } };
    const receipt = stripeWebhookEventReservationFromRows(await app.$queryRaw`
      SELECT * FROM public.grainline_stripe_webhook_begin(${event.id}, ${type}, ${refund.id})`);
    await observeSignedRefund(app, event, receipt.claimGeneration);
    assert.equal(stripeWebhookCompletionFromRows(await app.$queryRaw`
      SELECT public.grainline_stripe_webhook_complete(${event.id}, ${receipt.claimGeneration}) AS result`), "completed");
  };
  assert.equal(await preview(), "difference");
  await deliver("refund.updated", "succeeded", 1);
  assert.equal(await preview(), "updated");
  const buyer = await app.$queryRaw`SELECT * FROM public.grainline_order_payment_buyer_refund_outcomes('buyer',ARRAY[${id}])`;
  const seller = await app.$queryRaw`SELECT * FROM public.grainline_order_payment_seller_refund_outcomes('maker',ARRAY[${id}])`;
  assert.deepEqual(buyer, seller);
  assert.equal(orderPaymentRefundOutcomesFromRows(buyer).get(id).status, "needs_review");
  await assertBuyerReceipt(id, /Refund needs review/);
  assert.equal((await readStaffOrderDetail("admin", id, staffClient)).reviewVersion, null);
  assert.equal(await ship(id), "refunded");
  assert.deepEqual((await owner.query(`SELECT status FROM public."OrderPaymentEvent"
    WHERE "orderId"=$1 AND "eventType"='REFUND'`, [id])).rows, [{ status: "pending" }]);
  await deliver("refund.failed", "failed", 2);
  assert.equal(await preview(), "difference");
  assert.equal((await readStaffOrderDetail("admin", id, staffClient)).reviewVersion, null);
}

// An empty scan was prepared by another admin before the worker started.
// Stop the worker inside the provider read, after the DB is reachable again.
// Exercise the real two-step staff action with a test-only provider.
// No credential is read from disk and the provider cannot create a refund.
async function verifyInterruptedMatchAction(staffClient, id, provider, refund, version, status, before) {
  const { inspectClosedRefund } = loadWithStubs("src/app/admin/orders/[id]/refundReconciliationActions.ts", {
    "@/lib/db": { prisma: app },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => staffClient },
    "@/lib/refundChargeComparison": { compareRefundCharge },
    "@/lib/stripe": { stripe: provider },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "staff", sessionId: "inspection" }) },
    "next/headers": { cookies: async () => {
      const value = await pin.createAdminPinSessionCookieValue("staff", "inspection");
      return { get: () => ({ value }) };
    } },
    "@/lib/adminPin": pin,
    "@/lib/adminPinApi": { adminPinExpiredActionState: error => { throw error; } },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/userIdentityAccess": { userClerkGate: () => ({ role: "ADMIN", id: "admin" }) },
    "next/cache": { revalidatePath: () => {} },
  });
  const settings = { ADMIN_REFUND_COMPARISON: "test", STRIPE_SECRET_KEY: "sk_test_fixture" };
  const saved = Object.keys(settings).map(key => [key, process.env[key]]);
  const form = new FormData();
  const check = () => inspectClosedRefund(id, {}, form);
  try {
    Object.assign(process.env, settings);
    const shown = await check();
    assert.equal(shown.interrupted, true);
    assert.equal(shown.matchVersion, version);
    form.set("matchVersion", shown.matchVersion);
    form.set("confirmed", "yes");
    assert.match((await check()).error, /transfer history/);
    form.set("transfers", "checked");
    refund.status = "pending";
    assert.equal((await check()).ok, false);
    refund.status = "succeeded";
    assert.deepEqual(await status(), { ...before, matches: 0 });
    assert.match((await check()).message, /stays on hold/);
    assert.deepEqual(await status(), before);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function proveInterruptedInspection(staff, staffClient) {
  const modules = {
    "@/lib/db": { prisma: app }, "@/lib/orderRefundReconciliationState": decisions,
    "@/lib/prismaRawSqlError": sqlErrors, "@/lib/checkoutAmounts": amounts, "@prisma/client": { Prisma },
  };
  const claims = loadWithStubs("src/lib/orderRefundClaimAuthority.ts", modules);
  const recovery = loadWithStubs("src/lib/orderRefundReconciliationAuthority.ts", modules);
  await assert.rejects(staff.query("SELECT public.grainline_refund_interrupted_match('admin','missing')"), /permission denied/);
  for (const id of ["interruptedretry", "interruptedrelease", "interruptedcheckout", "recheckseller", "recheckcheckout"]) {
    const action = id === "interruptedrelease" ? "CONFIRMED_NO_PROVIDER_EFFECT" : "RETRY_EXISTING_SCOPE";
    const checkout = id.endsWith("checkout");
    const repeat = id.startsWith("recheck");
    await order(id);
    await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id WHERE id=$1`, [id]);
    let claim;
    if (checkout) {
      await owner.query(`UPDATE public."Order" SET "blockedCheckoutRefundRequiredAt"=now() WHERE id=$1`, [id]);
      const lease = stripeWebhookEventReservationFromRows(await app.$queryRaw`
        SELECT * FROM public.grainline_stripe_webhook_begin(${"evt_" + id},'checkout.session.completed',${"cs_" + id})`);
      claim = await claims.claimBlockedCheckoutOrderRefund({ eventId: "evt_" + id,
        eventClaimGeneration: lease.claimGeneration, sessionId: "cs_" + id, orderId: id, expectedAmountCents: 12999 });
      await app.$queryRaw`SELECT public.grainline_stripe_webhook_fail(
        ${claim.sourceId}, ${claim.sourceGeneration}, 'Refund needs review') AS result`;
    } else {
      claim = await claims.claimSellerOrderRefund({ actorUserId: "maker", orderId: id,
        currency: "usd", amountCents: 12999, intent: "START" });
    }
    await recovery.markOrderRefundClaimAmbiguous({ claim, reason: claim.source + "_PROVIDER_AMBIGUOUS" });
    if (repeat) {
      // Leave room to test an already expired recheck whose deadline was
      // after the provider observation but before the staff decision.
      await owner.query(`UPDATE public."Order" SET "refundClaimProviderAuthorizedAt"=now()-interval '3 minutes'
        WHERE id=$1`, [id]);
    } else if (action === "CONFIRMED_NO_PROVIDER_EFFECT") {
      await owner.query(`UPDATE public."Order" SET "refundClaimProviderAuthorizedAt"=now()-interval '26 hours'
        WHERE id=$1`, [id]);
    }
    const prepared = await recovery.prepareOrderRefundReconciliation({ actorUserId: "admin", orderId: id });
    const options = { now: await inspectionTime(), providerAuthorizedAtSeconds: prepared.providerAuthorizedAtSeconds };
    const inspection = await inspectOrderRefundProviderEffect(prepared, {
      ...options, client: { list: async () => ({ data: [], has_more: false }) }, conflictClient: app,
    });
    const decide = () => recovery.reconcileOrderRefundClaim({
      actorUserId: "admin", claim: prepared, action, inspection, reason: "Review after interrupted inspection.",
    });
    const worker = new PrismaClient({ adapter: new PrismaPg({ connectionString: runtime.href }) });
    const held = error => sqlErrors.getPrismaRawSqlState(error) === "G1301";
    let attempted = false;
    let failures = 0;
    let returnedHistory = false;
    let ticket;
    const unavailable = {
      async $queryRaw(sql, ...args) {
        if (attempted) {
          failures++;
          throw new Error("database unavailable after inspection");
        }
        const rows = await worker.$queryRaw(sql, ...args);
        const key = rows[0].ticket;
        if (repeat) assert.match(key, /^recheck:/);
        ticket = key.split(":").at(-1);
        return rows;
      },
    };
    const finish = async key => (await app.$queryRaw`SELECT public.grainline_refund_inspection_finish(
      ${claim.claimId}, ${claim.idempotencyScope}, ${key}::uuid, false, NULL) AS ok`)[0].ok;
    try {
      const refund = { object: "refund", id: "re_" + id, created: Math.floor((await inspectionTime()).getTime()/1000) - (repeat ? 120 : 0),
        amount: 12999, currency: "usd", payment_intent: prepared.paymentIntentId, charge: "ch_" + id,
        status: "succeeded", transfer_reversal: null, source_transfer_reversal: null,
        metadata: { grainline_refund_claim_id: claim.claimId,
          grainline_refund_claim_generation: String(claim.claimGeneration),
          grainline_refund_claim_source: claim.source, grainline_refund_idempotency_scope: claim.idempotencyScope,
          grainline_refund_component: "platform" } };
      const discover = async (time) => inspectOrderRefundProviderEffect(prepared, {
        ...options, now: time ?? await inspectionTime(), conflictClient: app, client: {
          list: async () => ({ data: [refund], has_more: false }), retrieve: async () => refund,
        },
      });
      if (repeat) {
        assert.equal((await discover()).providerResult.primaryRefundId, refund.id);
      }
      const interrupted = inspectOrderRefundProviderEffect(prepared, {
        ...options, conflictClient: unavailable, client: { retrieve: async () => refund, list: async () => {
          attempted = true;
          assert.equal(await finish(randomUUID()), false);
          await assert.rejects(decide(), held);
          await worker.$disconnect();
          returnedHistory = true;
          if (repeat) return { data: [refund], has_more: false };
          return { data: [{ object: "refund", id: "re_other", amount: 200, created: Math.floor(Date.now()/1000),
            payment_intent: prepared.paymentIntentId, status: "succeeded", currency: "usd", metadata: {} }], has_more: false };
        } },
      });
      await assert.rejects(interrupted, /Unable to confirm/);
      assert.equal(attempted, true);
      assert.equal(returnedHistory, true);
      assert.equal(failures, repeat ? 1 : 2);
      await assert.rejects(decide(), held);
      const retry = () => inspectOrderRefundProviderEffect(prepared, {
        ...options, conflictClient: app, client: { list: async () => ({ data: [], has_more: false }) },
      });
      await assert.rejects(retry(), /already in progress/);
      await owner.query(`UPDATE public."RefundInspection" SET "recordedAt"=now()-interval '13 minutes',
          "recheckStartedAt"=CASE WHEN "recheckStartedAt" IS NOT NULL THEN now()-interval '12 minutes' END
        WHERE "orderId"=$1`, [id]);
      await assert.rejects(retry(), /earlier inspection/);
      const [expired] = await app.$queryRaw`SELECT public.grainline_refund_inspection_begin(
        ${claim.claimId}, ${claim.idempotencyScope}) AS ticket`;
      assert.match(expired.ticket, repeat ? /^locked:/ : /^held:/);
      const observer = expired.ticket.split(":").at(-1);
      assert.equal(observer === ticket, repeat);
      assert.equal(await finish(ticket), false);
      await assert.rejects(decide(), held);
      assert.equal((await owner.query(`SELECT FROM public."OrderRefundReconciliation" WHERE "orderId"=$1`, [id])).rowCount, 0);
      console.log("Interrupted inspection held", action, "after database outage and expiry");
      // An empty scan is never grounds for an override. A later complete
      // discovery can record a real effect without issuing another refund.
      const snapshot = async () => (await staff.query(
        "SELECT public.grainline_order_staff_refund_snapshot('admin',$1) AS s", [id])).rows[0].s;
      assert.equal(await snapshot(), null);
      const discovery = await discover(repeat
        ? new Date((await inspectionTime()).getTime() - 90_000) : undefined);
      const decision = await recovery.reconcileOrderRefundClaim({ actorUserId: "second", claim: prepared,
        action: "CONFIRMED_PROVIDER_EFFECT", inspection: discovery, reason: "Located the complete refund." });
      const recording = loadWithStubs("src/lib/orderRefundRecordAuthority.ts", modules);
      const input = { actorUserId: prepared.sourceId, orderId: id, claim: prepared,
        reconciliationId: decision.reconciliationId, evidence: recording.orderRefundProviderEvidence(discovery.providerResult) };
      const recorded = checkout ? await recording.recordReconciledBlockedCheckoutOrderRefund(input)
        : await recording.recordSellerOrderRefund(input);
      assert.equal(recorded.action, "recorded");
      const read = () => readStaffOrderDetail("admin", id, staffClient);
      assert.equal((await read()).reviewVersion, null);
      await proveRefundNotification(id, refund, claim.source);
      const provider = fullRefundReader(refund);
      const preview = () => compareRefundCharge(staffClient, provider, "admin", id);
      const match = await preview();
      assert.equal(match.status, "consistent", "An expired inspection with a recorded exact refund needs a restricted review");
      assert.equal(match.version, (await snapshot()).inspection.version);
      assert.equal(match.count, 1);
      assert.equal(match.interrupted, true);
      assert.match((await read()).reviewReason, /seller transfers/);
      const submit = async (actor = "admin") => (await staff.query(
        "SELECT public.grainline_order_staff_match_test_refunds($1,$2,$3) AS result",
        [actor, id, match.version])).rows[0].result;
      const status = async () => (await owner.query(`SELECT public.grainline_refund_needs_review(o.id) AS held,
          (i.token IS NOT NULL OR i."recheckStartedAt" IS NOT NULL) AS unfinished, o."reviewNeeded" AS flagged,
          (SELECT count(*)::int FROM public."AdminAuditLog" WHERE "targetId"=o.id
           AND action='MATCH_TEST_INSPECTION') AS matches
        FROM public."Order" o JOIN public."RefundInspection" i ON i."orderId"=o.id WHERE o.id=$1`, [id])).rows[0];
      const before = { held: true, unfinished: true, flagged: true, matches: 1 };
      // Identical amount and refund, but a known conflict or still-active
      // inspection must never qualify for this workflow.
      await owner.query("BEGIN");
      try {
        const deny = repeat ? [
          // The provider observation predates recheck expiry by one second.
          `"recheckStartedAt"=(SELECT ("providerInspectedAt" AT TIME ZONE 'UTC') - interval '599 seconds'
            FROM public."OrderRefundReconciliation" WHERE "orderId"=$1 AND action='CONFIRMED_PROVIDER_EFFECT')`,
          '"recheckStartedAt"=NULL', '"recheckStartedAt"=now()',
          `"refundDigest"=repeat('0',64)`, 'conflicted=true']
          : ['token=NULL', '"recordedAt"=now()'];
        for (const patch of [...deny, `"scopeDigest"=sha256('wrong'::bytea)`]) {
          await owner.query("SAVEPOINT mutation");
          await owner.query(`UPDATE public."RefundInspection" SET ${patch} WHERE "orderId"=$1`, [id]);
          assert.equal((await owner.query(
            "SELECT public.grainline_refund_interrupted_match('admin',$1) AS eligible", [id])).rows[0].eligible, null);
          await owner.query("ROLLBACK TO mutation");
        }
      } finally {
        await owner.query("ROLLBACK");
      }
      await assert.rejects(submit("reviewer"), err => err.code === "42501");
      assert.equal(await submit("second"), "stale");
      assert.deepEqual(await status(), { ...before, matches: 0 });
      if (repeat) await verifyInterruptedMatchAction(staffClient, id, provider, refund, match.version, status, before);
      assert.deepEqual((await Promise.all([submit(), staffClient.$queryRaw`
        SELECT public.grainline_order_staff_match_test_refunds('admin',${id},${match.version}) AS result`
        .then(rows => rows[0].result)])).sort(), ["already_recorded", repeat ? "already_recorded" : "recorded"]);
      const verified = await read();
      assert.equal(typeof verified.reviewVersion, "string");
      assert.deepEqual(await status(), before);
      const close = (actor = "admin") => markStaffOrderReviewed(actor, id, staffClient, verified.reviewVersion);
      assert.equal(await close("second"), "unchanged");
      assert.equal(await close("reviewer"), "unchanged");
      assert.deepEqual(await status(), before);
      if (action === "CONFIRMED_NO_PROVIDER_EFFECT") {
        const event = { id: "evt_changedafterreview", type: "refund.failed", created: refund.created + 1,
          data: { object: { ...refund, status: "failed" } } };
        const lease = stripeWebhookEventReservationFromRows(await app.$queryRaw`
          SELECT * FROM public.grainline_stripe_webhook_begin(${event.id}, ${event.type}, ${refund.id})`);
        await observeSignedRefund(app, event, lease.claimGeneration);
        assert.equal(await close(), "unchanged");
        assert.equal(await submit(), "stale");
        assert.equal((await snapshot()).inspection, null);
        assert.deepEqual(await status(), before);
        continue;
      }
      if (checkout) {
        await owner.query(`UPDATE public."AdminAuditLog" SET "createdAt"=now()-interval '11 minutes'
          WHERE "targetId"=$1 AND action='MATCH_TEST_INSPECTION'`, [id]);
        assert.equal(await close(), "unchanged");
        assert.deepEqual(await status(), before);
        assert.equal(await submit(), "recorded");
        before.matches++;
        assert.equal(await close(), "stale");
        verified.reviewVersion = (await read()).reviewVersion;
      }
      // A failure after the inspection update rolls the entire decision back.
      await owner.query(`ALTER TABLE public."AdminAuditLog" ADD CONSTRAINT refuse_test_close
        CHECK (action <> 'MARK_ORDER_REVIEWED') NOT VALID`);
      try {
        await assert.rejects(close(), err => sqlErrors.getPrismaRawSqlState(err) === "23514");
        assert.deepEqual(await status(), before);
      } finally {
        await owner.query(`ALTER TABLE public."AdminAuditLog" DROP CONSTRAINT refuse_test_close`);
      }
      const payment = async () => (await owner.query(`SELECT to_jsonb(o)-'reviewNeeded' AS purchase,
        to_jsonb(e) AS ledger FROM public."Order" o JOIN public."OrderPaymentEvent" e
        ON e."orderId"=o.id WHERE o.id=$1`, [id])).rows;
      const original = await payment();
      assert.deepEqual((await Promise.all([close(), close()])).sort(), ["unchanged", "updated"]);
      assert.deepEqual(await status(), { held: false, unfinished: false, flagged: false, matches: before.matches });
      assert.deepEqual(await payment(), original);
      assert.equal(await submit(), "stale");
      assert.equal(await finish(ticket), false);
      assert.equal(await ship(id), "refunded");
      assert.equal((await app.$queryRaw`SELECT public.grainline_refund_create_allowed(
        ${claim.claimId},${claim.idempotencyScope}) AS allowed`)[0].allowed, false);
      // Both the stranded first lookup and a read-only follow-up can report
      // a disagreement after the admin closes the review. Neither can clear it.
      const late = checkout ? observer : ticket;
      const report = async key => (await app.$queryRaw`SELECT public.grainline_refund_inspection_finish(
        ${claim.claimId}, ${claim.idempotencyScope}, ${key}::uuid, true, NULL) AS ok`)[0].ok;
      assert.equal(await report(randomUUID()), false);
      assert.equal(await report(late), true, "late disagreement must reopen an acknowledged inspection");
      assert.equal(await report(late), true);
      assert.equal(await finish(late), false);
      assert.deepEqual(await status(), { ...before, unfinished: false });
      assert.equal(await close(), "unchanged");
      assert.equal((await read()).reviewVersion, null);
      assert.deepEqual((await payment()).map(row => row.ledger), original.map(row => row.ledger));
      console.log("Audited interrupted inspection", claim.source, "late conflict reopened without another payment");
    } finally {
      await worker.$disconnect();
    }
  }
}

// Simulate a lost response followed by a fresh worker. Keep only the
// payment history and the database state, never pass the old claim forward.
async function proveRestartWithRefundHistory(staff, staffClient, scenario) {
  const mixedPage = scenario === "mixedpage";
  const { rows: [permissions] } = await owner.query(`SELECT relrowsecurity, relforcerowsecurity
    FROM pg_class WHERE oid='public."RefundInspection"'::regclass`);
  assert.deepEqual(permissions, { relrowsecurity: true, relforcerowsecurity: true });
  for (const role of ["grainline_app_runtime", "grainline_staff_read_runtime"]) {
    const { rows } = await owner.query(`SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE',
      'TRUNCATE','REFERENCES','TRIGGER']) p WHERE has_table_privilege($1, 'public."RefundInspection"', p)`, [role]);
    assert.deepEqual(rows, []);
  }
  await assert.rejects(staff.query("SELECT public.grainline_refund_inspection_begin('x','y')"), /permission denied/);
  await assert.rejects(staff.query("SELECT public.grainline_refund_inspection_finish('x','y',NULL,false,NULL)"), /permission denied/);
  for (const source of ["SELLER", "BLOCKED_CHECKOUT", "CASE"]) {
    const id = scenario + source.toLowerCase().replace("_", "");
    await order(id);
    await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id,
      "blockedCheckoutRefundRequiredAt"=CASE WHEN $2 THEN now() END,
      "estimatedDeliveryDate"=now()-interval '1 day' WHERE id=$1`, [id, source === "BLOCKED_CHECKOUT"]);
    const isCase = source === "CASE";
    const amount = isCase ? 500 : 12999;
    const eventId = "evt_" + id;
    const sessionId = "cs_" + id;
    const caseId = isCase ? (await app.$queryRaw`SELECT public.grainline_case_open(
      'buyer',${id},'DAMAGED','The piece arrived with a visible crack across the top.') AS opened`)[0].opened.caseId : null;
    const history = [];
    let creates = 0;
    let scans = 0;
    let retrievals = 0;
    for (const restart of [false, true]) {
      const worker = new PrismaClient({ adapter: new PrismaPg({ connectionString: runtime.href }) });
      try {
        let writes = 0;
        const db = {
          async $queryRaw(sql, ...args) {
            const rows = await worker.$queryRaw(sql, ...args);
            if (sql.join("").includes("grainline_refund_inspection_finish") && ++writes === 1) {
              assert.deepEqual(rows, [{ finished: true }]);
              throw new Error("synthetic lost hold response after commit");
            }
            return rows;
          },
        };
        const modules = {
          "node:crypto": crypto, "@/lib/db": { prisma: worker }, "@prisma/client": { Prisma },
          "@/lib/checkoutAmounts": amounts, "./refundProviderScan.ts": scan, "./marketplaceRefunds.ts": marketplace,
          "./stripeRefundProviderErrors.ts": providerErrors,
          "@/lib/stripe": { stripe: { refunds: { list: async ({ payment_intent, starting_after }) => {
            assert.equal(payment_intent, "pi_" + id);
            scans++;
            if (scenario !== "restart") return { data: history, has_more: false };
            const index = starting_after === undefined ? 0 : 1;
            if (index) assert.equal(starting_after, history[0].id);
            return { data: [history[index]], has_more: !index };
          }, retrieve: async refundId => {
            retrievals++;
            assert.equal(scenario, "contradiction");
            assert.equal(refundId, history[0].id);
            return { ...history[0], status: "canceled" };
          } } } },
        };
        const claims = loadWithStubs("src/lib/orderRefundClaimAuthority.ts", modules);
        const cases = loadWithStubs("src/lib/caseStaffResolutionAuthority.ts", modules);
        let claim;
        if (isCase) {
          claim = await cases.prepareCaseStaffResolution({ actorUserId: "admin", caseId,
            resolution: "REFUND_PARTIAL", partialRefundAmountCents: amount, stockRestoreDecision: [] });
        } else if (source === "SELLER") {
          claim = await claims.claimSellerOrderRefund({ actorUserId: "maker", orderId: id,
            currency: "usd", amountCents: amount, intent: restart ? "RETRY" : "START" });
        } else {
          const lease = stripeWebhookEventReservationFromRows(await worker.$queryRaw`
            SELECT * FROM public.grainline_stripe_webhook_begin(${eventId},'checkout.session.completed',${sessionId})`);
          assert.equal(lease.action, "process");
          claim = await claims.claimBlockedCheckoutOrderRefund({ eventId, eventClaimGeneration: lease.claimGeneration,
            sessionId, orderId: id, expectedAmountCents: amount });
        }
        assert.equal(claim.action === "replay", restart);
        const resolver = loadWithStubs(isCase ? "src/lib/caseRefundProviderReconciliation.ts"
          : "src/lib/orderRefundProviderReconciliation.ts", { ...modules, "@/lib/db": { prisma: db } });
        const options = { createRefund: async () => {
          creates++;
          throw new Error("synthetic lost reply");
        } };
        const run = () => isCase ? resolver.resolveCaseRefundProviderOutcome("admin", claim, options)
          : resolver.resolveOrderRefundProviderOutcome(claim, options);
        if (!restart) {
          await assert.rejects(run(), /synthetic lost reply/);
          // External adjustments on the same payment before the worker restarts.
          for (const part of [200, amount - 200]) history.push({
            id: "re_" + id + part, object: "refund", payment_intent: "pi_" + id, charge: "ch_" + id,
            created: Math.floor(Date.now()/1000), currency: "usd", amount: part, status: "succeeded",
            transfer_reversal: null, source_transfer_reversal: null, metadata: {},
          });
          if (mixedPage) {
            // The same-amount rejection comes first. The rest of this page
            // still contains successful adjustments on this payment.
            history.unshift({ ...history[0], id: "re_" + id + "failed", status: "failed", amount, balance_transaction: null });
          } else if (scenario === "debit") {
            history.length = 1;
            Object.assign(history[0], { status: "failed", balance_transaction: "txn_original" });
          } else if (scenario === "contradiction") {
            history.length = 1;
            Object.assign(history[0], { status: "failed", balance_transaction: null, amount, metadata: {
              grainline_refund_claim_id: claim.claimId, grainline_refund_claim_generation: String(claim.claimGeneration ?? 1),
              grainline_refund_claim_source: source, grainline_refund_idempotency_scope: claim.idempotencyScope,
              grainline_refund_component: "platform",
            } });
          }
          if (source === "BLOCKED_CHECKOUT") {
            await owner.query(`UPDATE public."StripeWebhookEvent" SET "processingStartedAt"=now()-interval '5 minutes'
              WHERE id=$1`, [eventId]);
          }
        } else {
          const required = isCase ? resolver.isCaseRefundProviderReconciliationRequiredError
            : resolver.isOrderRefundProviderReconciliationRequiredError;
          const flag = scope => worker.$queryRaw`SELECT public.grainline_refund_inspection_begin(
            ${claim.claimId}, ${scope}) AS held`;
          const count = async () => (await owner.query(`SELECT count(*)::int AS n FROM public."RefundInspection"
            WHERE "orderId"=$1 AND "claimId"=$2`, [id, claim.claimId])).rows[0].n;
          assert.deepEqual(await flag("stale"), [{ held: null }]);
          assert.equal(await count(), 0);
          const result = await run().catch(error => error);
          console.log(source, "restart with external refunds", "additional creates", creates - 1);
          assert.equal(creates, 1);
          assert.ok(required(result));
          assert.doesNotMatch(result.message, /Unable to confirm/, "the committed hold must acknowledge a second write");
          assert.ok(scans > 0);
          assert.equal(retrievals, scenario === "contradiction" ? 1 : 0);
          assert.equal(writes, 2, "conflict must survive a lost hold reply");
          assert.equal(await count(), 1);
          assert.match((await flag(claim.idempotencyScope))[0].held, /^held:[a-f0-9-]{36}$/);
          assert.equal(await count(), 1);
          const [gate] = await worker.$queryRaw`SELECT public.grainline_refund_create_allowed(
            ${claim.claimId}, ${claim.idempotencyScope}, NULL) AS allowed`;
          assert.equal(gate.allowed, false);
          if (scenario !== "restart") {
            history.length = 0;
            await assert.rejects(run(), required);
            assert.equal(creates, 1);
            assert.equal(await count(), 1);
            console.log(source, scenario, "held across an empty rescan");
          }
          if (isCase) await cases.recordAmbiguousCaseStaffResolutionProvider("admin", claim);
          else {
            const recovery = loadWithStubs("src/lib/orderRefundReconciliationAuthority.ts", {
              ...modules, "@/lib/orderRefundReconciliationState": decisions, "@/lib/prismaRawSqlError": sqlErrors,
            });
            await recovery.markOrderRefundClaimAmbiguous({ claim, reason: source + "_PROVIDER_AMBIGUOUS" });
          }
          const { rows } = await owner.query(`SELECT "reviewNeeded", "refundClaimId", "caseResolutionClaimId",
            (SELECT count(*)::int FROM public."OrderPaymentEvent" WHERE "orderId"=$1) AS entries
            FROM public."Order" WHERE id=$1`, [id]);
          assert.equal(rows[0].reviewNeeded, true);
          assert.equal(rows[0].entries, 0);
          assert.equal(isCase ? rows[0].caseResolutionClaimId : rows[0].refundClaimId, claim.claimId);
          const staffView = await readStaffOrderDetail("admin", id, staffClient);
          assert.match(staffView.reviewReason, /Do not retry or release/);
          assert.equal(staffView.reviewVersion, null);
          // A later empty scan cannot erase evidence from the previous worker.
          const held = error => sqlErrors.getPrismaRawSqlState(error) === "G1301";
          if (isCase) {
            await assert.rejects(cases.recoverCaseStaffResolutionProvider("admin", claim, {
              action: "RETRY_EXISTING_SCOPE", inspectedAtSeconds: Math.floor(Date.now()/1000),
              providerEvidenceSha256: "a".repeat(64),
            }), held);
          } else {
            if (source === "BLOCKED_CHECKOUT") {
              const [{ result }] = await worker.$queryRaw`SELECT public.grainline_stripe_webhook_fail(
                ${claim.sourceId}, ${claim.sourceGeneration}, 'Refund needs review') AS result`;
              assert.equal(result, "failed");
            }
            const recovery = loadWithStubs("src/lib/orderRefundReconciliationAuthority.ts", {
              ...modules, "@/lib/orderRefundReconciliationState": decisions, "@/lib/prismaRawSqlError": sqlErrors,
            });
            for (const action of ["RETRY_EXISTING_SCOPE", "CONFIRMED_NO_PROVIDER_EFFECT"]) {
              if (action === "CONFIRMED_NO_PROVIDER_EFFECT") {
                await owner.query(`UPDATE public."Order" SET "refundClaimProviderAuthorizedAt"=now()-interval '26 hours'
                  WHERE id=$1`, [id]);
              }
              const current = await recovery.prepareOrderRefundReconciliation({ actorUserId: "admin", orderId: id });
              const inspection = await inspectOrderRefundProviderEffect(current, {
                client: { list: async () => ({ data: [], has_more: false }) },
                providerAuthorizedAtSeconds: current.providerAuthorizedAtSeconds,
              });
              assert.equal(inspection.disposition, "ABSENT");
              await assert.rejects(recovery.reconcileOrderRefundClaim({
                actorUserId: "admin", claim: current, action, inspection, reason: "Check the original payment evidence.",
              }), held);
            }
          }
        }
      } finally {
        await worker.$disconnect();
      }
    }
  }
}

async function proveClaimRecovery(duringCreate) {
  const modules = {
    "node:crypto": crypto, "@/lib/db": { prisma: app }, "@prisma/client": { Prisma },
    "@/lib/checkoutAmounts": amounts, "@/lib/orderRefundReconciliationState": decisions,
    "./refundProviderScan.ts": scan, "./marketplaceRefunds.ts": marketplace,
    "./stripeRefundProviderErrors.ts": providerErrors,
  };
  const claims = loadWithStubs("src/lib/orderRefundClaimAuthority.ts", modules);
  const recovery = loadWithStubs("src/lib/orderRefundReconciliationAuthority.ts", modules);
  const recording = loadWithStubs("src/lib/orderRefundRecordAuthority.ts", modules);
  const cases = loadWithStubs("src/lib/caseStaffResolutionAuthority.ts", modules);
  const { listCaseMessagePage } = loadWithStubs("src/lib/caseMessagePageAuthority.ts", {
    ...modules, "@/lib/dbUserContextState": context, "@/lib/caseMessagePageResult": messageRows,
  });
  const decisionMessage = async result => {
    const read = async actorUserId => (await listCaseMessagePage({
      actorUserId, caseId: result.caseId, cursor: null, limit: 51,
    })).find(row => row.id === result.resolutionMessageId);
    const buyer = await read("buyer");
    assert.equal(buyer?.authorKind, "STAFF");
    assert.deepEqual(await read("maker"), buyer);
    return buyer.body;
  };
  const requiresReview = error => sqlErrors.getPrismaRawSqlState(error) === "G1301";
  for (const source of ["SELLER", "BLOCKED_CHECKOUT", "CASE"]) {
    const starting = await workload();
    const id = (duringCreate ? "inflight" : "race") + source.toLowerCase().replace("_", "");
    await order(id);
    await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id,
      "reviewNeeded"=true, "reviewNote"='Keep original evidence',
      "estimatedDeliveryDate"=now()-interval '1 day' WHERE id=$1`, [id]);
    let claim;
    if (source === "SELLER") {
      claim = await claims.claimSellerOrderRefund({ actorUserId: "maker", orderId: id,
        currency: "usd", amountCents: 12999, intent: "START" });
    } else if (source === "BLOCKED_CHECKOUT") {
      await owner.query(`UPDATE public."Order" SET "blockedCheckoutRefundRequiredAt"=now() WHERE id=$1`, [id]);
      const lease = stripeWebhookEventReservationFromRows(await app.$queryRaw`
        SELECT * FROM public.grainline_stripe_webhook_begin(${"evt_" + id},'checkout.session.completed',${"cs_" + id})`);
      claim = await claims.claimBlockedCheckoutOrderRefund({ eventId: "evt_" + id,
        eventClaimGeneration: lease.claimGeneration, sessionId: "cs_" + id, orderId: id, expectedAmountCents: 12999 });
    } else {
      const [{ opened }] = await app.$queryRaw`SELECT public.grainline_case_open(
        'buyer',${id},'DAMAGED','The piece arrived with a visible crack across the top.') AS opened`;
      assert.equal(opened.action, "created");
      [{ claim }] = await app.$queryRaw`SELECT public.grainline_case_staff_resolution_prepare(
        'admin',${opened.caseId},'REFUND_FULL',NULL,'[]'::jsonb) AS claim`;
    }
    assert.ok(claim?.claimId);
    const kind = source === "SELLER" ? "makers" : source === "CASE" ? "cases" : "blocked";
    const active = await workload();
    assert.equal(active.orders, starting.orders + 1);
    assert.equal(active[kind], starting[kind] + 1);
    const [{ denied }] = await app.$queryRaw`SELECT NOT public.grainline_refund_create_allowed(
      ${claim.claimId},'wrong-scope') AS denied`;
    assert.equal(denied, true);
    const notice = async () => {
      const created = Math.floor(Date.now() / 1000);
      const event = { id: "evt_failed" + id, type: "refund.failed", created,
        data: { object: { id: "re_" + id, object: "refund", amount: 12999, currency: "usd",
          charge: "ch_" + id, payment_intent: "pi_" + id, created, status: "failed" } } };
      const receipt = stripeWebhookEventReservationFromRows(await app.$queryRaw`
        SELECT * FROM public.grainline_stripe_webhook_begin(${event.id},${event.type},${event.data.object.id})`);
      await observeSignedRefund(app, event, receipt.claimGeneration);
      assert.equal(stripeWebhookCompletionFromRows(await app.$queryRaw`
        SELECT public.grainline_stripe_webhook_complete(${event.id},${receipt.claimGeneration}) AS result`), "completed");
    };
    let scanned = 0;
    let creates = 0;
    const injected = { ...modules, "@/lib/stripe": { stripe: { refunds: {
      list: async () => {
        scanned++;
        if (!duringCreate) await notice();
        return { data: [], has_more: false };
      },
    } } } };
    const isCase = source === "CASE";
    const resolver = loadWithStubs(isCase ? "src/lib/caseRefundProviderReconciliation.ts"
      : "src/lib/orderRefundProviderReconciliation.ts", injected);
    const options = { createRefund: async request => {
      assert.equal(request.idempotencyKeyBase, claim.idempotencyScope);
      creates++;
      // The final read already passed. A new notice cannot recall an in-flight request.
      if (duringCreate) await notice();
      throw new Error("synthetic create");
    } };
    const replay = { ...claim, action: "replay" };
    const resolve = input => isCase ? resolver.resolveCaseRefundProviderOutcome("admin", input, options)
      : resolver.resolveOrderRefundProviderOutcome(input, options);
    const required = isCase ? resolver.isCaseRefundProviderReconciliationRequiredError
      : resolver.isOrderRefundProviderReconciliationRequiredError;
    // A clean first attempt reaches the fake creator. Simulate a lost response.
    await assert.rejects(resolve(claim), /synthetic create/);
    assert.equal(creates, 1);
    creates = 0;
    const failure = await resolve(replay).catch(error => error);
    assert.equal(scanned, 1);
    console.log(source, duringCreate ? "during create" : "during scan", "additional creates", creates, "held", required(failure));
    assert.ok(required(failure));
    await assert.rejects(resolve(claim), required);
    assert.equal(creates, 0);
    const state = async () => (await owner.query(`SELECT "reviewNote", "reviewNeeded",
      "refundClaimId","caseResolutionClaimId", "sellerRefundId", "sellerRefundAmountCents"
      FROM public."Order" WHERE id=$1`, [id])).rows[0];
    const evidence = (await state()).reviewNote;
    assert.match(evidence, /^Keep original evidence\nStripe refund update/);
    // In the in-flight variant, lookup still reports pending for the same
    // ID that has a failed webhook. Preserve both observations under review.
    const refund = { object: "refund", id: (duringCreate ? "re_" : "re_found") + id, created: Math.floor(Date.now()/1000),
      amount: 12999, currency: "usd", payment_intent: claim.paymentIntentId, charge: "ch_" + id,
      status: "pending", transfer_reversal: null, source_transfer_reversal: null,
      metadata: { grainline_refund_claim_id: claim.claimId, grainline_refund_claim_generation: "1",
        grainline_refund_claim_source: source, grainline_refund_idempotency_scope: claim.idempotencyScope,
        grainline_refund_component: "platform" } };
    const client = { list: async () => ({ data: [refund], has_more: false }), retrieve: async () => refund };
    const inspectedAtSeconds = Math.floor(Date.now()/1000);
    if (isCase) {
      await cases.recordAmbiguousCaseStaffResolutionProvider("admin", claim);
      const request = { action: "RETRY_EXISTING_SCOPE", inspectedAtSeconds, providerEvidenceSha256: "a".repeat(64) };
      await assert.rejects(cases.recoverCaseStaffResolutionProvider("admin", claim, request), requiresReview);
      const prepared = await cases.loadCaseStaffResolutionProviderRecovery({ actorUserId: "admin",
        caseId: claim.caseId, resolution: claim.resolution, partialRefundAmountCents: null });
      const inspection = await resolver.inspectCaseRefundProviderEffect(prepared, {
        client, conflictClient: app, providerAuthorizedAtSeconds: inspectedAtSeconds,
      });
      const lateKey = duringCreate ? (await app.$queryRaw`SELECT public.grainline_refund_inspection_begin(
        ${claim.claimId}, ${claim.idempotencyScope}) AS ticket`)[0].ticket.split(":").at(-1) : null;
      const other = await cases.loadCaseStaffResolutionProviderRecovery({ actorUserId: "second",
        caseId: claim.caseId, resolution: claim.resolution, partialRefundAmountCents: null });
      const authorize = (actor, snapshot) => tx => cases.recoverCaseStaffResolutionProvider(actor, snapshot, {
        ...inspection, action: "RECORD_DISCOVERED_EFFECT",
      }, tx);
      const { winner: discovered, error } = await raceDecisions(authorize("admin", prepared), authorize("second", other));
      assert.equal(sqlErrors.getPrismaRawSqlState(error), "42501");
      const record = () => cases.recordCaseStaffResolutionProvider("admin", discovered, {
        ...inspection.providerResult, ...inspection.providerResult.accountingEvidence,
      });
      assert.equal((await record()).status, "PROVIDER_RECORDED");
      assert.equal((await record()).action, "replay");
      const counted = await workload();
      assert.equal(counted.recordedCases, starting.recordedCases + 1);
      assert.equal(counted.orders, active.orders);
      // The delegated recovery finalizer must also withhold closure if the
      // original payment disagrees, without destroying its provider receipt.
      await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=13999 WHERE id=$1`, [id]);
      await assert.rejects(cases.finalizeCaseStaffResolution("admin", discovered),
        error => sqlErrors.getPrismaRawSqlState(error) === "G1303");
      await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=12999 WHERE id=$1`, [id]);
      const finalize = () => cases.finalizeCaseStaffResolution("admin", discovered);
      const finalized = await finalize();
      assert.equal(finalized.status, "FINALIZED");
      await proveCaseNotice(finalized, "Full");
      const message = await decisionMessage(finalized);
      console.log("Case message for pending refund", message, "earlier warning kept", (await state()).reviewNote.startsWith(evidence));
      assert.match(message, /approved a full refund.*payment status/);
      assert.equal((await finalize()).action, "replay");
      // A lookup that began before the actual Case recording may return
      // after finalization, when there is no longer an active claim.
      if (lateKey) {
        const flag = () => app.$queryRaw`SELECT public.grainline_refund_inspection_finish(
          ${claim.claimId}, ${claim.idempotencyScope}, ${lateKey}::uuid, true, NULL) AS ok`;
        assert.deepEqual(await flag(), [{ ok: true }]);
        assert.deepEqual(await flag(), [{ ok: true }]);
        assert.match((await readStaffOrderDetail("admin", id, staffClient)).reviewReason, /Do not retry or release/);
        assert.equal((await finalize()).action, "replay");
      }
    } else {
      await recovery.markOrderRefundClaimAmbiguous({ claim, reason: source + "_PROVIDER_AMBIGUOUS" });
      if (source === "BLOCKED_CHECKOUT") {
        // The webhook gives up its lease before staff may take over the claim.
        const [{ result }] = await app.$queryRaw`SELECT public.grainline_stripe_webhook_fail(
          ${claim.sourceId}, ${claim.sourceGeneration}, 'Refund needs review') AS result`;
        assert.equal(result, "failed");
      }
      const prepared = await recovery.prepareOrderRefundReconciliation({ actorUserId: "admin", orderId: id });
      const reconcile = (action, inspection) => recovery.reconcileOrderRefundClaim({
        actorUserId: "admin", claim: prepared, action, inspection, reason: "Check the original payment evidence.",
      });
      await assert.rejects(reconcile("RETRY_EXISTING_SCOPE", {
        disposition: "ABSENT", providerEvidenceSha256: "a".repeat(64), inspectedAtSeconds, providerResult: null,
      }), requiresReview);
      // After the normal release window an unresolved notice still prevents release.
      const originalClock = (await owner.query(`SELECT "refundClaimProviderAuthorizedAt" AS start
        FROM public."Order" WHERE id=$1`, [id])).rows[0].start;
      await owner.query(`UPDATE public."Order" SET "refundClaimProviderAuthorizedAt"=now()-interval '26 hours'
        WHERE id=$1`, [id]);
      await assert.rejects(app.$queryRaw`SELECT public.grainline_order_refund_reconcile(
        'admin', ${claim.claimId}, ${claim.claimGeneration}, 'CONFIRMED_NO_PROVIDER_EFFECT',
        'Review an old unresolved refund.', ${inspectedAtSeconds}::bigint, 'ABSENT', ${"b".repeat(64)})`, requiresReview);
      await owner.query(`UPDATE public."Order" SET "refundClaimProviderAuthorizedAt"=$2 WHERE id=$1`, [id,originalClock]);
      const inspection = await resolver.inspectOrderRefundProviderEffect(prepared, {
        client, conflictClient: app, providerAuthorizedAtSeconds: prepared.providerAuthorizedAtSeconds,
      });
      const other = await recovery.prepareOrderRefundReconciliation({ actorUserId: "second", orderId: id });
      const rescan = await resolver.inspectOrderRefundProviderEffect(other, {
        client, conflictClient: app, providerAuthorizedAtSeconds: other.providerAuthorizedAtSeconds,
        now: new Date((inspection.inspectedAtSeconds + 1) * 1000),
      });
      const authorize = (actorUserId, snapshot, evidence) => tx => recovery.reconcileOrderRefundClaim({
        actorUserId, claim: snapshot, inspection: evidence, action: "CONFIRMED_PROVIDER_EFFECT",
        reason: "Record the existing provider evidence.",
      }, tx);
      const { winner: decision, error } = await raceDecisions(
        authorize("admin", prepared, inspection), authorize("second", other, rescan));
      assert.equal(sqlErrors.getPrismaRawSqlState(error), "G1302");
      const input = { orderId: id, claim: prepared, reconciliationId: decision.reconciliationId,
        actorUserId: prepared.sourceId, evidence: recording.orderRefundProviderEvidence(inspection.providerResult) };
      if (source === "SELLER") {
        await assert.rejects(recording.recordSellerOrderRefund({ ...input, actorUserId: "admin" }),
          error => sqlErrors.getPrismaRawSqlState(error) === "42501");
      }
      const record = () => source === "SELLER" ? recording.recordSellerOrderRefund(input)
        : recording.recordReconciledBlockedCheckoutOrderRefund(input);
      assert.equal((await record()).action, "recorded");
      assert.equal((await record()).action, "replay");
    }
    assert.deepEqual(await workload(), starting, "pending receipt with a warning is no longer an open claim");
    const after = await state();
    assert.equal(after.reviewNeeded, true);
    assert.ok(after.reviewNote.startsWith(evidence));
    assert.equal(creates, 0);
    const entries = await owner.query(`SELECT "stripeObjectId" AS ref,status FROM public."OrderPaymentEvent"
      WHERE "orderId"=$1 AND "eventType"='REFUND'`, [id]);
    assert.deepEqual(entries.rows, [{ ref: refund.id, status: "pending" }]);
    const outcomes = await app.$queryRaw`SELECT * FROM public.grainline_order_payment_buyer_refund_outcomes(
      'buyer', ARRAY[${id}])`;
    assert.equal(orderPaymentRefundOutcomesFromRows(outcomes).get(id)?.status, "needs_review");
    assert.deepEqual(await app.$queryRaw`SELECT * FROM public.grainline_order_payment_seller_refund_outcomes(
      'maker', ARRAY[${id}])`, outcomes);
    console.log(source, "existing effect recorded once, unresolved warning retained");
  }

  if (duringCreate) return;
  // Run the ordinary finalizer as well, with a full note and a partial approval.
  const id = "casepartial";
  await order(id);
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id,
    "reviewNeeded"=true, "reviewNote"=repeat('x',10000),
    "estimatedDeliveryDate"=now()-interval '1 day' WHERE id=$1`, [id]);
  const [{ opened }] = await app.$queryRaw`SELECT public.grainline_case_open(
    'buyer',${id},'DAMAGED','The piece arrived with a visible crack across the top.') AS opened`;
  const partial = await cases.prepareCaseStaffResolution({ actorUserId: "admin", caseId: opened.caseId,
    resolution: "REFUND_PARTIAL", partialRefundAmountCents: 500, stockRestoreDecision: [] });
  await cases.recordCaseStaffResolutionProvider("admin", partial, {
    primaryRefundId: "re_partial", refundIds: ["re_partial"], refundStatuses: ["pending"],
    transferReversalId: null, transferReversalAmountCents: null,
    requiresManualTransferReconciliation: true, requiresManualFollowUp: true,
  });
  const result = await cases.finalizeCaseStaffResolution("admin", partial);
  await proveCaseNotice(result, "Partial");
  assert.match(await decisionMessage(result), /approved a partial refund.*payment status/);
  assert.equal((await owner.query(`SELECT "reviewNote" FROM public."Order" WHERE id=$1`, [id])).rows[0].reviewNote,
    "x".repeat(10000));
  console.log("Buyer and maker Case threads show approval, preserving the original warning");
}

async function openAmountCase(id, charged, subtotal = 10000) {
  await order(id);
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id,
    "estimatedDeliveryDate"=now()-interval '1 day',"chargedTotalCents"=$2,"itemsSubtotalCents"=$3
    WHERE id=$1`, [id, charged, subtotal]);
  const [{ opened }] = await app.$queryRaw`SELECT public.grainline_case_open(
    'buyer',${id},'DAMAGED','The piece arrived with a visible crack across the top.') AS opened`;
  assert.equal(opened.action, "created");
  return { actorUserId: "admin", caseId: opened.caseId, resolution: "REFUND_FULL",
    partialRefundAmountCents: null, stockRestoreDecision: [] };
}

async function proveCaseAmounts(lifecycle, staffClient) {
  const cases = loadWithStubs("src/lib/caseStaffResolutionAuthority.ts", {
    "@/lib/db": { prisma: app }, "@prisma/client": { Prisma },
  });
  const prepare = cases.prepareCaseStaffResolution;
  const old = await openAmountCase("casedrift", 13999);
  const [beforeClaim] = (await refundInventory()).amountSummary;
  const claim = await prepare(old);
  assert.deepEqual(claim.stockRestorePlan, [{ listingId: "piece", quantity: 1 }]);
  const [pending] = (await refundInventory()).amountSummary;
  assert.equal(Number(pending.active_case_claims), Number(beforeClaim.active_case_claims) + 1);
  assert.equal(Number(pending.conflict_active_claims), Number(beforeClaim.conflict_active_claims) + 1);
  assert.equal((await readStaffOrderDetail("admin", "casedrift", staffClient)).chargedTotalCents, 13999);
  assert.equal(claim.refundAmountCents, 12999);

  await owner.query(lifecycle);
  const allowed = async input => (await app.$queryRaw`SELECT public.grainline_refund_create_allowed(
    ${input.claimId},${input.idempotencyScope}) AS allowed`)[0].allowed;
  assert.equal(await allowed(claim), false);
  const replay = await prepare(old);
  assert.equal(replay.action, "replay");
  assert.equal(replay.claimId, claim.claimId);
  // Run the real scan against an empty provider and then a matching receipt.
  const found = await cases.loadCaseStaffResolutionProviderRecovery(old);
  assert.equal(found.claimId, replay.claimId);
  let creates = 0;
  let visible = false;
  const refund = { object: "refund", id: "re_drift", amount: 12999, status: "pending", currency: "usd",
    created: Math.floor(Date.now() / 1000), payment_intent: claim.paymentIntentId, charge: "ch_casedrift",
    transfer_reversal: null, source_transfer_reversal: null,
    metadata: { grainline_refund_claim_id: claim.claimId, grainline_refund_claim_generation: "1",
      grainline_refund_claim_source: "CASE", grainline_refund_idempotency_scope: claim.idempotencyScope,
      grainline_refund_component: "platform" } };
  const resolver = loadWithStubs("src/lib/caseRefundProviderReconciliation.ts", {
    "node:crypto": crypto, "./refundProviderScan.ts": scan, "./marketplaceRefunds.ts": marketplace,
    "./stripeRefundProviderErrors.ts": providerErrors, "@/lib/db": { prisma: app },
    "@/lib/stripe": { stripe: { refunds: {
      list: async () => ({ data: visible ? [refund] : [], has_more: false }), retrieve: async () => refund,
    } } },
  });
  const check = input => resolver.resolveCaseRefundProviderOutcome("admin", input, {
    existingOnly: true, createRefund: () => { creates++; throw Error("unexpected create"); },
  });
  assert.equal(await check(found), null);
  visible = true;
  const { providerResult } = await check(found);
  assert.equal(creates, 0);
  await cases.recordCaseStaffResolutionProvider("admin", found, {
    ...providerResult, ...providerResult.accountingEvidence,
  });
  const finish = () => cases.finalizeCaseStaffResolution("admin", found);
  await assert.rejects(finish(), error => sqlErrors.getPrismaRawSqlState(error) === "G1303");
  const { rows: heldCase } = await owner.query(`SELECT c."resolvedAt",c.resolution,
    EXISTS(SELECT FROM public."CaseMessage" WHERE id='case_resolution_message_'||$2) AS announced
    FROM public."Case" c WHERE c.id=$1`, [old.caseId, found.claimId]);
  assert.deepEqual(heldCase, [{ resolvedAt: null, resolution: null, announced: false }]);
  const recorded = await cases.loadCaseStaffResolutionProviderRecovery(old);
  assert.equal(recorded.status, "PROVIDER_RECORDED");
  assert.equal(recorded.claimId, found.claimId);
  const [held] = (await refundInventory()).amountSummary;
  assert.equal(Number(held.case_recorded_unfinished), Number(pending.case_recorded_unfinished) + 1);
  const detail = await readStaffOrderDetail("admin", "casedrift", staffClient);
  assert.equal(detail.sellerRefundId, refund.id);
  assert.equal(detail.sellerRefundAmountCents, 12999);
  // Only the fixture owner can simulate correction after independent reconciliation.
  await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=12999 WHERE id='casedrift'`);
  const stock = async () => (await owner.query(`SELECT "stockQuantity" FROM public."Listing" WHERE id='piece'`)).rows[0].stockQuantity;
  const original = await stock();
  assert.equal((await finish()).status, "FINALIZED");
  assert.equal((await finish()).action, "replay");
  assert.equal(await stock(), original, "pre-upgrade plan cannot add stock with no purchase type");
  const [finalized] = (await refundInventory()).amountSummary;
  assert.equal(finalized.case_recorded_unfinished, pending.case_recorded_unfinished);

  const postage = await openAmountCase("postagehold", 12999);
  await owner.query(`UPDATE public."Order" SET "stripeTransferId"='tr_postage',
    "labelStatus"='VOIDED',"labelClawbackGeneration"=1 WHERE id='postagehold'`);
  const postageHeld = error => sqlErrors.getPrismaRawSqlState(error) === "G1304";
  await assert.rejects(prepare(postage), postageHeld);
  await assert.rejects(prepare({ ...postage, resolution: "REFUND_PARTIAL", partialRefundAmountCents: 500 }), postageHeld);
  assert.equal((await prepare({ ...postage, resolution: "DISMISSED" })).status, "LOCAL_READY");
  await order("sellerpostage");
  await owner.query(`UPDATE public."Order" SET "stripeTransferId"='tr_sellerpostage',
    "stripePaymentIntentId"='pi_sellerpostage',"labelStatus"='VOIDED',
    "labelClawbackReversalId"='trr_postage' WHERE id='sellerpostage'`);
  const [sellerHold] = await app.$queryRaw`SELECT public.grainline_seller_refund_preflight('maker','sellerpostage') AS decision,
    public.grainline_seller_refund_claim('maker','sellerpostage') AS claim`;
  assert.deepEqual(sellerHold, { decision: "LABEL_BLOCKED", claim: null });
  const beforeDismissals = await workload();
  for (const [id, charged, subtotal] of [["casehigher", 13999], ["caselower", 11999],
    ["casezero", 0], ["casenosub", null, 0]]) {
    const input = await openAmountCase(id, charged, subtotal);
    const held = error => sqlErrors.getPrismaRawSqlState(error) === "G1303";
    await assert.rejects(prepare(input), held);
    await assert.rejects(prepare({ ...input, resolution: "REFUND_PARTIAL", partialRefundAmountCents: 500 }), held);
    const { rows } = await owner.query(`SELECT "sellerRefundId","sellerRefundLockedAt","caseResolutionClaimId"
      FROM public."Order" WHERE id=$1`, [id]);
    assert.deepEqual(rows, [{ sellerRefundId: null, sellerRefundLockedAt: null, caseResolutionClaimId: null }]);
    assert.equal((await prepare({ ...input, resolution: "DISMISSED" })).status, "LOCAL_READY");
  }
  assert.deepEqual(await workload(), beforeDismissals, "a pending dismissal is not refund work");
  const legacy = await prepare(await openAmountCase("caselegacytotal", null));
  assert.equal(legacy.refundAmountCents, 12999);
  assert.equal(await allowed(legacy), true);
  const fresh = { ...legacy, action: "prepared" };
  assert.equal(await check(fresh), null);
  // This valid claim is eligible to retry, but an inspection cannot create.
  visible = false;
  const clean = await cases.loadCaseStaffResolutionProviderRecovery({ actorUserId: "admin",
    caseId: legacy.caseId, resolution: "REFUND_FULL", partialRefundAmountCents: null });
  assert.equal(await check(clean), null);
  assert.equal(creates, 0);
  const part = await prepare({ ...await openAmountCase("caseparttotal", 12999),
    resolution: "REFUND_PARTIAL", partialRefundAmountCents: 500 });
  assert.equal(await allowed(part), true);
  await owner.query(`UPDATE public."Order" SET "stripeTransferId"='tr_oldclaim',
    "labelClawbackGeneration"=1 WHERE id='caseparttotal'`);
  assert.equal(await allowed(part), false);
  await owner.query(`UPDATE public."Order" SET "stripeTransferId"=NULL,
    "labelClawbackGeneration"=0 WHERE id='caseparttotal'`);
  assert.equal(await allowed(part), true);
  console.log("PG17 prior postage holds seller and Case refunds including pre-existing claim creation");
  assert.equal((await workload()).cases, beforeDismissals.cases + 2, "include full and partial claims");
  await owner.query(`UPDATE public."Order" SET "chargedTotalCents"=13999 WHERE id='caseparttotal'`);
  assert.equal(await allowed(part), false);
  for (const kind of ["MADE_TO_ORDER", "IN_STOCK"]) {
    const id = kind === "IN_STOCK" ? "casestock" : "casemade";
    const draft = await openAmountCase(id, 12999);
    await owner.query(`UPDATE public."OrderItem" SET "listingSnapshot"=jsonb_build_object('listingType',$2::text)
      WHERE "orderId"=$1`, [id, kind]);
    if (kind === "MADE_TO_ORDER") {
      await assert.rejects(prepare({ ...draft, resolution: "REFUND_PARTIAL", partialRefundAmountCents: 500,
        stockRestoreDecision: [{ listingId: "piece", quantity: 1 }] }), e => sqlErrors.getPrismaRawSqlState(e) === "23514");
    }
    const expected = kind === "IN_STOCK" ? [{ listingId: "piece", quantity: 1 }] : [];
    assert.deepEqual((await prepare(draft)).stockRestorePlan, expected);
    assert.deepEqual((await prepare(draft)).stockRestorePlan, expected);
  }
  console.log("Case amount checks passed for new claims, replay, discovery, dismissal and pre-create changes");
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
  const snapshot = async () => (await owner.query(`SELECT currency, "sellerRefundId","sellerRefundAmountCents",
    "paymentRefundBlocked","fulfillmentStatus","refundClaimId", "paidAt", "itemsSubtotalCents",
    "shippingAmountCents", "taxAmountCents", "giftWrappingPriceCents", id FROM public."Order" WHERE id='later'`)).rows[0];
  const before = await snapshot();
  assert.equal(before.refundClaimId, null);
  assert.equal(workshopPayment(before, await read()).paymentState, "FULLY_REFUNDED");
  const { claimGeneration: gen } = await reserve(event);
  await proveCaseAmounts(lifecycle, staffClient);
  // Refund failure can arrive before charge.refunded. Never create a payment
  // entry or a refund amount from that signal, even if the note is full.
  const early = "early";
  await order(early);
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_early',
    "reviewNote"=repeat('x',10000) WHERE id='early'`);
  const decision = async () => (await app.$queryRaw`SELECT public.grainline_seller_refund_preflight(
    'maker','early') AS value`)[0].value;
  assert.equal(await decision(), "READY");
  const first = { ...event, id: "evt_earlyfailure", data: { object: { ...refund,
    id: "re_earlya", payment_intent: "pi_early", charge: "ch_early" } } };
  const lease = await reserve(first);
  const race = await raceDecisions(
    tx => observeSignedRefund(tx, first, lease.claimGeneration),
    tx => tx.$queryRaw`SELECT public.grainline_order_seller_fulfillment_transition(
      'maker','early','shipped','Other','TestOnly12345') AS result`,
  );
  if (race.error) throw race.error;
  assert.deepEqual(race.result[0].result, { outcome: "conflict", reason: "refunded" });
  await finish(first, lease.claimGeneration);
  const outcomes = async () => {
    const buyer = await app.$queryRaw`SELECT * FROM public.grainline_order_payment_buyer_refund_outcomes('buyer',ARRAY['early'])`;
    const seller = await app.$queryRaw`SELECT * FROM public.grainline_order_payment_seller_refund_outcomes('maker',ARRAY['early'])`;
    assert.deepEqual(buyer, seller);
    return orderPaymentRefundOutcomesFromRows(buyer).get(early);
  };
  const firstRead = await outcomes();
  const preflight = await decision();
  const [{ claim }] = await app.$queryRaw`SELECT public.grainline_seller_refund_claim('maker','early') AS claim`;
  console.log("Before charge event", firstRead?.status, preflight, claim?.action);
  assert.equal(firstRead?.status, "needs_review");
  assert.equal(firstRead.amountCents, null);
  assert.equal(refundPausesHandoff("REFUND_PROCESSING", firstRead.amountCents, 12999, "PENDING", firstRead.status), true);
  assert.equal(await ship(early), "refunded");
  assert.deepEqual(await claimLabel(early), { outcome: "conflict", reason: "refunded" });
  // A normal update that precedes its matching partial charge is a temporary
  // handoff hold. A contradictory failure, even on the same ID, is not.
  const match = "matchpartial";
  await order(match);
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_matchpartial' WHERE id='matchpartial'`);
  const update = { ...event, id: "evt_matchpartialnotice", type: "refund.updated", data: { object: {
    ...refund, id: "re_matchpartiala", payment_intent: "pi_matchpartial", charge: "ch_matchpartial",
    status: "succeeded", amount: 500,
  } } };
  const receipt = await reserve(update);
  await observeSignedRefund(app, update, receipt.claimGeneration);
  await finish(update, receipt.claimGeneration);
  assert.equal(await ship(match), "refunded");
  await observe(match, "a", now + 1, 500, 500);
  assert.equal(await ship(match), "changed");

  // Pickup and receipt use the same gate. A late notice must never turn a
  // completed pickup back into an open handoff or alter the payout predicate.
  const receive = async id => (await app.$queryRaw`SELECT public.grainline_order_buyer_receipt_confirm(
    'buyer', ${id}::text) AS result`)[0].result;
  for (const id of ["awaitingpickup", "readypickup", "donepickup"]) {
    await order(id);
    await owner.query(`UPDATE public."Order" SET "fulfillmentMethod"='PICKUP', "shippingAmountCents"=0,
      "chargedTotalCents"=12000, "shippoRateObjectId"='pickup',"quotedShippingAmountCents"=0,
      "stripePaymentIntentId"='pi_'||id WHERE id=$1`,[id]);
    if (id !== "awaitingpickup") assert.equal(await pickup(id), "changed");
    if (id === "donepickup") assert.equal((await receive(id)).outcome, "changed");
    const signal = { ...first, id: "evt_" + id, data: { object: {
      ...refund, amount: 12000, id: "re_" + id, payment_intent: "pi_" + id, charge: "ch_" + id,
    } } };
    const held = await reserve(signal);
    await observeSignedRefund(app, signal, held.claimGeneration);
    await finish(signal, held.claimGeneration);
    if (id === "awaitingpickup") assert.equal(await pickup(id), "refunded");
    if (id === "readypickup") assert.equal((await receive(id)).reason, "refunded");
    if (id === "donepickup") {
      const { rows } = await owner.query(`SELECT "fulfillmentStatus" AS status,
        public.grainline_order_refund_blocks_fulfillment(id,"sellerRefundId","sellerRefundLockedAt",
          "paymentRefundBlocked","sellerRefundAmountCents","chargedTotalCents") AS blocked
        FROM public."Order" WHERE id=$1`, [id]);
      assert.deepEqual(rows, [{status:"PICKED_UP",blocked:false}]);
    }
  }
  // Put both real outcomes in the five-row overview together. Only the
  // fixture owner changes their sort keys. Pages use the runtime login.
  const history = buyerPages(app);
  const shiftHistory = days => owner.query(
    `UPDATE public."Order" SET "createdAt"="createdAt" + $1::integer * interval '1 day' WHERE id=ANY($2::text[])`,
    [days, [match, "donepickup"]],
  );
  await shiftHistory(30);
  try {
    for (const path of ["src/app/account/page.tsx", "src/app/account/orders/page.tsx", "src/app/dashboard/orders/page.tsx"]) {
      const html = await history.render("buyer", path);
      const rows = html.split("Recent orders").at(-1).split(/<li\b/);
      const card = id => rows.find(part => part.includes("/dashboard/orders/" + id));
      const pickupRow = card("donepickup");
      const shippedRow = card(match);
      assert.match(pickupRow, /Picked up/, path);
      assert.match(pickupRow, /Refund needs review/, path);
      assert.doesNotMatch(pickupRow, /Partially refunded|Fully refunded|Ready for pickup/, path);
      assert.match(shippedRow, /Shipped/, path);
      assert.match(shippedRow, /Partially refunded/, path);
      assert.doesNotMatch(shippedRow, /Refund needs review/, path);
    }
  } finally {
    await shiftHistory(-30);
  }
  console.log("Verified buyer shipment and pickup history alongside separate refund outcomes");
  console.log("Verified notice-first race, shipping, partial release, pickup, receipt and completed predicate");
  assert.equal(firstRead.currency, "usd");
  assert.equal(preflight, "AMBIGUOUS");
  assert.equal(claim, null);
  assert.deepEqual(await app.$queryRaw`SELECT * FROM public.grainline_order_payment_buyer_refund_outcomes('maker',ARRAY['early'])`, []);
  assert.deepEqual(await app.$queryRaw`SELECT * FROM public.grainline_order_payment_seller_refund_outcomes('buyer',ARRAY['early'])`, []);
  const detail = await readStaffOrderDetail("admin", early, staffClient);
  assert.equal(detail.reviewVersion, null);
  assert.match(detail.reviewReason, /refund update/);
  assert.equal(detail.reviewNote.length, 10000);
  assert.equal(detail.sellerRefundAmountCents, null);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM public."OrderPaymentEvent" WHERE "orderId"='early'`)).rows[0].n,0);
  await observe(early, "a", now + 1, 12999, 12999);
  assert.equal((await outcomes()).status, "needs_review");
  assert.equal((await readStaffOrderDetail("admin", early, staffClient)).reviewVersion, null);
  assert.equal(await ship(early), "refunded");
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
  assert.equal(workshopPayment(before, pending).onHold, true);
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
  assert.match(held.reviewReason, /refund update/);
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
async function workload() {
  const { readRefundWorkload } = loadWithStubs("src/lib/adminRefundWorkload.ts", {
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => staffClient },
  });
  const report = await readRefundWorkload("admin");
  assert.equal(report.state, "available");
  const { orders, blocked, cases, makers, other, outsideQueue, recordedCases } = report;
  return { orders, blocked, cases, makers, other, outsideQueue, recordedCases };
}

async function proveRefundWorkloadAccess() {
  const sqlDraft = readFileSync("docs/rls-drafts/admin-refund-workload.sql", "utf8");
  await owner.query(sqlDraft);
  const [permissions] = (await staff.query(`SELECT
    has_function_privilege('grainline_staff_read_runtime', p.oid, 'EXECUTE') AS staff,
    has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE') AS app,
    p.prosecdef AS definer, p.provolatile AS volatility, p.proconfig AS settings,
    EXISTS(SELECT FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_grant
    FROM pg_proc p WHERE p.oid = 'public.grainline_staff_refund_workload(text)'::regprocedure`)).rows;
  assert.deepEqual(permissions, { staff: true, app: false, definer: true, volatility: "s",
    settings: ["search_path=pg_catalog"], public_grant: false });
  process.env.ADMIN_REFUND_WORKLOAD_ENABLED = "true";
  const sql = "SELECT * FROM public.grainline_staff_refund_workload($1)";
  await assert.rejects(app.$queryRaw`SELECT * FROM public.grainline_staff_refund_workload('admin')`,
    error => sqlErrors.getPrismaRawSqlState(error) === "42501");
  await assert.rejects(owner.query(sql, ["admin"]), { code: "42501" });
  await owner.query(`INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"deletedAt","createdAt","updatedAt")
    SELECT k,k,k||'@example.test','Test',r::public."Role",k='suspended',
      CASE WHEN k='removed' THEN now() END,now(),now()
    FROM (VALUES ('employee','EMPLOYEE'),('suspended','ADMIN'),('removed','ADMIN')) AS v(k,r)`);
  for (const actor of [null, "buyer", "employee", "suspended", "removed", "unknown", " admin"]) {
    await assert.rejects(staff.query(sql, [actor]), { code: "42501" });
  }
  for (const table of ["Order", "CaseResolutionClaim"]) {
    await assert.rejects(staff.query(`SELECT id FROM public."${table}" LIMIT 0`), { code: "42501" });
  }
  assert.deepEqual(await workload(), { orders: 0, blocked: 0, cases: 0, makers: 0, other: 0,
    outsideQueue: 0, recordedCases: 0 });
  console.log("Refund workload: isolated staff access and empty result checked");
}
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
  await owner.query(`INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
    VALUES ('second','second','second@example.test','Second','ADMIN',false,now(),now())`);
  // The existing hourly health alarms are thresholded and may overlap.
  // They are not a count of orders that still have refund work.
  const alarms = () => app.$queryRaw`SELECT ambiguous_refund_count, stale_refund_claim_count
    FROM public.grainline_order_ops_health_summary()`;
  const staffUrl = new URL(url);
  staffUrl.username = "grainline_staff_read_runtime";
  staffUrl.password = randomUUID();
  await owner.query("ALTER ROLE grainline_staff_read_runtime PASSWORD '" + staffUrl.password + "'");
  staff = new pg.Client({ connectionString: staffUrl.href });
  await staff.connect();
  await assert.rejects(staff.query('SELECT 1 FROM public."OrderPaymentEvent" LIMIT 1'),
    error => error.code === "42501");
  await assert.rejects(app.$queryRaw`SELECT 1 FROM public."OrderPaymentEvent" LIMIT 1`,
    error => sqlErrors.getPrismaRawSqlState(error) === "42501");
  staffClient = new PrismaClient({ adapter: new PrismaPg({ connectionString: staffUrl.href }) });
  await proveRefundWorkloadAccess();
  await proveHistoricalInventory();
  await provePaidSessions();
  assert.equal((await workload()).orders, 1);
  await proveOrderAmounts(false);
  const [baseline] = (await refundInventory()).amountSummary;
  for (const [key, expected] of Object.entries({
    paid_orders: 3, amount_conflicts: 2, conflict_active_claims: 2, matching_totals: 1,
    active_seller_claims: 2, active_blocked_claims: 1, outstanding_blocked: 1, missing_review_marker: 1,
  })) assert.equal(Number(baseline[key]), expected, key);
  console.log("Inventory separates conflicts, missing review markers and unmatched partial refunds.");
  assert.deepEqual(await alarms(), [{ ambiguous_refund_count: 0n, stale_refund_claim_count: 0n }]);
  console.log("Refund baseline: three paid orders have claims but neither hourly alarm fired.");
  const fresh = await workload();
  assert.equal(fresh.orders, 3);
  assert.equal(fresh.makers, 2);
  assert.equal(fresh.blocked, 1);
  assert.ok(fresh.outsideQueue >= 1);
  console.log("Refund workload: two maker orders, one blocked checkout, no duplicate after later updates");
  await proveConcurrentReconciliation(false);
  await order("reviewstale");
  await proveExternalReviewNotes(false);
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
  await proveExternalReviewNotes(true);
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
  // The second receipt is an older individual refund, and the first has
  // only a cumulative charge amount. Neither implies a second full refund.
  const { staffOrderPaymentTimeline } = loadWithStubs("src/lib/orderPaymentEventReadAuthority.ts", {
    "@/lib/db": { prisma: app }, "@/lib/orderPaymentEventReadState": paymentState,
  });
  const view = await staffPaymentView({
    order: await readStaffOrderDetail("admin", "known", staffClient),
    events: await staffOrderPaymentTimeline("admin", "known"),
  });
  assert.match(view, /Recorded checkout total \$129\.99/);
  assert.match(view, /Refunded on charge at event time \$129\.99/);
  assert.match(view, /Individual refund \$4\.00/);
  assert.doesNotMatch(view, /Seller refund|External Stripe refund|\$133\.99/);
  console.log("Staff payment evidence distinguished a charge snapshot from a delayed individual refund");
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
  await assertBuyerReceipt("individual", /Fully refunded/);
  await assertBuyerReceipt("normal", /Refund processing/);
  await assertBuyerReceipt("partial", /Partially refunded/);
  const group = await receipts.render("buyer", ["cs_individual", "cs_normal", "cs_partial"], 12999);
  assert.match(group, /Original charges[\s\S]*cents-38997/);
  for (const label of ["Partially refunded", "Fully refunded", "Refund processing"]) {
    assert.equal(group.split(label).length, 2);
  }
  assert.deepEqual(await receipts.read("maker", ["cs_individual", "cs_normal", "cs_partial"]), []);
  // All three orders exist under the same buyer and have identical prices.
  // A bad primary or an impossible group span must preserve just its own
  // charge and refund, regardless of the order of the URL handles.
  for (const missingHold of [true, false]) {
    const retrieved = [];
    const middle = Math.floor(Date.now() / 1000) - 1200;
    const conflicting = receiptPage(app, async id => {
      retrieved.push(id);
      return {
        id, mode: "payment", livemode: false, ui_mode: "embedded",
        status: "complete", payment_status: "paid", currency: "usd", amount_total: 12999,
        created: middle + (id === "cs_individual" ? 0 : id === "cs_normal" ? -960 : 901),
        metadata: {
          buyerId: "buyer", checkoutGroupId: "group", cartId: "cart",
          sellerId: "seller_" + id, multiSellerCheckout: "true", cartSellerCount: "3",
          checkoutReservationId: missingHold && id === "cs_individual" ? undefined : "hold_" + id,
        },
      };
    });
    const html = await conflicting.render("buyer", ["cs_individual", "cs_partial", "cs_normal"]);
    assert.equal(retrieved.length, missingHold ? 1 : 3);
    assert.match(html, /1 payment confirmed/);
    assert.match(html, /Fully refunded/);
    assert.match(html, /cents-12999/);
    assert.match(html, /don’t pay again/);
    assert.match(html, /href="\/account\/orders"/);
    assert.doesNotMatch(html, /Refund processing|Partially refunded|orders\/normal|orders\/partial|cents-38997|href="\/cart"/);
  }
  console.log("PG17 receipt grouping kept only the verified charge and its refund with incomplete or conflicting cart evidence");
  // Even with a local order, a still-unconfirmed payment must never
  // contribute its charge or displace a paid sibling's refund status.
  const pending = await receipts.render("buyer", ["cs_individual", "cs_normal", "cs_partial"],
    12999, { primaryPending: true });
  assert.match(pending, /2 payments confirmed/);
  assert.match(pending, /One payment is unconfirmed/);
  assert.match(pending, /cents-25998/);
  assert.match(pending, /Refund processing/);
  assert.match(pending, /Partially refunded/);
  assert.doesNotMatch(pending, /Fully refunded|orders\/individual|cents-38997|href="\/cart"/);
  console.log("PG17 buyer receipts kept two paid orders and their refund notices during a pending final payment");
  for (const primaryStatus of ["open", "expired"]) {
    const original = await receipts.render("buyer", ["cs_individual", "cs_normal", "cs_partial"],
      12999, { primaryStatus, directShops: 3 });
    assert.match(original, primaryStatus === "open" ? /still open/ : /has expired/);
    assert.match(original, /cents-25998/);
    assert.match(original, /Refund processing/);
    assert.match(original, /Partially refunded/);
    assert.doesNotMatch(original, /Fully refunded|orders\/individual|cents-38997|href="\/cart"|Thanks for buying/);
  }
  console.log("PG17 original cart status excluded open and expired charges and preserved earlier paid orders");
  // Provider redirect with only one ID. Exercise both projections
  // through the restricted runtime login. Track only the rows we add.
  const receiptHolds = await owner.query(`INSERT INTO public."CheckoutStockReservation"
      (id,"checkoutLockKey","payloadHash","checkoutGroupId","buyerId","sellerId","stripeSessionId",
       status,"reservedItems","expiresAt","createdAt","updatedAt")
    SELECT 'hold_'||id,'checkout:'||id,repeat('7',32),grp,actor,'shop',id,state,
      '[{"listingId":"piece","sellerId":"shop","quantity":1}]',now()+interval '30 minutes',stamp,now()
    FROM (VALUES
      ('cs_individual','group','buyer','COMPLETED',now()),
      ('cs_normal','group','buyer','COMPLETED',now()),
      ('cs_partial','group','buyer','COMPLETED',now()),
      ('cs_foreign','group','maker','COMPLETED',now()),
      ('cs_different','other','buyer','COMPLETED',now()),
      ('cs_old','group','buyer','COMPLETED',now()-interval '3 hours'),
      ('cs_open','group','buyer','SESSION_CREATED',now())
    ) AS fixtures(id,grp,actor,state,stamp) RETURNING id`);
  try {
    for (const primaryPending of [false, true]) {
      const retrieved = [];
      const html = await receipts.render("buyer", ["cs_individual"], 12999,
        { primaryPending, directShops: 3, retrieved });
      assert.deepEqual(retrieved.sort(), ["cs_individual", "cs_normal", "cs_partial"]);
      assert.match(html, primaryPending ? /cents-25998/ : /cents-38997/);
      assert.equal(html.includes("Fully refunded"), !primaryPending);
      assert.match(html, /Refund processing/);
      assert.match(html, /Partially refunded/);
      assert.doesNotMatch(html, /href="\/cart"|cs_normal|cs_partial/);
    }
  } finally {
    await owner.query(`DELETE FROM public."CheckoutStockReservation" WHERE id = ANY($1::text[])`,
      [receiptHolds.rows.map(row => row.id)]);
  }
  console.log("PG17 direct receipt recovered only current buyer and group completed sessions within two hours");
  const sessions = ["cs_partial", "cs_missing", "cs_normal", "cs_individual"];
  const sparse = await receipts.read("buyer", sessions);
  assert.equal(sparse.length, 3);
  assert.deepEqual(sparse.map(row => sessions[row.paymentIndex]), sparse.map(row => "cs_" + row.id));
  const incomplete = await receipts.render("buyer", sessions, 12999);
  assert.match(incomplete, /1 receipt is unavailable right now/);
  assert.match(incomplete, /cents-38997/);
  assert.doesNotMatch(incomplete, /href="\/cart"|cs_missing/);
  const fullGroup = Array.from({ length: 20 }, (_, i) => "cs_receipt" + i);
  for (const session of fullGroup) await order(session.slice(3));
  const twenty = await receipts.render("buyer", fullGroup, 12999);
  assert.match(twenty, /20 payments confirmed/);
  assert.match(twenty, /cents-259980/);
  assert.equal(twenty.match(/href="\/dashboard\/orders\/receipt[0-9]+"/g)?.length, 20);
  console.log("PG17 buyer receipts distinguished full, partial and unconfirmed refunds after late events and rendered 20 orders");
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
  await proveMatchDecision(staff, staffClient);
  await proveOrderAmounts(true);
  await proveConcurrentReconciliation(true);
  await proveInterruptedInspection(staff, staffClient);
  for (const scenario of ["restart", "mixedpage", "debit", "contradiction"]) {
    await proveRestartWithRefundHistory(staff, staffClient, scenario);
  }
  await proveClaimRecovery(false);
  await proveClaimRecovery(true);
  const [end] = (await refundInventory()).amountSummary;
  assert.ok(Number(end.missing_total) > 0 && Number(end.missing_subtotal) > 0);
  console.log("Inventory includes legacy payments and unfinished Case recordings.");
  await permissions();
  await proveParticipantHistory();
  console.log("Matched audit and ledger, replay, timestamp ties, forward updates and separate runtime grants");
} finally {
  await Promise.allSettled([app.$disconnect(), owner.end(), staff?.end(), staffClient?.$disconnect()]);
}
