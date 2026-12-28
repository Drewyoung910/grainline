import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as money from "../src/lib/money.ts";
import * as totals from "../src/lib/orderTotals.ts";
import * as refunds from "../src/lib/refundRouteState.ts";
import * as eventLabels from "../src/lib/orderPaymentEventLabels.ts";
import * as caseLabels from "../src/lib/caseLabels.ts";
import * as navigation from "../src/lib/staffReviewNavigation.ts";
import * as fulfillment from "../src/lib/fulfillmentLabels.ts";

const at = new Date("2026-11-05T12:00:00Z");
const first = {
  id: "event-1", stripeEventId: "evt_first", stripeObjectId: "re_first", stripeObjectType: "refund",
  eventType: "REFUND", status: "succeeded", amountCents: 300, currency: "usd", createdAt: at,
};
const recorded = { sellerRefundState: "RECORDED", sellerRefundId: "re_first", sellerRefundAmountCents: 300 };
const partial = { id: "case", resolution: "REFUND_PARTIAL", refundAmountCents: 300 };

async function render(refund, events, decision = null) {
  const order = {
    id: "order", createdAt: at, paidAt: at, currency: "usd", items: [], chargedTotalCents: 1150,
    processingDeadline: null, pickupReadyAt: null, pickedUpAt: null,
    shippedAt: null, estimatedDeliveryDate: null, deliveredAt: null,
    fulfillmentStatus: "PENDING", sellerRefundState: "NONE", refundClaimState: null, ...refund,
  };
  const page = loadWithStubs("src/app/admin/orders/[id]/page.tsx", {
    "next/link": { default: ({ children }) => children },
    "@/components/LocalDate": { default: () => null },
    "./AdminOrderActions": { default: () => null },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => ({ id: "staff", role: "ADMIN" }) },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => ({}) },
    "@/lib/orderStaffReadAuthority": { readStaffOrderDetail: async () => order },
    "@/lib/orderPaymentEventReadAuthority": { staffOrderPaymentTimeline: async () => events },
    "@/lib/caseReadAuthority": { getVisibleCaseByOrderId: async () => decision },
    "@/lib/money": money,
    "@/lib/orderTotals": totals,
    "@/lib/refundRouteState": refunds,
    "@/lib/orderPaymentEventLabels": eventLabels,
    "@/lib/caseLabels": caseLabels,
    "@/lib/staffReviewNavigation": navigation,
    "@/lib/fulfillmentLabels": fulfillment,
  });
  const tree = await page.default({ params: Promise.resolve({ id: order.id }), searchParams: Promise.resolve({}) });
  const text = renderToStaticMarkup(tree).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const [summary, history] = text.split("Stripe Payment Events");
  assert.match(summary, /Total \$11\.50/);
  assert.doesNotMatch(summary, /Seller refund|External Stripe refund|Case refund/);
  return { summary, history };
}

test("an order amount is separate from the saved reference and the Case decision", async () => {
  const extra = { ...first, id: "event-2", stripeEventId: "evt_next", stripeObjectId: "re_next", amountCents: 850 };
  const { summary, history } = await render({ ...recorded, sellerRefundAmountCents: 1150 }, [extra, first], partial);
  assert.match(summary, /Order refund amount \$11\.50/);
  assert.match(summary, /Saved refund reference re_first/);
  assert.match(summary, /Case decision \(Partial refund\) \$3\.00/);
  assert.match(summary, /multiple refunds/);
  assert.match(history, /re_next .*\$8\.50.*re_first .*\$3\.00/);
});

test("the same order and Case amount can refer to one pending refund", async () => {
  const { summary, history } = await render(recorded, [{ ...first, status: "pending" }], partial);
  assert.match(summary, /Order refund amount \$3\.00/);
  assert.match(summary, /Case decision \(Partial refund\) \$3\.00/);
  assert.match(summary, /Case decision may already be included/);
  assert.match(history, /Refund · pending.*re_first .*\$3\.00/);
});

for (const state of ["PROCESSING", "AMBIGUOUS"]) {
  test("a refund event during " + state + " does not identify who issued it", async () => {
    const { summary } = await render({ sellerRefundState: state }, [first]);
    assert.match(summary, state === "PROCESSING" ? /Refund processing Pending/ : /Refund needs review Manual review/);
    assert.match(summary, /Refund event \(re_first\) \$3\.00/);
  });
}

test("a saved reference alone cannot identify a maker refund or supply an amount", async () => {
  const { summary } = await render({ ...recorded, sellerRefundAmountCents: null }, []);
  assert.match(summary, /Order refund amount Amount unavailable/);
  assert.match(summary, /Saved refund reference re_first/);
  assert.doesNotMatch(summary, /Case decision|Refund event/);
});

test("a failed event stays in history without adding a refund to the totals", async () => {
  const { summary, history } = await render({}, [{ ...first, status: "failed" }]);
  assert.doesNotMatch(summary, /Order refund amount|Saved refund reference|Refund event/);
  assert.match(history, /Refund · failed.*re_first .*\$3\.00/);
});

async function renderCase(decision, refund = {}, { historical = false, allowed = true } = {}) {
  const thread = loadWithStubs("src/components/CaseThreadActivity.tsx");
  const panel = loadWithStubs("src/components/CaseResolutionPanel.tsx", {
    "@/components/CaseThreadActivity": thread, "@/lib/money": money,
    "next/navigation": { useRouter: () => ({}) },
  });
  const page = loadWithStubs("src/app/admin/cases/[id]/page.tsx", {
    "next/link": { default: ({ children }) => children },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => allowed ? { id: "staff", role: "ADMIN" } : null },
    "@/components/AdminPinGate": { default: () => "Enter PIN" },
    "@/lib/caseReadAuthority": { getVisibleCaseById: async () => {
      assert.ok(allowed);
      return { id: "case", orderId: "order", buyerId: "buyer", sellerId: "seller", reason: "OTHER",
        createdAt: at, description: "Please review this order.", ...decision };
    } },
    "@/lib/orderStaffReadAuthority": { readStaffOrderDetail: async () => ({
      id: "order", buyerId: "buyer", sellerUserId: "seller", paidAt: at, items: [],
      buyerName: "Buyer", sellerUserName: "Maker", itemsSubtotalCents: 1150, currency: "usd",
      sellerRefundState: "NONE", ...refund,
    }) },
    "@/lib/caseMessageHistory": { findCaseMessageHistoryPage: async () => ({ messages: [], isHistoricalPage: historical }) },
    "@/components/CaseThreadActivity": thread, "@/components/CaseResolutionPanel": panel,
    "@/components/CaseInitialSummary": loadWithStubs("src/components/CaseInitialSummary.tsx"),
    "@/lib/staffReviewNavigation": navigation, "@/lib/refundRouteState": refunds,
    "@/lib/orderTotals": totals, "@/lib/money": money, "@/lib/caseLabels": caseLabels,
  });
  const tree = await page.default({ params: Promise.resolve({ id: "case" }), searchParams: Promise.resolve({}) });
  return renderToStaticMarkup(tree).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

const dispute = { ...first, id: "event-2", stripeEventId: "evt_dispute", stripeObjectId: "dp_open", stripeObjectType: "dispute", eventType: "DISPUTE",
  status: "under_review", amountCents: 1150 };
const dismissal = { id: "case", status: "RESOLVED", resolution: "DISMISSED", resolvedAt: at };

test("older retry instructions remain in the notes without authorizing a label deduction", async () => {
  const reviewNote = "Staff must retry or manually reconcile the seller payout.";
  for (const labelClawbackStatus of ["RETRY_PENDING", "RETRYING", "MANUAL_REVIEW", "REVERSED"]) {
    const { history } = await render({
      ...recorded, labelStatus: "PURCHASED", labelClawbackStatus, reviewNote,
      reviewNeeded: labelClawbackStatus !== "REVERSED",
    }, [first]);
    assert.match(history, /Earlier retry instructions do not authorize a label deduction.*Staff must retry or manually reconcile/);
    assert.equal(history.includes("Grainline records a transfer reversal for the label cost"), labelClawbackStatus === "REVERSED");
  }
});

test("a review note alone cannot establish a label cost reversal", async () => {
  for (const fields of [
    { reviewNote: "Old note about a reversal.", labelClawbackStatus: null },
    { reviewNote: "Unrelated note.", labelClawbackStatus: "UNKNOWN" },
    { reviewNote: null, labelClawbackStatus: "MANUAL_REVIEW" },
  ]) {
    const { summary } = await render(fields, []);
    assert.doesNotMatch(summary, /Earlier retry instructions|Grainline records a transfer reversal/);
  }
});

test("a full refund record can leave the linked Case open", async () => {
  const { summary, history } = await render(
    { ...recorded, sellerRefundAmountCents: 1150, reviewNeeded: true },
    [{ ...first, amountCents: 1150 }],
    { id: "case", status: "OPEN", resolution: null },
  );
  assert.match(summary, /View Case \(Open\)/);
  assert.match(summary, /Order refund amount \$11\.50/);
  assert.doesNotMatch(summary, /Case decision|reopened|reconciled/i);
  assert.match(history, /Refund · succeeded/);
});

test("a won dispute cannot supply the status of the linked Case", async () => {
  for (const [status, label] of [["UNDER_REVIEW", "Under Review"], ["RESOLVED", "Resolved"]]) {
    const { summary, history } = await render(
      { ...recorded, sellerRefundAmountCents: 1150 },
      [{ ...dispute, status: "won" }, { ...first, amountCents: 1150 }],
      { id: "case", status, resolution: status === "RESOLVED" ? "REFUND_FULL" : null, refundAmountCents: status === "RESOLVED" ? 1150 : null },
    );
    assert.ok(summary.includes(`View Case (${label})`));
    assert.equal(summary.includes("Case decision"), status === "RESOLVED");
    assert.match(history, /Dispute · won/);
  }
  const { summary } = await render(recorded, [{ ...dispute, status: "won" }]);
  assert.doesNotMatch(summary, /View Case/);
});

test("staff distinguish the Grainline decision from a bank dispute", async () => {
  const active = { id: "case", status: "UNDER_REVIEW" };
  const { history } = await render({}, [dispute], active);
  assert.match(history, /Dispute · under_review/);
  const text = await renderCase(active);
  assert.match(text, /Full Refund Partial Refund Dismiss/);
  assert.doesNotMatch(text, /processed immediately/);
  assert.match(text, /Dismissing the case does not settle a bank dispute/);
  assert.doesNotMatch(await renderCase(active, {}, { historical: true }), /Resolve Case|Full Refund/);
  assert.equal(await renderCase(active, {}, { allowed: false }), "Enter PIN");
});

test("a dismissed Case can coexist with a later refund on the order", async () => {
  const refunded = { ...first, createdAt: new Date(at.getTime() + 60000) };
  const { summary, history } = await render(recorded, [refunded], dismissal);
  assert.match(summary, /Order refund amount \$3\.00/);
  assert.match(history, /Refund · succeeded/);
  const text = await renderCase(dismissal, recorded);
  assert.match(text, /Dismissed — no refund through this case/);
  assert.doesNotMatch(text, /Resolve Case|Full Refund/);
});
