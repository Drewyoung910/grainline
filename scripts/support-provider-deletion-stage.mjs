import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { HELD } from "./pending-order-case-ledger.mjs";
import { REFUND_MANIFEST, REFUND_TARGET } from "./order-refund-history-stage.mjs";

export const SUPPORT_TARGET = "20261230130000_separate_provider_deletion_requests";
export const SUPPORT_MANIFEST = "eb5d39f01e1e9a465ddb29883b2b474af7f7c1f70cb4d83360cce5503bd6ea0c";
const supportHash = "031401e7d445eaae448f6755ccab15e34be47e089754080e0a3a91b00d88b3ac";

function verify(rows) {
  assert.equal(rows.length, 477);
  const seal = items => sha256(items.map(([name, hash]) => name + " " + hash + "\n").join(""));
  assert.equal(seal(rows), SUPPORT_MANIFEST);
  assert.deepEqual(rows.at(-1), [SUPPORT_TARGET, supportHash]);
  assert.equal(rows.at(-2)[0], REFUND_TARGET);
  assert.equal(seal(rows.slice(0, -1)), REFUND_MANIFEST);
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

export function supportSources(root = process.cwd()) {
  return verify(read(root, join(root, "prisma/migrations")));
}

export function stageSupport(command, state, temp, root = process.cwd()) {
  const migrations = join(root, "prisma/migrations");
  const holding = join(temp, "support-provider-deletion-held");
  const pending = [...HELD, SUPPORT_TARGET];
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
    supportSources(root);
    return;
  }
  if (command === "target") {
    assert.equal(state, "pending");
    check(pending);
    move(holding, migrations, SUPPORT_TARGET);
    check(HELD);
    return;
  }
  assert.equal(command, "stage");
  assert.ok(state === "pending" || state === "applied");
  supportSources(root);
  mkdirSync(holding, { mode: 0o700 });
  const held = state === "pending" ? pending : HELD;
  for (const name of held) move(migrations, holding, name);
  check(held);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  stageSupport(process.argv[2], process.env.STATE, process.env.RUNNER_TEMP);
}
