import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const NAME = "grainline_order_seller_list_group";
// Historical CI stages move these migrations aside. Test the same SQL there.
const previousPath = "prisma/migrations/20261212020000_correct_seller_refund_queue/migration.sql";
const previous = readFileSync(existsSync(previousPath) || !process.env.RUNNER_TEMP
  ? previousPath : `${process.env.RUNNER_TEMP}/seller-refund-queue/migration.sql`, "utf8");
const current = readFileSync(process.env.EXTERNAL_REFUND_QUEUE_MIGRATION_PATH
  || "prisma/migrations/20261226010000_accept_external_refunds_in_seller_queue/migration.sql", "utf8");

async function createDatabase() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE grainline_app_runtime LOGIN NOINHERIT;
    CREATE TABLE public."Order" (
      id text PRIMARY KEY, "fulfillmentStatus" text, "sellerRefundAmountCents" integer,
      "itemsSubtotalCents" integer, "shippingAmountCents" integer,
      "giftWrappingPriceCents" integer, "taxAmountCents" integer
    );
    CREATE TABLE public."OrderPaymentEvent" (
      id text PRIMARY KEY, "orderId" text, "stripeObjectId" text, "eventType" text,
      status text, "amountCents" integer, "createdAt" timestamp
    );`);
  const body = previous.split(`$${NAME}$`)[1];
  await db.exec(`CREATE FUNCTION public.${NAME}(p_order_id text) RETURNS text
    LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = pg_catalog
    AS $${NAME}$${body}$${NAME}$;
    REVOKE ALL ON FUNCTION public.${NAME}(text) FROM PUBLIC;`);
  return db;
}

async function group(db, refundedCents, events, fulfillment = "PENDING") {
  await db.exec('TRUNCATE public."Order", public."OrderPaymentEvent"');
  await db.query(`INSERT INTO public."Order" VALUES ('order', $1, $2, 800, 100, 50, 50)`,
    [fulfillment, refundedCents]);
  for (const [index, [object, status, amount]] of events.entries()) {
    await db.query(`INSERT INTO public."OrderPaymentEvent"
      VALUES ($1, 'order', $2, 'REFUND', $3, $4, $5)`,
    [`event-${index}`, object, status, amount, new Date(Date.UTC(2026, 11, 25, 0, index))]);
  }
  return (await db.query(`SELECT public.${NAME}('order') AS value`)).rows[0].value;
}

test("fully refunded orders leave To Ship when the refund was made in Stripe", async () => {
  const db = await createDatabase();
  try {
    const dashboard = [["external:evt_1", "refunded", 1000]];
    const webhookFirst = [["external:evt_1", "refunded", 1000], ["re_1", "succeeded", 1000]];
    // The installed predecessor is the defect this migration corrects.
    assert.equal(await group(db, 1000, dashboard), "TO_SHIP");
    assert.equal(await group(db, 1000, webhookFirst), "TO_SHIP");

    await db.exec(current);
    assert.equal(await group(db, 1000, dashboard), "DONE");
    assert.equal(await group(db, 1000, webhookFirst), "DONE");
    assert.equal(await group(db, 1000, [["re_1", "succeeded", 1000]]), "DONE");
    assert.equal(await group(db, 1000, []), "DONE");
    assert.equal(await group(db, null, [["re_1", "succeeded", 400], ["re_2", "succeeded", 600]]), "DONE");
  } finally {
    await db.close();
  }
});

test("orders that still need shipping are never hidden", async () => {
  const db = await createDatabase();
  try {
    await db.exec(current);
    assert.equal(await group(db, null, []), "TO_SHIP");
    assert.equal(await group(db, 400, [["external:evt_1", "refunded", 400]]), "TO_SHIP");
    // Running totals of 400 then 700 mean 700 was refunded, not 1100.
    assert.equal(await group(db, null, [
      ["external:evt_1", "refunded", 400], ["external:evt_2", "refunded", 700],
    ]), "TO_SHIP");
    assert.equal(await group(db, null, [
      ["external:evt_1", "refunded", 700], ["re_1", "succeeded", 700],
    ]), "TO_SHIP");
    assert.equal(await group(db, 1000, [["re_1", "pending", 1000]]), "TO_SHIP");
    assert.equal(await group(db, 1000, [["re_1", null, 1000]]), "TO_SHIP");
    assert.equal(await group(db, null, [["re_1", "failed", 1000]]), "TO_SHIP");
    assert.equal(await group(db, 400, [["external:evt_1", "refunded", 400]], "SHIPPED"), "SENT");
  } finally {
    await db.close();
  }
});

test("the migration refuses an unexpected predecessor and keeps the helper private", async () => {
  const db = await createDatabase();
  try {
    await db.exec(`GRANT EXECUTE ON FUNCTION public.${NAME}(text) TO grainline_app_runtime`);
    await assert.rejects(db.exec(current), /Unexpected seller queue predecessor or privileges/);
    await db.exec("ROLLBACK");
    await db.exec(`REVOKE EXECUTE ON FUNCTION public.${NAME}(text) FROM grainline_app_runtime`);
    await db.exec(current);
    await assert.rejects(db.exec(current), /Unexpected seller queue predecessor or privileges/);
  } finally {
    await db.close();
  }
});
