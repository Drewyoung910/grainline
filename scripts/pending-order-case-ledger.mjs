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
           (EXTRACT(EPOCH FROM finished_at) * 1000000)::bigint::text AS finished_us
      FROM public._prisma_migrations`);

  const applied = new Map();
  const ids = new Set();
  for (const row of rows) {
    const name = row.migration_name;
    assert.ok(inventory.has(name) && !HELD.includes(name), "Unknown or held Case peer");
    assert.ok(!applied.has(name), "Multiple attempts require separate recovery review");
    assert.ok(typeof row.id === "string" && row.id.length > 0 && !ids.has(row.id), "Invalid ledger ID");
    ids.add(row.id);
    assert.ok(Number.isInteger(row.applied_steps_count), "Invalid applied step count");
    // Require a single successful attempt, including the exact historical May
    // checksum and only the repository's byte-pinned manual applications.
    assertReviewedPeerMigrationLedger({ migrationName: name, repositoryChecksum: inventory.get(name), rows: [row] });
    assert.match(row.started_us, /^[0-9]+$/u);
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
