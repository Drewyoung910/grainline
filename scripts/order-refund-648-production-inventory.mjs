import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

export const ORDER_REFUND_648_MIGRATION =
  "20261015020000_repair_immutable_order_refund_recording";
export const ORDER_REFUND_648_MIGRATION_CHECKSUM =
  "765d6d8bc128759dbc2710bfa856f1dd8b0c627efaabf43e3cab9c01ad9a9ebf";

export const inventoryPrerequisites = new Map([
  [ORDER_REFUND_648_MIGRATION, ORDER_REFUND_648_MIGRATION_CHECKSUM],
  ["20261015030000_preserve_blocked_checkout_refund_witness",
    "e1cd5df8ac6f1b15c54fb1000920a0fc4c7219adc6093b1e3552a2758acb3e36"],
]);

const amountKeys = [
  "paid_orders", "missing_subtotal", "missing_total", "amount_conflicts", "matching_totals",
  "active_seller_claims", "active_blocked_claims", "active_case_claims", "case_recorded_unfinished",
  "conflict_active_claims", "confirmed_active_claims", "outstanding_blocked", "missing_review_marker",
  "unmatched_success_orders", "claim_amount_conflicts", "active_missing_subtotal", "active_missing_total",
].sort();
const categories = {
  claim_source: ["SELLER", "BLOCKED_CHECKOUT", "UNEXPECTED"],
  claim_state: ["PENDING", "AMBIGUOUS", "UNEXPECTED"],
  provider_window: ["NO_PROVIDER_CLOCK", "FUTURE_PROVIDER_CLOCK", "LT_23H", "23H_TO_25H", "GE_25H"],
  repair_class: [
    "C_STOP_LOCAL_RECORD_ALREADY_PRESENT", "C_STOP_UNEXPECTED_SENTINEL", "C_STOP_UNEXPECTED_SOURCE",
    "C_STOP_SOURCE_EVENT_MISSING", "C_WAIT_SOURCE_EVENT_IN_PROGRESS",
    "C_ENGINEERING_SOURCE_EVENT_GENERATION_MISMATCH", "C_ENGINEERING_SOURCE_EVENT_PROCESSED",
    "REVIEW_AMOUNT_CONFLICT", "REVIEW_MISSING_CHARGE", "REVIEW_EXCESS",
    "REVIEW_INDIVIDUAL_SUCCESS", "REVIEW_CUMULATIVE_ONLY", "B_NOT_PROVEN_648_STRIPE_INSPECTION_DECIDES",
  ],
};
const claimKeys = [
  "component_cents",
  "claim_source",
  "claim_state",
  "inside_648_window",
  "orders",
  "provider_ledger_rows",
  "provider_peak_cents",
  "provider_window",
  "repair_class",
  "source_event_failed_with_648",
].sort();
const lostClaimKeys = [
  "orders",
  "provider_peak_cents",
  "refund_sentinel_cleared",
  "staff_case_refund_claim_in_flight",
].sort();

function queryBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `${startMarker} query must exist`);
  return source.slice(start + startMarker.length, end).trim().replace(/;$/u, "");
}

export function extractOrderRefund648InventoryQueries(source) {
  return {
    claimSummary: queryBetween(
      source,
      "-- @query claim-summary",
      "-- @query lost-claim-summary",
    ),
    lostClaimSummary: queryBetween(
      source,
      "-- @query lost-claim-summary",
      "-- @query amount-summary",
    ),
    amountSummary: queryBetween(source, "-- @query amount-summary", "ROLLBACK;"),
  };
}

function assertAggregateInteger(value, label) {
  assert.ok((Number.isSafeInteger(value) && value >= 0) ||
    (typeof value === "string" && /^(0|[1-9][0-9]{0,18})$/u.test(value)),
    `${label} must be a nonnegative aggregate`);
}

function assertExactKeys(row, expected, label) {
  assert.ok(row && Object.keys(row).length === expected.length &&
    expected.every(key => Object.hasOwn(row, key)), `${label} emitted unexpected fields`);
}

export function assertPrivateSafeOrderRefund648Inventory(evidence) {
  assertExactKeys(evidence, ["amountSummary", "claimSummary", "lostClaimSummary"], "inventory");
  const { claimSummary, lostClaimSummary, amountSummary } = evidence;
  assert.ok(Array.isArray(amountSummary) && amountSummary.length === 1);
  const [amounts] = amountSummary;
  assertExactKeys(amounts, amountKeys, "amountSummary");
  for (const key of amountKeys) assertAggregateInteger(amounts[key], key);
  const paid = BigInt(amounts.paid_orders);
  assert.ok(amountKeys.every(key => BigInt(amounts[key]) <= paid));
  assert.ok(BigInt(amounts.missing_subtotal) + BigInt(amounts.missing_total) +
    BigInt(amounts.amount_conflicts) + BigInt(amounts.matching_totals) === paid,
    "Payment coverage must partition the paid orders");
  assert.ok(Array.isArray(claimSummary));
  assert.ok(Array.isArray(lostClaimSummary));
  for (const [index, row] of claimSummary.entries()) {
    const label = `claimSummary[${index}]`;
    assertExactKeys(row, claimKeys, label);
    assertAggregateInteger(row.orders, `${label}.orders`);
    assertAggregateInteger(row.component_cents, `${label}.component_cents`);
    assertAggregateInteger(
      row.provider_peak_cents,
      `${label}.provider_peak_cents`,
    );
    assertAggregateInteger(
      row.provider_ledger_rows,
      `${label}.provider_ledger_rows`,
    );
    assert.equal(typeof row.inside_648_window, "boolean");
    assert.equal(typeof row.source_event_failed_with_648, "boolean");
    for (const [key, allowed] of Object.entries(categories)) {
      assert.ok(allowed.includes(row[key]), `${label}.${key} is not allowlisted`);
    }
  }
  for (const [index, row] of lostClaimSummary.entries()) {
    const label = `lostClaimSummary[${index}]`;
    assertExactKeys(row, lostClaimKeys, label);
    assertAggregateInteger(row.orders, `${label}.orders`);
    assertAggregateInteger(
      row.provider_peak_cents,
      `${label}.provider_peak_cents`,
    );
    assert.equal(typeof row.refund_sentinel_cleared, "boolean");
    assert.equal(typeof row.staff_case_refund_claim_in_flight, "boolean");
  }
}

export async function executeOrderRefund648Inventory(database, repositoryRoot) {
  const source = fs.readFileSync(
    path.join(repositoryRoot, "scripts/order-refund-648-production-inventory.sql"),
    "utf8",
  );
  const queries = extractOrderRefund648InventoryQueries(source);
  const claimSummary = (await database.query(queries.claimSummary)).rows;
  const lostClaimSummary = (await database.query(queries.lostClaimSummary)).rows;
  const amountSummary = (await database.query(queries.amountSummary)).rows;
  const evidence = { claimSummary, lostClaimSummary, amountSummary };
  assertPrivateSafeOrderRefund648Inventory(evidence);
  return evidence;
}

async function main() {
  assert.equal(
    process.env.ORDER_REFUND_648_INVENTORY_CONFIRM,
    "read-only-order-refund-648-inventory",
    "exact read-only inventory confirmation is required",
  );
  assert.match(
    process.env.ORDER_REFUND_648_INVENTORY_RELEASE_COMMIT ?? "",
    /^[0-9a-f]{40}$/u,
    "exact inventory release commit is required",
  );
  assert.equal(
    process.env.ORDER_REFUND_648_INVENTORY_RELEASE_COMMIT,
    process.env.GITHUB_SHA,
    "inventory release commit must equal the checked-out commit",
  );
  const outputPath = process.env.ORDER_REFUND_648_INVENTORY_EVIDENCE_PATH;
  assert.ok(outputPath, "inventory evidence path is required");
  const repositoryRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  assert.ok(process.env.DIRECT_URL?.trim(), "explicit direct connection required");
  const client = new pg.Client({ connectionString: process.env.DIRECT_URL });
  let evidence;
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '30s'");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '60s'");
    const transaction = (await client.query(`
      SELECT current_setting('transaction_read_only') AS read_only,
        current_setting('transaction_isolation') AS isolation,
        session_user AS login,
        bool_and(NOT pg_catalog.row_security_active(t)) AS complete_visibility
      FROM unnest(ARRAY[
        'public."Order"', 'public."CaseResolutionClaim"', 'public."OrderPaymentEvent"',
        'public."OrderRefundReconciliation"', 'public."StripeWebhookEvent"'
      ]::regclass[]) AS tables(t)
    `)).rows[0];
    assert.equal(transaction.read_only, "on", "inventory transaction must be read-only");
    assert.equal(transaction.isolation, "repeatable read");
    assert.ok(transaction.login === process.env.MIGRATION_DB_ROLE && transaction.complete_visibility,
      "inventory requires the reviewed login and unfiltered visibility");
    for (const [migration, checksum] of inventoryPrerequisites) {
      const ledger = (await client.query(`
        SELECT checksum, finished_at, rolled_back_at, applied_steps_count
          FROM public._prisma_migrations
         WHERE migration_name = $1
      `, [migration])).rows;
      assert.equal(ledger.length, 1, "Inventory prerequisite migration ledger row must exist exactly once");
      assert.equal(ledger[0].checksum, checksum);
      assert.ok(ledger[0].finished_at, "Inventory prerequisite migration must be finished");
      assert.equal(ledger[0].rolled_back_at, null, "Inventory prerequisite migration must not be rolled back");
      assert.equal(Number(ledger[0].applied_steps_count), 1);
    }
    evidence = await executeOrderRefund648Inventory(client, repositoryRoot);
  } finally {
    try {
      await client.query("ROLLBACK");
    } catch {}
    await client.end();
  }
  fs.writeFileSync(outputPath, JSON.stringify({
    schemaVersion: 2,
    status: "passed",
    releaseCommit: process.env.ORDER_REFUND_648_INVENTORY_RELEASE_COMMIT,
    prerequisiteMigrations: [...inventoryPrerequisites.keys()],
    ...evidence,
  }), { mode: 0o600, flag: "wx" });
  process.stdout.write("Order refund #648 aggregate-only inventory completed.\n");
}

if (process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch(() => {
    process.stderr.write("Refund inventory failed. No result is approved for use.\n");
    process.exitCode = 1;
  });
}
