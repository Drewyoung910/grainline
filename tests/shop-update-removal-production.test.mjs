import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";
import { SHOP_TARGET } from "../scripts/pending-order-case-ledger.mjs";

function workflow(name) {
  return yaml.load(readFileSync(".github/workflows/" + name + "-production.yml", "utf8"), { schema: yaml.JSON_SCHEMA });
}
const shop = workflow("shop-update-removal");
const prior = workflow("pending-order-case").jobs.apply;
const { apply } = shop.jobs;
const { steps } = apply;

test("the shop job requires manual confirmation, a writer drain and a protected first attempt", () => {
  assert.deepEqual(Object.keys(shop.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(shop.jobs), ["apply", "transition"]);
  assert.equal(apply.environment, "Production");
  assert.deepEqual(shop.concurrency, { group: "production-database-migrations", "cancel-in-progress": false });
  assert.deepEqual(shop.permissions, { actions: "read", contents: "read" });
  const { writers_drained: drained, ...inputs } = shop.on.workflow_dispatch.inputs;
  assert.equal(drained.required, true);
  assert.equal(drained.type, "boolean");
  assert.equal(drained.default, false);
  assert.deepEqual(Object.keys(inputs).sort(), ["confirmation", "main_ci_run_id", "release_commit"]);
  for (const input of Object.values(inputs)) assert.equal(input.required, true);
  assert.deepEqual(apply.if.trim().split(/\s*&&\s*/), [
    "github.repository == 'Drewyoung910/grainline'", "github.ref == 'refs/heads/main'",
    "github.event_name == 'workflow_dispatch'", "github.run_attempt == 1",
    "inputs.writers_drained == true", "inputs.confirmation == 'apply-reviewed-shop-update-removal'",
  ]);
  assert.deepEqual(apply.env, prior.env);
  assert.deepEqual(steps.slice(0, 3), prior.steps.slice(0, 3));
  assert.equal(steps.length, 18);
  assert.ok(!JSON.stringify(steps.slice(0, 5)).includes("secrets."));
});

test("both main checks use the same gates exercised by the Case workflow simulation", () => {
  for (const index of [3, 11]) {
    const gate = steps[index];
    const expected = prior.steps[index];
    assert.match(gate.uses, /^actions\/github-script@[0-9a-f]{40}$/);
    assert.deepEqual(gate, { ...expected, with: {
      ...expected.with, script: expected.with.script.replaceAll("Pending order Case", "Shop update removal"),
    } });
  }
  assert.ok(steps[4].run.includes("tests/pending-order-case-production.test.mjs"));
  assert.ok(steps[4].run.includes("tests/shop-update-removal*.test.mjs"));
});

test("only the shop migration can be pending, with two grant audits and retained receipts", async () => {
  // Load the real CLI graph without invoking an inspection or connecting.
  await import("../scripts/shop-update-removal-inspect.mjs");
  await import("../scripts/shop-update-removal-stage.mjs");
  const [pre, retain, stage, before, target, pending, recheck, deploy, none, after, restore, post, evidence] = steps.slice(5);
  assert.equal(pre.id, "preflight");
  assert.equal(pre.run, "node scripts/shop-update-removal-inspect.mjs preflight");
  assert.equal(post.run, "node scripts/shop-update-removal-inspect.mjs postflight");
  assert.equal(stage.run, "node scripts/shop-update-removal-stage.mjs stage");
  assert.equal(target.run, "node scripts/shop-update-removal-stage.mjs target");
  assert.equal(restore.run, "node scripts/shop-update-removal-stage.mjs restore");
  assert.deepEqual(stage.env, prior.steps[7].env);
  assert.deepEqual(target.env, stage.env);
  assert.equal(before.run, "node scripts/audit-runtime-db-grants.mjs --require-direct-url");
  assert.equal(after.run, before.run);
  assert.equal(pending.env.REVIEWED_PENDING_MIGRATIONS, SHOP_TARGET);
  assert.equal(none.env.REVIEWED_PENDING_MIGRATIONS, "");
  assert.equal(pending.run, "node scripts/assert-reviewed-pending-migrations.mjs");
  assert.equal(none.run, pending.run);
  assert.equal(deploy.run, "npx prisma migrate deploy");
  assert.equal(steps.filter(step => step.run?.includes("migrate deploy")).length, 1);
  for (const step of [retain, target, pending, recheck, deploy]) assert.equal(step.if, "steps.preflight.outputs.state == 'pending'");
  for (const step of [pre, stage, before, none, after, post]) assert.equal(step.if, undefined);
  for (const step of steps) assert.equal(step["continue-on-error"], undefined);
  assert.equal(restore.if, "always()");
  assert.equal(evidence.if, "always()");
  for (const step of [pre, post, deploy]) assert.deepEqual(step.env, prior.steps[5].env);
  for (const step of [before, after]) assert.deepEqual(step.env, prior.steps[8].env);
  for (const step of [retain, evidence]) {
    assert.match(step.uses, /^actions\/upload-artifact@[0-9a-f]{40}$/);
    assert.equal(step.with["retention-days"], 30);
    assert.equal(step.with["include-hidden-files"], false);
  }
  assert.notEqual(retain.with.name, evidence.with.name);
  assert.equal(retain.with["if-no-files-found"], "error");
  assert.equal(retain.with.path, "${{ runner.temp }}/shop-update-removal-preflight.json");
  assert.equal(evidence.with.path, "${{ runner.temp }}/shop-update-removal-*.json");
});
