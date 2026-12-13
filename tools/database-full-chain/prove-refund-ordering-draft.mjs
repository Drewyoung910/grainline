// PostgreSQL 17 only, after applying the chain to a marked, empty test DB.
// No network provider. The owner seeds and inspects. A separate runtime login
// executes the unchanged application wrapper under the database permissions.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { applySignedRefundWebhook } from "../../src/lib/orderPaymentSignedWebhook.ts";
import { isFullRefundOnHold, orderPaymentPresentationState } from "../../src/lib/orderPaymentPresentation.ts";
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
  await owner.query("COMMIT");
}

async function prepare(id, suffix, seconds, total, individual = null) {
  const eventId = "evt_" + id + suffix;
  const chargeId = "ch_" + id;
  await owner.query(`INSERT INTO public."StripeWebhookEvent"
    (id,type,"sourceObjectId","claimGeneration","processingStartedAt","createdAt","updatedAt")
    VALUES ($1,'charge.refunded',$2,1,now(),now(),now())`, [eventId, chargeId]);
  const input = {
    eventId, chargeId, claimGeneration: 1n, eventCreatedSeconds: seconds,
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
  const id = input.chargeId.slice(3);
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
  await reordered("old", false);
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
  assert.equal((await summary("race")).cents, 12999);
  assert.equal(await ship("race"), "refunded");
  await order("tie");
  await observe("tie", "a", now, 500);
  assert.equal(await observe("tie", "b", now, 12999), true);
  const larger = await summary("tie");
  assert.equal(larger.cents, 12999);
  assert.equal(await observe("tie", "c", now, 500), false);
  assert.deepEqual(await summary("tie"), larger);
  assert.equal(await observe("tie", "d", now + 5, 700), true);
  assert.equal((await summary("tie")).cents, 700);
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
  await order("partial");
  await observe("partial", "a", now, 500, 500);
  assert.equal(await ship("partial"), "changed");
  await order("normal");
  await observe("normal", "a", now, 500);
  await observe("normal", "b", now + 1, 12999, 12499);
  assert.equal((await summary("normal")).cents, 12999);
  assert.equal((await summary("normal")).ref, "re_normalb");
  await assert.rejects(owner.query(draft), /Unexpected refund authority or privileges/);
  await owner.query("ROLLBACK");
  await permissions();
  console.log("Matched audit and ledger, replay, timestamp ties, forward updates and separate runtime grants");
} finally {
  await Promise.allSettled([app.$disconnect(), owner.end()]);
}
