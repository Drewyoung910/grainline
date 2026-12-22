import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const workflow = readFileSync(
  ".github/workflows/order-seller-list-privacy-production.yml",
  "utf8",
);

describe("seller list privacy Production workflow", () => {
  it("binds an exact main commit and successful push CI before credential access", () => {
    assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
    assert.match(workflow, /github\.run_attempt == 1/);
    assert.match(workflow, /inputs\.confirmation == 'apply-reviewed-order-seller-list-privacy'/);
    assert.match(workflow, /Verify exact main and completed CI before credential access/);
    assert.match(workflow, /main\.commit\.sha !== sha/);
    assert.match(workflow, /run\.event !== 'push'/);
    assert.match(workflow, /run\.head_branch !== 'main'/);
    assert.match(workflow, /run\.head_sha !== sha/);
    assert.match(workflow, /run\.conclusion !== 'success'/);
  });

  it("pins the sole migration and refuses unapplied predecessors", () => {
    assert.match(
      workflow,
      /ee9672fe64e46c95f30984b1e9146513647ee92b9723338bac57bc51a5b0b266\s+prisma\/migrations\/20261222010000_prepare_seller_list_buyer_email_removal\/migration\.sql/,
    );
    assert.match(
      workflow,
      /latest.*20261222010000_prepare_seller_list_buyer_email_removal/,
    );
    assert.match(
      workflow,
      /Require every predecessor applied and no other pending migration[\s\S]*npx prisma migrate status[\s\S]*Apply only the reviewed seller list privacy migration/,
    );
  });

  it("proves privacy, compatible rollback grants, and unchanged table posture", () => {
    for (const identity of [
      "grainline_order_seller_summary_page_v2",
      "grainline_order_seller_summary_after_page_v2",
      "grainline_order_seller_group_page_v2",
    ]) {
      assert.match(workflow, new RegExp(identity));
    }
    assert.match(workflow, /assert\.doesNotMatch\(row\.result_type, \/buyer_email\/i\)/);
    assert.match(workflow, /assert\.match\(row\.result_type, \/buyer_name\/i\)/);
    assert.match(workflow, /for \(const identity of predecessors\)/);
    assert.match(workflow, /assert\.equal\(privilege\.rows\[0\]\.runtime_execute, true/);
    assert.match(workflow, /assert\.equal\(privilege\.rows\[0\]\.public_execute, false/);
    assert.match(workflow, /assert\.deepEqual\(after\.rows, before\)/);
  });
});
