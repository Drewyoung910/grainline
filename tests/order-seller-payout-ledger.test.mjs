import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrationPath =
  process.env.ORDER_SELLER_PAYOUT_LEDGER_MIGRATION_PATH?.trim()
  || "prisma/migrations/20261202010000_prepare_order_seller_payout_ledger/migration.sql";
const migration = readFileSync(migrationPath, "utf8");
const schema = readFileSync("prisma/schema.prisma", "utf8");
const authority = readFileSync("src/lib/orderSellerPayoutAuthority.ts", "utf8");
const provisioning = readFileSync("scripts/provision-runtime-db-role.sql", "utf8");

test("payout preparation is provider-free private state with fixed operations", () => {
  for (const model of ["OrderSellerPayout", "OrderSellerPayoutAttempt"]) {
    assert.match(schema, new RegExp(`model ${model} \\{`));
    assert.match(
      migration,
      new RegExp(`ALTER TABLE public\\."${model}" FORCE ROW LEVEL SECURITY`),
    );
    assert.match(
      migration,
      new RegExp(`REVOKE ALL ON TABLE[\\s\\S]*public\\."${model}"`),
    );
  }
  assert.doesNotMatch(migration, /CREATE POLICY/u);
  assert.match(migration, /AFTER UPDATE OF "fulfillmentStatus"/u);
  assert.match(migration, /OLD\."fulfillmentStatus"::text = 'SHIPPED'/u);
  assert.match(migration, /OLD\."fulfillmentStatus"::text = 'READY_FOR_PICKUP'/u);
  assert.match(migration, /older\.status <> 'PAID'/u);
  assert.match(migration, /interval '30 minutes'/u);
  assert.match(
    migration,
    /has_function_privilege\('public', expected::oid, 'EXECUTE'\)/u,
  );
  assert.match(
    migration,
    /trigger\.tgname = 'OrderSellerPayout_eligibility_project'[\s\S]*trigger\.tgenabled = 'O'/u,
  );
  assert.match(migration, /"attemptCount" >= 5/u);
  assert.match(migration, /WHEN 1 THEN interval '15 minutes'/u);
  assert.match(migration, /WHEN 2 THEN interval '1 hour'/u);
  assert.match(migration, /WHEN 3 THEN interval '6 hours'/u);
  assert.match(authority, /claimOrderSellerPayoutBatch/u);
  assert.match(authority, /finalizeOrderSellerPayout/u);
  assert.match(authority, /orderSellerPayoutHealthSummary/u);
  assert.doesNotMatch(authority, /stripe\.payouts|payouts\.create/u);
  assert.doesNotMatch(
    provisioning,
    /GRANT (?:SELECT|INSERT|UPDATE|DELETE)[^;]*OrderSellerPayout/u,
  );
  for (const signature of [
    'grainline_order_seller_payout_claim_batch"(integer)',
    'grainline_order_seller_payout_finalize"(text,bigint,text,text,integer,text)',
    'grainline_order_seller_payout_health_summary"()',
  ]) {
    assert.ok(
      provisioning.split(signature).length >= 4,
      `runtime provisioning must revoke and grant ${signature}`,
    );
  }
});

test("delivery eligibility, oldest-first claims, stale recovery and finalization are fenced", async () => {
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE ROLE grainline_app_runtime LOGIN NOINHERIT NOBYPASSRLS;
      SET TIME ZONE 'UTC';
      CREATE TYPE public."FulfillmentMethod" AS ENUM ('PICKUP', 'SHIPPING');
      CREATE TYPE public."FulfillmentStatus" AS ENUM (
        'PENDING', 'READY_FOR_PICKUP', 'PICKED_UP', 'SHIPPED', 'DELIVERED'
      );
      CREATE TYPE public."CaseStatus" AS ENUM (
        'OPEN', 'IN_DISCUSSION', 'PENDING_CLOSE', 'UNDER_REVIEW', 'RESOLVED', 'CLOSED'
      );
      CREATE TABLE public."User" (
        id text PRIMARY KEY,
        banned boolean NOT NULL DEFAULT false,
        "deletedAt" timestamp(3)
      );
      CREATE TABLE public."SellerProfile" (
        id text PRIMARY KEY,
        "userId" text NOT NULL REFERENCES public."User"(id)
      );
      CREATE TABLE public."SellerProfilePrivate" (
        "sellerProfileId" text PRIMARY KEY REFERENCES public."SellerProfile"(id),
        "stripeAccountId" varchar(255),
        "manualStripeReconciliationNeeded" boolean NOT NULL DEFAULT false
      );
      CREATE TABLE public."Order" (
        id text PRIMARY KEY,
        "buyerId" text,
        "sellerProfileId" text REFERENCES public."SellerProfile"(id),
        "paidAt" timestamp(3),
        currency varchar(3) NOT NULL DEFAULT 'usd',
        "chargedTotalCents" integer,
        "itemsSubtotalCents" integer NOT NULL DEFAULT 0,
        "shippingAmountCents" integer NOT NULL DEFAULT 0,
        "giftWrappingPriceCents" integer,
        "taxAmountCents" integer NOT NULL DEFAULT 0,
        "stripeTransferId" varchar(255),
        "fulfillmentMethod" public."FulfillmentMethod",
        "fulfillmentStatus" public."FulfillmentStatus" NOT NULL DEFAULT 'PENDING',
        "sellerRefundId" varchar(255),
        "sellerRefundLockedAt" timestamp(3),
        "sellerRefundAmountCents" integer,
        "paymentRefundBlocked" boolean NOT NULL DEFAULT false,
        "paymentOpenDisputeBlocked" boolean NOT NULL DEFAULT false,
        "labelClawbackStatus" varchar(50),
        "reviewNeeded" boolean NOT NULL DEFAULT false,
        "sellerDeauthorizedAt" timestamp(3)
      );
      CREATE TABLE public."Case" (
        id text PRIMARY KEY,
        "orderId" text NOT NULL REFERENCES public."Order"(id),
        status public."CaseStatus" NOT NULL
      );
      CREATE FUNCTION public.grainline_order_refund_blocks_fulfillment(
        p_order_id text,
        p_refund_id text,
        p_refund_locked_at timestamp(3),
        p_refund_blocked boolean,
        p_refund_amount integer,
        p_total integer
      ) RETURNS boolean
      LANGUAGE sql STABLE
      SET search_path = pg_catalog
      AS $$
        SELECT
          (p_refund_locked_at IS NOT NULL AND p_refund_id IS NULL)
          OR (
            p_refund_blocked
            AND (p_refund_amount IS NULL OR p_refund_amount >= p_total)
          );
      $$;
      INSERT INTO public."User" (id) VALUES ('seller-user'), ('seller-two-user');
      INSERT INTO public."SellerProfile" (id, "userId") VALUES
        ('seller-one', 'seller-user'), ('seller-two', 'seller-two-user');
      INSERT INTO public."SellerProfilePrivate" (
        "sellerProfileId", "stripeAccountId"
      ) VALUES
        ('seller-one', 'acct_sellerone'), ('seller-two', 'acct_sellertwo');
    `);
    await database.exec(migration);

    await database.exec(`
      INSERT INTO public."Order" (
        id, "buyerId", "sellerProfileId", "paidAt", "itemsSubtotalCents",
        "shippingAmountCents", "stripeTransferId", "fulfillmentMethod",
        "fulfillmentStatus"
      ) VALUES
        ('order-old', 'buyer', 'seller-one', CURRENT_TIMESTAMP, 1000, 200,
          'tr_old', 'SHIPPING', 'SHIPPED'),
        ('order-new', 'buyer', 'seller-one', CURRENT_TIMESTAMP, 2000, 200,
          'tr_new', 'SHIPPING', 'SHIPPED'),
        ('order-held', 'buyer', 'seller-two', CURRENT_TIMESTAMP, 3000, 200,
          'tr_held', 'SHIPPING', 'SHIPPED'),
        ('order-missing-transfer', 'buyer', 'seller-two', CURRENT_TIMESTAMP,
          1000, 200, NULL, 'PICKUP', 'READY_FOR_PICKUP');
      UPDATE public."Order" SET "fulfillmentStatus" = 'DELIVERED'
       WHERE id = 'order-old';
      UPDATE public."Order" SET "fulfillmentStatus" = 'DELIVERED'
       WHERE id = 'order-new';
      UPDATE public."Order"
         SET "paymentOpenDisputeBlocked" = true,
             "fulfillmentStatus" = 'DELIVERED'
       WHERE id = 'order-held';
      UPDATE public."Order" SET "fulfillmentStatus" = 'PICKED_UP'
       WHERE id = 'order-missing-transfer';
    `);

    const projected = await database.query(`
      SELECT "orderId", status::text, "maximumAmountCents",
             "fulfillmentEvidence"
        FROM public."OrderSellerPayout"
       ORDER BY "orderId"
    `);
    assert.deepEqual(projected.rows, [
      {
        orderId: "order-held",
        status: "ELIGIBLE",
        maximumAmountCents: 3050,
        fulfillmentEvidence: "DELIVERED",
      },
      {
        orderId: "order-missing-transfer",
        status: "MANUAL_REVIEW",
        maximumAmountCents: 1150,
        fulfillmentEvidence: "PICKED_UP",
      },
      {
        orderId: "order-new",
        status: "ELIGIBLE",
        maximumAmountCents: 2100,
        fulfillmentEvidence: "DELIVERED",
      },
      {
        orderId: "order-old",
        status: "ELIGIBLE",
        maximumAmountCents: 1150,
        fulfillmentEvidence: "DELIVERED",
      },
    ]);

    const firstClaims = await database.query(`
      SELECT public.grainline_order_seller_payout_claim_batch(3) AS result
    `);
    assert.equal(firstClaims.rows[0].result.length, 1);
    assert.equal(firstClaims.rows[0].result[0].orderId, "order-old");
    assert.equal(firstClaims.rows[0].result[0].claimGeneration, 1);
    const firstAttempt = firstClaims.rows[0].result[0].attemptId;

    const held = await database.query(`
      SELECT status::text, "errorSummary", "nextAttemptAt" IS NOT NULL AS deferred
        FROM public."OrderSellerPayout" WHERE "orderId" = 'order-held'
    `);
    assert.deepEqual(held.rows[0], {
      status: "ELIGIBLE",
      errorSummary: "Payout remains held: open_dispute.",
      deferred: true,
    });

    await database.exec(`
      UPDATE public."OrderSellerPayout"
         SET "lastAttemptAt" = CURRENT_TIMESTAMP - interval '31 minutes'
       WHERE "orderId" = 'order-old'
    `);
    const reclaimed = await database.query(`
      SELECT public.grainline_order_seller_payout_claim_batch(1) AS result
    `);
    assert.equal(reclaimed.rows[0].result[0].attemptId, firstAttempt);
    assert.equal(reclaimed.rows[0].result[0].claimGeneration, 1);
    assert.equal(reclaimed.rows[0].result[0].attemptCount, 2);

    const failed = await database.query(`
      SELECT public.grainline_order_seller_payout_finalize(
        $1, 1, 'FAILED', NULL, NULL, 'insufficient available balance'
      ) AS result
    `, [firstAttempt]);
    assert.equal(failed.rows[0].result.outcome, "recorded_failure");
    assert.equal(failed.rows[0].result.status, "ELIGIBLE");

    await database.exec(`
      UPDATE public."OrderSellerPayout" SET "nextAttemptAt" = CURRENT_TIMESTAMP
       WHERE "orderId" = 'order-old'
    `);
    const retry = await database.query(`
      SELECT public.grainline_order_seller_payout_claim_batch(1) AS result
    `);
    assert.equal(retry.rows[0].result[0].orderId, "order-old");
    assert.equal(retry.rows[0].result[0].claimGeneration, 2);
    assert.notEqual(retry.rows[0].result[0].attemptId, firstAttempt);

    const submitted = await database.query(`
      SELECT public.grainline_order_seller_payout_finalize(
        $1, 2, 'SUBMITTED', 'po_orderold', 1100, NULL
      ) AS result
    `, [retry.rows[0].result[0].attemptId]);
    assert.equal(submitted.rows[0].result.outcome, "submitted");

    const history = await database.query(`
      SELECT "claimGeneration", status::text, "stripePayoutId", "amountCents"
        FROM public."OrderSellerPayoutAttempt"
       WHERE "orderId" = 'order-old'
       ORDER BY "claimGeneration"
    `);
    assert.deepEqual(history.rows, [
      {
        claimGeneration: 1,
        status: "FAILED",
        stripePayoutId: null,
        amountCents: null,
      },
      {
        claimGeneration: 2,
        status: "SUBMITTED",
        stripePayoutId: "po_orderold",
        amountCents: 1100,
      },
    ]);

    const privileges = await database.query(`
      SELECT
        pg_catalog.has_table_privilege(
          'grainline_app_runtime', 'public."OrderSellerPayout"', 'SELECT'
        ) AS payout_select,
        pg_catalog.has_table_privilege(
          'grainline_app_runtime', 'public."OrderSellerPayoutAttempt"', 'SELECT'
        ) AS attempt_select,
        pg_catalog.has_function_privilege(
          'grainline_app_runtime',
          'public.grainline_order_seller_payout_claim_batch(integer)',
          'EXECUTE'
        ) AS claim_execute
    `);
    assert.deepEqual(privileges.rows[0], {
      payout_select: false,
      attempt_select: false,
      claim_execute: true,
    });
  } finally {
    await database.close();
  }
});
