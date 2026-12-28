import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as cursor from "../src/lib/caseMessageCursor.ts";
import * as money from "../src/lib/money.ts";
import * as totals from "../src/lib/orderTotals.ts";
import * as payment from "../src/lib/orderPaymentPresentation.ts";

const link = { default: ({ href, children }) => React.createElement("a", { href }, children) };
const nav = loadWithStubs("src/components/CaseMessageHistoryNav.tsx", { "next/link": link });
const messages = Array.from({ length: 101 }, (_, i) => ({
  id: `message-${101 - i}`, body: `Message ${101 - i}.`, createdAt: new Date(1800000000000 - i * 1000),
  authorId: "buyer", authorKind: "BUYER", attachments: [],
}));
const history = loadWithStubs("src/lib/caseMessageHistory.ts", {
  "@/lib/caseMessageCursor": cursor,
  "@/lib/caseMessagePageAuthority": {
    listCaseMessagePage: async ({ cursor, limit }) =>
      messages.filter(row => !cursor || row.createdAt < cursor.createdAt).slice(0, limit),
  },
});

for (const role of ["buyer", "seller"]) {
  test(`${role} can distinguish older Case messages and return to the latest thread`, async () => {
    const order = {
      id: "order", buyerId: "buyer", sellerUserId: "seller", currency: "usd", items: [],
      itemsSubtotalCents: 5000, createdAt: new Date(), paidAt: new Date(),
      sellerRefundState: "NONE", fulfillmentStatus: "PENDING", fulfillmentMethod: "SHIPPING",
    };
    const buyer = role === "buyer";
    const base = buyer ? "/dashboard/orders/order" : "/dashboard/sales/order";
    const page = buyer ? "src/app/dashboard/orders/[id]/page.tsx" : "src/app/dashboard/sales/[orderId]/page.tsx";
    const Page = loadWithStubs(page, {
      "next/link": link,
      "@/components/ListBackLink": { default: () => "Return to filtered orders" },
      "@/lib/metricsState": loadWithStubs("src/lib/metricsState.ts"),
      "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
      "@/lib/userIdentityAccess": {
        userIdByClerkId: async () => ({ id: role }),
        userClerkGate: async () => ({ id: role, role: "USER" }),
      },
      "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: "shop" }) },
      "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: async () => ({}) },
      "@/lib/orderParticipantDetailAuthority": { readBuyerOrderDetail: async () => order, readSellerOrderDetail: async () => order },
      "@/lib/makerFeeAuthority": { sellerMakerFee: async () => null },
      "@/lib/makerBalanceAuthority": { makerBalancePaidByOrder: async () => 0, makerBalanceOwed: async () => ({ owedCents: 0, currency: "usd" }) },
      "@/lib/orderPaymentEventReadAuthority": { buyerRefundOutcomes: async () => new Map(), sellerRefundOutcomes: async () => new Map() },
      "@/lib/caseReadAuthority": { getVisibleCaseByOrderId: async () => ({ id: "case", status: "IN_DISCUSSION" }) },
      "@/lib/caseMessagePreflightAuthority": { getCaseMessagePreflight: async () => ({ status: "IN_DISCUSSION" }) },
      "@/lib/caseMessageHistory": history,
      "@/components/CaseMessageHistoryNav": nav,
      "@/components/CaseThreadActivity": loadWithStubs("src/components/CaseThreadActivity.tsx"),
      "@/components/CaseReplyBox": { default: () => "Write a reply" },
      "@/components/CaseParticipantActions": { default: () => "Case actions" },
      "@/lib/money": money, "@/lib/orderTotals": totals, "@/lib/orderPaymentPresentation": payment,
    }).default;
    const render = async (caseBefore, analyticsRange) => renderToStaticMarkup(await Page({
      params: Promise.resolve({ id: order.id, orderId: order.id }), searchParams: Promise.resolve({ caseBefore, analyticsRange }),
    }));
    const latest = await render();
    assert.match(latest, /Write a reply/);
    assert.match(latest, /Case actions/);
    assert.ok(latest.includes('href="#case-latest-message"'));
    assert.match(latest, /Message 100\..*id="case-latest-message".*Message 101\./);
    let pageHtml = latest;
    for (const start of [2, 1]) {
      const older = /href="([^"]+\?caseBefore=[^"]+)"/.exec(pageHtml)?.[1];
      assert.ok(older?.startsWith(base + "?caseBefore=") && older.endsWith("#case-thread"));
      pageHtml = await render(new URL(older, "https://example.test").searchParams.get("caseBefore"));
      const back = pageHtml.indexOf("Back to latest");
      assert.ok(pageHtml.includes("Viewing older messages"));
      assert.ok(back >= 0 && back < pageHtml.indexOf(`Message ${start}.`));
      assert.ok(pageHtml.includes(`href="${base}#case-thread"`));
      assert.doesNotMatch(pageHtml, /Write a reply|Case actions|case-latest-message/);
    }
    assert.doesNotMatch(pageHtml, /View older messages/);
    if (!buyer) {
      const fromReport = await render(undefined, "yesterday");
      assert.equal(fromReport.match(/href="\/dashboard\/analytics\?range=yesterday"/g)?.length, 2);
      assert.match(fromReport, /Back to analytics/);
      assert.ok(fromReport.includes(base + "?analyticsRange=yesterday&amp;caseBefore="));
      for (const invalid of [undefined, "today&other=1", ["week", "today"]]) {
        const direct = await render(undefined, invalid);
        assert.match(direct, /Return to filtered orders/);
        assert.doesNotMatch(direct, /analyticsRange|Back to analytics/);
      }
    }
  });
}

test("both participant history links target the Case section", () => {
  const html = renderToStaticMarkup(React.createElement(nav.default, {
    baseHref: "/dashboard/orders/order", olderCursor: "cursor", isHistoricalPage: true, anchor: "#case-thread",
  }));
  assert.ok(html.includes('href="/dashboard/orders/order#case-thread"'));
  assert.ok(html.includes('href="/dashboard/orders/order?caseBefore=cursor#case-thread"'));
});

test("staff history keeps its own destinations", () => {
  const html = renderToStaticMarkup(React.createElement(nav.default, {
    baseHref: "/admin/cases/example", olderCursor: "cursor", isHistoricalPage: true,
  }));
  assert.match(html, /href="\/admin\/cases\/example"/);
  assert.match(html, /href="\/admin\/cases\/example\?caseBefore=cursor"/);
});
