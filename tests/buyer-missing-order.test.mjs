import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as history from "../src/lib/orderHistoryCursor.ts";
import * as totals from "../src/lib/orderTotals.ts";
import * as payments from "../src/lib/orderPaymentPresentation.ts";

test("empty purchase history offers help for a missing order without claiming a payment", async () => {
  let rows = [];
  const { default: Orders } = loadWithStubs("src/app/account/orders/page.tsx", {
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "@/lib/pageAuth": { ensureUserForPage: async () => ({ id: "buyer" }) },
    "@/lib/orderHistoryCursor": history,
    "@/lib/orderPaymentPresentation": payments,
    "@/lib/orderTotals": totals,
    "@/lib/orderPaymentEventReadAuthority": { buyerRefundOutcomes: async () => new Map() },
    "@/lib/orderParticipantReadAuthority": {
      countBuyerOrders: async () => rows.length,
      readBuyerOrderSummaryPage: async () => ({ rows }),
    },
  });
  const render = async () => renderToStaticMarkup(await Orders({ searchParams: Promise.resolve({}) }));
  const empty = await render();
  assert.match(empty, /No orders yet/);
  assert.match(empty, /If you see a charge, please don’t pay again/);
  assert.match(empty, /href="\/support">Get help with a missing order<\/a>/);
  assert.match(empty, /href="\/browse">Browse pieces/);
  assert.doesNotMatch(empty, /Payment received|Payment confirmed|\/dashboard\/orders\//);

  rows = [{
    id: "placed", createdAt: new Date("2026-12-01T10:00:00Z"), items: [], itemCount: 0,
    itemsSubtotalCents: 1000, currency: "usd", fulfillmentStatus: "PENDING",
  }];
  const arrived = await render();
  assert.match(arrived, /href="\/dashboard\/orders\/placed"/);
  assert.doesNotMatch(arrived, /No orders yet|don’t pay again|Get help with a missing order/);
});

test("Dashboard purchase history keeps missing-order help through sign-in until a purchase appears", async () => {
  let userId = null;
  let rows = [];
  const readers = [];
  const redirect = (target) => { throw new Error(target); };
  const { default: Orders } = loadWithStubs("src/app/dashboard/orders/page.tsx", {
    "next/link": { default: ({ href, children, prefetch }) => {
      if (href === "/support") assert.equal(prefetch, false);
      return React.createElement("a", { href }, children);
    } },
    "next/navigation": { redirect },
    "@clerk/nextjs/server": { auth: async () => ({ userId }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "buyer" }) },
    "@/components/WorkspacePageHeader": loadWithStubs("src/components/WorkspacePageHeader.tsx"),
    "@/lib/orderPaymentPresentation": payments,
    "@/lib/orderTotals": totals,
    "@/lib/orderPaymentEventReadAuthority": { buyerRefundOutcomes: async () => new Map() },
    "@/lib/orderParticipantReadAuthority": {
      countBuyerOrders: async () => rows.length,
      readBuyerOrderSummaryPage: async ({ actorUserId }) => {
        readers.push(actorUserId);
        return { rows };
      },
    },
  });
  const render = async () => renderToStaticMarkup(await Orders().props.children.type());
  await assert.rejects(render, { message: "/sign-in?redirect_url=/dashboard/orders" });
  assert.deepEqual(readers, []);

  userId = "signed-in";
  const empty = await render();
  assert.match(empty, /No orders yet/);
  assert.match(empty, /If you see a charge, please don’t pay again/);
  assert.match(empty, /href="\/support">Get help with a missing order<\/a>/);
  assert.match(empty, /href="\/browse">Continue shopping<\/a>/);
  assert.doesNotMatch(empty, /Payment received|Payment confirmed|\/dashboard\/orders\//);

  rows = [{
    id: "placed", createdAt: new Date("2026-12-01T10:00:00Z"), items: [], itemCount: 0,
    itemsSubtotalCents: 1000, currency: "usd", fulfillmentStatus: "PENDING",
  }];
  const arrived = await render();
  assert.match(arrived, /href="\/dashboard\/orders\/placed"/);
  assert.doesNotMatch(arrived, /No orders yet|don’t pay again|Get help with a missing order/);
  assert.deepEqual(readers, ["buyer", "buyer"]);
});
