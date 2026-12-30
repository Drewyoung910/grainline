import assert from "node:assert/strict";
import { reviewedShopSources } from "./helpers/reviewed-refund-history-sources.mjs";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import yaml from "js-yaml";
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION, SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";
import {
  HELD, TARGET, STOCK_POSTURE_SQL, assertStockHistory, assertStockCatalog, verifyStockSources,
} from "../scripts/catalog-stock-production-inspect.mjs";

const withRefund = listMigrationArtifacts(process.cwd(), {
  migrationRoot: process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || undefined,
});
// Seal the successor tree before reconstructing the historical stock release.
// Check the sole downstream shop source before replaying the sealed privacy proof.
const withShop = reviewedShopSources(withRefund);
assert.equal(withShop.length, 475);
assert.equal(withShop.at(-1).name, "20261230120000_correct_shop_update_removal");
assert.equal(withShop.at(-1).checksum, "bed6510fe73a95357a993dca15eea6fa10ed65f23d9698ef15a36e36d3ab97eb");
assert.throws(() => verifyStockSources(withShop));
const current = withShop.slice(0, -1);
assert.equal(current.length, 474);
assert.equal(sha256(current.map(row => row.name + " " + row.checksum + "\n").join("")),
  "a738c41ed3f9f98093c64c1a7ea5ed2763dc47094ab2ddd088f657eff8064888");
const privacy = current.find(row => row.name === "20261222030000_prepare_seller_list_buyer_email_removal");
assert.equal(privacy?.checksum, "ee9672fe64e46c95f30984b1e9146513647ee92b9723338bac57bc51a5b0b266");
const full = current.filter(row => row !== privacy);
const seal = verifyStockSources(full);
const applied = full.filter(source => !HELD.includes(source.name)).map(({ name, checksum }) => ({
  migration_name: name,
  checksum: name === SCHEMA_NUMERIC_GUARDS_MIGRATION
    ? SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 : checksum,
  finished_at: new Date(1), rolled_back_at: null, applied_steps_count: 1,
}));
const pending = applied.slice(0, -1);
const target = applied.at(-1);

test("catalog correction binds the exact 473 sources and the two permitted ledgers", () => {
  assert.equal(target.migration_name, TARGET);
  assert.equal(pending.length, 468);
  assert.equal(assertStockHistory(pending, seal), "pending");
  assert.equal(assertStockHistory(applied, seal), "applied");
  for (const changed of [full.slice(0, -1), [...full, target], full.toReversed(),
    full.with(3, { ...full[3], checksum: "a".repeat(64) })]) {
    assert.throws(() => verifyStockSources(changed));
  }
});

test("a different 469th migration or a changed, missing or unresolved peer stops stock", () => {
  for (const name of [...HELD, "20261229010000_prepare_order_maker_fee"]) {
    assert.throws(() => assertStockHistory([...pending, { ...target, migration_name: name }], seal));
  }
  for (const change of [{ finished_at: null }, { applied_steps_count: 0 },
    { rolled_back_at: new Date() }, { checksum: "b".repeat(64) }]) {
    assert.throws(() => assertStockHistory([...pending, { ...target, ...change }], seal));
  }
  for (const bad of [applied.slice(1), [...applied, target], [...pending, pending[0]],
    pending.with(0, { ...pending[0], checksum: "0".repeat(64) }),
    pending.with(0, { ...pending[0], applied_steps_count: 0 }),
    [...pending, { ...pending[0], finished_at: null }]]) {
    assert.throws(() => assertStockHistory(bad, seal));
  }
});

test("only pinned historical manual peers and terminal zero-step attempts are supported", () => {
  const i = pending.findIndex(x => x.migration_name === "20261023040000_repair_resend_failed_event_suppressions");
  assert.ok(i >= 0);
  const manual = pending.with(i, { ...pending[i], applied_steps_count: 0 });
  const attempt = { ...manual[i], finished_at: null, rolled_back_at: new Date() };
  assert.equal(assertStockHistory([...manual, attempt], seal), "pending");
  assert.throws(() => assertStockHistory([...manual, { ...attempt, applied_steps_count: 1 }], seal));
  for (const name of [...HELD, TARGET]) {
    assert.throws(() => assertStockHistory([...manual, { ...attempt, migration_name: name }], seal));
  }
  const numeric = pending.findIndex(x => x.migration_name === SCHEMA_NUMERIC_GUARDS_MIGRATION);
  const newer = full.find(x => x.name === SCHEMA_NUMERIC_GUARDS_MIGRATION);
  assert.throws(() => assertStockHistory(pending.with(numeric, { ...pending[numeric], checksum: newer.checksum }), seal));
});

test("neither a ledger alone nor a matching body alone is enough", () => {
  const old = "bae736a139612caab90ea864c1928a5c26deacbc0663795cace1b4fdcc3c146b";
  const corrected = "7004118e6df26f5a2844440171f60920c951bb666e41a3e867474140387685ea";
  const row = { body: corrected, identity_ok: true, access_ok: true, forced: 4, posture: "c".repeat(64) };
  assert.equal(assertStockCatalog([row], "applied"), row.posture);
  assert.equal(assertStockCatalog([{ ...row, body: old }], "pending"), row.posture);
  assert.throws(() => assertStockCatalog([row], "pending"));
  assert.throws(() => assertStockCatalog([], "applied"));
  assert.throws(() => assertStockCatalog([row, row], "applied"));
  for (const change of [{ body: old }, { body: null }, { access_ok: false },
    { identity_ok: false }, { forced: 3 }, { posture: null }]) {
    assert.throws(() => assertStockCatalog([{ ...row, ...change }], "applied"));
  }
});

test("stock postflight requires unchanged permission metadata on install and restart", () => {
  const inspector = readFileSync("scripts/catalog-stock-production-inspect.mjs", "utf8");
  // Run just the receipt checks, with no database client or filesystem writes.
  const start = inspector.indexOf('if (stage === "postflight") {');
  const end = inspector.indexOf("writeFileSync(file(stage)", start);
  assert.ok(start >= 0 && end > start);
  const compare = new Function("assert", "stage", "readFileSync", "file", "state", "TARGET",
    "MANIFEST", "release", "posture", "runId", inspector.slice(start, end));
  const manifest = "a".repeat(64), release = "b".repeat(40), posture = "c".repeat(64);
  for (const state of ["pending", "applied"]) {
    const prior = { state, target: TARGET, manifest, release, posture, runId: "17" };
    const check = (current, runId = "17") => compare(assert, "postflight", () => JSON.stringify(prior),
      name => name, "applied", TARGET, manifest, release, current, runId);
    check(posture);
    assert.throws(() => check(posture, "18"));
    const changed = "d".repeat(64);
    assert.throws(() => check(changed), { code: "ERR_ASSERTION", actual: posture, expected: changed });
  }
});

const source = readFileSync(".github/workflows/catalog-stock-production.yml", "utf8");
const workflow = yaml.load(source, { schema: yaml.JSON_SCHEMA });
const job = workflow.jobs.apply;
const steps = job.steps;
const index = name => steps.findIndex(step => step.name === name);
const main = "a".repeat(40);
const paths = ["ci", "account-deletion-worker-bootstrap-proof", "conversation-message-force-proof",
  "notification-rls-ephemeral-proof", "order-staff-bootstrap-proof", "order-paid-repair-lock-proof",
  "order-account-deletion-concurrency-proof"];
const green = paths.map((path, i) => ({ id: 12 + i, path: `.github/workflows/${path}.yml`,
  head_sha: main, event: "push", head_branch: "main", status: "completed", conclusion: "success" }));

test("binds the latest seven workflows to the exact main push before owner access", async () => {
  const binding = steps[index("Bind stock to exact main and completed push workflows")];
  const execute = new (Object.getPrototypeOf(async function () {}).constructor)(
    "github", "context", "process", binding.with.script,
  );
  const run = (runs, branch = main, ci = green[0]) => execute({
    rest: { repos: { getBranch: async () => ({ data: { commit: { sha: branch } } }) },
      actions: { getWorkflowRun: async () => ({ data: ci }), listWorkflowRunsForRepo: Symbol("list") } },
    paginate: async () => runs,
  }, { sha: main, repo: {} }, { env: { REVIEWED_RELEASE_COMMIT: main, REVIEWED_MAIN_CI_RUN_ID: "12" } });
  await run(green);
  for (const item of green) {
    await assert.rejects(run(green.filter(x => x !== item)));
    await assert.rejects(run([...green, { ...item, id: 99, conclusion: "failure" }]));
  }
  await assert.rejects(run([...green, { ...green[0], id: 99 }]));
  await assert.rejects(run(green, "b".repeat(40)));
  await assert.rejects(run(green, main, { ...green[0], event: "pull_request" }));
  assert.ok(steps.indexOf(binding) < steps.findIndex(step => step.env?.DIRECT_URL));
});

test("manual stock release keeps the four holds, both grant audits and exact postflight", () => {
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.equal(job.environment, "Production");
  assert.deepEqual(workflow.concurrency, { group: "production-database-migrations", "cancel-in-progress": false });
  for (const guard of ["github.repository == 'Drewyoung910/grainline'", "github.ref == 'refs/heads/main'",
    "github.run_attempt == 1", "inputs.confirmation == 'apply-reviewed-catalog-stock'"]) {
    assert.ok(job.if.includes(guard));
  }
  const deploy = steps.filter(s => s.run === "npx prisma migrate deploy");
  assert.equal(deploy.length, 1);
  assert.equal(deploy[0].if, "steps.preflight.outputs.state == 'pending'");
  const audits = steps.filter(s => s.run === "node scripts/audit-runtime-db-grants.mjs --require-direct-url");
  assert.equal(audits.length, 2);
  const order = ["Inspect stock before release", "Stage installed sources", audits[0].name,
    "Restore only stock for application", deploy[0].name, "Check installed migration status",
    audits[1].name, "Restore all held sources", "Inspect stock after release"].map(index);
  assert.ok(order.every((n, i) => n >= 0 && (!i || order[i - 1] < n)));
  assert.equal(steps[index("Restore all held sources")].if, "always()");
  for (const step of steps) assert.equal(step["continue-on-error"], undefined);
  assert.doesNotMatch(source, /--allow-loopback|--staff-read-stage|migrate resolve|\bDATABASE_URL:|provision-runtime-db-role/u);
});

test("stock checks run with pinned actions and read-only permissions before database access", () => {
  assert.deepEqual(workflow.permissions, { actions: "read", contents: "read" });
  assert.equal(job.permissions, undefined);
  for (const step of steps.filter(s => s.uses)) {
    assert.match(step.uses, /^actions\/[a-z-]+@[0-9a-f]{40}$/u);
  }
  const checkout = steps.find(step => step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with.ref, "${{ github.sha }}");
  assert.equal(checkout.with["persist-credentials"], false);
  const firstSecret = steps.findIndex(step => JSON.stringify(step).includes("secrets."));
  assert.equal(firstSecret, index("Inspect stock before release"));
  assert.ok(firstSecret > index("Validate the release source and guard tests"));
  assert.equal(steps[firstSecret].run, "node scripts/catalog-stock-production-inspect.mjs preflight");
  const inspector = readFileSync("scripts/catalog-stock-production-inspect.mjs", "utf8");
  assert.ok(inspector.includes("const catalog = (await db.query(STOCK_POSTURE_SQL)).rows;"));
  assert.match(inspector, /const config = parseProductionMigrationEnvironment\(\);/u);
  assert.match(inspector, /await runProductionMigrationPreflight\(config\);\s*const \{ rows, catalog \} = await readSnapshot\(config\);/u);
  assert.match(inspector, /async function readSnapshot\(config\) \{\s*const db = new pg\.Client/u);
});

test("stock rechecks the main branch immediately before applying a pending migration", async () => {
  const pos = index("Recheck main immediately before application");
  assert.ok(pos > index("Restore only stock for application"));
  assert.equal(pos + 1, index("Apply only the reviewed stock correction"));
  assert.equal(steps[pos].if, "steps.preflight.outputs.state == 'pending'");
  const recheck = new (Object.getPrototypeOf(async function () {}).constructor)(
    "github", "context", steps[pos].with.script,
  );
  const run = sha => recheck({ rest: { repos: { getBranch: async ({ branch }) => {
    assert.equal(branch, "main");
    return { data: { commit: { sha } } };
  } } } }, { sha: main, repo: {} });
  await run(main);
  await assert.rejects(run("b".repeat(40)), /Main advanced/);
});

test("the original pending receipt must be retained before any deployment", () => {
  const retain = steps.findIndex(s => s.id === "retain_original");
  assert.ok(retain > index("Inspect stock before release") && retain < index("Stage installed sources"));
  const action = steps[retain];
  assert.equal(action.if, "steps.preflight.outputs.state == 'pending'");
  assert.match(action.uses, /^actions\/upload-artifact@[a-f0-9]{40}$/u);
  assert.equal(action.with.name, "catalog-stock-preflight-${{ github.run_id }}");
  assert.equal(action.with.path, "${{ runner.temp }}/catalog-stock-preflight.json");
  assert.equal(action.with["if-no-files-found"], "error");
  assert.equal(action.with.overwrite, undefined);
  assert.ok(job.if.includes("inputs.interrupted_run_id == ''"));
});

test("interruption inspection has the same release checks and no path to apply or resolve", () => {
  const inspect = workflow.jobs.inspect;
  assert.equal(inspect?.environment, "Production");
  assert.equal(inspect.env, job.env);
  for (const guard of ["github.repository == 'Drewyoung910/grainline'", "github.ref == 'refs/heads/main'",
    "github.event_name == 'workflow_dispatch'", "github.run_attempt == 1", "inputs.interrupted_run_id != ''",
    "inputs.confirmation == 'inspect-interrupted-catalog-stock'"]) assert.ok(inspect.if.includes(guard));
  const list = inspect.steps;
  assert.deepEqual(list.slice(0, 5), steps.slice(0, 5));
  assert.equal(list.length, 8);
  assert.equal(list[5].name, "Verify interrupted stock evidence");
  assert.ok(list[5].uses.startsWith("actions/github-script@"));
  assert.equal(list[6].run, "node scripts/catalog-stock-production-inspect.mjs interruption");
  assert.equal(list[7].with.path, "${{ runner.temp }}/catalog-stock-interruption.json");
  assert.equal(list[7].with["if-no-files-found"], "error");
  assert.deepEqual(list.filter(s => JSON.stringify(s).includes("secrets.")), [list[6]]);
  assert.doesNotMatch(JSON.stringify(list), /migrate (?:deploy|resolve)|UPDATE public|retry migration/u);
  for (const step of list) assert.equal(step["continue-on-error"], undefined);
});

test("interruption inspection binds the attempt to the original run and never authorizes a write", async () => {
  const { reviewStockInterruption: review } = await import("../scripts/catalog-stock-production-inspect.mjs");
  const runId = "101", posture = "a".repeat(64);
  const prior = { release: main, state: "pending", target: TARGET, posture, runId,
    manifest: "62ee30a9020b5a42f3081b15d736d4270997992339f5d6d599fffbb19283e75b" };
  const evidence = { runId, artifactId: 12, digest: "sha256:" + "f".repeat(64), prior,
    started: new Date(1000).toISOString(), ended: new Date(3000).toISOString() };
  const old = { posture, access_ok: true, identity_ok: true, forced: 4,
    body: "bae736a139612caab90ea864c1928a5c26deacbc0663795cace1b4fdcc3c146b" };
  const corrected = { ...old, body: "7004118e6df26f5a2844440171f60920c951bb666e41a3e867474140387685ea" };
  const failed = { ...target, id: "attempt", started_at: new Date(1500), applied_steps_count: 0, finished_at: null };
  const marked = { ...failed, rolled_back_at: new Date(4500) };
  const ok = { ...failed, finished_at: new Date(2000), applied_steps_count: 1 };
  const retry = { ...ok, id: "second", started_at: new Date(5100), finished_at: new Date(5200) };
  const check = (rows, entry, incomplete, overrides = {}) => review({
    sources: seal, rows: pending.concat(rows), catalog: [entry], incomplete, evidence, runId, release: main, ...overrides,
  });
  for (const [rows, entry, count, state] of [
    [[], old, 0, "no-attempt"], [[failed], old, 1, "unfinished-needs-rollback-evidence"],
    [[marked], old, 0, "rollback-marked-review-only"], [[ok], corrected, 0, "one-success-verify-only"],
    [[retry, marked], corrected, 0, "retry-recorded-review-only"],
  ]) {
    const result = check(rows, entry, count);
    assert.equal(result.state, state);
    assert.match(result.historyDigest, /^[a-f0-9]{64}$/u);
    assert.deepEqual(Object.keys(result).sort(), ["artifactId", "attemptDigest", "digest", "historyDigest", "release", "runId", "state"]);
    assert.throws(() => check(rows, entry, count + 1));
    assert.throws(() => check(rows, entry === old ? corrected : old, count));
    assert.throws(() => check(rows, { ...entry, posture: "c".repeat(64) }, count));
    assert.throws(() => check(rows, { ...entry, forced: 3 }, count));
    assert.throws(() => check(rows, { ...entry, access_ok: false }, count));
    assert.throws(() => check(rows, entry, count, { rows: pending.slice(1).concat(rows) }));
    for (const migration_name of HELD) assert.throws(() => check(rows.concat({ ...ok, migration_name }), entry, count));
    if (rows.length) assert.match(result.attemptDigest, /^[\da-f]{64}$/u);
  }
  for (const change of [{ release: "c".repeat(40) }, { state: "applied" }, { runId: "102" },
    { manifest: "d".repeat(64) }, { target: HELD[0] }, { posture: "f".repeat(64) }]) {
    assert.throws(() => check([failed], old, 1, { evidence: { ...evidence, prior: { ...prior, ...change } } }));
  }
  for (const change of [{ prior: null }, { runId: "102" }, { started: null }, { ended: null },
    { started: new Date(1600).toISOString() }, { digest: "invalid" }, { artifactId: 0 }]) {
    assert.throws(() => check([failed], old, 1, { evidence: { ...evidence, ...change } }));
  }
  for (const rows of [[marked, retry, retry], [failed, retry], [ok, retry], [retry],
    [marked, { ...retry, id: marked.id }], [marked, { ...retry, started_at: new Date(4000) }],
    [{ ...failed, checksum: "0".repeat(64) }], [{ ...failed, applied_steps_count: 1 }],
    [{ ...ok, applied_steps_count: 0 }], [{ ...marked, rolled_back_at: new Date(1200) }]]) {
    for (const entry of [old, corrected]) {
      assert.throws(() => check(rows, entry, rows.filter(x => !x.finished_at && !x.rolled_back_at).length));
    }
  }
  assert.equal(check([failed], old, 1).attemptDigest, check([marked, retry], corrected, 0).attemptDigest);
  const retried = check([marked, retry], corrected, 0);
  assert.deepEqual(retried, check([retry, marked], corrected, 0));
  assert.notEqual(retried.historyDigest,
    check([{ ...marked, rolled_back_at: new Date(4600) }, retry], corrected, 0).historyDigest,
    "receipt must distinguish rollback time");
  for (const change of [{ id: "other" }, { started_at: new Date(5150) }, { finished_at: new Date(5300) }]) {
    const other = check([marked, { ...retry, ...change }], corrected, 0);
    assert.equal(other.attemptDigest, retried.attemptDigest);
    assert.notEqual(other.historyDigest, retried.historyDigest);
  }
  assert.notEqual(check([failed], old, 1).historyDigest, check([marked], old, 0).historyDigest);
  assert.notEqual(check([ok], corrected, 0).historyDigest,
    check([{ ...ok, finished_at: new Date(2100) }], corrected, 0).historyDigest);
  assert.throws(() => assertStockHistory(pending.concat([marked, retry]), seal));
});

test("inspection accepts only a single original archive from the same failed main deployment", async () => {
  const { createRequire } = await import("node:module");
  const { createHash } = await import("node:crypto");
  const local = createRequire(import.meta.url);
  const action = workflow.jobs.inspect.steps[5];
  const execute = new (Object.getPrototypeOf(async function () {}).constructor)(
    "github", "context", "process", "require", action.with.script,
  );
  const data = Buffer.from("review fixture");
  const run = { id: 27, path: ".github/workflows/catalog-stock-production.yml", event: "workflow_dispatch",
    head_sha: main, head_branch: "main", run_attempt: 1, status: "completed", conclusion: "failure" };
  const step = { name: "Apply only the reviewed stock correction", conclusion: "failure",
    started_at: new Date(1000).toISOString(), completed_at: new Date(3000).toISOString() };
  const artifact = { name: "catalog-stock-preflight-27", id: 4, expired: false, size_in_bytes: data.length,
    workflow_run: { id: run.id, head_sha: main }, digest: "sha256:" + createHash("sha256").update(data).digest("hex") };
  async function verify({ id = "27", original = run, steps = [step], files = [artifact], bytes = data } = {}) {
    const writes = new Map();
    const actions = { getWorkflowRun: async () => ({ data: original }),
      listJobsForWorkflowRun: Symbol("jobs"), listWorkflowRunArtifacts: Symbol("archives"),
      downloadArtifact: async args => { assert.equal(args.artifact_id, 4); return { data: bytes }; } };
    await execute({ rest: { actions }, paginate: async (api, params) => {
      assert.equal(params.run_id, run.id);
      return api === actions.listJobsForWorkflowRun ? [{ steps }] : files;
    } }, { sha: main, repo: {} }, { env: { INTERRUPTED_RUN_ID: id, RUNNER_TEMP: "/fixture" } }, name => {
      if (name === "node:fs") return { writeFileSync: (file, body) => writes.set(file, body) };
      if (name === "node:child_process") return { execFileSync(cmd, args) {
        assert.equal(cmd, "unzip");
        assert.deepEqual(args, ["-p", "/fixture/original-preflight.zip", "catalog-stock-preflight.json"]);
        return '{"runId":"27"}';
      } };
      return local(name);
    });
    return JSON.parse(writes.get("/fixture/original-preflight.json"));
  }
  assert.deepEqual(await verify(), { runId: "27", prior: { runId: "27" }, artifactId: 4,
    digest: artifact.digest, started: step.started_at, ended: step.completed_at });
  for (const change of [{ id: 28 }, { path: "other" }, { event: "pull_request" }, { head_branch: "other" },
    { run_attempt: 2 }, { status: "queued" }, { conclusion: "success" }, { head_sha: "b".repeat(40) }]) {
    await assert.rejects(verify({ original: { ...run, ...change } }));
  }
  for (const change of [{ id: "0" }, { id: " 27" }, { steps: [] }, { steps: [{ ...step, conclusion: "skipped" }] },
    { steps: [step, step] }, { files: [] }, { files: [artifact, artifact] }, { bytes: Buffer.alloc(data.length) }]) {
    await assert.rejects(verify(change));
  }
  for (const change of [{ expired: true }, { digest: undefined }, { name: "other" }, { size_in_bytes: 65536 },
    { workflow_run: { id: 28, head_sha: main } }, { workflow_run: { id: 27, head_sha: "c".repeat(40) } }]) {
    await assert.rejects(verify({ files: [{ ...artifact, ...change }] }));
  }
});

test("the stock workflow stages four holds and restores only the target before deploy", () => {
  const stage = steps[index("Stage installed sources")];
  const targetStep = steps[index("Restore only stock for application")];
  const restore = steps[index("Restore all held sources")];
  assert.equal(stage.if, undefined);
  assert.deepEqual(stage.env, { STATE: "${{ steps.preflight.outputs.state }}" });
  assert.equal(targetStep.if, "steps.preflight.outputs.state == 'pending'");
  assert.equal(HELD.length, 4);

  // Run the three checked-in Node snippets against a directory map. Never launch a shell.
  const migrations = "prisma/migrations/";
  const held = "/fixture/catalog-stock-held";
  const initial = full.map(row => migrations + row.name);
  for (const state of ["pending", "applied"]) {
    const paths = new Set(initial);
    const run = step => {
      const script = step.run.match(/^node --input-type=module - <<'NODE'\nimport .* from 'node:fs';\nimport .* from '\.\/scripts\/catalog-stock-production-inspect\.mjs';\n([\s\S]+)\nNODE\n?$/u);
      assert.ok(script, step.name);
      runInNewContext(script[1], {
        HELD, TARGET, stockSources: () => verifyStockSources(full),
        process: { env: { RUNNER_TEMP: "/fixture", STATE: state } },
        mkdirSync: dir => assert.equal(dir, held),
        existsSync: file => paths.has(file),
        renameSync(from, to) {
          assert.ok(paths.delete(from), from);
          assert.ok(!paths.has(to), to);
          paths.add(to);
        },
      }, { timeout: 1000 });
    };
    const expectHeld = names => assert.deepEqual(paths, new Set(full.map(({ name }) =>
      names.includes(name) ? held + "/" + name : migrations + name)));
    run(stage);
    expectHeld(state === "pending" ? [...HELD, TARGET] : HELD);
    if (state === "pending") run(targetStep);
    expectHeld(HELD);
    run(restore);
    expectHeld([]);
  }
});

test("stock posture SQL measures the catalog function and all four forced tables", async () => {
  const previous = full.find(row => row.name === "20261102050000_prepare_listing_domain_authorities");
  const declaration = previous.sql.match(/CREATE FUNCTION public\.grainline_listing_public_catalog_page\([\s\S]+?\$grainline_listing_public_catalog_page\$;/u);
  assert.ok(declaration);
  const name = "public.grainline_listing_public_catalog_page(jsonb,integer,integer)";
  const tables = ["Listing", "ListingVariantGroup", "ListingVariantOption", "Photo"];
  const db = new PGlite();
  const inspect = async state => {
    await db.exec("BEGIN READ ONLY; SET LOCAL search_path = pg_catalog");
    try {
      return assertStockCatalog((await db.query(STOCK_POSTURE_SQL)).rows, state);
    } finally {
      await db.exec("ROLLBACK");
    }
  };
  try {
    await db.exec(`
      CREATE ROLE grainline_app_runtime NOINHERIT;
      CREATE ROLE grainline_staff_read_runtime NOINHERIT;
      ${declaration[0]}
      REVOKE ALL ON FUNCTION ${name} FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION ${name} TO grainline_app_runtime;
    `);
    for (const table of tables) {
      await db.exec(`
        CREATE TABLE public."${table}" (id text);
        ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY;
      `);
    }
    const before = await inspect("pending");
    await db.exec(full.at(-1).sql);
    assert.equal(await inspect("applied"), before);
    await assert.rejects(inspect("pending"), assert.AssertionError);
    for (const table of tables) {
      await db.exec(`ALTER TABLE public."${table}" NO FORCE ROW LEVEL SECURITY`);
      await assert.rejects(inspect("applied"), assert.AssertionError, table);
      await db.exec(`ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY`);
    }
    for (const role of ["PUBLIC", "grainline_staff_read_runtime"]) {
      await db.exec(`GRANT EXECUTE ON FUNCTION ${name} TO ${role}`);
      await assert.rejects(inspect("applied"), assert.AssertionError, role);
      await db.exec(`REVOKE EXECUTE ON FUNCTION ${name} FROM ${role}`);
    }
    assert.equal(await inspect("applied"), before);
    await db.exec('CREATE POLICY fixture ON public."Listing" USING (false)');
    assert.notEqual(await inspect("applied"), before);
  } finally {
    await db.close();
  }
});
