import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { isMissingDatabaseFunction } from "../src/lib/databaseErrors.ts";
import * as history from "../src/lib/orderHistoryCursor.ts";

const common = {
  "@/lib/money": await import("../src/lib/money.ts"),
  "@/lib/sellerFacingUser": await import("../src/lib/sellerFacingUser.ts"),
  "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-1" }) },
  "next/navigation": {
    notFound: () => { throw new Error("not found"); },
    redirect: (path) => { throw new Error(`redirect:${path}`); },
  },
  "next/link": { __esModule: true, default: ({ href, children }) => React.createElement("a", { href }, children) },
  "@/lib/orderPaymentPresentation": await import("../src/lib/orderPaymentPresentation.ts"),
  "@/lib/orderTotals": await import("../src/lib/orderTotals.ts"),
  "@/lib/fulfillmentLabels": await import("../src/lib/fulfillmentLabels.ts"),
  "@/lib/shippingRateBounds": await import("../src/lib/shippingRateBounds.ts"),
  "@/components/LocalDate": loadWithStubs("src/components/LocalDate.tsx"),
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

async function renderSalesList(total, chargesEnabled = false, { complete = false, grouped = false, reads = [] } = {}) {
  const page = loadWithStubs("src/app/dashboard/sales/page.tsx", {
    ...common,
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerCore: async () => ({ sellerProfileId: "seller-1", chargesEnabled }),
    },
    "@/lib/sellerOwnerPrivateAccess": {
      sellerOwnerPrivateState: async () => ({ onboardingComplete: complete, manualStripeReconciliationNeeded: false }),
    },
    "@/lib/orderParticipantReadAuthority": {
      countSellerOrders: async () => { reads.push("count"); return total; },
      // Before the tab release is applied the database lacks the function.
      readSellerOrderGroupCounts: async () => {
        reads.push("groups");
        if (grouped) return { ALL: total, TO_SHIP: total, ON_HOLD: 0, SENT: 0, DONE: 0 };
        throw Object.assign(new Error("missing"), { code: "42883" });
      },
      readSellerOrderGroupPage: async () => { reads.push("tab"); return { rows: [] }; },
      readSellerOrderSummaryPage: async () => { reads.push("summary"); return { rows: [] }; },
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

test("Sales reads the standalone count only for setup or a missing grouped summary", async () => {
  for (const [complete, enabled, grouped, total, expected] of [
    [true, false, true, 0, ["groups", "tab"]],
    [false, true, true, 0, ["groups", "tab"]],
    [false, false, true, 0, ["count"]],
    [false, false, true, 1, ["count", "groups", "tab"]],
    [true, false, false, 0, ["groups", "count", "summary"]],
    [false, false, false, 1, ["count", "groups", "summary"]],
  ]) {
    const reads = [];
    await renderSalesList(total, enabled, { complete, grouped, reads });
    assert.deepEqual(reads, expected, JSON.stringify({ complete, enabled, grouped, total }));
  }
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

async function renderTabbedSales({ tab, cursor, rows, outcome, list, counts = { ALL: 3, TO_SHIP: 1, ON_HOLD: 0, SENT: 1, DONE: 1 } }) {
  const calls = [];
  const page = loadWithStubs("src/app/dashboard/sales/page.tsx", {
    ...common,
    ...(list && { "@/components/ListBackLink": list }),
    "@/lib/orderParticipantReadAuthority": {
      countSellerOrders: async () => counts.ALL,
      readSellerOrderGroupCounts: async () => counts,
      readSellerOrderGroupPage: async (input) => { calls.push(input); return { rows: rows.slice(0, input.limit) }; },
      readSellerOrderSummaryPage: async () => { throw new Error("predecessor list must not be used"); },
    },
    "@/lib/orderPaymentEventReadAuthority": { sellerRefundOutcomes: async () => outcome ? new Map([[rows[0].id, outcome]]) : new Map() },
    "@/lib/orderHistoryCursor": history,
  });
  const content = page.default({ searchParams: Promise.resolve({ tab, cursor }) }).props.children;
  return { html: renderToStaticMarkup(await content.type(content.props)), calls };
}

test("Sales return links restore only this maker's shop and use plain Orders without storage", async t => {
  const path = "/dashboard/sales";
  const cursor = history.buildOrderHistoryCursor({
    direction: "older", page: 3, boundary: history.orderListCursorFromRow(orderRow({ id: "boundary_50" })),
  });
  const deep = path + "?tab=to-ship&cursor=" + cursor;
  const saved = new Map();
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  globalThis.window = {
    location: new URL(deep, "https://example.test"),
    sessionStorage: { setItem: (key, value) => saved.set(key, value), getItem: key => saved.get(key) ?? null },
  };
  // Commit the real list storage effect and both detail effects, without a browser.
  const effects = { useEffect: fn => fn() };
  const list = loadWithStubs("src/components/ListBackLink.tsx", { react: effects });
  const pickup = orderRow({ id: "pickup_51", shippingTitle: "Local Pickup (Free)", shippingAmountCents: 0 });
  const { calls, html } = await renderTabbedSales({
    tab: "to-ship", cursor, rows: [pickup], list,
    counts: { ALL: 52, TO_SHIP: 51, ON_HOLD: 1, SENT: 0, DONE: 0 },
  });
  assert.deepEqual([calls[0].group, calls[0].limit, calls[0].cursor.orderId], ["TO_SHIP", 26, "boundary_50"]);
  assert.match(html, /Page 3 of 3/);
  assert.match(html, />To get ready</);
  assert.equal(html.split('href="/dashboard/sales/pickup_51"').length - 1, 2);
  assert.deepEqual([...saved.values()], [deep]);

  async function back(viewer, shop, analyticsRange) {
    function BackLink(props) {
      let target;
      const Link = loadWithStubs("src/components/ListBackLink.tsx", {
        "next/link": common["next/link"],
        react: { ...effects, useState: initial => [target ?? initial, value => { target = value; }] },
      }).default;
      Link(props);
      return Link(props);
    }
    const page = loadWithStubs("src/app/dashboard/sales/[orderId]/page.tsx", {
      ...common,
      "@/components/ListBackLink": { default: BackLink },
      "@/lib/metricsState": loadWithStubs("src/lib/metricsState.ts"),
      "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: viewer }) },
      "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: shop }) },
      "@/lib/orderParticipantDetailAuthority": {
        readSellerOrderDetail: async (actor, id) => {
          assert.equal(actor, viewer);
          return orderRow({ id, items: [], sellerRefundState: "NONE" });
        },
      },
      "@/lib/orderPaymentEventReadAuthority": { sellerRefundOutcomes: async () => new Map() },
    });
    const tree = await page.default({
      params: Promise.resolve({ orderId: viewer === "user-1" && shop === "seller-1" ? pickup.id : "other" }),
      searchParams: Promise.resolve({ analyticsRange }),
    });
    return Array.from(renderToStaticMarkup(tree).matchAll(/href="([^"]+)"[^>]*>[^<]*Back to (?:orders|analytics)/g),
      m => m[1].replaceAll("&amp;", "&"));
  }
  assert.deepEqual(await back("user-1", "seller-1"), [deep, deep]);
  const report = "/dashboard/analytics?range=yesterday";
  assert.deepEqual(await back("user-1", "seller-1", "yesterday"), [report, report]);
  assert.deepEqual(await back("user-2", "seller-1"), [path, path]);
  assert.deepEqual(await back("user-1", "seller-2"), [path, path]);

  window.location.search = "?tab=hold";
  const held = await renderTabbedSales({
    tab: "hold", list, rows: [orderRow({ listGroup: "ON_HOLD" })],
    counts: { ALL: 52, TO_SHIP: 51, ON_HOLD: 1, SENT: 0, DONE: 0 },
    outcome: { amountCents: 1200, currency: "usd", status: "pending" },
  });
  assert.match(held.html, />On hold<\/span>/);
  assert.doesNotMatch(held.html, /Late:|Ship by/);
  assert.deepEqual(await back("user-1", "seller-1"), [path + "?tab=hold", path + "?tab=hold"]);
  saved.clear();
  saved.set("grainline:list-return:" + path, deep); // A previous unscoped session.
  assert.deepEqual(await back("user-1", "seller-1"), [path, path]);
  window.sessionStorage.getItem = () => { throw new Error("disabled"); };
  assert.deepEqual(await back("user-1", "seller-1"), [path, path]);
});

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
      tab: "to-ship", rows: [orderRow()], counts: { ALL: sent, TO_SHIP: 0, ON_HOLD: 0, SENT: sent, DONE: 0 },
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

test("a bookmarked sales page keeps matching orders when a newer order shifts the page count", async () => {
  // The bookmark was created with 26 orders, then 25 newer orders arrived.
  const rows = Array.from({ length: 51 }, (_, i) => orderRow({
    id: "order_" + i, createdAt: new Date(Date.UTC(2027, 0, 1) - i * 1000),
  }));
  const counts = { ALL: 51, TO_SHIP: 51, ON_HOLD: 0, SENT: 0, DONE: 0 };
  const readSecondPage = async boundary => {
    const cursor = history.buildOrderHistoryCursor({
      page: 2, direction: "older", boundary: history.orderListCursorFromRow(boundary),
    });
    const older = rows.filter(row => row.createdAt < boundary.createdAt);
    return renderTabbedSales({ tab: "to-ship", cursor, counts, rows: older });
  };
  const stale = await readSecondPage(rows[49]);
  assert.match(stale.html, /href="\/dashboard\/sales\/order_50"/);
  assert.doesNotMatch(stale.html, /Page 2 of 3|>Next<|To ship \(51\)/);
  assert.match(stale.html, /href="\/dashboard\/sales\?tab=to-ship"[^>]*>View the latest orders/);
  // A bookmark saved with 50 orders still returns 25 after the 51st arrives.
  const full = await readSecondPage(rows[25]);
  assert.match(full.html, /href="\/dashboard\/sales\/order_50"/);
  assert.match(full.html, /href="\/dashboard\/sales\?tab=to-ship"[^>]*>View the latest orders/);
  assert.doesNotMatch(full.html, /Page 2 of 3|>Next<|To ship \(51\)/);
  const current = await readSecondPage(rows[24]);
  assert.equal(current.calls[0].limit, 26);
  assert.doesNotMatch(current.html, /order_50/);
  assert.match(current.html, /51 orders · Page 2 of 3/);
  assert.match(current.html, /tab=to-ship&amp;cursor=[^"]+"[^>]*>Next</);
  assert.doesNotMatch(current.html, /View the latest orders/);
});

test("a changed To ship count never drops a working Previous from page three", async () => {
  const rows = Array.from({ length: 76 }, (_, i) => orderRow({
    id: "order_" + i, createdAt: new Date(Date.UTC(2027, 0, 1) - i * 1000),
  }));
  const cursor = history.buildOrderHistoryCursor({
    page: 3, direction: "older", boundary: history.orderListCursorFromRow(rows[49]),
  });
  // In both shrinking tabs a newer sale moved to Sent. In the last case
  // the oldest moved out and a newer sale arrived, keeping the count steady.
  for (const [total, end] of [[59, 60], [75, 76], [76, 75]]) {
    const { html } = await renderTabbedSales({
      tab: "to-ship", cursor, rows: rows.slice(50, end),
      counts: { ALL: total + 1, TO_SHIP: total, ON_HOLD: 0, SENT: 1, DONE: 0 },
    });
    const previous = html.match(/tab=to-ship&amp;cursor=([^"]+)">Previous</);
    assert.ok(previous, `Expected Previous with ${total} sales left to ship`);
    assert.deepEqual(history.parseOrderHistoryCursor(previous[1]), {
      page: 2, direction: "newer", boundary: history.orderListCursorFromRow(rows[50]),
    });
    assert.doesNotMatch(html, /cursor=[^"]+">Next</);
    if (total === 59) {
      assert.match(html, /href="\/dashboard\/sales\/order_59"/);
      assert.doesNotMatch(html, /Page 3 of 3|To ship \(59\)/);
    }
    if (total !== 75) assert.match(html, /href="\/dashboard\/sales\?tab=to-ship">View the latest orders/);
  }
});

test("a stale second page returns to the first page of the same tab", async () => {
  const cursor = history.buildOrderHistoryCursor({
    page: 2, direction: "older", boundary: history.orderListCursorFromRow(orderRow()),
  });
  const counts = { ALL: 26, TO_SHIP: 26, ON_HOLD: 0, SENT: 0, DONE: 0 };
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

test("the seller card shows the preparation cutoff without directing pickup orders to ship", async t => {
  const shipBy = new Date("2027-01-01T00:15:00Z");
  let now = shipBy.getTime();
  t.mock.method(Date, "now", () => now);
  const show = async (row, outcome) => (await renderTabbedSales({
    tab: "to-ship", rows: [orderRow({ shipBy, ...row })], outcome,
  })).html;
  const pickup = { shippingTitle: "Local Pickup (Free)", shippingAmountCents: 0 };
  const html = await show(pickup);
  assert.match(html, /To ship \(1\)/); // The existing queue includes both methods.
  assert.match(html, />To get ready</);
  assert.match(html, /Ready by <time dateTime="2027-01-01T00:15:00.000Z">Dec 31, 2026, 6:15 PM/);
  assert.doesNotMatch(html, /Ship by|>To ship<|was due/);
  const shipping = await show({ shippingTitle: "Ground", shippingAmountCents: 0 });
  assert.match(shipping, />To ship</);
  assert.match(shipping, /Ship by .*6:15 PM/);
  for (const shippingTitle of ["Parcel Pickup Point", null]) {
    const uncertain = await show({ shippingTitle });
    assert.doesNotMatch(uncertain, /Ship by|>To ship<|Ready for pickup|Local pickup/);
  }
  for (const [fulfillmentStatus, label] of [["READY_FOR_PICKUP", "Ready for pickup"], ["SHIPPED", "Shipped"]]) {
    const sent = await renderTabbedSales({
      tab: "sent", rows: [orderRow({ ...pickup, shipBy, fulfillmentStatus, listGroup: "SENT" })],
    });
    assert.ok(sent.html.includes(">" + label + "<"));
    assert.doesNotMatch(sent.html, /Ready by|was due|Ship by|2027-01-01/);
  }
  now += 1;
  assert.match(await show(pickup), /Preparation was due .*6:15 PM/);
  assert.match(await show({ shippingTitle: "Ground" }), /Late: was due .*6:15 PM/);
  const held = await show(pickup, { currency: "usd", amountCents: 1000, status: "pending" });
  assert.match(held, />On hold<\/span>/);
  assert.doesNotMatch(held, /Ready by|>To get ready<|was due|2027-01-01/);
});

test("a shipped order shows no ship-by line, and an empty tab says so", async () => {
  const shipped = await renderTabbedSales({ tab: "sent", rows: [orderRow({ fulfillmentStatus: "SHIPPED", listGroup: "SENT" })] });
  assert.doesNotMatch(shipped.html, /Ship by|Late:/);
  const empty = await renderTabbedSales({ tab: "to-ship", rows: [], counts: { ALL: 2, TO_SHIP: 0, ON_HOLD: 0, SENT: 1, DONE: 1 } });
  assert.match(empty.html, /Nothing to ship/);
});

test("full pending refunds keep the order visible without prompting the maker to ship", async () => {
  for (const status of ["pending", "requires_action", null, "refunded"]) {
    for (const sellerRefundAmountCents of [null, 1200]) {
      const { html } = await renderTabbedSales({
        tab: "to-ship", rows: [orderRow({ sellerRefundAmountCents })],
        outcome: { currency: "usd", amountCents: 1200, status },
      });
      assert.match(html, status === "pending" ? /Refund processing/ : /Refund status unconfirmed/);
      if (status !== "pending") assert.doesNotMatch(html, /Refund processing/);
      assert.match(html, />On hold<\/span>/);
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
  assert.match(html, />On hold<\/span>/);
  assert.doesNotMatch(html, /Late:|Ship by|Fully refunded|Refund issued/);
});

test("a legacy pending partial refund without a verdict keeps the existing shipping deadline visible", async () => {
  const { html } = await renderTabbedSales({
    tab: "to-ship", rows: [orderRow({ sellerRefundAmountCents: 200 })],
    outcome: { amountCents: 200, currency: "usd", status: "pending" },
  });
  assert.match(html, /Late: was due/);
  assert.match(html, /Refund processing/);
  assert.match(html, /On hold \(0\)/);
  assert.doesNotMatch(html.split("</nav>")[1], /On hold|Refund issued/);
});

const buyerLabels = [
  [{ buyerName: null }, "Name unavailable"],
  [{ buyerName: "" }, "Name unavailable"],
  [{ buyerName: "   " }, "Name unavailable"],
  [{ buyerName: "Rowan" }, "Rowan"],
  [{ buyerName: null, buyerId: null }, "Name unavailable"],
  [{ buyerName: null, buyerId: null, buyerDeletedAt: new Date(1) }, "Deleted user"],
  [{ buyerName: null, buyerId: null, buyerDataPurgedAt: new Date(1) }, "Deleted user"],
];

function checkBuyerLabels(html, expected) {
  // orderRow includes a decoy buyer email that must never reach the page.
  assert.doesNotMatch(html, /bo@example\.test/u);
  assert.deepEqual(Array.from(html.matchAll(/Buyer: ([^<]*)/gu), match => match[1]), expected);
}

test("Sales list distinguishes missing names from removed buyers without showing email", async () => {
  const rows = buyerLabels.map(([buyer], i) => orderRow({ id: "order_" + i, ...buyer }));
  const { html } = await renderTabbedSales({
    tab: "to-ship", rows, counts: { ALL: rows.length, TO_SHIP: rows.length, ON_HOLD: 0, SENT: 0, DONE: 0 },
  });
  checkBuyerLabels(html, buyerLabels.map(([, label]) => label));
});

test("Sales detail distinguishes missing names from removed buyers without showing email", async () => {
  const snapshots = await import("../src/lib/orderItemSnapshot.ts");
  const page = loadWithStubs("src/app/dashboard/sales/[orderId]/page.tsx", {
    ...common,
    "@/lib/orderItemSnapshot": snapshots,
    "@/lib/orderParticipantDetailAuthority": {
      readSellerOrderDetail: async (actor, id) => {
        assert.equal(actor, "user-1");
        const row = orderRow({
          id, buyerId: "buyer-1", sellerRefundState: "NONE", ...buyerLabels[Number(id)][0],
        });
        return {
          ...row,
          items: row.items.map(item => ({
            ...item, snapshot: snapshots.readHistoricalOrderItemSnapshot(null, item.priceCents),
          })),
        };
      },
    },
    "@/lib/orderPaymentEventReadAuthority": { sellerRefundOutcomes: async () => new Map() },
    "@/lib/money": await import("../src/lib/money.ts"),
  });
  for (const [i, [, expected]] of buyerLabels.entries()) {
    const tree = await page.default({
      params: Promise.resolve({ orderId: String(i) }), searchParams: Promise.resolve({}),
    });
    checkBuyerLabels(renderToStaticMarkup(tree), [expected]);
  }
});

test("Sales keeps uncertain refunds on hold, confirmed full refunds done and buyer email private", async () => {
  const participant = await import("../src/lib/orderParticipantReadState.ts");
  const payments = await import("../src/lib/orderPaymentEventReadState.ts");
  const counts = participant.sellerOrderGroupCountsFromRows([{
    all_count: 3n, to_ship_count: 1n, hold_count: 1n, sent_count: 0n, done_count: 1n,
  }]);
  // The same individual receipt amount can accompany different verified totals.
  for (const [tab, group, verdict, saved, badge, label] of [
    ["hold", "ON_HOLD", "PENDING", 200, "On hold", "Name unavailable"],
    ["hold", "ON_HOLD", "REVIEW", 1200, "On hold", "Deleted user"],
    ["done", "DONE", "FULL", 1200, "Fully refunded", "Name unavailable"],
    ["to-ship", "TO_SHIP", "PARTIAL", 200, "To ship", "Rowan"],
  ]) {
    const rows = participant.sellerOrderGroupPageFromRows([{
      order_id: "order_1", created_at_epoch_millis: 1700000000000n, paid_at_epoch_millis: 1700000000000n,
      currency: "usd", items_subtotal_cents: 1000, shipping_title: "Ground", shipping_amount_cents: 200,
      tax_amount_cents: 0, gift_wrapping_price_cents: null, seller_refund_amount_cents: saved,
      fulfillment_status: "PENDING", seller_notes_present: false, item_count: 1, items: orderRow().items,
      buyer_name: label === "Rowan" ? label : null, buyer_email: "bo@example.test",
      buyer_deleted_at_epoch_millis: verdict === "REVIEW" ? 1700000001000n : null,
      buyer_data_purged_at_epoch_millis: null, processing_deadline_epoch_millis: 1700086400000n, list_group: group,
    }], 25, group).rows;
    assert.equal("buyerEmail" in rows[0], false);
    const outcome = payments.orderPaymentRefundOutcomesFromRows([{
      order_id: "order_1", currency: "usd", created_at_epoch_millis: 1700000000000n,
      amount_cents: 200, status: verdict === "PENDING" ? "pending" : "succeeded",
      evidence_state: verdict, observed_saved_cents: saved,
    }]).get("order_1");
    const { html, calls } = await renderTabbedSales({ tab, rows, counts, outcome });
    assert.equal(calls[0].group, group);
    assert.match(html, /href="\/dashboard\/sales\?tab=hold" aria-label="On hold, 1 order">On hold \(1\)<\/a>/);
    checkBuyerLabels(html, [label]);
    const card = html.split("</nav>")[1];
    assert.deepEqual(Array.from(card.matchAll(/>(On hold|Fully refunded|To ship)<\/span>/g), m => m[1]), [badge]);
    assert.equal(card.match(/Open the order to check for holds\./g)?.length ?? 0, verdict === "PARTIAL" ? 1 : 0);
    if (group === "TO_SHIP") assert.match(card, /Late: was due/);
    else assert.doesNotMatch(card, /Ship by|Late:|Ready by/);
    if (group === "ON_HOLD") {
      assert.match(card, verdict === "REVIEW" ? /Refund needs review/ : /Refund processing/);
      assert.doesNotMatch(card, /Refund issued|Fully refunded/);
    }
  }
});

test("Partial refund reminders avoid postage advice when the list lacks a fulfillment method", async () => {
  const outcome = { evidence: "PARTIAL", status: "succeeded", amountCents: 300, observedSavedCents: 300, currency: "usd" };
  for (const [shippingTitle, fulfillmentStatus, group, remind] of [
    ["Ground", "PENDING", "TO_SHIP", true],
    [null, "PENDING", "TO_SHIP", true],
    ["Local Pickup (Free)", "PENDING", "TO_SHIP", false],
    ["Parcel Pickup Point", "PENDING", "TO_SHIP", false],
    ["Ground", "SHIPPED", "SENT", false],
    ["Ground", "DELIVERED", "DONE", false],
  ]) {
    const { html } = await renderTabbedSales({
      tab: "all",
      rows: [orderRow({
        shippingTitle, shippingAmountCents: 0, sellerRefundAmountCents: 300, fulfillmentStatus, listGroup: group,
      })],
      counts: { ALL: 1, TO_SHIP: 0, ON_HOLD: 0, SENT: 0, DONE: 0, [group]: 1 },
      outcome,
    });
    assert.match(html, /Partially refunded/);
    assert.equal(html.includes("Open the order to check for holds."), remind);
    assert.doesNotMatch(html, /buying or using a label/);
  }
});

test("Sales shows a pending amount only when that receipt accounts for the amount shown", async () => {
  // The order has a $3 pending refund. A later $8.50 success or charge snapshot
  // cannot establish that the entire $11.50 is processing.
  for (const [status, amountCents, saved, show] of [
    ["succeeded", 850, 1150, false], ["refunded", 1150, 1150, false],
    ["pending", 300, 1150, false], ["pending", 300, 300, true],
  ]) {
    const { html } = await renderTabbedSales({
      tab: "hold", rows: [orderRow({ listGroup: "ON_HOLD", shippingAmountCents: 150, sellerRefundAmountCents: saved })],
      counts: { ALL: 1, TO_SHIP: 0, ON_HOLD: 1, SENT: 0, DONE: 0 },
      outcome: { evidence: "PENDING", observedSavedCents: saved, currency: "usd", status, amountCents },
    });
    const text = html.split("</nav>")[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(text, /On hold/);
    assert.match(text, /\$11\.50/);
    assert.doesNotMatch(text, /Refund issued|Fully refunded|Ship by|Late:/);
    if (show) assert.match(text, /Refund processing \$3\.00/);
    else assert.doesNotMatch(text, /Refund (processing|status unconfirmed) \$/);
  }
});

async function salesExport(rows, { direction, legacy = false, outcomes = new Map(), tab = "to-ship" } = {}) {
  const state = {
    userId: "clerk-1", sessionId: "session", viewer: { id: "user-1" }, shop: "seller-1",
    rows, calls: [], outcomes, refunds: [], active: true,
  };
  const read = async input => {
    state.calls.push(input);
    if (state.error) throw new Error("read failed");
    return { rows: state.rows.slice(0, input.limit) };
  };
  const page = loadWithStubs("src/app/dashboard/sales/page.tsx", {
    ...common,
    "@clerk/nextjs/server": { auth: async () => ({ userId: state.userId, sessionId: state.sessionId }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => state.viewer, userClerkGate: async () => state.viewer },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => state.shop && ({ sellerProfileId: state.shop, chargesEnabled: true }) },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: async () => state.active && ({ onboardingComplete: true }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: !state.limited }) },
    "@/lib/orderParticipantReadAuthority": {
      countSellerOrders: async () => rows.length,
      readSellerOrderGroupCounts: async () => {
        if (legacy) throw Object.assign(new Error("missing"), { code: "42883" });
        return { ALL: 76, TO_SHIP: tab === "hold" ? 75 : 76, ON_HOLD: tab === "hold" ? 1 : 0, SENT: 0, DONE: 0 };
      },
      readSellerOrderGroupPage: read, readSellerOrderSummaryPage: read,
    },
    "@/lib/orderPaymentEventReadAuthority": { sellerRefundOutcomes: async (actor, ids) => {
      assert.equal(actor, "user-1"); state.refunds.push(ids); return state.outcomes;
    } },
    "@/lib/orderHistoryCursor": history,
    "@/components/SalesCsvButton": { __esModule: true, default: props => { state.button = props; return null; } },
    "@/components/OrderIdLookup": { __esModule: true, default: () => "separate-ID-lookup" },
  });
  const cursor = direction && history.buildOrderHistoryCursor({
    direction, page: 2, boundary: history.orderListCursorFromRow(orderRow({ id: "boundary_26" })),
  });
  const content = page.default({ searchParams: Promise.resolve({ tab, cursor }) }).props.children;
  state.html = renderToStaticMarkup(await content.type(content.props));
  return state;
}

test("Sales CSV includes only the 25 visible filtered sales in display order", async () => {
  for (const direction of ["older", "newer"]) {
    const rows = Array.from({ length: 26 }, (_, i) => orderRow({ id: "order_number_" + i }));
    const s = await salesExport(rows, { direction });
    assert.ok(s.button, "Sales should offer this-page CSV");
    const { tab, page, count, downloadAction } = s.button;
    assert.deepEqual([tab, page, count], ["To ship", 2, 25]);
    const result = await downloadAction("other-shop");
    assert.deepEqual(result, { state: "ready", csv: [
      "Order reference,Placed (UTC),Payment status",
      ...rows.slice(0,25).map(r => "#" + r.id + ",2026-12-01T12:00:00.000Z,Paid"), "",
    ].join("\r\n") });
    assert.equal(s.calls.length, 2);
    assert.equal(s.calls[1].actorUserId, "user-1");
    assert.equal(s.calls[1].group, "TO_SHIP");
    assert.equal(s.calls[1].direction, direction);
    assert.equal(s.calls[1].limit, direction === "older" ? 26 : 25);
    assert.deepEqual(s.calls[1], s.calls[0]);
    const ids = rows.slice(0,25).map(x => x.id);
    assert.deepEqual(s.refunds, [ids, ids]);
  }
});

test("Sales CSV uses the fallback list and exact card payment labels, with no editable text or amounts", async () => {
  const rows = [
    orderRow({ id: "-legacy", buyerName: "=BUYER()", sellerNotes: "+NOTE", giftNote: "gift" }),
    orderRow({ id: "01234567890123456789", paidAt: null }),
    orderRow({ id: "partial", sellerRefundAmountCents: 300 }),
    orderRow({ id: "full", sellerRefundAmountCents: 1200 }),
  ];
  const s = await salesExport(rows, { legacy: true });
  assert.equal(s.button.tab, "All");
  const result = await s.button.downloadAction();
  assert.equal(result.state, "ready");
  assert.deepEqual(result.csv.split("\r\n").slice(1, -1), [
    "#-legacy,2026-12-01T12:00:00.000Z,Paid",
    "#01234567890123456789,2026-12-01T12:00:00.000Z,Unpaid",
    "#partial,2026-12-01T12:00:00.000Z,Partially refunded",
    "#full,2026-12-01T12:00:00.000Z,Fully refunded",
  ]);
  assert.equal(s.calls[1].group, undefined);
  assert.match(s.html, /Partially refunded/);
  assert.match(s.html, /Fully refunded/);
});

test("Sales CSV omits the control on empty, duplicate, or unsafe rows while keeping ID lookup", async () => {
  const invalid = ["=bad", "+cmd", "@cmd", "x\n123", "a,b", "a\"b", "a\t", "x".repeat(192)];
  for (const rows of [[], [orderRow(), orderRow()], ...invalid.map(id => [orderRow(), orderRow({ id })])]) {
    const s = await salesExport(rows, { legacy: rows.length > 0 });
    assert.equal(s.button, undefined);
    assert.match(s.html, /separate-ID-lookup/);
  }
});

test("Sales CSV rejects stale or unavailable identities and limits before another list read", async () => {
  const s = await salesExport([orderRow()]);
  for (const change of [
    { sessionId: null }, { userId: null }, { viewer: null }, { viewer: { id: "other" } },
    { viewer: { id: "user-1", banned: true } }, { viewer: { id: "user-1", deletedAt: new Date() } },
    { shop: "other" }, { shop: null }, { active: false }, { limited: true },
  ]) {
    const previous = { ...s };
    Object.assign(s, change);
    assert.deepEqual(await s.button.downloadAction(), { state: change.limited ? "limited" : "expired" });
    assert.equal(s.calls.length, 1);
    Object.assign(s, previous);
  }
});

test("Sales CSV refuses replacement, reorder, date or payment drift, and allows a clean retry", async () => {
  const rows = [orderRow(), orderRow({ id: "second" })];
  const s = await salesExport(rows);
  for (const next of [[], [rows[0]], [orderRow({ id: "third" }), rows[1]], [...rows].reverse(),
    [orderRow({ createdAt: new Date(0) }), rows[1]]]) {
    s.rows = next;
    assert.deepEqual(await s.button.downloadAction(), { state: "changed" });
  }
  s.rows = rows;
  s.outcomes.set(rows[0].id, { currency: "usd", status: "pending", amountCents: 1200,
    evidence: "PENDING", observedSavedCents: null });
  assert.deepEqual(await s.button.downloadAction(), { state: "changed" });
  s.outcomes.clear();
  s.error = true;
  assert.deepEqual(await s.button.downloadAction(), { state: "error" });
  s.error = false;
  assert.equal((await s.button.downloadAction()).state, "ready");
});

test("Sales CSV and the card agree before a refund has any payment events", async () => {
  const { orderPaymentRefundOutcomesFromRows } = await import("../src/lib/orderPaymentEventReadState.ts");
  const row = orderRow({ listGroup: "ON_HOLD" });
  const outcomes = orderPaymentRefundOutcomesFromRows([{
    order_id: row.id, currency: "usd", evidence_state: "REVIEW",
    amount_cents: null, observed_saved_cents: null, status: null, created_at_epoch_millis: null,
  }]);
  const s = await salesExport([row], { tab: "hold", outcomes });
  const card = s.html.split("</nav>").at(-1);
  assert.match(card, /Refund needs review/);
  assert.match(card, />On hold<\/span>/);
  assert.doesNotMatch(card, />Paid<|>To ship<|Ship by|Late:|Refund issued/);
  assert.equal(s.button.tab, "On hold");
  const file = await s.button.downloadAction();
  assert.equal(file.state, "ready");
  assert.deepEqual(file.csv.split("\r\n").slice(1), [
    "#" + row.id + "," + row.createdAt.toISOString() + ",Refund needs review", "",
  ]);
  assert.deepEqual(s.calls.map(q => q.group), ["ON_HOLD", "ON_HOLD"]);
  s.outcomes.clear();
  assert.deepEqual(await s.button.downloadAction(), { state: "changed" });
});

test("Sales keeps a new refund hold visible without stale group counts or a To ship export", async () => {
  const row = orderRow();
  const outcome = {
    currency: "usd", evidence: "REVIEW", observedSavedCents: null, status: null, amountCents: null,
  };
  const counts = { ALL: 1, TO_SHIP: 1, ON_HOLD: 0, SENT: 0, DONE: 0 };
  // The claim can appear between counts and the All page, or between the page and outcomes.
  for (const [tab, listGroup] of [["all", "ON_HOLD"], ["all", "TO_SHIP"], ["to-ship", "TO_SHIP"]]) {
    const { html } = await renderTabbedSales({ tab, rows: [{ ...row, listGroup }], counts, outcome });
    assert.match(html, />On hold<\/span>/);
    assert.match(html, /Refund needs review/);
    assert.doesNotMatch(html, /To ship \(1\)|To ship, 1 order|On hold \(0\)|On hold, 0 orders|1 order · Page|Late:|Ship by/);
    assert.match(html, /View orders on hold/);
  }
  const changed = await salesExport([row], { outcomes: new Map([[row.id, outcome]]) });
  assert.equal(changed.button, undefined);
  const fresh = await renderTabbedSales({
    tab: "hold", rows: [{ ...row, listGroup: "ON_HOLD" }], outcome,
    counts: { ...counts, TO_SHIP: 0, ON_HOLD: 1 },
  });
  assert.match(fresh.html, /On hold \(1\)/);
  assert.match(fresh.html, /To ship \(0\)/);
  assert.match(fresh.html, /1 order · Page 1 of 1/);
});

test("Sales does not offer shipping, pickup or a filtered export from a superseded refund group", async () => {
  const success = (evidence, amount) => ({
    currency: "usd", status: "succeeded", amountCents: amount, evidence, observedSavedCents: amount,
  });
  const full = success("FULL", 1200);
  for (const [tab, listGroup, fulfillmentStatus, saved, outcome] of [
    ["hold", "ON_HOLD", "PENDING", null, null],
    ["hold", "ON_HOLD", "READY_FOR_PICKUP", null, null],
    ["hold", "ON_HOLD", "PENDING", 300, success("PARTIAL", 300)],
    ["hold", "ON_HOLD", "PENDING", 1200, full],
    ["hold", "ON_HOLD", "PENDING", null, full],
    ["sent", "SENT", "SHIPPED", 1200, full],
  ]) {
    const row = orderRow({ listGroup, fulfillmentStatus, sellerRefundAmountCents: saved });
    const view = await salesExport([row], { tab, outcomes: outcome ? new Map([[row.id, outcome]]) : new Map() });
    const card = view.html.split("</nav>").at(-1);
    assert.doesNotMatch(card, />To ship<|>Ready for pickup<|Late:|Ship by|Preparation was due|Ready by/);
    assert.equal(view.button, undefined);
    assert.match(card, /href="\/dashboard\/sales"[^>]*>Reload all orders/);
    if (outcome === full && saved === null) {
      assert.match(card, /Refund needs review/);
      assert.doesNotMatch(card, /Fully refunded|Refund issued/);
    }
    if (fulfillmentStatus === "SHIPPED") assert.match(card, />Shipped</);
  }
});

test("Sales preserves shipment and pickup history and keeps stable refund groups exportable", async () => {
  for (const [tab, listGroup, fulfillmentStatus, evidence, label] of [
    ["sent", "SENT", "SHIPPED", "PENDING", "Shipped"],
    ["hold", "ON_HOLD", "READY_FOR_PICKUP", "PENDING", "On hold"],
    ["done", "DONE", "DELIVERED", "PENDING", "Delivered"],
    ["done", "DONE", "PICKED_UP", "FULL", "Picked up"],
    ["done", "DONE", "SHIPPED", "FULL", "Shipped"],
    ["sent", "SENT", "READY_FOR_PICKUP", "PARTIAL", "Ready for pickup"],
  ]) {
    const saved = evidence === "FULL" ? 1200 : 300;
    const row = orderRow({ listGroup, fulfillmentStatus, sellerRefundAmountCents: saved });
    const outcome = { currency: "usd", evidence, observedSavedCents: saved, amountCents: saved,
      status: evidence === "PENDING" ? "pending" : "succeeded" };
    const view = await salesExport([row], { tab, outcomes: new Map([[row.id, outcome]]) });
    assert.ok(view.html.includes(">" + label + "<"), fulfillmentStatus + " " + evidence);
    assert.doesNotMatch(view.html, /Reload all orders/);
    assert.equal((await view.button.downloadAction()).state, "ready");
  }
});

test("Sales CSV totals use original USD amounts and whole order line counts, including refunded orders", async () => {
  const sample = orderRow().items[0];
  const rows = [
    orderRow({ id: "many_012", itemCount: 9, itemsSubtotalCents: 10701, shippingAmountCents: 500, taxAmountCents: 238,
      items: Array.from({ length: 5 }, (_, i) => ({ ...sample, id: "line-" + i, quantity: 2, title: "=not a formula" })) }),
    orderRow({ id: "refunded", sellerRefundAmountCents: 1200 }),
    orderRow({ id: "partial", sellerRefundAmountCents: 211 }),
    orderRow({ id: "cents", itemsSubtotalCents: 5, paidAt: null }),
    orderRow({ id: "large", itemsSubtotalCents: 2147483647 }),
  ];
  const s = await salesExport(rows, { legacy: true });
  assert.equal(s.button.canIncludeSubtotals, true);
  const result = await s.button.downloadAction(true);
  assert.deepEqual(result, { state: "ready", csv: [
    "Order reference,Placed (UTC),Payment status,Order lines,Original item subtotal (USD before refunds)",
    "#many_012,2026-12-01T12:00:00.000Z,Paid,9,107.01",
    "#refunded,2026-12-01T12:00:00.000Z,Fully refunded,1,10.00",
    "#partial,2026-12-01T12:00:00.000Z,Partially refunded,1,10.00",
    "#cents,2026-12-01T12:00:00.000Z,Unpaid,1,0.05",
    "#large,2026-12-01T12:00:00.000Z,Paid,1,21474836.47",
    "",
  ].join("\r\n") });
  assert.doesNotMatch(result.csv, /Walnut|bo@|formula|Oak/);
  const plain = await s.button.downloadAction();
  assert.equal(plain.csv, result.csv.split("\r\n").map(row => row.split(",").slice(0, 3).join(",")).join("\r\n"));
});

test("Sales CSV never labels non-USD or missing values as dollars and retains the standard export", async () => {
  for (const change of [
    { currency: "eur" }, { currency: undefined }, { itemCount: -1 }, { itemCount: 1.1 },
    { itemsSubtotalCents: 0 }, { itemCount: 0, items: [] },
    { itemsSubtotalCents: -1 }, { itemsSubtotalCents: 10.5 },
  ]) {
    const s = await salesExport([orderRow(), orderRow({ id: "other", ...change })], { legacy: true });
    assert.equal(s.button.canIncludeSubtotals, false);
    assert.deepEqual(await s.button.downloadAction(true), { state: "changed" });
    const result = await s.button.downloadAction();
    assert.equal(result.state, "ready");
    assert.equal(result.csv.split("\r\n")[0], "Order reference,Placed (UTC),Payment status");
  }
});

test("Sales CSV subtotals require the original page, authorized maker and current amounts", async () => {
  for (const change of [{ currency: "cad" }, { itemCount: 2 }, { itemsSubtotalCents: 1001 }]) {
    const s = await salesExport([orderRow()]);
    s.rows = [orderRow(change)];
    assert.deepEqual(await s.button.downloadAction(true), { state: "changed" });
  }
  const s = await salesExport([orderRow()]);
  s.shop = "another";
  assert.deepEqual(await s.button.downloadAction(true), { state: "expired" });
  assert.equal(s.calls.length, 1);
  s.shop = "seller-1";
  s.limited = true;
  assert.deepEqual(await s.button.downloadAction(true), { state: "limited" });
  assert.equal(s.calls.length, 1);
});
