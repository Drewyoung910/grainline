import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { HELD, SHOP_MANIFEST, SHOP_TARGET } from "./pending-order-case-ledger.mjs";

export const REFUND_TARGET = "20261230123000_prepare_order_refund_history_readers";
export const REFUND_MANIFEST = "165080222c0c43680ad83f0e05e9b576fe2f2ed355c2628c0efce6204e9d4da7";
const refundHash = "8e4259365df668b2597974886aa917512867798790db047e58cf6144456e7dde";

function verify(rows) {
  assert.equal(rows.length, 476);
  const seal = items => sha256(items.map(([name, hash]) => name + " " + hash + "\n").join(""));
  assert.equal(seal(rows), REFUND_MANIFEST);
  assert.deepEqual(rows.at(-1), [REFUND_TARGET, refundHash]);
  assert.equal(rows.at(-2)[0], SHOP_TARGET);
  assert.equal(seal(rows.slice(0, -1)), SHOP_MANIFEST);
  return new Map(rows);
}

function read(root, dir) {
  assert.ok(lstatSync(dir).isDirectory());
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (item.name === "migration_lock.toml" && item.isFile()) continue;
    const path = join(dir, item.name);
    assert.ok(item.isDirectory() && lstatSync(join(path, "migration.sql")).isFile());
  }
  return listMigrationArtifacts(root, { migrationRoot: dir }).map(({ name, checksum }) => [name, checksum]);
}

export function refundSources(root = process.cwd()) {
  return verify(read(root, join(root, "prisma/migrations")));
}

export function stageRefund(command, state, temp, root = process.cwd()) {
  const migrations = join(root, "prisma/migrations");
  const holding = join(temp, "order-refund-history-held");
  const pending = [...HELD, REFUND_TARGET];
  function move(from, to, name) {
    assert.ok(!existsSync(join(to, name)));
    renameSync(join(from, name), join(to, name));
  }
  function check(expected) {
    const held = read(root, holding);
    assert.deepEqual(held.map(([name]) => name), expected);
    verify([...read(root, migrations), ...held].sort(([a], [b]) => a.localeCompare(b, "en")));
  }
  if (command === "restore") {
    if (existsSync(holding)) {
      assert.ok(lstatSync(holding).isDirectory());
      for (const name of pending) if (existsSync(join(holding, name))) move(holding, migrations, name);
      assert.deepEqual(readdirSync(holding), []);
    }
    refundSources(root);
    return;
  }
  if (command === "target") {
    assert.equal(state, "pending");
    check(pending);
    move(holding, migrations, REFUND_TARGET);
    check(HELD);
    return;
  }
  assert.equal(command, "stage");
  assert.ok(state === "pending" || state === "applied");
  refundSources(root);
  mkdirSync(holding, { mode: 0o700 });
  const held = state === "pending" ? pending : HELD;
  for (const name of held) move(migrations, holding, name);
  check(held);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  stageRefund(process.argv[2], process.env.STATE, process.env.RUNNER_TEMP);
}
