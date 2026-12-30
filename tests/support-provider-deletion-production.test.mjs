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
  SUPPORT_MANIFEST, SUPPORT_TARGET, supportSources, stageSupport,
} from "../scripts/support-provider-deletion-stage.mjs";
import { readSupportLedger } from "../scripts/support-provider-deletion-ledger.mjs";
import { compareSupportReceipts, readSupportPosture } from "../scripts/support-provider-deletion-posture.mjs";
import { collectReviewedPendingMigrationIssues } from "../scripts/assert-reviewed-pending-migrations.mjs";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";

import { REFUND_TARGET } from "../scripts/order-refund-history-stage.mjs";

const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const all = listMigrationArtifacts(process.cwd(), { migrationRoot });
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
const tail = [stock, privacy, CASE, SHOP_TARGET, REFUND_TARGET, SUPPORT_TARGET];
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
  return readSupportLedger({ query: async sql => {
    assert.match(sql, /^\s*SELECT\b[^;]+FROM public\._prisma_migrations\s*$/iu);
    assert.doesNotMatch(sql, /\b(WHERE|DISTINCT|LIMIT|GROUP BY)\b/iu);
    return { rows: [...rows, ...exceptions] };
  } }, inventory);
}

test("only 473 reviewed successes and the three exact rollbacks may precede deletion correction", async () => {
  const before = await inspect(pending);
  const after = await inspect(applied);
  assert.equal(after.applied, 474);
  assert.equal(after.state, "applied");
  assert.deepEqual(before, { ...after, state: "pending", applied: 473, targetHistory: null });
  assert.deepEqual(await inspect(applied.toReversed(), sources, history.toReversed()), after);
  for (const item of history) {
    await assert.rejects(inspect(pending, sources, history.filter(r => r !== item)));
    await assert.rejects(inspect(pending, sources, history.map(r => r === item ? { ...r, checksum: "f".repeat(64) } : r)));
  }
  for (const row of HELD) await assert.rejects(inspect(pending.concat(attempt(row, 900))));
  for (const rows of [
    pending.slice(0, -1), pending.filter(r => r.migration_name !== REFUND_TARGET), pending.filter(r => r.migration_name !== CASE),
    pending.map(r => r.migration_name === may ? { ...r, checksum: sources.get(may) } : r),
    applied.concat(attempt(SUPPORT_TARGET, 800)),
  ]) await assert.rejects(inspect(rows));
  for (const change of [
    { started_us: pending.at(-1).finished_us }, { started_us: "99999999999999999" },
    { finished_at: null }, { applied_steps_count: 0 }, { checksum: "0".repeat(64) },
    { rolled_back_us: "1" }, { id: history[0].id }, { id: applied[0].id },
  ]) await assert.rejects(inspect([...pending, { ...applied.at(-1), ...change }]));
  await assert.rejects(inspect(pending, new Map(sources).set(SUPPORT_TARGET, "0".repeat(64))));
});

test("both snapshots require one exact provider authority and unambiguous prior work", async () => {
  for (const state of ["pending", "applied"]) {
    const good = { read_only: true, owner_ok: true, protected: true, roles_ok: true,
      identity_ok: true, access_ok: true, preserved: "a".repeat(64), body: state === "pending" ? "a86a07ebc617e406e5cd4288f1c283e7ed3a267ca23e294a7e42a5056e07d782" : "600c195173744934a0162b8fa7a51a77f7794c31d3f17606c66054fd22f09bed" };
    const client = (rows, ready = true) => ({ query: async (sql, args) => {
      assert.doesNotMatch(sql, /\b(INSERT INTO|UPDATE public|DELETE FROM|ALTER TABLE|GRANT EXECUTE|SET ROLE)\b/iu);
      if (!args) return { rows };
      assert.deepEqual(args, [state === "pending"]);
      return { rows: [{ ready }] };
    } });
    assert.equal(await readSupportPosture(client([good]), state), good.preserved);
    for (const key of Object.keys(good)) {
      await assert.rejects(readSupportPosture(client([{ ...good, [key]: false }]), state));
    }
    await assert.rejects(readSupportPosture(client([]), state));
    await assert.rejects(readSupportPosture(client([good, good]), state));
    await assert.rejects(readSupportPosture(client([good], false), state));
  }
});

test("the provider receipt preserves the exact refund installation and every earlier peer", async () => {
  const after = {
    ...await inspect(applied), target: SUPPORT_TARGET, manifest: SUPPORT_MANIFEST,
    runId: "1", release: "a".repeat(40), casePosture: "b".repeat(64), shopPosture: "c".repeat(64),
    installed: "d".repeat(64), preserved: "e".repeat(64),
  };
  const before = { ...after, ...await inspect(pending) };
  compareSupportReceipts(before, after);
  compareSupportReceipts(after, after);
  for (const key of Object.keys(after)) {
    assert.throws(() => compareSupportReceipts(before, { ...after, [key]: "invalid" }));
  }
  assert.throws(() => compareSupportReceipts(before, before));
});

test("cutover excludes earlier account deferrals before classifying tickets", () => {
  const sql = all.find(f => f.name === SUPPORT_TARGET).sql;
  const sequence = [
    "BEGIN;", "SET LOCAL lock_timeout = '3s';", "SET LOCAL statement_timeout = '3500ms';",
    "IF prior_ms > 4000 THEN", "set_config('transaction_timeout', '4s', true)",
    "public.grainline_user_provider_deleted_defer(text)",
    "public.grainline_seller_account_deletion_pause(text,text,text,bigint,uuid)",
    'LOCK TABLE ONLY public."SellerProfilePrivate" IN EXCLUSIVE MODE;',
    'LOCK TABLE public."SupportRequest" IN SHARE ROW EXCLUSIVE MODE;',
    "Unresolved legacy deletion work needs review",
    "CREATE OR REPLACE FUNCTION public.grainline_support_request_provider_deletion_upsert(",
    "COMMIT;",
  ];
  let last = -1;
  for (const token of sequence) {
    assert.ok(sql.indexOf(token) > last, token);
    last = sql.indexOf(token);
  }
  assert.doesNotMatch(sql, /LOCK TABLE (?:ONLY )?public\."User"/u);
  const path = file => readFileSync(join("src/lib", file + ".ts"), "utf8");
  const caller = path("accountDeletion").split("async function deferProviderDeletedAccountAnonymization(")[1]
    .split("await invalidateAccountStateCache")[0];
  assert.match(caller, /await withDbUserContext\(input\.userId, async \(tx\) => \{\s*const user = await deferProviderDeletedUserAccount\(tx, \{[^}]+\}\);\s*await pauseSellerForAccountDeletion\(tx,[^;]+;\s*if \(!user\) throw [^;]+;\s*await upsertProviderDeletionSupportRequest\(tx, message\);\s*\}\);/u);
  assert.match(path("dbUserContext"), /prisma\.\$transaction\(async \(tx\) => \{\s*const contextualTx = await setDbUserContext\(tx, normalizedUserId\);\s*return operation\(contextualTx\);/u);
  assert.match(path("userAccountDeletionAccess"), /SELECT \* FROM public\.grainline_user_provider_deleted_defer\(/u);
  assert.match(path("sellerAccountDeletionPrivateAccess"), /SELECT public\.grainline_seller_account_deletion_pause\(/u);
  assert.match(path("supportRequestAccess"), /SELECT public\.grainline_support_request_provider_deletion_upsert\(/u);
});

test("hold the three unrelated migrations through both grant audits and restore after interruption", t => {
  const root = mkdtempSync(join(tmpdir(), "grainline-provider-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "prisma/migrations");
  cpSync(migrationRoot, dir, { recursive: true });
  const path = name => join(dir, name);
  const names = () => listMigrationArtifacts(root).map(f => f.name);
  const audit = (rows, expectedPending) => assert.deepEqual(collectReviewedPendingMigrationIssues({
    directoryNames: names(), rows: [...rows, ...history], expectedPending,
  }), []);
  for (const name of ["pending", "applied", "interrupted", "drift"]) {
    const temp = join(root, name);
    mkdirSync(temp);
    const holding = join(temp, "support-provider-deletion-held");
    const run = command => stageSupport(command, name === "applied" ? name : "pending", temp, root);
    if (name === "interrupted") {
      mkdirSync(holding);
      renameSync(path(HELD[0]), join(holding, HELD[0]));
    } else {
      run("stage");
      assert.equal(names().length, name === "applied" ? 474 : 473);
      assert.ok(existsSync(path(REFUND_TARGET)));
      if (name === "applied") assert.throws(() => run("target"));
      if (name === "drift") {
        for (const sql of [join(holding, SUPPORT_TARGET, "migration.sql"), join(path(REFUND_TARGET), "migration.sql")]) {
          const previous = readFileSync(sql);
          writeFileSync(sql, "changed");
          assert.throws(() => run("target"));
          writeFileSync(sql, previous);
        }
      } else {
        if (name === "pending") {
          audit(pending, []);
          run("target");
          audit(pending, [SUPPORT_TARGET]);
        }
        audit(applied, []);
        assert.equal(names().length, 474);
        assert.ok(HELD.every(n => !existsSync(path(n))));
      }
    }
    run("restore");
    assert.deepEqual(supportSources(root), sources);
  }
});

test("both provider inspections require the shop pause to be cleared before reading a snapshot", () => {
  const source = readFileSync("scripts/support-provider-deletion-inspect.mjs", "utf8");
  assert.match(source, /import \{ shopPauseActive \} from "\.\/shop-update-removal-pause\.mjs"/u);
  assert.match(source, /assert\.equal\(await shopPauseActive\(client, config\.releaseCommit\), false,/u);
  assert.ok(source.indexOf("await shopPauseActive(") < source.indexOf("await readSupportSnapshot("));
  assert.doesNotMatch(source, /changeShopPause/u);
});

test("the protected support deployment inherits the exact reader main and CI checks and only adds its target", () => {
  function workflow(name) {
    return yaml.load(readFileSync(".github/workflows/" + name + "-production.yml", "utf8"), { schema: yaml.JSON_SCHEMA });
  }
  const job = workflow("support-provider-deletion");
  const prior = workflow("order-refund-history");
  assert.deepEqual(Object.keys(job.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(job.jobs), ["apply"]);
  assert.deepEqual(job.permissions, prior.permissions);
  assert.deepEqual(job.concurrency, prior.concurrency);
  const { steps, ...current } = job.jobs.apply;
  const { steps: old, ...shop } = prior.jobs.apply;
  assert.deepEqual(current, { ...shop, name: "Separate provider deletion requests",
    if: shop.if.replace("reader_rollout_reviewed", "provider_callers_reviewed")
      .replace("apply-reviewed-order-refund-history", "apply-reviewed-support-provider-deletion") });
  const input = job.on.workflow_dispatch.inputs.provider_callers_reviewed;
  assert.equal(input.default, false);
  assert.equal(input.required, true);
  assert.equal(input.type, "boolean");
  assert.equal(steps.length, old.length);
  assert.equal(steps[4].env, undefined);
  assert.ok(steps[4].run.startsWith("node --test tests/support-provider-deletion-production.test.mjs"));
  assert.ok(steps[4].run.split(/\s+/u).includes("tests/shop-update-removal-pause.test.mjs"));
  assert.equal(steps[5].id, "preflight");
  assert.equal(steps[17].with["retention-days"], 30);
  assert.notEqual(steps[6].with.name, steps[17].with.name);
  assert.deepEqual(Object.keys(job.on.workflow_dispatch.inputs),
    ["release_commit", "main_ci_run_id", "provider_callers_reviewed", "confirmation"]);
  for (const [i, step] of steps.entries()) {
    assert.equal(step.if, old[i].if);
    assert.equal(step["continue-on-error"], undefined);
    if (i < 3) assert.deepEqual(step, old[i]);
    if (i === 3 || i === 11) {
      assert.deepEqual(step, { ...old[i], with: { ...old[i].with,
        script: old[i].with.script.replaceAll("Refund history", "Support deletion") } });
    }
    if (i !== 10) assert.deepEqual(step.env, old[i].env);
    if (i >= 5 && old[i].run) assert.equal(step.run, old[i].run.replace("order-refund-history", "support-provider-deletion"));
    if (i === 6 || i === 17) {
      assert.equal(step.uses, old[i].uses);
      assert.equal(step.with["if-no-files-found"], "error");
      assert.equal(step.with.path, old[i].with.path.replace("order-refund-history", "support-provider-deletion"));
    }
  }
  assert.deepEqual(steps[10].env, { ...old[10].env, REVIEWED_PENDING_MIGRATIONS: SUPPORT_TARGET });
  assert.equal(steps.filter(s => s.run?.includes("migrate deploy")).length, 1);
});
