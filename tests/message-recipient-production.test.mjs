import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";
import { validateRelease } from "../scripts/message-recipient-release.mjs";
import { successor } from "../scripts/message-recipient-posture.mjs";

const workflow = (name) =>
  yaml.load(readFileSync(".github/workflows/" + name + "-production.yml", "utf8"), { schema: yaml.JSON_SCHEMA });
const current = workflow("message-recipient");
const prior = workflow("featured-choices");
const { steps, ...job } = current.jobs.apply;
const { steps: old, ...original } = prior.jobs.apply;

test("the sole manual recipient migration is bound to the reviewed main push and Production", () => {
  assert.deepEqual(Object.keys(current.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(current.jobs), ["apply"]);
  assert.deepEqual(current.permissions, prior.permissions);
  assert.deepEqual(current.concurrency, prior.concurrency);
  const inputs = current.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs), ["release_commit", "main_ci_run_id", "recipient_target", "confirmation"]);
  for (const key of ["release_commit", "main_ci_run_id"])
    assert.deepEqual(inputs[key], prior.on.workflow_dispatch.inputs[key]);
  assert.deepEqual(inputs.recipient_target, {
    type: "choice",
    required: true,
    options: [successor],
    description: "Keep message email limits separate for each recipient",
  });
  assert.deepEqual(inputs.confirmation, {
    description: "Type apply-reviewed-message-recipient",
    required: true,
    type: "string",
  });
  const prefix = original.if.slice(0, original.if.indexOf("inputs.confirmation"));
  const { FEATURED_TARGET, ...rest } = original.env;
  assert.equal(FEATURED_TARGET, "${{ inputs.featured_target }}");
  assert.deepEqual(job, {
    ...original,
    name: "Apply one reviewed message recipient migration",
    if:
      prefix +
      "inputs.confirmation == 'apply-reviewed-message-recipient' && inputs.recipient_target == '" +
      successor +
      "'",
    env: { ...rest, RECIPIENT_TARGET: "${{ inputs.recipient_target }}" },
  });
  assert.equal(steps.length, 21);
  assert.deepEqual(steps.slice(0, 3), old.slice(0, 3));
  for (const i of [3, 12]) {
    assert.equal(old[i].if, undefined);
    assert.deepEqual(steps[i], {
      ...old[i],
      with: { script: old[i].with.script.replaceAll("Featured choices", "Message recipient") },
    });
  }
});

test("inspect first, stage the exact writer, recheck main and restore all sources on exit", () => {
  assert.equal(
    steps[4].run,
    old[4].run.replace(
      "node --test",
      "node --test tests/message-recipient-production.test.mjs tests/message-recipient.test.mjs tests/message-recipient-posture.test.mjs",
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
    if (commands[i]) assert.equal(step.run, "node scripts/message-recipient-release.mjs " + commands[i]);
  }
  for (const i of [6, 9, 14, 15, 16, 19]) assert.deepEqual(steps[i].env, old[i].env);
  for (const i of [9, 11, 14, 15, 16]) assert.equal(steps[i].run, old[i].run);
  assert.deepEqual(steps[11].env, { ...old[11].env, REVIEWED_PENDING_MIGRATIONS: "${{ inputs.recipient_target }}" });
  for (const i of [7, 20]) {
    assert.equal(steps[i].uses, old[i].uses);
    assert.deepEqual(steps[i].with, {
      ...old[i].with,
      name: old[i].with.name.replace("featured-choices", "message-recipient"),
      path: old[i].with.path.replace("featured-choices", "message-recipient"),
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
    RECIPIENT_TARGET: successor,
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
