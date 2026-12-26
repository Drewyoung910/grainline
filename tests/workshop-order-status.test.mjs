import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as workshop from "../src/lib/workshopQueue.ts";
import * as money from "../src/lib/money.ts";
import * as totals from "../src/lib/orderTotals.ts";
import * as labels from "../src/lib/fulfillmentLabels.ts";

const row = (extra = {}) => ({
  id: "order-one", currency: "usd", paidAt: new Date(), createdAt: new Date(),
  fulfillmentStatus: "PENDING", shippingTitle: "Priority", shippingAmountCents: 200,
  itemsSubtotalCents: 1000, taxAmountCents: 0, giftWrappingPriceCents: null,
  sellerRefundAmountCents: null, items: [{ title: "Oak", priceCents: 1000, quantity: 1 }],
  itemCount: 1, ...extra,
});
const event = (amountCents, status = "succeeded") => ({ amountCents, status, currency: "usd" });

async function show(rows, refunds = new Map(), { fail = false, openCases = 0 } = {}) {
  const count = [];
  const data = loadWithStubs("src/lib/workshopData.ts", {
    react: { cache: f => f },
    "@/lib/orderParticipantReadAuthority": { readSellerOrderSummaryPage: async input => {
      count.push(input);
      if (fail) throw new Error("offline");
      return { rows, cursor: null };
    } },
    "@/lib/orderPaymentEventReadAuthority": { sellerRefundOutcomes: async (actor, ids) => {
      assert.equal(actor, "owner");
      assert.deepEqual(ids, rows.map(order => order.id));
      return refunds;
    } },
    "@/lib/workshopQueue": workshop,
    "@/lib/listingOwnerAccess": { listingOwnerWorkshopSummary: async () => ({
      statusCounts: {}, liveListingCount: 1, listingCount: 1, lowStock: [],
    }) },
  });
  const Page = loadWithStubs("src/app/dashboard/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "fixture" }) },
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "@/lib/ensureSeller": { ensureSeller: async () => ({
      me: { id: "owner" }, seller: { id: "shop", userId: "owner", displayName: "Maker" },
    }) },
    "@/lib/sellerOwnerPrivateAccess": {
      sellerOwnerPrivateState: async () => ({ onboardingComplete: true }),
      sellerOwnerProfileEditorState: async () => ({ acceptingNewOrders: true }),
      sellerOwnerShopSettingsState: async () => ({}),
    },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerDashboardState: async () => ({
      sellerProfileId: "shop", chargesEnabled: true, vacationMode: false,
    }) },
    "@/lib/sellerDeliveryReadiness": { sellerDeliveryReady: () => true },
    "@/lib/stripeConnectV2State": { hasSupportedStripeLink: () => true },
    "@/lib/caseSellerAggregateAuthority": { getCaseSellerActiveCount: () => openCases },
    "@/lib/conversationMessageAuthority": { countActorUnreadMessages: () => 0 },
    "@/lib/fulfillmentLabels": labels, "@/lib/money": money, "@/lib/orderTotals": totals,
    "@/lib/workshopData": data, "@/lib/workshopQueue": workshop,
  }).default;
  const inner = Page({}).props.children;
  const html = renderToStaticMarkup(await inner.type(inner.props));
  assert.deepEqual(count, [{ actorUserId: "owner", limit: 50 }]);
  return { html, recent: html.split('aria-labelledby="workshop-recent-title"')[1], attention: html.split('aria-labelledby="workshop-attention-title"')[1].split("</section>")[0] };
}
const one = (order, outcome, extras) => show([order], new Map(outcome ? [[order.id, outcome]] : []), extras);

test("Workshop keeps completed handoffs visible with a later full refund", async () => {
  for (const [fulfillmentStatus, label] of [["SHIPPED", "Shipped"], ["DELIVERED", "Delivered"], ["PICKED_UP", "Picked up"]]) {
    const { recent } = await one(row({ fulfillmentStatus, sellerRefundAmountCents: 1200 }), event(1200));
    assert.equal(recent.split(label).length - 1, 2);
    assert.match(recent, /Fully refunded/);
    assert.doesNotMatch(recent, /To ship|On hold/);
  }
});

test("Workshop separates original total from a pending, partial or conflicting refund", async () => {
  const order = row({ fulfillmentStatus: "DELIVERED", sellerRefundAmountCents: 200 });
  for (const [outcome, label] of [
    [event(200, "pending"), "Refund processing"], [event(200), "Partially refunded"],
    [event(300), "Refund needs review"], [event(200, "failed"), "Refund needs review"],
    [null, "Partially refunded"],
  ]) {
    const { recent } = await one(order, outcome);
    assert.match(recent, /Delivered/);
    assert.ok(recent.includes(label), label);
    assert.match(recent, /Original total.*\$12\.00/);
  }
});

test("Workshop distinguishes unpaid, pickup and shipping work, with conflicts separate from deadlines", async () => {
  const unpaid = await one(row({ paidAt: null }));
  assert.match(unpaid.recent, /Unpaid/);
  assert.doesNotMatch(unpaid.html, /To ship|[0-9]+ orders? to fulfill/);
  const pickup = await one(row({ shippingTitle: "Local Pickup", buyerDataPurgedAt: new Date() }));
  assert.match(pickup.recent, /To get ready/);
  assert.match(pickup.attention, /1 order to fulfill/);
  assert.match(pickup.attention, /href="\/dashboard\/sales\/order-one"/);
  const missing = await one(row({ buyerDataPurgedAt: new Date() }));
  assert.doesNotMatch(missing.html, /To ship|[0-9]+ orders? to fulfill/);
  assert.match(missing.attention, /Check shipping/);
  const conflict = await one(row({ sellerRefundAmountCents: 200 }), event(300), { openCases: 1 });
  assert.match(conflict.attention, /1 open case.*Refund needs review/);
  assert.match(conflict.recent, /On hold/);
  assert.doesNotMatch(conflict.html, /To ship|[0-9]+ orders? to fulfill|Fully refunded/);
});

test("Workshop preserves pending partial work, full holds, the newest 50 limit and failed reads", async () => {
  const partial = await one(row(), event(200, "pending"));
  assert.match(partial.attention, /1 order to fulfill/);
  assert.match(partial.recent, /Refund processing/);
  const hold = await one(row(), event(1200, "pending"));
  assert.match(hold.recent, /On hold/);
  assert.doesNotMatch(hold.attention, /[0-9]+ orders? to fulfill/);
  const many = await show(Array.from({ length: 50 }, (_, i) => row({ id: "n-" + i })));
  assert.match(many.attention, /50\+ orders to fulfill/);
  assert.match(many.attention, /href="\/dashboard\/sales"/);
  assert.match(many.attention, /href="\/dashboard\/sales\/n-49"/);
  const down = await show([], new Map(), { fail: true });
  assert.match(down.html, /Some updates couldn/);
  assert.doesNotMatch(down.html, /All caught up|No orders yet/);
});

test("a truncated preview cannot establish that a postage-sized refund returned the whole order", async () => {
  const { recent } = await one(row({ itemCount: 6, itemsSubtotalCents: 0 }), event(200));
  assert.match(recent, /See details/);
  assert.match(recent, /Refund needs review/);
  assert.doesNotMatch(recent, /Fully refunded|\$2\.00/);
  const complete = await one(row({ itemsSubtotalCents: 0 }), event(200));
  assert.match(complete.recent, /Partially refunded/);
  assert.match(complete.recent, /\$12\.00/);
});
