import { sellerOrderActions } from "./helpers/seller-order-actions.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as tracking from "../src/lib/carrierTracking.ts";
import * as deliveryEstimate from "../src/lib/deliveryEstimate.ts";
import * as packageInput from "../src/lib/listingPackageInput.ts";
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
const sellerActions = loadWithStubs(source("src/components/SellerOrderActions.tsx"));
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
    sellerRefundState: "NONE", labelDownloadAllowed: true, labelStatus: null, trackingNumber: "tracking-fixture", trackingCarrier: "UPS",
    items: [{
      id: "item", listingId: "listing", listingLinkAvailable: true, priceCents: 5000, quantity: 1,
      snapshot: { title: "Tray", sellerName: "Maker", imageUrls: [], listingType: "MADE_TO_ORDER", processingTimeMinDays: 3, processingTimeMaxDays: 5 },
    }],
    ...overrides,
  };
}

// Execute both actual participant pages and their actual timeline with explicit
// identity, order and case ports. This proves display composition, not database
// authority, a real shipment, Next hydration or a live label operation.
async function detail(kind, fixtureOrder, onEstimateCheck, outcome, packages, activeCase = null, unavailable = false, historical = false) {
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
    "@/lib/carrierTracking": tracking,
    "@/lib/money": money, "@/lib/deliveryEstimate": estimateModule,
  }).default;
  const SellerRefundPanel = loadWithStubs(source("src/components/SellerRefundPanel.tsx"), {
    "@/components/SellerOrderActions": sellerActions,
    "@/lib/money": money, "next/navigation": { useRouter: () => ({ refresh: noOperation }) },
  }).default;
  const actor = kind === "buyer" ? "buyer" : "maker";
  const before = structuredClone(fixtureOrder);
  const Page = loadWithStubs(source(kind === "buyer"
    ? "src/app/dashboard/orders/[id]/page.tsx"
    : "src/app/dashboard/sales/[orderId]/page.tsx"), {
    "@/components/SellerOrderActions": sellerActions,
    "@/components/FulfillmentActionForm": loadWithStubs(source("src/components/FulfillmentActionForm.tsx"), {
      "@/components/SellerOrderActions": sellerActions,
      "next/navigation": { useRouter: () => ({ refresh: noOperation }) },
    }),
    "@/lib/carrierTracking": tracking,
    "@/components/PackageTracking": loadWithStubs(source("src/components/PackageTracking.tsx"), {
      "@/lib/carrierTracking": tracking,
    }),
    "next/link": { default: Link },
    "next/navigation": { redirect: noOperation, notFound: noOperation },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-fixture" }) },
    "@/lib/db": { prisma: new Proxy({}, { get: noOperation }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: actor }) },
    "@/lib/orderParticipantDetailAuthority": {
      readBuyerOrderDetail: async (...args) => { reads.push(args); return { ...fixtureOrder, packages: packages ?? [], labelHeld: fixtureOrder.labelHeld ?? false }; },
      readSellerOrderDetail: async (...args) => { reads.push(args); return { ...fixtureOrder, packages: packages ?? [], labelHeld: fixtureOrder.labelHeld ?? false }; },
    },
    "@/lib/orderPaymentEventReadAuthority": {
      buyerRefundOutcomes: async () => outcome ? new Map([[fixtureOrder.id, { currency: fixtureOrder.currency, ...outcome }]]) : new Map(),
      sellerRefundOutcomes: async () => outcome ? new Map([[fixtureOrder.id, { currency: fixtureOrder.currency, ...outcome }]]) : new Map(),
    },
    "@/lib/caseReadAuthority": { getVisibleCaseByOrderId: async () => activeCase },
    "@/lib/caseMessageHistory": { findCaseMessageHistoryPage: async () => ({ messages: [], isHistoricalPage: historical }) },
    "@/lib/caseMessagePreflightAuthority": { getCaseMessagePreflight: async () => ({ recipientUnavailableReason: unavailable ? "deleted" : null }) },
    "@/lib/caseActionState": await import("../src/lib/caseActionState.ts"),
    "@/lib/caseMessagingState": await import("../src/lib/caseMessagingState.ts"),
    "@/lib/caseLabels": await import("../src/lib/caseLabels.ts"),
    "@/components/CaseReplyBox": { default: () => "Write a reply" },
    "@/components/CaseParticipantActions": loadWithStubs(source("src/components/CaseParticipantActions.tsx"), {
      "next/navigation": { useRouter: () => ({ refresh: noOperation }) },
    }),
    "@/components/LabelSection": loadWithStubs(source("src/components/LabelSection.tsx"), {
      "@/components/SellerOrderActions": sellerActions,
      "@/lib/carrierTracking": tracking, "@/lib/money": money, "@/components/LocalDate": { default: LocalDate },
    }),
    "@/lib/conversationMessageAuthority": { findActorConversationPair: async () => null },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: "shop" }) },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: async () => ({ manualStripeReconciliationNeeded: false }) },
    "@/lib/orderItemSnapshot": snapshot, "@/lib/orderTotals": totals,
    "@/lib/orderReviewHolds": await import("../src/lib/orderReviewHolds.ts"),
    "@/lib/orderPaymentPresentation": payment, "@/lib/orderReceiptOfferState": receiptOffer,
    "@/lib/caseCreateState": caseWindow, "@/lib/fulfillmentLabels": fulfillment,
    "@/lib/sellerFacingUser": sellerFacing, "@/lib/money": money,
    "@/lib/deliveryEstimate": estimateModule,
    "@/lib/publicPaths": { publicListingPath: id => `/listing/${id}` },
    "@/components/LocalDate": { default: LocalDate },
    "@/components/OrderTimeline": { default: Timeline },
    "@/components/SellerRefundPanel": { default: SellerRefundPanel },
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
  const actionKey = nodes(tree).find(node => node.type === sellerActions.default)?.key;
  const trackingForm = nodes(tree).find(node => node.props?.action === "shipped" && node.props.packageId);
  return { timelineHtml, html, checks, props: timeline.props, actionKey, trackingForm: trackingForm?.props };
}

test("a reconstructed subtotal is for display only, never a seller refund confirmation", async () => {
  const render = async (itemsSubtotalCents, sellerRefundState) => (await detail("seller",
    order({ itemsSubtotalCents, sellerRefundState }))).html;
  for (const subtotal of [0, null]) {
    for (const state of ["NONE", "PROCESSING"]) {
      const html = await render(subtotal, state);
      assert.match(html, /Calculated total/);
      assert.match(html, /Contact Grainline support/);
      assert.doesNotMatch(html, /Refund in full|Try the refund again/);
    }
    assert.match(await render(subtotal, "RECORDED"), /Refund needs review/);
    const recorded = await detail("seller", order({
      itemsSubtotalCents: subtotal, sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500,
    }));
    assert.match(recorded.html, /Refund issued/);
  }
  assert.match(await render(5000, "NONE"), /Refund in full/);
  assert.match(await render(5000, "PROCESSING"), /Try the refund again/);
});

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

function labelHtml(date, client = false, labelStatus = "PURCHASED", fulfillmentStatus = "PENDING", shippingAmountCents = 500) {
  const LocalDate = loadWithStubs(source("src/components/LocalDate.tsx"), {
    react: { ...React, useSyncExternalStore: (_subscribe, getClientSnapshot, getServerSnapshot) => client ? getClientSnapshot() : getServerSnapshot() },
  }).default;
  const Label = loadWithStubs(source("src/components/LabelSection.tsx"), {
    "@/components/SellerOrderActions": sellerOrderActions(),
    "@/lib/carrierTracking": tracking,
    "@/lib/money": money, "@/components/LocalDate": { default: LocalDate },
  }).default;
  return renderToStaticMarkup(React.createElement(Label, {
    allowDownload: true, orderId: "order-fixture", labelStatus, labelCarrier: "UPS", labelTrackingNumber: "tracking-fixture",
    labelPurchasedAt: date, fulfillmentStatus, shippingAmountCents, currency: "usd",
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
    assert.doesNotMatch(html, /Get label rates<\/button>/);
  });
}

test("no purchased timestamp stays absent", () => {
  assert.doesNotMatch(labelHtml(null), /Purchased:|<time/);
});

test("an invalid purchased timestamp is not rendered as Invalid Date", () => {
  assert.doesNotMatch(labelHtml("not-a-date"), /Invalid Date|dateTime=/);
});

function labelPicker(t, overrides = {}) {
  const state = [];
  let cursor = 0;
  const Label = loadWithStubs(source("src/components/LabelSection.tsx"), {
    "@/components/SellerOrderActions": sellerOrderActions(),
    "@/lib/money": money, "@/lib/listingPackageInput": packageInput,
    react: { ...React, useRef(initial) { return state[cursor++] ??= { current: initial }; }, useState(initial) {
      const index = cursor++;
      if (index === state.length) state.push(initial);
      return [state[index], value => { state[index] = value; }];
    } },
  }).default;
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    assert.equal(url, "/api/orders/order-fixture/label");
    const payload = JSON.parse(body);
    sent.push(payload);
    if (payload.rateObjectId) return Response.json({
      rejected: true, orderId: "order-fixture", packageId: overrides.packageId ?? null, error: "Carrier declined",
    }, { status: 502 });
    const retry = sent.length > 1;
    return Response.json({ requiresRateSelection: true, orderId: "order-fixture", packageId: overrides.packageId ?? null, rates: [
      { objectId: "rate-1", label: "UPS Ground", currency: "usd", amountCents: retry ? 27000 : 725 },
    ], parcel: { source: retry ? "LEGACY_LIVE" : "CHECKOUT_SNAPSHOT", weightGrams: 907,
      lengthCm: 25.4, widthCm: 20.32, heightCm: 12.7 } }, { status: 202 });
  });
  function render() {
    cursor = 0;
    const tree = Label({ orderId: "order-fixture", fulfillmentStatus: "PENDING",
      shippingTitle: "USPS Priority", shippingAmountCents: 900, currency: "usd", ...overrides });
    return { html: renderToStaticMarkup(tree), button: nodes(tree).find(node => node.type === "button"),
      radio: nodes(tree).find(node => node.type === "input") };
  }
  return { sent, render };
}

test("the checkout service name guides the quote only and never selects a label", async t => {
  const { render, sent } = labelPicker(t, { shippingTitle: "UPS Ground", packageId: "two" });
  await render().button.props.onClick();
  const { html, radio, button } = render();
  assert.deepEqual(sent, [{ packageId: "two", preferredService: "UPS Ground" }]);
  assert.match(html, /Same name as checkout/);
  assert.equal(radio.props.checked, false);
  assert.equal(button.props.disabled, true);
  radio.props.onChange();
  await render().button.props.onClick();
  assert.deepEqual(sent[1], { packageId: "two", rateObjectId: "rate-1", expectedAmountCents: 725 });
});

test("a selected package rate compares gross purchases without assuming a carrier credit", async t => {
  const { render, sent } = labelPicker(t, {
    packageId: "four", shippingAmountCents: 12200, previousCostCents: 12300,
    voidedCostCents: 6200, hasOutsidePostage: true,
  });
  await render().button.props.onClick();
  render().radio.props.onChange();
  const selected = render();
  assert.match(selected.html, /Grainline labels so far: \$123\.00/);
  assert.match(selected.html, /Postage bought elsewhere is excluded/);
  assert.match(selected.html, /\$8\.25 more than the buyer paid for shipping, before any credits/);
  assert.match(selected.html, /Purchase label for \$7\.25/);
  await selected.button.props.onClick();
  assert.deepEqual(sent, [{ packageId: "four", preferredService: "USPS Priority" }, { packageId: "four", rateObjectId: "rate-1", expectedAmountCents: 725 }]);
});

test("rejected label purchase shows the error and requires a fresh selection before retry", async t => {
  const { sent, render } = labelPicker(t);
  await render().button.props.onClick();
  const picker = render();
  assert.match(picker.html, /USPS Priority/);
  assert.doesNotMatch(picker.html, /Same name as checkout/);
  assert.match(picker.html, /buyer paid \$9\.00/);
  assert.match(picker.html, /UPS Ground/);
  assert.match(picker.html, /\$7\.25/);
  assert.equal(picker.button.props.disabled, true);
  assert.match(picker.html, /One box · 2 lb · 10 × 8 × 5 in/);
  assert.match(picker.html, /saved at checkout/);
  assert.match(picker.html, /multiple boxes/);
  picker.radio.props.onChange();
  const selected = render();
  assert.match(selected.html, /Purchase label for \$7\.25/);
  assert.doesNotMatch(selected.html, /more than the buyer paid/);
  await selected.button.props.onClick();
  const retry = render();
  assert.match(retry.html, /Carrier declined/);
  assert.equal(retry.radio, undefined);
  await retry.button.props.onClick();
  assert.deepEqual(sent, [{ preferredService: "USPS Priority" }, { rateObjectId: "rate-1", expectedAmountCents: 725 }, { preferredService: "USPS Priority" }]);
  assert.equal(render().button.props.disabled, true);
  assert.equal(render().radio.props.checked, false);
  assert.match(render().html, /current package settings/);
  render().radio.props.onChange();
  assert.match(render().html, /Purchase label for \$270\.00/);
  assert.match(render().html, /\$261\.00 more than the buyer paid/);
});

test("label purchase separates the buyer charge from the maker cost even on free shipping", () => {
  const html = labelHtml(null, false, null);
  assert.match(html, />Get label rates<\/button>/);
  assert.match(html, /buyer paid \$5\.00 for shipping/);
  const free = labelHtml(null, false, null, "PENDING", 0);
  assert.match(free, /buyer paid \$0\.00 for shipping/);
  assert.doesNotMatch(html + free, /Estimated label cost/);
  assert.doesNotMatch(html, /Label purchased|Purchased:/);
});

test("non-purchased terminal labels still do not offer purchase", () => {
  assert.equal(labelHtml(null, false, null, "DELIVERED"), "");
});

for (const kind of ["buyer", "seller"]) {
  test(kind + " keeps pickup history without directing a handoff on a full refund", async () => {
    const fixture = order({
      fulfillmentMethod: "PICKUP", fulfillmentStatus: "READY_FOR_PICKUP", shippedAt: null,
      pickupReadyAt: new Date("2026-11-04T12:00:00Z"), trackingNumber: null,
      sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500,
    });
    for (const status of ["pending", "succeeded", null]) {
      const result = await detail(kind, fixture, undefined, { status, amountCents: 5500 });
      assert.doesNotMatch(result.html, /coordinate pickup|Ready for pickup since|[Ss]et a time|Over to the buyer|Waiting for the buyer/);
      assert.match(result.timelineHtml, /Previously marked ready for pickup/);
      assert.doesNotMatch(result.timelineHtml, /Picked up|>Ready for pickup/);
      if (status === "succeeded") assert.match(result.timelineHtml, /Refund issued/);
      else assert.doesNotMatch(result.timelineHtml, /Refund issued/);
    }
    const payable = await detail(kind, { ...fixture, sellerRefundState: "NONE", sellerRefundAmountCents: null });
    assert.match(payable.html, /coordinate pickup/i);
    assert.match(payable.timelineHtml, />Ready for pickup</);
    assert.doesNotMatch(payable.timelineHtml, /Previously marked ready for pickup/);
    const collected = await detail(kind, { ...fixture, fulfillmentStatus: "PICKED_UP", pickedUpAt: new Date("2026-11-06T12:00:00Z") });
    assert.match(collected.timelineHtml, /Picked up/);
    assert.doesNotMatch(collected.html, /coordinate pickup|Ready for pickup since/i);
  });

  test(kind + " removes forecasts for unshipped full refunds but preserves in-transit tracking", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-04T12:00:00Z") });
    const fixture = order({ sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500 });
    for (const status of ["pending", "succeeded"]) {
      const outcome = { status, amountCents: 5500 };
      const result = await detail(kind, { ...fixture, fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null }, undefined, outcome);
      assert.doesNotMatch(result.html, /Ships in|Estimated delivery|Ship by|Overdue:|Fulfillment actions/);
      assert.doesNotMatch(result.timelineHtml, /Shipped|Delivered/);
      const transit = await detail(kind, fixture, undefined, outcome);
      const header = transit.html.split("</header>")[0];
      assert.match(header, />Shipped</);
      assert.match(header, status === "pending" ? /Refund processing/ : /Fully refunded/);
      assert.doesNotMatch(transit.html, /No fulfillment is needed/);
      if (status === "succeeded") {
        assert.match(result.html, /Fully refunded\. No fulfillment is needed/);
        assert.doesNotMatch(transit.html, /Fulfillment actions|Mark shipped|Get label rates/);
      }
      assert.match(transit.timelineHtml, /Shipped/);
      assert.match(transit.timelineHtml, /tracking-fixture/);
      assert.match(transit.timelineHtml, /Estimated delivery:/);
    }
  });
}

test("maker sees the pickup deadline only while waiting to prepare a paid order", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-02T12:00:00Z") });
  const pending = { fulfillmentMethod: "PICKUP", fulfillmentStatus: "PENDING", shippedAt: null,
    shippingAmountCents: 0, processingDeadline: new Date("2026-11-03T12:00:00Z") };
  const result = await detail("seller", order(pending));
  assert.match(result.html, /Ready for pickup by .*Nov 3, 2026/);
  assert.doesNotMatch(result.html, /Ship by|should have shipped/);
  t.mock.timers.tick(86400001);
  assert.match((await detail("seller", order(pending))).html, /Pickup preparation overdue since/);
  const ready = await detail("seller", order({ ...pending, fulfillmentStatus: "READY_FOR_PICKUP",
    pickupReadyAt: new Date("2026-11-03T11:59:00Z") }));
  assert.match(ready.html, /Ready for pickup since/);
  for (const value of [ready, await detail("seller", order({ ...pending, paidAt: null })),
    await detail("seller", order({ ...pending, deauthorizedReviewHold: true })),
    await detail("seller", order(pending), undefined, { amountCents: 5000, status: "pending" })]) {
    assert.doesNotMatch(value.html, /Ready for pickup by|overdue|Ship by/i);
  }
  const shipped = await detail("seller", order({ ...pending, fulfillmentMethod: "SHIPPING" }));
  assert.match(shipped.html, /Overdue: should have shipped/);
});

test("neither method prompts preparation during or after a full refund", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-03T12:00:00Z") });
  for (const fulfillmentMethod of ["PICKUP", "SHIPPING"]) {
    const amountCents = fulfillmentMethod === "SHIPPING" ? 5500 : 5000;
    for (const status of ["pending", "succeeded"]) {
      for (const day of ["02", "04"]) {
        const fixture = order({
          fulfillmentMethod, fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
          shippingAmountCents: amountCents - 5000,
          processingDeadline: new Date(`2026-11-${day}T12:00:00Z`),
          sellerRefundState: "RECORDED", sellerRefundAmountCents: amountCents,
        });
        const { html } = await detail("seller", fixture, undefined, { amountCents, status });
        assert.match(html, status === "pending" ? /On hold/ : /Fully refunded/);
        assert.doesNotMatch(html, /Ready for pickup by|Overdue|Ship by|Fulfillment actions/i);
      }
    }
  }
});

test("both participants see the pending full refund without premature fulfillment prompts", async () => {
  for (const kind of ["seller", "buyer"]) {
    const fixture = order({
      fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
      sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500,
      processingDeadline: new Date("2026-11-02T12:00:00Z"),
    });
    const pending = await detail(kind, fixture, undefined, { amountCents: 5500, status: "pending" });
    assert.match(pending.html, /On hold/);
    assert.match(pending.html, /Refund processing/);
    assert.doesNotMatch(pending.html, /Fully refunded|Overdue:|Fulfillment actions|Your maker is on it/);
    const done = await detail(kind, fixture, undefined, { amountCents: 5500, status: "succeeded" });
    assert.match(done.html, /Fully refunded/);
    assert.doesNotMatch(done.html, /On hold|Fulfillment actions/);
  }
});

for (const kind of ["seller", "buyer"]) {
  test(kind + " pauses handoff even before an unresolved claim has a payment event or amount", async () => {
    for (const sellerRefundState of ["PROCESSING", "AMBIGUOUS"]) {
      for (const pickup of [false, true]) {
        const result = await detail(kind, order({
          fulfillmentMethod: pickup ? "PICKUP" : "SHIPPING",
          fulfillmentStatus: pickup ? "READY_FOR_PICKUP" : "PENDING",
          shippedAt: null, trackingNumber: null, sellerRefundState,
        }));
        assert.match(result.html, /On hold/);
        assert.doesNotMatch(result.html, /Fulfillment actions|coordinate pickup|set a time|Refund issued|Net total|Your maker is on it/i);
        assert.equal(result.props.fulfillmentStopped, true);
      }
      const transit = await detail(kind, order({ sellerRefundState }));
      assert.match(transit.timelineHtml, /tracking-fixture/);
    }
  });
}

test("a maker reloading an unresolved purchase sees the hold before any shipping instructions", async () => {
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, labelHeld: true,
    processingDeadline: new Date("2026-11-03T12:00:00Z") });
  pending.items[0].quantity = 2;
  const boxes = [
    { id: "box1", itemId: "item", unit: 1, carrier: "UPS", tracking: "BOX1", cents: 6100 },
    { id: "box2", itemId: "item", unit: 2, carrier: null, tracking: null, cents: null },
  ];
  for (const parcels of [[], boxes]) {
    const sale = { ...pending, labelStatus: parcels.length ? "PURCHASED" : null };
    const waiting = (await detail("seller", sale, null, undefined, parcels)).html;
    assert.match(waiting, /On hold/);
    assert.match(waiting, /label is being processed/i);
    assert.doesNotMatch(waiting, /To ship|Ship by|New order|Estimated delivery|Overdue:|Get label rates|Enter tracking manually|Already shipped this box|Refund in full/i);
    if (parcels.length) {
      assert.match(waiting, /Download label 1/);
      assert.match(waiting, /tracknum=BOX1/);
    }
    const uncertain = (await detail("seller", { ...sale, reviewNeeded: true }, null, undefined, parcels)).html;
    assert.match(uncertain, /label is being processed/i);
    assert.doesNotMatch(uncertain, /Get label rates|Ship by|Already shipped this box|Overdue:|Refund in full/i);
    assert.match(uncertain, /Contact support for help with the review/);
    if (parcels.length) {
      assert.match(uncertain, /tracknum=BOX1/);
      assert.doesNotMatch(uncertain, /Download label 1/);
    }
    const underReview = (await detail("seller", { ...sale, labelHeld: false, reviewNeeded: true }, null, undefined, parcels)).html;
    assert.match(underReview, /On hold/);
    assert.doesNotMatch(underReview, /label is being processed|Get label rates|Already shipped this box|Ship by|Overdue:/i);
    const clear = (await detail("seller", { ...sale, labelHeld: false }, null, undefined, parcels)).html;
    assert.match(clear, /Get label rates/);
    assert.match(clear, /Overdue:|Ship by/);
  }
});

test("a pending purchase on an older sale blocks duplicate postage even with no packages", async () => {
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, labelHeld: true });
  const render = async () => (await detail("seller", pending, null, undefined, [])).html;
  const waiting = await render();
  assert.match(waiting, /label is being processed/i);
  assert.doesNotMatch(waiting, /Refund in full|Get label rates|Enter tracking manually/);
  pending.labelHeld = false;
  const released = await render();
  assert.match(released, /Refund in full/);
  assert.match(released, /Get label rates/);
  assert.match(released, /Enter tracking manually/);
  pending.labelHeld = true;
  pending.labelStatus = "PURCHASED";
  assert.match(await render(), /Download Label/);
  assert.doesNotMatch(await render(), /Enter tracking manually|Get label rates/);
});

test("an interrupted first package pauses new refunds and tracking until the label clears", async () => {
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null });
  pending.items[0].quantity = 2;
  const boxes = [1, 2].map(unit => ({ id: "box" + unit, itemId: "item", unit,
    carrier: null, tracking: null, cents: null }));
  pending.labelHeld = true;
  const render = async () => (await detail("seller", pending, null, undefined, boxes)).html;
  const waiting = await render();
  assert.match(waiting, /label is being processed/i);
  assert.doesNotMatch(waiting, /Refund in full|Get label rates|Already shipped this box/);
  pending.sellerRefundState = "PROCESSING";
  assert.match(await render(), /Try the refund again/);
  pending.sellerRefundState = "NONE";
  pending.labelHeld = false;
  const released = await render();
  assert.match(released, /Refund in full/);
  assert.match(released, /Get label rates/);
  assert.match(released, /Already shipped this box/);
});

test("package tracking survives a full refund hold without offering a label to ship", async () => {
  const parcels = [
    { id: "box1", itemId: "item", unit: 1, carrier: "UPS", tracking: "BOX1", cents: 6100 },
    { id: "box2", itemId: "item", unit: 2, carrier: null, tracking: null, cents: null },
  ];
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, labelStatus: "PURCHASED" });
  pending.items[0].quantity = 2;
  const view = async (kind, overrides) => (await detail(kind, { ...pending, ...overrides }, null, undefined, parcels)).html;
  const seller = await view("seller");
  assert.match(seller, /Download label 1/);
  assert.match(seller, /label\?package=box1/);
  assert.match(await view("seller", { sellerRefundState: "RECORDED", sellerRefundAmountCents: 500 }), /Download label 1/);
  const disconnected = await view("seller", { deauthorizedReviewHold: true });
  assert.match(disconnected, /Staff must review payout and fulfillment/);
  for (const html of [await view("buyer"), await view("seller", { sellerRefundState: "PROCESSING" }),
    disconnected,
    await view("seller", { sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500 }),
    await view("seller", { labelStatus: "VOIDED" }),
    await view("seller", { sellerRefundState: "AMBIGUOUS" })]) {
    assert.match(html, /1 of 2 packages prepared/);
    assert.match(html, /tracknum=BOX1/);
    assert.doesNotMatch(html, /Download label|label\?package=|tracking-fixture/);
  }
});

test("a postage hold gives the buyer a direct support path even when the maker is reachable", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-11T12:00:00Z") });
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, labelStatus: "PURCHASED", caseOpenLabelBlocked: true });
  for (const sellerUserId of ["maker", null]) {
    for (const estimatedDeliveryDate of [pending.estimatedDeliveryDate, null, new Date("2026-11-15T12:00:00Z")]) {
      const { html } = await detail("buyer", { ...pending, sellerUserId, estimatedDeliveryDate });
      assert.match(html, /can’t open a case on this order right now/i);
      assert.match(html, /href="\/support"[^>]*>Contact Grainline support<\/a> with your order number/);
      assert.equal(html.includes("/messages/new?to=maker"), !!sellerUserId);
      assert.doesNotMatch(html, /You can open a case on eligible orders/);
    }
  }
  for (const patch of [{ caseOpenLabelBlocked: false }, { sellerRefundState: "PROCESSING" },
    { estimatedDeliveryDate: new Date("2026-09-01") }]) {
    const { html } = await detail("buyer", { ...pending, ...patch });
    assert.doesNotMatch(html, /can’t open a case on this order right now/i);
  }
});

test("replacement tracking takes the original box position without reviving a voided label", async () => {
  const shipped = order({ labelStatus: "PURCHASED" });
  shipped.items[0].quantity = 2;
  const parcels = [
    { id: "box1", itemId: "item", unit: 1, carrier: "UPS", tracking: "VOID", cents: 6100, voided: true },
    { id: "box2", itemId: "item", unit: 2, carrier: "UPS", tracking: "GOOD", cents: 6100 },
  ];
  const replacement = await detail("seller", shipped, null, undefined, parcels);
  assert.equal(replacement.trackingForm.packageId, "box1");
  assert.deepEqual(replacement.trackingForm.usedTracking, ["GOOD"]);
  const view = async kind => (await detail(kind, shipped, null, undefined, parcels)).html;
  for (const kind of ["buyer", "seller"]) {
    const html = await view(kind);
    assert.match(html, /1 of 2 packages prepared/);
    assert.match(html, /Label voided or reconciled/);
    assert.doesNotMatch(html, /VOID|label\?package=box1|tracking-fixture/);
    assert.match(html, /tracknum=GOOD/);
    assert.equal(html.includes("Download label 2"), kind === "seller");
  }
  const held = await detail("seller", shipped, null, { status: "needs_review", amountCents: null }, parcels);
  assert.doesNotMatch(held.html, /Save replacement tracking|Download label|Replacement tracking needed/);
  assert.match(held.html, /tracknum=GOOD/);
  Object.assign(parcels[0], { replacement: true, tracking: "NEW" });
  for (const kind of ["buyer", "seller"]) {
    const html = await view(kind);
    assert.match(html, /2 of 2 packages prepared/);
    assert.match(html, /Replacement · UPS/);
    assert.match(html, /tracknum=NEW/);
    assert.doesNotMatch(html, /label\?package=box1|tracking-fixture/);
  }
});

test("purged shipping details cannot fall back to legacy seller fulfillment after package removal", async () => {
  for (const fulfillmentStatus of ["PENDING", "SHIPPED"]) {
    const fixture = order({ fulfillmentStatus, shippedAt: fulfillmentStatus === "PENDING" ? null : new Date(),
      labelStatus: "PURCHASED", buyerDataPurgedAt: new Date(), shipToLine1: null,
      shipToCity: null, shipToState: null, shipToCountry: null, trackingCarrier: null, trackingNumber: null });
    const { html } = await detail("seller", fixture, null, undefined, []);
    assert.match(html, /Shipping details purged/);
    if (fulfillmentStatus === "PENDING") {
      assert.match(html, /Contact support before shipping/);
      assert.doesNotMatch(html, /New order|Ships in/);
    } else {
      assert.match(html, /Shipped/);
    }
    assert.doesNotMatch(html, /Fulfillment actions|Enter tracking manually|Waiting for buyer delivery confirmation/);
  }
});

test("a single box keeps unfamiliar carrier tracking on the order page as text", async () => {
  const packages = [{ id: "one", itemId: "item", unit: 1, carrier: "Local Pickups", tracking: "LOCAL123", cents: null }];
  for (const kind of ["buyer", "seller"]) {
    const { html } = await detail(kind, order(), null, undefined, packages);
    assert.match(html, /1 of 1 package prepared/);
    assert.match(html, /LOCAL123/);
    assert.doesNotMatch(html, /different days|href="[^"]*LOCAL123|tracking-fixture/);
    const legacy = await detail(kind, order({ trackingCarrier: "Local Pickups", trackingNumber: "LOCAL123" }));
    assert.match(legacy.timelineHtml, /LOCAL123/);
    assert.doesNotMatch(legacy.html, /href="[^"]*LOCAL123/);
  }
});

for (const kind of ["buyer", "seller"]) {
  test(kind + ": partial orders identify the prepared and outstanding pieces without claiming delivery", async () => {
    const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, labelStatus: "PURCHASED" });
    const first = pending.items[0];
    pending.items.push({ ...first, id: "shelf", quantity: 2, selectedVariants: [{ optionLabel: "Walnut" }],
      snapshot: { ...first.snapshot, title: "Shelf" } });
    const boxes = [
      { id: "one", itemId: first.id, unit: 1, carrier: "UPS", tracking: "TRAY123", cents: 600 },
      ...[1, 2].map(unit => ({ id: "s" + unit, itemId: "shelf", unit, carrier: null, tracking: null, cents: null })),
    ];
    const { html } = await detail(kind, pending, null, undefined, boxes);
    const summary = html.split("Order progress")[0];
    assert.match(summary, /1 of 3 packages prepared/);
    assert.match(summary, /href="#package-tracking"/);
    assert.match(html, /id="package-tracking"/);
    assert.doesNotMatch(summary, /New order|Your maker is on it|On its way/);
    assert.match(html, /Package 1 · Tray/);
    assert.match(html, /Packages 2–3 · Shelf · Walnut/);
    assert.match(html, /Awaiting shipment/);
    assert.match(html, /tracknum=TRAY123/);
    assert.doesNotMatch(html, /Received your order|tracking-fixture/);
    if (kind === "buyer") assert.doesNotMatch(html, /Download label|label[?]package/);
    else assert.match(html, /Package 2 of 3/);
    const held = await detail(kind, { ...pending, sellerRefundState: "PROCESSING" }, null, undefined, boxes);
    assert.match(held.html, /On hold/);
    assert.doesNotMatch(held.html, /Awaiting shipment|Fulfillment actions|Download label/);
    assert.match(held.html, /tracknum=TRAY123/);
  });

  test(kind + ": a voided label keeps shipment history without promising transit or a new arrival date", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
    const boxes = [{ id: "one", itemId: "item", unit: 1, carrier: "UPS", tracking: "OLD123", cents: 600, voided: true }];
    const shipped = order({ labelStatus: "VOIDED", reviewNeeded: true });
    const view = () => detail(kind, shipped, null, undefined, boxes);
    const { html, timelineHtml } = await view();
    assert.match(html, /Replacement tracking needed|Tracking unavailable/);
    assert.match(timelineHtml, /Original estimate: Nov 10, 2026/);
    assert.doesNotMatch(html, /On its way|In transit|Waiting for buyer delivery confirmation|Estimated delivery|OLD123/);
    Object.assign(boxes[0], { replacement: true, tracking: "NEW123" });
    const updated = await view();
    assert.match(updated.html, /tracknum=NEW123/);
    assert.doesNotMatch(updated.html, /Replacement tracking needed|In transit|Estimated delivery|OLD123/);
    assert.match(updated.timelineHtml, /Original estimate: Nov 10, 2026/);
  });
}

test("label holds on shipped orders preserve tracking without offering a dead download link", async () => {
  const parcels = [{ id: "box", itemId: "item", unit: 1, carrier: "UPS", tracking: "BOX1", cents: 6100 }];
  for (const packages of [[], parcels]) {
    const render = async (changes = {}, refund) => (await detail("seller",
      order({ labelStatus: "PURCHASED", ...changes }), null, refund, packages)).html;
    const link = /href="\/api\/orders\/order-fixture\/label/;
    assert.match(await render(), link);
    assert.match(await render({ sellerRefundState: "RECORDED", sellerRefundAmountCents: 500 }), link);
    for (const html of [
      await render({ labelDownloadAllowed: false }),
      await render({ sellerRefundState: "PROCESSING" }),
      await render({ sellerRefundState: "AMBIGUOUS" }),
      await render({}, { status: "pending", amountCents: 5500 }),
      await render({}, { status: "pending", amountCents: null }),
      await render({ sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500 },
        { status: "refunded", amountCents: 500 }),
      await render({}, { status: "needs_review", amountCents: 500 }),
      await render({ sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500 }),
    ]) {
      assert.doesNotMatch(html, link);
      assert.match(html, packages.length ? /tracknum=BOX1/ : /tracking-fixture/);
    }
  }
});

test("an open case on an unfinished order pauses label printing without losing tracking", async () => {
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, labelStatus: "PURCHASED" });
  const activeCase = { id: "case", status: "UNDER_REVIEW", reason: "OTHER" };
  const boxes = [
    { id: "one", itemId: "item", unit: 1, carrier: "UPS", tracking: "GOOD123", cents: 6100 },
    { id: "two", itemId: "item", unit: 2, carrier: null, tracking: null, cents: null },
  ];
  pending.items[0].quantity = 2;
  for (const kind of ["buyer", "seller"]) {
    const { html } = await detail(kind, pending, null, undefined, boxes, activeCase);
    assert.match(html, /This order has an open case/);
    assert.match(html, /On hold/);
    assert.doesNotMatch(html, /To ship|Preparing|Estimated delivery/);
    assert.match(html, /tracknum=GOOD123/);
    assert.doesNotMatch(html, /Download label|Get label rates|Awaiting shipment|Received your order/i);
  }
  const legacy = await detail("seller", pending, null, undefined, [], activeCase);
  assert.match(legacy.html, /tracknum=tracking-fixture/);
  assert.doesNotMatch(legacy.html, /Download label|Get label rates/i);
});

test("large pending quantities group only adjacent units of the same piece and preserve package numbers", async () => {
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, labelStatus: "PURCHASED" });
  pending.items[0].quantity = 99;
  const boxes = Array.from({ length: 99 }, (_, i) => ({
    id: "box" + i, itemId: "item", unit: i + 1, carrier: null, tracking: null, cents: null,
  }));
  const { html } = await detail("buyer", pending, null, undefined, boxes);
  assert.match(html, /Packages 1–99 · Tray/);
  assert.equal(html.match(/Awaiting shipment/g)?.length, 1);
  assert.doesNotMatch(html, /View packages/);
  Object.assign(boxes[0], { carrier: "UPS", tracking: "TRACK123", cents: 6100 });
  const active = await detail("seller", pending, null, undefined, boxes);
  assert.match(active.html, /Packages 2–99 · Tray/);
  assert.match(active.html, /Package 2 of 99/);
  assert.match(active.html, /Get label rates/);
  assert.equal(active.html.match(/Download label/g)?.length, 1);
});

test("neither participant is told to check tracking if no number is available", async () => {
  for (const kind of ["buyer", "seller"]) {
    const result = await detail(kind, order({ trackingNumber: null, trackingCarrier: null }));
    assert.doesNotMatch(result.html, /Check tracking|In transit|On its way/);
    assert.match(result.html, /Marked shipped/);
  }
});

test("the next box shows gross label purchases, voided amounts and missing outside postage only to the maker", async () => {
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, labelStatus: "PURCHASED", shippingAmountCents: 12200 });
  pending.items[0].quantity = 4;
  const boxes = [
    { id: "one", itemId: "item", unit: 1, carrier: "UPS", tracking: "TRACK1", cents: 6100 },
    { id: "two", itemId: "item", unit: 2, carrier: "Other", tracking: "TRACK2", cents: null },
    { id: "three", itemId: "item", unit: 3, carrier: "UPS", tracking: "TRACK3", cents: 6200, voided: true, replacement: true },
    { id: "four", itemId: "item", unit: 4, carrier: null, tracking: null, cents: null },
  ];
  const { html: seller, trackingForm } = await detail("seller", pending, null, undefined, boxes);
  assert.equal(trackingForm.packageId, "four");
  assert.deepEqual(trackingForm.usedTracking, ["TRACK1", "TRACK2", "TRACK3"]);
  assert.match(seller, /Buyer paid \$122\.00 for all packages/);
  assert.match(seller, /Grainline labels so far: \$123\.00/);
  assert.match(seller, /includes \$62\.00 in voided labels before any credits/);
  assert.match(seller, /Postage bought elsewhere is excluded/);
  const buyer = (await detail("buyer", pending, null, undefined, boxes.map(box => ({ ...box, cents: null })))).html;
  assert.doesNotMatch(buyer, /Grainline labels|Postage bought elsewhere|\$123\.00|\$62\.00/);
  boxes[2] = { ...boxes[2], voided: false, replacement: false };
  const outside = (await detail("seller", pending, null, undefined, boxes)).html;
  assert.doesNotMatch(outside, /voided labels/);
  assert.match(outside, /Postage bought elsewhere is excluded/);
});

test("the same snapshot preserves unresolved actions and a new box or refund gets fresh controls", async () => {
  const fixture = order({ fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null });
  fixture.items[0].quantity = 2;
  const boxes = [1, 2].map(unit => ({ id: "box" + unit, itemId: "item", unit, carrier: null, cents: null }));
  const view = () => detail("seller", fixture, null, undefined, boxes);
  const unpaid = await detail("seller", { ...fixture, paidAt: null }, null, undefined, boxes);
  assert.doesNotMatch(unpaid.html, /Get label rates|Save package tracking|Refund in full|Fulfillment actions/);
  const before = await view();
  assert.ok(before.actionKey);
  for (const action of ["Save package tracking", "Get label rates", "Refund in full"]) {
    assert.ok(before.html.includes(action), action);
  }
  assert.equal((await view()).actionKey, before.actionKey);
  boxes[0].carrier = "UPS";
  const next = await view();
  assert.notEqual(next.actionKey, before.actionKey);
  assert.match(next.html, /Package 2 of 2/);
  fixture.sellerRefundState = "PROCESSING";
  const held = await view();
  assert.notEqual(held.actionKey, next.actionKey);
  assert.doesNotMatch(held.html, /Get label rates|Save package tracking/);
});

for (const kind of ["buyer", "seller"]) {
  test(kind + " pauses new handoffs for refund review but retains tracking in transit", async () => {
    for (const amountCents of [null, 500]) {
      const outcome = { status: "needs_review", amountCents };
      for (const fulfillmentStatus of ["PENDING", "READY_FOR_PICKUP"]) {
        const fixture = order({ fulfillmentStatus, shippedAt: null, trackingNumber: null,
          fulfillmentMethod: fulfillmentStatus === "PENDING" ? "SHIPPING" : "PICKUP" });
        const { html, props } = await detail(kind, fixture, null, outcome);
        assert.equal(props.fulfillmentStopped, true);
        assert.match(html, /On hold/);
        assert.doesNotMatch(html, /Get label rates|Mark shipped|Fulfillment actions|set a time|coordinate pickup|Fully refunded/);
      }
      const transit = await detail(kind, order(), null, outcome);
      assert.match(transit.timelineHtml, /tracking-fixture/);
      assert.doesNotMatch(transit.html, /Confirm delivery|Received your order/);
    }
  });
}

for (const kind of ["buyer", "seller"]) {
  test(kind + " never reports a completed refund when payment confirmation is missing", async () => {
    for (const [fields, outcome] of [
      [{}, { status: "pending", amountCents: 500 }],
      [{}, { status: "succeeded", amountCents: 500 }],
      [{ sellerRefundState: "RECORDED", sellerRefundAmountCents: 500 }, null],
      [{ sellerRefundState: "PROCESSING" }, null],
    ]) {
      const result = await detail(kind, order({ paidAt: null, ...fields }), null, outcome);
      assert.doesNotMatch(result.html, /Refund issued|has been issued|Net total|−\$5|Fully refunded|Partially refunded|Try the refund again/);
      assert.match(result.html, /Refund needs review/);
      assert.match(result.timelineHtml, /tracking-fixture/);
    }
  });
}

test("buyer detail withholds pickup and net totals on invalid refund evidence", async () => {
  const fixture = order({
    fulfillmentMethod: "PICKUP", fulfillmentStatus: "READY_FOR_PICKUP",
    trackingNumber: null, shippedAt: null,
  });
  for (const outcome of [{ amountCents: 5500, currency: "eur" }, { amountCents: 5501 },
    { amountCents: null }, { amountCents: 0 }]) {
    const { html, props } = await detail("buyer", fixture, null, { status: "succeeded", ...outcome });
    assert.equal(props.fulfillmentStopped, true);
    assert.match(html, /Refund needs review/);
    assert.doesNotMatch(html, /Picked up your order|Net total|Refund issued|set a time|coordinate pickup|Fully refunded|Partially refunded/i);
  }
  const { html } = await detail("buyer", { ...fixture, reviewNeeded: true });
  assert.match(html, /Order under review/);
  assert.match(html, /Picked up your order/);
  assert.doesNotMatch(html, /set a time|coordinate pickup|awaiting confirmation/i);
});

test("maker detail withholds fulfillment on inconsistent refund evidence without hiding tracking", async () => {
  const fixture = order({ sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500 });
  for (const outcome of [
    { status: "succeeded", currency: "eur", amountCents: 5500 },
    { status: "succeeded", amountCents: 500 },
    { status: "refunded", amountCents: 500 },
  ]) {
    const waiting = await detail("seller", {
      ...fixture, fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
    }, null, outcome);
    assert.match(waiting.html, /On hold/);
    assert.doesNotMatch(waiting.html, /Refund issued|Fully refunded|Fulfillment actions|Overdue:|Ship by/);
    const shipped = await detail("seller", fixture, null, outcome);
    assert.match(shipped.timelineHtml, /tracking-fixture/);
    assert.doesNotMatch(shipped.html, /Refund issued|Fully refunded|Try the refund again/);
  }
});

test("a staff review pauses maker preparation without inventing a refund", async () => {
  const result = await detail("seller", order({
    reviewNeeded: true, fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
    processingDeadline: new Date("2026-12-01T12:00:00Z"),
  }));
  assert.match(result.html, /Order under review/);
  assert.match(result.html, /Contact support before preparing/);
  assert.doesNotMatch(result.html, /Fulfillment actions|Refund processing|Refund issued|Ship by|Overdue:/);
});

test("a pending order with one voided label allows only the replacement tracking repair during staff review", async () => {
  const pending = order({ fulfillmentStatus: "PENDING", reviewNeeded: true, labelStatus: "PURCHASED",
    shippedAt: null, trackingNumber: null });
  pending.items[0].quantity = 3;
  const boxes = [
    { id: "one", itemId: "item", unit: 1, carrier: "UPS", tracking: "OLD123", cents: 600, voided: true },
    { id: "two", itemId: "item", unit: 2, carrier: "UPS", tracking: "GOOD123", cents: 600 },
    { id: "three", itemId: "item", unit: 3, carrier: null, tracking: null, cents: null },
  ];
  const view = async overrides => (await detail("seller", { ...pending, ...overrides }, null, undefined, boxes)).html;
  const repair = await view({});
  assert.match(repair, /Save replacement tracking/);
  assert.match(repair, /tracknum=GOOD123/);
  assert.doesNotMatch(repair, /Get label rates|Download label|Already shipped this box|OLD123|Ship by/);
  for (const extra of [
    { labelHeld: true }, { buyerDataPurgedAt: new Date() },
    { sellerRefundState: "PROCESSING" }, { sellerRefundState: "AMBIGUOUS" },
    { sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500 },
    { fulfillmentStatus: "SHIPPED", shippedAt: new Date(), sellerRefundState: "PROCESSING" },
  ]) {
    assert.doesNotMatch(await view(extra), /Save replacement tracking|Get label rates|Download label|Replacement tracking needed/);
  }
  Object.assign(boxes[0], { replacement: true, tracking: "NEW123" });
  assert.doesNotMatch(await view({}), /Save replacement tracking|Get label rates|Download label|Already shipped this box/);
});

test("maker order detail agrees with paused Sales rows, including pickup", async () => {
  const pending = { fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
    processingDeadline: new Date("2026-11-03T12:00:00Z") };
  for (const fulfillmentMethod of ["SHIPPING", "PICKUP"]) {
    const item = order({ ...pending, fulfillmentMethod });
    for (const view of [
      await detail("seller", { ...item, paidAt: null }),
      await detail("seller", { ...item, deauthorizedReviewHold: true }),
      await detail("seller", item, null, undefined, [], { id: "case", status: "PENDING_CLOSE", reason: "OTHER" }),
    ]) {
      assert.match(view.html, /On hold/);
      assert.doesNotMatch(view.html, /To ship|To get ready|To prepare|Waiting for the buyer|Ship by|New order|Estimated delivery|Coordinate pickup|Get label rates|Overdue:/i);
    }
  }
  const purged = await detail("seller", order({ ...pending, buyerDataPurgedAt: new Date(),
    shipToLine1: null, shipToCity: null, shipToState: null, shipToCountry: null }));
  assert.match(purged.html, /On hold/);
  assert.doesNotMatch(purged.html, /To ship|To get ready|Estimated delivery to buyer/);
});

test("buyer detail pauses pickup and shipping advice without erasing history", async () => {
  for (const [fulfillmentMethod, fulfillmentStatus] of [["PICKUP", "READY_FOR_PICKUP"], ["SHIPPING", "PENDING"]]) {
    for (const extra of [{ paidAt: null }, { deauthorizedCaseAccess: true }]) {
      const view = await detail("buyer", order({ fulfillmentMethod, fulfillmentStatus, shippedAt: null,
        trackingNumber: null, ...extra }));
      assert.match(view.html, /On hold/);
      assert.doesNotMatch(view.html, /Coordinate pickup|>Ready for pickup|Preparing|Your maker is on it|Estimated delivery/i);
    }
  }
});

const noStreetAddress = { shipToLine1: null, shipToCity: null, shipToState: null,
  shipToCountry: null, shipToPostalCode: null };
for (const kind of ["buyer", "seller"]) {
  test(kind + ": a legacy shipment stays shipped after address retention", async () => {
    const { html, timelineHtml } = await detail(kind, order({ ...noStreetAddress, fulfillmentMethod: null,
      shippingTitle: "Parcel Pickup Point", shippingAmountCents: 0, buyerDataPurgedAt: new Date() }));
    assert.match(html, /Shipping details purged/);
    assert.match(timelineHtml, /Shipped/);
    assert.doesNotMatch(html, /Local pickup|[Cc]oordinate pickup|[Rr]eady for pickup|Picked up your order|Download label/);
    if (kind === "buyer") assert.match(html, /Received your order/);
  });

  test(kind + ": totals name pickup once and retain carrier detail only for shipping", async () => {
    const option = { shippingTitle: "Local Pickup (Free)", shippingAmountCents: 0, shippingCarrier: "Old carrier", shippingService: "Old service" };
    const pickup = await detail(kind, order({ ...option, fulfillmentMethod: "PICKUP", fulfillmentStatus: "PICKED_UP" }));
    assert.match(pickup.html, /items subtotal[^]*?>Local pickup</i);
    assert.doesNotMatch(pickup.html, /Shipping · Local Pickup|Old carrier|Old service/);
    const delivery = await detail(kind, order({ ...option, shippingTitle: "Ground" }));
    assert.match(delivery.html, /Shipping · Ground/);
    assert.match(delivery.html, /Old carrier Old service/);
  });

  test(kind + ": a rate title cannot authorize pickup or override shipment evidence", async () => {
    const legacy = { fulfillmentMethod: null, fulfillmentStatus: "PENDING", shippedAt: null,
      trackingNumber: null, trackingCarrier: null, shippingTitle: "Parcel Pickup Point", shippingAmountCents: 0 };
    const shipping = await detail(kind, order(legacy));
    assert.doesNotMatch(shipping.html, /Local pickup|[Cc]oordinate pickup|Delivery method unconfirmed/);
    assert.match(shipping.html, /Fixture street/);
    assert.match(shipping.html, /Shipping · Parcel Pickup Point/);
    for (const fulfillmentStatus of ["PENDING", "READY_FOR_PICKUP"]) {
      const { html } = await detail(kind, order({ ...legacy, ...noStreetAddress, fulfillmentStatus }));
      assert.match(html, /Delivery method unconfirmed/);
      assert.match(html, /Delivery option/);
      assert.doesNotMatch(html, /Shipping · Parcel Pickup Point/);
      assert.match(html, /Contact support/);
      assert.doesNotMatch(html, /Local pickup|[Cc]oordinate pickup|Picked up your order|Received your order|Fulfillment actions|Enter tracking manually|Get label rates|Ships in|Your maker is on it|Estimated delivery/);
    }
    const pickup = await detail(kind, order({ ...legacy, ...noStreetAddress, fulfillmentStatus: "READY_FOR_PICKUP",
      fulfillmentMethod: "PICKUP", shippingTitle: null }));
    assert.match(pickup.html, /Local pickup/);
    if (kind === "buyer") assert.match(pickup.html, /Picked up your order/);
  });

  test(kind + ": retained package tracking does not depend on a printable address", async () => {
    const boxes = [{ id: "pkg", itemId: "item", unit: 1, carrier: "UPS", tracking: "TRACKBOX", cents: 400 }];
    const { html } = await detail(kind, order({ ...noStreetAddress, labelStatus: "PURCHASED" }), null, undefined, boxes);
    assert.match(html, /TRACKBOX/);
    assert.doesNotMatch(html, /Download label|tracking-fixture/);
    const purged = await detail(kind, order({ ...noStreetAddress, buyerDataPurgedAt: new Date() }), null, undefined, boxes);
    assert.doesNotMatch(purged.html, /TRACKBOX|Download label|tracking-fixture/);
    const stale = await detail(kind, order({ buyerDataPurgedAt: new Date(), labelStatus: "PURCHASED" }), null, undefined, boxes);
    assert.match(stale.html, /Shipping details purged/);
    assert.doesNotMatch(stale.html, /Fixture street|TRACKBOX|Download label/);
  });
}

test("a missing street blocks new postage offers and invalidates the open quote controls", async () => {
  const ready = order({ fulfillmentStatus: "PENDING", shippedAt: null, trackingCarrier: null, trackingNumber: null });
  for (const boxes of [[], [{ id: "one", itemId: "item", unit: 1, carrier: null, tracking: null, cents: null }]]) {
    const before = await detail("seller", ready, null, undefined, boxes);
    assert.match(before.html, /Get label rates/);
    const after = await detail("seller", { ...ready, shipToLine1: null }, null, undefined, boxes);
    assert.notEqual(after.actionKey, before.actionKey);
    assert.match(after.html, /Contact support before buying postage/);
    assert.doesNotMatch(after.html, /Get label rates|Download label/);
    assert.match(after.html, /Already shipped/);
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
      return (await detail(actor, order(), null, undefined, [], activeCase, unavailable, historical)).html;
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
    for (const status of ["UNDER_REVIEW", "CLOSED", "PENDING_CLOSE"]) {
      assert.doesNotMatch(await panel(status, false, true, status === "PENDING_CLOSE"),
        /Escalate to Staff|Mark Resolved|Write a reply/);
    }
  });
}
