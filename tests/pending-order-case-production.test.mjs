import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";

const file = ".github/workflows/pending-order-case-production.yml";
const workflow = () => yaml.load(readFileSync(file, "utf8"), { schema: yaml.JSON_SCHEMA });
const paths = [
  "ci", "account-deletion-worker-bootstrap-proof", "conversation-message-force-proof",
  "notification-rls-ephemeral-proof", "order-staff-bootstrap-proof", "order-paid-repair-lock-proof",
  "order-account-deletion-concurrency-proof",
].map(n => ".github/workflows/" + n + ".yml");
const sha = "a".repeat(40);
const repo = { owner: "Drewyoung910", repo: "grainline" };
const ci = { name: "CI", path: paths[0], id: 45, head_sha: sha, head_branch: "main",
  event: "push", run_attempt: 1, status: "completed", conclusion: "success" };
const runs = paths.map((path, i) => ({ ...ci, path, id: ci.id + i }));
const jobs = ["Classify CI scope", "Full-chain PostgreSQL 16 and application checks",
  "Full-chain PostgreSQL 17 production parity", "Fast presentation checks", "check"]
  .map((name, i) => ({ name, run_attempt: 1, run_id: ci.id, head_sha: sha,
    status: "completed", conclusion: i === 3 ? "skipped" : "success" }));

// Execute both actual GitHub steps using only synthetic workflow records.
async function verify(step, { main = sha, run = ci, history = runs, results = jobs } = {}) {
  const actions = {
    getWorkflowRun: async input => {
      assert.deepEqual(input, { ...repo, run_id: ci.id });
      return { data: run };
    },
    listWorkflowRunsForRepo: Symbol("runs"), listJobsForWorkflowRun: Symbol("jobs"),
  };
  const github = {
    rest: { actions, repos: { getBranch: async input => {
      assert.deepEqual(input, { ...repo, branch: "main" });
      return { data: { commit: { sha: main } } };
    } } },
    paginate: async (method, input) => {
      if (method === actions.listJobsForWorkflowRun) {
        assert.deepEqual(input, { ...repo, run_id: ci.id, filter: "latest", per_page: 100 });
        return results;
      }
      assert.equal(method, actions.listWorkflowRunsForRepo);
      assert.deepEqual(input, { ...repo, event: "push", branch: "main", head_sha: sha, per_page: 100 });
      return history;
    },
  };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const script = new AsyncFunction("github", "context", "process", step.with.script);
  await script(github, { repo, sha }, { env: {
    REVIEWED_RELEASE_COMMIT: sha, REVIEWED_MAIN_CI_RUN_ID: String(ci.id),
  } });
}

test("Case release requires all seven main workflows and both database jobs from the reviewed CI attempt", async () => {
  const steps = workflow().jobs.apply.steps;
  const gates = steps.filter(step => step.uses?.startsWith("actions/github-script@"));
  assert.equal(gates.length, 2);
  for (const gate of gates) {
    await verify(gate);
    await assert.rejects(verify(gate, { main: "b".repeat(40) }));
    await assert.rejects(verify(gate, { run: { ...ci, event: "pull_request" } }));
    await assert.rejects(verify(gate, { history: [...runs, { ...ci, id: 100 }] }));
    for (const item of runs) {
      const remaining = runs.filter(r => r !== item);
      await assert.rejects(verify(gate, { history: remaining }));
      await assert.rejects(verify(gate, { history: [...remaining, { ...item, conclusion: "failure" }] }));
    }
    for (const item of jobs) {
      const remaining = jobs.filter(j => j !== item);
      await assert.rejects(verify(gate, { results: remaining }));
      for (const drift of [{ status: "in_progress" }, { run_attempt: 2 }, { run_id: 1 },
        { head_sha: "b".repeat(40) }, { conclusion: "failure" }, { name: remaining[0].name }]) {
        await assert.rejects(verify(gate, { results: [...remaining, { ...item, ...drift }] }));
      }
    }
    await assert.rejects(verify(gate, { results: [...jobs, jobs[0]] }));
  }
});

test("only a pending Case can deploy, after a retained preflight, audits and main recheck", () => {
  const w = workflow();
  assert.deepEqual(Object.keys(w.on), ["workflow_dispatch"]);
  assert.deepEqual(w.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(w.concurrency, { group: "production-database-migrations", "cancel-in-progress": false });
  assert.deepEqual(Object.keys(w.jobs), ["apply"]);
  const { apply } = w.jobs;
  assert.equal(apply.environment, "Production");
  for (const guard of [
    "github.repository == 'Drewyoung910/grainline'", "github.ref == 'refs/heads/main'",
    "github.run_attempt == 1", "inputs.confirmation == 'apply-reviewed-pending-order-case'",
  ]) assert.ok(apply.if.includes(guard));
  const { steps } = apply;
  const start = steps.findIndex(s => s.id === "preflight");
  const [pre, retain, stage, before, target, pending, recheck, deploy, none, after, restore, post, evidence] = steps.slice(start);
  assert.ok(start > 0 && steps[start - 2].uses.startsWith("actions/github-script@"));
  assert.ok(!JSON.stringify(steps.slice(0, start)).includes("secrets."));
  assert.match(pre.run, /inspect\.mjs preflight$/);
  assert.match(retain.uses, /^actions\/upload-artifact@/);
  assert.equal(retain.with["if-no-files-found"], "error");
  for (const [step, command] of [[stage, "stage"], [target, "target"], [restore, "restore"]]) {
    assert.equal(step.run, "node scripts/pending-order-case-stage.mjs " + command);
  }
  for (const step of [stage, target]) {
    assert.deepEqual(step.env, { STATE: "${{ steps.preflight.outputs.state }}" });
  }
  assert.equal(before.run, "node scripts/audit-runtime-db-grants.mjs --require-direct-url");
  assert.equal(after.run, before.run);
  assert.equal(pending.env.REVIEWED_PENDING_MIGRATIONS, "20261130010000_correct_pending_order_case_eligibility");
  assert.equal(none.env.REVIEWED_PENDING_MIGRATIONS, "");
  assert.equal(pending.run, "node scripts/assert-reviewed-pending-migrations.mjs");
  assert.equal(none.run, pending.run);
  assert.match(recheck.uses, /^actions\/github-script@/);
  assert.equal(deploy.run, "npx prisma migrate deploy");
  assert.equal(steps.filter(step => step.run?.includes("migrate deploy")).length, 1);
  for (const step of [retain, target, pending, recheck, deploy]) {
    assert.equal(step.if, "steps.preflight.outputs.state == 'pending'");
  }
  for (const step of [pre, stage, before, none, after, post]) assert.equal(step.if, undefined);
  assert.equal(restore.if, "always()");
  assert.match(post.run, /inspect\.mjs postflight$/);
  assert.equal(evidence?.if, "always()");
  assert.equal(evidence.uses, retain.uses);
  assert.notEqual(evidence.with.name, retain.with.name);
  assert.equal(evidence.with.path, "${{ runner.temp }}/pending-order-case-*.json");
  assert.equal(evidence.with["retention-days"], 30);
  assert.equal(evidence.with["include-hidden-files"], false);
});
