import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { isMissingDatabaseFunction } from "../src/lib/databaseErrors.ts";
import * as history from "../src/lib/orderHistoryCursor.ts";

const common = {
  "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-1" }) },
  "next/navigation": {
    notFound: () => { throw new Error("not found"); },
    redirect: (path) => { throw new Error(`redirect:${path}`); },
  },
  "next/link": { __esModule: true, default: ({ href, children }) => React.createElement("a", { href }, children) },
  "@/lib/orderPaymentPresentation": await import("../src/lib/orderPaymentPresentation.ts"),
  "@/lib/orderTotals": await import("../src/lib/orderTotals.ts"),
  "@/lib/fulfillmentLabels": await import("../src/lib/fulfillmentLabels.ts"),
  "@/lib/databaseErrors": { isMissingDatabaseFunction },
  "@/components/SegmentedControl": {
    __esModule: true,
    default: ({ options }) => React.createElement("nav", null,
      options.map((option) => React.createElement("a", {
        key: option.value, href: option.href, "aria-label": option.ariaLabel,
      }, option.label))),
  },
  "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "user-1" }) },
  "@/lib/sellerProfileOwnerAccess": {
    sellerOwnerCore: async () => ({ sellerProfileId: "seller-1", chargesEnabled: true }),
  },
  "@/lib/sellerOwnerPrivateAccess": {
    sellerOwnerPrivateState: async () => ({ onboardingComplete: false, manualStripeReconciliationNeeded: false }),
  },
};

async function renderSalesList(total, chargesEnabled = false) {
  const page = loadWithStubs("src/app/dashboard/sales/page.tsx", {
    ...common,
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerCore: async () => ({ sellerProfileId: "seller-1", chargesEnabled }),
    },
    "@/lib/orderParticipantReadAuthority": {
      countSellerOrders: async () => total,
      // Before the tab release is applied the database lacks the function.
      readSellerOrderGroupCounts: async () => {
        throw Object.assign(new Error("missing"), { code: "42883" });
      },
      readSellerOrderSummaryPage: async () => ({ rows: [] }),
    },
    "@/lib/orderPaymentEventReadAuthority": { sellerRefundOutcomes: async () => new Map() },
    "@/lib/orderHistoryCursor": { parseOrderHistoryCursor: () => null },
  });
  const content = page.default({ searchParams: Promise.resolve({}) }).props.children;
  return renderToStaticMarkup(await content.type(content.props));
}

test("a maker still in setup with no orders sees the setup panel", async () => {
  assert.match(await renderSalesList(0), /Connect Stripe to start accepting orders/);
});

test("a maker still in setup who has an order sees their orders, not the setup panel", async () => {
  assert.doesNotMatch(await renderSalesList(1), /Connect Stripe to start accepting orders/);
});

test("a maker who can take payments is not in setup, wizard or not", async () => {
  assert.doesNotMatch(await renderSalesList(0, true), /to start accepting orders/);
});

test("the order page does not send a maker in setup away from a real order", async () => {
  const page = loadWithStubs("src/app/dashboard/sales/[orderId]/page.tsx", {
    ...common,
    "@/lib/orderParticipantReadAuthority": { readSellerOrderDetail: async () => null },
  });
  await assert.rejects(page.default({ params: Promise.resolve({ orderId: "order-1" }), searchParams: Promise.resolve({}) }), /not found/);
});

function orderRow(overrides = {}) {
  return {
    id: "order_abcdefgh1",
    createdAt: new Date("2026-12-01T12:00:00Z"),
    paidAt: new Date("2026-12-01T12:00:00Z"),
    currency: "usd",
    itemsSubtotalCents: 1000,
    shippingTitle: "Ground",
    shippingAmountCents: 200,
    taxAmountCents: 0,
    giftWrappingPriceCents: null,
    sellerRefundAmountCents: null,
    fulfillmentStatus: "PENDING",
    sellerNotesPresent: false,
    buyerName: "Bo",
    buyerEmail: "bo@example.test",
    buyerDataPurgedAt: null,
    buyerDeletedAt: null,
    itemCount: 1,
    items: [{ id: "item_1", listingId: "listing_1", priceCents: 1000, quantity: 1, title: "Walnut box", imageUrl: null, sellerName: "Oak" }],
    shipBy: new Date("2026-12-03T12:00:00Z"),
    listGroup: "TO_SHIP",
    ...overrides,
  };
}

async function renderTabbedSales({ tab, cursor, rows, outcome, counts = { ALL: 3, TO_SHIP: 1, SENT: 1, DONE: 1 } }) {
  const calls = [];
  const page = loadWithStubs("src/app/dashboard/sales/page.tsx", {
    ...common,
    "@/lib/orderParticipantReadAuthority": {
      countSellerOrders: async () => counts.ALL,
      readSellerOrderGroupCounts: async () => counts,
      readSellerOrderGroupPage: async (input) => { calls.push(input); return { rows }; },
      readSellerOrderSummaryPage: async () => { throw new Error("predecessor list must not be used"); },
    },
    "@/lib/orderPaymentEventReadAuthority": { sellerRefundOutcomes: async () => outcome ? new Map([[rows[0].id, outcome]]) : new Map() },
    "@/lib/orderHistoryCursor": history,
  });
  const content = page.default({ searchParams: Promise.resolve({ tab, cursor }) }).props.children;
  return { html: renderToStaticMarkup(await content.type(content.props)), calls };
}

test("tabs show their counts and the requested tab is read from the database", async () => {
  const { html, calls } = await renderTabbedSales({ tab: "to-ship", rows: [orderRow()] });
  assert.equal(calls[0].group, "TO_SHIP");
  assert.match(html, /To ship \(1\)/);
  assert.match(html, /Sent \(1\)/);
  assert.match(html, /href="\/dashboard\/sales\?tab=done"/);
  assert.match(html, /aria-label="To ship, 1 order"/);
  assert.match(html, /1 order · Page 1 of 1/);
  assert.match(html, /Walnut box/);
  assert.match(html, /Late: was due/);
});

test("a new order is visible even if the earlier tab count was zero", async () => {
  for (const sent of [0, 1]) {
    const { html } = await renderTabbedSales({
      tab: "to-ship", rows: [orderRow()], counts: { ALL: sent, TO_SHIP: 0, SENT: sent, DONE: 0 },
    });
    assert.match(html, /Walnut box/);
    assert.match(html, /href="\/dashboard\/sales\?tab=sent"/);
    assert.doesNotMatch(html, /Nothing to ship|To ship \(0\)|To ship, 0 orders|0 orders · Page/);
  }
});

test("a newly empty tab shows its empty state without the old count or pager", async () => {
  const { html } = await renderTabbedSales({ tab: "to-ship", rows: [] });
  assert.match(html, /Nothing to ship/);
  assert.match(html, /href="\/dashboard\/sales\?tab=sent"/);
  assert.doesNotMatch(html, /To ship \(1\)|To ship, 1 order|Page 1 of|Previous|Next/);
});

test("a stale second page returns to the first page of the same tab", async () => {
  const cursor = history.buildOrderHistoryCursor({
    page: 2, direction: "older", boundary: history.orderListCursorFromRow(orderRow()),
  });
  const counts = { ALL: 26, TO_SHIP: 26, SENT: 0, DONE: 0 };
  const { html } = await renderTabbedSales({ tab: "to-ship", cursor, counts, rows: [orderRow({ id: "last" })] });
  assert.match(html, /26 orders · Page 2 of 2/);
  for (const remaining of [25, 26]) {
    await assert.rejects(renderTabbedSales({
      tab: "to-ship", cursor, rows: [], counts: { ...counts, ALL: remaining, TO_SHIP: remaining },
    }), /redirect:\/dashboard\/sales\?tab=to-ship$/);
  }
});

test("an unknown tab falls back to all orders", async () => {
  const { calls } = await renderTabbedSales({ tab: "bogus", rows: [orderRow()] });
  assert.equal(calls[0].group, "ALL");
});

test("a shipped order shows no ship-by line, and an empty tab says so", async () => {
  const shipped = await renderTabbedSales({ tab: "sent", rows: [orderRow({ fulfillmentStatus: "SHIPPED", listGroup: "SENT" })] });
  assert.doesNotMatch(shipped.html, /Ship by|Late:/);
  const empty = await renderTabbedSales({ tab: "to-ship", rows: [], counts: { ALL: 2, TO_SHIP: 0, SENT: 1, DONE: 1 } });
  assert.match(empty.html, /Nothing to ship/);
});

test("full pending refunds keep the order visible without prompting the maker to ship", async () => {
  for (const status of ["pending", "requires_action", null]) {
    for (const sellerRefundAmountCents of [null, 1200]) {
      const { html } = await renderTabbedSales({
        tab: "to-ship", rows: [orderRow({ sellerRefundAmountCents })],
        outcome: { currency: "usd", amountCents: 1200, status },
      });
      assert.match(html, /Refund processing/);
      assert.match(html, /On hold/);
      assert.doesNotMatch(html, /Late:|Ship by|Fully refunded|Refund issued/);
    }
  }
  const partial = await renderTabbedSales({
    tab: "to-ship", rows: [orderRow()], outcome: { currency: "usd", amountCents: 200, status: "succeeded" },
  });
  assert.match(partial.html, /Late: was due/);
  const invalid = await renderTabbedSales({ tab: "constructor", rows: [] });
  assert.equal(invalid.calls[0].group, "ALL");
});

test("a partial success cannot close a larger refund or restore the shipping prompt", async () => {
  const { html } = await renderTabbedSales({
    tab: "to-ship", rows: [orderRow({ sellerRefundAmountCents: 1200 })],
    outcome: { currency: "usd", amountCents: 200, status: "succeeded" },
  });
  assert.match(html, /On hold/);
  assert.doesNotMatch(html, /Late:|Ship by|Fully refunded|Refund issued/);
});

test("a matching pending partial refund keeps the existing shipping deadline visible", async () => {
  const { html } = await renderTabbedSales({
    tab: "to-ship", rows: [orderRow({ sellerRefundAmountCents: 200 })],
    outcome: { amountCents: 200, currency: "usd", status: "pending" },
  });
  assert.match(html, /Late: was due/);
  assert.match(html, /Refund processing/);
  assert.doesNotMatch(html, /On hold|Refund issued/);
});
