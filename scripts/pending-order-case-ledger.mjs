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

// Both releases read every attempt. They have separate, fixed entry points so
// the original Case command can never select the later shop inventory.
export const SHOP_TARGET = "20261230120000_correct_shop_update_removal";
export const SHOP_MANIFEST = "0cca35855705c5ce695ea35b2e7493e28634e120cefc3b30da52573b1378139e";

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

function verifySources(sources, target) {
  const shop = target === SHOP_TARGET;
  const label = shop ? "Shop" : "Case";
  assert.equal(sources.size, shop ? 475 : 474, label + " source count changed");
  assert.equal(sha256(Array.from(sources, ([name, hash]) => name + " " + hash + "\n").join("")),
    shop ? SHOP_MANIFEST : MANIFEST, label + " source inventory changed");
}

export const caseSources = (root = process.cwd()) => releaseSources(root, TARGET);
export const shopSources = (root = process.cwd()) => releaseSources(root, SHOP_TARGET);

function artifacts(root, dir) {
  assert.ok(lstatSync(dir).isDirectory(), "Expected a migration directory");
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "migration_lock.toml" && entry.isFile()) continue;
    assert.ok(entry.isDirectory() && lstatSync(join(dir, entry.name, "migration.sql")).isFile(),
      "Unexpected release migration entry");
  }
  return listMigrationArtifacts(root, { migrationRoot: dir }).map(({ name, checksum }) => [name, checksum]);
}

function releaseSources(root, target) {
  const sources = new Map(artifacts(root, join(root, "prisma", "migrations")));
  verifySources(sources, target);
  return sources;
}

// Rebuild the complete reviewed manifest before making the shop SQL available.
// A partially restored hold or changed predecessor must stop the release here.
export function assertStagedShopSources(root, holding) {
  const held = artifacts(root, holding);
  assert.deepEqual(held.map(([name]) => name), [...HELD, SHOP_TARGET]);
  const installed = artifacts(root, join(root, "prisma", "migrations"));
  assert.equal(installed.length, 471);
  const all = [...installed, ...held].sort(([a], [b]) => a.localeCompare(b, "en"));
  verifySources(new Map(all), SHOP_TARGET);
}

// Caller owns the read-only transaction. Preserve PostgreSQL microseconds without
// relying on JS Date precision or the order in which the driver returns rows.
export const readCaseLedger = (client, sources) => readLedger(client, sources, TARGET);
export const readShopLedger = (client, sources) => readLedger(client, sources, SHOP_TARGET);

async function readLedger(client, sources, target) {
  const inventory = new Map(sources);
  verifySources(inventory, target);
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
      assert.ok(inventory.has(name) && !HELD.includes(name), "Unknown or held release peer");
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
      assert.ok(BigInt(row.started_us) <= BigInt(row.rolled_back_us), "Invalid release rollback interval");
      rollbacks.set(name, row);
      continue;
    }
    // Require a single successful attempt, including the exact historical May
    // checksum and only the repository's byte-pinned manual applications.
    assertReviewedPeerMigrationLedger({ migrationName: name, repositoryChecksum: inventory.get(name), rows: [row] });
    assert.equal(row.rolled_back_us, null);
    assert.match(row.finished_us, /^[0-9]+$/u);
    assert.ok(BigInt(row.started_us) <= BigInt(row.finished_us), "Invalid release ledger interval");
    applied.set(name, row);
  }

  const shop = target === SHOP_TARGET;
  const done = applied.has(target);
  const expectedPeers = shop ? 471 : 470;
  assert.equal(applied.size, expectedPeers + Number(done), "Incomplete release ledger");
  // The approved sequence differs from directory order, including stock before 030.
  const tail = [timeline, activity, stock, privacy];
  if (shop) tail.push(TARGET);
  if (done) tail.push(target);
  let previous;
  for (const name of tail) {
    const row = applied.get(name);
    assert.equal(row.applied_steps_count, 1);
    if (previous) assert.ok(BigInt(previous.finished_us) < BigInt(row.started_us), "Database release order changed");
    previous = row;
  }

  const peers = [];
  for (const name of rollbackChecksums.keys()) {
    const row = rollbacks.get(name);
    assert.ok(row, "Missing reviewed release rollback");
    const ended = BigInt(row.rolled_back_us);
    assert.ok(ended < BigInt(applied.get(stock).started_us), "Release rollback must precede stock");
    if (name !== listingAlias) {
      assert.ok(ended <= BigInt(applied.get(name).started_us), "Rollback must precede corrected peer");
    }
    peers.push([row.id, name, row.checksum, row.started_us, row.rolled_back_us, row.applied_steps_count]);
  }
  let targetHistory = null;
  for (const name of inventory.keys()) {
    if (HELD.includes(name)) continue;
    const row = applied.get(name);
    if (!row) {
      assert.equal(name, target, "Missing release predecessor");
      continue;
    }
    const record = [row.id, name, row.checksum, row.started_us, row.finished_us,
      row.applied_steps_count, row.finished_at !== null, row.rolled_back_at];
    if (name === target) {
      targetHistory = sha256(JSON.stringify(record));
      continue;
    }
    if (name !== stock && name !== privacy && name !== TARGET) {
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
