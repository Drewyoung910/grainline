import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { Prisma } from "@prisma/client";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { PGlite } from "@electric-sql/pglite";
import { buildOrderLabelClawbackClock, orderLabelClawbackClockDefinition } from "../scripts/build-order-label-clawback-clock.mjs";
import {
  buildOrderLabelOutcomeCorrection,
  orderLabelOutcomeDefinitions,
} from "../scripts/build-order-label-outcome-correction.mjs";

const outcomeCorrection = readFileSync("docs/rls-drafts/order-label-outcome-correction.sql", "utf8");

const migration = readFileSync(
  "prisma/migrations/20260901140000_prepare_order_label_authority/migration.sql",
  "utf8",
);
const deauthorizationCorrection = readFileSync(
  "prisma/migrations/20260926012100_correct_order_seller_deauthorization_label/migration.sql",
  "utf8",
);
const senderContactCorrectionPath = [
  process.env.ORDER_LABEL_SENDER_CONTACT_MIGRATION_PATH,
  "prisma/migrations/20260928020000_correct_order_label_sender_contact/migration.sql",
].find((candidate) => candidate && existsSync(candidate));
const senderContactCorrection = senderContactCorrectionPath
  ? readFileSync(senderContactCorrectionPath, "utf8")
  : null;
const fulfillmentMigration = readFileSync(
  "prisma/migrations/20260901130000_prepare_order_fulfillment_authority/migration.sql",
  "utf8",
);
const fulfillmentDeauthorizationCorrection = readFileSync(
  "prisma/migrations/20260926012000_correct_order_seller_deauthorization_fulfillment/migration.sql",
  "utf8",
);
const partialRefundCorrectionPath = [
  process.env.ORDER_PARTIAL_REFUND_FULFILLMENT_MIGRATION_PATH,
  "prisma/migrations/20261002010000_allow_partial_refund_fulfillment/migration.sql",
].find((candidate) => candidate && existsSync(candidate));
assert.ok(
  partialRefundCorrectionPath,
  "partial-refund fulfillment migration is available",
);
const partialRefundCorrection = readFileSync(
  partialRefundCorrectionPath,
  "utf8",
);
const sellerPrivateMigrationRoot =
  process.env.SELLER_PROFILE_PRIVATE_BOUNDARY_MIGRATIONS_DIR ?? "prisma/migrations";
const sellerPrivateLabelCorrection = readFileSync(
  path.join(
    sellerPrivateMigrationRoot,
    "20261013170000_move_order_label_seller_private_sql_caller",
    "migration.sql",
  ),
  "utf8",
);

async function createLabelDatabase({ corrected }) {
  const database = new PGlite();
  await database.exec(`
    CREATE ROLE grainline_app_runtime LOGIN NOINHERIT;
    CREATE TYPE public."FulfillmentMethod" AS ENUM ('PICKUP', 'SHIPPING');
    CREATE TYPE public."FulfillmentStatus" AS ENUM (
      'PENDING', 'READY_FOR_PICKUP', 'PICKED_UP', 'SHIPPED', 'DELIVERED'
    );
    CREATE TYPE public."LabelStatus" AS ENUM ('PURCHASED', 'EXPIRED', 'VOIDED');
    CREATE TYPE public."NotificationType" AS ENUM ('ORDER_SHIPPED');
    CREATE TABLE public."User" (
      id text PRIMARY KEY, name text, email text,
      role text NOT NULL DEFAULT 'USER',
      "notificationPreferences" jsonb NOT NULL DEFAULT '{}'::jsonb,
      banned boolean NOT NULL DEFAULT false,
      "deletedAt" timestamp(3) without time zone
    );
    CREATE TABLE public."SellerProfile" (
      id text PRIMARY KEY, "userId" text NOT NULL UNIQUE, "displayName" text,
      "shipFromName" text, "shipFromLine1" text, "shipFromLine2" text,
      "shipFromCity" text, "shipFromState" text, "shipFromPostal" text,
      "shipFromCountry" text, "defaultPkgWeightGrams" integer,
      "defaultPkgLengthCm" double precision, "defaultPkgWidthCm" double precision,
      "defaultPkgHeightCm" double precision
    );
    CREATE TABLE public."SellerProfilePrivate" (
      "sellerProfileId" text PRIMARY KEY REFERENCES public."SellerProfile"(id),
      "shipFromName" text, "shipFromLine1" text, "shipFromLine2" text,
      "shipFromCity" text, "shipFromState" text, "shipFromPostal" text,
      "shipFromCountry" text, "shipFromPhone" text,
      "defaultPkgWeightGrams" integer,
      "defaultPkgLengthCm" double precision, "defaultPkgWidthCm" double precision,
      "defaultPkgHeightCm" double precision
    );
    CREATE TABLE public."Listing" (
      id text PRIMARY KEY, "packagedWeightGrams" integer,
      "packagedLengthCm" double precision, "packagedWidthCm" double precision,
      "packagedHeightCm" double precision
    );
    CREATE TABLE public."Order" (
      id text PRIMARY KEY, "buyerId" text, "sellerProfileId" text,
      "createdAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "paidAt" timestamp(3) without time zone, currency text NOT NULL DEFAULT 'usd',
      "buyerName" text, "shipToLine1" text, "shipToLine2" text,
      "shipToCity" text, "shipToState" text, "shipToPostalCode" text,
      "shipToCountry" text, "fulfillmentMethod" public."FulfillmentMethod",
      "fulfillmentStatus" public."FulfillmentStatus" NOT NULL DEFAULT 'PENDING',
      "trackingCarrier" text, "trackingNumber" text, "shippedAt" timestamp(3),
      "pickupReadyAt" timestamp(3), "pickedUpAt" timestamp(3),
      "deliveredAt" timestamp(3), "sellerNotes" text,
      "buyerDataPurgedAt" timestamp(3),
      "estimatedDeliveryDate" timestamp(3), "quotedShippingAmountCents" integer,
      "quotedToName" text, "sellerRefundId" text, "sellerRefundLockedAt" timestamp(3),
      "sellerRefundAmountCents" integer, "chargedTotalCents" integer,
      "itemsSubtotalCents" integer NOT NULL DEFAULT 0,
      "shippingAmountCents" integer NOT NULL DEFAULT 0,
      "giftWrappingPriceCents" integer NOT NULL DEFAULT 0,
      "taxAmountCents" integer NOT NULL DEFAULT 0,
      "paymentRefundBlocked" boolean NOT NULL DEFAULT false,
      "paymentOpenDisputeBlocked" boolean NOT NULL DEFAULT false,
      "reviewNeeded" boolean NOT NULL DEFAULT false, "reviewNote" text,
      "sellerDeauthorizedAt" timestamp(3) without time zone,
      "stripeTransferId" text, "shippoShipmentId" text, "shippoRateObjectId" text,
      "shippoTransactionId" text, "labelUrl" text, "labelCarrier" text,
      "labelTrackingNumber" text, "labelPurchasedAt" timestamp(3),
      "labelCostCents" integer, "labelStatus" public."LabelStatus",
      "labelClawbackStatus" text, "labelClawbackReversalId" text,
      "labelClawbackRetryCount" integer NOT NULL DEFAULT 0,
      "labelClawbackLastAttemptAt" timestamp(3),
      "labelClawbackNextAttemptAt" timestamp(3),
      "labelClawbackResolvedAt" timestamp(3)
    );
    CREATE TABLE public."OrderItem" (
      id text PRIMARY KEY, "orderId" text NOT NULL, "listingId" text NOT NULL,
      quantity integer NOT NULL DEFAULT 1, "listingSnapshot" jsonb
    );
    CREATE TABLE public."OrderShippingRateQuote" (
      id text PRIMARY KEY, "orderId" text NOT NULL, "shipmentId" text NOT NULL,
      rates jsonb NOT NULL, "expiresAt" timestamp(3) NOT NULL,
      "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE public."Case" (id text PRIMARY KEY, "orderId" text NOT NULL, status text NOT NULL);
    CREATE TABLE public."CaseResolutionClaim" (
      id text PRIMARY KEY, "orderId" text NOT NULL, status text NOT NULL,
      "stockRestorePlan" jsonb NOT NULL DEFAULT '[]'::jsonb
    );
    CREATE TABLE public."SystemAuditLog" (
      id text PRIMARY KEY, "actorType" text NOT NULL, "actorId" text,
      action text NOT NULL, "targetType" text NOT NULL, "targetId" text NOT NULL,
      reason text, metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE public."Notification" (
      id text PRIMARY KEY, "userId" text NOT NULL, "relatedUserId" text,
      type public."NotificationType" NOT NULL, title varchar(200) NOT NULL,
      body varchar(1000) NOT NULL, link varchar(2048), "sourceType" varchar(80),
      "sourceId" varchar(191), "dedupKey" varchar(64) NOT NULL,
      read boolean NOT NULL DEFAULT false,
      "createdAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE ("userId", type, "dedupKey")
    );
    CREATE FUNCTION public.grainline_order_seller_detail_v3(text, text)
    RETURNS TABLE(
      order_id text, created_at_epoch_millis bigint, paid_at_epoch_millis bigint,
      currency text, items_subtotal_cents integer, shipping_title text,
      shipping_amount_cents integer, tax_amount_cents integer,
      fulfillment_method text, fulfillment_status text, tracking_carrier text,
      tracking_number text, pickup_ready_at_epoch_millis bigint,
      picked_up_at_epoch_millis bigint, shipped_at_epoch_millis bigint,
      delivered_at_epoch_millis bigint, estimated_delivery_at_epoch_millis bigint,
      processing_deadline_epoch_millis bigint, shipping_carrier text,
      shipping_service text, review_needed boolean, deauthorized_review_hold boolean,
      gift_note text, gift_wrapping boolean, gift_wrapping_price_cents integer,
      buyer_data_purged_at_epoch_millis bigint, ship_to_line_1 text,
      ship_to_line_2 text, ship_to_city text, ship_to_state text,
      ship_to_postal_code text, ship_to_country text, buyer_id text,
      buyer_name text, buyer_email text, buyer_deleted_at_epoch_millis bigint,
      seller_notes text, seller_refund_state text, seller_refund_amount_cents integer,
      label_status text, label_url text, label_carrier text,
      label_tracking_number text, label_purchased_at_epoch_millis bigint, items jsonb
    )
    LANGUAGE plpgsql
    AS $$ BEGIN RETURN; END $$;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, grainline_app_runtime;
    INSERT INTO public."User" (id, name, email) VALUES
      ('buyer-1', 'Buyer', 'buyer@example.test'),
      ('seller-user-1', 'Seller', 'seller@example.test'),
      ('seller-user-2', 'Other', 'other@example.test');
    INSERT INTO public."User" (id, name, email, role) VALUES
      ('staff-1', 'Staff', 'staff@example.test', 'ADMIN');
    INSERT INTO public."SellerProfile" (
      id, "userId", "displayName", "shipFromName", "shipFromLine1",
      "shipFromCity", "shipFromState", "shipFromPostal", "shipFromCountry",
      "defaultPkgWeightGrams", "defaultPkgLengthCm", "defaultPkgWidthCm", "defaultPkgHeightCm"
    ) VALUES
      ('seller-1', 'seller-user-1', 'Shop', 'Shop', '1 Maker St', 'Austin', 'TX', '78701', 'US', 1000, 20, 15, 10),
      ('seller-2', 'seller-user-2', 'Other', 'Other', '2 Maker St', 'Austin', 'TX', '78701', 'US', 1000, 20, 15, 10);
    INSERT INTO public."SellerProfilePrivate" (
      "sellerProfileId", "shipFromName", "shipFromLine1", "shipFromCity",
      "shipFromState", "shipFromPostal", "shipFromCountry", "shipFromPhone",
      "defaultPkgWeightGrams", "defaultPkgLengthCm", "defaultPkgWidthCm",
      "defaultPkgHeightCm"
    ) VALUES
      ('seller-1', 'Shop', '1 Maker St', 'Austin', 'TX', '78701', 'US',
       '+15125550123', 1000, 20, 15, 10),
      ('seller-2', 'Other', '2 Maker St', 'Austin', 'TX', '78701', 'US',
       '+15125550124', 1000, 20, 15, 10);
    INSERT INTO public."Listing" (id, "packagedWeightGrams", "packagedLengthCm", "packagedWidthCm", "packagedHeightCm")
      VALUES ('listing-1', 900, 19, 14, 9);
    INSERT INTO public."Order" (
      id, "buyerId", "sellerProfileId", "paidAt", currency, "buyerName",
      "shipToLine1", "shipToCity", "shipToState", "shipToPostalCode", "shipToCountry",
      "fulfillmentMethod", "quotedShippingAmountCents", "shippoRateObjectId", "stripeTransferId"
    ) VALUES
      ('order-1', 'buyer-1', 'seller-1', CURRENT_TIMESTAMP, 'usd', 'Buyer',
       '3 Buyer St', 'Dallas', 'TX', '75001', 'US', 'SHIPPING', 900, 'rate-old', 'tr_1'),
      ('order-2', 'buyer-1', 'seller-2', CURRENT_TIMESTAMP, 'usd', 'Buyer',
       '3 Buyer St', 'Dallas', 'TX', '75001', 'US', 'SHIPPING', 900, 'rate-other', 'tr_2');
    INSERT INTO public."OrderItem" (id, "orderId", "listingId", quantity, "listingSnapshot") VALUES
      ('item-1', 'order-1', 'listing-1', 2,
       '{"shippingPackageComplete":true,"shippingWeightGrams":900,"shippingLengthCm":19,"shippingWidthCm":14,"shippingHeightCm":9}'),
      ('item-2', 'order-2', 'listing-1', 1, NULL);
  `);
  await database.exec(migration);
  if (corrected) await database.exec(outcomeCorrection);
  return database;
}

async function asRuntime(database, sql, params = []) {
  await database.exec("SET ROLE grainline_app_runtime");
  try { return await database.query(sql, params); }
  finally { await database.exec("RESET ROLE"); }
}

async function createPartialRefundLabelDatabase() {
  assert.notEqual(senderContactCorrection, null);
  const database = await createLabelDatabase({ corrected: true });
  await database.exec(deauthorizationCorrection);
  await database.exec(senderContactCorrection);
  await database.exec(fulfillmentMigration);
  await database.exec(fulfillmentDeauthorizationCorrection);
  await database.exec(partialRefundCorrection);
  await database.exec(sellerPrivateLabelCorrection);
  await database.exec(`
    UPDATE public."SellerProfile"
       SET "shipFromPhone" = '+15125550123',
           "shipFromLine1" = 'stale-public-address',
           "defaultPkgWeightGrams" = 499999
     WHERE id IN ('seller-1', 'seller-2');
    UPDATE public."Order"
       SET "chargedTotalCents" = 2000,
           "itemsSubtotalCents" = 1100,
           "shippingAmountCents" = 900
     WHERE id = 'order-1';
  `);
  return database;
}

// Only the v5 detail projection is reduced here. Run the app query against
// the real purchase preflight and receipt routines with a completed partial refund.
async function checkReprints(database) {
  await database.exec(`
    CREATE FUNCTION public.grainline_order_seller_detail_v5(text,text)
    RETURNS TABLE(order_id text, paid_at_epoch_millis bigint, deauthorized_review_hold boolean,
      buyer_data_purged_at_epoch_millis bigint, label_status text, fulfillment_method text, fulfillment_status text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
      SELECT o.id, CASE WHEN o."paidAt" IS NOT NULL THEN 1::bigint END, o."sellerDeauthorizedAt" IS NOT NULL,
        CASE WHEN o."buyerDataPurgedAt" IS NOT NULL THEN 1::bigint END,
        o."labelStatus"::text, o."fulfillmentMethod"::text, o."fulfillmentStatus"::text
      FROM public."Order" o JOIN public."SellerProfile" s ON s.id=o."sellerProfileId"
      WHERE s."userId"=$1 AND o.id=$2
    $$;
    GRANT EXECUTE ON FUNCTION public.grainline_order_seller_detail_v5(text,text) TO grainline_app_runtime;
  `);
  const { sellerLabelDownload } = loadWithStubs("src/lib/orderLabelAuthority.ts", {
    "@prisma/client": { Prisma },
    "@/lib/shipping-token": { PACKAGE_FULFILLMENT: false },
    "@/lib/dbUserContextState": await import("../src/lib/dbUserContextState.ts"),
    "@/lib/money": await import("../src/lib/money.ts"),
    "@/lib/textLength": await import("../src/lib/textLength.ts"),
  });
  const read = (actorUserId = "seller-user-1") => sellerLabelDownload({ actorUserId, orderId: "order-1" }, {
    $queryRaw: async query => (await asRuntime(database, query.text, query.values)).rows,
  });
  const held = { outcome: "conflict", reason: "label_unavailable" };
  assert.equal((await read("seller-user-2")).outcome, "unauthorized");
  assert.equal((await read()).transactionId, "txn-partial");
  await database.exec(`UPDATE public."Order" SET "paymentOpenDisputeBlocked"=true WHERE id='order-1'`);
  assert.deepEqual(await read(), held);
  await database.exec(`UPDATE public."Order" SET "paymentOpenDisputeBlocked"=false WHERE id='order-1';
    INSERT INTO public."Case" VALUES ('case-1','order-1','OPEN')`);
  assert.deepEqual(await read(), held);
  await database.exec(`UPDATE public."Case" SET status='CLOSED';
    UPDATE public."Order" SET "fulfillmentStatus"='PENDING' WHERE id='order-1'`);
  assert.equal((await read()).transactionId, "txn-partial");
  await database.exec(`UPDATE public."Order" SET "sellerRefundAmountCents"=2000 WHERE id='order-1'`);
  assert.deepEqual(await read(), held);
  await database.exec(`UPDATE public."Order" SET "sellerRefundAmountCents"=500, "fulfillmentStatus"='DELIVERED',
    "buyerDataPurgedAt"=now() WHERE id='order-1'`);
  assert.deepEqual(await read(), held);
}

describe("Order label partial-refund successor in PostgreSQL", () => {
  it("allows a completed partial refund through purchase and reprint while enforcing later holds", async () => {
    const database = await createPartialRefundLabelDatabase();
    try {
      await database.exec(`
        UPDATE public."Order"
           SET "sellerRefundId" = 're_partial',
               "sellerRefundAmountCents" = 500,
               "paymentRefundBlocked" = true
         WHERE id = 'order-1'
      `);
      const preflight = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight(
          'seller-user-1', 'order-1'
        ) AS result
      `);
      assert.equal(preflight.rows[0].result.outcome, "ready");
      assert.equal(preflight.rows[0].result.shipFrom.street1, "1 Maker St");
      const quote = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_quote_replace(
          'seller-user-1', 'order-1', 'shipment-partial',
          '[{"objectId":"rate-partial","amountCents":725,"currency":"usd","label":"UPS Ground","carrier":"UPS","service":"Ground"}]'::jsonb
        ) AS result
      `);
      assert.equal(quote.rows[0].result.outcome, "changed");
      const claim = (await asRuntime(database, `
        SELECT public.grainline_order_seller_label_claim(
          'seller-user-1', 'order-1', 'rate-partial'
        ) AS result
      `)).rows[0].result;
      assert.equal(claim.outcome, "claimed");
      const recorded = (await asRuntime(database, `
        SELECT public.grainline_order_seller_label_provider_record(
          'seller-user-1', 'order-1', '${claim.claimId}',
          ${claim.claimGeneration}, 'SUCCESS', 'txn-partial',
          'https://labels.example.test/partial.pdf', 'rate-partial', 725,
          'usd', 'UPS', '1Z999AA10123456784', NULL
        ) AS result
      `)).rows[0].result;
      assert.equal(recorded.fulfillmentStatus, "SHIPPED");
      assert.equal(recorded.clawbackStatus, "RETRYING");
      assert.equal(Number((await database.query(`
        SELECT pg_catalog.count(*) AS count FROM public."Notification"
      `)).rows[0].count), 1);
      await checkReprints(database);
    } finally {
      await database.close();
    }
  });

  it("classifies refund evidence again when a refund races an in-flight label purchase", async () => {
    for (const [refundAmount, expectedStatus, expectedClawback, restoredStock] of [
      [500, "SHIPPED", "RETRYING", false],
      [2000, "PENDING", "MANUAL_REVIEW", false],
      [500, "PENDING", "MANUAL_REVIEW", true],
    ]) {
      const database = await createPartialRefundLabelDatabase();
      try {
        const claim = (await asRuntime(database, `
          SELECT public.grainline_order_seller_label_claim(
            'seller-user-1', 'order-1', NULL
          ) AS result
        `)).rows[0].result;
        await database.exec(`
          UPDATE public."Order"
             SET "sellerRefundId" = 're_race_${refundAmount}',
                 "sellerRefundAmountCents" = ${refundAmount},
                 "paymentRefundBlocked" = true
           WHERE id = 'order-1'
        `);
        if (restoredStock) {
          await database.exec(`
            INSERT INTO public."CaseResolutionClaim" (
              id, "orderId", status, "stockRestorePlan"
            ) VALUES (
              'race-restocked-claim', 'order-1', 'FINALIZED',
              '[{"listingId":"listing-1","quantity":1}]'::jsonb
            )
          `);
        }
        const recorded = (await asRuntime(database, `
          SELECT public.grainline_order_seller_label_provider_record(
            'seller-user-1', 'order-1', '${claim.claimId}',
            ${claim.claimGeneration}, 'SUCCESS', 'txn-race-${refundAmount}',
            'https://labels.example.test/race.pdf', 'rate-old', 900,
            'usd', 'UPS', '1Z999AA10123456784', NULL
          ) AS result
        `)).rows[0].result;
        assert.equal(recorded.fulfillmentStatus, expectedStatus);
        assert.equal(recorded.clawbackStatus, expectedClawback);
      } finally {
        await database.close();
      }
    }
  });

  it("keeps full, pending, ambiguous, and inconsistent refund evidence blocked", async () => {
    for (const state of [
      { id: "re_full", amount: 2000, locked: null, blocked: true },
      { id: "pending", amount: null, locked: "CURRENT_TIMESTAMP", blocked: false },
      { id: "ambiguous_refund_pending_reconciliation", amount: null, locked: null, blocked: true },
      { id: null, amount: 500, locked: null, blocked: true },
      { id: "re_missing_amount", amount: null, locked: null, blocked: true },
    ]) {
      const database = await createPartialRefundLabelDatabase();
      try {
        await database.exec(`
          UPDATE public."Order"
             SET "sellerRefundId" = ${state.id === null ? "NULL" : `'${state.id}'`},
                 "sellerRefundAmountCents" = ${state.amount ?? "NULL"},
                 "sellerRefundLockedAt" = ${state.locked ?? "NULL"},
                 "paymentRefundBlocked" = ${state.blocked}
           WHERE id = 'order-1'
        `);
        const result = await asRuntime(database, `
          SELECT public.grainline_order_seller_label_preflight(
            'seller-user-1', 'order-1'
          ) AS result
        `);
        assert.equal(result.rows[0].result.reason, "refunded");
      } finally {
        await database.close();
      }
    }
  });

  it("keeps fulfillment blocked after a partial refund restored stock", async () => {
    const database = await createPartialRefundLabelDatabase();
    try {
      await database.exec(`
        UPDATE public."Order"
           SET "sellerRefundId" = 're_restocked_partial',
               "sellerRefundAmountCents" = 500,
               "paymentRefundBlocked" = true
         WHERE id = 'order-1';
        INSERT INTO public."CaseResolutionClaim" (
          id, "orderId", status, "stockRestorePlan"
        ) VALUES (
          'restocked-claim', 'order-1', 'FINALIZED',
          '[{"listingId":"listing-1","quantity":1}]'::jsonb
        );
      `);
      const result = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight(
          'seller-user-1', 'order-1'
        ) AS result
      `);
      assert.equal(result.rows[0].result.reason, "refunded");
    } finally {
      await database.close();
    }
  });
});

for (const corrected of [false, true]) {
describe(`Order label fixed authority in PostgreSQL (${corrected ? "corrected draft" : "historical"})`, () => {
  const createDatabase = (options = {}) => createLabelDatabase({ corrected, ...options });
  if (senderContactCorrection !== null) it("requires and returns the physical seller's valid shipping phone", async () => {
    const database = await createDatabase();
    try {
      await database.exec(deauthorizationCorrection);
      await database.exec(senderContactCorrection);

      const missing = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight(
          'seller-user-1', 'order-1'
        ) AS result
      `);
      assert.deepEqual(missing.rows[0].result, {
        outcome: "conflict",
        reason: "address_missing",
      });

      await assert.rejects(
        () => database.exec(`UPDATE public."SellerProfile"
          SET "shipFromPhone" = '512-555-0123' WHERE id = 'seller-1'`),
        /SellerProfile_shipFromPhone_e164_check/,
      );
      await database.exec(`UPDATE public."SellerProfile"
        SET "shipFromPhone" = '+15125550123' WHERE id = 'seller-1'`);
      const ready = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight(
          'seller-user-1', 'order-1'
        ) AS result
      `);
      assert.equal(ready.rows[0].result.outcome, "ready");
      assert.equal(ready.rows[0].result.shipFrom.phone, "+15125550123");

      const delimiter = "$grainline_order_seller_label_preflight$";
      const expectedSource = senderContactCorrection.slice(
        senderContactCorrection.indexOf(`AS ${delimiter}`) + `AS ${delimiter}`.length,
        senderContactCorrection.indexOf(`${delimiter};`, senderContactCorrection.indexOf(`AS ${delimiter}`) + 1),
      );
      const source = await database.query(`SELECT prosrc FROM pg_catalog.pg_proc
        WHERE oid = 'public.grainline_order_seller_label_preflight(text,text)'::regprocedure`);
      assert.equal(source.rows[0].prosrc, expectedSource);

      const privileges = await database.query(`SELECT
        has_function_privilege('public',
          'public.grainline_order_seller_label_preflight(text,text)', 'EXECUTE') AS public_execute,
        has_function_privilege('grainline_app_runtime',
          'public.grainline_order_seller_label_preflight(text,text)', 'EXECUTE') AS runtime_execute`);
      assert.deepEqual(privileges.rows, [{ public_execute: false, runtime_execute: true }]);

      const constraint = await database.query(`SELECT convalidated,
        pg_catalog.pg_get_constraintdef(oid) AS definition
        FROM pg_catalog.pg_constraint
        WHERE conrelid = 'public."SellerProfile"'::regclass
          AND conname = 'SellerProfile_shipFromPhone_e164_check'`);
      assert.equal(constraint.rows.length, 1);
      assert.equal(constraint.rows[0].convalidated, true);
      assert.match(
        constraint.rows[0].definition,
        /shipFromPhone.*\^\[\+\]\[1-9\]\[0-9\]\{7,14\}\$/,
      );
    } finally {
      await database.close();
    }
  });
  it("keeps label preflight, quote, and claim blocked by the durable deauthorization witness", async () => {
    const database = await createDatabase();
    try {
      await database.exec(deauthorizationCorrection);
      await database.exec(`
        UPDATE public."Order"
           SET "sellerDeauthorizedAt" = CURRENT_TIMESTAMP,
               "reviewNeeded" = false,
               "reviewNote" = 'Staff replaced the original review note'
         WHERE id = 'order-1'
      `);
      const preflight = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight(
          'seller-user-1', 'order-1'
        ) AS result
      `);
      assert.equal(preflight.rows[0].result.reason, "seller_deauthorized");
      const quote = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_quote_replace(
          'seller-user-1', 'order-1', 'shipment-held',
          '[{"objectId":"rate-held","amountCents":725,"currency":"usd","label":"UPS Ground","carrier":"UPS","service":"Ground"}]'::jsonb
        ) AS result
      `);
      assert.equal(quote.rows[0].result.reason, "state_changed");
      const claim = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_claim(
          'seller-user-1', 'order-1', NULL
        ) AS result
      `);
      assert.equal(claim.rows[0].result.reason, "seller_deauthorized");
    } finally {
      await database.close();
    }
  });

  it("pins a draft changing only the two NULL outcome guards", () => {
    assert.equal(outcomeCorrection.trimEnd(), buildOrderLabelOutcomeCorrection().trimEnd());
    for (const { tag, before, after } of orderLabelOutcomeDefinitions()) {
      assert.equal(after.split(tag)[1], before.split(tag)[1]
        .replace("OR p_outcome NOT IN (", "OR p_outcome IS NULL OR p_outcome NOT IN ("));
    }
  });

  async function prepareClaim(database) {
    await asRuntime(database, `SELECT public.grainline_order_seller_label_quote_replace(
      'seller-user-1', 'order-1', 'shipment-1',
      '[{"objectId":"rate-1","amountCents":725,"currency":"usd","label":"UPS Ground","carrier":"UPS","service":"Ground"}]'::jsonb)`);
    return (await asRuntime(database, `SELECT public.grainline_order_seller_label_claim(
      'seller-user-1', 'order-1', 'rate-1') AS result`)).rows[0].result;
  }

  if (corrected) it("uses a fresh selected label amount after provider rejection and keeps the buyer charge", async () => {
    const database = await createPartialRefundLabelDatabase();
    try {
      const first = await prepareClaim(database);
      assert.equal(first.amountCents, 725);
      const rejected = await asRuntime(database, `SELECT public.grainline_order_seller_label_provider_record(
        'seller-user-1', 'order-1', $1, $2, 'REJECTED',
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'declined') AS result`,
      [first.claimId, first.claimGeneration]);
      assert.equal(rejected.rows[0].result.outcome, "released");
      await asRuntime(database, `SELECT public.grainline_order_seller_label_quote_replace(
        'seller-user-1', 'order-1', 'shipment-retry',
        '[{"objectId":"rate-retry","amountCents":815,"currency":"usd","label":"UPS Ground","carrier":"UPS","service":"Ground"}]'::jsonb)`);
      const retry = (await asRuntime(database, `SELECT public.grainline_order_seller_label_claim(
        'seller-user-1', 'order-1', 'rate-retry') AS result`)).rows[0].result;
      assert.equal(retry.outcome, "claimed");
      assert.equal(retry.rateObjectId, "rate-retry");
      assert.equal(retry.amountCents, 815);
      assert.ok(retry.claimGeneration > first.claimGeneration);
      const order = await database.query(`SELECT "shippingAmountCents", "quotedShippingAmountCents"
        FROM public."Order" WHERE id = 'order-1'`);
      assert.deepEqual(order.rows, [{ shippingAmountCents: 900, quotedShippingAmountCents: 900 }]);
    } finally {
      await database.close();
    }
  });

  function recordOutcome(database, claim, outcome) {
    return asRuntime(database, `SELECT public.grainline_order_seller_label_provider_record(
      'seller-user-1', 'order-1', $1, $2, $3, 'txn-outcome',
      'https://labels.example.test/label.pdf', 'rate-1', 725, 'usd',
      'UPS', '1Z999AA10123456784', NULL) AS result`,
    [claim.claimId, claim.claimGeneration, outcome]);
  }

  function finalizeOutcome(database, claim, generation, outcome) {
    return asRuntime(database, `SELECT public.grainline_order_label_clawback_finalize(
      'order-1', $1, $2, $3, $4, NULL, NULL) AS result`,
    [claim.claimId, claim.claimGeneration, generation, outcome]);
  }

  async function snapshot(database) {
    return (await database.query(`SELECT
      (SELECT to_jsonb(o) FROM public."Order" o WHERE id = 'order-1') AS order_state,
      (SELECT jsonb_agg(a ORDER BY id) FROM public."SystemAuditLog" a) AS audits,
      (SELECT jsonb_agg(n ORDER BY id) FROM public."Notification" n) AS notifications`)).rows;
  }

  if (corrected) it("excludes manual tracking and label purchases in either order under the draft", async () => {
    const database = await createPartialRefundLabelDatabase();
    const draft = readFileSync("docs/rls-drafts/order-manual-tracking-label-claims.sql", "utf8");
    const manual = async (actor = "seller-user-1") => (await asRuntime(database, `
      SELECT public.grainline_order_seller_fulfillment_transition(
        $1, 'order-1', 'shipped', 'USPS', 'MANUAL123') AS result`, [actor])).rows[0].result;
    const noSelection = async () => (await asRuntime(database, `
      SELECT public.grainline_order_seller_label_claim(
        'seller-user-1', 'order-1', NULL) AS result`)).rows[0].result;
    const attempt = async (claim, outcome) => asRuntime(database, `
      SELECT public.grainline_order_seller_label_provider_record(
        'seller-user-1', 'order-1', $1, $2, $3, NULL,NULL,NULL,NULL,NULL,NULL,NULL,'test') AS result`,
    [claim.claimId, claim.claimGeneration, outcome]);
    try {
      // Establish the regression on the predecessor, then discard its writes.
      await database.exec("BEGIN");
      const first = await prepareClaim(database);
      assert.equal((await manual()).outcome, "changed");
      await recordOutcome(database, first, "SUCCESS");
      assert.equal((await snapshot(database))[0].order_state.trackingNumber, "1Z999AA10123456784");
      await database.exec("ROLLBACK");

      await assert.rejects(database.exec(draft), /isolated label claim/);
      await database.exec("ROLLBACK");
      await database.exec("SET grainline.disposable_lab = 'label_claims'");
      // Failure on the second routine must also roll back the first change.
      await database.exec("REVOKE EXECUTE ON FUNCTION public.grainline_order_seller_label_claim(text,text,text) FROM grainline_app_runtime");
      await assert.rejects(database.exec(draft), /predecessor or permissions/);
      await database.exec("ROLLBACK");
      await database.exec("GRANT EXECUTE ON FUNCTION public.grainline_order_seller_label_claim(text,text,text) TO grainline_app_runtime");
      await database.exec(draft);
      await assert.rejects(database.exec(draft), /predecessor or permissions/);
      await database.exec("ROLLBACK");

      await database.exec("BEGIN");
      const pending = await prepareClaim(database);
      const conflict = { outcome: "conflict", reason: "label_claim_active" };
      const before = await snapshot(database);
      assert.equal(await manual("seller-user-2"), null);
      assert.deepEqual(await manual(), conflict);
      assert.deepEqual(await snapshot(database), before);
      await attempt(pending, "AMBIGUOUS");
      const ambiguous = await snapshot(database);
      assert.equal(ambiguous[0].order_state.labelClaimStatus, "PROVIDER_AMBIGUOUS");
      assert.deepEqual(await manual(), conflict);
      assert.deepEqual(await snapshot(database), ambiguous);
      await recordOutcome(database, pending, "SUCCESS");
      const shipped = await snapshot(database);
      assert.equal(shipped[0].order_state.trackingNumber, "1Z999AA10123456784");
      assert.equal(shipped[0].notifications.length, 1);
      assert.equal((await manual()).outcome, "conflict");
      assert.deepEqual(await snapshot(database), shipped);
      await database.exec("ROLLBACK");

      const declined = await prepareClaim(database);
      await attempt(declined, "REJECTED");
      const released = await snapshot(database);
      assert.deepEqual(await noSelection(), { outcome: "conflict", reason: "rate_required" });
      assert.deepEqual(await snapshot(database), released);
      assert.equal((await manual()).outcome, "changed");
      const afterManual = await snapshot(database);
      assert.equal(afterManual[0].order_state.trackingNumber, "MANUAL123");
      const late = await asRuntime(database, `SELECT public.grainline_order_seller_label_claim(
        'seller-user-1', 'order-1', 'rate-1') AS result`);
      assert.equal(late.rows[0].result.reason, "state_changed");
      assert.deepEqual(await snapshot(database), afterManual);
    } finally {
      await database.close();
    }
  });

  it("adds only an immutable zone-explicit replay clock and preserves claim fencing", async () => {
    const database = await createDatabase();
    const draft = readFileSync("docs/rls-drafts/order-label-clawback-clock.sql", "utf8");
    assert.equal(draft.trimEnd(), buildOrderLabelClawbackClock().trimEnd());
    const { before, after, tag } = orderLabelClawbackClockDefinition();
    assert.equal(after.split(tag)[1], before.split(tag)[1].replace(
      "    'attemptCount', updated.\"labelClawbackRetryCount\"",
      "    'attemptCount', updated.\"labelClawbackRetryCount\",\n    'labelPurchasedAt', updated.\"labelPurchasedAt\" AT TIME ZONE 'UTC'"));
    const catalog = () => database.query(`SELECT prosrc, proacl, proowner, proconfig FROM pg_proc
      WHERE oid = 'public.grainline_order_label_clawback_claim_batch(integer)'::regprocedure`);
    try {
      const claim = await prepareClaim(database);
      await recordOutcome(database, claim, "SUCCESS");
      const previous = await catalog();
      await database.exec("BEGIN");
      await database.exec(draft.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));
      const current = await catalog();
      assert.deepEqual({ ...current.rows[0], prosrc: null }, { ...previous.rows[0], prosrc: null });
      for (const zone of ["America/Los_Angeles", "Asia/Tokyo"]) {
        await database.exec(`SET TIME ZONE '${zone}';
          UPDATE public."Order" SET "labelPurchasedAt" = '2026-09-07T11:00:00'::timestamp,
            "labelClawbackStatus" = 'RETRY_PENDING',
            "labelClawbackNextAttemptAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 minute'
          WHERE id = 'order-1'`);
        const rows = await asRuntime(database, `SELECT public.grainline_order_label_clawback_claim_batch(1) AS result`);
        assert.equal(rows.rows[0].result.length, 1);
        assert.equal(new Date(rows.rows[0].result[0].labelPurchasedAt).toISOString(), "2026-09-07T11:00:00.000Z");
        const empty = await asRuntime(database, `SELECT public.grainline_order_label_clawback_claim_batch(1) AS result`);
        assert.deepEqual(empty.rows[0].result, []);
      }
      await database.exec("ROLLBACK");
      assert.deepEqual((await catalog()).rows, previous.rows);
      await assert.rejects(asRuntime(database, `SELECT public.grainline_order_label_clawback_claim_batch(0)`), /limit is invalid/);
      await database.exec(`GRANT EXECUTE ON FUNCTION public.grainline_order_label_clawback_claim_batch(integer) TO PUBLIC`);
      await assert.rejects(database.exec(draft), /before authority drifted/);
      await database.exec("ROLLBACK");
    } finally { await database.close(); }
  });

  it("rejects changed predecessor bodies without replacing them", async () => {
    const database = await createDatabase();
    try {
      const { before } = orderLabelClawbackClockDefinition();
      await database.exec(before.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION")
        .replace("DECLARE", "-- unexpected source\nDECLARE"));
      await assert.rejects(database.exec(buildOrderLabelClawbackClock()), /before authority drifted/);
      await database.exec("ROLLBACK");
      const unchanged = await database.query(`SELECT prosrc FROM pg_proc
        WHERE oid = 'public.grainline_order_label_clawback_claim_batch(integer)'::regprocedure`);
      assert.match(unchanged.rows[0].prosrc, /unexpected source/);
    } finally { await database.close(); }
  });

  it("reproduces historical NULL success fallthrough and clawback failure mutation", async () => {
    const database = await createDatabase({ corrected: false });
    try {
      const claim = await prepareClaim(database);
      const recorded = (await recordOutcome(database, claim, null)).rows[0].result;
      assert.equal(recorded.outcome, "recorded");
      const failed = (await finalizeOutcome(database, claim, recorded.clawbackGeneration, null)).rows[0].result;
      assert.equal(failed.outcome, "recorded_failure");
    } finally { await database.close(); }
  });

  if (corrected) it("rejects malformed outcomes without any Order, audit or Notification mutation", async () => {
    const database = await createDatabase();
    try {
      const claim = await prepareClaim(database);
      const before = await snapshot(database);
      for (const outcome of [null, "", "success", "SUCCESS ", "FAILED"]) {
        await assert.rejects(recordOutcome(database, claim, outcome),
          /Order label provider result input is invalid/);
        assert.deepEqual(await snapshot(database), before);
      }
      const recorded = (await recordOutcome(database, claim, "SUCCESS")).rows[0].result;
      assert.equal(recorded.outcome, "recorded");
      const afterSuccess = await snapshot(database);
      for (const outcome of [null, "", "failed", "FAILED ", "AMBIGUOUS"]) {
        await assert.rejects(finalizeOutcome(database, claim, recorded.clawbackGeneration, outcome),
          /Order label clawback result input is invalid/);
        assert.deepEqual(await snapshot(database), afterSuccess);
      }
      assert.equal((await finalizeOutcome(database, claim, recorded.clawbackGeneration, "FAILED"))
        .rows[0].result.outcome, "recorded_failure");
    } finally { await database.close(); }
  });

  it("refuses source or public execution drift atomically before replacing either function", async () => {
    for (const drift of ["source", "acl"]) {
      const database = await createDatabase({ corrected: false });
      try {
        const [first, second] = orderLabelOutcomeDefinitions();
        if (drift === "source") {
          await database.exec(second.before.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION")
            .replace(`AS ${second.tag}`, `AS ${second.tag}\n-- unexpected source`));
        } else {
          await database.exec(`GRANT EXECUTE ON FUNCTION public.${second.name}(${second.args}) TO PUBLIC`);
        }
        const before = await database.query(`SELECT prosrc FROM pg_catalog.pg_proc
          WHERE oid = $1::regprocedure`, [`public.${first.name}(${first.args})`]);
        await assert.rejects(database.exec(outcomeCorrection), /Order label outcome before authority drifted/);
        await database.exec("ROLLBACK");
        assert.deepEqual(await database.query(`SELECT prosrc FROM pg_catalog.pg_proc
          WHERE oid = $1::regprocedure`, [`public.${first.name}(${first.args})`]), before);
      } finally { await database.close(); }
    }
  });

  it("rejects incomplete legacy packages and replaces rather than accumulates quotes", async () => {
    const database = await createDatabase();
    try {
      const legacy = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight(
          'seller-user-2', 'order-2'
        ) AS result
      `);
      assert.equal(legacy.rows[0].result.outcome, "ready");
      assert.equal(legacy.rows[0].result.packageSource, "LEGACY_LIVE");
      await database.exec(`DELETE FROM public."Listing" WHERE id = 'listing-1'`);
      await database.exec(`
        INSERT INTO public."OrderItem" (
          id, "orderId", "listingId", quantity, "listingSnapshot"
        ) VALUES ('item-3', 'order-2', 'missing-listing', 1, NULL)
      `);
      const defaultedLegacy = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight(
          'seller-user-2', 'order-2'
        ) AS result
      `);
      assert.equal(defaultedLegacy.rows[0].result.outcome, "ready");
      assert.equal(Number(defaultedLegacy.rows[0].result.packageWeightGrams), 2000);
      await database.exec(`
        UPDATE public."SellerProfile"
           SET "defaultPkgWeightGrams" = NULL,
               "defaultPkgLengthCm" = NULL,
               "defaultPkgWidthCm" = NULL,
               "defaultPkgHeightCm" = NULL
         WHERE id = 'seller-2'
      `);
      const missingLegacy = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight(
          'seller-user-2', 'order-2'
        ) AS result
      `);
      assert.equal(missingLegacy.rows[0].result.reason, "package_missing");

      await database.exec(`
        INSERT INTO public."Listing" (
          id, "packagedWeightGrams", "packagedLengthCm",
          "packagedWidthCm", "packagedHeightCm"
        ) VALUES ('listing-1', 900, 19, 14, 9)
      `);
      for (const [shipment, rate] of [["shipment-a", "rate-a"], ["shipment-b", "rate-b"]]) {
        const replaced = await asRuntime(database, `
          SELECT public.grainline_order_seller_label_quote_replace(
            'seller-user-1', 'order-1', '${shipment}',
            '[{"objectId":"${rate}","amountCents":725,"currency":"usd","label":"UPS Ground","carrier":"UPS","service":"Ground"}]'::jsonb
          ) AS result
        `);
        assert.equal(replaced.rows[0].result.outcome, "changed");
      }
      const quotes = await database.query(`
        SELECT pg_catalog.count(*)::integer AS count,
               pg_catalog.min("shipmentId") AS shipment
          FROM public."OrderShippingRateQuote"
         WHERE "orderId" = 'order-1'
      `);
      assert.deepEqual(quotes.rows, [{ count: 1, shipment: "shipment-b" }]);

      await database.exec(`
        UPDATE public."Order" SET "shipToLine1" = '   ' WHERE id = 'order-1'
      `);
      const invalidAddress = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight(
          'seller-user-1', 'order-1'
        ) AS result
      `);
      assert.equal(invalidAddress.rows[0].result.reason, "address_missing");
    } finally { await database.close(); }
  });

  it("derives package facts and binds quote, claim, provider result, and download", async () => {
    const database = await createDatabase();
    try {
      const preflight = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight('seller-user-1', 'order-1') AS result
      `);
      assert.equal(preflight.rows[0].result.outcome, "ready");
      assert.equal(Number(preflight.rows[0].result.packageWeightGrams), 1800);
      assert.equal(preflight.rows[0].result.packageSource, "CHECKOUT_SNAPSHOT");

      const quote = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_quote_replace(
          'seller-user-1', 'order-1', 'shipment-1',
          '[{"objectId":"rate-1","amountCents":725,"currency":"usd","label":"UPS Ground","carrier":"UPS","service":"Ground"}]'::jsonb
        ) AS result
      `);
      assert.equal(quote.rows[0].result.outcome, "changed");

      const claim = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_claim(
          'seller-user-1', 'order-1', 'rate-1'
        ) AS result
      `);
      assert.equal(claim.rows[0].result.outcome, "claimed");
      assert.equal(claim.rows[0].result.amountCents, 725);

      const record = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_provider_record(
          'seller-user-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}, 'SUCCESS', 'txn-1',
          'https://labels.example.test/label.pdf', 'rate-1', 725, 'usd',
          'UPS', '1Z999AA10123456784', NULL
        ) AS result
      `);
      assert.equal(record.rows[0].result.outcome, "recorded");
      assert.equal(record.rows[0].result.clawbackStatus, "RETRYING");
      const recordedRecovery = await database.query(`
        SELECT public.grainline_order_label_ambiguous_claim_read(
          'staff-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}
        ) AS result
      `);
      assert.equal(recordedRecovery.rows[0].result.outcome, "recorded");
      assert.equal(recordedRecovery.rows[0].result.transactionId, "txn-1");
      assert.equal(recordedRecovery.rows[0].result.clawbackStatus, "RETRYING");
      const audit = await database.query(`
        SELECT action, metadata
          FROM public."SystemAuditLog"
         WHERE id = '${record.rows[0].result.auditLogId}'
      `);
      assert.equal(audit.rows[0].action, "ORDER_FULFILLMENT_TRANSITION");
      assert.equal(audit.rows[0].metadata.action, "shipped");
      assert.equal(audit.rows[0].metadata.newStatus, "SHIPPED");
      assert.equal(audit.rows[0].metadata.trackingCarrier, "UPS");

      const notification = await database.query(`
        SELECT "userId", "relatedUserId", type::text, title, body, link,
               "sourceType", "sourceId", "dedupKey"
          FROM public."Notification"
      `);
      assert.equal(notification.rows.length, 1);
      assert.deepEqual(
        {
          userId: notification.rows[0].userId,
          relatedUserId: notification.rows[0].relatedUserId,
          type: notification.rows[0].type,
          title: notification.rows[0].title,
          body: notification.rows[0].body,
          link: notification.rows[0].link,
          sourceType: notification.rows[0].sourceType,
          sourceId: notification.rows[0].sourceId,
        },
        {
          userId: "buyer-1",
          relatedUserId: "seller-user-1",
          type: "ORDER_SHIPPED",
          title: "Your piece is on its way!",
          body: "Shipped via UPS",
          link: "/dashboard/orders/order-1",
          sourceType: "order_fulfillment",
          sourceId: record.rows[0].result.auditLogId,
        },
      );

      const replay = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_provider_record(
          'seller-user-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}, 'SUCCESS', 'txn-1',
          'https://labels.example.test/label.pdf', 'rate-1', 725, 'usd',
          'UPS', '1Z999AA10123456784', NULL
        ) AS result
      `);
      assert.equal(replay.rows[0].result.auditLogId, record.rows[0].result.auditLogId);
      const replayCounts = await database.query(`
        SELECT
          (SELECT pg_catalog.count(*) FROM public."SystemAuditLog")::integer AS audit_count,
          (SELECT pg_catalog.count(*) FROM public."Notification")::integer AS notification_count
      `);
      assert.equal(replayCounts.rows[0].audit_count, 1);
      assert.equal(replayCounts.rows[0].notification_count, 1);

      const finalized = await asRuntime(database, `
        SELECT public.grainline_order_label_clawback_finalize(
          'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration},
          ${record.rows[0].result.clawbackGeneration},
          'SUCCESS', 'trr-1', NULL
        ) AS result
      `);
      assert.equal(finalized.rows[0].result.clawbackStatus, "REVERSED");

      const download = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_download('seller-user-1', 'order-1') AS result
      `);
      assert.equal(download.rows[0].result.transactionId, "txn-1");
      assert.equal(download.rows[0].result.labelUrl, undefined);
      await assert.rejects(
        asRuntime(database, `SELECT "labelUrl" FROM public."Order" WHERE id = 'order-1'`),
        /permission denied/i,
      );
    } finally { await database.close(); }
  });

  it("records an in-flight Shippo success after a concurrent refund without marking the Order shipped", async () => {
    const database = await createDatabase();
    try {
      await database.exec(deauthorizationCorrection);
      const claim = await prepareClaim(database);
      await database.exec(`
        UPDATE public."Order"
           SET "sellerRefundId" = 're_concurrentlabel',
               "paymentRefundBlocked" = true
         WHERE id = 'order-1'
      `);
      const recorded = (await recordOutcome(database, claim, "SUCCESS")).rows[0].result;
      assert.equal(recorded.outcome, "recorded");
      assert.equal(recorded.clawbackStatus, "MANUAL_REVIEW");
      assert.equal(recorded.fulfillmentStatus, "PENDING");
      await assert.rejects(
        finalizeOutcome(database, claim, recorded.clawbackGeneration, null),
        /Order label clawback result input is invalid/,
      );

      const state = (await database.query(`
        SELECT "labelStatus"::text AS label_status,
               "fulfillmentStatus"::text AS fulfillment_status,
               "shippedAt" AS shipped_at,
               "labelClawbackStatus" AS clawback_status,
               "reviewNeeded" AS review_needed,
               "reviewNote" AS review_note
          FROM public."Order"
         WHERE id = 'order-1'
      `)).rows[0];
      assert.equal(state.label_status, "PURCHASED");
      assert.equal(state.fulfillment_status, "PENDING");
      assert.equal(state.shipped_at, null);
      assert.equal(state.clawback_status, "MANUAL_REVIEW");
      assert.equal(state.review_needed, true);
      assert.match(state.review_note, /already refunded/iu);

      const audit = (await database.query(`
        SELECT action, metadata ->> 'action' AS metadata_action
          FROM public."SystemAuditLog"
         WHERE id = $1
      `, [recorded.auditLogId])).rows[0];
      assert.deepEqual(audit, {
        action: "ORDER_LABEL_REFUND_RACE_RECORDED",
        metadata_action: "label_refund_race",
      });
      assert.equal(Number((await database.query(`
        SELECT pg_catalog.count(*) AS count FROM public."Notification"
      `)).rows[0].count), 0);
    } finally {
      await database.close();
    }
  });

  it("denies cross-seller access and rejects drifted provider money", async () => {
    const database = await createDatabase();
    try {
      const denied = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_preflight('seller-user-1', 'order-2') AS result
      `);
      assert.equal(denied.rows[0].result, null);
      const claim = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_claim('seller-user-1', 'order-1', NULL) AS result
      `);
      await assert.rejects(
        asRuntime(database, `
          SELECT public.grainline_order_seller_label_provider_record(
            'seller-user-1', 'order-1', '${claim.rows[0].result.claimId}',
            ${claim.rows[0].result.claimGeneration}, 'SUCCESS', 'txn-drift',
            'https://labels.example.test/label.pdf', 'rate-old', 901, 'usd',
            'UPS', NULL, NULL
          )
        `),
        /does not match the fixed claim/i,
      );
    } finally { await database.close(); }
  });

  it("fences ambiguous creates and lets only one worker claim a retry generation", async () => {
    const database = await createDatabase();
    try {
      const claim = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_claim('seller-user-1', 'order-1', NULL) AS result
      `);
      const ambiguous = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_provider_record(
          'seller-user-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}, 'AMBIGUOUS',
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'timeout'
        ) AS result
      `);
      assert.equal(ambiguous.rows[0].result.outcome, "ambiguous");
      const second = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_claim('seller-user-1', 'order-1', NULL) AS result
      `);
      assert.equal(second.rows[0].result.reason, "label_claim_active");

      await asRuntime(database, `
        SELECT public.grainline_order_seller_label_provider_record(
          'seller-user-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}, 'SUCCESS', 'txn-1',
          'https://labels.example.test/label.pdf', 'rate-old', 900, 'usd',
          'UPS', NULL, NULL
        )
      `);
      await database.exec(`
        UPDATE public."Order" SET "labelClawbackStatus" = 'RETRY_PENDING',
          "labelClawbackNextAttemptAt" = CURRENT_TIMESTAMP - interval '1 minute'
        WHERE id = 'order-1'
      `);
      const first = await asRuntime(database,
        `SELECT public.grainline_order_label_clawback_claim_batch(10) AS result`);
      const secondBatch = await asRuntime(database,
        `SELECT public.grainline_order_label_clawback_claim_batch(10) AS result`);
      assert.equal(first.rows[0].result.length, 1);
      assert.equal(secondBatch.rows[0].result.length, 0);
    } finally { await database.close(); }
  });

  it("keeps ambiguous release private, staff-authorized, ERROR-only and audit-backed", async () => {
    const database = await createDatabase();
    try {
      await database.exec(`
        UPDATE public."Order" SET "labelStatus" = 'EXPIRED' WHERE id = 'order-1'
      `);
      const claim = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_claim(
          'seller-user-1', 'order-1', NULL
        ) AS result
      `);
      await asRuntime(database, `
        SELECT public.grainline_order_seller_label_provider_record(
          'seller-user-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}, 'AMBIGUOUS',
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'timeout'
        )
      `);
      const forgedRelease = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_provider_record(
          'seller-user-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}, 'REJECTED',
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'not found'
        ) AS result
      `);
      assert.equal(forgedRelease.rows[0].result.reason, "stale_claim");
      await assert.rejects(
        asRuntime(database, `
          SELECT public.grainline_order_label_ambiguous_claim_read(
            'staff-1', 'order-1', '${claim.rows[0].result.claimId}',
            ${claim.rows[0].result.claimGeneration}
          )
        `),
        /permission denied/i,
      );
      const nonstaff = await database.query(`
        SELECT public.grainline_order_label_ambiguous_claim_read(
          'buyer-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}
        ) AS result
      `);
      assert.equal(nonstaff.rows[0].result, null);
      const read = await database.query(`
        SELECT public.grainline_order_label_ambiguous_claim_read(
          'staff-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}
        ) AS result
      `);
      assert.equal(read.rows[0].result.outcome, "ready");
      assert.equal(read.rows[0].result.rateObjectId, "rate-old");
      await assert.rejects(
        database.query(`
          SELECT public.grainline_order_label_ambiguous_release(
            'staff-1', 'order-1', '${claim.rows[0].result.claimId}',
            ${claim.rows[0].result.claimGeneration}, 'NO_TRANSACTION',
            '${"a".repeat(64)}'
          )
        `),
        /input is invalid/i,
      );
      const released = await database.query(`
        SELECT public.grainline_order_label_ambiguous_release(
          'staff-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}, 'PROVIDER_ERROR',
          '${"a".repeat(64)}'
        ) AS result
      `);
      assert.equal(released.rows[0].result.outcome, "released");
      const audit = await database.query(`
        SELECT action, "actorType", "actorId", metadata
          FROM public."SystemAuditLog"
         WHERE id = '${released.rows[0].result.auditLogId}'
      `);
      assert.equal(audit.rows[0].action, "ORDER_LABEL_AMBIGUOUS_RELEASED");
      assert.equal(audit.rows[0].actorType, "database_operator");
      assert.equal(audit.rows[0].actorId, "postgres");
      assert.equal(audit.rows[0].metadata.authorizingStaffUserId, "staff-1");
      assert.equal(audit.rows[0].metadata.databaseSessionUser, "postgres");
      assert.equal(audit.rows[0].metadata.providerScanSha256, "a".repeat(64));
      const recoveredRelease = await database.query(`
        SELECT public.grainline_order_label_ambiguous_claim_read(
          'staff-1', 'order-1', '${claim.rows[0].result.claimId}',
          ${claim.rows[0].result.claimGeneration}
        ) AS result
      `);
      assert.equal(recoveredRelease.rows[0].result.outcome, "released");
      assert.equal(recoveredRelease.rows[0].result.resolution, "PROVIDER_ERROR");
      assert.equal(
        recoveredRelease.rows[0].result.providerScanSha256,
        "a".repeat(64),
      );
    } finally { await database.close(); }
  });

  it("accepts exact pending or ambiguous provider success after the seller is disabled", async () => {
    for (const [index, makeAmbiguous] of [false, true].entries()) {
      const database = await createDatabase();
      try {
        const claim = await asRuntime(database, `
          SELECT public.grainline_order_seller_label_claim(
            'seller-user-1', 'order-1', NULL
          ) AS result
        `);
        if (makeAmbiguous) {
          await asRuntime(database, `
            SELECT public.grainline_order_seller_label_provider_record(
              'seller-user-1', 'order-1', '${claim.rows[0].result.claimId}',
              ${claim.rows[0].result.claimGeneration}, 'AMBIGUOUS',
              NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'timeout'
            )
          `);
        }
        await database.exec(
          `UPDATE public."User" SET banned = true WHERE id = 'seller-user-1'`,
        );
        const transactionId = `txn-late-${index}`;
        const recorded = await asRuntime(database, `
          SELECT public.grainline_order_seller_label_provider_record(
            'seller-user-1', 'order-1', '${claim.rows[0].result.claimId}',
            ${claim.rows[0].result.claimGeneration}, 'SUCCESS', '${transactionId}',
            'https://labels.example.test/late.pdf', 'rate-old', 900, 'usd',
            'UPS', NULL, NULL
          ) AS result
        `);
        assert.equal(recorded.rows[0].result.outcome, "recorded");
        assert.equal(recorded.rows[0].result.transactionId, transactionId);
      } finally { await database.close(); }
    }
  });

  it("rolls back label state when deterministic audit identities collide", async () => {
    const database = await createDatabase();
    try {
      const claim = await asRuntime(database, `
        SELECT public.grainline_order_seller_label_claim(
          'seller-user-1', 'order-1', NULL
        ) AS result
      `);
      const claimId = claim.rows[0].result.claimId;
      const generation = claim.rows[0].result.claimGeneration;
      const providerAuditId = claimId.replace(
        "order-label-claim:",
        "order-label-audit:",
      );
      await database.exec(`
        INSERT INTO public."SystemAuditLog" (
          id, "actorType", "actorId", action, "targetType", "targetId",
          metadata, "createdAt"
        ) VALUES (
          '${providerAuditId}', 'system', 'collision', 'COLLISION',
          'ORDER', 'order-1', '{}'::jsonb, CURRENT_TIMESTAMP
        )
      `);
      await assert.rejects(
        asRuntime(database, `
          SELECT public.grainline_order_seller_label_provider_record(
            'seller-user-1', 'order-1', '${claimId}', ${generation},
            'SUCCESS', 'txn-collision',
            'https://labels.example.test/collision.pdf', 'rate-old', 900,
            'usd', 'UPS', NULL, NULL
          )
        `),
        /duplicate key|unique constraint/i,
      );
      const stillPending = await database.query(`
        SELECT "labelClaimStatus" AS status, "shippoTransactionId" AS transaction
          FROM public."Order" WHERE id = 'order-1'
      `);
      assert.deepEqual(stillPending.rows, [{ status: "PROVIDER_PENDING", transaction: null }]);

      await asRuntime(database, `
        SELECT public.grainline_order_seller_label_provider_record(
          'seller-user-1', 'order-1', '${claimId}', ${generation},
          'AMBIGUOUS', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'timeout'
        )
      `);
      const releaseAuditId = claimId.replace(
        "order-label-claim:",
        "order-label-ambiguous-release:",
      );
      await database.exec(`
        INSERT INTO public."SystemAuditLog" (
          id, "actorType", "actorId", action, "targetType", "targetId",
          metadata, "createdAt"
        ) VALUES (
          '${releaseAuditId}', 'system', 'collision', 'COLLISION',
          'ORDER', 'order-1', '{}'::jsonb, CURRENT_TIMESTAMP
        );
      `);
      await assert.rejects(
        database.query(`
          SELECT public.grainline_order_label_ambiguous_release(
            'staff-1', 'order-1', '${claimId}', ${generation},
            'PROVIDER_ERROR', '${"b".repeat(64)}'
          )
        `),
        /duplicate key|unique constraint/i,
      );
      const stillAmbiguous = await database.query(`
        SELECT "labelClaimStatus" AS status
          FROM public."Order" WHERE id = 'order-1'
      `);
      assert.deepEqual(stillAmbiguous.rows, [{ status: "PROVIDER_AMBIGUOUS" }]);
    } finally { await database.close(); }
  });
});
}
