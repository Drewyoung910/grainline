import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";
import { validateRelease } from "../scripts/review-notice-release.mjs";
import { successor } from "../scripts/review-notice-posture.mjs";
import { successor as preference } from "../scripts/review-reply-posture.mjs";

const workflow = (name) =>
  yaml.load(readFileSync(".github/workflows/" + name + "-production.yml", "utf8"), { schema: yaml.JSON_SCHEMA });
const current = workflow("review-notice");
const prior = workflow("review-reply");
const { steps, ...job } = current.jobs.apply;
const { steps: old, ...original } = prior.jobs.apply;

test("only an approved manual request can install the in-app review reply notice", () => {
  assert.deepEqual(Object.keys(current.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(current.jobs), ["apply"]);
  assert.deepEqual(current.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(current.concurrency, { group: "production-database-migrations", "cancel-in-progress": false });
  const { reply_target, ...inputs } = prior.on.workflow_dispatch.inputs;
  assert.deepEqual(reply_target.options, [preference]);
  assert.deepEqual(current.on.workflow_dispatch.inputs, {
    ...inputs,
    notice_target: {
      type: "choice",
      required: true,
      options: [successor],
      description: "Enable the in-app review reply notice after preferences are installed",
    },
    confirmation: { description: "Type apply-reviewed-reply-notice", required: true, type: "string" },
  });
  const { REPLY_TARGET, ...env } = original.env;
  assert.equal(REPLY_TARGET, "${{ inputs.reply_target }}");
  assert.deepEqual(job, {
    ...original,
    name: "Apply the approved in-app notice for review replies",
    if:
      original.if.slice(0, original.if.indexOf("inputs.confirmation")) +
      "inputs.confirmation == 'apply-reviewed-reply-notice' && inputs.notice_target == '" + successor + "'",
    env: { ...env, NOTICE_TARGET: "${{ inputs.notice_target }}" },
  });
  assert.equal(job.environment, "Production");
});

test("preserve both CI gates, preflight, audits, pending checks, restore and receipts in order", () => {
  assert.equal(steps.length, 21);
  assert.equal(steps.length, old.length);
  const commands = new Map([
    [5, "checkout"], [6, "preflight"], [8, "stage"], [10, "target"], [13, "staged"],
    [17, "restore"], [18, "checkout"], [19, "postflight"],
  ]);
  for (const [i, step] of steps.entries()) {
    const expected = structuredClone(old[i]);
    if (expected.name) expected.name = step.name;
    if (i === 3 || i === 12) {
      expected.with.script = expected.with.script.replaceAll("Review reply preference", "Review reply notice");
    }
    if (i === 4) {
      expected.run = expected.run.replace(
        "node --test",
        "node --test tests/review-notice-production.test.mjs tests/review-notice.test.mjs tests/review-notice-posture.test.mjs",
      );
    }
    if (commands.has(i)) expected.run = "node scripts/review-notice-release.mjs " + commands.get(i);
    if (i === 11) expected.env.REVIEWED_PENDING_MIGRATIONS = "${{ inputs.notice_target }}";
    if (i === 7 || i === 20) {
      for (const key of ["name", "path"]) expected.with[key] = expected.with[key].replace("review-reply", "review-notice");
    }
    assert.deepEqual(step, expected);
    assert.equal(step["continue-on-error"], undefined);
    assert.equal(step.if, [17, 20].includes(i) ? "always()" : undefined);
  }
  assert.deepEqual(
    steps.flatMap((step, i) => (JSON.stringify(step).includes("secrets.") ? [i] : [])),
    [6, 9, 11, 14, 15, 16, 19],
  );
  assert.equal(steps.filter((step) => step.run?.includes("migrate deploy")).length, 1);
});

test("reject a preference target, another commit, an invalid run or a rerun", () => {
  const release = "a".repeat(40);
  const env = {
    GITHUB_SHA: release,
    RELEASE_COMMIT: release,
    PRODUCTION_MIGRATION_RELEASE_COMMIT: release,
    NOTICE_TARGET: successor,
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
  assert.throws(() => validateRelease({ ...env, NOTICE_TARGET: preference }, release));
  assert.throws(() => validateRelease({ ...env, GITHUB_RUN_ATTEMPT: "2" }, release));
});
