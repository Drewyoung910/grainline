import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";
import { validateRelease } from "../scripts/featured-choices-release.mjs";
import { successor } from "../scripts/featured-choices-posture.mjs";

const workflow = (name) =>
  yaml.load(readFileSync(".github/workflows/" + name + "-production.yml", "utf8"), { schema: yaml.JSON_SCHEMA });
const current = workflow("featured-choices");
const prior = workflow("order-label-rollout");
const { steps, ...job } = current.jobs.apply;
const { steps: old, ...original } = prior.jobs.apply;

test("the sole manual featured migration is bound to the reviewed main push and Production", () => {
  assert.deepEqual(Object.keys(current.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(current.jobs), ["apply"]);
  assert.deepEqual(current.permissions, prior.permissions);
  assert.deepEqual(current.concurrency, prior.concurrency);
  const inputs = current.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs), ["release_commit", "main_ci_run_id", "featured_target", "confirmation"]);
  for (const key of ["release_commit", "main_ci_run_id"])
    assert.deepEqual(inputs[key], prior.on.workflow_dispatch.inputs[key]);
  assert.deepEqual(inputs.featured_target, {
    type: "choice",
    required: true,
    options: [successor],
    description: "Preserve maker selections on unavailable listings",
  });
  assert.deepEqual(inputs.confirmation, {
    description: "Type apply-reviewed-featured-choices",
    required: true,
    type: "string",
  });
  const prefix = original.if.slice(0, original.if.indexOf("inputs.confirmation"));
  const { LABEL_TARGET, ...rest } = original.env;
  assert.equal(LABEL_TARGET, "${{ inputs.label_target }}");
  assert.deepEqual(job, {
    ...original,
    name: "Apply one reviewed featured listing migration",
    if:
      prefix +
      "inputs.confirmation == 'apply-reviewed-featured-choices' && inputs.featured_target == '" +
      successor +
      "'",
    env: { ...rest, FEATURED_TARGET: "${{ inputs.featured_target }}" },
  });
  assert.equal(steps.length, 21);
  assert.deepEqual(steps.slice(0, 3), old.slice(0, 3));
  for (const i of [3, 12]) {
    const { if: precondition, ...gate } = old[i];
    assert.equal(precondition, i === 3 ? undefined : "steps.preflight.outputs.state == 'pending'");
    // Preflight accepts only the existing prefix. Every run must recheck main.
    assert.deepEqual(steps[i], {
      ...gate,
      with: { script: old[i].with.script.replaceAll("Order label", "Featured choices") },
    });
  }
});

test("inspect first, stage the exact writer, recheck main and restore all sources on exit", () => {
  assert.equal(
    steps[4].run,
    old[4].run.replace(
      "node --test",
      "node --test tests/featured-choices-production.test.mjs tests/featured-choices.test.mjs",
    ),
  );
  const commands = {
    5: "checkout",
    6: "preflight",
    8: "stage",
    10: "target",
    13: "staged",
    17: "restore",
    18: "checkout",
    19: "postflight",
  };
  for (const [i, step] of steps.entries()) {
    assert.equal(step["continue-on-error"], undefined);
    assert.equal(step.if, [17, 20].includes(i) ? "always()" : undefined);
    if (commands[i]) assert.equal(step.run, "node scripts/featured-choices-release.mjs " + commands[i]);
  }
  for (const i of [6, 9, 14, 15, 16, 19]) assert.deepEqual(steps[i].env, old[i].env);
  for (const i of [9, 11, 14, 15, 16]) assert.equal(steps[i].run, old[i].run);
  assert.deepEqual(steps[11].env, { ...old[11].env, REVIEWED_PENDING_MIGRATIONS: "${{ inputs.featured_target }}" });
  for (const i of [7, 20]) {
    assert.equal(steps[i].uses, old[i].uses);
    assert.deepEqual(steps[i].with, {
      ...old[i].with,
      name: old[i].with.name.replace("order-label-rollout", "featured-choices"),
      path: old[i].with.path.replace("order-label-rollout", "featured-choices"),
    });
  }
  assert.deepEqual(
    steps.flatMap((step, i) => (JSON.stringify(step).includes("secrets.") ? [i] : [])),
    [6, 9, 11, 14, 15, 16, 19],
  );
  assert.equal(steps.filter((step) => step.run?.includes("migrate deploy")).length, 1);
});

test("reject another release, target, run or attempt before inspecting", () => {
  const release = "a".repeat(40);
  const env = {
    GITHUB_SHA: release,
    RELEASE_COMMIT: release,
    PRODUCTION_MIGRATION_RELEASE_COMMIT: release,
    FEATURED_TARGET: successor,
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: "81",
  };
  validateRelease(env, release);
  for (const field of Object.keys(env)) {
    for (const replacement of ["", undefined, "0", "another"])
      assert.throws(() => validateRelease({ ...env, [field]: replacement }, release));
  }
  for (const bad of ["0".repeat(40), release.slice(1), "b".repeat(40)])
    assert.throws(() => validateRelease(env, bad));
  assert.throws(() => validateRelease({ ...env, GITHUB_RUN_ATTEMPT: "2" }, release));
});
