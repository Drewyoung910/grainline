import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { useFormStatus } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const unused = () => assert.fail("Rendering an order must not invoke a staff action");
const { default: Actions } = loadWithStubs("src/app/admin/orders/[id]/AdminOrderActions.tsx", {
  "react-dom": { useFormStatus },
  "../../actions": { markReviewed: unused, recordLabelVoided: unused, appendNote: unused },
  "./refundReconciliationActions": { reconcileAmbiguousOrderRefund: unused },
});

function render(labelClawbackStatus, overrides = {}) {
  return renderToStaticMarkup(createElement(Actions, {
    orderId: "order", reviewNeeded: true, labelStatus: "PURCHASED", labelClawbackStatus,
    canReconcileRefundClaim: false, refundClaimState: null, ...overrides,
  })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

for (const status of ["RETRY_PENDING", "RETRYING", "MANUAL_REVIEW"]) {
  test(`label-cost ${status} prevents a review acknowledgement without blocking unrelated actions`, () => {
    const text = render(status, { canReconcileRefundClaim: true, refundClaimState: "ambiguous" });
    assert.doesNotMatch(text, /Mark as Reviewed/);
    assert.match(text, /label cost/i);
    assert.match(text, /Append Note/);
    assert.match(text, /Inspect Stripe and reconcile exact claim/);
    assert.equal(text.includes("Record Label Voided"), status === "MANUAL_REVIEW");
    assert.doesNotMatch(render(status, { labelStatus: "VOIDED" }), /Mark as Reviewed|Record Label Voided/);
  });
}

test("ordinary review keeps its own controls and respects the refund permission", () => {
  for (const status of [null, "REVERSED"]) {
    const text = render(status, { refundClaimState: "pending" });
    assert.match(text, /Mark as Reviewed/);
    assert.match(text, /Record Label Voided/);
    assert.doesNotMatch(text, /Inspect Stripe and reconcile exact claim/);
  }
  assert.doesNotMatch(render(null, { reviewNeeded: false }), /Mark as Reviewed/);
});

test("recording a reconciled carrier label does not promise refund eligibility", () => {
  for (const status of [null, "MANUAL_REVIEW"]) {
    const text = render(status);
    assert.match(text, /Record Label Voided/);
    assert.match(text, /Other refund checks still apply/);
    assert.doesNotMatch(text, /removes the app-level refund block/);
  }
});
