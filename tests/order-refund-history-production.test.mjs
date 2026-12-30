import { isolateShippingFixtures, reviewedShippingSources, reviewedRefundSources } from "./helpers/reviewed-shipping-sources.mjs";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import yaml from "js-yaml";
import { HELD, SHOP_TARGET, TARGET as CASE } from "../scripts/pending-order-case-ledger.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION as may,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 as original,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";
import {
  REFUND_MANIFEST, REFUND_TARGET, refundSources, stageRefund,
} from "../scripts/order-refund-history-stage.mjs";
import { readRefundLedger } from "../scripts/order-refund-history-ledger.mjs";
import { compareRefundReceipts, readRefundPosture } from "../scripts/order-refund-history-posture.mjs";
import { collectReviewedPendingMigrationIssues } from "../scripts/assert-reviewed-pending-migrations.mjs";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";

const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const all = reviewedRefundSources(reviewedShippingSources(listMigrationArtifacts(process.cwd(), { migrationRoot })));
const sources = new Map(all.map(f => [f.name, f.checksum]));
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
const applied = [...sources.keys()].filter(name => ![...HELD, ...tail].includes(name)).concat(tail).map(attempt);
const pending = applied.slice(0, -1);
const history = [
  ["20260423000000_add_listing_variants", sources.get("20260423_add_listing_variants")],
  ["20260801194000_enable_direct_upload_rls", "41c2099157737e7457997d5ad71932671f5813dcbb436b699671b8af29458ffb"],
  ["20261002160000_add_user_email_suppression_key_index", "a28a86aeec3084e4a41341d415fd1fd98446d32939f0fe55d0e53d5e27d8dece"],
].map(([migration_name, checksum], i) => ({
  id: "rollback-" + i, migration_name, checksum, started_us: String(base - 100n),
  finished_at: null, finished_us: null, rolled_back_at: new Date(Number((base - 99n) / 1000n)),
  rolled_back_us: String(base - 99n), applied_steps_count: 0,
}));
function inspect(rows, inventory = sources, exceptions = history) {
  return readRefundLedger({ query: async sql => {
    assert.match(sql, /^\s*SELECT\b[^;]+FROM public\._prisma_migrations\s*$/iu);
    assert.doesNotMatch(sql, /\b(WHERE|DISTINCT|LIMIT|GROUP BY)\b/iu);
    return { rows: [...rows, ...exceptions] };
  } }, inventory);
}

test("only 472 reviewed successes and the three exact rollbacks may precede reader installation", async () => {
  const before = await inspect(pending);
  const after = await inspect(applied);
  assert.equal(after.applied, 473);
  assert.equal(after.state, "applied");
  assert.deepEqual(before, { ...after, state: "pending", applied: 472, targetHistory: null });
  assert.deepEqual(await inspect(applied.toReversed(), sources, history.toReversed()), after);
  for (const item of history) {
    await assert.rejects(inspect(pending, sources, history.filter(r => r !== item)));
    await assert.rejects(inspect(pending, sources, history.map(r => r === item ? { ...r, checksum: "f".repeat(64) } : r)));
  }
  for (const row of HELD) await assert.rejects(inspect(pending.concat(attempt(row, 900))));
  for (const rows of [
    pending.slice(0, -1), pending.filter(r => r.migration_name !== CASE),
    pending.map(r => r.migration_name === may ? { ...r, checksum: sources.get(may) } : r),
    applied.concat(attempt(REFUND_TARGET, 800)),
  ]) await assert.rejects(inspect(rows));
  for (const change of [
    { started_us: pending.at(-1).finished_us }, { started_us: "99999999999999999" },
    { finished_at: null }, { applied_steps_count: 0 }, { checksum: "0".repeat(64) },
    { rolled_back_us: "1" }, { id: history[0].id }, { id: applied[0].id },
  ]) await assert.rejects(inspect([...pending, { ...applied.at(-1), ...change }]));
  await assert.rejects(inspect(pending, new Map(sources).set(REFUND_TARGET, "0".repeat(64))));
});

test("the Case refund helper stays internal when staff and runtime readers are checked", async () => {
  const signature = "grainline_case_seller_refund_apply(text,text)";
  const complete = new Error("arguments captured");
  const client = {
    query: async (_query, args) => {
      if (args.length === 1) return { rows: [{
        read_only: true, owner_ok: true, forced: true, restricted: true,
        marker: "grainline:staff-read-bootstrap:00000000-0000-4000-8000-000000000000:" + "a".repeat(40),
        tables: "a".repeat(64), routines: "b".repeat(64),
      }] };
      const [signatures, access, writers] = args;
      assert.equal(signatures.filter(s => s === signature).length, 1);
      assert.equal(access[signatures.indexOf(signature)], "internal");
      assert.ok(writers.includes(signature.split("(")[0]));
      assert.equal(access[signatures.indexOf("grainline_order_seller_group_counts(text)")], "app");
      assert.equal(access[signatures.indexOf("grainline_order_staff_page_v2(text,text,integer,integer)")], "staff");
      throw complete;
    },
  };
  for (const state of ["pending", "applied"]) {
    await assert.rejects(readRefundPosture(client, state), err => err === complete);
  }
});

test("a receipt binds the installed shop, prior grants, writer and table state and exact restart", async () => {
  const props = {
    target: REFUND_TARGET, release: "f".repeat(40), runId: "7", manifest: REFUND_MANIFEST,
    casePosture: "a".repeat(64), shopPosture: "b".repeat(64), preserved: "c".repeat(64),
  };
  const before = { ...props, ...await inspect(pending), installed: null };
  const after = { ...props, ...await inspect(applied), installed: "d".repeat(64) };
  compareRefundReceipts(before, after);
  compareRefundReceipts(after, after);
  for (const field of Object.keys(after)) {
    assert.throws(() => compareRefundReceipts(after, { ...after, [field]: "0".repeat(64) }));
  }
  for (const i of [0, pending.length - 1, applied.length - 1]) {
    const altered = await inspect(applied.with(i, { ...applied[i], id: "other" }));
    assert.throws(() => compareRefundReceipts(after, { ...after, ...altered }));
  }
  assert.throws(() => compareRefundReceipts(before, before));
});

test("hold the three unrelated migrations through both grant audits and restore after interruption", t => {
  const root = mkdtempSync(join(tmpdir(), "grainline-refund-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "prisma/migrations");
  cpSync(migrationRoot, dir, { recursive: true });
  isolateShippingFixtures(root);
  const path = name => join(dir, name);
  const names = () => listMigrationArtifacts(root).map(f => f.name);
  const audit = (rows, expectedPending) => assert.deepEqual(collectReviewedPendingMigrationIssues({
    directoryNames: names(), rows: [...rows, ...history], expectedPending,
  }), []);
  for (const name of ["pending", "applied", "interrupted", "drift"]) {
    const temp = join(root, name);
    mkdirSync(temp);
    const holding = join(temp, "order-refund-history-held");
    const run = command => stageRefund(command, name === "applied" ? name : "pending", temp, root);
    if (name === "interrupted") {
      mkdirSync(holding);
      renameSync(path(HELD[0]), join(holding, HELD[0]));
    } else {
      run("stage");
      assert.equal(names().length, name === "applied" ? 473 : 472);
      assert.ok(existsSync(path(SHOP_TARGET)));
      if (name === "applied") assert.throws(() => run("target"));
      if (name === "drift") {
        for (const sql of [join(holding, REFUND_TARGET, "migration.sql"), join(path(SHOP_TARGET), "migration.sql")]) {
          const previous = readFileSync(sql);
          writeFileSync(sql, "changed");
          assert.throws(() => run("target"));
          writeFileSync(sql, previous);
        }
      } else {
        if (name === "pending") {
          audit(pending, []);
          run("target");
          audit(pending, [REFUND_TARGET]);
        }
        audit(applied, []);
        assert.equal(names().length, 473);
        assert.ok(HELD.every(n => !existsSync(path(n))));
      }
    }
    run("restore");
    assert.deepEqual(refundSources(root), sources);
  }
});

test("inspection stops on unexpected owner, staff role, table rights, RLS or a missing reader", async () => {
  const row = {
    read_only: true, owner_ok: true, restricted: true, forced: true, tables: "e".repeat(64),
    routines: "a".repeat(64), marker: "grainline:staff-read-bootstrap:00000000-0000-4000-8000-000000000000:" + "0".repeat(40),
  };
  for (const entry of ["read_only", "owner_ok", "restricted", "forced", "marker", "tables", "routines", null]) {
    let count = 0;
    await assert.rejects(readRefundPosture({ query: async sql => {
      assert.doesNotMatch(sql, /\b(INSERT INTO|UPDATE public|DELETE FROM|ALTER TABLE|GRANT EXECUTE|SET ROLE)\b/iu);
      count++;
      return { rows: count === 1 ? [{ ...row, [entry]: false }] : [] };
    } }, "applied"));
    assert.equal(count, entry ? 1 : 2);
  }
});

test("both reader inspections require the shop pause to be cleared before reading a snapshot", () => {
  const source = readFileSync("scripts/order-refund-history-inspect.mjs", "utf8");
  assert.match(source, /import \{ shopPauseActive \} from "\.\/shop-update-removal-pause\.mjs"/u);
  assert.match(source, /assert\.equal\(await shopPauseActive\(client, config\.releaseCommit\), false,/u);
  assert.ok(source.indexOf("await shopPauseActive(") < source.indexOf("await readRefundSnapshot("));
  assert.doesNotMatch(source, /changeShopPause/u);
});

test("the protected reader deployment inherits the exact shop main and CI checks and only adds its target", () => {
  function workflow(name) {
    return yaml.load(readFileSync(".github/workflows/" + name + "-production.yml", "utf8"), { schema: yaml.JSON_SCHEMA });
  }
  const job = workflow("order-refund-history");
  const prior = workflow("shop-update-removal");
  assert.deepEqual(Object.keys(job.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(job.jobs), ["apply"]);
  assert.deepEqual(job.permissions, prior.permissions);
  assert.deepEqual(job.concurrency, prior.concurrency);
  const { steps, ...current } = job.jobs.apply;
  const { steps: old, ...shop } = prior.jobs.apply;
  assert.deepEqual(current, { ...shop, name: "Prepare additive Order refund history readers",
    if: shop.if.replace("writers_drained", "reader_rollout_reviewed")
      .replace("apply-reviewed-shop-update-removal", "apply-reviewed-order-refund-history") });
  const input = job.on.workflow_dispatch.inputs.reader_rollout_reviewed;
  assert.equal(input.default, false);
  assert.equal(input.required, true);
  assert.equal(input.type, "boolean");
  assert.equal(steps.length, old.length);
  assert.equal(steps[4].env, undefined);
  assert.ok(steps[4].run.startsWith("node --test tests/order-refund-history-production.test.mjs"));
  assert.ok(steps[4].run.split(/\s+/u).includes("tests/shop-update-removal-pause.test.mjs"));
  assert.equal(steps[5].id, "preflight");
  assert.equal(steps[17].with["retention-days"], 30);
  assert.notEqual(steps[6].with.name, steps[17].with.name);
  assert.deepEqual(Object.keys(job.on.workflow_dispatch.inputs),
    ["release_commit", "main_ci_run_id", "reader_rollout_reviewed", "confirmation"]);
  for (const [i, step] of steps.entries()) {
    assert.equal(step.if, old[i].if);
    assert.equal(step["continue-on-error"], undefined);
    if (i < 3) assert.deepEqual(step, old[i]);
    if (i === 3 || i === 11) {
      assert.deepEqual(step, { ...old[i], with: { ...old[i].with,
        script: old[i].with.script.replaceAll("Shop update removal", "Refund history") } });
    }
    if (i !== 10) assert.deepEqual(step.env, old[i].env);
    if (i >= 5 && old[i].run) assert.equal(step.run, old[i].run.replace("shop-update-removal", "order-refund-history"));
    if (i === 6 || i === 17) {
      assert.equal(step.uses, old[i].uses);
      assert.equal(step.with["if-no-files-found"], "error");
      assert.equal(step.with.path, old[i].with.path.replace("shop-update-removal", "order-refund-history"));
    }
  }
  assert.deepEqual(steps[10].env, { ...old[10].env, REVIEWED_PENDING_MIGRATIONS: REFUND_TARGET });
  assert.equal(steps.filter(s => s.run?.includes("migrate deploy")).length, 1);
});
