import assert from "node:assert/strict";
import { providerMigration, refundHistoryMigration, reviewedShopSources } from "./helpers/reviewed-refund-history-sources.mjs";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { compareCaseReceipts } from "../scripts/pending-order-case-inspect.mjs";
import { caseSources, HELD, MANIFEST, TARGET, shopSources, SHOP_TARGET } from "../scripts/pending-order-case-ledger.mjs";
import { stageCase, stageShop } from "../scripts/pending-order-case-stage.mjs";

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
  assert.throws(() => shopSources(root), /Shop source count changed/);
  reviewedShopSources(listMigrationArtifacts(root));
  renameSync(join(original, providerMigration), join(root, providerMigration));
  renameSync(join(original, refundHistoryMigration), join(root, refundHistoryMigration));
  // The protected Case workflow must reject the successor, even in a valid shop checkout.
  assert.throws(() => caseSources(root), /Case source count changed/);
  const successor = listMigrationArtifacts(root).at(-1);
  assert.equal(successor.name, "20261230120000_correct_shop_update_removal");
  assert.equal(successor.checksum, "bed6510fe73a95357a993dca15eea6fa10ed65f23d9698ef15a36e36d3ab97eb");
  renameSync(join(original, successor.name), join(root, successor.name));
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

test("shop source staging keeps the Case migration present, including on retry and interrupted cleanup", t => {
  const root = mkdtempSync(join(tmpdir(), "shop-update-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const original = join(root, "prisma/migrations");
  cpSync(process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations", original, { recursive: true });
  assert.throws(() => shopSources(root), /Shop source count changed/);
  reviewedShopSources(listMigrationArtifacts(root));
  renameSync(join(original, providerMigration), join(root, providerMigration));
  renameSync(join(original, refundHistoryMigration), join(root, refundHistoryMigration));
  const sources = shopSources(root);
  assert.equal(sources.size, 475);
  const installed = [...sources.keys()].filter(n => !HELD.includes(n));
  const names = () => listMigrationArtifacts(root).map(f => f.name);
  for (const scenario of ["pending", "applied", "interrupted", "shop changed", "peer changed", "hold returned"]) {
    const temp = join(root, scenario);
    mkdirSync(temp);
    const holding = join(temp, "shop-update-held");
    const run = command => stageShop(command, scenario === "applied" ? "applied" : "pending", temp, root);
    if (scenario === "interrupted") {
      mkdirSync(holding);
      renameSync(join(original, HELD[0]), join(holding, HELD[0]));
    } else {
      run("stage");
      if (scenario === "applied") {
        assert.throws(() => run("target"));
        assert.deepEqual(names(), installed);
      } else {
        assert.deepEqual(names(), installed.filter(n => n !== SHOP_TARGET));
        assert.ok(names().includes(TARGET));
        if (scenario === "pending") {
          run("target");
          assert.deepEqual(names(), installed);
          assert.throws(() => run("target"));
        } else if (scenario === "hold returned") {
          renameSync(join(holding, HELD[0]), join(original, HELD[0]));
          assert.throws(() => run("target"));
          assert.ok(!names().includes(SHOP_TARGET));
        } else {
          const [folder, name] = scenario === "shop changed" ? [holding, SHOP_TARGET] : [original, TARGET];
          const sql = join(folder, name, "migration.sql");
          writeFileSync(sql, "-- source changed\n");
          assert.throws(() => run("target"), /Shop source inventory changed/);
          assert.ok(!names().includes(SHOP_TARGET));
          cpSync(join(process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations", name, "migration.sql"), sql);
        }
      }
    }
    run("restore");
    assert.deepEqual(shopSources(root), sources);
    // A new release run needs its own holding directory, even after cleanup.
    assert.throws(() => run("stage"), { code: "EEXIST" });
    assert.deepEqual(shopSources(root), sources);
  }
});
