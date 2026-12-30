import assert from "node:assert/strict";
import test from "node:test";
import {
  orderPaymentRefundOutcomesFromRows,
  orderPaymentStaffTimelineFromRows,
} from "../src/lib/orderPaymentEventReadState.ts";
import { orderRefundPresentation } from "../src/lib/orderPaymentPresentation.ts";
import { ordersAwaitingFulfillment, workshopOrderSummary } from "../src/lib/workshopQueue.ts";

const order = {
  id: "o1", paidAt: new Date(1000), currency: "usd", fulfillmentStatus: "PENDING",
  itemsSubtotalCents: 1000, giftWrappingPriceCents: null, taxAmountCents: 50,
  shippingAmountCents: 100, sellerRefundAmountCents: 300,
};
const event = {
  order_id: order.id, currency: "usd", status: "succeeded", amount_cents: 300,
  created_at_epoch_millis: 1000n, observed_saved_cents: 300, evidence_state: "REVIEW",
};
function read(modified) {
  return orderPaymentRefundOutcomesFromRows([{ ...event, ...modified }]);
}
function summary(outcome, recordedCents) {
  return orderRefundPresentation({
    outcome, recordedCents, paid: true, orderTotalCents: 1150, currency: "usd",
    refundRecorded: true, fulfillmentStatus: "PENDING",
  });
}

test("an unresolved charge comparison holds the order without changing the participant receipt", () => {
  const events = read({ charge_cents: 1150, receipt_cents: 300, stripe_object_id: "re_private" });
  const outcome = events.get("o1");
  assert.equal(outcome.amountCents, 300);
  assert.equal("chargeCents" in outcome || "receiptCents" in outcome || "stripeObjectId" in outcome, false);
  assert.equal(summary(outcome, 300).refundHold, true);
  assert.equal(workshopOrderSummary(order, outcome).statusLabel, "On hold");
  assert.deepEqual(ordersAwaitingFulfillment([order], events), []);
  const [staff] = orderPaymentStaffTimelineFromRows([{
    ...event, event_type: "REFUND", payment_event_id: "p1", stripe_object_id: "re_private",
    stripe_event_id: "evt_private", stripe_object_type: "refund", reason: null, description: null,
    transfer_reversal_id: null, transfer_reversal_amount_cents: null,
    platform_funded_refund_cents: null, original_transfer_amount_cents: null,
    charge_cents: 1150, receipt_cents: 300n,
  }]);
  assert.deepEqual(staff.refundEvidence, { state: "REVIEW", chargeCents: 1150, receiptCents: 300 });
});

test("independent receipts can confirm an aggregate without replacing the individual amount", () => {
  const full = read({ evidence_state: "FULL", observed_saved_cents: 1150 }).get("o1");
  assert.equal(summary(full, 1150).paymentState, "FULLY_REFUNDED");
  assert.equal(full.amountCents, 300);
  assert.equal(summary(full, 300).refundHold, true);
  const partial = read({ evidence_state: "PARTIAL" });
  assert.equal(summary(partial.get("o1"), 300).paymentState, "PARTIALLY_REFUNDED");
  assert.deepEqual(ordersAwaitingFulfillment([order], partial), [order]);
});

test("pending, failed and stale observations cannot confirm a saved amount", () => {
  for (const status of ["failed", "canceled", "cancelled", "pending", null]) {
    const outcome = read({ evidence_state: "FULL", observed_saved_cents: 1150, status }).get("o1");
    assert.equal(summary(outcome, 1150).refundHold, true);
  }
  assert.equal(summary(read({ evidence_state: "PENDING", status: "pending" }).get("o1"), 300).refundHold, true);
  assert.throws(() => read({ evidence_state: undefined }), /invalid order refund evidence/i);
  assert.throws(() => read({ observed_saved_cents: undefined }), /invalid saved refund/i);
});
