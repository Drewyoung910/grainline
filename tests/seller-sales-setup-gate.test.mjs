import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { isMissingDatabaseFunction } from "../src/lib/databaseErrors.ts";

const common = {
  "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-1" }) },
  "next/navigation": {
    notFound: () => { throw new Error("not found"); },
    redirect: (path) => { throw new Error(`redirect:${path}`); },
  },
  "next/link": { __esModule: true, default: ({ href, children }) => React.createElement("a", { href }, children) },
  "@/lib/orderPaymentPresentation": await import("../src/lib/orderPaymentPresentation.ts"),
  "@/lib/workshopQueue": await import("../src/lib/workshopQueue.ts"),
  "@/lib/money": await import("../src/lib/money.ts"),
  "@/lib/orderTotals": await import("../src/lib/orderTotals.ts"),
  "@/components/LocalDate": { default: loadWithStubs("src/components/LocalDate.tsx").default },
  "@/lib/fulfillmentLabels": await import("../src/lib/fulfillmentLabels.ts"),
  "@/lib/databaseErrors": { isMissingDatabaseFunction },
  "@/components/SegmentedControl": {
    __esModule: true,
    default: ({ options }) => React.createElement("nav", null,
      options.map((option) => React.createElement("a", { key: option.value, href: option.href }, option.label))),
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
    sellerRefundState: "NONE", reviewNeeded: false,
    fulfillmentStatus: "PENDING",
    sellerNotesPresent: false,
    buyerName: "Bo",
    handoffHold: null,
    buyerDataPurgedAt: null,
    buyerDeletedAt: null,
    itemCount: 1,
    items: [{ id: "item_1", listingId: "listing_1", priceCents: 1000, quantity: 1, title: "Walnut box", imageUrl: null, sellerName: "Oak" }],
    shipBy: new Date("2026-12-03T12:00:00Z"),
    listGroup: "TO_SHIP",
    ...overrides,
  };
}

async function renderTabbedSales({ tab, rows, outcome, counts = { ALL: 3, TO_SHIP: 1, SENT: 1, DONE: 1 } }) {
  const calls = [];
  const page = loadWithStubs("src/app/dashboard/sales/page.tsx", {
    ...common,
    "@/lib/orderParticipantReadAuthority": {
      countSellerOrders: async () => { throw new Error("group counts already include all orders"); },
      readSellerOrderGroupCounts: async () => counts,
      readSellerOrderGroupPage: async (input) => { calls.push(input); return { rows }; },
      readSellerOrderSummaryPage: async () => { throw new Error("predecessor list must not be used"); },
    },
    "@/lib/orderPaymentEventReadAuthority": { sellerRefundOutcomes: async () => outcome ? new Map([[rows[0].id, { currency: rows[0].currency, ...outcome }]]) : new Map() },
    "@/lib/orderHistoryCursor": { parseOrderHistoryCursor: () => null },
  });
  const content = page.default({ searchParams: Promise.resolve(tab ? { tab } : {}) }).props.children;
  return { html: renderToStaticMarkup(await content.type(content.props)), calls };
}

test("Sales and Workshop include gift wrap, shipping and tax when judging a refund", async () => {
  const { workshopPayment } = await import("../src/lib/workshopQueue.ts");
  const row = orderRow({ giftWrappingPriceCents: 350, taxAmountCents: 75,
    sellerRefundState: "RECORDED", sellerRefundAmountCents: 1275 });
  const { html } = await renderTabbedSales({ rows: [row] });
  assert.ok(html.includes("$16.25"));
  assert.doesNotMatch(html, /Fully refunded/);
  const payment = workshopPayment(row);
  assert.equal(payment.total, 1625);
  assert.equal(payment.settled, false);
  assert.equal(workshopPayment({ ...row, sellerRefundAmountCents: 1625 }).settled, true);
});

test("tabs show their counts and the requested tab is read from the database", async () => {
  const { html, calls } = await renderTabbedSales({ tab: "to-ship", rows: [orderRow()] });
  assert.equal(calls[0].group, "TO_SHIP");
  assert.match(html, /Awaiting fulfillment \(1\)/);
  assert.match(html, /Shipped or ready \(1\)/);
  assert.match(html, /href="\/dashboard\/sales\?tab=done"/);
  assert.match(html, /Late: was due/);
});

test("a shared processing deadline never instructs a pickup seller to ship", async t => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-02T12:00:00Z"));
  for (const shippingTitle of ["Local pickup", "Ground", null]) {
    const row = orderRow({ shippingTitle, shippingAmountCents: 0 });
    const { html } = await renderTabbedSales({ tab: "to-ship", rows: [row] });
    assert.doesNotMatch(html, /To ship|Ship by|Late:/);
    assert.match(html, /To prepare/);
    assert.match(html, /Due by .*Dec 3, 2026.*6:00 AM/);
    assert.match(html, /href="\/dashboard\/sales\?tab=to-ship"/);
  }
  const ready = await renderTabbedSales({ tab: "sent", rows: [
    orderRow({ fulfillmentStatus: "READY_FOR_PICKUP", listGroup: "SENT" }),
  ] });
  assert.match(ready.html, /Ready for pickup/);
  assert.doesNotMatch(ready.html, />Sent |Due by|Late:/);
  const unpaid = await renderTabbedSales({ rows: [orderRow({ paidAt: null })] });
  assert.doesNotMatch(unpaid.html, /Due by|Late:|Ship by|>To prepare<\/span>/);
  for (const fulfillmentStatus of ["READY_FOR_PICKUP", "SHIPPED", "DELIVERED", "PICKED_UP"]) {
    const { html } = await renderTabbedSales({ rows: [orderRow({ paidAt: null, fulfillmentStatus })] });
    assert.equal(html.match(/Unpaid/g)?.length, 1);
    assert.doesNotMatch(html, /Ready for pickup|Due by|Late:/);
    if (fulfillmentStatus !== "READY_FOR_PICKUP") assert.match(html, />(Shipped|Delivered|Picked up)</);
  }
});

test("Sales and Workshop retain the shipment alongside a refund without reopening work", async () => {
  const { workshopPayment, ordersAwaitingFulfillment } = common["@/lib/workshopQueue"];
  for (const [status, amountCents, notice] of [
    ["succeeded", 1200, "Fully refunded"],
    ["needs_review", null, "Refund needs review"],
    ["pending", null, "Refund processing"],
  ]) {
    const row = orderRow({ fulfillmentStatus: "SHIPPED", listGroup: "SENT" });
    const outcome = { status, amountCents, currency: row.currency };
    const { html } = await renderTabbedSales({ tab: "sent", rows: [row], outcome });
    assert.match(html, />Shipped</);
    assert.equal(html.split(notice).length - 1, 1);
    assert.doesNotMatch(html, /Due by|Late:|To prepare/);
    const summary = workshopPayment(row, outcome);
    assert.equal(summary.statusLabel, "Shipped");
    assert.equal(summary.paymentNotice, notice);
    assert.deepEqual(ordersAwaitingFulfillment([row], new Map([[row.id, outcome]])), []);
  }
});

test("Workshop recent orders pair each refund with the correct shipment or pickup", async () => {
  const recent = [
    orderRow({ id: "shipped", fulfillmentStatus: "SHIPPED" }),
    orderRow({ id: "collected", fulfillmentStatus: "PICKED_UP" }),
    orderRow({ id: "normal" }),
  ];
  const refundOutcomes = new Map([
    ["shipped", { currency: "usd", status: "succeeded", amountCents: 1200 }],
    ["collected", { currency: "usd", status: "needs_review", amountCents: null }],
  ]);
  const page = loadWithStubs("src/app/dashboard/page.tsx", {
    ...common,
    "@/lib/ensureSeller": { ensureSeller: async () => ({
      me: { id: "user-1" }, seller: { id: "seller-1", userId: "user-1", displayName: "Oak" },
    }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerDashboardState: async () => ({ sellerProfileId: "seller-1" }) },
    "@/lib/workshopData": {
      readWorkshopOrderQueue: async () => ({ recent, refundOutcomes, awaiting: [recent[2]], capped: false }),
      readWorkshopListingAttention: async () => null,
    },
  });
  const content = page.default({ searchParams: Promise.resolve({}) }).props.children;
  const html = renderToStaticMarkup(await content.type(content.props));
  const row = id => html.split("Recent orders").at(-1).split("</li>").find(part => part.includes("/dashboard/sales/" + id));
  assert.match(row("shipped"), /Fully refunded/);
  assert.match(row("shipped"), /Shipped/);
  assert.doesNotMatch(row("shipped"), /Refund needs review/);
  assert.match(row("collected"), /Refund needs review/);
  assert.match(row("collected"), /Picked up/);
  assert.doesNotMatch(row("collected"), /Fully refunded/);
  assert.match(row("normal"), /To prepare/);
  assert.doesNotMatch(row("normal"), /refund|Paid/i);
});

test("unconfirmed payment with refund evidence does not show a deduction on Sales", async () => {
  const { html } = await renderTabbedSales({
    rows: [orderRow({ paidAt: null })], outcome: { amountCents: 200, status: "pending" },
  });
  assert.doesNotMatch(html, /-\$2|Due by|Late:|To prepare/);
  assert.match(html, /Refund needs review/);
});

test("an unknown tab falls back to all orders", async () => {
  const { calls } = await renderTabbedSales({ tab: "bogus", rows: [orderRow()] });
  assert.equal(calls[0].group, "ALL");
});

test("a shipped order shows no ship-by line, and an empty tab says so", async () => {
  const shipped = await renderTabbedSales({ tab: "sent", rows: [orderRow({ fulfillmentStatus: "SHIPPED", listGroup: "SENT" })] });
  assert.doesNotMatch(shipped.html, /Ship by|Late:/);
  const empty = await renderTabbedSales({ tab: "to-ship", rows: [], counts: { ALL: 2, TO_SHIP: 0, SENT: 1, DONE: 1 } });
  assert.match(empty.html, /No orders awaiting fulfillment/);
});

test("full pending refunds keep the order visible without prompting the maker to ship", async () => {
  for (const status of ["pending", "requires_action", null]) {
    for (const sellerRefundAmountCents of [null, 1200]) {
      const { html } = await renderTabbedSales({
        tab: "to-ship", rows: [orderRow({ sellerRefundAmountCents })],
        outcome: { amountCents: 1200, status },
      });
      assert.match(html, /Refund processing/);
      assert.match(html, /On hold/);
      assert.doesNotMatch(html, /Late:|Ship by|Due by|Fully refunded|Refund issued/);
    }
  }
  const partial = await renderTabbedSales({
    tab: "to-ship", rows: [orderRow()], outcome: { amountCents: 200, status: "succeeded" },
  });
  assert.match(partial.html, /Late: was due/);
  const invalid = await renderTabbedSales({ tab: "constructor", rows: [] });
  assert.equal(invalid.calls[0].group, "ALL");
});

test("a refund needing review pauses the preparation deadline even without an amount", async () => {
  const { html } = await renderTabbedSales({ rows: [orderRow()], outcome: { status: "needs_review", amountCents: null } });
  assert.match(html, /On hold/);
  assert.doesNotMatch(html, /Late: was due|Due by|Fully refunded/);
});

test("maker sales and the Workshop queue agree before any refund event arrives", async () => {
  const { ordersAwaitingFulfillment } = await import("../src/lib/workshopQueue.ts");
  for (const [sellerRefundState, label] of [["PROCESSING", "Refund processing"], ["AMBIGUOUS", "Refund needs review"]]) {
    for (const fulfillmentStatus of ["PENDING", "READY_FOR_PICKUP"]) {
      const row = orderRow({ sellerRefundState, fulfillmentStatus });
      const { html } = await renderTabbedSales({ rows: [row] });
      assert.ok(html.includes(label));
      assert.match(html, /On hold/);
      assert.doesNotMatch(html, /Due by|Late:|>To prepare<|Ready for pickup|Refund issued|Fully refunded/);
      assert.deepEqual(ordersAwaitingFulfillment([row], new Map()), []);
    }
  }
});

test("maker lists do not treat a partial snapshot or wrong currency as a settled refund", async () => {
  for (const [changes, outcome] of [
    [{ itemsSubtotalCents: 0, itemCount: 6 }, { amountCents: 200, status: "succeeded" }],
    [{}, { amountCents: 1200, currency: "eur", status: "succeeded" }],
  ]) {
    const { html } = await renderTabbedSales({ rows: [orderRow(changes)], outcome });
    assert.match(html, /Refund needs review/);
    assert.doesNotMatch(html, /Refund issued|Fully refunded|Due by|Late:/);
    if (changes.itemCount) assert.match(html, /Total unavailable/);
  }
});

test("a non-final component cannot reopen work on a cumulative refund", async () => {
  const { html } = await renderTabbedSales({
    rows: [orderRow({ sellerRefundState: "RECORDED", sellerRefundAmountCents: 1200 })],
    outcome: { amountCents: 200, status: "refunded" },
  });
  assert.match(html, /Refund processing/);
  assert.match(html, /On hold/);
  assert.doesNotMatch(html, /Due by|Late:|Refund issued|Fully refunded|\$2\.00/);
});


test("held orders stay visible without a deadline or preparation prompt in either maker view", async () => {
  const { ordersAwaitingFulfillment, workshopPayment } = await import("../src/lib/workshopQueue.ts");
  const normal = orderRow({ id: "regular" });
  for (const [handoffHold, label] of [
    ["CASE", "Open case"], ["DEAUTHORIZED", "Contact support"], ["PURGED", "Shipping details removed"],
    ["UNKNOWN", "Check order details"],
  ]) {
    const held = orderRow({ handoffHold });
    const { html } = await renderTabbedSales({ tab: "to-ship", rows: [held] });
    assert.match(html, /On hold/);
    assert.ok(html.includes(label), label);
    assert.doesNotMatch(html, /To prepare|Due by|Late:|Refund processing/);
    assert.deepEqual(ordersAwaitingFulfillment([held, normal], new Map()), [normal]);
    assert.equal(workshopPayment(held).statusLabel, label);
    const claim = { ...held, sellerRefundState: "PROCESSING" };
    assert.equal(workshopPayment(claim).statusLabel, "Refund processing");
  }
});
