import assert from "node:assert/strict";
import test from "node:test";
import { staffPaymentView } from "./helpers/staff-payment-view.mjs";

const now = new Date("2026-12-13T15:04Z");
const order = {
  id: "order", currency: "usd", createdAt: now, paidAt: now, fulfillmentStatus: "PENDING",
  items: [{ id: "line", quantity: 2, priceCents: 500, snapshot: { imageUrls: [], title: "Piece" } }],
  itemsSubtotalCents: 1000, shippingAmountCents: 99, taxAmountCents: 101, giftWrappingPriceCents: 100,
  chargedTotalCents: 1300, sellerRefundState: "NONE", refundClaimState: null,
  processingDeadline: null, pickupReadyAt: null, pickedUpAt: null, shippedAt: null,
  estimatedDeliveryDate: null, deliveredAt: null,
};
const refund = {
  id: "first", eventType: "REFUND", stripeObjectType: "refund", stripeObjectId: "re_A",
  stripeEventId: "evt_A", amountCents: 400, status: "succeeded", currency: "usd", createdAt: now,
};

test("staff order total distinguishes recorded charge, reconstruction, component mismatch and missing evidence", async () => {
  const show = overrides => staffPaymentView({ order: { ...order, ...overrides } });
  assert.match(await show({}), /Recorded checkout total \$13\.00/);
  assert.match(await show({ chargedTotalCents: null }), /Calculated total \$13\.00/);
  assert.match(await show({ chargedTotalCents: null, itemsSubtotalCents: 0 }), /Items subtotal.*\$10\.00.*Calculated total \$13\.00/);
  assert.match(await show({ chargedTotalCents: 0 }), /Recorded checkout total \$0\.00.*components add up to \$13\.00/);
  assert.match(await show({ itemsSubtotalCents: 800, chargedTotalCents: 1100 }), /Item lines add up to \$10\.00/);
  assert.match(await show({ items: [], itemsSubtotalCents: 0, chargedTotalCents: null }), /Order total unavailable/);
});

test("staff never see a pending, failed or delayed event as the external refund total", async () => {
  const events = [
    { ...refund, id: "failed", status: "failed" },
    { ...refund, id: "pending", status: "pending" },
    { ...refund, id: "second", stripeEventId: "evt_B", stripeObjectId: "external:evt_B", amountCents: 1300 },
    refund,
  ];
  const view = await staffPaymentView({ order, events });
  assert.doesNotMatch(view, /External Stripe refund/);
  assert.match(view, /Refund · failed/);
  assert.match(view, /Refund · pending/);
  assert.match(view, /Refunded on charge at event time \$13\.00/);
  assert.match(view, /Individual refund \$4\.00/);
  assert.match(view, /Do not add/);
  assert.match(view, /Recorded .*UTC/);
  assert.doesNotMatch(view, /\$25\.00/);
});

test("a case decision and an order record can describe the same refund", async () => {
  const view = await staffPaymentView({
    order: { ...order, sellerRefundState: "RECORDED", sellerRefundId: "re_A", sellerRefundAmountCents: 1300 },
    caseRecord: { resolution: "REFUND_FULL", refundAmountCents: 1300 },
    events: [{ ...refund, stripeEventId: "local:case_refund_recorded:re_A" }],
  });
  assert.match(view, /Order refund record.*\$13\.00/);
  assert.match(view, /Case decision.*Full refund.*\$13\.00/);
  assert.match(view, /Grainline record/);
  assert.doesNotMatch(view, /Seller refund|External Stripe refund/);
  assert.match(view, /same refund/);
});

test("staff queues label calculated amounts and never present shipping alone as an order total", async () => {
  const rows = [order, { ...order, id: "old", chargedTotalCents: null },
    { ...order, id: "missing", chargedTotalCents: null, itemsSubtotalCents: 0 }];
  for (const path of ["src/app/admin/orders/page.tsx", "src/app/admin/flagged/page.tsx"]) {
    const view = await staffPaymentView({ path, order, rows });
    assert.match(view, /\$13\.00 Calculated/);
    assert.match(view, /See details/);
    assert.doesNotMatch(view, /\$3\.00/);
    assert.equal(await staffPaymentView({ path, order, access: false }), "PIN required");
  }
  assert.equal(await staffPaymentView({ order, access: false }), "PIN required");
});

test("a staff review flag alone does not imply blocked fulfillment or a successful refund", async () => {
  const show = (state, events = []) => staffPaymentView({ order: { ...order, reviewNeeded: true,
    reviewReason: "Check original evidence", sellerRefundState: state }, events });
  const pending = await show("PROCESSING");
  assert.match(pending, /The review flag alone does not stop shipment.*Check original evidence/);
  assert.match(pending, /Refund processing Pending/);
  assert.match(await show("AMBIGUOUS"), /Refund needs review Manual review/);
  const dispute = await show("NONE", [{ ...refund, eventType: "DISPUTE", stripeObjectType: "dispute",
    stripeObjectId: "du_A", status: "needs_response" }]);
  assert.match(dispute, /Dispute amount \$4\.00/);
  assert.doesNotMatch(dispute, /same refund|Individual refund/);
});
