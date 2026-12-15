import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const {
  isFinalRefundStatus,
  orderPaymentPresentationLabel,
  orderPaymentPresentationState,
  suppressActiveFulfillmentForPaymentState,
} = await import("../src/lib/orderPaymentPresentation.ts");

describe("order payment presentation", () => {
  it("keeps unpaid and paid orders distinct", () => {
    assert.equal(orderPaymentPresentationState({
      paid: false,
      orderTotalCents: 5_000,
      refundAmountCents: null,
      refundRecorded: false,
    }), "UNPAID");
    assert.equal(orderPaymentPresentationState({
      paid: true,
      orderTotalCents: 5_000,
      refundAmountCents: null,
      refundRecorded: false,
    }), "PAID");
  });

  it("does not present a provider-pending refund as final", () => {
    assert.equal(orderPaymentPresentationState({
      paid: true,
      orderTotalCents: 5_000,
      refundAmountCents: 5_000,
      refundRecorded: false,
      providerRefundStatus: "pending",
    }), "REFUND_PROCESSING");
  });

  it("keeps pending-refund copy non-final on seller sales surfaces", () => {
    const salesList = readFileSync("src/app/dashboard/sales/page.tsx", "utf8");
    const salesDetail = readFileSync("src/app/dashboard/sales/[orderId]/page.tsx", "utf8");
    const refundPanel = readFileSync("src/components/SellerRefundPanel.tsx", "utf8");

    for (const source of [salesList, salesDetail]) {
      assert.match(source, /refundProcessing = paymentState === "REFUND_PROCESSING"/);
      assert.match(source, /refundProcessing\s*\? "Refund processing"\s*: "Refund issued"/);
    }
    assert.match(
      salesList,
      /refundProcessing \? "" : "-"\}\{fmtMoney\(refundAmountCents!, currency\)\}/,
    );
    assert.match(
      salesDetail,
      /refundProcessing[\s\S]*?We haven’t confirmed the final refund amount yet\.[\s\S]*?Check your Stripe balance history for any related adjustments\./,
    );
    assert.match(
      salesDetail,
      /const providerRefundPending = refundProcessing && externalRefund != null/,
    );
    assert.equal(
      (salesDetail.match(/providerRefundPending=\{providerRefundPending\}/g) ?? []).length,
      2,
    );
    assert.ok(
      refundPanel.indexOf("if (providerRefundPending)")
        < refundPanel.indexOf('if (refundState === "RECORDED")'),
      "provider-pending copy must take precedence over locally recorded copy",
    );
    assert.match(
      refundPanel,
      /We haven’t confirmed the final refund amount\. Don’t issue another refund\./,
    );
  });

  it("distinguishes final partial and full refunds", () => {
    assert.equal(orderPaymentPresentationState({
      paid: true,
      orderTotalCents: 5_000,
      refundAmountCents: 1_000,
      refundRecorded: true,
    }), "PARTIALLY_REFUNDED");
    assert.equal(orderPaymentPresentationState({
      paid: true,
      orderTotalCents: 5_000,
      refundAmountCents: 5_000,
      refundRecorded: false,
      providerRefundStatus: "SUCCEEDED",
    }), "FULLY_REFUNDED");
    assert.equal(isFinalRefundStatus("succeeded"), true);
    assert.equal(orderPaymentPresentationLabel("FULLY_REFUNDED"), "Fully refunded");
  });

  it("suppresses active work but preserves terminal fulfillment history", () => {
    assert.equal(suppressActiveFulfillmentForPaymentState("FULLY_REFUNDED", "PENDING"), true);
    assert.equal(suppressActiveFulfillmentForPaymentState("FULLY_REFUNDED", "SHIPPED"), true);
    assert.equal(suppressActiveFulfillmentForPaymentState("FULLY_REFUNDED", "DELIVERED"), false);
    assert.equal(suppressActiveFulfillmentForPaymentState("FULLY_REFUNDED", "PICKED_UP"), false);
    assert.equal(suppressActiveFulfillmentForPaymentState("PARTIALLY_REFUNDED", "PENDING"), false);
  });
});

it("the Workshop excludes a held order from shipping work without calling it fully refunded", async () => {
  const { ordersAwaitingFulfillment, workshopPayment } = await import("../src/lib/workshopQueue.ts");
  const order = {
    id: "fixture", currency: "usd", paidAt: new Date(), fulfillmentStatus: "PENDING",
    itemsSubtotalCents: 1000, taxAmountCents: 30, shippingAmountCents: 70,
    giftWrappingPriceCents: 100, sellerRefundAmountCents: 1200,
  };
  for (const status of [null, "pending", "requires_action"]) {
    const outcome = { status, currency: "usd", amountCents: 1200 };
    assert.equal(workshopPayment(order, outcome).onHold, true);
    assert.equal(workshopPayment(order, outcome).settled, false);
    assert.deepEqual(ordersAwaitingFulfillment([order], new Map([[order.id, outcome]])), []);
  }
  assert.equal(workshopPayment(order, null).settled, true);
  assert.equal(workshopPayment({ ...order, fulfillmentStatus: "SHIPPED" },
    { currency: "usd", status: "pending", amountCents: 1200 }).paymentState, "REFUND_PROCESSING");
});

it("refund review keeps an order out of active Workshop jobs until resolved", async () => {
  const { ordersAwaitingFulfillment, workshopPayment } = await import("../src/lib/workshopQueue.ts");
  const order = { id: "a", currency: "usd", paidAt: new Date(), fulfillmentStatus: "PENDING",
    itemsSubtotalCents: 1200, shippingAmountCents: 0, sellerRefundAmountCents: null };
  for (const amountCents of [null, 500]) {
    const review = { currency: "usd", status: "needs_review", amountCents };
    assert.equal(workshopPayment(order, review).onHold, true);
    assert.deepEqual(ordersAwaitingFulfillment([order], new Map([[order.id, review]])), []);
  }
  assert.equal(workshopPayment(order, { currency: "usd", status: "succeeded", amountCents: 500 }).paymentState, "PARTIALLY_REFUNDED");
});
