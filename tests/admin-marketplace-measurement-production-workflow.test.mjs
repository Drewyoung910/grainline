import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import yaml from "js-yaml";

const workflow = readFileSync(
  ".github/workflows/admin-marketplace-measurement-production.yml",
  "utf8",
);

describe("admin marketplace measurement Production workflow", () => {
  it("binds exact main and successful push CI before credential access", () => {
    assert.match(workflow, /github\.ref == 'refs\/heads\/main'/u);
    assert.match(workflow, /github\.run_attempt == 1/u);
    assert.match(workflow, /inputs\.confirmation == 'apply-reviewed-admin-marketplace-measurement'/u);
    assert.match(workflow, /Verify exact main and completed CI before credential access/u);
    assert.match(workflow, /main\.commit\.sha !== sha/u);
    assert.match(workflow, /run\.event !== 'push'/u);
    assert.match(workflow, /run\.head_branch !== 'main'/u);
    assert.match(workflow, /run\.head_sha !== sha/u);
    assert.match(workflow, /run\.conclusion !== 'success'/u);
  });

  it("pins the ordered pair and isolates only the exact reviewed held set", () => {
    assert.match(workflow,
      /e5edec9a33e13cbc1fb4b97db745defca28d19fa9b483d8a079c96f888fd451d\s+prisma\/migrations\/20261222010000_prepare_admin_seller_timeline\/migration\.sql/u);
    assert.match(workflow,
      /5d40077ca93c6f475f715c3c814712f219a48c7f90264a46709f639b633958c8\s+prisma\/migrations\/20261222020000_prepare_admin_marketplace_activity\/migration\.sql/u);
    assert.match(workflow,
      /latest.*20261222020000_prepare_admin_marketplace_activity/u);
    assert.match(workflow,
      /Require exact reviewed held and target pending set[\s\S]*assert-reviewed-pending-migrations\.mjs[\s\S]*Hold the four reviewed unrelated migrations[\s\S]*Apply only the reviewed staff measurement migrations/u);
    assert.match(workflow,
      /Restore held migration sources even on failure[\s\S]*Require only the four reviewed migrations remain pending/u);
    for (const held of [
      "20261130010000_correct_pending_order_case_eligibility",
      "20261201010000_correct_seller_featured_listing_eligibility",
      "20261202010000_prepare_order_seller_payout_ledger",
      "20261202020000_prepare_user_clerk_lifecycle_sync",
    ]) assert.match(workflow, new RegExp(held, "u"));
    assert.match(workflow, /marketplace activity cannot precede the seller timeline/u);
  });

  it("checks the installed migration set and its grants before restoring the four held sources", () => {
    const { steps } = yaml.load(workflow, { schema: yaml.JSON_SCHEMA }).jobs.apply;
    const deploy = steps.findIndex(step => step.run === "npx prisma migrate deploy");
    assert.ok(deploy > 0);
    const [status, audit, restore, readback, pending] = steps.slice(deploy + 1);
    assert.equal(status.run, "npx prisma migrate status");
    assert.equal(audit.run, "node scripts/audit-runtime-db-grants.mjs --require-direct-url");
    const owner = "${{ secrets.PRODUCTION_MIGRATION_DIRECT_URL }}";
    assert.deepEqual(status.env, { DIRECT_URL: owner });
    assert.deepEqual(audit.env, { DIRECT_URL: owner, GRANT_AUDIT_DATABASE_URL: owner });
    for (const step of [status, audit]) {
      assert.equal(step.if, undefined);
      assert.equal(step["continue-on-error"], undefined);
    }
    assert.equal(restore.name, "Restore held migration sources even on failure");
    assert.equal(restore.if, "always()");
    assert.equal(readback.name, "Read back exact ledgers, routines, grants, and unchanged posture");
    assert.equal(pending.name, "Require only the four reviewed migrations remain pending");
  });

  it("proves the two staff-only routines and unchanged table posture", () => {
    assert.match(workflow, /grainline_user_staff_seller_timeline/u);
    assert.match(workflow, /grainline_staff_marketplace_activity/u);
    assert.match(workflow, /assert\.equal\(row\.staff_execute, true\)/u);
    assert.match(workflow, /assert\.equal\(row\.runtime_execute, false\)/u);
    assert.match(workflow, /assert\.equal\(row\.public_execute, false\)/u);
    assert.match(workflow, /assert\.deepEqual\(after\.rows, before\)/u);
  });
});
