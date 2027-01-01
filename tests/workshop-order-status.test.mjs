import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as delivery from "../src/lib/sellerDeliveryReadiness.ts";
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

async function show(rows, refunds = new Map(), {
  setupRequired = false, fail = false, unreadMessages = 0, openCases = 0, readCases = () => openCases,
  chargesEnabled = true, onboardingComplete = true, draftOnly = false, shop = { allowLocalPickup: true },
} = {}) {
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
      statusCounts: draftOnly ? { DRAFT: 1 } : {}, liveListingCount: draftOnly ? 0 : 1,
      unpublishedCount: draftOnly ? 1 : 0, listingCount: 1, lowStock: [],
    }) },
  });
  const Page = loadWithStubs("src/app/dashboard/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "fixture" }) },
    "next/link": { default: ({ href, children, prefetch }) => {
      if (href === "/dashboard/onboarding") assert.equal(prefetch, false);
      return React.createElement("a", { href }, children);
    } },
    "@/components/DismissibleBanner": loadWithStubs("src/components/DismissibleBanner.tsx"),
    "@/lib/publicPaths": await import("../src/lib/publicPaths.ts"),
    "@/lib/ensureSeller": { ensureSeller: async () => ({
      me: { id: "owner" }, seller: { id: "shop", userId: "owner", displayName: "Maker" },
    }) },
    "@/lib/sellerOwnerPrivateAccess": {
      sellerOwnerPrivateState: async () => ({ onboardingComplete }),
      sellerOwnerProfileEditorState: async () => ({ acceptingNewOrders: true }),
      sellerOwnerShopSettingsState: async () => shop,
    },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerDashboardState: async () => ({
      sellerProfileId: "shop", chargesEnabled, vacationMode: false,
    }) },
    "@/lib/sellerDeliveryReadiness": delivery,
    "@/lib/stripeConnectV2State": { hasSupportedStripeLink: () => true },
    "@/lib/caseSellerAggregateAuthority": { getCaseSellerActiveCount: readCases },
    "@/lib/conversationMessageAuthority": { countActorUnreadMessages: () => unreadMessages },
    "@/lib/fulfillmentLabels": labels, "@/lib/money": money, "@/lib/orderTotals": totals,
    "@/lib/workshopData": data, "@/lib/workshopQueue": workshop,
  }).default;
  const inner = Page({ searchParams: Promise.resolve(setupRequired ? { setup: "required" } : {}) }).props.children;
  const html = renderToStaticMarkup(await inner.type(inner.props));
  assert.deepEqual(count, [{ actorUserId: "owner", limit: 50 }]);
  return { html, recent: html.split('aria-labelledby="workshop-recent-title"')[1], attention: html.split('aria-labelledby="workshop-attention-title"')[1].split("</section>")[0] };
}
const one = (order, outcome, extras) => show([order], new Map(outcome ? [[order.id, outcome]] : []), extras);

test("unread messages stay in Workshop from the attention list", async () => {
  const { attention } = await show([], new Map(), { unreadMessages: 2 });
  assert.match(attention, /href="\/messages\?workspace=workshop"/);
  assert.match(attention, /2 unread messages/);
  assert.doesNotMatch((await show([])).attention, /href="\/messages/);
});

test("Workshop keeps completed handoffs visible with a later full refund", async () => {
  for (const [fulfillmentStatus, label] of [["SHIPPED", "Shipped"], ["DELIVERED", "Delivered"], ["PICKED_UP", "Picked up"]]) {
    const { recent } = await one(row({ fulfillmentStatus, sellerRefundAmountCents: 1200 }), event(1200));
    assert.equal(recent.split(label).length - 1, 2);
    assert.match(recent, /Fully refunded/);
    assert.doesNotMatch(recent, /To ship|On hold/);
  }
});

test("Workshop keeps a full refund with unknown status on hold without calling it pending", async () => {
  const order = row({ sellerRefundAmountCents: 1200 });
  for (const status of [null, "refunded", "requires_action"]) {
    const { recent } = await one(order, event(1200, status));
    assert.match(recent, /On hold/);
    assert.match(recent, /Refund status unconfirmed/);
    assert.doesNotMatch(recent, /Refund processing|Fully refunded|To ship/);
  }
  assert.match((await one(order, event(1200, "pending"))).recent, /Refund processing/);
  assert.match((await one(order, event(1200))).recent, /Fully refunded/);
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

test("Workshop offers the To ship filter alongside all Sales only for a capped queue", async () => {
  const completed = Array.from({ length: 50 }, (_, i) => row({ id: "done-" + i, fulfillmentStatus: "DELIVERED" }));
  const shortcut = 'href="/dashboard/sales?tab=to-ship"';
  const older = await show(completed);
  assert.match(older.attention, /Check your older orders/);
  const mixed = await show([row(), ...completed.slice(1)], new Map(), { openCases: 1 });
  assert.match(mixed.attention, /href="\/dashboard\/sales\/order-one"/);
  for (const { attention } of [older, mixed]) {
    assert.match(attention, /href="\/dashboard\/sales"/);
    assert.equal(attention.split(shortcut).length - 1, 1);
    assert.match(attention, /To ship when available/);
    assert.match(attention, /Check payment and holds before shipping or pickup/);
  }
  assert.ok(!(await show(completed.slice(1))).html.includes(shortcut));
  assert.ok(!(await one(row())).html.includes(shortcut));
  assert.ok(!(await show([], new Map(), { fail: true })).html.includes(shortcut));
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

test("Workshop keeps the seller's pending orders distinct from possible Case holds", async () => {
  // Only the shop-wide count reaches the page. It cannot distinguish a
  // chargeback on a pending order from a Case on an older, delivered order.
  const cases = [
    { shop: "shop", order: "held", status: "UNDER_REVIEW" },
    { shop: "shop", order: "sent", status: "IN_DISCUSSION" },
    { shop: "shop", order: "older", status: "OPEN" },
    { shop: "another", order: "elsewhere", status: "OPEN" },
  ];
  const orders = [row({ id: "plain" }), row({ id: "held", shippingTitle: "Local Pickup" }),
    row({ id: "sent", fulfillmentStatus: "DELIVERED" })];
  const lookups = [];
  const { attention, recent } = await show(orders, new Map(), {
    readCases: shop => {
      lookups.push(shop);
      return cases.filter(c => c.shop === shop).length;
    },
  });
  assert.deepEqual(lookups, ["shop"]);
  assert.match(attention, /3 open cases/);
  assert.match(attention, /href="\/dashboard\/sales"[^>]*>[\s\S]*search Orders by its number/);
  assert.doesNotMatch(attention, /#case-status|Reply deadline:/);
  assert.match(attention, /2 pending orders/);
  assert.match(attention, /Check for holds before shipping or pickup/);
  assert.doesNotMatch(attention, /to fulfill|elsewhere|All caught up/);
  for (const id of ["plain", "held"]) assert.ok(attention.includes('href="/dashboard/sales/' + id + '"'));
  assert.equal(recent.split(">Pending<").length - 1, 4);
  assert.match(recent, /Delivered/);
  assert.doesNotMatch(recent, /To ship|To get ready|On hold/);
});

test("Workshop keeps order links and payment evidence when the Case count fails", async () => {
  const result = await one(row(), event(200), {
    readCases: () => { throw new Error("Case count unavailable"); },
  });
  assert.match(result.attention, /Some updates couldn/);
  assert.match(result.attention, /1 pending order/);
  assert.match(result.attention, /href="\/dashboard\/sales\/order-one"/);
  assert.doesNotMatch(result.attention, /All caught up|to fulfill|open case/);
  assert.match(result.recent, /Partially refunded/);
  assert.doesNotMatch(result.recent, /To ship|On hold/);
});

test("Workshop keeps the newest-50 warning and real holds separate from open Cases", async () => {
  const orders = Array.from({ length: 50 }, (_, i) => row({ id: "n-" + i }));
  const refunds = new Map([["n-0", event(1200, "pending")], ["n-1", event(1200)]]);
  const { attention, recent } = await show(orders, refunds, { openCases: 1 });
  assert.match(attention, /48\+ pending orders/);
  assert.match(attention, /href="\/dashboard\/sales\/n-49"/);
  assert.doesNotMatch(attention, /to fulfill|href="\/dashboard\/sales\/n-[01]"/);
  assert.match(recent, /On hold/);
  assert.match(recent, /Fully refunded/);
});

test("Workshop keeps ordinary fulfillment prompts if only another shop has a Case", async () => {
  const result = await one(row(), null, { readCases: shop => shop === "another" ? 1 : 0 });
  assert.match(result.attention, /1 order to fulfill/);
  assert.match(result.recent, /To ship/);
  assert.doesNotMatch(result.attention, /open case|pending order/);
});

for (const chargesEnabled of [true, false]) {
  test(`Workshop keeps Continue setup outside the reminder with payments ${chargesEnabled ? "on" : "off"}`, async () => {
    const incomplete = { onboardingComplete: false, chargesEnabled };
    const result = await show([], new Map(), incomplete);
    // A dismissible banner stays hidden on the server and after dismissal.
    assert.doesNotMatch(result.html, /Finish setup to start selling/);
    assert.match(result.html, /<header[^>]*>.*href="\/dashboard\/onboarding"[^>]*>Continue setup.*<\/header>/);
    assert.match(result.html, /href="\/seller\/shop--maker">View profile/);
    assert.match(result.html, /href="\/seller\/shop--maker\/shop">View shop/);
    assert.match(result.html, /href="\/dashboard\/listings\/new">New listing/);
    const forced = await show([], new Map(), { ...incomplete, setupRequired: true });
    assert.equal(forced.html.split("Continue setup").length - 1, 1);
    assert.equal(forced.html.includes("Connect payouts"), !chargesEnabled);
    const complete = await show([], new Map(), { chargesEnabled });
    assert.doesNotMatch(complete.html, /Continue setup/);
  });
}

test("Workshop directs a maker with a draft to setup before suggesting publication", async () => {
  const setup = { onboardingComplete: false, chargesEnabled: false, draftOnly: true };
  const waiting = await show([], new Map(), setup);
  assert.doesNotMatch(waiting.attention, /Publish a draft|unhide a listing/);
  assert.match(waiting.attention, /href="\/dashboard\/onboarding"[^>]*>.*Continue setup to connect Stripe before publishing/);
  const ready = await show([], new Map(), { ...setup, chargesEnabled: true });
  assert.match(ready.attention, /href="\/dashboard\/listings"[^>]*>.*Publish a draft/);
  const disconnected = await show([], new Map(), { ...setup, onboardingComplete: true });
  assert.match(disconnected.attention, /Connect payouts to go live/);
  assert.doesNotMatch(disconnected.attention, /Publish a draft|Continue setup/);
});

test("package review is available from the open Workshop for carrier quotes, including with a flat backup", async () => {
  const shop = { useCalculatedShipping: true, shippingFlatRateCents: 900 };
  const display = async data => (await show([], new Map(), { shop: data })).html;
  assert.match(await display(shop), /status=active&amp;setup=packages/);
  assert.doesNotMatch(await display({ ...shop, useCalculatedShipping: false }), /setup=packages/);
  assert.doesNotMatch(await display(null), /setup=packages/);
});

test("Workshop keeps package review reachable while a maker sets up live rates", async () => {
  const shop = { useCalculatedShipping: true, shipFromCity: null, shippingFlatRateCents: null, allowLocalPickup: false };
  const { html, attention } = await show([], new Map(), { shop });
  assert.match(html, /No delivery option/);
  assert.match(html, /href="\/dashboard\/listings\?status=active&amp;setup=packages"/);
  assert.match(attention, /Add a way to deliver.*ship-from address and packed measurements/);
  const drafts = await show([], new Map(), { shop, draftOnly: true });
  assert.match(drafts.html, /href="\/dashboard\/listings\?status=draft&amp;setup=packages"/);
  for (const change of [{ useCalculatedShipping: false }, { allowLocalPickup: true, useCalculatedShipping: false }]) {
    assert.doesNotMatch((await show([], new Map(), { shop: { ...shop, ...change } })).html, /setup=packages/);
  }
});

test("saving just the origin keeps a live-rate draft reachable for measurement", async () => {
  const shop = {
    useCalculatedShipping: true, allowLocalPickup: false, shippingFlatRateCents: null,
    shipFromLine1: "1 Mill St", shipFromCity: "Austin", shipFromState: "TX", shipFromPostal: "78701", shipFromCountry: "US",
  };
  const { html, attention } = await show([], new Map(), { shop, draftOnly: true });
  assert.match(html, /No live listings/);
  assert.doesNotMatch(attention, /Add a way to deliver/);
  assert.match(html, /href="\/dashboard\/listings\?status=draft&amp;setup=packages"/);
});
