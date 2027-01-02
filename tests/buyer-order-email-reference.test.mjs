import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as history from "../src/lib/orderHistoryCursor.ts";
import * as labels from "../src/lib/fulfillmentLabels.ts";
import * as totals from "../src/lib/orderTotals.ts";
import * as payments from "../src/lib/orderPaymentPresentation.ts";

const references = loadWithStubs("src/components/OrderEmailNumber.tsx");

test("a buyer can match an email number on this page without filtering or selecting an order", async () => {
  const ids = ["one_aB17xq94", "two_aB17xq94", ...Array.from({ length: 18 }, (_, i) => "other_" + i), "old_zX17XQ94"];
  const rows = ids.map((id, i) => ({
    id, createdAt: new Date(Date.UTC(2026, 11, 1) - i * 1000), paidAt: new Date("2026-11-30"),
    items: [], itemCount: 0, itemsSubtotalCents: 1000, currency: "usd",
    fulfillmentStatus: ["PENDING", "SHIPPED", "DELIVERED", "SHIPPED", "READY_FOR_PICKUP"][i] ?? "DELIVERED",
    labelTrackingNumber: i === 3 ? "1Z123456" : null,
    labelCarrier: i === 3 ? "UPS" : null,
  }));
  let reads = 0, displayed;
  const { default: Page } = loadWithStubs("src/app/account/orders/page.tsx", {
    "next/link": { default: ({ id, href, children }) => React.createElement("a", { id, href }, children) },
    "@/components/OrderIdLookup": { default: ({ pageNumbers }) => { displayed = pageNumbers; return null; } },
    "@/components/OrderEmailNumber": references,
    "@/lib/orderNumber": loadWithStubs("src/lib/orderNumber.ts"),
    "@/lib/pageAuth": { ensureUserForPage: async () => ({ id: "buyer" }) },
    "@/lib/orderHistoryCursor": history,
    "@/lib/orderPaymentPresentation": payments,
    "@/lib/orderTotals": totals,
    "@/lib/fulfillmentLabels": labels,
    "@/lib/orderPaymentEventReadAuthority": { buyerRefundOutcomes: async () => new Map() },
    "@/lib/orderParticipantReadAuthority": {
      countBuyerOrders: async () => rows.length,
      readBuyerOrderSummaryPage: async ({ actorUserId, cursor, limit }) => {
        ++reads;
        assert.equal(actorUserId, "buyer");
        assert.equal(limit, cursor ? 21 : 20);
        return { rows: rows.filter(row => !cursor || row.createdAt < cursor.createdAtEpochMillis).slice(0, limit) };
      },
    },
  });
  const render = async cursor => renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ cursor }) }));
  const first = await render();
  assert.deepEqual(displayed, ids.slice(0, 20).map(id => id.slice(-8)));
  for (const [i, id] of ids.slice(0, 20).entries()) {
    assert.ok(first.includes(`id="listed-order-${i + 1}" href="/dashboard/orders/${id}"`));
  }
  assert.equal(first.match(/#17XQ94/g)?.length, 2);
  assert.equal(first.match(/#AB17XQ94/g)?.length, 2);
  assert.match(first, /<details[^>]*><summary[^>]*>[^<]*on this page<\/summary>/);
  assert.match(first, /numbers can repeat/i);
  assert.match(first, /older emails/i);
  assert.doesNotMatch(first, /#aB17xq94/);
  assert.doesNotMatch(first, /<form|<input|<details[^>]+\bopen\b|old_zX17XQ94/);
  assert.match(first, /Preparing/);
  // A summary without label tracking can still have maker-entered tracking in details.
  for (const [index, check] of [false, true, true, false, false].entries()) {
    const link = 'href="/dashboard/orders/' + ids[index] + '">';
    const expected = check ? "View details and check for tracking" : "View details";
    assert.ok(first.includes(link + expected + "</a>"), ids[index]);
  }
  assert.match(first, /UPS · 1Z123456/);
  assert.deepEqual([...new Set([...first.matchAll(/href="\/dashboard\/orders\/([^"]+)"/g)].map(m => m[1]))], ids.slice(0, 20));
  const next = first.match(/href="\/account\/orders\?cursor=([^"]+)">Next/);
  assert.ok(next);
  const older = await render(next[1]);
  assert.deepEqual(displayed, ["zX17XQ94"]);
  assert.ok(older.includes('id="listed-order-1" href="/dashboard/orders/old_zX17XQ94"'));
  assert.equal(older.match(/#17XQ94/g)?.length, 1);
  assert.match(older, /href="\/dashboard\/orders\/old_zX17XQ94"/);
  assert.match(older, /href="\/account\/orders">← Previous/);
  assert.doesNotMatch(older, /one_aB17xq94|two_aB17xq94/);
  rows.length = 0;
  assert.doesNotMatch(await render(), /<details|#17XQ94/);
  assert.equal(reads, 3);
});

test("Dashboard and Sales match the same email numbers without changing their destinations or grouping", async () => {
  const ids = ["one_aB17xq94", "two_aB17xq94", "old_zX17XQ94"];
  const rows = ids.map((id, i) => ({
    id, createdAt: new Date(Date.UTC(2026, 11, 1) - i * 1000), paidAt: new Date("2026-11-30"),
    items: [], itemCount: 0, itemsSubtotalCents: 1000, currency: "usd",
    fulfillmentStatus: "PENDING", listGroup: "TO_SHIP", sellerNotesPresent: i > 0,
    buyerName: "Bo", buyerEmail: "private@example.test",
  }));
  let displayed;
  const modules = {
    "next/link": { default: ({ id, href, children }) => React.createElement("a", { id, href }, children) },
    "@/components/OrderIdLookup": { default: ({ pageNumbers }) => { displayed = pageNumbers; return null; } },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "signed-in" }) },
    "@/components/OrderEmailNumber": references,
    "@/lib/orderNumber": loadWithStubs("src/lib/orderNumber.ts"),
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "viewer" }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: "shop", chargesEnabled: true }) },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: async () => ({ onboardingComplete: true }) },
    "@/lib/orderHistoryCursor": history,
    "@/lib/orderPaymentPresentation": payments,
    "@/lib/orderTotals": totals,
    "@/lib/money": await import("../src/lib/money.ts"),
    "@/lib/sellerFacingUser": await import("../src/lib/sellerFacingUser.ts"),
    "@/lib/fulfillmentLabels": labels,
    "@/lib/orderPaymentEventReadAuthority": { buyerRefundOutcomes: async () => new Map(), sellerRefundOutcomes: async () => new Map() },
    "@/lib/orderParticipantReadAuthority": {
      countBuyerOrders: async () => rows.length,
      readBuyerOrderSummaryPage: async ({ actorUserId }) => {
        assert.equal(actorUserId, "viewer");
        return { rows };
      },
      readSellerOrderGroupCounts: async () => ({ ALL: rows.length, TO_SHIP: rows.length, ON_HOLD: 0, SENT: 0, DONE: 0 }),
      readSellerOrderGroupPage: async ({ actorUserId, group }) => {
        assert.equal(actorUserId, "viewer");
        assert.equal(group, "TO_SHIP");
        return { rows };
      },
    },
  };
  for (const path of ["orders", "sales"]) {
    const Page = loadWithStubs(`src/app/dashboard/${path}/page.tsx`, modules).default;
    const content = Page({ searchParams: Promise.resolve({ tab: "to-ship" }) }).props.children;
    displayed = undefined;
    const html = renderToStaticMarkup(await content.type(content.props));
    assert.deepEqual(displayed, ids.map(id => id.slice(-8)));
    for (const [i, id] of ids.entries()) {
      assert.ok(html.includes(`id="listed-order-${i + 1}" href="/dashboard/${path}/${id}"`));
    }
    assert.match(html, /numbers can repeat/i);
    assert.match(html, /peer-open:\[&amp;_\[data-email-reference\]\]:block/);
    assert.equal(html.match(/#17XQ94/g)?.length, 3);
    assert.equal(html.match(/#AB17XQ94/g)?.length, 2);
    assert.equal(html.match(/#ZX17XQ94/g)?.length, 1);
    assert.doesNotMatch(html, /private@example\.test|<form|<input/);
    for (const id of ids) assert.ok(html.includes(`href="/dashboard/${path}/${id}"`));
  }
});
