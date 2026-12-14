import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";
import { HELD_MIGRATIONS, MIGRATION, MIGRATION_SHA256 } from "../scripts/usability-read-projections-production-inspect.mjs";

const source = readFileSync(".github/workflows/usability-read-projections-production.yml", "utf8");
const workflow = yaml.load(source, { schema: yaml.JSON_SCHEMA });
const job = workflow.jobs.apply;
const steps = job.steps;
const named = name => steps.find(step => step.name === name);
const index = name => steps.findIndex(step => step.name === name);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const binding = new AsyncFunction("github", "context", "process", named("Bind release to exact main and completed push workflows").with.script);
const paths = ["ci", "account-deletion-worker-bootstrap-proof", "conversation-message-force-proof",
  "notification-rls-ephemeral-proof", "order-staff-bootstrap-proof", "order-paid-repair-lock-proof",
  "order-account-deletion-concurrency-proof"].map(name => `.github/workflows/${name}.yml`);
// First main merge with both package validation and authenticated completion.
const firstCompatible = "650add4896defb703f8f65be22d25198b7f97bb3";
const sha = "a".repeat(40);
const run = { id: 12, path: paths[0], head_sha: sha, head_branch: "main", event: "push", status: "completed", conclusion: "success" };
function fixture({ branchSha = sha, ci = {}, runs, value = "12", inputSha = sha, compatible = "b".repeat(40), ancestry = "ahead", releaseAncestry = "ahead" } = {}) {
  const exact = paths.map((path, i) => ({ ...run, id: 12 + i, path }));
  return [
    { rest: { repos: {
      compareCommits: async ({ base, head }) => {
        assert.ok((base === firstCompatible && head === compatible)
          || (base === compatible && head === sha));
        return { data: { status: head === sha ? releaseAncestry : ancestry } };
      },
      getBranch: async () => ({ data: { commit: { sha: branchSha } } }) },
      actions: { getWorkflowRun: async () => ({ data: { ...run, ...ci } }), listWorkflowRunsForRepo: Symbol("list") } },
      paginate: async () => runs ?? exact },
    { sha, repo: { owner: "Drewyoung910", repo: "grainline" } },
    { env: { REVIEWED_COMPATIBLE_APP_COMMIT: compatible, REVIEWED_RELEASE_COMMIT: inputSha, REVIEWED_MAIN_CI_RUN_ID: value } },
  ];
}

test("release cannot run on push, a PR, another ref/repository, or a workflow rerun", () => {
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.equal(job.environment, "Production");
  assert.equal(workflow.concurrency.group, "production-database-migrations");
  assert.equal(workflow.concurrency["cancel-in-progress"], false);
  assert.deepEqual(workflow.permissions, { actions: "read", contents: "read" });
  for (const guard of ["github.repository == 'Drewyoung910/grainline'", "github.ref == 'refs/heads/main'",
    "github.event_name == 'workflow_dispatch'", "github.run_attempt == 1",
    "inputs.confirmation == 'apply-reviewed-seller-delivery-readiness'"]) assert.ok(job.if.includes(guard));
  for (const step of steps.filter(step => step.uses)) assert.match(step.uses, /@[0-9a-f]{40}$/);
  assert.equal(steps[0].with["persist-credentials"], false);
  assert.ok(!Object.hasOwn(job.env, "DIRECT_URL"));
  assert.ok(!Object.hasOwn(job.env, "DATABASE_URL"));
});

test("binding executes successfully only for reviewed exact-main push CI and all exact auxiliaries", async () => {
  await binding(...fixture());
  for (const options of [{ compatible: sha }, { compatible: "" }, { ancestry: "behind" }, { ancestry: "diverged" },
    { branchSha: "b".repeat(40) }, { ci: { head_sha: "b".repeat(40) } },
    { ci: { head_branch: "other" } }, { ci: { event: "pull_request" } },
    { ci: { path: ".github/workflows/other.yml" } }, { ci: { status: "in_progress" } },
    { ci: { conclusion: "failure" } }, { value: "9007199254740992" }, { inputSha: "bad" }, { value: "012" }]) {
    await assert.rejects(binding(...fixture(options)));
  }
  const all = paths.map((path, i) => ({ ...run, id: 12 + i, path }));
  // All checks can be green while the reviewed run ID is wrong.
  await assert.rejects(binding(...fixture({ value: "11" })), /binding drifted/);
  await assert.rejects(binding(...fixture({ runs: [...all, { ...run, id: 99 }] })), /Superseded/);
  for (const missing of paths) await assert.rejects(binding(...fixture({ runs: all.filter(item => item.path !== missing) })));
  for (const conclusion of ["failure", "cancelled", "skipped", "neutral"]) {
    await assert.rejects(binding(...fixture({ runs: [...all, { ...all[1], id: 99, conclusion }] })));
  }
  // A stale failed run may not override its newer successful replacement.
  await binding(...fixture({ runs: [{ ...all[1], id: 1, conclusion: "failure" }, ...all] }));
  // Foreign-head successes cannot fill a missing exact-head auxiliary.
  await assert.rejects(binding(...fixture({ runs: all.map(item => item.path === paths[1] ? { ...item, head_sha: "b".repeat(40) } : item) })));
});

test("the app can be the first compatible main merge or a descendant, and must precede release", async () => {
  await binding(...fixture({ compatible: firstCompatible, ancestry: "identical" }));
  for (const status of ["behind", "diverged"]) {
    await assert.rejects(binding(...fixture({ ancestry: status })), /Application ancestry drifted/);
    await assert.rejects(binding(...fixture({ releaseAncestry: status })), /Application ancestry drifted/);
  }
});

test("only the sealed target is executable, after read-only predecessor and owner gates", () => {
  assert.ok(named("Verify sealed migration and release tests").run.includes(`${MIGRATION_SHA256}  prisma/migrations/${MIGRATION}/migration.sql`));
  const live = named("Verify compatible seller app and predecessor drain");
  assert.equal(live.run, "node scripts/verify-order-email-free-deployment-surface.mjs");
  assert.equal(live.env.REVIEWED_RELEASE_COMMIT, "${{ inputs.compatible_app_commit }}");
  assert.equal(live.env.REVIEWED_SUPERSEDED_DEPLOYMENT_ID, "${{ inputs.superseded_app_deployment_id }}");
  assert.ok(index(live.name) < index("Verify owner boundary"));
  const apply = named("Apply only the reviewed delivery correction");
  assert.equal(apply.run, "npx prisma migrate deploy");
  assert.equal(apply.if, "steps.preflight.outputs.state == 'pending'");
  for (const before of ["Bind release to exact main and completed push workflows", "Verify sealed migration and release tests",
    "Verify owner boundary", "Inspect exact predecessor read-only", "Hold the four unrelated pending migrations"])
    assert.ok(index(before) < index(apply.name));
  assert.ok(named("Hold the four unrelated pending migrations").run.includes("usabilitySources();"));
  assert.ok(named("Hold the four unrelated pending migrations").run.includes("for (const name of HELD_MIGRATIONS)"));
  assert.equal(HELD_MIGRATIONS.length, 4);
  assert.doesNotMatch(source, /migrate resolve|psql|DROP FUNCTION|REVOKE .*TABLE|\bDATABASE_URL:/);
  assert.equal(steps.filter(step => step.run?.includes("prisma migrate deploy")).length, 1);
});

test("installed-scope grant audit and source restoration precede exact postflight", () => {
  const before = named("Check predecessor grants before changing seller setup");
  assert.ok(index(before.name) > index("Hold the four unrelated pending migrations"));
  assert.ok(index(before.name) < index("Apply only the reviewed delivery correction"));
  const holdTarget = named("Keep the new function out of predecessor grant expectations");
  const restoreTarget = named("Restore the sealed delivery target for Prisma");
  for (const step of [holdTarget, restoreTarget]) {
    assert.equal(step.if, "steps.preflight.outputs.state == 'pending'");
    assert.ok(step.run.includes("prisma/migrations/" + MIGRATION));
    assert.ok(step.run.includes("$RUNNER_TEMP/usability-held/" + MIGRATION));
  }
  assert.ok(index(holdTarget.name) < index(before.name));
  assert.ok(index(before.name) < index(restoreTarget.name));
  assert.ok(index(restoreTarget.name) < index("Apply only the reviewed delivery correction"));
  const audit = named("Audit the exact installed catalog grants");
  assert.equal(before.run, audit.run);
  assert.deepEqual(before.env, audit.env);
  assert.doesNotMatch(audit.run, /staff-read-stage|allow-loopback|temporarily-absent/);
  assert.ok(audit.run.includes("--require-direct-url"));
  assert.ok(index(audit.name) > index("Apply only the reviewed delivery correction"));
  const restore = named("Restore held sources even on failure");
  assert.ok(restore.run.includes("[...HELD_MIGRATIONS, MIGRATION]"));
  assert.equal(restore.if, "always()");
  assert.ok(index(restore.name) > index(audit.name));
  assert.ok(index(restore.name) < index("Verify exact function, ledger and unchanged pending peers"));
  assert.equal(named("Retain sanitized release evidence").if, "always()");
});
