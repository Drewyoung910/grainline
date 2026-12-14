import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";
import { CASE_MIGRATION, PACKAGE_MIGRATION, REFUND_MIGRATION, CART_MIGRATION } from "../scripts/order-package-release.mjs";

const source = readFileSync(".github/workflows/order-package-production.yml", "utf8");
const workflow = yaml.load(source, { schema: yaml.JSON_SCHEMA });
const job = workflow.jobs.apply;
const steps = job.steps;
const named = name => steps.find(step => step.name === name);
const parity = yaml.load(readFileSync(".github/workflows/ci.yml", "utf8")).jobs["production-postgres17"];
const proof = parity.steps.find(step => step.run?.includes("prove-label-claims-draft.mjs --held --with-refunds"));
const green = { name: parity.name, conclusion: "success", steps: [{ name: proof.name, conclusion: "success" }] };
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const binding = new AsyncFunction("github", "context", "process", named("Bind release to exact main and completed push workflows").with.script);
const paths = ["ci", "account-deletion-worker-bootstrap-proof", "conversation-message-force-proof",
  "notification-rls-ephemeral-proof", "order-staff-bootstrap-proof", "order-paid-repair-lock-proof",
  "order-account-deletion-concurrency-proof"].map(name => `.github/workflows/${name}.yml`);
const sha = "a".repeat(40);
const run = { id: 12, path: paths[0], head_sha: sha, head_branch: "main", event: "push", status: "completed", conclusion: "success" };
function fixture({ jobs = [green], branchSha = sha, ci = {}, runs, value = "12", inputSha = sha } = {}) {
  const exact = paths.map((path, i) => ({ ...run, id: 12 + i, path }));
  return [
    { rest: { repos: { getBranch: async () => ({ data: { commit: { sha: branchSha } } }) },
      actions: { getWorkflowRun: async () => ({ data: { ...run, ...ci } }), listWorkflowRunsForRepo: "runs", listJobsForWorkflowRun: "jobs" } },
      paginate: async (method) => method === "jobs" ? jobs : runs ?? exact },
    { sha, repo: { owner: "Drewyoung910", repo: "grainline" } },
    { env: { REVIEWED_RELEASE_COMMIT: inputSha, REVIEWED_MAIN_CI_RUN_ID: value } },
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
    "inputs.confirmation == format('apply-{0}', inputs.target)"]) assert.ok(job.if.includes(guard));
  for (const step of steps.filter(step => step.uses)) assert.match(step.uses, /@[0-9a-f]{40}$/);
  assert.equal(steps[0].with["persist-credentials"], false);
  assert.ok(!Object.hasOwn(job.env, "DIRECT_URL"));
  assert.ok(!Object.hasOwn(job.env, "DATABASE_URL"));
});

test("binding executes successfully only for reviewed exact-main push CI and all exact auxiliaries", async () => {
  await binding(...fixture());
  for (const options of [{ branchSha: "b".repeat(40) }, { ci: { head_sha: "b".repeat(40) } },
    { ci: { head_branch: "other" } }, { ci: { event: "pull_request" } },
    { ci: { path: ".github/workflows/other.yml" } }, { ci: { status: "in_progress" } },
    { ci: { conclusion: "failure" } }, { value: "9007199254740992" }, { inputSha: "bad" }, { value: "012" }]) {
    await assert.rejects(binding(...fixture(options)));
  }
  const all = paths.map((path, i) => ({ ...run, id: 12 + i, path }));
  // All checks can be green while the reviewed run ID is wrong.
  await assert.rejects(binding(...fixture({ value: "11" })), /binding drifted/);
  for (const missing of paths) await assert.rejects(binding(...fixture({ runs: all.filter(item => item.path !== missing) })));
  for (const conclusion of ["failure", "cancelled", "skipped", "neutral"]) {
    await assert.rejects(binding(...fixture({ runs: [...all, { ...all[1], id: 99, conclusion }] })));
  }
  // A stale failed run may not override its newer successful replacement.
  await binding(...fixture({ runs: [{ ...all[1], id: 1, conclusion: "failure" }, ...all] }));
  // Foreign-head successes cannot fill a missing exact-head auxiliary.
  await assert.rejects(binding(...fixture({ runs: all.map(item => item.path === paths[1] ? { ...item, head_sha: "b".repeat(40) } : item) })));
});

test("latest CI must have actually executed the shipping proof", async () => {
  const all = paths.map((path, i) => ({ ...run, id: 12 + i, path }));
  await assert.rejects(binding(...fixture({ runs: [...all, { ...run, id: 98 }] })), /Superseded/);
  for (const jobs of [[], [green, green], [{ ...green, conclusion: "skipped" }],
    [{ ...green, steps: [] }], [{ ...green, steps: [{ name: proof.name, conclusion: "skipped" }] }]]) {
    await assert.rejects(binding(...fixture({ jobs })), /Missing shipping proof/);
  }
});

test("only the scoped deployment receives the owner connection", () => {
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.target.options, [CASE_MIGRATION, PACKAGE_MIGRATION, REFUND_MIGRATION, CART_MIGRATION]);
  const secretSteps = steps.filter(step => JSON.stringify(step).includes("secrets."));
  assert.equal(secretSteps.length, 1);
  assert.equal(secretSteps[0].run, "node scripts/order-package-deploy.mjs");
  assert.equal(secretSteps[0].env.DIRECT_URL, "${{ secrets.PRODUCTION_MIGRATION_DIRECT_URL }}");
  assert.equal(steps.at(-1).if, "always()");
  assert.equal(steps.at(-1).with.path, "${{ runner.temp }}/shipping-*.json");
});
