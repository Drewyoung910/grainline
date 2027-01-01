import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";
import { checkEnvelope, validateRelease, verifyPredecessor } from "../scripts/staff-ticket-release.mjs";
import { successor } from "../scripts/staff-ticket-posture.mjs";
import { successor as support } from "../scripts/support-export-posture.mjs";

const workflow = (name) =>
  yaml.load(readFileSync(".github/workflows/" + name + "-production.yml", "utf8"), { schema: yaml.JSON_SCHEMA });
const current = workflow("staff-ticket");
const prior = workflow("support-export");
const { steps, ...job } = current.jobs.apply;
const { steps: old, ...original } = prior.jobs.apply;

test("only an approved manual request can install the staff ticket reader", () => {
  assert.deepEqual(Object.keys(current.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(current.jobs), ["apply"]);
  assert.deepEqual(current.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(current.concurrency, { group: "production-database-migrations", "cancel-in-progress": false });
  const { support_export_target, ...inputs } = prior.on.workflow_dispatch.inputs;
  assert.deepEqual(support_export_target.options, [support]);
  assert.deepEqual(current.on.workflow_dispatch.inputs, {
    ...inputs,
    staff_ticket_target: {
      type: "choice",
      required: true,
      options: [successor],
      description: "Read a support ticket by exact reference for authorized staff",
    },
    confirmation: { description: "Type apply-reviewed-staff-ticket", required: true, type: "string" },
  });
  const { SUPPORT_EXPORT_TARGET, ...env } = original.env;
  assert.equal(SUPPORT_EXPORT_TARGET, "${{ inputs.support_export_target }}");
  assert.deepEqual(job, {
    ...original,
    name: "Apply the approved staff ticket reader",
    if:
      original.if.slice(0, original.if.indexOf("inputs.confirmation")) +
      "inputs.confirmation == 'apply-reviewed-staff-ticket' && inputs.staff_ticket_target == '" + successor + "'",
    env: { ...env, STAFF_TICKET_TARGET: "${{ inputs.staff_ticket_target }}" },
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
      expected.with.script = expected.with.script.replaceAll("Support export", "Staff ticket");
    }
    if (i === 4) {
      expected.run = expected.run.replace(
        "node --test",
        "node --test tests/staff-ticket-production.test.mjs tests/staff-ticket-posture.test.mjs",
      );
    }
    if (commands.has(i)) expected.run = "node scripts/staff-ticket-release.mjs " + commands.get(i);
    if (i === 11) expected.env.REVIEWED_PENDING_MIGRATIONS = "${{ inputs.staff_ticket_target }}";
    if (i === 7 || i === 20) {
      for (const key of ["name", "path"]) expected.with[key] = expected.with[key].replace("support-export", "staff-ticket");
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

test("reject a support export target, another commit, an invalid run or a rerun", () => {
  const release = "a".repeat(40);
  const env = {
    GITHUB_SHA: release,
    RELEASE_COMMIT: release,
    PRODUCTION_MIGRATION_RELEASE_COMMIT: release,
    STAFF_TICKET_TARGET: successor,
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: "81",
  };
  validateRelease(env, release);
  const receipt = { target: successor, release, runId: "81", attempt: "1", snapshot: { target: successor } };
  checkEnvelope(env, receipt);
  for (const bad of [
    { ...receipt, target: support },
    { ...receipt, runId: "82" },
    { ...receipt, release: "b".repeat(40) },
    { ...receipt, attempt: "2" },
    { ...receipt, snapshot: { target: support } },
    { ...receipt, extra: true },
  ]) assert.throws(() => checkEnvelope(env, bad));
  for (const field of Object.keys(env)) {
    for (const replacement of ["", undefined, "0", "another"])
      assert.throws(() => validateRelease({ ...env, [field]: replacement }, release));
  }
  for (const bad of ["0".repeat(40), release.slice(1), "b".repeat(40)])
    assert.throws(() => validateRelease(env, bad));
  assert.throws(() => validateRelease({ ...env, STAFF_TICKET_TARGET: support }, release));
  assert.throws(() => validateRelease({ ...env, GITHUB_RUN_ATTEMPT: "2" }, release));
});

test("use the verified support export postflight even when another digest is supplied", () => {
  const approved = "73afa956cd6df9f35f4a72afaf67eb095ac6cb4c8ce9753d66fa54e49d509cd4";
  assert.equal(verifyPredecessor(), approved);
  for (const supplied of ["", null, "0".repeat(64), "a".repeat(64), "b".repeat(64)]) {
    assert.equal(verifyPredecessor(supplied), approved);
  }
});
