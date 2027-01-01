import { caseThreadActivity } from "./helpers/case-thread-activity.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as cursor from "../src/lib/caseMessageCursor.ts";
import * as caseLabels from "../src/lib/caseLabels.ts";
import * as navigation from "../src/lib/staffReviewNavigation.ts";
import * as money from "../src/lib/money.ts";
import * as queryParams from "../src/lib/queryParams.ts";
import * as refundRoute from "../src/lib/refundRouteState.ts";
import * as totals from "../src/lib/orderTotals.ts";

const link = {
  default: ({ href, target, rel, prefetch, children }) =>
    React.createElement("a", { href, target, rel, "data-prefetch": prefetch === false ? "off" : undefined }, children),
};
const history = loadWithStubs("src/components/CaseMessageHistoryNav.tsx", { "next/link": link });
const createdAt = new Date("2026-12-02T12:00:00Z");
const order = {
  id: "order:1", createdAt, paidAt: createdAt, buyerId: "buyer", sellerUserId: "seller",
  items: [], itemCount: 0, chargedTotalCents: 1200, currency: "usd", fulfillmentStatus: "PENDING",
  sellerRefundState: "NONE", refundClaimState: null, processingDeadline: null,
  pickupReadyAt: null, pickedUpAt: null, estimatedDeliveryDate: null, shippedAt: null, deliveredAt: null,
};
const record = {
  id: "case:1", createdAt, orderId: order.id, buyerId: "buyer", sellerId: "seller",
  status: "IN_DISCUSSION", reason: "OTHER", messageCount: 52,
};

async function render(page, search, { visibleCase = record, detailOrder = order, staff = { id: "staff" }, thread } = {}) {
  let panel;
  const Page = loadWithStubs("src/app/admin/" + page + "/page.tsx", {
    "next/link": link,
    "@/lib/caseLabels": caseLabels,
    "@/lib/staffReviewNavigation": navigation,
    "@/lib/queryParams": queryParams,
    "@/lib/money": money,
    "@/lib/orderTotals": totals,
    "@/lib/refundRouteState": refundRoute,
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => staff },
    "@/components/AdminPinGate": { default: () => "PIN required" },
    "@/lib/caseStaffQueueAuthority": { getStaffCaseQueue: async () => ({
      cases: [record], totalCount: 26, safePage: 2,
    }) },
    "@/lib/orderStaffReadAuthority": {
      readStaffOrderPage: async () => ({ orders: [order], totalCount: 51, safePage: 3 }),
      readStaffOrderDetail: async () => detailOrder,
    },
    "@/lib/orderPaymentEventReadAuthority": { staffOrderPaymentTimeline: async () => [] },
    "@/lib/caseReadAuthority": {
      getVisibleCaseById: async () => visibleCase,
      getVisibleCaseByOrderId: async () => visibleCase,
    },
    "@/lib/caseMessageHistory": thread ?? { findCaseMessageHistoryPage: async (_actor, _id, before) => ({
      olderCursor: before ? null : "older+messages", messages: [], isHistoricalPage: !!before,
    }) },
    "@/components/CaseMessageHistoryNav": history,
    "@/components/CaseReplyBox": { default: ({ threadHref }) => React.createElement("a", { href: threadHref }, "Reply") },
    "@/components/CaseThreadActivity": loadWithStubs("src/components/CaseThreadActivity.tsx"),
    "@/components/CaseResolutionPanel": { default: props => { panel = props; return null; } },
  }).default;
  const html = renderToStaticMarkup(await Page({
    params: Promise.resolve({ id: page.startsWith("cases") ? record.id : order.id }),
    searchParams: Promise.resolve(search),
  }));
  const links = [...html.matchAll(/href="([^"]+)"/gu)].map(match => match[1].replaceAll("&amp;", "&"));
  return { links, panel, html };
}

test("Cases carry the displayed page and filter through the thread, history and order", async () => {
  const { links } = await render("cases", { page: "6", status: "IN_DISCUSSION" });
  const query = "?casePage=2&status=IN_DISCUSSION";
  const detail = "/admin/cases/case%3A1" + query;
  assert.ok(links.includes(detail));
  const origin = { casePage: "2", status: "IN_DISCUSSION" };
  const current = await render("cases/[id]", origin);
  const back = "/admin/cases?page=2&status=IN_DISCUSSION";
  assert.ok(current.links.includes(back));
  assert.ok(current.links.includes(detail));
  assert.ok(current.links.includes(detail + "&caseBefore=older%2Bmessages#case-thread"));
  assert.equal(current.panel.queueHref, back);
  const older = await render("cases/[id]", { ...origin, caseBefore: "older+messages" });
  assert.ok(older.links.includes(back));
  assert.ok(older.links.includes(detail + "#case-thread"));
  assert.equal(older.panel, undefined);
  assert.doesNotMatch(older.html, /Reply as Grainline Staff/);
  assert.ok(older.links.includes("/admin/orders/order%3A1" + query));
  const related = await render("orders/[id]", origin);
  assert.ok(related.links.includes(back));
  assert.ok(related.links.includes(detail));
});

for (const [list, key] of [["flagged", "flaggedPage"], ["orders", "orderPage"]]) {
  test(list + " keeps the safe page across order and Case links", async () => {
    const { links } = await render(list, { page: "900" });
    const query = "?" + key + "=3";
    assert.ok(links.includes("/admin/orders/order%3A1" + query));
    const origin = { [key]: "3", status: "OPEN", caseBefore: "unrelated" };
    const back = "/admin/" + list + "?page=3";
    const related = await render("orders/[id]", origin);
    assert.ok(related.links.includes(back));
    assert.ok(related.links.includes("/admin/cases/case%3A1" + query));
    const detail = await render("cases/[id]", { [key]: "3" });
    assert.ok(detail.links.includes(back));
    assert.equal(detail.panel.queueHref, back);
  });
}

test("only current staff queues, bounded pages and known Case statuses survive", async () => {
  const plain = await render("cases/[id]", {
    casePage: ["2", "4"], labelPage: "3", refundPage: "1", returnUrl: "//example.test",
  });
  assert.ok(plain.links.includes("/admin/cases"));
  assert.doesNotMatch(plain.html, /labelPage|casePage|refundPage|example\.test/);
  const bounded = await render("cases/[id]", { casePage: "99999", status: "constructor" });
  assert.ok(bounded.links.includes("/admin/cases?page=1000"));
  assert.doesNotMatch(bounded.html, /status=constructor/);
  const first = await render("orders/[id]", { orderPage: "1" }, { visibleCase: null });
  assert.deepEqual(first.links, ["/admin/orders?page=1"]);
  assert.equal((await render("orders/[id]", { flaggedPage: "1" }, { staff: null })).html, "PIN required");
});

test("successful resolution returns to the Case filter and a refused request stays put", async t => {
  const { panel } = await render("cases/[id]", { casePage: "2", status: "IN_DISCUSSION" });
  const visits = [];
  const Panel = loadWithStubs("src/components/CaseResolutionPanel.tsx", {
    "@/components/CaseThreadActivity": caseThreadActivity(),
    "next/navigation": { useRouter: () => ({ push: href => visits.push(href) }) },
    react: { useState: value => [value, () => {}] },
  }).default;
  const original = globalThis.window;
  globalThis.window = { confirm: () => true };
  t.after(() => { if (original === undefined) delete globalThis.window; else globalThis.window = original; });
  assert.equal(panel.orderId, order.id);
  let result = Response.json({ error: "Denied" }, { status: 403 });
  t.mock.method(globalThis, "fetch", async () => result);
  const dismiss = Panel(panel).props.children[0].props.children.find(button =>
    String(button.props.children).startsWith("Dismiss"));
  await dismiss.props.onClick();
  assert.deepEqual(visits, []);
  result = Response.json({ ok: true, caseId: record.id, orderId: order.id, resolution: "DISMISSED" });
  await dismiss.props.onClick();
  assert.deepEqual(visits, ["/admin/cases?page=2&status=IN_DISCUSSION"]);
});

test("staff can tell an older page from the latest reply without losing their queue", async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({
    id: "message-" + (101 - i), body: "Reply " + (101 - i) + ".", createdAt: new Date(createdAt.getTime() - i * 1000),
    authorId: "buyer", authorKind: "BUYER", attachments: [],
  }));
  const thread = loadWithStubs("src/lib/caseMessageHistory.ts", {
    "@/lib/caseMessageCursor": cursor,
    "@/lib/caseMessagePageAuthority": {
      listCaseMessagePage: async ({ cursor: before, limit }) =>
        rows.filter(row => !before || row.createdAt < before.createdAt).slice(0, limit),
    },
  });
  const origin = { flaggedPage: "4" };
  let page = await render("cases/[id]", origin, { thread });
  const base = "/admin/cases/case%3A1?flaggedPage=4";
  assert.match(page.html, /id="case-thread"/);
  assert.ok(page.links.includes("#case-latest-message"));
  assert.match(page.html, /Reply 100\..*id="case-latest-message".*Reply 101\./);
  assert.equal(page.panel.queueHref, "/admin/flagged?page=4");
  for (const start of [2, 1]) {
    const older = page.links.find(href => href.includes("caseBefore="));
    assert.ok(older?.startsWith(base + "&caseBefore=") && older.endsWith("#case-thread"));
    const caseBefore = new URL(older, "https://example.test").searchParams.get("caseBefore");
    page = await render("cases/[id]", { ...origin, caseBefore }, { thread });
    assert.match(page.html, /Viewing older messages.*Back to latest/);
    assert.ok(page.html.indexOf("Back to latest") < page.html.indexOf("Reply " + start + "."));
    assert.equal(page.links.filter(href => href === base + "#case-thread").length, 2);
    assert.ok(page.links.includes("/admin/flagged?page=4"));
    assert.doesNotMatch(page.html, /Reply as Grainline Staff|case-latest-message/);
    assert.equal(page.panel, undefined);
  }
  assert.doesNotMatch(page.html, /View older messages/);
});

for (const fulfillmentStatus of ["SHIPPED", "DELIVERED"]) {
  test("staff see purchased shipping label guidance beside Case resolution after " + fulfillmentStatus, async () => {
    const detailOrder = { ...order, labelStatus: "PURCHASED", fulfillmentStatus, shippedAt: createdAt,
      deliveredAt: fulfillmentStatus === "DELIVERED" ? createdAt : null };
    const origin = { casePage: "2", status: "IN_DISCUSSION" };
    const current = await render("cases/[id]", origin, { detailOrder });
    const resolution = current.html.split("Resolve Case").at(-1);
    assert.match(resolution, /purchased shipping label/);
    assert.match(resolution, /href="\/admin\/orders\/order%3A1\?casePage=2&amp;status=IN_DISCUSSION" target="_blank" rel="noopener noreferrer" data-prefetch="off">/);
    assert.match(resolution, /Review the order for refund status and label records \(opens in a new tab\)<\/a>/);
    assert.doesNotMatch(resolution, /Check the order for refund status|carrier void or external reconciliation/);
    const ordinary = await render("cases/[id]", origin, { detailOrder: { ...detailOrder, labelStatus: null } });
    assert.match(ordinary.html, /Check the order for refund status/);
    assert.deepEqual(current.panel, ordinary.panel);
  });
}

test("purchased postage guidance is only for the current staff decision", async () => {
  const purchased = { ...order, labelStatus: "PURCHASED" };
  for (const [query, options] of [
    [{}, { staff: null }], [{ caseBefore: "older" }, {}],
    [{}, { visibleCase: { ...record, status: "RESOLVED" } }],
    ...[null, "EXPIRED", "VOIDED"].map(labelStatus => [{}, { detailOrder: { ...order, labelStatus } }]),
  ]) {
    const { html } = await render("cases/[id]", query, { detailOrder: purchased, ...options });
    assert.doesNotMatch(html, /purchased shipping label|carrier void or external reconciliation/);
  }
});

for (const [status, sellerRefundId, sellerRefundAmountCents, labelStatus] of [
  ["OPEN", "re_external", 1300, null],
  ["UNDER_REVIEW", "re_prior", 1300, null],
  ["UNDER_REVIEW", "re_partial", 300, "PURCHASED"],
  ["OPEN", "external:evt_reference", null, "VOIDED"],
]) {
  test("staff see an existing refund reference before deciding " + status + " with " + sellerRefundId, async () => {
    const origin = { casePage: "2", status };
    const visibleCase = { ...record, status };
    const original = { ...order, chargedTotalCents: 1300, labelStatus };
    const detailOrder = { ...original, sellerRefundState: "RECORDED", sellerRefundId, sellerRefundAmountCents };
    const current = await render("cases/[id]", origin, { visibleCase, detailOrder });
    const decision = current.html.split("Resolve Case").at(-1);
    assert.match(decision, /A refund reference is already on file\./);
    assert.equal(decision.match(/target="_blank"/g)?.length, 1);
    assert.ok(decision.includes('href="/admin/orders/order%3A1?casePage=2&amp;status=' + status +
      '" target="_blank" rel="noopener noreferrer" data-prefetch="off">'));
    assert.match(decision, labelStatus === "PURCHASED"
      ? /Review the order for refund status and label records \(opens in a new tab\)/
      : /Review refund details on the order \(opens in a new tab\)/);
    assert.equal(decision.includes("purchased shipping label"), labelStatus === "PURCHASED");
    assert.doesNotMatch(decision, /Check the order for refund status|fully refunded|refund issued|refund succeeded/i);
    assert.ok(!current.html.includes(sellerRefundId));
    const prior = await render("cases/[id]", origin, { visibleCase, detailOrder: original });
    assert.deepEqual(current.panel, prior.panel);
    assert.equal(current.panel.caseId, visibleCase.id);
  });
}

test("saved refund guidance stays with the current staff decision and a recorded reference", async () => {
  const paid = { ...order, sellerRefundState: "RECORDED", sellerRefundId: "re_prior" };
  for (const [query, options] of [
    [{}, { staff: null }], [{ caseBefore: "older" }, {}],
    ...["RESOLVED", "CLOSED"].map(status => [{}, { visibleCase: { ...record, status } }]),
    ...["NONE", "PROCESSING", "AMBIGUOUS", "RECORDED"].map(sellerRefundState =>
      [{}, { detailOrder: { ...order, sellerRefundState, sellerRefundId: null } }]),
  ]) {
    const { html } = await render("cases/[id]", query, { detailOrder: paid, ...options });
    assert.doesNotMatch(html, /refund reference is already on file|opens in a new tab|re_prior/);
  }
});

test("a new partial Case request never offers made-to-order purchases as stock", async () => {
  const line = (id, savedListingType, quantity, currentListingType = "IN_STOCK") => ({
    listingId: id, currentListingType, quantity, savedListingType, snapshot: { title: id },
  });
  const items = [
    line("custom", "MADE_TO_ORDER", 1),
    line("tray", "IN_STOCK", 2),
    line("mixed", "IN_STOCK", 2),
    line("tray", "IN_STOCK", 3),
    line("mixed", "MADE_TO_ORDER", 1),
    line("now-custom", "IN_STOCK", 1, "MADE_TO_ORDER"),
  ];
  for (const entry of [items, items.toReversed()]) {
    const detailOrder = { ...order, items: entry };
    const { html, panel } = await render("cases/[id]", {}, { detailOrder });
    assert.equal(panel.canRestoreStock, true);
    assert.deepEqual(panel.restorableItems, [{ listingId: "tray", title: "tray", quantity: 5 }]);
    assert.equal(panel.orderTotalCents, order.chargedTotalCents);
    assert.match(html, /made to order/i);
    assert.match(html, /check inventory with the maker/i);
  }
});

test("a saved refund can still retry its original quantities after a type change", async () => {
  const items = [{ listingId: "cup", quantity: 2, savedListingType: "MADE_TO_ORDER",
    currentListingType: "IN_STOCK", snapshot: { title: "Cup" } }];
  for (const state of [
    { sellerRefundState: "PROCESSING", refundClaimState: "PENDING" },
    { sellerRefundState: "AMBIGUOUS", refundClaimState: "AMBIGUOUS" },
    { sellerRefundState: "RECORDED", sellerRefundId: "re_existing" },
    { sellerRefundState: "NONE", refundClaimState: "PENDING" },
  ]) {
    const detailOrder = { ...order, ...state, items };
    const { panel, html } = await render("cases/[id]", {}, { detailOrder });
    assert.equal(panel.canRestoreStock, true);
    assert.deepEqual(panel.restorableItems, [{ listingId: "cup", title: "Cup", quantity: 2 }]);
    assert.doesNotMatch(html, /made to order/i);
  }
});

test("the partial refund warning stays off fulfilled, historical and closed decisions", async () => {
  const items = [{ listingId: "cup", quantity: 2, savedListingType: "MADE_TO_ORDER",
    currentListingType: "IN_STOCK", snapshot: { title: "Cup" } }];
  for (const fulfillmentStatus of ["DELIVERED", "SHIPPED", "PICKED_UP"]) {
    const detailOrder = { ...order, items, fulfillmentStatus };
    const { panel, html } = await render("cases/[id]", {}, { detailOrder });
    assert.equal(panel.canRestoreStock, false);
    assert.doesNotMatch(html, /made to order/i);
  }
  for (const [params, options] of [
    [{ caseBefore: "older" }, {}],
    [{}, { visibleCase: { ...record, status: "RESOLVED" } }],
    [{}, { staff: null }],
  ]) {
    const { html, panel } = await render("cases/[id]", params, { ...options, detailOrder: { ...order, items } });
    assert.equal(panel, undefined);
    assert.doesNotMatch(html, /made to order/i);
  }
});

test("keep the manual check for older purchases without a saved type", async () => {
  const items = [{ listingId: "cup", quantity: 1, savedListingType: null,
    currentListingType: "IN_STOCK", snapshot: { title: "Cup" } }];
  const { panel, html } = await render("cases/[id]", {}, { detailOrder: { ...order, items } });
  assert.equal(panel.canRestoreStock, true);
  assert.deepEqual(panel.restorableItems, [{ listingId: "cup", title: "Cup", quantity: 1 }]);
  assert.doesNotMatch(html, /made to order/i);
});
