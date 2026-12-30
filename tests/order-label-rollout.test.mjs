import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HELD, SHOP_TARGET, TARGET as CASE } from "../scripts/pending-order-case-ledger.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION as may,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 as original,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";
import { REFUND_TARGET } from "../scripts/order-refund-history-stage.mjs";
import { LABEL_STEPS, labelSources, stageLabels, verifyLabelSources } from "../scripts/order-label-rollout-stage.mjs";
import { compareLabelLedgers, readLabelLedger } from "../scripts/order-label-rollout-ledger.mjs";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { reviewedShippingSources, reviewedRefundSources } from "./helpers/reviewed-shipping-sources.mjs";

const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const all = reviewedShippingSources(listMigrationArtifacts(process.cwd(), { migrationRoot }));
const refund = new Map(reviewedRefundSources(all).map(m => [m.name, m.checksum]));
const sources = new Map(all.map(m => [m.name, m.checksum]));
const stock = "20261228010000_correct_catalog_in_stock_availability";
const privacy = "20261222030000_prepare_seller_list_buyer_email_removal";
const manual = "20261023040000_repair_resend_failed_event_suppressions";
const base = 1800000000000000n;
function attempt(name, i) {
  const start = base + 2n * BigInt(i);
  return {
    id: "ok-" + i, migration_name: name, checksum: name === may ? original : sources.get(name),
    started_us: String(start), finished_us: String(start + 1n),
    finished_at: new Date(Number((start + 1n) / 1000n)), rolled_back_at: null, rolled_back_us: null,
    applied_steps_count: name === manual ? 0 : 1,
  };
}
const tail = [stock, privacy, CASE, SHOP_TARGET, REFUND_TARGET];
const applied = [...refund.keys()].filter(name => ![...HELD, ...tail].includes(name)).concat(tail).map(attempt);
const history = [
  ["20260423000000_add_listing_variants", sources.get("20260423_add_listing_variants")],
  ["20260801194000_enable_direct_upload_rls", "41c2099157737e7457997d5ad71932671f5813dcbb436b699671b8af29458ffb"],
  ["20261002160000_add_user_email_suppression_key_index", "a28a86aeec3084e4a41341d415fd1fd98446d32939f0fe55d0e53d5e27d8dece"],
].map(([migration_name, checksum], i) => ({
  id: "rollback-" + i, migration_name, checksum, started_us: String(base - 100n),
  finished_at: null, finished_us: null, rolled_back_at: new Date(Number((base - 99n) / 1000n)),
  rolled_back_us: String(base - 99n), applied_steps_count: 0,
}));

const ordered = [...applied, ...LABEL_STEPS.map((s, i) => attempt(s.name, applied.length + i))];
function inspect(target, receipts, rollbacks = history) {
  return readLabelLedger({
    async query(sql) {
      assert.match(sql, /^\s*SELECT\b[^;]+FROM public\._prisma_migrations\s*$/iu);
      assert.doesNotMatch(sql, /\b(WHERE|DISTINCT|LIMIT|GROUP BY)\b/iu);
      return { rows: [...receipts, ...rollbacks] };
    },
  }, sources, target);
}

test("label steps accept only a complete ordered prefix above the sealed refund ledger", async () => {
  assert.equal(applied.length, 473);
  for (const { name, applied: count } of LABEL_STEPS) {
    const done = ordered.slice(0, count);
    const pending = done.slice(0, -1);
    const before = await inspect(name, pending);
    const after = await inspect(name, done);
    assert.equal(before.applied, count - 1);
    assert.equal(before.state, "pending");
    assert.equal(after.applied, count);
    assert.equal(after.state, "applied");
    compareLabelLedgers(before, after);
    compareLabelLedgers(after, after);
    assert.deepEqual(await inspect(name, done.toReversed(), history.toReversed()), after);
    assert.throws(() => compareLabelLedgers(before, before));
    assert.throws(() => compareLabelLedgers({ ...before, predecessor: "0".repeat(64) }, after));
    assert.throws(() => compareLabelLedgers(after, { ...after, history: after.history.with(0, "0".repeat(64)) }));
    await assert.rejects(inspect(name, done, history.slice(1)));
    await assert.rejects(inspect(name, pending.slice(0, -1)));
    await assert.rejects(inspect(name, [...done, done.at(-1)]));
    if (count < ordered.length) await assert.rejects(inspect(name, ordered));
    for (const index of [472, ...done.slice(473).map((_, i) => i + 473)]) {
      const row = done[index];
      for (const change of [
        { id: done[0].id }, { id: history[0].id }, { checksum: "0".repeat(64) },
        { applied_steps_count: 0 }, { finished_at: null }, { rolled_back_at: new Date() },
        { started_us: done[index - 1].finished_us }, { finished_us: "1" },
      ]) await assert.rejects(inspect(name, done.with(index, { ...row, ...change })));
      if (index < count - 1) await assert.rejects(inspect(name, done.filter((_, i) => i !== index)), undefined,
        "a missing predecessor cannot be mistaken for a pending successor");
    }
  }
  // The alternate deletion chain has a different predecessor, even at the same count.
  const other = { ...ordered[473], migration_name: "20261230130000_separate_provider_deletion_requests",
    checksum: "031401e7d445eaae448f6755ccab15e34be47e089754080e0a3a91b00d88b3ac" };
  await assert.rejects(inspect(LABEL_STEPS[0].name, ordered.slice(0, 473).concat(other)));
  const future = { ...other, id: "future", migration_name: "20261231120000_correct_order_legacy_label_receipts",
    checksum: "80eae0df7aaa5b31fee65364b0ace9f17ea399dcfb7ed435806cf6c6885c9f95" };
  await assert.rejects(inspect(LABEL_STEPS.at(-1).name, [...ordered, future]));
  await assert.rejects(inspect(future.migration_name, ordered));
  await assert.rejects(inspect(HELD[0], ordered));
});

test("only the next label migration can be returned before the next exact audit", () => {
  const root = mkdtempSync(join(tmpdir(), "order-label-rollout-"));
  try {
    const dir = join(root, "prisma", "migrations");
    mkdirSync(dir, { recursive: true });
    copyFileSync("prisma/migrations/migration_lock.toml", join(dir, "migration_lock.toml"));
    for (const row of all) {
      mkdirSync(join(dir, row.name));
      copyFileSync(row.file, join(dir, row.name, "migration.sql"));
    }
    function visible() {
      return listMigrationArtifacts(root).map(m => m.name);
    }
    assert.deepEqual(labelSources(root), sources);
    const prefix = [...refund.keys()].filter(n => !HELD.includes(n));
    for (const step of LABEL_STEPS) {
      const temp = mkdtempSync(join(root, "runner-"));
      const stage = (cmd, current, target = step.name) => stageLabels(cmd, target, current, temp, root);
      assert.throws(() => stage("stage", step.applied - 2));
      assert.throws(() => stage("stage", step.applied - 1, HELD[1]));
      stage("stage", step.applied - 1);
      assert.deepEqual(visible(), prefix);
      assert.throws(() => stage("target", step.applied));
      assert.throws(() => stage("target", step.applied - 1, HELD[1]));
      stage("target", step.applied - 1);
      prefix.push(step.name);
      assert.deepEqual(visible(), prefix);
      assert.throws(() => stage("target", step.applied - 1));
      stage("restore");
      assert.deepEqual(labelSources(root), sources);
      const restart = mkdtempSync(join(root, "installed-"));
      stageLabels("stage", step.name, step.applied, restart, root);
      assert.deepEqual(visible(), prefix);
      stageLabels("restore", null, null, restart, root);
    }
    const temp = mkdtempSync(join(root, "interrupted-"));
    const hold = join(temp, "order-label-held");
    mkdirSync(hold);
    renameSync(join(dir, HELD[0]), join(hold, HELD[0]));
    stageLabels("restore", null, null, temp, root);
    assert.deepEqual(labelSources(root), sources);
    const file = join(dir, LABEL_STEPS.at(-1).name, "migration.sql");
    const original = readFileSync(file);
    writeFileSync(file, Buffer.concat([original, Buffer.from("\n")]));
    assert.throws(() => labelSources(root));
    writeFileSync(file, original);
    assert.deepEqual(readdirSync(hold), []);
    assert.throws(() => verifyLabelSources([...sources].slice(0, -1)));
    assert.throws(() => verifyLabelSources([...sources, ["unknown", "0".repeat(64)]]));
    assert.throws(() => verifyLabelSources([...sources].toReversed()));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
