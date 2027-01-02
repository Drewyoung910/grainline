import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";
import { collect, summarize } from "../scripts/post-lookup-inspect.mjs";
import { lookupChecksum, lookupName } from "../scripts/refund-lookup-posture.mjs";

const flow = name => yaml.load(readFileSync(".github/workflows/" + name + ".yml", "utf8"), {
  schema: yaml.JSON_SCHEMA,
});
const source = readFileSync("scripts/post-lookup-inspect.mjs", "utf8");
const current = flow("post-lookup-inspection");
const prior = flow("refund-lookup-production");
const hex = digit => digit.repeat(64);

test("the inspection inherits the reviewed release and CI checks with only one read-only database step", () => {
  assert.deepEqual(Object.keys(current.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(current.jobs), ["inspect"]);
  assert.deepEqual(current.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(current.concurrency, { group: "production-database-migrations", "cancel-in-progress": false });
  const { steps, ...job } = current.jobs.inspect;
  const { steps: base, ...original } = prior.jobs.apply;
  assert.deepEqual(job, {
    ...original,
    name: "Inspect the installed catalog without changing data",
    if: original.if.replace("apply-reviewed-refund-lookup", "inspect-post-lookup-catalog"),
  });
  const inputs = current.on.workflow_dispatch.inputs;
  const expected = prior.on.workflow_dispatch.inputs;
  assert.deepEqual(inputs, {
    ...expected,
    refund_lookup_target: { ...expected.refund_lookup_target, description: "Inspect the installed refund history lookup" },
    confirmation: { ...expected.confirmation, description: "Type inspect-post-lookup-catalog" },
  });
  assert.deepEqual(steps.slice(0, 4), base.slice(0, 4));
  assert.equal(steps.length, 9);
  assert.deepEqual(steps[4], { ...base[4], run: base[4].run.replace("node --test ", "node --test tests/post-lookup-inspect.test.mjs ") });
  assert.equal(steps[5].run, "node scripts/refund-lookup-release.mjs checkout");
  assert.deepEqual(steps[6], { ...base[3], name: "Recheck main and CI at inspection" });
  assert.deepEqual(steps[7], {
    name: "Read catalog fingerprints in a read-only transaction",
    run: "node scripts/post-lookup-inspect.mjs",
    env: { DIRECT_URL: "${{ secrets.PRODUCTION_MIGRATION_DIRECT_URL }}" },
  });
  assert.deepEqual(steps[8], {
    name: "Save fingerprints for independent comparison",
    uses: "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
    with: {
      name: "post-lookup-review-${{ github.run_id }}",
      path: "${{ runner.temp }}/post-lookup-review.json",
      "if-no-files-found": "error",
      "retention-days": 30,
      "include-hidden-files": false,
    },
  });
  assert.equal(JSON.stringify(current).match(/secrets\./g).length, 1);
  assert.match(source, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/);
  assert.match(source, /await client.query\("ROLLBACK"\)/);
  assert.doesNotMatch(source, /\b(COMMIT|UPDATE|INSERT|DELETE|ALTER|DROP)\b|migrate deploy/);
});

test("only the six catalog fingerprints and the digest of the complete view are exported", () => {
  const fields = { owner: hex("1"), notice: hex("2"), preferences: hex("3"), labels: hex("4"), installed: hex("5"), retained: hex("6") };
  const labels = { preserved: fields.labels, snapshot: { installed: fields.installed, retained: fields.retained } };
  const preferences = { preserved: fields.preferences, predecessor: { predecessor: labels } };
  const notice = { preserved: fields.notice, predecessor: preferences };
  const view = { predecessor: { reader: { preserved: fields.owner }, predecessor: notice }, privateValue: "omit me" };
  const result = summarize(view);
  assert.deepEqual(Object.keys(result).sort(), ["candidate", "fields"]);
  assert.deepEqual(result.fields, fields);
  assert.match(result.candidate, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(result), /omit me/);
  assert.notEqual(summarize({ ...view, privateValue: "changed" }).candidate, result.candidate);
  for (const bad of [undefined, "invalid", hex("0")]) {
    labels.snapshot.retained = bad;
    assert.throws(() => summarize(view));
  }
});

test("an absent pin or a source set outside the exact handoff fails before the first query", async () => {
  let reads = 0;
  const client = { query: () => { reads++; throw new Error("unexpected query"); } };
  const pins = { ticket: hex("1"), support: hex("2"), lookup: hex("3") };
  const fake = new Map(Array.from({ length: 484 }, (_, i) => [String(i), hex("a")]));
  fake.set(lookupName, lookupChecksum);
  for (const key of Object.keys(pins)) {
    await assert.rejects(collect(client, fake, ".", { ...pins, [key]: null }), { name: "AssertionError" });
  }
  await assert.rejects(collect(client, fake, ".", pins), { name: "AssertionError" });
  fake.set("extra", hex("4"));
  await assert.rejects(collect(client, fake, ".", pins), { name: "AssertionError" });
  assert.equal(reads, 0);
});
