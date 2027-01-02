import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";
import { checkEnvelope, validateRelease, verifyPredecessor } from "../scripts/refund-lookup-release.mjs";
import { lookupName as successor } from "../scripts/refund-lookup-posture.mjs";
import { successor as support } from "../scripts/staff-ticket-posture.mjs";

const workflow = (name) =>
  yaml.load(readFileSync(".github/workflows/" + name + "-production.yml", "utf8"), { schema: yaml.JSON_SCHEMA });
const current = workflow("refund-lookup");
const prior = workflow("staff-ticket");
const { steps, ...job } = current.jobs.apply;
const { steps: old, ...original } = prior.jobs.apply;

test("only an approved manual request can install the refund history lookup", () => {
  assert.deepEqual(Object.keys(current.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(current.jobs), ["apply"]);
  assert.deepEqual(current.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(current.concurrency, { group: "production-database-migrations", "cancel-in-progress": false });
  const { staff_ticket_target, ...inputs } = prior.on.workflow_dispatch.inputs;
  assert.deepEqual(staff_ticket_target.options, [support]);
  assert.deepEqual(current.on.workflow_dispatch.inputs, {
    ...inputs,
    refund_lookup_target: {
      type: "choice",
      required: true,
      options: [successor],
      description: "Skip empty refund history without changing refund verdicts",
    },
    confirmation: { description: "Type apply-reviewed-refund-lookup", required: true, type: "string" },
  });
  const { STAFF_TICKET_TARGET, ...env } = original.env;
  assert.equal(STAFF_TICKET_TARGET, "${{ inputs.staff_ticket_target }}");
  assert.deepEqual(job, {
    ...original,
    name: "Apply the approved refund history lookup",
    if:
      original.if.slice(0, original.if.indexOf("inputs.confirmation")) +
      "inputs.confirmation == 'apply-reviewed-refund-lookup' && inputs.refund_lookup_target == '" + successor + "'",
    env: { ...env, REFUND_LOOKUP_TARGET: "${{ inputs.refund_lookup_target }}" },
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
      expected.with.script = expected.with.script.replaceAll("Staff ticket", "Refund lookup");
    }
    if (i === 4) {
      expected.run = expected.run.replace(
        "node --test",
        "node --test tests/refund-lookup-production.test.mjs tests/refund-lookup-stage.test.mjs",
      );
    }
    if (commands.has(i)) expected.run = "node scripts/refund-lookup-release.mjs " + commands.get(i);
    if (i === 11) expected.env.REVIEWED_PENDING_MIGRATIONS = "${{ inputs.refund_lookup_target }}";
    if (i === 7 || i === 20) {
      for (const key of ["name", "path"]) expected.with[key] = expected.with[key].replace("staff-ticket", "refund-lookup");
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

test("reject a staff ticket target, another commit, an invalid run or a rerun", () => {
  const release = "a".repeat(40);
  const env = {
    GITHUB_SHA: release,
    RELEASE_COMMIT: release,
    PRODUCTION_MIGRATION_RELEASE_COMMIT: release,
    REFUND_LOOKUP_TARGET: successor,
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: "81",
  };
  validateRelease(env, release);
  const hash = "b".repeat(64);
  const observation = {
    oid: "42", phase: "before", body: hash, parent: hash, receipt: null, catalog: hash, prior: hash,
  };
  const snapshot = { target: successor, predecessor: hash, observation };
  const receipt = { target: successor, release, runId: "81", attempt: "1", snapshot };
  checkEnvelope(env, receipt, "before", hash);
  assert.throws(() => checkEnvelope(env, receipt, "after", hash));
  assert.throws(() => checkEnvelope(env, receipt, "before", "c".repeat(64)));
  assert.throws(() => checkEnvelope(env, receipt, "unexpected", hash));
  for (const change of [
    { target: support }, { extra: true }, { observation: null }, { predecessor: "" },
    ...[{ oid: "0" }, { parent: "" }, { receipt: hash }, { extra: true }, { prior: "0".repeat(64) }]
      .map((fields) => ({ observation: { ...observation, ...fields } })),
  ]) assert.throws(() => checkEnvelope(env, { ...receipt, snapshot: { ...snapshot, ...change } }, "before", hash));
  const installed = { ...observation, phase: "after", receipt: "d".repeat(64) };
  const after = { ...receipt, snapshot: { ...snapshot, observation: installed } };
  checkEnvelope(env, after, "after", hash);
  assert.throws(() => checkEnvelope(env, after, "before", hash));
  for (const bad of [
    { ...receipt, target: support },
    { ...receipt, runId: "82" },
    { ...receipt, release: "b".repeat(40) },
    { ...receipt, attempt: "2" },
    { ...receipt, snapshot: { target: support } },
    { ...receipt, extra: true },
  ]) assert.throws(() => checkEnvelope(env, bad, "before", hash));
  for (const field of Object.keys(env)) {
    for (const replacement of ["", undefined, "0", "another"])
      assert.throws(() => validateRelease({ ...env, [field]: replacement }, release));
  }
  for (const bad of ["0".repeat(40), release.slice(1), "b".repeat(40)])
    assert.throws(() => validateRelease(env, bad));
  assert.throws(() => validateRelease({ ...env, REFUND_LOOKUP_TARGET: support }, release));
  assert.throws(() => validateRelease({ ...env, GITHUB_RUN_ATTEMPT: "2" }, release));
});

test("bind the reviewed staff postflight without caller input", () => {
  assert.equal(verifyPredecessor(), "8cee3a7b515983af8f090736a96ae43adcbf25b8bf953630216b9d64a88fc2ff");
  for (const supplied of [undefined, verifyPredecessor(), "", null, "0".repeat(64), "a".repeat(64), "b".repeat(64)]) {
    assert.throws(() => verifyPredecessor(supplied), assert.AssertionError);
  }
});
