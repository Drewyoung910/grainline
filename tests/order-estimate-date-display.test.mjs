import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as deliveryEstimate from "../src/lib/deliveryEstimate.ts";
import * as money from "../src/lib/money.ts";
import * as totals from "../src/lib/orderTotals.ts";
import * as payment from "../src/lib/orderPaymentPresentation.ts";
import * as caseWindow from "../src/lib/caseCreateState.ts";
import * as receiptOffer from "../src/lib/orderReceiptOfferState.ts";
import * as snapshot from "../src/lib/orderItemSnapshot.ts";
import * as fulfillment from "../src/lib/fulfillmentLabels.ts";
import * as sellerFacing from "../src/lib/sellerFacingUser.ts";

const root = process.env.ORDER_DATE_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const Link = ({ children, href }) => React.createElement("a", { href }, children);
const noOperation = () => { throw new Error("No database, provider or navigation operation is allowed in this display fixture"); };

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

function order(overrides = {}) {
  return {
    id: "order-fixture", buyerId: "buyer", sellerUserId: "maker", buyerName: "Buyer",
    createdAt: new Date("2026-11-01T12:00:00Z"), paidAt: new Date("2026-11-01T12:00:00Z"),
    currency: "usd", itemsSubtotalCents: 5000, shippingAmountCents: 500, taxAmountCents: 0,
    fulfillmentMethod: "SHIPPING", fulfillmentStatus: "SHIPPED",
    shippedAt: new Date("2026-11-05T12:00:00Z"), deliveredAt: null,
    estimatedDeliveryDate: new Date("2026-11-10T12:00:00Z"),
    shipToLine1: "Fixture street", shipToCity: "Austin", shipToState: "TX", shipToCountry: "US",
    sellerRefundState: "NONE", labelStatus: null, trackingNumber: "tracking-fixture", trackingCarrier: "UPS",
    items: [{
      id: "item", listingId: "listing", listingLinkAvailable: true, priceCents: 5000, quantity: 1,
      snapshot: { title: "Tray", sellerName: "Maker", imageUrls: [], listingType: "MADE_TO_ORDER", processingTimeMinDays: 3, processingTimeMaxDays: 5 },
    }],
    ...overrides,
  };
}

// Execute both actual participant pages and their actual timeline with explicit
// identity, read and Case ports. This proves display composition, not database
// authority, a real shipment, Next hydration or a live label operation.
async function detail(kind, fixtureOrder, onEstimateCheck, outcome, activeCase = null, unavailable = false, historical = false) {
  const checks = [], reads = [];
  const estimateModule = {
    deliveryEstimatePassed(estimate, reference) {
      checks.push({ estimate, reference });
      const passed = deliveryEstimate.deliveryEstimatePassed(estimate, reference);
      onEstimateCheck?.(checks.length);
      return passed;
    },
  };
  const LocalDate = loadWithStubs(source("src/components/LocalDate.tsx")).default;
  const Timeline = loadWithStubs(source("src/components/OrderTimeline.tsx"), {
    "@/lib/money": money, "@/lib/deliveryEstimate": estimateModule,
  }).default;
  const actor = kind === "buyer" ? "buyer" : "maker";
  const before = structuredClone(fixtureOrder);
  const Page = loadWithStubs(source(kind === "buyer"
    ? "src/app/dashboard/orders/[id]/page.tsx"
    : "src/app/dashboard/sales/[orderId]/page.tsx"), {
    "next/link": { default: Link },
    "next/navigation": { redirect: noOperation, notFound: noOperation },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-fixture" }) },
    "@/lib/db": { prisma: new Proxy({}, { get: noOperation }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: actor }) },
    "@/lib/orderParticipantDetailAuthority": {
      readBuyerOrderDetail: async (...args) => { reads.push(args); return fixtureOrder; },
      readSellerOrderDetail: async (...args) => { reads.push(args); return fixtureOrder; },
    },
    "@/lib/orderPaymentEventReadAuthority": {
      buyerRefundOutcomes: async () => outcome ? new Map([[fixtureOrder.id, outcome]]) : new Map(),
      sellerRefundOutcomes: async () => outcome ? new Map([[fixtureOrder.id, outcome]]) : new Map(),
    },
    "@/lib/caseReadAuthority": { getVisibleCaseByOrderId: async () => activeCase },
    "@/lib/caseMessageHistory": { findCaseMessageHistoryPage: async () => ({ messages: [], isHistoricalPage: historical }) },
    "@/lib/caseMessagePreflightAuthority": { getCaseMessagePreflight: async () => ({ recipientUnavailableReason: unavailable ? "deleted" : null }) },
    "@/lib/caseActionState": await import("../src/lib/caseActionState.ts"),
    "@/lib/caseMessagingState": await import("../src/lib/caseMessagingState.ts"),
    "@/lib/caseLabels": await import("../src/lib/caseLabels.ts"),
    "@/components/CaseReplyBox": { default: () => "Write a reply" },
    "@/components/OpenCaseForm": { default: () => "Open case fixture" },
    "@/components/CaseUnderReview": {
      default: loadWithStubs(
        source("src/components/CaseUnderReview.tsx"),
        { "next/link": { default: Link } },
      ).default,
    },
    "@/components/CaseMessageHistoryNav": loadWithStubs(
      source("src/components/CaseMessageHistoryNav.tsx"),
      { "next/link": { default: Link } },
    ),
    "@/components/CaseParticipantActions": loadWithStubs(source("src/components/CaseParticipantActions.tsx"), {
      "next/navigation": { useRouter: () => ({ refresh: noOperation }) },
    }),

    "@/lib/conversationMessageAuthority": { findActorConversationPair: async () => null },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: "shop" }) },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: async () => ({ manualStripeReconciliationNeeded: false }) },
    "@/lib/orderItemSnapshot": snapshot, "@/lib/orderTotals": totals,
    "@/lib/orderPaymentPresentation": payment, "@/lib/orderReceiptOfferState": receiptOffer,
    "@/lib/caseCreateState": caseWindow, "@/lib/fulfillmentLabels": fulfillment,
    "@/lib/sellerFacingUser": sellerFacing, "@/lib/money": money,
    "@/lib/deliveryEstimate": estimateModule,
    "@/lib/publicPaths": { publicListingPath: id => `/listing/${id}` },
    "@/components/LocalDate": { default: LocalDate },
    "@/components/OrderTimeline": { default: Timeline },
    "@/components/LabelSection": loadWithStubs(source("src/components/LabelSection.tsx"), {
      "@/lib/money": money, "@/components/LocalDate": { default: LocalDate },
      "@/components/SellerOrderActions": { useSellerOrderActions: () => ({ busy: false }) },
    }),
    "@/components/SellerOrderActions": { default: React.Fragment },
  }).default;
  const tree = await Page({
    params: Promise.resolve(kind === "buyer" ? { id: fixtureOrder.id } : { orderId: fixtureOrder.id }),
    searchParams: Promise.resolve({}),
  });
  const timeline = nodes(tree).find(node => node.type === Timeline);
  assert.ok(timeline, "render the actual page's timeline, not reconstructed props");
  const timelineHtml = renderToStaticMarkup(timeline);
  const html = renderToStaticMarkup(tree);
  assert.deepEqual(reads, [[actor, fixtureOrder.id]]);
  assert.deepEqual(fixtureOrder, before, "display must not rewrite the stored estimate or order");
  return { timelineHtml, html, checks, props: timeline.props, actions: nodes(tree).find(node => node.props?.canEscalate)?.props };
}

for (const kind of ["buyer", "seller"]) {
  test(`${kind}: an on-time shipment still undelivered after its estimate is historical in both places`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
    const result = await detail(kind, order());
    assert.match(result.timelineHtml, /Original estimate: Nov 10, 2026/);
    assert.doesNotMatch(result.timelineHtml, /Estimated delivery:/);
    assert.doesNotMatch(result.html, /Estimated delivery(?: to buyer)?:/);
    assert.match(result.html, kind === "buyer" ? /original estimate.*has passed/ : /Original estimate:/);
  });

  test(`${kind}: a future estimate stays a forecast without changing tracking or processing context`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
    const result = await detail(kind, order());
    assert.match(result.timelineHtml, /Estimated delivery: Nov 10, 2026/);
    assert.doesNotMatch(result.timelineHtml, /Original estimate:/);
    assert.match(result.html, /Estimated delivery(?: to buyer)?:/);
    assert.match(result.timelineHtml, /Ships in 3-5 days/);
    assert.match(result.timelineHtml, /https:\/\/www\.ups\.com\/track\?tracknum=tracking-fixture/);
  });

  test(`${kind}: an estimate on the current UTC day has not passed even after its instant`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T23:59:59Z") });
    const result = await detail(kind, order());
    assert.match(result.timelineHtml, /Estimated delivery: Nov 10, 2026/);
    assert.doesNotMatch(result.html, /Original estimate:|original estimate.*has passed/);
  });

  test(`${kind}: timeline and detail retain the same captured day if rendering crosses UTC midnight`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T23:59:59Z") });
    const result = await detail(kind, order(), count => {
      if (count === 1) t.mock.timers.setTime(new Date("2026-11-11T00:00:01Z").getTime());
    });
    assert.match(result.timelineHtml, /Estimated delivery: Nov 10, 2026/);
    assert.doesNotMatch(result.html, /Original estimate:|original estimate.*has passed/);
  });

  test(`${kind}: shipment after the estimate remains historical even with an earlier display clock`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
    const result = await detail(kind, order({ shippedAt: new Date("2026-11-15T12:00:00Z") }));
    assert.match(result.timelineHtml, /Original estimate: Nov 10, 2026/);
    assert.doesNotMatch(result.html, /Estimated delivery(?: to buyer)?:/);
  });

  test(`${kind}: delivered progress no longer shows a forecast`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
    const result = await detail(kind, order({
      fulfillmentStatus: "DELIVERED", deliveredAt: new Date("2026-11-12T12:00:00Z"),
      estimatedDeliveryDate: new Date("2026-11-25T12:00:00Z"),
    }));
    assert.doesNotMatch(result.timelineHtml, /Estimated delivery:|Original estimate:/);
    assert.doesNotMatch(result.html, /Estimated delivery(?: to buyer)?:/);
  });

  test(`${kind}: an overdue unshipped order does not advertise its original estimate as current`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
    const result = await detail(kind, order({ fulfillmentStatus: "PENDING", shippedAt: null }));
    assert.match(result.timelineHtml, /Original estimate: Nov 10, 2026/);
    assert.doesNotMatch(result.html, /Estimated delivery(?: to buyer)?:/);
  });

  test(`${kind}: missing estimates stay absent rather than inventing a date`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
    const result = await detail(kind, order({ estimatedDeliveryDate: null }));
    assert.doesNotMatch(result.html, /Estimated delivery(?: to buyer)?:|Original estimate:|original estimate.*has passed/);
  });

  test(`${kind}: pickup retains pickup progress instead of delivery guidance`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
    const result = await detail(kind, order({ fulfillmentMethod: "PICKUP", fulfillmentStatus: "READY_FOR_PICKUP", shippedAt: null }));
    assert.match(result.timelineHtml, /Ready for pickup in 3-5 days/);
    assert.doesNotMatch(result.html, /Estimated delivery(?: to buyer)?:|Original estimate:|original estimate.*has passed/);
  });
}

function labelHtml(date, client = false, labelStatus = "PURCHASED", fulfillmentStatus = "PENDING") {
  const LocalDate = loadWithStubs(source("src/components/LocalDate.tsx"), {
    react: { ...React, useSyncExternalStore: (_subscribe, getClientSnapshot, getServerSnapshot) => client ? getClientSnapshot() : getServerSnapshot() },
  }).default;
  const Label = loadWithStubs(source("src/components/LabelSection.tsx"), {
    "@/lib/money": money, "@/components/LocalDate": { default: LocalDate },
    "@/components/SellerOrderActions": { useSellerOrderActions: () => ({ busy: false }) },
  }).default;
  return renderToStaticMarkup(React.createElement(Label, {
    allowDownload: true, orderId: "order-fixture", labelStatus, labelCarrier: "UPS", labelTrackingNumber: "tracking-fixture",
    labelPurchasedAt: date, fulfillmentStatus, shippingAmountCents: 500, currency: "usd",
  }));
}

for (const client of [false, true]) {
  test(`purchased label uses shared ${client ? "viewer" : "server"} date presentation with minute precision`, () => {
    const iso = "2026-12-06T01:30:12.000Z";
    const html = labelHtml(iso, client);
    const expected = new Date(iso).toLocaleString("en-US", {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
      timeZone: client ? undefined : "America/Chicago",
    });
    assert.match(html, /Purchased: <time dateTime="2026-12-06T01:30:12\.000Z">/);
    const visibleTime = html.match(/<time\b[^>]*>([^<]*)<\/time>/)?.[1];
    assert.equal(visibleTime, expected);
    assert.doesNotMatch(visibleTime, /\d:\d{2}:\d{2}|Invalid Date/);
    assert.match(html, /href="\/api\/orders\/order-fixture\/label" target="_blank" rel="noopener noreferrer"/);
    assert.match(html, /Label purchased/);
    assert.match(html, /https:\/\/www\.ups\.com\/track\?tracknum=tracking-fixture/);
    assert.doesNotMatch(html, /Purchase Label<\/button>/);
  });
}

test("no purchased timestamp stays absent", () => {
  assert.doesNotMatch(labelHtml(null), /Purchased:|<time/);
});

test("an invalid purchased timestamp is not rendered as Invalid Date", () => {
  assert.doesNotMatch(labelHtml("not-a-date"), /Invalid Date|dateTime=/);
});

test("default label purchase affordance remains unactivated and unchanged", () => {
  const html = labelHtml(null, false, null);
  assert.match(html, />Purchase Label<\/button>/);
  assert.match(html, /Estimated label cost: \$5\.00/);
  assert.doesNotMatch(html, /Label purchased|Purchased:/);
});

test("non-purchased terminal labels still do not offer purchase", () => {
  assert.equal(labelHtml(null, false, null, "DELIVERED"), "");
});

test("buyer sees a paused handoff and retains Case access on a deauthorized pending order", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
  const pending = { fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, trackingCarrier: null };
  const ordinary = await detail("buyer", order(pending));
  assert.match(ordinary.html, /Your maker is on it/);
  assert.doesNotMatch(ordinary.html, /Open case fixture/);
  for (const fulfillmentMethod of ["SHIPPING", "PICKUP"]) {
    const paused = order({ ...pending, fulfillmentMethod, deauthorizedCaseAccess: true, reviewNeeded: true });
    const { html, timelineHtml } = await detail("buyer", paused);
    assert.match(html, /Fulfillment is paused/);
    assert.match(html, /Open case fixture/);
    assert.doesNotMatch(html, /Preparing|Your maker is on it|Estimated delivery:/);
    assert.doesNotMatch(timelineHtml, /Ships in|Ready for pickup/);
  }
  const refunded = await detail("buyer", order({
    ...pending, deauthorizedCaseAccess: true, sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500,
  }), undefined, { amountCents: 5500, currency: "usd", status: "pending" });
  assert.match(refunded.html, /Refund processing/);
  assert.doesNotMatch(refunded.html, /Fulfillment is paused|Open case fixture/);
});

test("both participants see the pending full refund without premature fulfillment prompts", async () => {
  for (const kind of ["seller", "buyer"]) {
    const fixture = order({
      fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
      sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500,
      processingDeadline: new Date("2026-11-02T12:00:00Z"),
    });
    const pending = await detail(kind, fixture, undefined, { amountCents: 5500, currency: "usd", status: "pending" });
    assert.match(pending.html, /On hold/);
    assert.match(pending.html, /Refund processing/);
    assert.doesNotMatch(pending.html, /Fully refunded|Overdue:|Fulfillment actions|Your maker is on it/);
    const done = await detail(kind, fixture, undefined, { amountCents: 5500, currency: "usd", status: "succeeded" });
    assert.match(done.html, /Fully refunded/);
    assert.doesNotMatch(done.html, /On hold|Fulfillment actions/);
  }
});

test("a refund receipt alone does not establish how much was taken from the maker", async () => {
  const fixture = order({ sellerRefundState: "RECORDED", sellerRefundAmountCents: 500 });
  const { html } = await detail("seller", fixture, null, {
    amountCents: 500, currency: "usd", status: "succeeded",
  });
  assert.match(html, /Refund issued/);
  assert.match(html, /\$5\.00/);
  assert.doesNotMatch(html, /deducted from your Stripe balance/);
  assert.match(html, /Check your Stripe balance/);
});

test("one successful refund cannot settle a different order amount", async () => {
  for (const kind of ["buyer", "seller"]) {
    for (const [local, provider] of [[5500, 1000], [1000, 5500]]) {
      const fixture = order({
        fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
        sellerRefundState: "RECORDED", sellerRefundAmountCents: local,
      });
      const { html } = await detail(kind, fixture, undefined, {
        amountCents: provider, currency: "usd", status: "succeeded",
      });
      assert.match(html, /On hold/);
      assert.doesNotMatch(html, /Fully refunded|Partially refunded|Refund issued|Net total|Fulfillment actions|deducted from your Stripe balance/);
    }
  }
});

test("a seller refund awaiting recovery pauses shipping and pickup before a receipt exists", async () => {
  for (const fulfillmentMethod of ["SHIPPING", "PICKUP"]) {
    const fixture = { fulfillmentStatus: "PENDING", shippedAt: null, fulfillmentMethod };
    const eligible = await detail("seller", order(fixture));
    assert.match(eligible.html, /Fulfillment actions/);
    for (const sellerRefundState of ["PROCESSING", "AMBIGUOUS"]) {
      const held = await detail("seller", order({ ...fixture, sellerRefundState }));
      for (const role of ["buyer", "seller"]) {
        const pickup = await detail(role, order({ ...fixture, sellerRefundState, fulfillmentMethod: "PICKUP", fulfillmentStatus: "READY_FOR_PICKUP", pickupReadyAt: new Date() }));
        assert.match(pickup.html, /On hold/);
        assert.doesNotMatch(pickup.html, /coordinate pickup|Confirm receipt|Fulfillment actions/i);
      }
      assert.doesNotMatch(held.html, /Fulfillment actions/);
      assert.match(held.html, /Fulfillment is on hold/);
    }
  }
});

test("review evidence holds partial refunds without claiming payment or prompting a retry", async () => {
  for (const kind of ["buyer", "seller"]) {
    const fixture = order({
      fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
      sellerRefundState: "RECORDED", sellerRefundAmountCents: 500,
    });
    for (const status of ["needs_review", "failed", "canceled", "cancelled"]) {
      const { html } = await detail(kind, fixture, undefined, { amountCents: 500, currency: "usd", status });
      assert.match(html, /Refund needs review/);
      assert.match(html, /On hold/);
      assert.match(html, /Contact support/);
      assert.doesNotMatch(html, /Refund issued|Net total|Fulfillment actions|Stripe is still processing|Partially refunded/);
    }
  }
});

for (const actor of ["buyer", "seller"]) {
  test(`${actor} action panel keeps escalation when replies are unavailable, even after marking resolved`, async () => {
    const panel = async (status, marked, unavailable, historical = false, unlock = "2099") => {
      const activeCase = {
        id: "case", status, reason: "OTHER", escalateUnlocksAt: new Date(unlock),
        buyerMarkedResolved: actor === "buyer" ? marked : status === "PENDING_CLOSE" && !marked,
        sellerMarkedResolved: actor === "seller" ? marked : status === "PENDING_CLOSE" && !marked,
      };
      return (await detail(actor, order(), null, undefined, activeCase, unavailable, historical)).html;
    };
    for (const marked of [true, false]) {
      for (const unavailable of [true, false]) {
        const html = await panel("PENDING_CLOSE", marked, unavailable);
        assert.equal(html.includes("Escalate to Staff"), unavailable);
        assert.equal(html.includes("Mark Resolved"), !marked);
        assert.equal(html.includes("Write a reply"), !unavailable);
        assert.equal(html.includes("reply to reopen"), !unavailable);
        assert.equal(html.includes("You marked"), marked);
        assert.match(html, /7 days of inactivity/);
      }
    }
    for (const status of ["OPEN", "IN_DISCUSSION"]) {
      const bypass = await panel(status, false, true);
      assert.match(bypass, /Escalate to Staff/);
      assert.doesNotMatch(bypass, /Escalation available in|Respond by:|Write a reply/);
      assert.equal(bypass.includes("Mark Resolved"), status !== "OPEN");
      assert.doesNotMatch(await panel(status, false, false), /Escalate to Staff/);
      assert.match(await panel(status, false, false, false, "2020"), /Escalate to Staff/);
    }
    const reviewed = await panel("UNDER_REVIEW", false, false);
    assert.match(
      reviewed,
      /Replies and uploads are paused.*href="\/support".*include order ID/s,
    );
    assert.match(reviewed, /order-fixture/);
    assert.doesNotMatch(
      await panel("UNDER_REVIEW", false, false, true),
      /Replies and uploads are paused/,
    );
    for (const status of ["UNDER_REVIEW", "CLOSED", "PENDING_CLOSE"]) {
      assert.doesNotMatch(await panel(status, false, true, status === "PENDING_CLOSE"),
        /Escalate to Staff|Mark Resolved|Write a reply/);
    }
  });
}

test("a refund review pauses fulfillment without hiding an existing case or its escalation path", async () => {
  for (const actor of ["buyer", "seller"]) {
    const fixture = order({
      fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
      sellerRefundState: "RECORDED", sellerRefundAmountCents: 500,
    });
    const activeCase = {
      id: "case", status: "PENDING_CLOSE", reason: "OTHER",
      escalateUnlocksAt: new Date("2099-01-01"),
      buyerMarkedResolved: actor === "buyer", sellerMarkedResolved: actor === "seller",
    };
    const { html, actions } = await detail(actor, fixture, null,
      { amountCents: 500, currency: "usd", status: "needs_review" }, activeCase, true);
    assert.equal(actions.threadHref, `/dashboard/${actor === "buyer" ? "orders" : "sales"}/${fixture.id}`);
    assert.match(html, /Refund needs review/);
    assert.match(html, /Escalate to Staff/);
    assert.doesNotMatch(html, /Fulfillment actions|Mark Resolved|Write a reply|Net total/);
  }
});

test("a purchased label under refund review cannot be reprinted or replaced with manual tracking before dispatch", async () => {
  const render = async (changes = {}) => (await detail("seller", order({
    fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, trackingCarrier: null,
    labelStatus: "PURCHASED", labelCarrier: "UPS", labelTrackingNumber: "postage-receipt",
    sellerRefundState: "RECORDED", sellerRefundAmountCents: 500, reviewNeeded: true,
    ...changes,
  }), null, { status: "succeeded", amountCents: 500, currency: "usd" })).html;
  const held = await render();
  assert.doesNotMatch(held, /Download Label|api\/orders\/order-fixture\/label|Enter tracking manually/);
  assert.match(held, /Do not use this label/);
  const released = await render({ reviewNeeded: false });
  assert.match(released, /Download Label/);
  assert.doesNotMatch(released, /Enter tracking manually|Do not use this label/);
  assert.match(await render({ fulfillmentStatus: "SHIPPED", shippedAt: new Date("2026-11-05T12:00:00Z") }), /Download Label/);
  assert.match(await render({ labelStatus: null, reviewNeeded: false }), /Enter tracking manually/);
});

test("held sales keep tracking without inviting the maker to print the original label", async () => {
  const render = async (changes = {}, outcome, activeCase) => (await detail("seller",
    order({ labelStatus: "PURCHASED", labelCarrier: "UPS", labelTrackingNumber: "tracking-fixture", ...changes }),
    null, outcome, activeCase)).html;
  assert.match(await render(), /Download Label/);
  assert.match(await render({ sellerRefundState: "RECORDED", sellerRefundAmountCents: 500 }), /Download Label/);
  for (const html of [
    await render({ sellerRefundState: "PROCESSING" }),
    await render({ sellerRefundState: "AMBIGUOUS" }),
    await render({}, { status: "pending", amountCents: 5500, currency: "usd" }),
    await render({}, undefined, { id: "case", status: "OPEN", reason: "OTHER" }),
  ]) {
    assert.doesNotMatch(html, /Download Label|api\/orders\/order-fixture\/label/);
    assert.match(html, /tracking-fixture/);
  }
});
