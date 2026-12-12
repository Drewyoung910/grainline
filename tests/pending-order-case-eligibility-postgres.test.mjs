import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const predecessorPath =
  "prisma/migrations/20260928010000_correct_order_deauthorized_case_access/migration.sql";
const migrationPath =
  "prisma/migrations/20261130010000_correct_pending_order_case_eligibility/migration.sql";

function functionDefinition(sql, name) {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  const closing = `$${name}$;`;
  const end = sql.indexOf(closing, start);
  assert.ok(start >= 0 && end > start, `${name} definition is missing`);
  return sql.slice(start, end + closing.length);
}

function functionSource(sql, name) {
  const definition = functionDefinition(sql, name);
  const opening = `AS $${name}$`;
  return definition.slice(
    definition.indexOf(opening) + opening.length,
    definition.indexOf(`$${name}$;`),
  );
}

const predecessor = readFileSync(predecessorPath, "utf8");
const migration = readFileSync(migrationPath, "utf8");

test("the additive correction changes only the PENDING delivery fence", () => {
  const before = functionSource(predecessor, "grainline_case_open");
  const after = functionSource(migration, "grainline_case_open");
  const oldFence = `  IF locked_order."fulfillmentStatus"
       = 'PENDING'::public."FulfillmentStatus"
     AND NOT locked_seller.banned
     AND locked_seller."deletedAt" IS NULL
     AND locked_order."sellerDeauthorizedAt" IS NULL
     AND NOT locked_order."reviewNeeded" THEN`;
  const newFence = `  IF locked_order."fulfillmentStatus"
       = 'PENDING'::public."FulfillmentStatus"
     AND (
       locked_order."estimatedDeliveryDate" IS NULL
       OR locked_order."estimatedDeliveryDate" >= transition_at
     )
     AND NOT locked_seller.banned
     AND locked_seller."deletedAt" IS NULL
     AND locked_order."sellerDeauthorizedAt" IS NULL
     AND NOT locked_order."reviewNeeded" THEN`;

  assert.equal(before.split(oldFence).length - 1, 1);
  assert.equal(after, before.replace(oldFence, newFence));
  assert.equal(
    createHash("sha256").update(after).digest("hex"),
    "929928090f5b50b718cd4e09f2d8f0ffab72343ba5b5d0c971e9a7110be063d2",
  );
  assert.doesNotMatch(migration, /ALTER TABLE|CREATE POLICY|DROP FUNCTION/iu);
  assert.doesNotMatch(migration, /production|workflow_dispatch|DATABASE_URL/u);

  const buyerPage = readFileSync(
    "src/app/dashboard/orders/[id]/page.tsx",
    "utf8",
  );
  const terms = readFileSync("src/app/terms/page.tsx", "utf8");
  assert.match(
    buyerPage,
    /const deliveryPassed = status === "PENDING"\s*\? order\.estimatedDeliveryDate != null && order\.estimatedDeliveryDate < now\s*: order\.estimatedDeliveryDate == null \|\| order\.estimatedDeliveryDate <= now/u,
  );
  assert.match(
    terms,
    /Buyers may open a case after the estimated delivery date has passed/u,
  );
  assert.match(
    terms,
    /within <strong>30 days<\/strong> of the estimated delivery date/u,
  );
});

test("CI proves and isolates the correction before historical staged deploys", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  const preserve = workflow.indexOf(
    "Preserve full-chain sources for post-isolation tests",
  );
  const proof = workflow.indexOf(
    "Prove pending-order Case eligibility correction source package",
  );
  const isolation = workflow.indexOf(
    "Isolate pending-order Case correction from historical release guards",
  );
  const firstHistoricalDeploy = workflow.indexOf("npx prisma migrate deploy");
  const finalRestore = workflow.lastIndexOf(
    '"$case_holding/migration"',
  );
  assert.ok(
    preserve >= 0 &&
      preserve < proof &&
      proof < isolation &&
      isolation < firstHistoricalDeploy,
    "the correction must be proved and removed before the first staged historical deploy",
  );
  assert.ok(
    finalRestore > firstHistoricalDeploy,
    "the correction must return only for the final complete-chain rebuild",
  );
});

test("disposable PostgreSQL proves the corrected eligibility and all retained fences", async () => {
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE ROLE grainline_app_runtime;
      CREATE TYPE public."FulfillmentStatus" AS ENUM (
        'PENDING', 'SHIPPED', 'READY_FOR_PICKUP', 'DELIVERED', 'PICKED_UP'
      );
      CREATE TYPE public."LabelStatus" AS ENUM ('PENDING', 'PURCHASED');
      CREATE TYPE public."CaseStatus" AS ENUM (
        'OPEN', 'IN_DISCUSSION', 'PENDING_CLOSE', 'UNDER_REVIEW', 'RESOLVED', 'CLOSED'
      );
      CREATE TYPE public."CaseReason" AS ENUM (
        'NOT_RECEIVED', 'NOT_AS_DESCRIBED', 'DAMAGED', 'WRONG_ITEM', 'OTHER'
      );
      CREATE TYPE public."CaseResolution" AS ENUM (
        'DISMISSED', 'REFUND_FULL', 'REFUND_PARTIAL'
      );
      CREATE TYPE public."CaseMessageAuthorKind" AS ENUM ('BUYER', 'SELLER', 'STAFF');

      CREATE TABLE public."User" (
        id text PRIMARY KEY,
        banned boolean NOT NULL DEFAULT false,
        "deletedAt" timestamp(3) without time zone
      );
      CREATE TABLE public."SellerProfile" (
        id text PRIMARY KEY,
        "userId" text NOT NULL
      );
      CREATE TABLE public."Listing" (
        id text PRIMARY KEY,
        "sellerId" text NOT NULL
      );
      CREATE TABLE public."Order" (
        id text PRIMARY KEY,
        "buyerId" text NOT NULL,
        "paidAt" timestamp(3) without time zone,
        "fulfillmentStatus" public."FulfillmentStatus" NOT NULL,
        "labelStatus" public."LabelStatus" NOT NULL,
        "estimatedDeliveryDate" timestamp(3) without time zone,
        "deliveredAt" timestamp(3) without time zone,
        "pickedUpAt" timestamp(3) without time zone,
        "reviewNeeded" boolean NOT NULL DEFAULT false,
        "sellerRefundId" text,
        "caseResolutionClaimId" text,
        "sellerDeauthorizedAt" timestamp(3) without time zone
      );
      CREATE TABLE public."OrderItem" (
        id text PRIMARY KEY,
        "orderId" text NOT NULL,
        "listingId" text NOT NULL
      );
      CREATE TABLE public."OrderPaymentEvent" (
        id text PRIMARY KEY,
        "orderId" text NOT NULL,
        "eventType" text NOT NULL,
        status text
      );
      CREATE TABLE public."Case" (
        id text PRIMARY KEY,
        "orderId" text UNIQUE NOT NULL,
        "buyerId" text NOT NULL,
        "sellerId" text NOT NULL,
        reason public."CaseReason" NOT NULL,
        description text NOT NULL,
        status public."CaseStatus" NOT NULL,
        resolution public."CaseResolution",
        "refundAmountCents" integer,
        "stripeRefundId" text,
        "sellerRespondBy" timestamp(3) without time zone,
        "discussionStartedAt" timestamp(3) without time zone,
        "escalateUnlocksAt" timestamp(3) without time zone,
        "buyerMarkedResolved" boolean NOT NULL DEFAULT false,
        "sellerMarkedResolved" boolean NOT NULL DEFAULT false,
        "resolvedAt" timestamp(3) without time zone,
        "resolvedById" text,
        "openedByPaymentEventId" text,
        "createdAt" timestamp(3) without time zone NOT NULL,
        "updatedAt" timestamp(3) without time zone NOT NULL
      );
      CREATE TABLE public."CaseMessage" (
        id text PRIMARY KEY,
        "caseId" text NOT NULL,
        "authorId" text,
        "authorKind" public."CaseMessageAuthorKind" NOT NULL,
        body text NOT NULL,
        "createdAt" timestamp(3) without time zone NOT NULL
      );
      CREATE TABLE public."AdminAuditLog" (
        id text PRIMARY KEY,
        "adminId" text,
        action text NOT NULL,
        "targetType" text NOT NULL,
        "targetId" text NOT NULL,
        reason text,
        metadata jsonb NOT NULL,
        undone boolean NOT NULL DEFAULT false,
        "undoneAt" timestamp(3) without time zone,
        "undoneBy" text,
        "undoneReason" text,
        "createdAt" timestamp(3) without time zone NOT NULL
      );
      CREATE TABLE public."CaseOpenApplication" (
        "orderId" text PRIMARY KEY,
        "caseId" text NOT NULL,
        "buyerUserId" text NOT NULL,
        "sellerUserId" text NOT NULL,
        "openingMessageId" text NOT NULL,
        reason public."CaseReason" NOT NULL,
        "descriptionSha256" text NOT NULL,
        "auditLogId" text NOT NULL,
        "createdAt" timestamp(3) without time zone NOT NULL
      );
    `);

    await database.exec(functionDefinition(predecessor, "grainline_case_open"));
    await database.exec(`
      REVOKE ALL ON FUNCTION public.grainline_case_open(text, text, text, text)
        FROM PUBLIC, grainline_app_runtime;
      GRANT EXECUTE ON FUNCTION public.grainline_case_open(text, text, text, text)
        TO grainline_app_runtime;

      INSERT INTO public."User" (id) VALUES ('buyer'), ('seller');
      INSERT INTO public."SellerProfile" (id, "userId") VALUES ('profile', 'seller');
      INSERT INTO public."Listing" (id, "sellerId") VALUES ('listing', 'profile');

      INSERT INTO public."Order" (
        id, "buyerId", "paidAt", "fulfillmentStatus", "labelStatus",
        "estimatedDeliveryDate", "reviewNeeded", "sellerRefundId",
        "sellerDeauthorizedAt"
      ) VALUES
        ('past', 'buyer', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '2 days',
         'PENDING', 'PENDING', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '1 day', false, NULL, NULL),
        ('active-label', 'buyer', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '2 days',
         'PENDING', 'PURCHASED', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '1 day', false, NULL, NULL),
        ('future', 'buyer', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '1 day',
         'PENDING', 'PENDING', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) + INTERVAL '1 day', false, NULL, NULL),
        ('no-estimate', 'buyer', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '1 day',
         'PENDING', 'PENDING', NULL, false, NULL, NULL),
        ('refunded', 'buyer', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '2 days',
         'PENDING', 'PENDING', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '1 day', false, 're_refunded', NULL),
        ('refund-event', 'buyer', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '2 days',
         'PENDING', 'PENDING', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '1 day', false, NULL, NULL),
        ('expired', 'buyer', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '40 days',
         'PENDING', 'PENDING', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '31 days', false, NULL, NULL),
        ('deauthorized-expired', 'buyer', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '40 days',
         'PENDING', 'PENDING', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '31 days', false, NULL,
         pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '2 days'),
        ('review-future', 'buyer', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '1 day',
         'PENDING', 'PENDING', pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) + INTERVAL '1 day', true, NULL, NULL);

      INSERT INTO public."Order" (
        id, "buyerId", "paidAt", "fulfillmentStatus", "labelStatus", "estimatedDeliveryDate",
        "deliveredAt", "pickedUpAt"
      )
      SELECT example.id, 'buyer', t - INTERVAL '40 days', example.status::public."FulfillmentStatus",
             'PENDING', t + estimate, t + delivered, t + picked_up
        FROM (SELECT pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) AS t) AS clock
       CROSS JOIN (VALUES
         ('shipped-no-date', 'SHIPPED', NULL, NULL, NULL),
         ('ready-no-date', 'READY_FOR_PICKUP', NULL, NULL, NULL),
         ('delivered-recent', 'DELIVERED', INTERVAL '-34 days', INTERVAL '-1 day', NULL),
         ('pickup-old', 'PICKED_UP', INTERVAL '-5 days', NULL, INTERVAL '-31 days'),
         ('delivered-early', 'DELIVERED', INTERVAL '1 day', INTERVAL '-1 day', NULL),
         ('pickup-early', 'PICKED_UP', INTERVAL '1 day', NULL, INTERVAL '-1 day')
       ) AS example(id, status, estimate, delivered, picked_up);

      INSERT INTO public."OrderItem" (id, "orderId", "listingId")
      SELECT 'item-' || source.id, source.id, 'listing'
        FROM public."Order" AS source;
      INSERT INTO public."OrderPaymentEvent" (id, "orderId", "eventType", status)
      VALUES ('refund-event-row', 'refund-event', 'REFUND', 'succeeded');
    `);

    const open = (orderId, reason = "NOT_RECEIVED") =>
      database.query(
        `SELECT public.grainline_case_open(
         'buyer', $1, $2,
         'The order has not arrived after its promised delivery date.'
       ) AS result`,
        [orderId, reason],
      );

    // The last documented deployment held this correction. Keep the same
    // overdue order on both sides of the change and verify the refusal is clean.
    await assert.rejects(open("past"), /Case-open Order has not shipped/u);
    assert.equal((await database.query('SELECT id FROM public."Case"')).rows.length, 0);
    await database.exec(migration);
    assert.equal((await open("shipped-no-date")).rows[0].result.action, "created");
    assert.equal((await open("ready-no-date", "OTHER")).rows[0].result.action, "created");
    assert.equal((await open("delivered-recent", "DAMAGED")).rows[0].result.action, "created");
    await assert.rejects(open("pickup-old", "DAMAGED"), /Case-open window has closed/u);
    for (const id of ["delivered-early", "pickup-early"]) {
      await assert.rejects(open(id, "DAMAGED"), /Case-open estimated delivery is in the future/u);
    }

    const past = await open("past");
    assert.equal(past.rows[0].result.action, "created");
    assert.equal(past.rows[0].result.orderId, "past");

    await assert.rejects(
      open("active-label"),
      /Case-open label purchase is active/u,
    );
    await assert.rejects(open("future"), /Case-open Order has not shipped/u);
    await assert.rejects(
      open("no-estimate"),
      /Case-open Order has not shipped/u,
    );
    await assert.rejects(
      open("refunded"),
      /Case-open conflicts with refund or staff state/u,
    );
    await assert.rejects(
      open("refund-event"),
      /Case-open Order has refund evidence/u,
    );
    await assert.rejects(open("expired"), /Case-open window has closed/u);

    const deauthorized = await open("deauthorized-expired");
    assert.equal(deauthorized.rows[0].result.action, "created");
    const reviewNeeded = await open("review-future");
    assert.equal(reviewNeeded.rows[0].result.action, "created");

    const catalog = await database.query(`
      SELECT
        pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to(routine.prosrc, 'UTF8')),
          'hex'
        ) AS source_sha256,
        pg_catalog.has_function_privilege(
          'grainline_app_runtime', routine.oid, 'EXECUTE'
        ) AS runtime_execute,
        EXISTS (
          SELECT 1
            FROM pg_catalog.aclexplode(
                   COALESCE(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
                 ) AS acl
           WHERE acl.grantee = 0
             AND acl.privilege_type = 'EXECUTE'
        ) AS public_execute
      FROM pg_catalog.pg_proc AS routine
      WHERE routine.oid = pg_catalog.to_regprocedure(
        'public.grainline_case_open(text,text,text,text)'
      )
    `);
    assert.deepEqual(catalog.rows[0], {
      source_sha256:
        "929928090f5b50b718cd4e09f2d8f0ffab72343ba5b5d0c971e9a7110be063d2",
      runtime_execute: true,
      public_execute: false,
    });
  } finally {
    await database.close();
  }
});
