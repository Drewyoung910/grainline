import { reviewedSuccessors } from "./helpers/reviewed-shipping-sources.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import test, { after } from "node:test";
import {
  MIGRATION, MIGRATION_SHA256, HELD_MIGRATIONS, EXPECTED_SOURCE_COUNT,
  privateMessageSources, assertPrivateMessageLedger, expectedPrivateMessageRoutines,
  assertPrivateMessageCatalog, inspectPrivateMessageRelease, inspectionFailureReason,
} from "../scripts/private-message-attachments-production-inspect.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";

// CI moves some migrations aside while historical guards run; it keeps the
// complete source set at DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR. Stage that
// set (or the live tree) so the sealed 468-source count is what's checked.
const fullMigrationRoot = path.resolve(
  process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR ?? "prisma/migrations",
);
const sourceRoot = mkdtempSync(path.join(tmpdir(), "private-message-inspect-sources-"));
const stagedMigrationRoot = path.join(sourceRoot, "prisma/migrations");
mkdirSync(stagedMigrationRoot, { recursive: true });
// Later successors (usability read projections) are outside this sealed
// release's source set, as this release was outside the message-email one.
const LATER_SUCCESSOR_MIGRATIONS = new Set([
  "20261212010000_prepare_usability_read_projections",
  "20261212020000_correct_seller_refund_queue",
  "20261222010000_prepare_admin_seller_timeline",
  "20261222020000_prepare_admin_marketplace_activity",
  "20261222030000_prepare_seller_list_buyer_email_removal",
  "20261228010000_correct_catalog_in_stock_availability",
  "20261230120000_correct_shop_update_removal",
  "20261230123000_prepare_order_refund_history_readers",
  ...reviewedSuccessors(fullMigrationRoot),
]);
for (const entry of readdirSync(fullMigrationRoot, { withFileTypes: true })) {
  if (!entry.isDirectory() || LATER_SUCCESSOR_MIGRATIONS.has(entry.name)) continue;
  mkdirSync(path.join(stagedMigrationRoot, entry.name));
  symlinkSync(path.join(fullMigrationRoot, entry.name, "migration.sql"),
    path.join(stagedMigrationRoot, entry.name, "migration.sql"), "file");
}
after(() => rmSync(sourceRoot, { recursive: true, force: true }));
const sources = privateMessageSources(sourceRoot);
const MESSAGE_EMAIL = "20261201020000_enqueue_direct_message_email_outbox";
const clone = (value) => structuredClone(value);

function rows(state = "pending") {
  const result = [];
  for (const [name, source] of sources) {
    if (HELD_MIGRATIONS.includes(name)) continue;
    if (name === MIGRATION && state === "pending") continue;
    result.push({
      migration_name: name,
      checksum: name === SCHEMA_NUMERIC_GUARDS_MIGRATION ? SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 : source.checksum,
      finished_at: new Date("2026-12-12T00:00:00Z"),
      rolled_back_at: null,
      applied_steps_count: 1,
    });
  }
  return result;
}
const pending = rows();
const applied = rows("applied");

function catalog(state, owner = "neondb_owner") {
  return expectedPrivateMessageRoutines(sources, state).map((row) => ({
    ...row, owner_name: owner, function_kind: "f", leakproof: false,
    config: ["search_path=pg_catalog"], public_execute: false,
  }));
}
const goodTable = {
  owner_name: "neondb_owner", row_security: true, force_row_security: true,
  policy_count: 0, non_owner_grant_count: 0, trigger_count: 1, message_redact_trigger_count: 1,
};

test("sources are the reviewed 468 with this migration sealed", () => {
  assert.equal(sources.size, EXPECTED_SOURCE_COUNT);
  assert.equal(sources.get(MIGRATION).checksum, MIGRATION_SHA256);
  assert.equal(HELD_MIGRATIONS.length, 4);
});

test("ledger accepts the exact pending predecessor and applied successor", () => {
  assert.deepEqual(assertPrivateMessageLedger(pending, sources), {
    state: "pending", sourceCount: 468, appliedCount: 463, pending: [...HELD_MIGRATIONS, MIGRATION].sort(),
  });
  assert.deepEqual(assertPrivateMessageLedger(applied, sources), {
    state: "applied", sourceCount: 468, appliedCount: 464, pending: [...HELD_MIGRATIONS].sort(),
  });
});

test("the message-email repair must already be live", () => {
  assert.throws(
    () => assertPrivateMessageLedger(pending.filter((row) => row.migration_name !== MESSAGE_EMAIL), sources),
    /peer migration is not applied exactly once: 20261201020000_enqueue_direct_message_email_outbox/u,
  );
});

test("a held release, a changed target or an unknown applied row stops the release", () => {
  for (const name of HELD_MIGRATIONS) {
    assert.throws(() => assertPrivateMessageLedger([...pending, { ...pending[0], migration_name: name }], sources));
  }
  for (const patch of [{ checksum: "0".repeat(64) }, { applied_steps_count: 0 }, { finished_at: null }, { rolled_back_at: new Date() }]) {
    const changed = clone(applied);
    Object.assign(changed.find((row) => row.migration_name === MIGRATION), patch);
    assert.throws(() => assertPrivateMessageLedger(changed, sources));
  }
  assert.throws(
    () => assertPrivateMessageLedger([...pending, { ...pending[0], migration_name: "20261210010000_not_reviewed" }], sources),
    /ledger-only migration found: 20261210010000_not_reviewed/u,
  );
});

test("a rolled-back zero-step attempt under an old name is harmless", () => {
  const renamed = { migration_name: "20261029010000_renamed_before_merge", checksum: "a".repeat(64),
    finished_at: null, rolled_back_at: new Date(), applied_steps_count: 0 };
  assert.equal(assertPrivateMessageLedger([...pending, renamed], sources).state, "pending");
});

test("catalog: pending has no new objects; applied pins bodies, runtime flags and forced RLS", () => {
  assertPrivateMessageCatalog(catalog("pending"), null, sources, "pending");
  assertPrivateMessageCatalog(catalog("applied"), goodTable, sources, "applied");
  assert.throws(() => assertPrivateMessageCatalog(catalog("pending"), goodTable, sources, "pending"));
  assert.throws(() => assertPrivateMessageCatalog(catalog("applied"), null, sources, "applied"));
  for (const patch of [{ force_row_security: false }, { row_security: false }, { policy_count: 1 },
    { non_owner_grant_count: 1 }, { trigger_count: 0 }, { message_redact_trigger_count: 0 }, { owner_name: "someone" }]) {
    assert.throws(() => assertPrivateMessageCatalog(catalog("applied"), { ...goodTable, ...patch }, sources, "applied"));
  }
  for (const [name, patch] of [
    ["grainline_message_attachment_release", { runtime_execute: true }],
    ["grainline_message_attachment_send", { runtime_execute: false }],
    ["grainline_message_attachment_read", { public_execute: true }],
    ["grainline_message_attachment_metadata", { source_sha256: "f".repeat(64) }],
    ["grainline_direct_upload_record_private_message", { language_name: "plpgsql" }],
  ]) {
    const changed = catalog("applied").map((row) => row.name === name ? { ...row, ...patch } : row);
    assert.throws(() => assertPrivateMessageCatalog(changed, goodTable, sources, "applied"), undefined, name);
  }
  // Before release the private-message recorder stays withheld from runtime.
  const early = catalog("pending").map((row) => row.name === "grainline_direct_upload_record_private_message"
    ? { ...row, runtime_execute: true } : row);
  assert.throws(() => assertPrivateMessageCatalog(early, null, sources, "pending"));
});

test("the inspection is read-only and rolls back on wrong identity or version", async () => {
  const client = (identityPatch = {}) => {
    const queries = [];
    return { queries, query: async (sql) => {
      queries.push(sql);
      if (/current_user::text AS actor/.test(sql)) {
        return { rows: [{ actor: "neondb_owner", session_actor: "neondb_owner", version: 170012, read_only: "on", ...identityPatch }] };
      }
      return { rows: [] };
    } };
  };
  for (const patch of [{ actor: "grainline_app_runtime" }, { version: 160012 }, { read_only: "off" }]) {
    const fake = client(patch);
    await assert.rejects(inspectPrivateMessageRelease(fake, { stage: "preflight", root: sourceRoot }));
    assert.equal(fake.queries.at(-1), "ROLLBACK");
    assert.ok(fake.queries.every((sql) => !/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/.test(sql)));
  }
});

test("failure reasons name the check without leaking connection strings", () => {
  const named = new assert.AssertionError({ message: "ledger-only migration found: x" });
  named.reportableInspection = true;
  assert.equal(inspectionFailureReason(named), "ledger-only migration found: x");
  const leaky = new assert.AssertionError({ message: "postgresql://user:secret@host/db" });
  leaky.reportableInspection = true;
  assert.doesNotMatch(inspectionFailureReason(leaky), /secret/u);
  assert.equal(inspectionFailureReason(new Error("connect ECONNREFUSED")), null);
});

test("standalone CLI refuses without the protected workflow context", () => {
  const child = spawnSync(process.execPath, [path.resolve("scripts/private-message-attachments-production-inspect.mjs"), "preflight"],
    { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /^Private message attachments release inspection stopped;/u);
  assert.doesNotMatch(child.stderr, /postgres(?:ql)?:\/\//u);
});
