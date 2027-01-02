import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HELD } from "../scripts/pending-order-case-ledger.mjs";
import { replySources } from "../scripts/review-reply-stage.mjs";
import { checkedPrefix, checksum, manifest, successor } from "../scripts/review-notice-posture.mjs";
import { noticeSources, noticeStage } from "../scripts/review-notice-stage.mjs";
import { refundLookupMigration, staffTicketMigration, noticeMigration, preferenceMigration, reviewedPreferenceSources, reviewedNoticeSources, supportExportMigration } from "./helpers/reviewed-shipping-sources.mjs";
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";

const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const currentSources = listMigrationArtifacts(process.cwd(), { migrationRoot });
const files = reviewedNoticeSources(currentSources);
const entries = (items) => items.map((m) => [m.name, m.checksum]);
const prefix = new Map(entries(reviewedPreferenceSources(currentSources)));
const all = new Map(entries(files));

test("the notice requires the exact 1150 preference and all previous sources in order", () => {
  assert.equal(successor, noticeMigration);
  assert.equal([...prefix.keys()].at(-1), preferenceMigration);
  assert.equal(prefix.size, 481);
  assert.equal(all.size, 482);
  assert.deepEqual([...all].at(-1), [successor, checksum]);
  assert.equal(sha256(files.map((m) => m.name + " " + m.checksum + "\n").join("")), manifest);
  assert.deepEqual([...checkedPrefix(all)], [...prefix]);
  assert.throws(() => checkedPrefix(prefix));
  assert.throws(() => checkedPrefix(new Map([...all].reverse())));
  assert.throws(() => checkedPrefix(new Map(all).set("unexpected", checksum)));
  for (const name of [successor, preferenceMigration, ...HELD]) {
    const missing = new Map(all);
    missing.delete(name);
    assert.throws(() => checkedPrefix(missing));
    assert.throws(() => checkedPrefix(new Map(all).set(name, "0".repeat(64))));
  }
});

test("stage 478 then 479, verify and restore 482, including an interrupted move", (t) => {
  const trial = mkdtempSync(join(realpathSync(tmpdir()), "review-notice-"));
  t.after(() => rmSync(trial, { force: true, recursive: true }));
  const root = join(trial, "clean");
  const source = join(root, "prisma/migrations");
  const temp = join(trial, "temp");
  const held = join(temp, "review-notice");
  mkdirSync(temp);
  cpSync(migrationRoot, source, { recursive: true });
  assert.throws(() => noticeSources(root));
  renameSync(join(source, refundLookupMigration), join(trial, refundLookupMigration));
  renameSync(join(source, staffTicketMigration), join(trial, staffTicketMigration));
  assert.throws(() => noticeSources(root));
  renameSync(join(source, supportExportMigration), join(trial, supportExportMigration));
  const stage = (command) => noticeStage(command, root, temp);
  const visible = () =>
    readdirSync(source)
      .filter((n) => n !== "migration_lock.toml")
      .sort((a, b) => a.localeCompare(b, "en"));
  const installed = [...prefix.keys()].filter((n) => !HELD.includes(n));
  assert.equal(installed.length, 478);
  assert.deepEqual(noticeSources(root), all);
  assert.throws(() => replySources(root));
  const slot = join(source, successor);
  renameSync(slot, join(trial, "notice"));
  assert.deepEqual(replySources(root), prefix);
  assert.throws(() => noticeSources(root));
  renameSync(join(trial, "notice"), slot);
  assert.throws(() => noticeStage("stage", root, root));
  assert.deepEqual(stage("stage"), all);
  assert.deepEqual(visible(), installed);
  assert.throws(() => stage("stage"));
  assert.throws(() => stage("verify"));
  const extra = join(held, HELD[0], "extra");
  writeFileSync(extra, "x");
  assert.throws(() => stage("target"));
  renameSync(extra, join(trial, "extra"));
  for (const file of [join(source, preferenceMigration, "migration.sql"), join(held, successor, "migration.sql")]) {
    const saved = join(trial, "saved");
    renameSync(file, saved);
    assert.throws(() => stage("target"));
    writeFileSync(file, "--changed");
    assert.throws(() => stage("target"));
    assert.throws(() => stage("restore"));
    rmSync(file);
    symlinkSync(saved, file);
    assert.throws(() => stage("target"));
    rmSync(file);
    renameSync(saved, file);
    assert.deepEqual(visible(), installed);
  }
  assert.deepEqual(stage("target"), all);
  assert.deepEqual(visible(), [...installed, successor]);
  assert.deepEqual(stage("verify"), all);
  assert.throws(() => stage("target"));
  assert.deepEqual(stage("restore"), all);
  assert.deepEqual(readdirSync(held), []);
  renameSync(join(source, HELD[0]), join(held, HELD[0]));
  assert.deepEqual(stage("restore"), all);
  renameSync(join(source, preferenceMigration), join(held, preferenceMigration));
  assert.throws(() => stage("restore"));
  renameSync(join(held, preferenceMigration), join(source, preferenceMigration));
  assert.deepEqual(stage("restore"), all);
  assert.deepEqual(visible(), [...all.keys()]);
  assert.deepEqual(noticeSources(root), all);
});
