import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { compareCaseReceipts } from "../scripts/pending-order-case-inspect.mjs";
import { caseSources, HELD, MANIFEST, TARGET } from "../scripts/pending-order-case-ledger.mjs";
import { stageCase } from "../scripts/pending-order-case-stage.mjs";

test("Case postflight accepts the one new record or identical restart, never a different run or posture", () => {
  const pending = {
    state: "pending", target: TARGET, posture: "a".repeat(64), manifest: MANIFEST, applied: 470,
    release: "b".repeat(40), runId: "45", peerHistory: "c".repeat(64), targetHistory: null,
  };
  const done = { ...pending, state: "applied", applied: 471, targetHistory: "d".repeat(64) };
  for (const before of [pending, done]) {
    compareCaseReceipts(before, done);
    assert.throws(() => compareCaseReceipts(before, pending));
    for (const key of ["target", "posture", "manifest", "release", "runId", "peerHistory", "applied", "state"]) {
      assert.throws(() => compareCaseReceipts(before, { ...done, [key]: "f".repeat(64) }));
    }
    assert.throws(() => compareCaseReceipts(before, { ...done, targetHistory: null }));
    assert.throws(() => compareCaseReceipts({ ...before, targetHistory: "e".repeat(64) }, done));
  }
});

test("staged grants, failure cleanup and restart keep the three unrelated migrations out", t => {
  const root = mkdtempSync(join(tmpdir(), "pending-order-case-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const original = join(root, "prisma/migrations");
  cpSync(process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations", original, { recursive: true });
  const expected = caseSources(root);
  const names = () => listMigrationArtifacts(root).map(f => f.name);
  for (const state of ["unknown", "applied", "pending", "interrupted", "changed"]) {
    const temp = join(root, state);
    mkdirSync(temp);
    const hold = join(temp, "pending-order-case-held");
    const run = command => stageCase(command, state === "changed" ? "pending" : state, temp, root);
    if (state === "unknown") {
      assert.throws(() => run("stage"));
    } else if (state === "interrupted") {
      mkdirSync(hold);
      renameSync(join(original, HELD[0]), join(hold, HELD[0]));
    } else {
      run("stage");
      const installed = [...expected.keys()].filter(n => !HELD.includes(n));
      if (state === "changed") {
        const file = join(hold, TARGET, "migration.sql");
        writeFileSync(file, "-- unexpected drift\n");
        assert.throws(() => run("target"), /Case source changed/);
        cpSync(join(process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations", TARGET, "migration.sql"), file);
      } else {
        if (state === "pending") {
          assert.deepEqual(names(), installed.filter(n => n !== TARGET));
          run("target");
        } else {
          assert.throws(() => run("target"));
        }
        assert.deepEqual(names(), installed);
      }
    }
    run("restore");
    assert.deepEqual(caseSources(root), expected);
  }
});
