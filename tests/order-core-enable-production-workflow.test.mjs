import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(
  ".github/workflows/order-core-enable-production.yml",
  "utf8",
);
const ciWorkflow = readFileSync(".github/workflows/ci.yml", "utf8");

test("Core Order ENABLE workflow is a separate exact protected release", () => {
  assert.match(workflow, /name: Core Order ENABLE production \(protected\)/);
  assert.match(workflow, /group: production-database-migrations/);
  assert.match(workflow, /environment: Production/);
  assert.match(
    workflow,
    /uses: actions\/github-script@ed597411d8f924073f98dfc5c65a23a2325f34cd # v8.0.0/,
  );
  assert.match(
    workflow,
    /inputs\.confirmation == 'enable-reviewed-core-order-rls'/,
  );
  assert.match(workflow, /cutoverValue !== '36330287044'/);
  assert.match(
    workflow,
    /cutover\.head_sha !== '5a073252b55bd940210b57db58dcf27ab9dfb8b1'/,
  );
  assert.match(workflow, /production_deployment_id:/);
  assert.match(workflow, /deploymentId !== 'dpl_FKdRWV3J8XxxrRUSWVdis6P6VWBe'/);
  assert.match(workflow, /Verify live zero-direct application boundary/);
  assert.match(
    workflow,
    /node scripts\/verify-order-core-live-deployment\.mjs/,
  );
  assert.match(workflow, /node scripts\/verify-order-core-enable-release\.mjs/);
  assert.match(
    workflow,
    /Apply only Core Order ENABLE and direct-grant revocation/,
  );
  assert.match(
    workflow,
    /steps\.enable_scope\.outputs\.state == 'predecessor'/,
  );
  assert.match(
    workflow,
    /Audit post-ENABLE runtime grants and global RLS catalog/,
  );
  assert.doesNotMatch(workflow, /FORCE ROW LEVEL SECURITY|force_order_rls/);
  assert.doesNotMatch(workflow, /DATABASE_URL:/);
  assert.ok(
    workflow.indexOf("Verify live zero-direct application boundary") <
      workflow.indexOf("Verify owner connection boundary"),
    "the live application gate must pass before Production database access",
  );
});

test("CI proves Core Order ENABLE while preserving historical release guards", () => {
  const verifyIndex = ciWorkflow.indexOf(
    "Verify staged Core Order ENABLE source package",
  );
  const isolateIndex = ciWorkflow.indexOf(
    "Isolate Core Order ENABLE until historical release phases pass",
  );
  const historicalIndex = ciWorkflow.indexOf(
    "Verify OrderPaymentEvent activation migration tree",
  );
  const restoreIndex = ciWorkflow.indexOf(
    'mv "$RUNNER_TEMP/order-core-enable-release"',
  );
  const acceptedPredecessorApplyIndex = ciWorkflow.indexOf(
    "Apply accepted Core Order ENABLE predecessor in disposable PostgreSQL",
  );
  const runtimeLockAuditIndex = ciWorkflow.indexOf(
    "Audit locked Order item and quote runtime grants",
  );
  const buildIndex = ciWorkflow.indexOf("Production build");

  assert.ok(verifyIndex > 0 && verifyIndex < isolateIndex);
  assert.ok(isolateIndex < historicalIndex);
  assert.ok(historicalIndex < restoreIndex);
  assert.ok(restoreIndex < acceptedPredecessorApplyIndex);
  assert.ok(acceptedPredecessorApplyIndex < runtimeLockAuditIndex);
  assert.ok(restoreIndex < buildIndex);
  assert.equal(
    (ciWorkflow.match(/20260927090000_enable_order_rls/gu) ?? []).length,
    3,
    "Core ENABLE must appear in isolation, restoration, and accepted predecessor application",
  );
});
