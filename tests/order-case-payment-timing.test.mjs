import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as money from "../src/lib/money.ts";
import * as totals from "../src/lib/orderTotals.ts";
import * as payment from "../src/lib/orderPaymentPresentation.ts";

// The Case becomes visible as resolved after the initial Order read. Its
// payment event has already been recorded, but may still be pending.
async function render(role, amountCents, status, { messages = [], resolvedAt, isHistoricalPage = false } = {}) {
  const order = {
    id: "order", buyerId: "buyer", sellerUserId: "seller", currency: "usd",
    createdAt: new Date("2026-11-01"), paidAt: new Date("2026-11-01"),
    itemsSubtotalCents: 5000, shippingAmountCents: 500, taxAmountCents: 0,
    sellerRefundState: "NONE", sellerRefundAmountCents: null, fulfillmentStatus: "PENDING",
    fulfillmentMethod: "SHIPPING",
    items: [{ id: "item", listingId: "listing", priceCents: 5000, quantity: 1, snapshot: { title: "Tray", imageUrls: [], sellerName: "Maker" } }],
  };
  const reads = [];
  const readOrder = async () => {
    reads.push("order");
    return status === undefined
      ? { ...order, sellerRefundState: "RECORDED", sellerRefundAmountCents: amountCents }
      : order;
  };
  const readCase = async () => {
    reads.push("case");
    if (status === undefined) return null;
    return {
      id: "case", buyerId: "buyer", sellerId: "seller", resolvedAt, status: "RESOLVED", reason: "OTHER", refundAmountCents: amountCents,
      resolution: amountCents === 5500 ? "REFUND_FULL" : "REFUND_PARTIAL",
    };
  };
  const readPayment = async (userId, ids) => {
    assert.equal(userId, role);
    assert.deepEqual(ids, [order.id]);
    reads.push("payment");
    if (!reads.includes("case") || status === undefined) return new Map();
    return new Map([[order.id, { status, amountCents, currency: "usd" }]]);
  };
  const page = role === "buyer"
    ? "src/app/dashboard/orders/[id]/page.tsx"
    : "src/app/dashboard/sales/[orderId]/page.tsx";
  const Page = loadWithStubs(page, {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/userIdentityAccess": {
      userIdByClerkId: async () => ({ id: role }),
      userClerkGate: async () => ({ id: role, role: "USER" }),
    },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: "shop" }) },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: async () => ({}) },
    "@/lib/orderParticipantDetailAuthority": { readBuyerOrderDetail: readOrder, readSellerOrderDetail: readOrder },
    "@/lib/makerFeeAuthority": { sellerMakerFee: async () => null },
    "@/lib/makerBalanceAuthority": { makerBalancePaidByOrder: async () => 0, makerBalanceOwed: async () => ({ owedCents: 0, currency: "usd" }) },
    "@/lib/orderPaymentEventReadAuthority": { buyerRefundOutcomes: readPayment, sellerRefundOutcomes: readPayment },
    "@/lib/caseReadAuthority": { getVisibleCaseByOrderId: readCase },
    "@/lib/caseMessageHistory": { findCaseMessageHistoryPage: async () => ({ messages, isHistoricalPage }) },
    "@/lib/caseMessageAuthor": await import("../src/lib/caseMessageAuthor.ts"),
    "@/components/CaseDecisionReview": loadWithStubs("src/components/CaseDecisionReview.tsx"),
    "@/lib/caseMessagePreflightAuthority": { getCaseMessagePreflight: async () => ({ status: "RESOLVED" }) },
    "@/lib/caseLabels": await import("../src/lib/caseLabels.ts"),
    "@/lib/money": money,
    "@/lib/orderTotals": totals,
    "@/lib/orderItemSnapshot": await import("../src/lib/orderItemSnapshot.ts"),
    "@/lib/orderPaymentPresentation": payment,
  }).default;
  const html = renderToStaticMarkup(await Page({
    params: Promise.resolve({ id: order.id, orderId: order.id }), searchParams: Promise.resolve({}),
  }));
  return { html, reads };
}

for (const role of ["buyer", "seller"]) {
  test(`${role} order shows one re-review route only beside the latest staff decision`, async () => {
    const resolvedAt = new Date("2026-11-05T12:00:00Z");
    const decision = {
      id: "case_resolution_message_current", authorKind: "STAFF", authorId: "staff",
      createdAt: resolvedAt, attachments: [], body: "Current decision",
    };
    const old = { ...decision, id: "case_resolution_message_old", createdAt: new Date("2026-11-04"), body: "Old decision" };
    const { html } = await render(role, 5500, "succeeded", { resolvedAt, messages: [old, decision] });
    assert.equal(html.split("one re-review").length - 1, 1);
    assert.ok(html.indexOf("Current decision") >= 0 && html.indexOf("Current decision") < html.indexOf("one re-review"));
    assert.match(html, /mailto:legal@thegrainline\.com/);
    const historical = await render(role, 5500, "succeeded", { resolvedAt, messages: [decision], isHistoricalPage: true });
    assert.match(historical.html, /Current decision/);
    assert.doesNotMatch(historical.html, /one re-review|mailto:legal@/);
  });

  for (const amount of [5500, 1500]) {
    test(`${role} keeps a ${amount}-cent Case refund pending when it arrives during the page read`, async () => {
      const { html, reads } = await render(role, amount, "pending");
      assert.match(html, /Refund processing/);
      assert.doesNotMatch(html, /Refund issued|Fully refunded|Partially refunded|Net total|5–10 business days/);
      if (amount === 5500) assert.match(html, /On hold/);
      if (role === "buyer") assert.match(html, /Refund pending/);
      assert.deepEqual(reads, ["order", "case", "payment"]);
    });
  }
  test(`${role} preserves a confirmed receipt and the legacy fallback without an event`, async () => {
    for (const status of ["succeeded", undefined]) {
      const { html } = await render(role, 5500, status);
      assert.match(html, /Fully refunded/);
      assert.doesNotMatch(html, /Refund processing|Refund pending/);
    }
  });
}
