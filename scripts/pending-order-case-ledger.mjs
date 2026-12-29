import assert from "node:assert/strict";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { assertReviewedPeerMigrationLedger } from "./order-refund-immutable-event-production-ledger.mjs";

export const TARGET = "20261130010000_correct_pending_order_case_eligibility";
export const HELD = Object.freeze([
  "20261201010000_correct_seller_featured_listing_eligibility",
  "20261202010000_prepare_order_seller_payout_ledger",
  "20261202020000_prepare_user_clerk_lifecycle_sync",
]);
export const MANIFEST = "a738c41ed3f9f98093c64c1a7ea5ed2763dc47094ab2ddd088f657eff8064888";

const timeline = "20261222010000_prepare_admin_seller_timeline";
const activity = "20261222020000_prepare_admin_marketplace_activity";
const stock = "20261228010000_correct_catalog_in_stock_availability";
const privacy = "20261222030000_prepare_seller_list_buyer_email_removal";

// Reviewed history, separate from the successful migration inventory. The
// listing alias has the original bytes. The two recovered attempts do not.
// Keep this order stable for the preflight and postflight receipt.
const listingAlias = "20260423000000_add_listing_variants";
const rollbackChecksums = new Map([
  [listingAlias, "a54d0d3371a6149a683719963466305b449a6206ef8ddb4d5dc7eb0db1bb5d5e"],
  ["20260801194000_enable_direct_upload_rls", "41c2099157737e7457997d5ad71932671f5813dcbb436b699671b8af29458ffb"],
  ["20261002160000_add_user_email_suppression_key_index", "a28a86aeec3084e4a41341d415fd1fd98446d32939f0fe55d0e53d5e27d8dece"],
]);

function verifySources(sources) {
  assert.equal(sources.size, 474, "Case source count changed");
  assert.equal(sha256(Array.from(sources, ([name, hash]) => name + " " + hash + "\n").join("")),
    MANIFEST, "Case source inventory changed");
}

export function caseSources(root = process.cwd()) {
  const dir = join(root, "prisma", "migrations");
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "migration_lock.toml" && entry.isFile()) continue;
    assert.ok(entry.isDirectory() && lstatSync(join(dir, entry.name, "migration.sql")).isFile(),
      "Unexpected Case migration entry");
  }
  const sources = new Map(listMigrationArtifacts(root).map(({ name, checksum }) => [name, checksum]));
  verifySources(sources);
  return sources;
}

// Caller owns the read-only transaction. Preserve PostgreSQL microseconds without
// relying on JS Date precision or the order in which the driver returns rows.
export async function readCaseLedger(client, sources) {
  const inventory = new Map(sources);
  verifySources(inventory);
  const { rows } = await client.query(`
    SELECT id, migration_name, checksum, finished_at, rolled_back_at, applied_steps_count,
           (EXTRACT(EPOCH FROM started_at) * 1000000)::bigint::text AS started_us,
           (EXTRACT(EPOCH FROM finished_at) * 1000000)::bigint::text AS finished_us,
           (EXTRACT(EPOCH FROM rolled_back_at) * 1000000)::bigint::text AS rolled_back_us
      FROM public._prisma_migrations`);

  const applied = new Map();
  const rollbacks = new Map();
  const ids = new Set();
  for (const row of rows) {
    const name = row.migration_name;
    const historical = row.rolled_back_at !== null && rollbackChecksums.has(name);
    if (!historical) {
      assert.ok(inventory.has(name) && !HELD.includes(name), "Unknown or held Case peer");
      assert.ok(!applied.has(name), "Multiple attempts require separate recovery review");
    }
    assert.ok(typeof row.id === "string" && row.id.length > 0 && !ids.has(row.id), "Invalid ledger ID");
    ids.add(row.id);
    assert.ok(Number.isInteger(row.applied_steps_count), "Invalid applied step count");
    assert.match(row.started_us, /^[0-9]+$/u);
    if (historical) {
      assert.ok(!rollbacks.has(name), "Multiple historical rollbacks");
      assert.equal(row.checksum, rollbackChecksums.get(name));
      assert.equal(row.applied_steps_count, 0);
      assert.equal(row.finished_at, null);
      assert.equal(row.finished_us, null);
      assert.ok(row.rolled_back_at instanceof Date && Number.isFinite(row.rolled_back_at.getTime()));
      assert.match(row.rolled_back_us, /^[0-9]+$/u);
      assert.ok(BigInt(row.started_us) <= BigInt(row.rolled_back_us), "Invalid Case rollback interval");
      rollbacks.set(name, row);
      continue;
    }
    // Require a single successful attempt, including the exact historical May
    // checksum and only the repository's byte-pinned manual applications.
    assertReviewedPeerMigrationLedger({ migrationName: name, repositoryChecksum: inventory.get(name), rows: [row] });
    assert.equal(row.rolled_back_us, null);
    assert.match(row.finished_us, /^[0-9]+$/u);
    assert.ok(BigInt(row.started_us) <= BigInt(row.finished_us), "Invalid Case ledger interval");
    applied.set(name, row);
  }

  const done = applied.has(TARGET);
  assert.equal(applied.size, done ? 471 : 470, "Incomplete Case ledger");
  // The approved sequence differs from directory order, including stock before 030.
  const tail = [timeline, activity, stock, privacy];
  if (done) tail.push(TARGET);
  let previous;
  for (const name of tail) {
    const row = applied.get(name);
    assert.equal(row.applied_steps_count, 1);
    if (previous) assert.ok(BigInt(previous.finished_us) < BigInt(row.started_us), "Case release order changed");
    previous = row;
  }

  const peers = [];
  for (const name of rollbackChecksums.keys()) {
    const row = rollbacks.get(name);
    assert.ok(row, "Missing reviewed Case rollback");
    const ended = BigInt(row.rolled_back_us);
    assert.ok(ended < BigInt(applied.get(stock).started_us), "Case rollback must precede stock");
    if (name !== listingAlias) {
      assert.ok(ended <= BigInt(applied.get(name).started_us), "Rollback must precede corrected peer");
    }
    peers.push([row.id, name, row.checksum, row.started_us, row.rolled_back_us, row.applied_steps_count]);
  }
  let targetHistory = null;
  for (const name of inventory.keys()) {
    if (HELD.includes(name)) continue;
    const row = applied.get(name);
    if (!row) continue; // Only Case can be pending.
    const record = [row.id, name, row.checksum, row.started_us, row.finished_us,
      row.applied_steps_count, row.finished_at !== null, row.rolled_back_at];
    if (name === TARGET) {
      targetHistory = sha256(JSON.stringify(record));
      continue;
    }
    if (name !== stock && name !== privacy) {
      assert.ok(BigInt(row.finished_us) < BigInt(applied.get(stock).started_us), "Peer not complete before stock");
    }
    peers.push(record);
  }
  return {
    state: done ? "applied" : "pending",
    applied: applied.size,
    peerHistory: sha256(JSON.stringify(peers)),
    targetHistory,
  };
}
