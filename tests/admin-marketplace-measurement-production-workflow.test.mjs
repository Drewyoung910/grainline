import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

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

  it("pins the ordered pair and refuses unapplied predecessors or later sources", () => {
    assert.match(workflow,
      /e5edec9a33e13cbc1fb4b97db745defca28d19fa9b483d8a079c96f888fd451d\s+prisma\/migrations\/20261222010000_prepare_admin_seller_timeline\/migration\.sql/u);
    assert.match(workflow,
      /5d40077ca93c6f475f715c3c814712f219a48c7f90264a46709f639b633958c8\s+prisma\/migrations\/20261222020000_prepare_admin_marketplace_activity\/migration\.sql/u);
    assert.match(workflow,
      /latest.*20261222020000_prepare_admin_marketplace_activity/u);
    assert.match(workflow,
      /Require every predecessor applied and no later migration[\s\S]*npx prisma migrate status[\s\S]*Apply only the reviewed staff measurement migrations/u);
    assert.match(workflow, /marketplace activity cannot precede the seller timeline/u);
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
