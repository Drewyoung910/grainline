import assert from "node:assert/strict";
import {
  appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HELD } from "../scripts/pending-order-case-ledger.mjs";
import { staffTicketSources } from "../scripts/staff-ticket-stage.mjs";
import { successor } from "../scripts/staff-ticket-posture.mjs";
import { lookupName, lookupChecksum } from "../scripts/refund-lookup-posture.mjs";
import { lookupSources, stageLookup } from "../scripts/refund-lookup-stage.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "history-lookup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "checkout");
  const main = join(root, "prisma/migrations");
  const temp = join(dir, "staging");
  const held = join(temp, "refund-lookup");
  mkdirSync(temp);
  cpSync(process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations", main, { recursive: true });
  const stage = (cmd) => stageLookup(cmd, root, temp);
  return { dir, root, main, temp, held, stage };
}

test("only 1154 becomes pending above the installed 481 migrations", (t) => {
  const { root, main, held, stage } = fixture(t);
  const full = lookupSources(root);
  const visible = () => readdirSync(main).filter((n) => n !== "migration_lock.toml").sort();
  assert.equal(full.size, 485);
  assert.equal(full.get(lookupName), lookupChecksum);
  assert.throws(() => staffTicketSources(root));
  assert.throws(() => stage("target"));
  assert.throws(() => stage("verify"));
  assert.deepEqual(stage("stage"), full);
  const installed = visible();
  assert.equal(installed.length, 481);
  assert.ok(installed.includes(successor));
  assert.deepEqual(readdirSync(held).sort(), [...HELD, lookupName].sort());
  assert.throws(() => stage("verify"));
  assert.throws(() => stage("stage"));
  assert.deepEqual(stage("target"), full);
  assert.deepEqual(visible(), [...installed, lookupName].sort());
  assert.deepEqual(stage("verify"), full);
  assert.throws(() => stage("target"));
  assert.deepEqual(stage("restore"), full);
  assert.deepEqual(lookupSources(root), full);
  assert.deepEqual(readdirSync(held), []);
  assert.throws(() => stage("verify"));
});

test("restoration handles an interrupted move without selecting a different migration", (t) => {
  const { root, main, held, stage } = fixture(t);
  const original = lookupSources(root);
  mkdirSync(held);
  for (const subset of [[HELD[1]], [lookupName], [HELD[0], HELD[1], lookupName]]) {
    for (const n of subset) renameSync(join(main, n), join(held, n));
    assert.throws(() => stage("target"));
    assert.throws(() => stage("verify"));
    assert.deepEqual(stage("restore"), original);
  }
  renameSync(join(main, successor), join(held, successor));
  assert.throws(() => stage("restore"));
  assert.deepEqual(readdirSync(held), [successor]);
});

test("changed bytes in either location or a substituted source block advancement", (t) => {
  const { dir, root, main, temp, held, stage } = fixture(t);
  const original = lookupSources(root);
  assert.throws(() => stageLookup("stage", root, root));
  assert.throws(() => stageLookup("stage", root, main));
  const alias = join(dir, "alias");
  symlinkSync(temp, alias, "dir");
  assert.throws(() => stageLookup("stage", root, alias));
  assert.deepEqual(readdirSync(temp), []);
  stage("stage");
  for (const file of [join(main, successor, "migration.sql"), join(main, "migration_lock.toml"),
    join(held, lookupName, "migration.sql"), join(held, HELD[0], "migration.sql")]) {
    const clean = readFileSync(file);
    appendFileSync(file, "\n");
    assert.throws(() => stage("target"));
    assert.throws(() => stage("restore"));
    writeFileSync(file, clean);
  }
  const file = join(held, lookupName, "migration.sql");
  const saved = join(dir, "source.sql");
  renameSync(file, saved);
  symlinkSync(saved, file);
  assert.throws(() => stage("target"));
  unlinkSync(file);
  renameSync(saved, file);
  assert.deepEqual(stage("target"), original);
  const extra = join(main, "unreviewed");
  mkdirSync(extra);
  assert.throws(() => stage("verify"));
  assert.throws(() => stage("restore"));
  rmSync(extra, { recursive: true });
  assert.deepEqual(stage("restore"), original);
});
