import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import yaml from "js-yaml";
import {
  assertPrivateSafeOrderRefund648Inventory,
  extractOrderRefund648InventoryQueries,
  executeOrderRefund648Inventory,
  inventoryPrerequisites,
} from "../scripts/order-refund-648-production-inventory.mjs";

const inventory = fs.readFileSync(
  "scripts/order-refund-648-production-inventory.sql",
  "utf8",
);
const productionWorkflow = fs.readFileSync(
  ".github/workflows/order-refund-648-historical-inventory-production.yml",
  "utf8",
);
const parsedProductionWorkflow = yaml.load(productionWorkflow, {
  schema: yaml.JSON_SCHEMA,
});

const {
  claimSummary,
  lostClaimSummary,
} = extractOrderRefund648InventoryQueries(inventory);

async function createDatabase() {
  const database = new PGlite();
  await database.exec(`
    CREATE TABLE public."Order" (
      id text PRIMARY KEY,
      "refundClaimId" text,
      "refundClaimGeneration" bigint,
      "refundClaimSource" text,
      "refundClaimSourceId" text,
      "refundClaimSourceGeneration" bigint,
      "refundClaimProviderAuthorizedAt" timestamp(3) without time zone,
      "sellerRefundId" text,
      "itemsSubtotalCents" integer NOT NULL,
      "shippingAmountCents" integer NOT NULL,
      "giftWrappingPriceCents" integer,
      "taxAmountCents" integer NOT NULL,
      "caseResolutionClaimId" text,
      "paidAt" timestamp DEFAULT CURRENT_TIMESTAMP,
      currency text DEFAULT 'usd',
      "stripeChargeId" text,
      "chargedTotalCents" integer,
      "refundClaimIdempotencyScope" text,
      "blockedCheckoutRefundRequiredAt" timestamp,
      "blockedCheckoutRefundRecordedAt" timestamp,
      "reviewNeeded" boolean DEFAULT false,
      "reviewNote" text
    );
    CREATE TABLE public."CaseResolutionClaim" (
      id text PRIMARY KEY, "orderId" text, status text, resolution text, "refundAmountCents" integer
    );
    CREATE TABLE public."OrderRefundReconciliation" (
      "orderId" text, "claimId" text, "claimGeneration" bigint, "idempotencyScope" text, action text
    );
    CREATE TABLE public."OrderPaymentEvent" (
      id text PRIMARY KEY,
      "orderId" text NOT NULL REFERENCES public."Order"(id),
      "eventType" text NOT NULL,
      "stripeEventId" text NOT NULL,
      "stripeObjectId" text, "stripeObjectType" text DEFAULT 'refund',
      currency text DEFAULT 'usd',
      "amountCents" integer,
      status text,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      "createdAt" timestamp(3) without time zone NOT NULL
    );
    CREATE TABLE public."StripeWebhookEvent" (
      id text PRIMARY KEY,
      "claimGeneration" bigint NOT NULL,
      "processingStartedAt" timestamp(3) without time zone,
      "processedAt" timestamp(3) without time zone,
      "lastError" text
    );

    INSERT INTO public."Order" (
      id, "refundClaimId", "refundClaimGeneration", "refundClaimSource",
      "refundClaimSourceId", "refundClaimSourceGeneration",
      "refundClaimProviderAuthorizedAt", "sellerRefundId",
      "itemsSubtotalCents", "shippingAmountCents",
      "giftWrappingPriceCents", "taxAmountCents", "caseResolutionClaimId"
    ) VALUES
      ('seller-partial', 'claim-partial', 1, 'SELLER', 'seller-user', NULL,
       CURRENT_TIMESTAMP - INTERVAL '2 hours', 'pending', 900, 100, 0, 0, NULL),
      ('seller-full', 'claim-full', 1, 'SELLER', 'seller-user', NULL,
       CURRENT_TIMESTAMP - INTERVAL '2 hours', 'pending', 900, 100, 0, 0, NULL),
      ('blocked-processed', 'claim-processed', 1, 'BLOCKED_CHECKOUT',
       'evt-processed', 1, CURRENT_TIMESTAMP - INTERVAL '2 hours', 'pending',
       500, 100, 0, 0, NULL),
      ('blocked-ahead', 'claim-ahead', 1, 'BLOCKED_CHECKOUT', 'evt-ahead', 1,
       CURRENT_TIMESTAMP - INTERVAL '2 hours', 'pending', 600, 100, 0, 0, NULL),
      ('lost-claim', NULL, NULL, NULL, NULL, NULL, NULL, NULL,
       700, 100, 0, 0, NULL);

    INSERT INTO public."StripeWebhookEvent" (
      id, "claimGeneration", "processingStartedAt", "processedAt", "lastError"
    ) VALUES
      ('evt-processed', 1, NULL, CURRENT_TIMESTAMP,
       'payment evidence is immutable'),
      ('evt-ahead', 2, NULL, CURRENT_TIMESTAMP, NULL);

    INSERT INTO public."OrderPaymentEvent" (
      id, "orderId", "eventType", "stripeEventId", "amountCents", status,
      metadata, "createdAt"
    ) VALUES
      ('payment-partial', 'seller-partial', 'REFUND', 'evt_partial', 400,
       'succeeded', '{"totalRefundedCents":400}'::jsonb, CURRENT_TIMESTAMP),
      ('payment-full', 'seller-full', 'REFUND', 'evt_full', 500, 'succeeded',
       '{"totalRefundedCents":1000}'::jsonb, CURRENT_TIMESTAMP),
      ('payment-processed', 'blocked-processed', 'REFUND', 'evt_processed_refund',
       600, 'succeeded', '{"totalRefundedCents":600}'::jsonb, CURRENT_TIMESTAMP),
      ('payment-ahead', 'blocked-ahead', 'REFUND', 'evt_ahead_refund', 700,
       'succeeded', '{"totalRefundedCents":700}'::jsonb, CURRENT_TIMESTAMP),
      ('payment-lost', 'lost-claim', 'REFUND', 'evt_lost', 800, 'succeeded',
       '{"totalRefundedCents":800,"pendingLocalRefundLock":true}'::jsonb,
       CURRENT_TIMESTAMP);
  `);
  await database.exec(`
    UPDATE public."Order" SET "stripeChargeId"='ch_fixture',
      "chargedTotalCents"="itemsSubtotalCents"+"shippingAmountCents",
      "refundClaimIdempotencyScope"=CASE "refundClaimSource" WHEN 'SELLER' THEN 'seller-refund:'
        ELSE 'blocked-checkout-refund:' END || "refundClaimId" || ':FULL:' || ("itemsSubtotalCents"+"shippingAmountCents");
    UPDATE public."OrderPaymentEvent" SET "stripeObjectId"='re_fixture',
      metadata=metadata || jsonb_build_object('stripeEventType','charge.refunded',
        'chargeId','ch_fixture','latestRefundId','re_fixture','latestRefundAmountCents',"amountCents");
  `);
  return database;
}

test("aggregate inventory requires enough signed refund cents and classifies recovery state", async () => {
  const database = await createDatabase();
  try {
    const rows = (await database.query(claimSummary)).rows;
    const byClass = new Map(rows.map((row) => [row.repair_class, row]));
    assert.equal(byClass.get("REVIEW_CUMULATIVE_ONLY")?.orders, 1);
    assert.equal(Number(
      byClass.get("REVIEW_CUMULATIVE_ONLY")?.provider_peak_cents,
    ), 1000);
    assert.equal(
      byClass.get("B_NOT_PROVEN_648_STRIPE_INSPECTION_DECIDES")?.orders,
      1,
    );
    assert.equal(Number(
      byClass.get("B_NOT_PROVEN_648_STRIPE_INSPECTION_DECIDES")
        ?.provider_peak_cents,
    ), 400);
    assert.equal(byClass.get("C_ENGINEERING_SOURCE_EVENT_PROCESSED")?.orders, 1);
    assert.equal(
      byClass.get("C_ENGINEERING_SOURCE_EVENT_GENERATION_MISMATCH")?.orders,
      1,
    );
    assert.equal(
      byClass.get("C_ENGINEERING_SOURCE_EVENT_PROCESSED")
        ?.source_event_failed_with_648,
      true,
    );
  } finally {
    await database.close();
  }
});

test("a cumulative charge snapshot cannot prove an individual full refund", async () => {
  const db = await createDatabase();
  try {
    const classify = async () => (await db.query(claimSummary)).rows
      .find(row => row.claim_source === "SELLER" && Number(row.provider_peak_cents) === 1000)?.repair_class;
    assert.equal(await classify(), "REVIEW_CUMULATIVE_ONLY");
    await db.exec(`UPDATE public."OrderPaymentEvent" SET "amountCents"=1000,
      metadata=metadata || '{"latestRefundAmountCents":1000}'::jsonb WHERE id='payment-full'`);
    assert.equal(await classify(), "REVIEW_INDIVIDUAL_SUCCESS");
    for (const status of ["pending", "requires_action", "refunded", null]) {
      await db.query('UPDATE public."OrderPaymentEvent" SET status=$1 WHERE id=$2', [status, "payment-full"]);
      assert.equal(await classify(), "REVIEW_CUMULATIVE_ONLY");
    }
    await db.exec(`UPDATE public."OrderPaymentEvent" SET status='succeeded', currency='eur' WHERE id='payment-full'`);
    assert.equal(await classify(), "REVIEW_CUMULATIVE_ONLY");
    await db.exec(`UPDATE public."Order" SET "chargedTotalCents"=1500 WHERE id='seller-full'`);
    assert.equal(await classify(), "REVIEW_AMOUNT_CONFLICT");
    await db.exec(`UPDATE public."Order" SET "chargedTotalCents"=NULL WHERE id='seller-full'`);
    assert.equal(await classify(), "REVIEW_MISSING_CHARGE");
    await db.exec(`UPDATE public."Order" SET "chargedTotalCents"=1000 WHERE id='seller-full';
      UPDATE public."OrderPaymentEvent" SET currency='usd', metadata=metadata || '{"chargeId":"ch_other"}'
      WHERE id='payment-full'`);
    assert.equal(await classify(), "REVIEW_CUMULATIVE_ONLY");
    await db.exec(`UPDATE public."OrderPaymentEvent" SET metadata=metadata ||
      '{"chargeId":"ch_fixture","totalRefundedCents":9999999999999999999999}' WHERE id='payment-full'`);
    assert.equal(await classify(), "REVIEW_CUMULATIVE_ONLY");
    await db.exec(`UPDATE public."OrderPaymentEvent" SET metadata=metadata ||
      '{"totalRefundedCents":1010}' WHERE id='payment-full'`);
    assert.ok((await db.query(claimSummary)).rows.some(row => row.repair_class === "REVIEW_EXCESS"));
  } finally {
    await db.close();
  }
});

test("a receipt on the same order cannot conceal a different refund", async () => {
  const db = await createDatabase();
  try {
    await db.exec(`INSERT INTO public."OrderPaymentEvent"
      (id,"orderId","eventType","stripeEventId","stripeObjectId","amountCents",status,metadata,"createdAt")
      VALUES ('local','lost-claim','REFUND','local:seller_refund_recorded:re_other','re_other',800,
        'succeeded','{"localAction":"SELLER_REFUND_RECORDED"}',CURRENT_TIMESTAMP)`);
    assert.equal((await db.query(lostClaimSummary)).rows.length, 1);
    await db.exec(`UPDATE public."OrderPaymentEvent" SET "stripeObjectId"='re_fixture',
      "stripeEventId"='local:seller_refund_recorded:re_fixture' WHERE id='local'`);
    const unmatched = async () => Number((await executeOrderRefund648Inventory(db, process.cwd()))
      .amountSummary[0].unmatched_success_orders);
    assert.deepEqual((await db.query(lostClaimSummary)).rows, []);
    assert.equal(await unmatched(), 4);
    await db.exec(`UPDATE public."OrderPaymentEvent" SET currency='eur' WHERE id='local'`);
    assert.equal((await db.query(lostClaimSummary)).rows.length, 1);
    assert.equal(await unmatched(), 5);
    await db.exec(`UPDATE public."OrderPaymentEvent" SET currency='USD' WHERE id='local'`);
    assert.equal(await unmatched(), 4);
    await db.exec(`UPDATE public."OrderPaymentEvent" SET "amountCents"=799 WHERE id='local'`);
    assert.equal((await db.query(lostClaimSummary)).rows.length, 1);
  } finally {
    await db.close();
  }
});

test("lost-claim summary emits aggregates without identifiers", async () => {
  const database = await createDatabase();
  try {
    const rows = (await database.query(lostClaimSummary)).rows;
    assert.equal(rows.length, 1);
    assert.deepEqual({
      ...rows[0],
      provider_peak_cents: Number(rows[0].provider_peak_cents),
    }, {
      refund_sentinel_cleared: true,
      staff_case_refund_claim_in_flight: false,
      orders: 1,
      provider_peak_cents: 800,
    });
    assert.doesNotMatch(lostClaimSummary, /SELECT\s+orders\.id\s+AS/iu);
  } finally {
    await database.close();
  }
});

test("the complete inventory script executes without mutating rows", async () => {
  const database = await createDatabase();
  try {
    const before = (await database.query(`
      SELECT count(*)::integer AS count FROM public."Order"
    `)).rows[0].count;
    await database.exec(inventory);
    const after = (await database.query(`
      SELECT count(*)::integer AS count FROM public."Order"
    `)).rows[0].count;
    assert.equal(after, before);
  } finally {
    await database.close();
  }
});

test("paid order buckets stay disjoint while claim and receipt counts overlap", async () => {
  const db = await createDatabase();
  try {
    await db.exec(`
      UPDATE public."Order" SET "itemsSubtotalCents"=0, "chargedTotalCents"=NULL WHERE id='seller-partial';
      UPDATE public."Order" SET "chargedTotalCents"=NULL WHERE id='seller-full';
      UPDATE public."Order" SET "chargedTotalCents"=601, "blockedCheckoutRefundRequiredAt"=now(),
        "reviewNeeded"=true, "reviewNote"='An unrelated note' WHERE id='blocked-processed';
      UPDATE public."Order" SET "paidAt"=NULL WHERE id='blocked-ahead';
      UPDATE public."Order" SET "caseResolutionClaimId"='case' WHERE id='lost-claim';
      INSERT INTO public."CaseResolutionClaim" VALUES ('case','lost-claim','PROVIDER_RECORDED','REFUND_PARTIAL',400);
      INSERT INTO public."OrderPaymentEvent" SELECT 'copy',"orderId","eventType",'evt_repeat',
         "stripeObjectId","stripeObjectType",currency,"amountCents",status,metadata,"createdAt"
        FROM public."OrderPaymentEvent" WHERE id='payment-lost';
      INSERT INTO public."OrderRefundReconciliation" VALUES
        ('seller-full','claim-full',2,'seller-refund:claim-full:FULL:1000','CONFIRMED_PROVIDER_EFFECT');
    `);
    const report = await executeOrderRefund648Inventory(db, process.cwd());
    assert.equal(report.lostClaimSummary[0].orders, 1);
    assert.equal(report.lostClaimSummary[0].staff_case_refund_claim_in_flight, true);
    const counts = Object.fromEntries(Object.entries(report.amountSummary[0]).map(([k, v]) => [k, Number(v)]));
    assert.equal(counts.claim_amount_conflicts, 0);
    await db.exec(`UPDATE public."CaseResolutionClaim" SET resolution='REFUND_FULL'`);
    const mismatches = async () => Number((await executeOrderRefund648Inventory(db, process.cwd()))
      .amountSummary[0].claim_amount_conflicts);
    assert.equal(await mismatches(), 1, "a $4 full claim against an $8 purchase is inconsistent");
    await db.exec(`UPDATE public."CaseResolutionClaim" SET resolution='REFUND_PARTIAL',"refundAmountCents"=801`);
    assert.equal(await mismatches(), 1);
    await db.exec(`UPDATE public."Order" SET "refundClaimIdempotencyScope"='stale' WHERE id='blocked-processed'`);
    assert.equal(await mismatches(), 2);
    assert.deepEqual(counts, {
      paid_orders: 4, missing_subtotal: 1, missing_total: 1, amount_conflicts: 1, matching_totals: 1,
      active_seller_claims: 2, active_blocked_claims: 1, active_case_claims: 1, case_recorded_unfinished: 1,
      conflict_active_claims: 1, confirmed_active_claims: 0, outstanding_blocked: 1, missing_review_marker: 1,
      unmatched_success_orders: 4, claim_amount_conflicts: 0, active_missing_subtotal: 1, active_missing_total: 1,
    });
    await db.exec(`
      UPDATE public."OrderRefundReconciliation" SET "claimGeneration"=1;
      UPDATE public."Order" SET "reviewNote"='Order was held for staff review.' WHERE id='blocked-processed';
      UPDATE public."CaseResolutionClaim" SET status='FINALIZED';
    `);
    const [next] = (await executeOrderRefund648Inventory(db, process.cwd())).amountSummary;
    assert.equal(Number(next.confirmed_active_claims), 1);
    assert.equal(Number(next.missing_review_marker), 0);
    assert.equal(Number(next.active_case_claims), 0);
    await db.exec(`UPDATE public."Order" SET "paidAt"=NULL`);
    const [empty] = (await executeOrderRefund648Inventory(db, process.cwd())).amountSummary;
    assert.ok(Object.values(empty).every(value => Number(value) === 0));
  } finally {
    await db.close();
  }
});

test("aggregate evidence rejects unexpected fields and private labels without echoing them", async () => {
  const db = await createDatabase();
  try {
    const valid = await executeOrderRefund648Inventory(db, process.cwd());
    assert.doesNotThrow(() => assertPrivateSafeOrderRefund648Inventory(valid));
    for (const mutate of [
      x => x.privateId = "private-id",
      x => x.claimSummary[0].order_id = "private-id",
      x => x.claimSummary[0].claim_source = "private-id",
      x => x.claimSummary[0].repair_class = "private-id",
      x => x.lostClaimSummary[0].provider_peak_cents = "private-id",
      x => x.amountSummary[0].missing_total = ["5"],
      x => x.amountSummary[0].matching_totals = 3,
      x => x.amountSummary[0].paid_orders = -1,
      x => x.amountSummary.push(x.amountSummary[0]),
    ]) {
      const bad = structuredClone(valid);
      mutate(bad);
      assert.throws(() => assertPrivateSafeOrderRefund648Inventory(bad),
        error => error.code === "ERR_ASSERTION" && !error.message.includes("private-id"));
    }
  } finally {
    await db.close();
  }
});

test("inventory source and prerequisite ledger hashes match the reviewed files", () => {
  const digest = path => createHash("sha256").update(fs.readFileSync(path)).digest("hex");
  assert.equal(inventoryPrerequisites.size, 2);
  for (const [name, checksum] of inventoryPrerequisites) {
    assert.equal(digest(`prisma/migrations/${name}/migration.sql`), checksum);
  }
  for (const extension of ["sql", "mjs"]) {
    const file = `scripts/order-refund-648-production-inventory.${extension}`;
    assert.ok(productionWorkflow.includes(`"${digest(file)}  ${file}"`));
  }
});

test("Production workflow binds exact main and preserves aggregate evidence without logging it", () => {
  const workflow = productionWorkflow;
  assert.ok(parsedProductionWorkflow.on.workflow_dispatch);
  assert.equal(parsedProductionWorkflow.jobs.inspect.environment, "Production");
  assert.match(workflow, /environment: Production/u);
  assert.match(workflow, /Bind inspection to exact main and completed push CI/u);
  assert.match(workflow, /run-read-only-order-refund-648-inventory/u);
  assert.match(workflow, /scripts\/order-refund-648-production-inventory\.mjs/u);
  assert.match(workflow, /production-database-inspections/u);
  assert.match(workflow, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/u);
  assert.doesNotMatch(workflow, /cat .*order-refund-648-production-inventory/u);
  assert.doesNotMatch(workflow, /prisma migrate deploy/u);
});

test("Production binding rejects a non-green required exact-main workflow", async () => {
  const script = parsedProductionWorkflow.jobs.inspect.steps.find(
    (step) => step.name === "Bind inspection to exact main and completed push CI",
  ).with.script;
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const sha = "a".repeat(40);
  const runs = [
    [201, "CI", ".github/workflows/ci.yml", "success"],
    [202, "Account Deletion Worker Bootstrap Proof", ".github/workflows/account-deletion-worker-bootstrap-proof.yml", "success"],
    [203, "Order Staff Bootstrap Proof", ".github/workflows/order-staff-bootstrap-proof.yml", "success"],
    [204, "Order Paid Repair Lock Proof", ".github/workflows/order-paid-repair-lock-proof.yml", "failure"],
    [205, "Order Account Deletion Concurrency Proof", ".github/workflows/order-account-deletion-concurrency-proof.yml", "success"],
  ].map(([id, name, workflowPath, conclusion]) => ({
    id,
    name,
    path: workflowPath,
    event: "push",
    head_branch: "main",
    head_sha: sha,
    status: "completed",
    conclusion,
  }));
  const github = {
    rest: {
      repos: { getBranch: async () => ({ data: { commit: { sha } } }) },
      actions: {
        getWorkflowRun: async () => ({ data: {
          name: "CI",
          event: "push",
          head_branch: "main",
          head_sha: sha,
          status: "completed",
          conclusion: "success",
        } }),
        listWorkflowRunsForRepo: () => {},
      },
    },
    paginate: async () => runs,
  };
  await assert.rejects(
    new AsyncFunction("github", "context", "process", script)(
      github,
      { sha, repo: { owner: "test", repo: "grainline" } },
      { env: {
        REVIEWED_RELEASE_COMMIT: sha,
        REVIEWED_MAIN_CI_RUN_ID: "101",
      } },
    ),
    /Exact-main push workflows are not all green/u,
  );
  runs[3].conclusion = "success";
  await assert.doesNotReject(
    new AsyncFunction("github", "context", "process", script)(
      github,
      { sha, repo: { owner: "test", repo: "grainline" } },
      { env: {
        REVIEWED_RELEASE_COMMIT: sha,
        REVIEWED_MAIN_CI_RUN_ID: "101",
      } },
    ),
  );
});
