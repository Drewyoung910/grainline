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
