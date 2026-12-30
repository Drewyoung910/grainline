import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { HELD } from "./pending-order-case-ledger.mjs";
import { REFUND_MANIFEST, REFUND_TARGET } from "./order-refund-history-stage.mjs";

export const LABEL_STEPS = Object.freeze([
  Object.freeze({
    applied: 474,
    name: "20261231100000_prepare_order_label_dispatch_journal",
    checksum: "5b3d8a7eba111f00a0e58a12365b0bb5232c28340080fcfd12d0ecea0c28fd97",
    manifest: "7a73e13423e439da119abc0a15fa27eeb0e8ef7e588623dcded728389560ae89",
  }),
  Object.freeze({
    applied: 475,
    name: "20261231110000_prepare_order_label_quote_snapshot",
    checksum: "710107b671534cebdfc5fb74f54919e4d7e58f1f19bd94cf7f78e51aaa7c3907",
    manifest: "0ceeb814c4faab95d7519ec021e78f1405957c8f76a4b37d6f58d8a851f62ac4",
  }),
]);

export function verifyLabelSources(sources) {
  const all = [...sources];
  assert.equal(all.length, 478);
  const prefix = all.slice(0, 476);
  const seal = rows => sha256(rows.map(([name, hash]) => name + " " + hash + "\n").join(""));
  assert.equal(prefix.at(-1)[0], REFUND_TARGET);
  assert.equal(seal(prefix), REFUND_MANIFEST);
  for (const step of LABEL_STEPS) {
    const row = all[prefix.length];
    assert.deepEqual(row, [step.name, step.checksum]);
    prefix.push(row);
    assert.equal(seal(prefix), step.manifest);
  }
}

function readSources(root, dir, main) {
  assert.ok(lstatSync(dir).isDirectory());
  const lock = "migration_lock.toml";
  if (main) {
    assert.ok(lstatSync(join(dir, lock)).isFile());
    assert.equal(sha256(readFileSync(join(dir, lock))),
      "99836963713b4f5b269ad49af0ed3d7b0b2e336115c2f92dc9ac683d139d0900");
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (main && entry.name === lock) continue;
    const path = join(dir, entry.name);
    assert.ok(entry.isDirectory() && lstatSync(join(path, "migration.sql")).isFile());
    assert.deepEqual(readdirSync(path), ["migration.sql"]);
  }
  return listMigrationArtifacts(root, { migrationRoot: dir }).map(({ name, checksum }) => [name, checksum]);
}

export function labelSources(root = process.cwd()) {
  const result = new Map(readSources(root, join(root, "prisma/migrations"), true));
  verifyLabelSources(result);
  return result;
}

// Stage the installed prefix for grants first. Only the named successor may
// be returned to Prisma after that audit. No workflow may expose a later step.
export function stageLabels(command, target, installed, temp, root = process.cwd()) {
  const source = join(root, "prisma/migrations");
  const hold = join(temp, "order-label-held");
  function move(from, to, name) {
    assert.ok(!readdirSync(to).includes(name));
    renameSync(join(from, name), join(to, name));
  }
  function partition() {
    const visible = readSources(root, source, true);
    const hidden = readSources(root, hold, false);
    verifyLabelSources([...visible, ...hidden].sort(([a], [b]) => a.localeCompare(b, "en")));
    return hidden.map(([name]) => name);
  }
  const outside = count => [...HELD, ...LABEL_STEPS.filter(s => s.applied > count).map(s => s.name)];
  if (command === "restore") {
    if (existsSync(hold)) {
      const hidden = partition();
      assert.ok(hidden.every(name => outside(473).includes(name)));
      for (const name of hidden) move(hold, source, name);
      assert.deepEqual(readdirSync(hold), []);
    }
    labelSources(root);
    return;
  }
  const step = LABEL_STEPS.find(s => s.name === target);
  assert.ok(step && (installed === step.applied - 1 || installed === step.applied));
  const pending = outside(installed);
  if (command === "stage") {
    labelSources(root);
    mkdirSync(hold, { mode: 0o700 });
    for (const name of pending) move(source, hold, name);
    assert.deepEqual(partition(), pending);
    return;
  }
  assert.equal(command, "target");
  assert.equal(installed, step.applied - 1);
  assert.deepEqual(partition(), pending);
  move(hold, source, target);
  assert.deepEqual(partition(), outside(step.applied));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  stageLabels(process.argv[2], process.env.LABEL_TARGET, Number(process.env.INSTALLED), process.env.RUNNER_TEMP);
}
