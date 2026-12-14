import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { packageSources } from "../scripts/order-package-release.mjs";
import test, { after } from "node:test";
import {
  MIGRATION, MIGRATION_SHA256, HELD_MIGRATIONS, EXPECTED_SOURCE_COUNT,
  usabilitySources, assertUsabilityLedger, expectedUsabilityRoutines,
  assertUsabilityCatalog, inspectUsabilityRelease, inspectionFailureReason,
} from "../scripts/usability-read-projections-production-inspect.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";

// CI moves some migrations aside while historical guards run; it keeps the
// complete source set at DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR. Stage that
// set (or the live tree) so the sealed 471-source count is what's checked.
const fullMigrationRoot = path.resolve(
  process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR ?? "prisma/migrations",
);
const sourceRoot = mkdtempSync(path.join(tmpdir(), "usability-inspect-sources-"));
const stagedMigrationRoot = path.join(sourceRoot, "prisma/migrations");
mkdirSync(stagedMigrationRoot, { recursive: true });
for (const entry of readdirSync(fullMigrationRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  mkdirSync(path.join(stagedMigrationRoot, entry.name));
  symlinkSync(path.join(fullMigrationRoot, entry.name, "migration.sql"),
    path.join(stagedMigrationRoot, entry.name, "migration.sql"), "file");
}
after(() => rmSync(sourceRoot, { recursive: true, force: true }));
const sources = usabilitySources(sourceRoot);
const PRIVATE_MESSAGE = "20261208010000_prepare_private_message_attachments";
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
  return expectedUsabilityRoutines(sources, state).map((row) => ({
    ...row, owner_name: owner, function_kind: "f", leakproof: false,
    config: ["search_path=pg_catalog"], public_execute: false, staff_execute: false, unexpected_execute: false,
    result_type: row.name === "grainline_seller_owner_onboarding_state"
      ? 'TABLE("sellerProfileId" text, "userId" text, "displayName" text, bio text, tagline text, "avatarImageUrl" text, "yearsInBusiness" integer, city text, state text, "returnPolicy" text, "shippingPolicy" text, "acceptsCustomOrders" boolean, "chargesEnabled" boolean, "totalListingCount" bigint, "latestListingId" text, "latestListingTitle" text, "latestListingStatus" text)'
      : row.name === "grainline_seller_owner_delivery_state"
      ? 'TABLE("deliveryReady" boolean, "hasListing" boolean, "hasPublicStock" boolean)' : "boolean",
  }));
}

test("sources are the reviewed 471 with this migration sealed", () => {
  assert.equal(sources.size, EXPECTED_SOURCE_COUNT);
  assert.equal(sources.get(MIGRATION).checksum, MIGRATION_SHA256);
  assert.equal(HELD_MIGRATIONS.length, 4);
});

test("delivery and shipping reject a changed held migration even with the same count", (t) => {
  const altered = mkdtempSync(path.join(tmpdir(), "held-drift-"));
  t.after(() => rmSync(altered, { recursive: true, force: true }));
  for (const { name, file } of sources.values()) {
    const dir = path.join(altered, name);
    mkdirSync(dir);
    const sql = path.join(dir, "migration.sql");
    if (name === HELD_MIGRATIONS[1]) writeFileSync(sql, "-- different bytes");
    else symlinkSync(file, sql, "file");
  }
  for (const read of [usabilitySources, packageSources]) {
    assert.throws(() => read(process.cwd(), altered), /reviewed migration checksums changed/);
  }
});

test("ledger accepts the exact pending predecessor and applied successor", () => {
  assert.deepEqual(assertUsabilityLedger(pending, sources), {
    state: "pending", sourceCount: 471, appliedCount: 466, pending: [...HELD_MIGRATIONS, MIGRATION].sort(),
  });
  assert.deepEqual(assertUsabilityLedger(applied, sources), {
    state: "applied", sourceCount: 471, appliedCount: 467, pending: [...HELD_MIGRATIONS].sort(),
  });
});

test("the refund correction is a required predecessor", () => {
  assert.throws(() => assertUsabilityLedger(
    pending.filter((row) => row.migration_name !== "20261212020000_correct_seller_refund_queue"), sources,
  ), /peer migration is not applied exactly once: 20261212020000/u);
});

test("the private-message release must already be live", () => {
  assert.throws(
    () => assertUsabilityLedger(pending.filter((row) => row.migration_name !== PRIVATE_MESSAGE), sources),
    /peer migration is not applied exactly once: 20261208010000_prepare_private_message_attachments/u,
  );
});

test("a held release, a changed target or an unknown applied row stops the release", () => {
  for (const name of HELD_MIGRATIONS) {
    assert.throws(() => assertUsabilityLedger([...pending, { ...pending[0], migration_name: name }], sources));
  }
  for (const patch of [{ checksum: "0".repeat(64) }, { applied_steps_count: 0 }, { finished_at: null }, { rolled_back_at: new Date() }]) {
    const changed = clone(applied);
    Object.assign(changed.find((row) => row.migration_name === MIGRATION), patch);
    assert.throws(() => assertUsabilityLedger(changed, sources));
  }
  assert.throws(
    () => assertUsabilityLedger([...pending, { ...pending[0], migration_name: "20261213010000_not_reviewed" }], sources),
    /ledger-only migration found: 20261213010000_not_reviewed/u,
  );
});

test("catalog pins the five reads and both generations of seller setup", () => {
  assertUsabilityCatalog(catalog("pending"), sources, "pending");
  assertUsabilityCatalog(catalog("applied"), sources, "applied");
  // The predecessor body is not accepted after release, nor the successor before.
  assert.throws(() => assertUsabilityCatalog(catalog("pending"), sources, "applied"));
  assert.throws(() => assertUsabilityCatalog(catalog("applied"), sources, "pending"));
  for (const [name, patch] of [
    ["grainline_seller_owner_onboarding_state", { source_sha256: catalog("pending")[1].source_sha256 }],
    ["grainline_seller_owner_onboarding_state", { result_type: "boolean" }],
    ["grainline_seller_owner_delivery_state", { unexpected_execute: true }],
    ["grainline_seller_owner_delivery_state", { staff_execute: true }],
    ["grainline_seller_owner_delivery_state", { result_type: "text" }],
    ["grainline_seller_owner_onboarding_complete", { source_sha256: catalog("pending")[0].source_sha256 }],
    ["grainline_order_seller_list_group", { runtime_execute: true }],
    ["grainline_order_seller_group_page", { runtime_execute: false }],
    ["grainline_order_seller_group_counts", { public_execute: true }],
    ["grainline_case_staff_queue", { source_sha256: "f".repeat(64) }],
    ["grainline_notification_filtered_page", { security_definer: true }],
    ["grainline_order_seller_list_group", { language_name: "plpgsql" }],
    ["grainline_case_staff_queue", { owner_name: "someone" }],
  ]) {
    const changed = catalog("applied").map((row) => row.name === name ? { ...row, ...patch } : row);
    assert.throws(() => assertUsabilityCatalog(changed, sources, "applied"), undefined, name);
  }
  assert.throws(() => assertUsabilityCatalog([...catalog("applied"), catalog("applied")[1]], sources, "applied"));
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
    await assert.rejects(inspectUsabilityRelease(fake, { stage: "preflight", root: sourceRoot }));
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
  const child = spawnSync(process.execPath, [path.resolve("scripts/usability-read-projections-production-inspect.mjs"), "preflight"],
    { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /^Usability read projections release inspection stopped;/u);
  assert.doesNotMatch(child.stderr, /postgres(?:ql)?:\/\//u);
});
