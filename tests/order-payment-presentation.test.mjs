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
      /refundProcessing[\s\S]*?Stripe is still processing this refund\. It is not final yet\.[\s\S]*?This amount has been deducted from your Stripe balance\./,
    );
    // A dashboard refund may not come out of the maker's balance, so never say it did.
    assert.match(
      salesDetail,
      /externalRefund\?\.status === "refunded"\s*\? "Stripe has recorded this refund\.[^"]*"\s*: "This amount has been deducted from your Stripe balance\."/,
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
      refundPanel.includes("if (providerRefundPending)") &&
      refundPanel.indexOf("if (providerRefundPending)")
        < refundPanel.indexOf('if (refundState === "RECORDED")'),
      "provider-pending copy must take precedence over locally recorded copy",
    );
    assert.match(
      refundPanel,
      /Stripe has not confirmed this refund yet\. It is not final, and no additional refund is needed\./,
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
  const { ordersAwaitingFulfillment, orderRefundedAway, workshopPaymentState } = await import("../src/lib/workshopQueue.ts");
  const order = {
    id: "fixture", currency: "usd", paidAt: new Date(), fulfillmentStatus: "PENDING",
    itemsSubtotalCents: 1000, taxAmountCents: 30, shippingAmountCents: 70,
    giftWrappingPriceCents: 100, sellerRefundAmountCents: 1200,
  };
  for (const status of [null, "pending", "requires_action"]) {
    const outcome = { status, amountCents: 1200, currency: "usd" };
    assert.equal(workshopPaymentState(order, outcome), "ON_HOLD");
    assert.equal(orderRefundedAway(order, outcome), false);
    assert.deepEqual(ordersAwaitingFulfillment([order], new Map([[order.id, outcome]])), []);
  }
  assert.equal(orderRefundedAway(order, null), true);
  assert.equal(workshopPaymentState({ ...order, fulfillmentStatus: "SHIPPED" },
    { status: "pending", amountCents: 1200, currency: "usd" }), "REFUND_PROCESSING");
});

it("checks refund evidence against the order without closing partial refunds or hiding delivery history", async () => {
  const { orderRefundPresentation } = await import("../src/lib/orderPaymentPresentation.ts");
  const input = {
    paid: true, orderTotalCents: 5000, recordedCents: 1000, currency: "USD",
    fulfillmentStatus: "PENDING", refundRecorded: true,
  };
  const good = { status: "succeeded", amountCents: 1000, currency: "usd" };
  const partial = orderRefundPresentation({ ...input, outcome: good });
  assert.equal(partial.paymentState, "PARTIALLY_REFUNDED");
  assert.equal(partial.refundHold, false);
  for (const change of [{ currency: "cad" }, { amountCents: 5000 }, { amountCents: null }, { amountCents: 0 }]) {
    const outcome = { ...good, ...change };
    for (const fulfillmentStatus of ["PENDING", "READY_FOR_PICKUP", "SHIPPED", "DELIVERED", "PICKED_UP"]) {
      const result = orderRefundPresentation({ ...input, outcome, fulfillmentStatus });
      assert.equal(result.paymentState, "REFUND_PROCESSING");
      assert.equal(result.refundHold, ["PENDING", "READY_FOR_PICKUP"].includes(fulfillmentStatus));
      assert.equal(result.conflict, true);
    }
  }
  const foreign = orderRefundPresentation({
    ...input, recordedCents: null, refundRecorded: false, outcome: { ...good, currency: "cad" },
  });
  assert.equal(foreign.refundCents, null);
  assert.equal(foreign.refundHold, true);
});

it("shows a refund made in the Stripe dashboard as finished", async () => {
  const { orderRefundPresentation } = await import("../src/lib/orderPaymentPresentation.ts");
  const input = {
    paid: true, orderTotalCents: 5000, currency: "usd",
    fulfillmentStatus: "PENDING", refundRecorded: true,
  };
  const refund = (cents, status) => orderRefundPresentation({
    ...input, recordedCents: cents, outcome: { status, amountCents: cents, currency: "usd" },
  });
  assert.equal(refund(5000, "refunded").paymentState, "FULLY_REFUNDED");
  assert.equal(refund(1000, "refunded").paymentState, "PARTIALLY_REFUNDED");
  assert.equal(refund(5000, "refunded").refundHold, false);
  // Statuses Stripe has not settled must still read as processing.
  for (const status of ["pending", "requires_action", "failed", null]) {
    assert.equal(refund(5000, status).paymentState, "REFUND_PROCESSING");
  }
});
