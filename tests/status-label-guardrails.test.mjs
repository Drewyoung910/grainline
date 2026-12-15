import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const { caseResolutionLabel, caseStatusLabel } = await import("../src/lib/caseLabels.ts");
const { fulfillmentStatusLabel } = await import("../src/lib/fulfillmentLabels.ts");
const { orderPaymentEventTypeLabel } = await import("../src/lib/orderPaymentEventLabels.ts");

function source(path) {
  return readFileSync(path, "utf8");
}

describe("status label guardrails", () => {
  it("keeps case status labels centralized", () => {
    assert.equal(caseStatusLabel("OPEN"), "Open");
    assert.equal(caseStatusLabel("IN_DISCUSSION"), "In Discussion");
    assert.equal(caseStatusLabel("PENDING_CLOSE"), "Awaiting Resolution");
    assert.equal(caseStatusLabel("UNDER_REVIEW"), "Under Review");
    assert.equal(caseStatusLabel("FUTURE_STATUS"), "Unknown");

    for (const path of [
      "src/app/admin/cases/page.tsx",
      "src/app/admin/cases/[id]/page.tsx",
    ]) {
      const text = source(path);
      assert.match(text, /caseStatusLabel/);
      assert.doesNotMatch(text, /status\.replaceAll\("_", " "\)/);
      assert.doesNotMatch(text, /resolution\.replaceAll\("_", " "\)/);
    }
  });

  it("keeps case resolution and Stripe payment event labels centralized", () => {
    assert.equal(caseResolutionLabel("REFUND_FULL"), "Full refund");
    assert.equal(caseResolutionLabel("REFUND_PARTIAL"), "Partial refund");
    assert.equal(caseResolutionLabel("DISMISSED"), "Dismissed");
    assert.equal(caseResolutionLabel("FUTURE_RESOLUTION"), "Unknown");
    assert.equal(orderPaymentEventTypeLabel("REFUND"), "Refund");
    assert.equal(orderPaymentEventTypeLabel("DISPUTE"), "Dispute");
    assert.equal(orderPaymentEventTypeLabel("FUTURE_EVENT"), "Payment event");

    const adminOrder = source("src/app/admin/orders/[id]/page.tsx");
    assert.match(adminOrder, /caseResolutionLabel\(caseRecord\.resolution\)/);
    assert.match(adminOrder, /orderPaymentEventTypeLabel\(event\.eventType\)/);
    assert.doesNotMatch(adminOrder, /replaceAll\("_", " "\)/);
  });

  it("keeps fulfillment status labels centralized across order surfaces", () => {
    assert.equal(fulfillmentStatusLabel("PENDING"), "Not shipped");
    assert.equal(fulfillmentStatusLabel("PENDING", { audience: "buyer" }), "Preparing");
    assert.equal(fulfillmentStatusLabel("PENDING", { audience: "seller" }), "To ship");
    assert.equal(fulfillmentStatusLabel("PENDING", { audience: "seller", pickup: true }), "To get ready");
    assert.equal(fulfillmentStatusLabel("READY_FOR_PICKUP"), "Ready for pickup");
    assert.equal(fulfillmentStatusLabel("PICKED_UP"), "Picked up");
    assert.equal(fulfillmentStatusLabel("SHIPPED", { audience: "buyer" }), "Shipped");
    assert.equal(fulfillmentStatusLabel("DELIVERED", { audience: "seller" }), "Delivered");
    assert.equal(fulfillmentStatusLabel(null, { audience: "buyer" }), "Preparing");
    // "Pending" reads as an unpaid order; no audience sees it.
    for (const audience of ["buyer", "seller", "staff"]) {
      assert.notEqual(fulfillmentStatusLabel("PENDING", { audience }), "Pending");
    }

    for (const path of [
      "src/app/admin/orders/page.tsx",
      "src/app/admin/orders/[id]/page.tsx",
      "src/app/dashboard/orders/[id]/page.tsx",
      "src/app/dashboard/sales/[orderId]/page.tsx",
      "src/lib/orderPaymentPresentation.ts",
      "src/lib/workshopQueue.ts",
    ]) {
      const text = source(path);
      assert.match(text, /fulfillmentStatusLabel/);
      assert.doesNotMatch(text, /fulfillmentStatus[^\n]*\.replaceAll\("_", " "\)/);
      assert.doesNotMatch(text, /status\.replaceAll\("_", " "\)/);
    }
    for (const path of ["src/app/dashboard/page.tsx", "src/app/dashboard/sales/page.tsx"]) {
      const text = source(path);
      assert.match(text, /workshopPayment\(/);
      assert.match(text, /statusLabel/);
      assert.doesNotMatch(text, /(?:fulfillmentStatus|status)\.replaceAll\("_", " "\)/);
    }
  });
});
