import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import yaml from "js-yaml";
import { HELD } from "../scripts/pending-order-case-ledger.mjs";
import { LABEL_STEPS } from "../scripts/order-label-rollout-stage.mjs";
import { labelApproval } from "../scripts/order-label-rollout-inspect.mjs";
import { collectReviewedPendingMigrationIssues } from "../scripts/assert-reviewed-pending-migrations.mjs";

const workflow = name => yaml.load(readFileSync(".github/workflows/" + name + "-production.yml", "utf8"),
  {schema: yaml.JSON_SCHEMA});
const release = workflow("order-label-rollout");
const refund = workflow("order-refund-history");
const {steps, ...job} = release.jobs.apply;
const {steps: prior, ...original} = refund.jobs.apply;
const inputs = release.on.workflow_dispatch.inputs;
const names = LABEL_STEPS.map(step => step.name);
const selected = names.at(-1);
const pending = "steps.preflight.outputs.state == 'pending'";
const state = {STATE: "${{ steps.preflight.outputs.state }}", INSTALLED: "${{ steps.preflight.outputs.installed }}"};

test("only a protected manual release on reviewed main can run one label step", () => {
  assert.deepEqual(Object.keys(release.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(release.jobs), ["apply"]);
  assert.deepEqual(release.permissions, refund.permissions);
  assert.deepEqual(release.concurrency, refund.concurrency);
  assert.deepEqual(Object.keys(inputs),
    ["release_commit", "main_ci_run_id", "label_target", "confirmation"]);
  for (const name of ["release_commit", "main_ci_run_id"]) {
    assert.deepEqual(inputs[name], refund.on.workflow_dispatch.inputs[name]);
  }
  assert.equal(inputs.label_target.type, "choice");
  assert.equal(inputs.label_target.required, true);
  assert.deepEqual(inputs.label_target.options, [selected]);
  assert.equal(inputs.confirmation.required, true);
  const prefix = original.if.slice(0, original.if.indexOf("inputs.reader_rollout_reviewed"));
  assert.deepEqual(job, {
    ...original,
    name: "Apply one reviewed order label migration",
    if: prefix + "inputs.release_commit == github.sha && inputs.confirmation == 'apply-reviewed-order-label-step' && " +
      "inputs.label_target == '" + selected + "'",
    env: {
      ...original.env,
      LABEL_TARGET: "${{ inputs.label_target }}", RELEASE_COMMIT: "${{ inputs.release_commit }}",
    },
  });
});

test("retain both reviewed full CI checks, the grant fences, rollback sources and inspection receipts", () => {
  assert.equal(steps.length, 21);
  assert.deepEqual(steps.slice(0, 3), prior.slice(0, 3));
  for (const [i, j] of [[3, 3], [12, 11]]) {
    assert.deepEqual(steps[i], {...prior[j], with: {script: prior[j].with.script.replaceAll("Refund history", "Order label")}});
  }
  assert.equal(steps[4].run, prior[4].run.replace("node --test",
    "node --test tests/order-label-rollout-production.test.mjs tests/order-label-rollout.test.mjs tests/order-label-rollout-inspect.test.mjs tests/order-label-migration-sources.test.mjs"));
  for (const [i, step] of steps.entries()) {
    assert.equal(step["continue-on-error"], undefined);
    const expected = [7, 10, 11, 12, 13, 14].includes(i) ? pending : [17, 20].includes(i) ? "always()" : undefined;
    assert.equal(step.if, expected);
  }
  for (const [i, j] of [[6, 5], [9, 8], [14, 12], [15, 13], [16, 14], [17, 15], [19, 16]]) {
    assert.equal(steps[i].run, prior[j].run.replace("order-refund-history", "order-label-rollout"));
    assert.deepEqual(steps[i].env, prior[j].env);
  }
  assert.equal(steps[6].id, "preflight");
  assert.deepEqual(steps[8].env, state);
  assert.equal(steps[10].run, "node scripts/order-label-rollout-stage.mjs target");
  assert.deepEqual(steps[10].env, state);
  assert.equal(steps[11].run, prior[10].run);
  assert.deepEqual(steps[11].env, {...prior[10].env, REVIEWED_PENDING_MIGRATIONS: "${{ inputs.label_target }}"});
  assert.equal(steps[15].env.REVIEWED_PENDING_MIGRATIONS, "");
  assert.deepEqual(steps[13].env, {LABEL_RECHECK: "pending"});
  assert.equal(steps[13].run, steps[5].run);
  assert.equal(steps[18].run, steps[5].run);
  for (const [i, j] of [[7, 6], [20, 17]]) {
    assert.equal(steps[i].uses, prior[j].uses);
    assert.deepEqual(steps[i].with, {...prior[j].with,
      name: prior[j].with.name.replace("order-refund-history", "order-label-rollout"),
      path: prior[j].with.path.replace("order-refund-history", "order-label-rollout")});
  }
  assert.deepEqual(steps.flatMap((step, i) => JSON.stringify(step).includes("secrets.") ? [i] : []), [6, 9, 11, 14, 15, 16, 19]);
  assert.equal(steps.filter(step => step.run?.includes("migrate deploy")).length, 1);
});

// Exercise the workflow's two inline input checks with synthetic Git and
// filesystem reads. No shell, Actions environment or production connection.
function inline(i, tail = "") {
  const block = steps[i].run;
  const lines = block.split("\n");
  assert.equal(lines.shift(), "node --input-type=module <<'NODE'");
  const end = lines.indexOf("NODE");
  assert.ok(end > 0);
  assert.equal(lines.slice(end + 1).join("\n"), tail);
  return lines.slice(0, end).filter(line => !line.startsWith("import ")).join("\n");
}

assert.ok(steps[5].run.includes('import { labelApproval } from "./scripts/order-label-rollout-inspect.mjs";'));
const binding = inline(5);
const boundary = inline(8, "node scripts/order-label-rollout-stage.mjs stage\n");
const sha = "a".repeat(40);
function check(target, env = {}, {head = sha, changes = [], drift = false} = {}) {
  let inspected = 0;
  let approvals = 0;
  runInNewContext(binding, {
    assert, HELD, LABEL_STEPS,
    process: {env: {RELEASE_COMMIT: sha, GITHUB_SHA: sha, LABEL_TARGET: target, GITHUB_RUN_ATTEMPT: "1",
      ...env}},
    labelApproval: (variables, release) => {
      approvals++;
      return labelApproval(variables, release);
    },
    execFileSync: (command, args) => {
      assert.equal(command, "git");
      switch (Array.from(args).join(" ")) {
        case "rev-parse HEAD": return head + "\n";
        case "status --porcelain=v1 -z --untracked-files=all": return changes.join("\0");
        default: assert.fail("Unexpected checkout operation");
      }
    },
    labelSources: () => {inspected++; assert.equal(drift, false);},
  });
  assert.equal(approvals, 1);
  assert.equal(inspected, env.LABEL_RECHECK === "pending" ? 0 : 1);
}

test("only the present target can run, even with retirement evidence", () => {
  check(selected);
  for (const target of ["", HELD[0], selected.toUpperCase(), ...names.slice(0, -1),
    "20261231120000_correct_order_legacy_label_receipts"]) {
    assert.throws(() => check(target));
    assert.throws(() => check(target, {SENDERS_RETIRED: "true", RETIREMENT_SHA256: "a".repeat(64)}));
  }
  assert.throws(() => check(selected, {GITHUB_RUN_ATTEMPT: "2"}));
  assert.throws(() => check(selected, {}, {head: "c".repeat(40)}));
  assert.throws(() => check(selected, {GITHUB_SHA: "d".repeat(40)}));
  assert.throws(() => check(selected, {}, {drift: true}));
  assert.throws(() => check(selected, {}, {changes: [" M scripts/order-label-rollout-inspect.mjs"]}));
});

{
  const index = names.length - 1;
  const step = LABEL_STEPS[index];
  test("stage " + step.applied + " accepts only its own prefix before and after a restart", () => {
    const allowed = (STATE, INSTALLED) => runInNewContext(boundary, {
      assert, LABEL_STEPS, process: {env: {LABEL_TARGET: step.name, STATE, INSTALLED}},
    });
    for (const state of ["pending", "applied", "unknown", undefined]) {
      for (const count of ["472", "473", "474", "475", "476", "477", "", " 475", "475.0"]) {
        if ((state === "pending" && count === String(step.applied - 1)) ||
            (state === "applied" && count === String(step.applied))) allowed(state, count);
        else assert.throws(() => allowed(state, count));
      }
    }
    const changes = [...HELD, ...names.slice(index + 1)].map(n => " D prisma/migrations/" + n + "/migration.sql");
    const env = {LABEL_RECHECK: "pending"};
    const staged = {changes};
    check(step.name, env, staged);
    assert.throws(() => check(step.name, env, {...staged, changes: changes.slice(1)}));
    assert.throws(() => check(step.name, env, {...staged, changes: [...changes, " M prisma/schema.prisma"]}));
    const audit = (count, expectedPending) => collectReviewedPendingMigrationIssues({
      directoryNames: names.slice(0, index + 1), expectedPending,
      rows: names.slice(0, count).map(migration_name =>
        ({migration_name, applied_steps_count: 1, finished_at: new Date(), rolled_back_at: null})),
    });
    assert.deepEqual(audit(index, [step.name]), []);
    assert.deepEqual(audit(index + 1, []), []);
    assert.ok(audit(index, [HELD[0]]).length);
  });
}
