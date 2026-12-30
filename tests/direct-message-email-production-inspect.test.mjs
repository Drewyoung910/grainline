import { reviewedSuccessors } from "./helpers/reviewed-shipping-sources.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import {
  MIGRATION, MIGRATION_SHA256, HELD_MIGRATIONS,
  messageEmailSources, assertMessageEmailLedger, expectedMessageEmailRoutines,
  assertMessageEmailCatalog, inspectMessageEmailRelease,
} from "../scripts/direct-message-email-production-inspect.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";

const PRIVATE_MESSAGE_ATTACHMENTS_MIGRATION =
  "20261208010000_prepare_private_message_attachments";
const fullMigrationRoot = path.resolve(
  process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR ?? "prisma/migrations",
);
// Later successors are outside this sealed one-off repair's source set.
const LATER_SUCCESSOR_MIGRATIONS = new Set([
  PRIVATE_MESSAGE_ATTACHMENTS_MIGRATION,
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

// This one-off repair is intentionally sealed to the 467-source predecessor.
// Stage that historical source set even after the private-image successor is
// present, while proving below that the inspector refuses the unfiltered tree.
const sourceRoot = mkdtempSync(path.join(tmpdir(), "message-email-inspect-sources-"));
const stagedMigrationRoot = path.join(sourceRoot, "prisma/migrations");
mkdirSync(stagedMigrationRoot, { recursive: true });
for (const entry of readdirSync(fullMigrationRoot, { withFileTypes: true })) {
  if (!entry.isDirectory() || LATER_SUCCESSOR_MIGRATIONS.has(entry.name)) continue;
  const stagedMigration = path.join(stagedMigrationRoot, entry.name);
  mkdirSync(stagedMigration);
  symlinkSync(
    path.join(fullMigrationRoot, entry.name, "migration.sql"),
    path.join(stagedMigration, "migration.sql"),
    "file",
  );
}
after(() => rmSync(sourceRoot, { recursive: true, force: true }));
const sources = messageEmailSources(sourceRoot);
const clone = (value) => structuredClone(value);
function rows(state = "pending") {
  return [...sources.values()].filter((source) => !HELD_MIGRATIONS.includes(source.name)
    && (state === "applied" || source.name !== MIGRATION)).map((source) => ({
    migration_name: source.name,
    checksum: source.name === SCHEMA_NUMERIC_GUARDS_MIGRATION
      ? SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 : source.checksum,
    finished_at: new Date("2026-12-08T00:00:00Z"), rolled_back_at: null,
    applied_steps_count: 1,
  }));
}
function catalog(state = "pending", owner = "neondb_owner") {
  return expectedMessageEmailRoutines(sources, state).map((row) => ({
    ...row, owner_name: owner, language_name: "plpgsql", function_kind: "f",
    leakproof: false, config: ["search_path=pg_catalog"], invalid_acl_count: 0,
  }));
}
const pending = rows();
const applied = rows("applied");

if (existsSync(path.join(fullMigrationRoot, PRIVATE_MESSAGE_ATTACHMENTS_MIGRATION))) {
  test("one-off repair inspector refuses the private-image successor source set", () => {
    const fullRoot = mkdtempSync(path.join(tmpdir(), "message-email-unfiltered-sources-"));
    mkdirSync(path.join(fullRoot, "prisma"));
    symlinkSync(fullMigrationRoot, path.join(fullRoot, "prisma/migrations"), "dir");
    try {
      assert.throws(() => messageEmailSources(fullRoot), /reviewed migration source set changed/);
    } finally {
      rmSync(fullRoot, { recursive: true, force: true });
    }
  });
}

test("read-only release scope accepts the exact five-pending predecessor and four-pending successor", () => {
  const before = assertMessageEmailLedger(pending, sources);
  const after = assertMessageEmailLedger(applied, sources);
  assert.deepEqual(before, { state: "pending", sourceCount: 467, appliedCount: 462,
    pending: [...HELD_MIGRATIONS, MIGRATION].sort() });
  assert.deepEqual(after, { state: "applied", sourceCount: 467, appliedCount: 463,
    pending: [...HELD_MIGRATIONS].sort() });
  assert.equal(sources.get(MIGRATION).checksum, MIGRATION_SHA256);
});

for (const [label, change] of [
  ["zero steps", (row) => { row.applied_steps_count = 0; }],
  ["wrong checksum", (row) => { row.checksum = "0".repeat(64); }],
  ["unfinished", (row) => { row.finished_at = null; }],
  ["rolled back", (row) => { row.rolled_back_at = new Date(); }],
]) {
  test(`target refuses ${label}; it is not a migrate-resolve release`, () => {
    const changed = clone(applied);
    change(changed.find((row) => row.migration_name === MIGRATION));
    assert.throws(() => assertMessageEmailLedger(changed, sources));
  });
}

test("target refuses both duplicate success and a previous rolled-back attempt", () => {
  for (const previous of [clone(applied.find((row) => row.migration_name === MIGRATION)), {
    migration_name: MIGRATION, checksum: MIGRATION_SHA256,
    finished_at: null, rolled_back_at: new Date(), applied_steps_count: 0,
  }]) assert.throws(() => assertMessageEmailLedger([...applied, previous], sources));
});

test("a changed peer or an unrelated pending migration cannot enter this release", () => {
  const peer = pending.find((row) => row.migration_name !== SCHEMA_NUMERIC_GUARDS_MIGRATION);
  assert.throws(() => assertMessageEmailLedger(pending.filter((row) => row !== peer), sources));
  assert.throws(() => assertMessageEmailLedger([...pending, peer], sources));
  for (const patch of [{ checksum: "f".repeat(64) }, { applied_steps_count: 0 },
    { finished_at: null }, { rolled_back_at: new Date() }]) {
    const changed = pending.map((row) => row === peer ? { ...row, ...patch } : row);
    assert.throws(() => assertMessageEmailLedger(changed, sources));
  }
  for (const name of HELD_MIGRATIONS) assert.throws(() => assertMessageEmailLedger([
    ...pending, { ...peer, migration_name: name, checksum: sources.get(name).checksum },
  ], sources));
  assert.throws(() => assertMessageEmailLedger([...pending, {
    ...peer, migration_name: "20261203010000_not_in_this_release",
  }], sources));
});

test("historical numeric checksum and accepted manual zero-step peers remain narrowly pinned", () => {
  const manual = pending.find((row) => row.migration_name === "20261025010000_prepare_email_delivery_ledger");
  const changed = pending.map((row) => row === manual ? { ...row, applied_steps_count: 0 } : row);
  assert.equal(assertMessageEmailLedger(changed, sources).state, "pending");
  const rollback = { ...manual, finished_at: null, rolled_back_at: new Date(), applied_steps_count: 0 };
  assert.equal(assertMessageEmailLedger([...changed, rollback], sources).state, "pending");
  assert.throws(() => assertMessageEmailLedger([...changed, { ...rollback, applied_steps_count: 1 }], sources));
  const numeric = changed.find((row) => row.migration_name === SCHEMA_NUMERIC_GUARDS_MIGRATION);
  const local = changed.map((row) => row === numeric ? { ...row,
    checksum: sources.get(SCHEMA_NUMERIC_GUARDS_MIGRATION).checksum } : row);
  assert.throws(() => assertMessageEmailLedger(local, sources));
  assert.equal(assertMessageEmailLedger(local, sources, { historicalNumericGuard: false }).state, "pending");
});

test("predecessor and successor require exact callee sources and function posture", () => {
  assertMessageEmailCatalog(catalog(), sources, "pending");
  assertMessageEmailCatalog(catalog("applied"), sources, "applied");
  assert.equal(expectedMessageEmailRoutines(sources, "pending").length, 3);
  assert.equal(expectedMessageEmailRoutines(sources, "applied").length, 4);
  assert.throws(() => assertMessageEmailCatalog(catalog("applied"), sources, "pending"));
  assert.throws(() => assertMessageEmailCatalog(catalog(), sources, "applied"));
  const overloaded = catalog("applied");
  overloaded.push({ ...overloaded[3], signature: "public.grainline_conversation_enqueue_message_email(text)" });
  assert.throws(() => assertMessageEmailCatalog(overloaded, sources, "applied"));
});

for (const [key, value] of Object.entries({ source_sha256: "0".repeat(64), owner_name: "other_owner",
  security_definer: false, runtime_execute: false, volatility: "s", parallel_safety: "s",
  leakproof: true, language_name: "sql", function_kind: "p", config: ["search_path=public"], invalid_acl_count: 1 })) {
  test(`catalog rejects target ${key} drift`, () => {
    const changed = catalog("applied");
    changed[3][key] = value;
    assert.throws(() => assertMessageEmailCatalog(changed, sources, "applied"));
  });
}

function fakeClient({ state = "pending", identityPatch = {}, ledger = rows(state), routineCatalog = catalog(state) } = {}) {
  const queries = [];
  return { queries, query: async (sql) => {
    queries.push(sql);
    if (sql.startsWith("SELECT current_user")) return { rows: [{ actor: "neondb_owner",
      session_actor: "neondb_owner", version: 170012, read_only: "on", ...identityPatch }] };
    if (sql.includes("FROM public._prisma_migrations")) return { rows: ledger };
    if (sql.includes("FROM pg_catalog.pg_proc")) return { rows: clone(routineCatalog) };
    return { rows: [] };
  } };
}

test("inspection uses engine-enforced read-only snapshot and returns no row data", async () => {
  for (const [state, stage] of [["pending", "preflight"], ["applied", "preflight"], ["applied", "postflight"]]) {
    const client = fakeClient({ state });
    const result = await inspectMessageEmailRelease(client, { stage, root: sourceRoot });
    assert.equal(result.state, state);
    assert.equal(result.containsRowData, false);
    assert.equal(result.productionChanged, false);
    assert.equal(client.queries[0], "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    assert.equal(client.queries.at(-1), "ROLLBACK");
    assert.ok(client.queries.every((sql) => !/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/.test(sql)));
  }
});

test("failed postflight and wrong identity/version always roll back without mutation", async () => {
  for (const options of [{}, { identityPatch: { actor: "grainline_app_runtime" } },
    { identityPatch: { session_actor: "other_owner" } }, { identityPatch: { version: 160012 } },
    { identityPatch: { read_only: "off" } }]) {
    const client = fakeClient(options);
    await assert.rejects(inspectMessageEmailRelease(client, { stage: "postflight", root: sourceRoot }));
    assert.equal(client.queries.at(-1), "ROLLBACK");
  }
});

test("standalone CLI refuses absent protected workflow context before opening a database", () => {
  const child = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../scripts/direct-message-email-production-inspect.mjs"), "preflight"],
    { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /^Direct-message email release inspection stopped;/);
  assert.doesNotMatch(child.stderr, /postgres(?:ql)?:\/\//);
});

test("a failed read-only check names itself without leaking connection strings", async () => {
  const { inspectionFailureReason } = await import("../scripts/direct-message-email-production-inspect.mjs");
  const named = new assert.AssertionError({ message: "routine ACL drift: grainline_message_send_ordinary" });
  named.reportableInspection = true;
  assert.equal(inspectionFailureReason(named), "routine ACL drift: grainline_message_send_ordinary");
  let generated;
  try { assert.equal("grainline_app_runtime", "neondb_owner"); } catch (error) { generated = error; }
  generated.reportableInspection = true;
  assert.match(inspectionFailureReason(generated), /grainline_app_runtime.*neondb_owner/u);
  const leaky = new assert.AssertionError({ message: "bad postgresql://user:secret@host/db value" });
  leaky.reportableInspection = true;
  assert.doesNotMatch(inspectionFailureReason(leaky), /secret|postgres/u);
  assert.equal(inspectionFailureReason(new assert.AssertionError({ message: "unmarked" })), null);
  assert.equal(inspectionFailureReason(new Error("connect ECONNREFUSED")), null);
});

test("an unknown rolled-back zero-step attempt is harmless; an unknown applied row names itself", () => {
  const renamed = {
    migration_name: "20261029010000_renamed_before_merge",
    checksum: "a".repeat(64), finished_at: null, rolled_back_at: new Date(), applied_steps_count: 0,
  };
  assert.equal(assertMessageEmailLedger([...pending, renamed], sources).state, "pending");
  for (const patch of [{ applied_steps_count: 1 }, { rolled_back_at: null }, { finished_at: new Date() }]) {
    assert.throws(
      () => assertMessageEmailLedger([...pending, { ...renamed, ...patch }], sources),
      /ledger-only migration found: 20261029010000_renamed_before_merge/u,
    );
  }
});
