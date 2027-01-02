import * as publicPaths from "../src/lib/publicPaths.ts";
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
import { participantOrderItemsFromValue } from "../src/lib/orderParticipantDetailState.ts";

const PackingSlot = () => null;
const root = process.env.ORDER_DATE_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const caseThread = loadWithStubs(source("src/components/CaseThreadActivity.tsx"));
const Link = ({ children, href, className }) => React.createElement("a", { href, className }, children);
const noOperation = () => { throw new Error("No database, provider or navigation operation is allowed in this display fixture"); };

const buyerReceiptForm = loadWithStubs(source("src/components/BuyerReceiptConfirmationForm.tsx"), {
  "next/navigation": { useRouter: () => ({ refresh: noOperation }) },
  "@/components/ConfirmButton": loadWithStubs(source("src/components/ConfirmButton.tsx")),
});

const buyerPrint = loadWithStubs(source("src/components/BuyerPrintOptions.tsx"), {
  react: { ...React, useState: () => [false, () => {}] },
});
const PrintOptions = buyerPrint.default;
const Packing = loadWithStubs(source("src/components/MakerPackingChecklist.tsx"), {
  "./BuyerPrintOptions": buyerPrint,
  react: { ...React, useState: () => [false, () => {}] },
}).default;

const sellerRefundPanel = loadWithStubs(source("src/components/SellerRefundPanel.tsx"), {
  "next/navigation": { useRouter: () => ({ refresh: noOperation }) },
  "@/lib/money": money,
  "@/components/SellerOrderActions": { useSellerOrderActions: () => ({ busy: false }) },
});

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
async function detail(kind, fixtureOrder, onEstimateCheck, outcome, activeCase = null, unavailable = false, historical = false, preflightStatus = activeCase?.status, review = null, reconciliation = false) {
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
    "@/components/LocalDate": { default: LocalDate },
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
    "@/lib/db": { prisma: review ? { review: { findFirst: review.findFirst } } : new Proxy({}, { get: noOperation }) },
    "@/lib/userIdentityAccess": {
      userIdByClerkId: async () => ({ id: actor }),
      userClerkGate: async () => ({ id: actor, role: "USER", ...review?.viewer }),
    },
    "@/lib/orderParticipantDetailAuthority": {
      readBuyerOrderDetail: async (...args) => { reads.push(args); return fixtureOrder; },
      readSellerOrderDetail: async (...args) => { reads.push(args); return fixtureOrder; },
    },
    "@/lib/orderPaymentEventReadAuthority": {
      buyerRefundOutcomes: async () => outcome ? new Map([[fixtureOrder.id, outcome]]) : new Map(),
      sellerRefundOutcomes: async () => outcome ? new Map([[fixtureOrder.id, outcome]]) : new Map(),
    },
    "@/lib/caseReadAuthority": { getVisibleCaseByOrderId: async input => {
      assert.deepEqual(input, { actorUserId: actor, orderId: fixtureOrder.id });
      return activeCase;
    } },
    "@/lib/caseMessageHistory": { findCaseMessageHistoryPage: async () => ({ messages: [], isHistoricalPage: historical }) },
    "@/lib/caseMessagePreflightAuthority": { getCaseMessagePreflight: async () => ({ status: preflightStatus, recipientUnavailableReason: unavailable ? "deleted" : null }) },
    "@/lib/caseActionState": await import("../src/lib/caseActionState.ts"),
    "@/lib/caseMessagingState": await import("../src/lib/caseMessagingState.ts"),
    "@/lib/caseLabels": await import("../src/lib/caseLabels.ts"),
    "@/components/CaseThreadActivity": caseThread,
    "@/components/CaseReplyBox": { default: () => "Write a reply" },
    "@/components/OpenCaseForm": { default: () => "Open case fixture" },
    "@/components/CaseChangedNotice": loadWithStubs("src/components/CaseChangedNotice.tsx"),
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
      "@/components/CaseThreadActivity": caseThread,
      "next/navigation": { useRouter: () => ({ refresh: noOperation }) },
    }),
    "@/components/ImageLightbox": review?.lightbox,
    "@/lib/conversationMessageAuthority": {
      findActorConversationPair: async (viewer, maker) =>
        viewer === "buyer" && maker === "returning-maker" ? { id: "pair:test" } : null,
    },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: "shop" }) },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: async () => ({ manualStripeReconciliationNeeded: reconciliation }) },
    "@/lib/orderNumber": await import("../src/lib/orderNumber.ts"),
    "@/lib/orderItemSnapshot": snapshot, "@/lib/orderTotals": totals,
    "@/lib/orderPaymentPresentation": payment, "@/lib/orderReceiptOfferState": receiptOffer,
    "@/lib/orderReviewHolds": await import("../src/lib/orderReviewHolds.ts"),
    "@/components/MakerPackingChecklist": { default: PackingSlot },
    "@/components/BuyerPrintOptions": { default: PrintOptions },
    "@/components/BuyerReceiptConfirmationForm": buyerReceiptForm,
    "@/components/FulfillmentActionForm": { default: ({ action }) => `Form: ${action}` },
    "@/lib/caseCreateState": caseWindow, "@/lib/fulfillmentLabels": fulfillment,
    "@/lib/sellerFacingUser": sellerFacing, "@/lib/money": money,
    "@/lib/deliveryEstimate": estimateModule,
    "@/lib/publicPaths": { publicListingPath: (id, ...extra) => {
      if (kind !== "buyer") return publicPaths.publicListingPath(id, ...extra);
      assert.deepEqual(extra, []);
      return `/listing/${id}`;
    } },
    "@/components/LocalDate": { default: LocalDate },
    "@/components/OrderTimeline": { default: Timeline },
    "@/components/OrderEmailNumber": loadWithStubs(source("src/components/OrderEmailNumber.tsx")),
    "@/components/LabelSection": loadWithStubs(source("src/components/LabelSection.tsx"), {
      "@/lib/money": money, "@/components/LocalDate": { default: LocalDate },
      "@/components/SellerOrderActions": { useSellerOrderActions: () => ({ busy: false }) },
    }),
    "@/components/SellerOrderActions": { default: React.Fragment },
    "@/components/SellerRefundPanel": sellerRefundPanel,
  }).default;
  const tree = await Page({
    params: Promise.resolve(kind === "buyer" ? { id: fixtureOrder.id } : { orderId: fixtureOrder.id }),
    searchParams: Promise.resolve({}),
  });
  if (activeCase && preflightStatus !== activeCase.status) {
    return { html: renderToStaticMarkup(tree) };
  }
  const timeline = nodes(tree).find(node => node.type === Timeline);
  assert.ok(timeline, "render the actual page's timeline, not reconstructed props");
  const timelineHtml = renderToStaticMarkup(timeline);
  const html = renderToStaticMarkup(tree);
  assert.deepEqual(reads, [[actor, fixtureOrder.id]]);
  assert.deepEqual(fixtureOrder, before, "display must not rewrite the stored estimate or order");
  const print = nodes(tree).find(node => node.type === PrintOptions)?.props;
  const packing = nodes(tree).find(node => node.type === PackingSlot)?.props;
  return { timelineHtml, html, checks, print, packing, props: timeline.props, actions: nodes(tree).find(node => node.props?.canEscalate)?.props };
}

function previews(print) {
  const [receipt, gift] = nodes(PrintOptions(print)).filter(node => node.type === "button");
  return previewTabs([receipt, gift]);
}

function previewTabs(buttons, onPrinted) {
  const saved = globalThis.window;
  const tabs = [];
  try {
    globalThis.window = { open(url, target) {
      assert.equal(url, "about:blank");
      assert.equal(target, "_blank");
      const tab = { text: [], prints: 0, print() { this.prints++; } };
      const doc = tab.document = { documentElement: {}, createElement(tag) {
        const element = { ownerDocument: doc, tag, children: [], append(child) { this.children.push(child); },
          set textContent(value) { if (value) tab.text.push(value); this.text = value; },
          addEventListener(type, handler) { assert.equal(type, "click"); tab.printAction = handler; } };
        if (tag === "main") tab.main = element;
        return element;
      } };
      doc.head = doc.createElement();
      doc.body = doc.createElement();
      tabs.push(tab);
      return tab;
    } };
    for (const button of buttons) button.props.onClick();
    assert.equal(tabs.length, buttons.length);
    for (const tab of tabs) {
      assert.equal(tab.opener, null);
      assert.equal(tab.prints, 0);
      tab.printAction();
      assert.equal(tab.prints, 1);
    }
    onPrinted?.();
    globalThis.window.open = () => null;
    buttons.at(-1).props.onClick();
    assert.equal(tabs.length, buttons.length);
    return tabs;
  } finally {
    if (saved === undefined) delete globalThis.window;
    else globalThis.window = saved;
  }
}

function packingOrder(changes = {}) {
  const base = { id: "tray", listingId: "old-listing", listingLinkAvailable: false, priceCents: 1742,
    quantity: 2, listingSnapshot: { title: "Tray <img>", sellerName: "Hidden maker", imageUrls: [], tags: [], priceCents: 1742 },
    selectedVariants: [{ groupName: "Finish", optionLabel: "Oil", priceAdjustCents: 123 },
      { groupName: "Size", optionLabel: "Large", priceAdjustCents: 0 }] };
  return order({
    fulfillmentStatus: "PENDING", shippedAt: null, reviewNeeded: false, deauthorizedReviewHold: false,
    giftWrapping: false, giftNote: "Hidden gift", sellerNotes: "Hidden notes", buyerDeletedAt: null, buyerDataPurgedAt: null,
    itemsSubtotalCents: 5226,
    items: participantOrderItemsFromValue([base, { ...base, id: "second", quantity: 1, selectedVariants: null }]),
    ...changes,
  });
}

for (const kind of ["buyer", "seller"]) {
  test(`${kind} order rows keep similar titles and long finishes with the right amount`, async () => {
    const [base] = packingOrder().items;
    const items = ["Small", "Large"].map((size, i) => ({
      ...base,
      id: "item-" + i, listingId: "tray-" + i, listingLinkAvailable: i === 0, quantity: i + 1,
      snapshot: { ...base.snapshot, title: "Handmade oak tray with walnut handles · " + size },
      selectedVariants: [{ groupName: "Finish", optionLabel: "HandRubbedNaturalWalnutOilSatinFinish" + size, priceAdjustCents: 0 }],
    }));
    const { html, packing, print } = await detail(kind, packingOrder({ items }));
    const rows = [...html.matchAll(/<li\b.*?<\/li>/gs)].map(match => match[0])
      .filter(row => row.includes("Handmade oak tray"));
    assert.equal(rows.length, 2);
    items.forEach(({ snapshot, quantity, selectedVariants, listingLinkAvailable, listingId }, i) => {
      const option = "Finish: " + selectedVariants[0].optionLabel;
      const amount = i === 0 ? "$17.42" : "$34.84";
      const row = rows[i];
      assert.ok(row.includes(snapshot.title) && row.includes(option));
      assert.ok(row.includes("$17.42 × " + quantity) && row.includes(">" + amount + "</div>"));
      const path = kind === "seller" ? publicPaths.publicListingPath(listingId) : "/listing/" + listingId;
      assert.equal(row.match(/href="([^"]+)"/)?.[1], listingLinkAvailable ? path : undefined);
      if (listingLinkAvailable) assert.match(row, /<a\b[^>]*referrerpolicy="no-referrer"/i);
      assert.match(row, /<div class="[^"]*\bwrap-anywhere\b[^"]*">\s*<(?:a|span)\b/);
      assert.doesNotMatch(row, /\btruncate\b/);
      if (kind === "seller") {
        assert.deepEqual(packing.items[i], { title: snapshot.title, quantity, options: [option] });
      } else {
        assert.equal(print.items[i].options, option);
        assert.equal(print.items[i].amount, amount);
      }
    });
  });
}

test("maker packing preview limits order details to the short number and gift flags", async () => {
  const fixture = packingOrder({ id: "hidden-prefix-aB17xq94" });
  const { packing, print } = await detail("seller", fixture);
  assert.deepEqual(packing, { shortOrderId: "AB17XQ94", giftWrapping: false, hasGiftNote: true, items: [
    { title: "Tray <img>", quantity: 2, options: ["Finish: Oil", "Size: Large"] },
    { title: "Tray <img>", quantity: 1, options: [] },
  ] });
  assert.equal(print, undefined);
  assert.equal((await detail("buyer", fixture)).packing, undefined);
  let blocked = false;
  const Checklist = loadWithStubs(source("src/components/MakerPackingChecklist.tsx"), {
    react: { ...React, useState: () => [blocked, value => { blocked = value; }] },
  }).default;
  const button = nodes(Checklist(packing)).find(node => node.type === "button");
  assert.equal(button.props.children, "Preview packing checklist");
  const [tab] = previewTabs([button]);
  assert.match(renderToStaticMarkup(React.createElement(Checklist, packing)), /Allow pop-ups/);
  assert.equal(tab.document.title, "Workshop packing checklist");
  assert.deepEqual(tab.text.slice(1, -2), [
    "Packing checklist", "Order #AB17XQ94", "Gift note: see the order", "Workshop copy only. Keep this sheet out of the package.",
    "□", "Tray <img>", "Quantity 2", "Finish: Oil", "Size: Large",
    "□", "Tray <img>", "Quantity 1", "No option details shown.",
  ]);
});

test("maker packing preserves internal spacing in recorded monograms beside each quantity", async () => {
  const items = participantOrderItemsFromValue(["A B", "A   B"].map((optionLabel, i) => ({
    id: "item-" + i, listingId: "same-tray", listingLinkAvailable: false, priceCents: 1742, quantity: 2 - i,
    listingSnapshot: { title: "Tray", sellerName: "Hidden maker", imageUrls: [], tags: [], priceCents: 1742 },
    selectedVariants: [{ groupName: "Monogram", optionLabel, priceAdjustCents: 0 }],
  })));
  const { html, packing } = await detail("seller", packingOrder({ items }));
  // The order rows above Preview packing checklist must preserve the same spacing as the sheet.
  const lines = [...html.matchAll(/<li\b.*?<\/li>/gs)].map(match => match[0])
    .filter(line => line.includes("Monogram:"));
  assert.equal(lines.length, 2);
  for (const [index, label] of ["A B", "A   B"].entries()) {
    assert.match(lines[index], /<p class="[^"]*\bwhitespace-pre-wrap\b[^"]*">Monogram:/);
    assert.ok(lines[index].includes("Monogram: " + label + "</p>"));
    assert.ok(lines[index].includes("× " + (2 - index)));
  }
  const Checklist = loadWithStubs(source("src/components/MakerPackingChecklist.tsx"), {
    react: { ...React, useState: () => [false, () => {}] },
  }).default;
  const [tab] = previewTabs([nodes(Checklist(packing)).find(node => node.type === "button")]);
  const rows = tab.main.children.filter(node => node.tag === "section");
  assert.deepEqual(rows.map(row => row.children.map(node => node.text)), [
    ["□", "Tray", "Quantity 2", "Monogram: A B"],
    ["□", "Tray", "Quantity 1", "Monogram: A   B"],
  ]);
  const { print } = await detail("buyer", packingOrder({ items }));
  const [receipt] = previews(print);
  for (const option of ["Monogram: A B", "Monogram: A   B"]) assert.ok(receipt.text.includes(option));
  const receiptCss = receipt.document.head.children.find(node => node.tag === "style").text;
  assert.match(receiptCss, /section small\s*\{[^}]*white-space:\s*pre-wrap\b/);
  // Preserving the text node alone still lets the default stylesheet collapse adjacent spaces.
  const css = tab.document.head.children.find(node => node.tag === "style").text;
  assert.match(css, /section p\s*\{[^}]*white-space:\s*pre-wrap\b/);
});

test("maker packing keeps gift note reminders independent of wrapping and fees", async () => {
  const Checklist = loadWithStubs(source("src/components/MakerPackingChecklist.tsx"), {
    react: { ...React, useState: () => [false, () => {}] },
  }).default;
  for (const [giftWrapping, giftWrappingPriceCents, giftNote, hasGiftNote] of [
    [true, 250, "Hidden gift", true], [true, 0, null, false], [true, null, "Hidden gift", true],
    [false, 250, "Hidden gift", true], [false, 0, null, false], [false, null, "  ", false],
  ]) {
    const fixture = packingOrder({ id: "private-prefix-bF25zx17", giftWrapping, giftWrappingPriceCents, giftNote });
    const { packing } = await detail("seller", fixture);
    const button = nodes(Checklist(packing)).find(node => node.type === "button");
    const [tab] = previewTabs([button]);
    assert.deepEqual(tab.text.slice(1, -2), [
      "Packing checklist", "Order #BF25ZX17",
      ...(giftWrapping ? ["Gift wrapping requested"] : []),
      ...(hasGiftNote ? ["Gift note: see the order"] : []),
      "Workshop copy only. Keep this sheet out of the package.",
      "□", "Tray <img>", "Quantity 2", "Finish: Oil", "Size: Large",
      "□", "Tray <img>", "Quantity 1", "No option details shown.",
    ]);
    assert.deepEqual(Object.keys(packing).sort(), ["giftWrapping", "hasGiftNote", "items", "shortOrderId"]);
    assert.equal(packing.giftWrapping, giftWrapping);
    assert.equal(packing.hasGiftNote, hasGiftNote);
  }
});

test("maker packing skips an unknown wrapping flag instead of guessing from the price", async () => {
  for (const giftWrapping of [null, undefined, "false"]) {
    const { packing } = await detail("seller", packingOrder({ giftWrapping, giftWrappingPriceCents: 250 }));
    assert.equal(packing, undefined);
  }
});

test("maker packing checklist requires a complete pending order without holds or refunds", async () => {
  const check = async (changes, outcome = null, thread = null) =>
    (await detail("seller", packingOrder(changes), undefined, outcome, thread)).packing;
  assert.ok(await check({ fulfillmentMethod: "PICKUP" }));
  assert.equal((await detail("seller", packingOrder(), undefined, null, null, false, false, undefined, null, true)).packing, undefined);
  const [item, second] = packingOrder().items;
  for (const fields of [
    { paidAt: null }, { buyerId: null }, { buyerDeletedAt: new Date() }, { buyerDataPurgedAt: new Date() },
    { reviewNeeded: true }, { reviewNeeded: undefined }, { deauthorizedReviewHold: true }, { items: [] },
    { items: [{ ...item, quantity: 0 }] }, { items: [item, { ...second, snapshot: snapshot.readHistoricalOrderItemSnapshot(null, 0) }] },
    { items: [{ ...item, selectedVariants: [{ groupName: "Size", optionLabel: "  " }] }] },
    ...["DELIVERED", "SHIPPED", "PICKED_UP", "READY_FOR_PICKUP", null].map(fulfillmentStatus => ({ fulfillmentStatus })),
    ...["PROCESSING", "AMBIGUOUS", "RECORDED"].map(sellerRefundState => ({ sellerRefundState })),
  ]) assert.equal(await check(fields), undefined, Object.keys(fields).join());
  for (const status of ["pending", "succeeded", "failed", "needs_review"]) {
    assert.equal(await check({}, { currency: "usd", amountCents: 101, status }), undefined, status);
  }
  const thread = { id: "case", reason: "DAMAGED", createdAt: new Date("2026-11-05"), status: "RESOLVED" };
  assert.ok(await check({}, null, { ...thread, resolution: "DISMISSED" }));
  for (const status of ["OPEN", "IN_DISCUSSION", "PENDING_CLOSE", "UNDER_REVIEW"]) {
    assert.equal(await check({}, null, { ...thread, status }), undefined, status);
  }
  assert.equal((await detail("seller", packingOrder(), undefined, null, thread, true)).packing, undefined);
  for (const resolution of ["REFUND_FULL", "REFUND_PARTIAL"]) {
    assert.equal(await check({}, null, { ...thread, resolution, refundAmountCents: 101 }), undefined);
  }
});

test("a pending order can have a recorded handoff without being eligible for packing", async () => {
  const when = new Date("2026-11-07T12:00:00Z");
  for (const [fulfillmentMethod, field, milestone] of [
    ["SHIPPING", "shippedAt", "Shipped"], ["SHIPPING", "deliveredAt", "Delivered"],
    ["PICKUP", "pickupReadyAt", "Ready for pickup"], ["PICKUP", "pickedUpAt", "Picked up"],
  ]) {
    const fixture = packingOrder({ fulfillmentMethod, estimatedDeliveryDate: null, [field]: when });
    const seller = await detail("seller", fixture);
    assert.equal(seller.packing, undefined, field);
    const buyer = await detail("buyer", fixture);
    assert.ok(buyer.print, "a saved handoff does not prevent a paid receipt");
    assert.match(buyer.html, /Check the order details below for updates/);
    assert.doesNotMatch(buyer.html, /hasn’t been marked|Your maker is on it/);
    for (const page of [buyer, seller]) assert.ok(page.timelineHtml.includes(milestone));
  }
});

test("pending progress describes the missing handoff without promising workshop activity", async () => {
  for (const [fulfillmentMethod, words] of [
    ["PICKUP", "hasn’t been marked as ready for pickup"],
    ["SHIPPING", "hasn’t been marked as shipped"],
    [null, "Check the order details below for updates"],
  ]) {
    const fixture = packingOrder({ fulfillmentMethod, estimatedDeliveryDate: null });
    const buyer = await detail("buyer", fixture);
    assert.ok(buyer.html.includes(words));
    assert.doesNotMatch(buyer.html, /Your maker is on it|in the workshop/);
    const seller = await detail("seller", fixture);
    assert.ok(seller.packing);
    assert.match(seller.html, /href="\/messages\/new\?to=buyer&amp;workspace=workshop"/);
  }
});

test("packing and receipt omit malformed options and never reconstruct missing choices", async () => {
  const row = {
    id: "old", listingId: "delisted", listingLinkAvailable: false, priceCents: 1742, quantity: 3,
    listingSnapshot: { title: "Tray", sellerName: "Hidden maker", imageUrls: [], tags: [], priceCents: 1742 },
    selectedVariants: [{ groupName: "Finish", optionLabel: "Incorrect $42", priceAdjustCents: "42" }],
  };
  assert.throws(() => participantOrderItemsFromValue([{ ...row, quantity: -1 }]), TypeError);
  const items = participantOrderItemsFromValue([row]);
  const fixture = packingOrder({ items });
  const { packing } = await detail("seller", fixture);
  const { print } = await detail("buyer", fixture);
  const [workshop, insert] = previewTabs(nodes(Packing(packing)).filter(n => n.type === "button"));
  assert.ok(workshop.text.includes("No option details shown."));
  assert.ok(insert.text.includes("3 handmade pieces"));
  const [receipt] = previews(print);
  assert.ok(receipt.text.includes(print.total));
  for (const tab of [workshop, receipt, insert]) assert.doesNotMatch(tab.text.join(" "), /Incorrect/);
});

test("buyer and maker gift notes preserve line breaks and wrap long words", async () => {
  const giftNote = "For Rowan,\n" + "walnut".repeat(24) + "\nFrom Linden";
  for (const role of ["buyer", "seller"]) {
    const { html } = await detail(role, order({ giftNote }));
    const note = html.match(/<div class="([^"]+)">Note: “([^”]+)”<\/div>/);
    assert.equal(note?.[2], giftNote, role);
    assert.match(note[1], /\bwhitespace-pre-wrap\b/, role);
    assert.match(note[1], /\bwrap-anywhere\b/, role);
    assert.match(note[1], /\bprint:hidden\b/, role);
    if (role === "seller") assert.match(html, /<section id="seller-notes" class="[^"]*print:hidden/);
  }
});

test("gift insert uses only the packed piece count across wrapping and note combinations", async () => {
  for (const [giftWrapping, giftWrappingPriceCents, giftNote, quantities] of [
    [true, 250, "Hidden gift", [2, 1]], [true, 0, null, [1]], [true, null, "Hidden gift", [3]],
    [false, 250, "Hidden gift", [1]], [false, 0, null, [3]], [false, null, "  ", [2, 1]],
  ]) {
    const fixture = packingOrder({ giftWrapping, giftWrappingPriceCents, giftNote });
    fixture.items = quantities.map((quantity, index) => ({ ...fixture.items[index], quantity }));
    fixture.itemsSubtotalCents = fixture.items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
    const { packing } = await detail("seller", fixture);
    const { print } = await detail("buyer", fixture);
    assert.deepEqual(packing.items.map(item => item.quantity), quantities);
    const count = packing.items.reduce((sum, item) => sum + item.quantity, 0);
    assert.equal(print.pieceCount, count, "match the packing quantities, not the row count");

    // Catch receipt fields used even in metadata or hidden markup.
    const reads = new Set();
    const buttons = nodes(PrintOptions(new Proxy(print, {
      get(target, key) { reads.add(key); return target[key]; },
    }))).filter(node => node.type === "button");
    const button = label => buttons.find(node => node.props.children === label);
    const gift = button("Gift insert");
    const [first] = previewTabs([gift]);
    assert.deepEqual([...reads], ["pieceCount"]);
    const makerButtons = nodes(Packing(packing)).filter(node => node.type === "button");
    const insert = makerButtons.find(node => node.props.children === "Preview gift insert");
    assert.equal(Boolean(insert), giftWrapping || Boolean(giftNote?.trim()));
    if (insert) {
      assert.equal(insert.props.type, "button");
      const [sheet, workshop, retry] = previewTabs([insert, makerButtons[0], insert]);
      assert.deepEqual(sheet.text, first.text);
      assert.deepEqual(retry.text, first.text);
      assert.equal(sheet.document.title, first.document.title);
      assert.equal(workshop.document.title, "Workshop packing checklist");
      assert.ok(workshop.text.includes("Workshop copy only. Keep this sheet out of the package."));
    }
    const [receipt] = previewTabs([button("Printable receipt")]);
    assert.ok(receipt.text.includes(print.total));
    assert.equal(receipt.text.includes("Gift wrapping"), giftWrappingPriceCents > 0);
    if (giftWrappingPriceCents > 0) assert.ok(receipt.text.includes("$2.50"));
    reads.clear();
    const [again] = previewTabs([gift]);
    assert.deepEqual([...reads], ["pieceCount"]);
    assert.equal(first.document.title, "Grainline gift insert");
    assert.deepEqual(first.text.slice(1, -2), [
      "Grainline", "A gift for you", count === 1 ? "One handmade piece" : `${count} handmade pieces`,
      "For help with this gift, please ask the sender to check their order.",
    ]);
    assert.deepEqual(again.text, first.text);
  }
});

test("two gift orders sharing a short number keep their own counts and no prices or recipient details", async () => {
  let blocked = false;
  const Checklist = loadWithStubs(source("src/components/MakerPackingChecklist.tsx"), {
    "./BuyerPrintOptions": buyerPrint,
    react: { ...React, useState: () => [blocked, value => { blocked = value; }] },
  }).default;
  const buttons = [];
  for (const [label, quantity] of [["Alex $42", 2], ["Blair $29", 1]]) {
    const fixture = packingOrder({
      id: `order-${quantity}-sameAB12`, shipToName: label, buyerName: label, giftNote: label + "\nPrivate message",
      giftWrapping: true, giftWrappingPriceCents: 250, itemsSubtotalCents: 2000 * quantity,
    });
    fixture.items = [{ ...fixture.items[0], quantity, priceCents: 2000,
      snapshot: { ...fixture.items[0].snapshot, title: "Tray $19" },
      selectedVariants: [{ groupName: "Name", optionLabel: label, priceAdjustCents: 100 }] }];
    const { packing } = await detail("seller", fixture);
    const { print } = await detail("buyer", fixture);
    const [receipt] = previews(print);
    assert.ok(receipt.text.includes(quantity === 2 ? "$47.50" : "$27.50"));
    assert.ok(receipt.text.includes("Name: " + label));
    const view = () => nodes(Checklist(packing));
    const insert = view().find(n => n.props.children === "Preview gift insert");
    assert.ok(insert);
    buttons.push(insert);
    const [workshop] = previewTabs([view().find(n => n.props.children === "Preview packing checklist")]);
    assert.ok(workshop.text.includes("Name: " + label));
    assert.doesNotMatch(workshop.text.join(" "), /Private message/);
    assert.ok(view().some(n => n.props.role === "alert"));
  }
  const tabs = previewTabs([buttons[1], buttons[0], buttons[1]]);
  assert.deepEqual(tabs.map(t => t.text[3]), ["One handmade piece", "2 handmade pieces", "One handmade piece"]);
  for (const tab of tabs) {
    assert.equal(tab.document.title, "Grainline gift insert");
    assert.doesNotMatch(tab.text.join(" "), /Alex|Blair|Private message|Tray|Fixture street|sameAB12|\$|Maker|Name:|Gift wrapping/);
  }
});

test("a zero-price historical line still counts on both gift inserts and the packing sheet", async () => {
  const items = participantOrderItemsFromValue([["Tray", 1742, 1], ["Spare peg", 0, 2]].map(
    ([title, priceCents, quantity], index) => ({
      id: "line-" + index, listingId: "old-listing-" + index, listingLinkAvailable: false,
      priceCents, quantity, selectedVariants: null,
      listingSnapshot: { title, sellerName: "Workshop", imageUrls: [], tags: [], priceCents },
    }),
  ));
  const order = packingOrder({ items, itemsSubtotalCents: 1742, giftNote: "Private note" });
  const { packing } = await detail("seller", order);
  const { print } = await detail("buyer", order);
  const [sheet, insert] = previewTabs(nodes(Packing(packing)).filter(n => n.type === "button"));
  const [receipt, gift] = previews(print);
  assert.match(sheet.text.join(" "), /Spare peg Quantity 2/);
  assert.match(receipt.text.join(" "), /Spare peg Maker: Workshop 2 × \$0\.00 \$0\.00/);
  assert.ok(receipt.text.includes("$22.42"));
  assert.ok(insert.text.includes("3 handmade pieces"));
  assert.deepEqual(gift.text, insert.text);
  assert.doesNotMatch(gift.text.join(" "), /Tray|Spare peg|Workshop|Private note|\$/);
});

test("buyer print previews isolate the receipt from the price-free gift insert", async () => {
  const item = order().items[0];
  const fixture = order({
    reviewNeeded: false, taxAmountCents: 300, giftWrappingPriceCents: 100, giftNote: "Secret note",
    items: [{ ...item, priceCents: 2000, quantity: 2, listingLinkAvailable: false,
      snapshot: { ...item.snapshot, title: "Tray <img> $20 for Alex", sellerName: "Oak & Ash $12" },
      selectedVariants: [{ groupName: "Name", optionLabel: "Sam $11", priceAdjustCents: 1100 },
        { groupName: "Size", optionLabel: "Large", priceAdjustCents: 0 }] },
    { ...item, id: "second", priceCents: 1000, selectedVariants: null,
      snapshot: { ...item.snapshot, title: "Spoon", sellerName: "Oak & Ash $12" } }],
  });
  const { print } = await detail("buyer", fixture);
  assert.ok(print);
  assert.deepEqual(print.items, [
    { title: "Tray <img> $20 for Alex", maker: "Oak & Ash $12", options: "Name: Sam $11 · Size: Large", quantity: "2 × $20.00", amount: "$40.00" },
    { title: "Spoon", maker: "Oak & Ash $12", options: "", quantity: "1 × $10.00", amount: "$10.00" },
  ]);
  const [receipt, gift] = previews(print);
  assert.deepEqual(receipt.text.slice(5, -2), [
    "Tray <img> $20 for Alex", "Maker: Oak & Ash $12", "Name: Sam $11 · Size: Large", "2 × $20.00", "$40.00",
    "Spoon", "Maker: Oak & Ash $12", "1 × $10.00", "$10.00",
    "Items subtotal", "$50.00", "Delivery", "$5.00", "Tax", "$3.00", "Gift wrapping", "$1.00", "Order total (USD)", "$59.00",
  ]);
  assert.deepEqual(gift.text.slice(1, -2), [
    "Grainline", "A gift for you", "3 handmade pieces", "For help with this gift, please ask the sender to check their order.",
  ]);
  assert.doesNotMatch(gift.text.join(" "), /\$|Alex|Sam|Maker|Oak|Secret|order-fixture|tracking-fixture|Fixture street/);
});

test("buyer print groups the order reference with the heading and keeps the totals together", async () => {
  const { print } = await detail("buyer", order({ reviewNeeded: false, giftWrapping: true, giftWrappingPriceCents: 200 }));
  const [receipt, gift] = previews(print);
  const [heading, items, totals] = receipt.main.children;
  assert.equal(heading.tag, "header");
  assert.ok(heading.children.some(node => node.text === "Order #" + print.reference));
  assert.equal(items.children.length, print.items.length);
  assert.deepEqual(totals.children.map(row => row.children[0].text), [
    "Items subtotal", "Delivery", "Tax", "Gift wrapping", "Order total (USD)",
  ]);
  assert.equal(gift.main, undefined);
});

test("buyer print date matches the viewer’s local order day across UTC midnight", async () => {
  const LocalDate = loadWithStubs(source("src/components/LocalDate.tsx"), {
    react: { ...React, useSyncExternalStore: (_subscribe, snapshot) => snapshot() },
  }).default;
  for (const iso of ["2026-11-01T01:15:00Z", "2026-11-01T23:15:00Z"]) {
    const createdAt = new Date(iso);
    const { print } = await detail("buyer", order({ reviewNeeded: false, createdAt, paidAt: createdAt }));
    const [receipt] = previews(print);
    assert.equal(receipt.text[4], `Placed ${LocalDate({ date: createdAt, dateOnly: true }).props.children}`);
  }
});

test("a buyer keeps a paid receipt unless a pre-event refund claim needs review", async () => {
  const sale = order({
    sellerRefundAmountCents: null, reviewNeeded: false,
    fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
  });
  const clean = await detail("buyer", sale);
  assert.ok(clean.print);
  for (const sellerRefundState of ["PROCESSING", "AMBIGUOUS"]) {
    const review = { currency: "usd", status: null, amountCents: null, evidence: "REVIEW", observedSavedCents: null };
    const held = await detail("buyer", { ...sale, sellerRefundState }, undefined, review);
    assert.match(held.html, /Refund needs review/);
    assert.match(held.html, /On hold/);
    assert.doesNotMatch(held.html, /Refund issued|Fully refunded|Net total/);
    assert.equal(held.print, undefined);
  }
});

test("a buyer sees the first pending refund with or without a Case and no prior amount", async () => {
  const sale = order({
    sellerRefundState: "NONE", sellerRefundAmountCents: null, reviewNeeded: false,
    fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
    itemsSubtotalCents: 1000, shippingAmountCents: 100, taxAmountCents: 50,
  });
  sale.items[0].priceCents = 500;
  sale.items[0].quantity = 2;
  const pending = { currency: "usd", status: "pending", amountCents: 300, evidence: "PENDING", observedSavedCents: null };
  for (const thread of [null, { id: "case", status: "OPEN", reason: "OTHER", refundAmountCents: null }]) {
    const view = await detail("buyer", sale, undefined, pending, thread);
    const text = view.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(text, /Refund processing/);
    assert.match(text, /On hold/);
    assert.match(text, /Refund pending \$3\.00 Total \$11\.50/);
    assert.doesNotMatch(text, /Refund needs review|Refund issued|Net total|\$8\.50/);
    assert.equal(view.print, undefined);
  }
  const changed = await detail("buyer", sale, undefined, { ...pending, observedSavedCents: 300 });
  assert.match(changed.html, /Refund needs review/);
  assert.doesNotMatch(changed.html, /\$3\.00|Refund issued/);
  assert.equal(changed.print, undefined);
});

test("buyer print explains confirmed refunds separately from unconfirmed refunds", async () => {
  for (const [delta, outcome, reason] of [
    ...[100, 5500].map(amount => [{ sellerRefundState: "RECORDED", sellerRefundAmountCents: amount }, null, "because this order has a refund"]),
    [{ sellerRefundState: "AMBIGUOUS" }, null, "while the refund status is unconfirmed"],
    [{ sellerRefundState: "PROCESSING" }, { status: "succeeded", amountCents: 100, currency: "usd" }, "while the refund status is unconfirmed"],
    [{}, { status: "succeeded", amountCents: 100, currency: "cad" }, "while the refund status is unconfirmed"],
    [{}, { status: "pending", amountCents: 100, currency: "usd" }, "while the refund status is unconfirmed"],
  ]) {
    const result = await detail("buyer", order({ reviewNeeded: false, ...delta }), undefined, outcome);
    assert.equal(result.print, undefined);
    assert.ok(result.html.includes(`The printable receipt and gift insert are unavailable ${reason}.`));
  }
});

test("buyer print explains support reviews and open Cases without mislabeling other holds", async () => {
  const thread = { id: "case", reason: "DAMAGED", createdAt: new Date("2026-11-05"), status: "OPEN" };
  for (const [delta, activeCase, reason] of [
    [{ reviewNeeded: true }, null, "while Grainline reviews this order"],
    [{}, thread, "while this order has an open Case"],
    [{}, { ...thread, status: "IN_DISCUSSION" }, "while this order has an open Case"],
    [{}, { ...thread, status: "PENDING_CLOSE" }, "while this order has an open Case"],
    [{}, { ...thread, status: "UNDER_REVIEW" }, "while Grainline reviews this order"],
    [{ paidAt: null }, null, null],
    [{ itemsSubtotalCents: 4500 }, null, null],
    [{}, { ...thread, status: "CLOSED" }, null],
    [{}, { ...thread, status: "RESOLVED", resolution: "DISMISSED" }, null],
  ]) {
    const result = await detail("buyer", order({ reviewNeeded: false, ...delta }), undefined, null, activeCase);
    assert.equal(Boolean(result.print), ["CLOSED", "RESOLVED"].includes(activeCase?.status));
    if (reason) assert.ok(result.html.includes(`The printable receipt and gift insert are unavailable ${reason}.`));
    else assert.doesNotMatch(result.html, /The printable receipt and gift insert are unavailable/);
  }
});

test("buyer print previews need a paid, consistent receipt without a refund or open review", async () => {
  const view = async (delta, outcome, thread) =>
    (await detail("buyer", order({ reviewNeeded: false, ...delta }), undefined, outcome, thread)).print;
  assert.ok(await view({}));
  for (const delta of [
    { paidAt: null }, { reviewNeeded: true }, { fulfillmentStatus: "CANCELLED" }, { items: [] },
    { itemsSubtotalCents: 4500 }, { sellerRefundState: "AMBIGUOUS" }, { sellerRefundState: "PROCESSING" },
    { sellerRefundState: "RECORDED", sellerRefundAmountCents: 100 },
  ]) assert.equal(await view(delta), undefined);
  for (const status of ["failed", "pending", "succeeded"]) {
    assert.equal(await view({}, { status, currency: "usd", amountCents: 5500 }), undefined);
  }
  const thread = { id: "case", reason: "DAMAGED", createdAt: new Date("2026-11-05"), status: "OPEN" };
  assert.equal(await view({}, null, thread), undefined);
  assert.equal(await view({}, null, { ...thread, status: "RESOLVED", resolution: "REFUND_PARTIAL", refundAmountCents: 50 }), undefined);
});

test("order details match email references without changing the receipt or the workshop reference", async () => {
  for (const id of ["one_aB17xq94", "two_aB17xq94", "old_zX17XQ94"]) {
    const fixture = packingOrder({ id });
    const buyer = await detail("buyer", fixture);
    const maker = await detail("seller", fixture);
    for (const page of [buyer, maker]) {
      assert.ok(page.html.includes("#" + id.slice(-8).toUpperCase()));
      assert.match(page.html, /<details[^>]*><summary[^>]*>Matching an older email[?]<\/summary><p>Older emails used #17XQ94/);
    }
    assert.equal(buyer.print.reference, id);
    assert.equal(maker.packing.shortOrderId, id.slice(-8).toUpperCase());
  }
});

test("a delisted piece keeps the buyer’s locked review and maker reply readable on the delivered order", async () => {
  const html = await reviewDetail();
  assert.match(html, /4\.5 out of 5/);
  assert.match(html, /Beautiful grain/);
  assert.match(html, /Open review photo 1, Turned rim/);
  assert.match(html, /Thank you for choosing maple!/);
  assert.match(html, /href="\/account\/reviews\?review=mine"/);
  assert.doesNotMatch(html, /Edit your review|href="\/listing\/listing/);
});

test("completed buyer receipts explain a fresh choice without copying old options or gifts", async () => {
  const receipt = order({ fulfillmentStatus: "DELIVERED", giftNote: "Original gift", giftWrapping: true });
  const { html } = await detail("buyer", receipt);
  assert.match(html, /Buying again.*current price.*Choose options again.*Gift details won’t carry over/);
  const links = [...html.matchAll(/<a href="(\/listing\/[^"]+)"([^>]*)>/gi)];
  assert.equal(links.length, 1);
  assert.equal(links[0][1], "/listing/listing");
  assert.match(links[0][2], /referrerpolicy="no-referrer"/i);
  assert.match(links[0][2], /\bunderline\b/);
  assert.match(html, /Original gift/);
  const pickup = order({ fulfillmentStatus: "PICKED_UP", fulfillmentMethod: "PICKUP" });
  const ordinary = (await detail("buyer", pickup)).html;
  assert.match(ordinary, /Buying again/);
  assert.doesNotMatch(ordinary, /Gift details won’t carry over/);
  assert.doesNotMatch(await reviewDetail(), /Buying again/);
  for (const changes of [
    { fulfillmentStatus: "PENDING" }, { reviewNeeded: true }, { paidAt: null },
    { sellerRefundState: "PROCESSING" },
  ]) {
    const result = await detail("buyer", { ...receipt, ...changes });
    assert.doesNotMatch(result.html, /Buying again/);
  }
});

test("the reply timestamp alone locks the buyer editor even if the reply text is unavailable", async () => {
  const html = await reviewDetail({ sellerReply: null, id: "mine:2" });
  assert.match(html, /href="\/account\/reviews\?review=mine%3A2"/);
  assert.match(html, /The maker has replied/);
  assert.doesNotMatch(html, /Edit your review|90-day window/);
});

test("an expired pickup review stays readable without a reply or photo", async () => {
  const html = await reviewDetail({ sellerReply: null, sellerReplyAt: null, photos: [], createdAt: new Date(0) }, {}, "PICKED_UP");
  assert.match(html, /90-day window/);
  assert.match(html, /Beautiful grain/);
  assert.doesNotMatch(html, /Maker replied|Open review photo|Edit your review/);
});

test("an editable review retains its editor and inactive accounts gain no locked detail", async () => {
  const editable = await reviewDetail({ sellerReply: null, sellerReplyAt: null });
  assert.match(editable, /Edit your review/);
  assert.doesNotMatch(editable, /Your rating|Maker replied/);
  for (const html of [
    await reviewDetail({ reviewerAccountActive: false }),
    await reviewDetail({}, { banned: true }),
    await reviewDetail({}, { deletedAt: new Date() }),
  ]) {
    assert.doesNotMatch(html, /Beautiful grain|Open review photo|Thank you for choosing maple|Your rating|Edit your review/);
  }
});

test("review history stays off pending orders and links to available listings stay unchanged", async () => {
  for (const [fulfillmentStatus, available] of [["PENDING", false], ["DELIVERED", true]]) {
    const purchase = order({ fulfillmentStatus });
    purchase.items[0].listingLinkAvailable = available;
    const { html } = await detail("buyer", purchase);
    assert.doesNotMatch(html, /id="reviews"|Manage my reviews|Manage this review/);
    assert.equal(html.includes('href="/listing/listing"'), available);
  }
});

async function reviewDetail(changes = {}, viewer = {}, fulfillmentStatus = "DELIVERED") {
  const purchase = order({ fulfillmentStatus, fulfillmentMethod: fulfillmentStatus === "PICKED_UP" ? "PICKUP" : "SHIPPING" });
  purchase.items[0].listingLinkAvailable = false;
  purchase.items.push({ ...purchase.items[0], id: "second-option" });
  const reads = [];
  const review = {
    viewer,
    lightbox: loadWithStubs(source("src/components/ImageLightbox.tsx"), {
      "@/lib/usePhotoViewerMotion": { usePhotoViewerMotion: () => ({ closeViewer: noOperation }) },
    }),
    async findFirst(query) {
      reads.push(query.where);
      return {
        id: "mine", createdAt: new Date(), updatedAt: new Date(), reviewerAccountActive: true,
        ratingX2: 9, comment: "Beautiful grain", sellerReplyAt: new Date(), sellerReply: "Thank you for choosing maple!",
        photos: [{ id: "photo", url: "/fixture/rim.jpg", altText: "Turned rim" }], ...changes,
      };
    },
  };
  const { html } = await detail("buyer", purchase, null, undefined, null, false, false, undefined, review);
  assert.deepEqual(reads, [{ listingId: "listing", reviewerId: "buyer" }]);
  return html;
}

test("only makers see how the paid order total differs from fees and postage", async () => {
  const render = async (kind, changes = {}, outcome) =>
    (await detail(kind, order(changes), null, outcome)).html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const original = "Your payout may differ from this total because of taxes, fees, refunds or disputes.";
  const shipping = "Postage may differ from the delivery price shown here.";
  const sale = await render("seller", { taxAmountCents: 177, giftWrapping: true, giftWrappingPriceCents: 250 },
    { amountCents: 1500, currency: "usd", status: "succeeded" });
  assert.ok(sale.includes(original), original);
  // No estimated fee or earnings claim between the order total and the buyer refund.
  assert.ok(sale.includes(`Order total $59.27 ${original} ${shipping} Refund issued $15.00`));
  for (const [fulfillmentMethod, fulfillmentStatus] of [
    ["PICKUP", "PENDING"], [null, "PENDING"], [null, "SHIPPED"],
    ["SHIPPING", "READY_FOR_PICKUP"], ["SHIPPING", "PICKED_UP"],
  ]) {
    const local = await render("seller", {
      fulfillmentMethod, fulfillmentStatus, shippingAmountCents: 0, trackingNumber: null, shippedAt: null,
    });
    assert.ok(local.includes(original));
    assert.ok(!local.includes(shipping), `Unexpected postage guidance for ${fulfillmentMethod} ${fulfillmentStatus}`);
  }
  for (const other of [await render("buyer"), await render("seller", { paidAt: null })]) {
    assert.ok(!other.includes(original));
    assert.ok(!other.includes(shipping));
  }
});

for (const kind of ["buyer", "seller"]) {
  test(`${kind}: receipt names the selected delivery option without implying shipment`, async () => {
    for (const [fulfillmentMethod, shippingTitle, shippingAmountCents, expected] of [
      ["PICKUP", "Local Pickup (Free)", 0, "Delivery option · Local Pickup (Free) $0.00"],
      ["SHIPPING", "Flat shipping", 795, "Delivery option · Flat shipping $7.95"],
      ["SHIPPING", "Free shipping", 0, "Delivery option · Free shipping $0.00"],
      [null, null, 0, "Delivery option $0.00"],
    ]) {
      const { html } = await detail(kind, order({
        fulfillmentMethod, shippingTitle, shippingAmountCents, fulfillmentStatus: "PENDING",
        shippedAt: null, trackingNumber: null, trackingCarrier: null,
        giftWrapping: true, giftWrappingPriceCents: 250, taxAmountCents: 177,
      }));
      const receipt = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      assert.ok(receipt.includes(expected), expected);
      assert.match(receipt, /Tax \$1\.77 Gift wrapping \$2\.50/);
      assert.ok(receipt.includes(shippingAmountCents ? "$62.22" : "$54.27"));
    }
  });

  test(`${kind}: timeline and detail agree across midnight on the server`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
    const result = await detail(kind, order({
      shippedAt: new Date("2026-11-05T02:30:00Z"),
      estimatedDeliveryDate: new Date("2026-11-10T02:30:00Z"),
    }));
    assert.match(result.timelineHtml, /<time dateTime="2026-11-05T02:30:00\.000Z">Nov 4, 2026, 8:30 PM<\/time>/);
    assert.match(result.timelineHtml, /Estimated delivery: <time dateTime="2026-11-10T02:30:00\.000Z">Nov 9, 2026<\/time>/);
    assert.match(result.html, /Estimated delivery(?: to buyer)?: <time dateTime="2026-11-10T02:30:00\.000Z">Nov 9, 2026, 8:30 PM<\/time>/);
  });

  test(`${kind}: an on-time shipment still undelivered after its estimate is historical in both places`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
    const result = await detail(kind, order());
    assert.match(result.timelineHtml, /Original estimate: <time [^>]+>Nov 10, 2026<\/time>/);
    assert.doesNotMatch(result.timelineHtml, /Estimated delivery:/);
    assert.doesNotMatch(result.html, /Estimated delivery(?: to buyer)?:/);
    assert.match(result.html, kind === "buyer"
      ? /Marked as shipped on:.*Original estimate: <time [^>]+>Nov 10, 2026<\/time>/
      : /Original estimate:/);
    assert.doesNotMatch(result.html, /original estimate.*has passed/i);
  });

  test(`${kind}: a future estimate stays a forecast without changing tracking or processing context`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
    const result = await detail(kind, order());
    assert.match(result.timelineHtml, /Estimated delivery: <time [^>]+>Nov 10, 2026<\/time>/);
    assert.doesNotMatch(result.timelineHtml, /Original estimate:/);
    assert.match(result.html, /Estimated delivery(?: to buyer)?:/);
    assert.match(result.timelineHtml, /Ships in 3-5 days/);
    assert.match(result.timelineHtml, /https:\/\/www\.ups\.com\/track\?tracknum=tracking-fixture/);
  });

  test(`${kind}: an estimate on the current UTC day has not passed even after its instant`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T23:59:59Z") });
    const result = await detail(kind, order());
    assert.match(result.timelineHtml, /Estimated delivery: <time [^>]+>Nov 10, 2026<\/time>/);
    assert.doesNotMatch(result.html, /Original estimate:|original estimate.*has passed/);
  });

  test(`${kind}: timeline and detail retain the same captured day if rendering crosses UTC midnight`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T23:59:59Z") });
    const result = await detail(kind, order(), count => {
      if (count === 1) t.mock.timers.setTime(new Date("2026-11-11T00:00:01Z").getTime());
    });
    assert.match(result.timelineHtml, /Estimated delivery: <time [^>]+>Nov 10, 2026<\/time>/);
    assert.doesNotMatch(result.html, /Original estimate:|original estimate.*has passed/);
  });

  test(`${kind}: shipment after the estimate remains historical even with an earlier display clock`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
    const result = await detail(kind, order({ shippedAt: new Date("2026-11-15T12:00:00Z") }));
    assert.match(result.timelineHtml, /Original estimate: <time [^>]+>Nov 10, 2026<\/time>/);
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
    assert.match(result.timelineHtml, /Original estimate: <time [^>]+>Nov 10, 2026<\/time>/);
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
    assert.doesNotMatch(html, /(?:Purchase [Ll]abel|Get label rates)<\/button>/);
  });
}

test("no purchased timestamp stays absent", () => {
  assert.doesNotMatch(labelHtml(null), /Purchased:|<time/);
});

test("an invalid purchased timestamp is not rendered as Invalid Date", () => {
  assert.doesNotMatch(labelHtml("not-a-date"), /Invalid Date|dateTime=/);
});

test("the label prompt identifies the buyer's shipping charge separately from postage", () => {
  const html = labelHtml(null, false, null);
  assert.match(html, />Get label rates<\/button>/);
  assert.match(html, /Shipping charged at checkout: \$5\.00/);
  assert.doesNotMatch(html, /Estimated label cost/);
  assert.doesNotMatch(html, /Label purchased|Purchased:/);
});

test("non-purchased terminal labels still do not offer purchase", () => {
  assert.equal(labelHtml(null, false, null, "DELIVERED"), "");
});

test("only the buyer gets building access guidance beside the existing tracking link", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
  for (const trackingCarrier of [" ups ", "USPS", "FedEx", "Fed Ex", "DHL"]) {
    const shipment = order({ trackingCarrier, reviewNeeded: false });
    const { html, timelineHtml } = await detail("buyer", shipment);
    assert.equal(html.match(/building access instructions/g)?.length, 1);
    assert.match(timelineHtml, /Track package.*If available, add building access instructions directly on the carrier’s tracking page\./);
    assert.equal(timelineHtml.match(/<a /g)?.length, 1);
    assert.match(timelineHtml, /tracking-fixture" target="_blank" rel="noopener noreferrer"/);
    assert.doesNotMatch(timelineHtml, /change-delivery|<input|<textarea/);
  }
  assert.doesNotMatch((await detail("seller", order({ reviewNeeded: false }))).html, /building access instructions/);
});

test("the carrier hint requires an unambiguous shipment still in transit", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
  const stamp = new Date("2026-11-05T12:00:00Z");
  for (const change of [
    { fulfillmentMethod: "PICKUP" }, { fulfillmentMethod: null }, { fulfillmentStatus: "PENDING" },
    { fulfillmentStatus: "READY_FOR_PICKUP" }, { fulfillmentStatus: "PICKED_UP" }, { fulfillmentStatus: "DELIVERED" },
    { shippedAt: null }, { shippedAt: new Date("2026-11-07T12:00:00Z") }, { deliveredAt: stamp },
    { pickupReadyAt: stamp }, { pickedUpAt: stamp }, { trackingNumber: null }, { trackingNumber: "  " },
    { trackingCarrier: null }, { trackingCarrier: "Other" }, { trackingCarrier: "UPS / USPS" },
    { reviewNeeded: true }, { sellerRefundState: "AMBIGUOUS" }, { paidAt: null },
  ]) {
    const { html } = await detail("buyer", order({ reviewNeeded: false, ...change }));
    assert.doesNotMatch(html, /building access instructions/, JSON.stringify(change));
  }
});

for (const kind of ["buyer", "seller"]) {
  test(`${kind} shipment evidence keeps checkout and Case dates when a label is created early`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
    const early = order({ reviewNeeded: false, shippedAt: new Date("2026-11-03T12:00:00Z") });
    if (kind === "seller") {
      early.processingDeadline = new Date("2026-11-06T12:00:00Z");
      early.labelStatus = "PURCHASED";
      early.labelPurchasedAt = early.shippedAt;
      early.labelTrackingNumber = early.trackingNumber;
      early.labelCarrier = early.trackingCarrier;
    }
    const { html, timelineHtml } = await detail(kind, early);
    assert.match(timelineHtml, /Estimated delivery: <time dateTime="2026-11-10T12:00:00.000Z"/);
    assert.match(html, /Marked as shipped\. A carrier scan may take time to appear\./);
    assert.doesNotMatch(html, /In transit|On its way|carrier.s problem|carrier&#x27;s problem|could arrive by/);
    assert.match(timelineHtml, /tracknum=tracking-fixture/);
    if (kind === "buyer") {
      assert.match(html, /estimated delivery date of .*<time dateTime="2026-11-10T12:00:00.000Z"/);
      assert.doesNotMatch(html, /Open case fixture/);
    }
  });

  test(`${kind} shipment evidence never implies a carrier scan or delivery from a closed Case`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
    const missing = await detail(kind, order({ trackingNumber: null, trackingCarrier: null }));
    assert.match(missing.html, /No tracking number is available/);
    assert.doesNotMatch(missing.html, /Track package|In transit|On its way|carrier.s problem/);
    for (const status of ["OPEN", "CLOSED"]) {
      const thread = { id: "case", reason: "NOT_RECEIVED", status, resolution: null };
      const { html, timelineHtml } = await detail(kind, order(), null, null, thread);
      assert.match(html, /tracknum=tracking-fixture/);
      assert.match(timelineHtml, /Awaiting delivery/);
      assert.match(timelineHtml, /Original estimate:/);
      assert.doesNotMatch(html, /In transit|On its way|carrier.s problem|>Delivered<|could arrive by|Open case fixture/);
      if (status === "OPEN") assert.match(html, /This order has an open case/);
      if (kind === "buyer") assert.match(html, /Item not received/);
    }
  });

  test(`${kind} shipment evidence hides unrelated tracking on a pickup`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
    const { html } = await detail(kind, order({ fulfillmentMethod: "PICKUP", fulfillmentStatus: "READY_FOR_PICKUP", shippedAt: null }));
    assert.match(html, /Ready for pickup/);
    assert.doesNotMatch(html, /Track package|tracking-fixture|could arrive by|Awaiting delivery/);
  });
}

test("buyer late shipment help points to the existing Case, label or closed-window guidance", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, trackingCarrier: null });
  const render = async changes => {
    const { html, timelineHtml } = await detail("buyer", { ...pending, ...changes });
    assert.match(timelineHtml, /Original estimate:/);
    assert.doesNotMatch(html, /Your maker is on it/);
    assert.match(html, /Original delivery estimate: <time [^>]+>Nov 10, 2026<\/time>\. This order hasn’t been marked as shipped\. <a href="#order-help"/);
    assert.doesNotMatch(html, /The delivery estimate has passed/);
    assert.equal((html.match(/id="order-help"/g) ?? []).length, 1);
    return html.slice(html.indexOf('id="order-help"'));
  };
  const ordinary = await render({ sellerUserId: "returning-maker" });
  assert.match(ordinary, /Submit your case by .*Open case fixture/);
  assert.match(ordinary, /href="\/messages\/pair%3Atest\?workspace=account"/);
  const blocked = await render({ caseOpenLabelBlocked: true });
  assert.match(blocked, /shipping status prevents.*href="\/support".*does not open a case/);
  assert.doesNotMatch(blocked, /Open case fixture/);
  t.mock.timers.setTime(Date.parse("2026-12-10T12:00:00.001Z"));
  const expired = await render({});
  assert.match(expired, /case window for this order closed.*href="\/support"/);
  assert.match(expired, /href="\/messages\/new\?to=maker&amp;workspace=account"/);
  assert.doesNotMatch(expired, /Open case fixture/);
});

test("buyer late shipment notice respects the existing UTC forecast and stronger order states", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T23:59:59Z") });
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, trackingCarrier: null });
  const render = async (changes, thread = null) => (await detail("buyer", { ...pending, ...changes }, null, null, thread)).html;
  const sameDay = await render({});
  assert.match(sameDay, /hasn’t been marked as shipped.*Open case fixture/);
  assert.doesNotMatch(sameDay, /href="#order-help"/);
  t.mock.timers.setTime(Date.parse("2026-11-11T00:00:00Z"));
  assert.match(await render({}), /href="#order-help"/);
  for (const change of [
    { fulfillmentStatus: null }, { fulfillmentMethod: "PICKUP" }, { fulfillmentMethod: null }, { estimatedDeliveryDate: null },
    { paidAt: null }, { shippedAt: new Date("2026-11-06") }, { deliveredAt: new Date("2026-11-09") },
    { sellerRefundState: "PROCESSING" }, { sellerUserId: null }, { deauthorizedCaseAccess: true },
    { caseOpenLabelBlocked: true, reviewNeeded: true },
  ]) {
    assert.doesNotMatch(await render(change), /(?:href="#|id=")order-help"|The delivery estimate has passed|Original delivery estimate:/);
  }
  const existing = await render({}, { id: "case", status: "OPEN", reason: "OTHER" });
  assert.match(existing, /This order has an open case.*id="case-thread"/);
  assert.doesNotMatch(existing, /Open case fixture|href="#order-help"/);
});

test("Message maker opens the existing conversation in the buyer's Account", async () => {
  const { html } = await detail("buyer", order({ sellerUserId: "returning-maker" }));
  assert.match(html, /href="\/messages\/pair%3Atest\?workspace=account"[^>]*>Message maker/);
  assert.doesNotMatch(html, /href="\/messages\/new/);
});

test("a buyer gets support guidance while the pending order's maker is unavailable", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
  for (const fulfillmentMethod of ["SHIPPING", "PICKUP"]) {
    const pending = order({
      fulfillmentMethod, fulfillmentStatus: "PENDING", reviewNeeded: true,
      shippedAt: null, trackingNumber: null, trackingCarrier: null,
      shippingAmountCents: fulfillmentMethod === "PICKUP" ? 0 : 500,
    });
    const reviewOnly = await detail("buyer", pending);
    assert.match(reviewOnly.html, fulfillmentMethod === "PICKUP"
      ? /hasn’t been marked as ready for pickup/ : /hasn’t been marked as shipped/);
    assert.match(reviewOnly.html, /href="\/messages\/new\?to=maker&amp;workspace=account"/);
    const { html } = await detail("buyer", { ...pending, sellerUserId: null });
    assert.match(html, /maker is unavailable for messages/);
    assert.match(html, /href="\/support"/);
    assert.match(html, /Open case fixture/);
    assert.doesNotMatch(html, /Your maker is on it|Preparing|Ships in|Ready for pickup in|Estimated delivery:|coordinate pickup|href="\/messages/);
  }
});

test("pickup readiness survives a maker losing contact access", async () => {
  const ready = order({
    fulfillmentMethod: "PICKUP", fulfillmentStatus: "READY_FOR_PICKUP", reviewNeeded: true,
    shippedAt: null, trackingNumber: null, trackingCarrier: null, shippingAmountCents: 0,
    pickupReadyAt: new Date("2026-11-06T12:00:00Z"),
  });
  const available = await detail("buyer", ready);
  assert.match(available.html, /Message the maker to set a time/);
  assert.match(available.html, /coordinate pickup with you via Messages/);
  const unavailable = await detail("buyer", { ...ready, sellerUserId: null });
  assert.equal(unavailable.timelineHtml, available.timelineHtml);
  assert.match(unavailable.html, /Ready for pickup since/);
  assert.match(unavailable.html, /Contact support for help with pickup/);
  assert.doesNotMatch(unavailable.html, /Message the maker|coordinate pickup|href="\/messages/);
});

test("unavailable maker guidance leaves Case, refund and dispatch history intact", async () => {
  const pending = order({
    sellerUserId: null, fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, trackingCarrier: null,
  });
  const open = await detail("buyer", pending, null, null, { id: "case", status: "OPEN", reason: "OTHER" }, true);
  assert.match(open.html, /This order has an open case/);
  const refund = await detail("buyer", { ...pending, sellerRefundState: "PROCESSING" });
  assert.match(refund.html, /Fulfillment is on hold until the refund/);
  const shipped = await detail("buyer", order({ sellerUserId: null }));
  assert.match(shipped.html, /tracknum=tracking-fixture/);
  for (const { html } of [open, refund, shipped]) assert.doesNotMatch(html, /maker is unavailable for messages/);
});

test("a pending shipment with a purchased label under review offers support without claiming a pause", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
  const pending = order({
    fulfillmentMethod: "SHIPPING", fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
    trackingCarrier: null, caseOpenLabelBlocked: true, deauthorizedCaseAccess: false, reviewNeeded: true,
  });
  const { html } = await detail("buyer", pending);
  assert.match(html, /Shipment has not been confirmed/);
  assert.match(html, /href="\/support"[^>]*>Contact support/);
  assert.match(html, /href="\/messages\/new\?to=maker&amp;workspace=account"/);
  assert.doesNotMatch(html, /Your maker is on it|Open case fixture|Fulfillment is paused|On hold|deauthorized/);

  const ordinary = await detail("buyer", { ...pending, reviewNeeded: false });
  assert.match(ordinary.html, /hasn’t been marked as shipped/);
  const unavailable = await detail("buyer", { ...pending, sellerUserId: null });
  assert.match(unavailable.html, /maker is unavailable for messages/);
  const refund = await detail("buyer", { ...pending, sellerRefundState: "PROCESSING" });
  assert.match(refund.html, /Fulfillment is on hold until the refund/);
  const conflict = await detail("buyer", { ...pending, sellerRefundState: "RECORDED", sellerRefundAmountCents: 500 },
    null, { amountCents: 200, currency: "usd", status: "succeeded" });
  assert.match(conflict.html, /Refund needs review/);
  assert.match(conflict.html, /href="\/support"[^>]*>Contact support/);
  for (const page of [ordinary, unavailable, refund, conflict]) {
    assert.doesNotMatch(page.html, /Shipment has not been confirmed/);
  }
});

test("buyer sees a paused handoff and retains Case access on a deauthorized pending order", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
  const pending = { fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, trackingCarrier: null };
  const ordinary = await detail("buyer", order(pending));
  assert.match(ordinary.html, /hasn’t been marked as shipped/);
  assert.doesNotMatch(ordinary.html, /Open case fixture/);
  for (const fulfillmentMethod of ["SHIPPING", "PICKUP"]) {
    const paused = order({ ...pending, fulfillmentMethod, deauthorizedCaseAccess: true, reviewNeeded: true });
    const { html, timelineHtml } = await detail("buyer", paused);
    assert.match(html, /Fulfillment is paused/);
    assert.match(html, /href="\/support"[^>]*>Contact support/);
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

for (const fulfillmentMethod of ["SHIPPING", "PICKUP"]) {
  test(`seller sees a paused handoff on a deauthorized pending ${fulfillmentMethod} order`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
    const pickup = fulfillmentMethod === "PICKUP";
    const pending = order({
      fulfillmentMethod, fulfillmentStatus: "PENDING", reviewNeeded: true,
      shippedAt: null, trackingNumber: null, trackingCarrier: null,
      shippingAmountCents: pickup ? 0 : 500, processingDeadline: new Date("2026-11-07T12:00:00Z"),
    });
    const reviewOnly = await detail("seller", pending);
    assert.match(reviewOnly.html, pickup ? /Coordinate pickup/ : /Ship by/);
    assert.match(reviewOnly.html, pickup ? /Contact support before handoff/ : /Contact support before shipping/);
    assert.match(reviewOnly.html, pickup ? /Form: ready_for_pickup/ : /Form: shipped/);
    const { html } = await detail("seller", { ...pending, deauthorizedReviewHold: true });
    assert.match(html, /On hold/);
    assert.match(html, /Fulfillment is paused/);
    assert.match(html, /Staff must review payout/);
    assert.doesNotMatch(html, /To ship|To get ready|Ships in|Ship by|Overdue:|Estimated delivery|Ready for pickup|Coordinate pickup/);
    assert.doesNotMatch(html, /(?:Purchase [Ll]abel|Get label rates)|Form: (shipped|ready_for_pickup)/);
  });
}

test("seller deauthorization preserves case, refund, postage and tracking messages", async () => {
  const held = { deauthorizedReviewHold: true, reviewNeeded: true };
  const pending = order({ ...held, fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null });
  const open = await detail("seller", pending, null, undefined, { id: "case", status: "OPEN", reason: "OTHER" });
  assert.match(open.html, /This order has an open case/);
  assert.doesNotMatch(open.html, /To ship|(?:Purchase [Ll]abel|Get label rates)/);
  const processing = await detail("seller", { ...pending, sellerRefundState: "PROCESSING" });
  assert.match(processing.html, /Check the refund status/);
  const refunded = await detail("seller", { ...pending, sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500 });
  assert.match(refunded.html, /Fully refunded\. No fulfillment is needed/);
  assert.doesNotMatch(refunded.html, /On hold/);
  const postage = await detail("seller", { ...pending, labelStatus: "PURCHASED", sellerRefundState: "PROCESSING" });
  assert.match(postage.html, /Do not use this label/);
  const shipped = await detail("seller", order(held));
  assert.match(shipped.html, /tracking-fixture/);
  for (const { html } of [processing, refunded, postage, shipped]) {
    assert.doesNotMatch(html, /Fulfillment is paused/);
  }
});

for (const fulfillmentMethod of ["PICKUP", "SHIPPING"]) {
  test(`an unresolved case pauses seller ${fulfillmentMethod} guidance without hiding the case`, async () => {
    const pending = order({
      fulfillmentMethod, fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
      processingDeadline: new Date("2026-11-03T00:00:00Z"),
    });
    for (const status of ["OPEN", "PENDING_CLOSE", "UNDER_REVIEW"]) {
      const { html } = await detail("seller", pending, null, null, { id: "case", status, reason: "OTHER" });
      assert.match(html, /This order has an open case/);
      assert.match(html, /Shipping, labels and pickup are paused/);
      assert.doesNotMatch(html, /To ship|To get ready|Ships in|Ship by|Overdue:|Estimated delivery|Ready by|Pickup preparation was due|Coordinate pickup|Form: (shipped|ready_for_pickup)/);
    }
    const reopened = await detail("seller", pending, null, null, { id: "case", status: "CLOSED", reason: "OTHER" });
    assert.match(reopened.html, fulfillmentMethod === "PICKUP" ? /Form: ready_for_pickup/ : /Form: shipped/);
  });
}

test("the seller pickup deadline tracks preparation and stops after readiness", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T18:00:00Z") });
  const pickup = order({
    fulfillmentMethod: "PICKUP", fulfillmentStatus: "PENDING", shippingAmountCents: 0,
    shippedAt: null, trackingNumber: null, processingDeadline: new Date("2026-11-09T12:00:00Z"),
  });
  const render = async changes => (await detail("seller", { ...pickup, ...changes })).html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(await render({}), /Ready by Nov 9, 2026/);
  const past = new Date("2026-11-03T12:00:00Z");
  assert.match(await render({ processingDeadline: past }), /Pickup preparation was due Nov 3, 2026/);
  for (const changes of [
    { processingDeadline: null }, { deauthorizedReviewHold: true }, { sellerRefundState: "PROCESSING" },
    { fulfillmentStatus: "READY_FOR_PICKUP", pickupReadyAt: past },
    { fulfillmentStatus: "PICKED_UP", pickupReadyAt: past, pickedUpAt: past },
  ]) {
    assert.doesNotMatch(await render(changes), /Ready by |Pickup preparation was due |Ship by /);
  }
});

for (const status of ["PENDING", "READY_FOR_PICKUP", "SHIPPED"]) {
  test(`seller gets support instead of unavailable buyer contact prompts for ${status}`, async () => {
    const pickup = status !== "SHIPPED";
    const fixture = order({
      fulfillmentMethod: pickup ? "PICKUP" : "SHIPPING", fulfillmentStatus: status,
      buyerDataPurgedAt: null, buyerDeletedAt: null,
      ...(pickup && { shippedAt: null, trackingCarrier: null, trackingNumber: null, shippingAmountCents: 0 }),
      pickupReadyAt: status === "READY_FOR_PICKUP" ? new Date("2026-11-06T12:00:00Z") : null,
    });
    const active = await detail("seller", fixture);
    const unavailable = await detail("seller", { ...fixture, buyerId: null });
    assert.match(active.html, /href="\/messages\/new\?to=buyer&amp;workspace=workshop"/);
    assert.equal(unavailable.timelineHtml, active.timelineHtml);
    assert.doesNotMatch(unavailable.html, /href="\/messages|Over to the buyer|via Messages|Waiting for (the )?buyer|contact the buyer/i);
    assert.match(unavailable.html, /href="\/support"/);
    if (pickup) {
      assert.match(active.html, /Coordinate pickup with the buyer via Messages/);
      assert.match(unavailable.html, /Contact support for help arranging pickup/);
    } else {
      assert.match(unavailable.html, /tracknum=tracking-fixture/);
      assert.match(unavailable.html, /If tracking shows a problem, contact support/);
    }
    if (status === "PENDING") assert.match(unavailable.html, /Form: ready_for_pickup/);
    if (status === "READY_FOR_PICKUP") assert.match(unavailable.html, /Ready for pickup since/);
  });
}

test("completed orders with removed contact details retain their privacy notice", async () => {
  const { html } = await detail("seller", order({
    buyerId: null, buyerName: null, buyerDataPurgedAt: new Date("2026-12-16T12:00:00Z"),
    shipToLine1: null, shipToLine2: null, trackingCarrier: null, trackingNumber: null,
    fulfillmentStatus: "DELIVERED", deliveredAt: new Date("2026-11-09T12:00:00Z"),
  }));
  assert.match(html, /Shipping details purged/);
  assert.match(html, /Seller notes were removed/);
  assert.doesNotMatch(html, /href="\/messages|waiting for buyer|contact support for help arranging pickup/i);
});

async function checkReceiptPrompts(method, fixture, canConfirm, thread = null, outcome = null) {
  const buyer = await detail("buyer", fixture, null, outcome, thread);
  const seller = await detail("seller", fixture, null, outcome, thread);
  assert.equal(buyer.html.includes("Confirm " + method), canConfirm);
  if (method === "pickup") {
    assert.match(seller.html, /Ready for pickup since/);
    assert.equal(seller.html.includes("Waiting for the buyer to confirm pickup"), canConfirm);
    assert.equal(seller.html.includes("Over to the buyer"), canConfirm);
    assert.equal(seller.html.includes("Pickup confirmation is paused"), !canConfirm);
    assert.equal(seller.html.includes("Coordinate pickup with the buyer via Messages"), canConfirm);
    assert.equal(seller.html.includes("to verify pickup before handoff"), !canConfirm);
  } else {
    for (const { html } of [buyer, seller]) assert.match(html, /tracknum=tracking-fixture/);
    assert.match(seller.html, /If tracking shows a problem, contact the buyer or support/);
    assert.equal(seller.html.includes("Waiting for buyer delivery confirmation"), canConfirm);
    assert.equal(seller.html.includes("Delivery confirmation is paused"), !canConfirm);
  }
}

for (const [scenario, caseStatus, refundStatus, canConfirm] of [
  ["normal", null, null, true],
  ["case opened", "OPEN", null, false],
  ["in discussion", "IN_DISCUSSION", null, false],
  ["pending close", "PENDING_CLOSE", null, false],
  ["under review", "UNDER_REVIEW", null, false],
  ["case dismissed", "RESOLVED", null, true],
  ["partial refund pending", "RESOLVED", "pending", false],
  ["partial refund confirmed", "RESOLVED", "succeeded", true],
]) {
  for (const method of ["pickup", "delivery"]) {
    test(`seller ${method} prompts match the buyer confirmation form: ${scenario}`, async () => {
      const fixture = order({
        ...(method === "pickup" ? {
          fulfillmentMethod: "PICKUP", fulfillmentStatus: "READY_FOR_PICKUP", shippingAmountCents: 0,
          shippedAt: null, trackingNumber: null, trackingCarrier: null, pickupReadyAt: new Date("2026-11-06T12:00:00Z"),
        } : {}),
        ...(refundStatus ? { sellerRefundState: "RECORDED", sellerRefundAmountCents: 300 } : {}),
      });
      const thread = caseStatus && {
        id: "case", reason: "NOT_RECEIVED", status: caseStatus, createdAt: new Date("2026-11-13T12:00:00Z"),
        resolution: refundStatus ? "REFUND_PARTIAL" : caseStatus === "RESOLVED" ? "DISMISSED" : null,
        refundAmountCents: refundStatus ? 300 : null,
        resolvedAt: caseStatus === "RESOLVED" ? new Date("2026-11-15T12:00:00Z") : null,
      };
      const outcome = refundStatus && { status: refundStatus, currency: "usd", amountCents: 300 };
      await checkReceiptPrompts(method, fixture, canConfirm, thread, outcome);
    });
  }
}

for (const sellerRefundState of ["PROCESSING", "AMBIGUOUS"]) {
  test("delivery tracking survives a refund claim in " + sellerRefundState, async () => {
    await checkReceiptPrompts("delivery", order({ sellerRefundState }), false);
  });
}

test("conflicting refund amounts keep delivery tracking without a confirmation prompt", async () => {
  const shipped = order({ sellerRefundState: "RECORDED", sellerRefundAmountCents: 300 });
  await checkReceiptPrompts("delivery", shipped, false, null, { status: "succeeded", currency: "usd", amountCents: 500 });
});

test("a dismissed case cannot contradict a separate refund on the seller order", async () => {
  const closed = {
    id: "case", status: "RESOLVED", reason: "OTHER", resolution: "DISMISSED", refundAmountCents: null,
    createdAt: new Date("2026-11-20T12:00:00Z"), resolvedAt: new Date("2026-11-21T12:00:00Z"),
  };
  const delivered = order({ fulfillmentStatus: "DELIVERED", deliveredAt: new Date("2026-11-12T12:00:00Z") });
  for (const [recorded, outcome, expected] of [
    [5500, { amountCents: 5500, currency: "usd", status: "succeeded" }, /Refund issued \$55\.00/],
    [null, { amountCents: 1500, currency: "usd", status: "succeeded" }, /Refund issued \$15\.00/],
    [null, { amountCents: 5500, currency: "usd", status: "pending" }, /Refund processing/],
    [null, null, /Order total \$55\.00/],
  ]) {
    const sale = recorded ? { ...delivered, sellerRefundState: "RECORDED", sellerRefundAmountCents: recorded } : delivered;
    const { html } = await detail("seller", sale, null, outcome, closed);
    const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    assert.match(text, /Case resolved: dismissed/);
    assert.match(text, expected);
    assert.doesNotMatch(text, /No refund was issued/);
    if (!outcome) assert.doesNotMatch(text, /Refund issued|Refund processing/);
  }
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

for (const role of ["seller", "buyer"]) {
  for (const sellerRefundState of ["PROCESSING", "AMBIGUOUS"]) {
    test(`${role} sees reported success separately from an unresolved ${sellerRefundState} refund`, async () => {
      for (const [fulfillmentStatus, amountCents] of [["PENDING", 5500], ["READY_FOR_PICKUP", 1500]]) {
        const fixture = order({
          sellerRefundState, fulfillmentStatus, shippedAt: null, trackingNumber: null,
          fulfillmentMethod: fulfillmentStatus === "PENDING" ? "SHIPPING" : "PICKUP",
          processingDeadline: new Date("2026-11-01T12:00:00Z"),
        });
        const success = { amountCents, status: "succeeded", currency: "usd" };
        const { html } = await detail(role, fixture, null, success);
        assert.match(html, /Stripe reported a successful refund on this order/);
        assert.match(html, /Reported refund/);
        assert.match(html, amountCents === 5500 ? /\$55\.00/ : /\$15\.00/);
        assert.match(html, /On hold/);
        assert.doesNotMatch(html, /Stripe is still processing|Stripe has not confirmed|awaiting confirmation|Refund issued|Net total|Fully refunded|Partially refunded/);
        assert.doesNotMatch(html, /Confirm receipt|Fulfillment actions|Ship by|Overdue:|Coordinate pickup|Try the refund again|Refund in full|(?:Purchase [Ll]abel|Get label rates)/);
        if (role === "seller") {
          assert.match(html, /Do not issue another refund/);
          if (sellerRefundState === "AMBIGUOUS") assert.match(html, /Staff must review/);
        }
      }
    });
  }
}

test("a successful event cannot override a claim, evidence mismatch, or Case messaging restriction", async () => {
  const fixture = order({ sellerRefundState: "PROCESSING", fulfillmentStatus: "PENDING", shippedAt: null });
  const success = { amountCents: 5500, status: "succeeded", currency: "usd" };
  for (const role of ["seller", "buyer"]) {
    const activeCase = {
      id: "case", status: "PENDING_CLOSE", reason: "OTHER", escalateUnlocksAt: new Date("2099-01-01"),
      buyerMarkedResolved: role === "buyer", sellerMarkedResolved: role === "seller",
    };
    const { html } = await detail(role, fixture, null, success, activeCase, true);
    assert.match(html, /Escalate to Staff/);
    assert.doesNotMatch(html, /Write a reply|Mark Resolved|Fulfillment actions|Try the refund again/);
    const conflict = await detail(role, fixture, null, { ...success, currency: "eur" });
    assert.match(conflict.html, /Refund needs review/);
    assert.doesNotMatch(conflict.html, /Stripe reported|Reported refund/);
  }
  const waiting = await detail("seller", fixture, null, { ...success, status: "pending" });
  assert.match(waiting.html, /Refund confirmation pending/);
  assert.doesNotMatch(waiting.html, /Stripe reported|Try the refund again/);
  assert.match((await detail("seller", fixture)).html, /Try the refund again/);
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

for (const kind of ["buyer", "seller"]) {
  test(`${kind} Case discussion shows its exact availability time through the final hour`, async t => {
    const unlock = Date.UTC(2027, 0, 1, 0, 0, 23);
    t.mock.timers.enable({ apis: ["Date"], now: unlock - 30 * 60_000 });
    const discussion = {
      id: "case", status: "IN_DISCUSSION", reason: "OTHER",
      sellerRespondBy: new Date(unlock - 36 * 60 * 60_000), escalateUnlocksAt: new Date(unlock),
    };
    const render = async (unavailable = false, historical = false) =>
      (await detail(kind, order(), null, undefined, discussion, unavailable, historical)).html;
    const exact = discussion.escalateUnlocksAt.toISOString();
    const expected = discussion.escalateUnlocksAt.toLocaleString("en-US", {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
      second: "2-digit", timeZone: "America/Chicago", timeZoneName: "short",
    });
    const label = 'Escalation available on <time dateTime="' + exact + '">' + expected + '</time>';
    for (const remaining of [30 * 60_000, 1]) {
      t.mock.timers.setTime(unlock - remaining);
      const latest = await render();
      assert.equal(latest.match(/Escalation available [^<]+/)?.[0], "Escalation available on ");
      assert.doesNotMatch(latest, /Reply deadline:|Escalate to Staff/);
      assert.ok(latest.includes(label));
      assert.match(latest, /Write a reply/);
    }
    const older = await render(false, true);
    assert.ok(older.includes(label));
    const path = kind === "buyer" ? "orders" : "sales";
    assert.ok(older.includes(`href="/dashboard/${path}/order-fixture#case-thread"`));
    assert.doesNotMatch(older, /Write a reply|Escalate to Staff/);
    const unavailable = await render(true);
    assert.doesNotMatch(unavailable, /Escalation available|Write a reply/);
    assert.match(unavailable, /Escalate to Staff/);
    const noUnlock = { ...discussion, escalateUnlocksAt: null };
    const noDate = await detail(kind, order(), null, undefined, noUnlock);
    assert.doesNotMatch(noDate.html, /Escalation available|Escalate to Staff/);
    const pending = await detail(kind, order(), null, undefined, { ...discussion, status: "PENDING_CLOSE" });
    assert.doesNotMatch(pending.html, /Escalation available|Escalate to Staff/);
    for (const elapsed of [0, 1]) {
      t.mock.timers.setTime(unlock + elapsed);
      const latest = await render();
      assert.doesNotMatch(latest, /Escalation available|Reply deadline:/);
      assert.match(latest, /Escalate to Staff/);
    }
  });
}
for (const minutes of [30, -1]) {
  test("seller Case reply deadline stays precise at " + minutes + " minutes left", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 12, 16, 0, 23) });
    const deadline = new Date(Date.now() + minutes * 60_000);
    const activeCase = { id: "case", status: "OPEN", reason: "OTHER", sellerRespondBy: deadline };
    const render = async unavailable => (await detail("seller", order(), null, undefined, activeCase, unavailable)).html;
    const html = await render(false);
    const expected = deadline.toLocaleString("en-US", {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
      second: "2-digit", timeZone: "America/Chicago", timeZoneName: "short",
    });
    assert.ok(html.includes('Reply deadline: <time dateTime="' + deadline.toISOString() + '">' + expected + '</time>'));
    assert.doesNotMatch(html, /0 hours remaining|Deadline has passed remaining/);
    assert.match(html, /Write a reply/);
    assert.doesNotMatch(await render(true), /Reply deadline:|Write a reply/);
  });
}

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

test("manual shipment history stays visible when postage arrives late", async () => {
  for (const fulfillmentStatus of ["SHIPPED", "DELIVERED"]) {
    const fixture = order({
      fulfillmentStatus, deliveredAt: fulfillmentStatus === "DELIVERED" ? new Date("2026-11-06T12:00:00Z") : null,
      trackingNumber: "MANUAL123", trackingCarrier: "USPS", labelStatus: "PURCHASED",
      labelTrackingNumber: "LATE456", labelCarrier: "UPS", labelAfterShipment: true, reviewNeeded: true,
    });
    fixture.items[0].priceCents = 2500;
    fixture.items.push({ ...fixture.items[0], id: "other", listingId: "other-listing" });
    const seller = (await detail("seller", fixture)).html;
    assert.match(seller, /MANUAL123/);
    assert.match(seller, /Do not use this label/);
    assert.doesNotMatch(seller, /LATE456|Download Label|Enter tracking manually|(?:Purchase [Ll]abel|Get label rates)/);
    const held = (await detail("seller", { ...fixture, deauthorizedReviewHold: true })).html;
    assert.match(held, /Staff must review payout and fulfillment/);
    assert.match(held, /Do not use this label/);
    assert.match(held, /MANUAL123/);
    assert.doesNotMatch(held, /LATE456|Download Label|Enter tracking manually|Get label rates/);
    const buyer = (await detail("buyer", fixture)).html;
    assert.match(buyer, /MANUAL123/);
    assert.doesNotMatch(buyer, /LATE456|Do not use this label|Download Label/);
    const normal = (await detail("seller", {
      ...fixture, labelAfterShipment: false, labelTrackingNumber: "MANUAL123", labelCarrier: "USPS",
    })).html;
    if (fulfillmentStatus === "SHIPPED") assert.match(normal, /Download Label/);
    else assert.doesNotMatch(normal, /Download Label/);
    assert.doesNotMatch(normal, /Do not use this label/);
  }
});

test("Workshop sale links to its own open Case even when another hold takes priority", async () => {
  const sellerRespondBy = new Date("2026-11-01T06:30:23.123Z");
  const thread = { id: "case", reason: "OTHER", status: "OPEN", sellerRespondBy };
  const sale = order({ id: "first-shared01", fulfillmentStatus: "PENDING", pendingPaymentHold: true });
  const open = await detail("seller", sale, null, null, thread);
  assert.equal(open.props.fulfillmentStopped, true);
  assert.match(open.html, /Fulfillment is on hold. Do not ship or hand over this order/);
  assert.match(open.html, /href="#case-status"[^>]*>View case and reply deadline</);
  assert.ok(open.html.indexOf('href="#case-status"') < open.html.indexOf('id="case-status"'));
  assert.equal(open.html.split(sellerRespondBy.toISOString()).length - 1, 1);
  assert.doesNotMatch(open.html, /Download Label|New order\. Someone/);

  const other = await detail("seller", order({ id: "second-shared01" }), null, null, null);
  assert.doesNotMatch(other.html, /href="#case-status"|Reply deadline:/);
  const changed = await detail("seller", sale, null, null, thread, false, false, "UNDER_REVIEW");
  assert.doesNotMatch(changed.html, /href="#case-status"|Reply deadline:/);
});

test("Workshop Case shortcut does not promise a missing or unavailable reply deadline", async () => {
  const render = async (sellerRespondBy, unavailable = false) =>
    (await detail("seller", order(), null, null,
      { id: "case", reason: "OTHER", status: "OPEN", sellerRespondBy }, unavailable)).html;
  for (const html of [await render(null), await render(new Date(NaN)), await render(new Date(), true)]) {
    assert.match(html, /href="#case-status"[^>]*>View case · Open</);
    assert.doesNotMatch(html, /reply deadline|invalid date/i);
  }
});

test("a seller's original case notification has exactly one destination through closure", async () => {
  const { safeNotificationPath } = await import("../src/lib/notificationLinks.ts");
  const target = safeNotificationPath("/dashboard/sales/order-fixture", "CASE_OPENED");
  assert.ok(target.endsWith("#case-status"));
  for (const status of ["OPEN", "IN_DISCUSSION", "PENDING_CLOSE", "UNDER_REVIEW", "RESOLVED", "CLOSED"]) {
    const { html } = await detail("seller", order(), null, undefined, {
      id: "case", status, reason: "OTHER", sellerRespondBy: new Date("2026-11-01T06:05:00Z"),
      resolution: status === "RESOLVED" ? "DISMISSED" : null,
    });
    assert.equal(html.split('id="case-status"').length - 1, 1, status);
    const active = status !== "RESOLVED" && status !== "CLOSED";
    assert.equal(html.split('href="#case-status"').length - 1, active ? 1 : 0, status);
    if (status !== "OPEN") assert.doesNotMatch(html, /reply deadline|2026-11-01T06:05:00/i);
  }
});

for (const role of ["buyer", "seller"]) {
  test(`${role} can reload a Case that changed during the order read without submitting stale actions`, async () => {
    const row = order({ fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null });
    const thread = { id: "case", reason: "OTHER", status: "IN_DISCUSSION" };
    const stable = await detail(role, row, null, null, thread);
    assert.match(stable.html, /Write a reply/);
    assert.match(stable.html, /Mark Resolved/);
    for (const current of ["UNDER_REVIEW", "RESOLVED", "PENDING_CLOSE"]) {
      const { html } = await detail(role, row, null, null, thread, false, false, current);
      assert.match(html, /This case changed while the order was loading/);
      const section = role === "seller" ? "sales" : "orders";
      assert.ok(html.includes(`href="/dashboard/${section}/order-fixture"`));
      assert.doesNotMatch(html, /Write a reply|Mark Resolved|Escalate to Staff|Refund in full|Fulfillment actions|Open case fixture/);
    }
  });
}

for (const role of ["buyer", "seller"]) {
  test(`legacy ${role} shows the recorded shipment after address removal`, async () => {
    for (const fulfillmentStatus of ["SHIPPED", "DELIVERED"]) {
      const shipped = fulfillmentStatus === "SHIPPED";
      const { html, timelineHtml } = await detail(role, order({
        fulfillmentMethod: null, fulfillmentStatus, shippingTitle: "Parcel Pickup Point",
        deliveredAt: shipped ? null : new Date("2026-11-10T13:00:00Z"),
        shippingAmountCents: 0, shipToLine1: null, shipToCity: null, shipToState: null,
        shipToPostalCode: null, shipToCountry: null, trackingCarrier: null, trackingNumber: null,
        buyerId: role === "seller" ? null : "buyer", buyerDataPurgedAt: new Date("2026-12-20T12:00:00Z"),
      }));
      assert.match(html, /Shipping details purged/);
      assert.doesNotMatch(html, /Local pickup|Coordinate pickup|Confirm pickup/);
      assert.match(timelineHtml, shipped ? /Shipped/ : /Delivered/);
      const prompt = role === "buyer" ? "Confirm delivery" : "Waiting for buyer delivery confirmation";
      assert.equal(html.includes(prompt), shipped);
    }
  });

  test(`legacy ${role} keeps pickup readiness visible without promising a refused confirmation`, async () => {
    const { html, timelineHtml } = await detail(role, order({
      fulfillmentMethod: null, fulfillmentStatus: "READY_FOR_PICKUP", shippingTitle: null,
      shippedAt: null, shippingAmountCents: 0, shipToLine1: null, shipToCity: null, shipToState: null,
      shipToCountry: null, trackingNumber: null, trackingCarrier: null,
      pickupReadyAt: new Date("2026-11-06T12:00:00Z"),
    }));
    assert.match(timelineHtml, /Ready for pickup/);
    assert.doesNotMatch(html, /Confirm pickup|Waiting for the buyer|Over to the buyer|coordinate pickup|Message the maker to set a time/i);
    assert.match(html, /href="\/support"[^>]*>Contact support<\/a> to verify pickup before handoff/);
  });

  test(`legacy ${role} keeps a completed pickup on the pickup timeline even with a retained address`, async () => {
    const { html, timelineHtml } = await detail(role, order({
      fulfillmentMethod: null, fulfillmentStatus: "PICKED_UP",
      trackingNumber: null, trackingCarrier: null, shippedAt: null,
      pickupReadyAt: new Date("2026-11-06T12:00:00Z"), pickedUpAt: new Date("2026-11-07T12:00:00Z"),
    }));
    assert.match(timelineHtml, /Picked up/);
    assert.doesNotMatch(html, /Ship to|Confirm pickup|verify pickup before handoff/);
  });
}

for (const role of ["buyer", "seller"]) {
  test(role + " distinguishes missing refund status from a pending or completed payment event", async () => {
    const fixture = order({
      fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
      sellerRefundState: "RECORDED", sellerRefundAmountCents: 5500,
    });
    const result = async status => (await detail(role, fixture, null,
      status === undefined ? undefined : { amountCents: 5500, currency: "usd", status })).html;
    for (const status of ["refunded", null, "requires_action", "unknown"]) {
      const html = await result(status);
      assert.match(html, /Refund status unconfirmed/);
      assert.match(html, /On hold/);
      assert.doesNotMatch(html, /Refund processing|Refund pending|Stripe is still processing|no additional refund is needed|Refund issued|Net total|Fully refunded|Fulfillment actions|Try the refund again/);
    }
    assert.match(await result("pending"), /Refund processing/);
    assert.match(await result("needs_review"), /Refund needs review/);
    assert.match(await result("succeeded"), /Fully refunded/);
    // Legacy orders with no event have a separate local receipt.
    assert.match(await result(undefined), /Fully refunded/);
  });
}

test("buyer Case deadline follows the actual shipment, handoff and pending exception", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
  const render = async changes => (await detail("buyer", order(changes))).html;
  const early = await render({ estimatedDeliveryDate: new Date("2026-11-22T18:15:09Z") });
  assert.match(early, /estimated delivery date of .*<time dateTime="2026-11-22T18:15:09.000Z"/);
  assert.doesNotMatch(early, /Submit your case by|Open case fixture/);
  assert.match(await render({}), /Submit your case by <time dateTime="2026-12-10T12:00:00.000Z"/);
  const receipt = new Date("2026-11-12T14:00:23Z");
  for (const terminal of [
    { fulfillmentStatus: "DELIVERED", deliveredAt: receipt },
    { fulfillmentStatus: "PICKED_UP", fulfillmentMethod: "PICKUP", pickedUpAt: receipt, shippedAt: null },
  ]) {
    const html = await render(terminal);
    const expected = new Date("2026-12-12T14:00:23Z").toLocaleString("en-US", {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
      second: "2-digit", timeZone: "America/Chicago", timeZoneName: "short",
    });
    assert.ok(html.includes('Submit your case by <time dateTime="2026-12-12T14:00:23.000Z">' + expected + '</time>'));
    assert.match(html, /Open case fixture/);
  }
  const pending = { fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null };
  assert.match(await render(pending), /Submit your case by .*Open case fixture/);
  const exempt = await render({ ...pending, deauthorizedCaseAccess: true, estimatedDeliveryDate: new Date("2026-10-01") });
  assert.match(exempt, /Open case fixture/);
  assert.doesNotMatch(exempt, /Submit your case by|closed on/);
  const noClock = await render({ estimatedDeliveryDate: null });
  assert.match(noClock, /Open case fixture/);
  assert.doesNotMatch(noClock, /Submit your case by|closed on/);
});

test("buyer Case deadline changes from available to closed on a fresh read after the cutoff", async t => {
  const cutoff = new Date("2026-12-10T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: cutoff });
  const at = await detail("buyer", order());
  assert.match(at.html, /Submit your case by .*Open case fixture/);
  t.mock.timers.setTime(cutoff.getTime() + 1);
  const after = await detail("buyer", order());
  assert.match(after.html, /closed on <time dateTime="2026-12-10T12:00:00.000Z">.*href="\/support"/);
  assert.doesNotMatch(after.html, /Submit your case by|Open case fixture/);
});

test("buyer Case deadline never advises waiting beyond an early pickup or delivery window", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
  const handoff = new Date("2026-11-10T12:00:00Z");
  for (const terminal of [
    { fulfillmentStatus: "DELIVERED", deliveredAt: handoff },
    { fulfillmentStatus: "PICKED_UP", fulfillmentMethod: "PICKUP", pickedUpAt: handoff, shippedAt: null },
  ]) {
    for (const days of [14, 30, 47]) {
      const estimatedDeliveryDate = new Date(handoff.getTime() + days * 86_400_000);
      const { html } = await detail("buyer", order({ ...terminal, estimatedDeliveryDate }));
      assert.doesNotMatch(html, /Open case fixture/);
      assert.match(html, /The case deadline is <time dateTime="2026-12-10T12:00:00.000Z"/);
      assert.match(html, /href="\/support"[^>]*>Contact support now/i);
      assert.equal(html.includes("You can open a case on eligible orders after"), days < 30);
      assert.equal(html.includes("Don’t wait for that date"), days >= 30);
    }
  }
});

test("buyer Case deadline stays unknown when a label masks an exception or the estimate is missing", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
  const pending = { fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null };
  for (const changes of [
    { caseOpenLabelBlocked: true },
    { caseOpenLabelBlocked: true, estimatedDeliveryDate: new Date("2026-10-01") },
    { estimatedDeliveryDate: null },
  ]) {
    const { html } = await detail("buyer", order({ ...pending, ...changes }));
    assert.match(html, changes.caseOpenLabelBlocked ? /shipping status prevents/ : /no estimated delivery date/);
    assert.match(html, /href="\/support"[^>]*>Contact support now.*does not open a case or extend the deadline/);
    assert.doesNotMatch(html, /closed on|The case deadline is|Open case fixture|Submit your case by/);
  }
});

test("buyer Case deadline advice stays out of unpaid, pending refund, active and changed Case views", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T18:00:00Z") });
  const live = { id: "case", reason: "OTHER", status: "IN_DISCUSSION" };
  const pending = order({ fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, caseOpenLabelBlocked: true });
  const stale = await detail("buyer", pending, null, null, live, false, false, "UNDER_REVIEW");
  assert.match(stale.html, /This case changed while the order was loading/);
  for (const { html } of [stale, await detail("buyer", pending, null, null, live),
    await detail("buyer", { ...pending, paidAt: null }),
    await detail("buyer", { ...pending, sellerRefundState: "PROCESSING" }),
    await detail("buyer", pending, null, { status: "pending", amountCents: 5500, currency: "usd" }),
  ]) {
    assert.doesNotMatch(html, /shipping status prevents|Submit your case by|The case deadline is|Open case fixture/);
  }
});

test("a reviewed order with a pending payment hold keeps every dispatch prompt paused", async () => {
  for (const fulfillmentMethod of ["SHIPPING", "PICKUP"]) {
    const fields = {
      fulfillmentMethod, reviewNeeded: false, sellerRefundState: "NONE", trackingNumber: null, trackingCarrier: null,
      processingDeadline: new Date("2026-12-01T12:00:00Z"),
    };
    const clear = await detail("seller", packingOrder({ ...fields, pendingPaymentHold: false }));
    assert.ok(clear.packing);
    assert.match(clear.html, /Fulfillment actions/);
    const paused = await detail("seller", packingOrder({ ...fields, pendingPaymentHold: true }));
    assert.equal(paused.packing, undefined);
    assert.equal(paused.props.fulfillmentStopped, true);
    assert.match(paused.html, /Do not ship or hand over this order/);
    assert.match(paused.html, /On hold/);
    assert.doesNotMatch(paused.html, /To ship|To get ready/);
    assert.doesNotMatch(paused.html, /Fulfillment actions|Form: (shipped|ready_for_pickup)|Ship by |Ready by |Pickup preparation was due|should have shipped by|Coordinate pickup|Enter tracking manually|Estimated delivery to buyer|>Ship to<|(?:Purchase [Ll]abel|Get label rates)|New order\.|Fully refunded/);
  }
});

for (const [fulfillmentMethod, fulfillmentStatus] of [
  ["SHIPPING", "PENDING"], ["PICKUP", "PENDING"], ["PICKUP", "READY_FOR_PICKUP"],
]) {
  test(`seller review after a full refund gives no dispatch prompt on ${fulfillmentMethod} ${fulfillmentStatus}`, async () => {
    const pickup = fulfillmentMethod === "PICKUP";
    const amountCents = pickup ? 5000 : 5500;
    const sale = order({
      fulfillmentMethod, fulfillmentStatus, reviewNeeded: true,
      shippedAt: null, trackingNumber: null, trackingCarrier: null,
      pickupReadyAt: fulfillmentStatus === "READY_FOR_PICKUP" ? new Date("2026-11-06T12:00:00Z") : null,
      shippingAmountCents: pickup ? 0 : 500, sellerRefundState: "RECORDED", sellerRefundAmountCents: amountCents,
    });
    const render = async status => (await detail("seller", sale, null, { amountCents, currency: "usd", status })).html;
    const pending = await render("pending");
    assert.match(pending, /Refund processing/);
    assert.match(pending, pickup ? /Contact support before handoff/ : /Contact support before shipping/);
    assert.doesNotMatch(pending, /Fully refunded|Refund recorded\. Do not/);
    const done = await render("succeeded");
    assert.match(done, /Fully refunded\. No fulfillment is needed/);
    assert.match(done, /Review needed/);
    assert.doesNotMatch(done, /Contact support before (shipping|handoff)|Coordinate pickup|Fulfillment actions/);
    assert.match(done, pickup ? /Refund recorded\. Do not hand over this order/ : /Refund recorded\. Do not ship this order/);
    assert.match(done, /Contact support about the staff review/);
  });
}

for (const [day, visible] of [["2026-12-30", "Dec 30, 2026"], ["2026-07-10", "Jul 10, 2026"]]) {
  for (const status of ["PENDING", "SHIPPED"]) {
    test(`buyer estimate wording at UTC midnight on the same Chicago date: ${status} ${day}`, async t => {
      const cutoff = Date.parse(day + "T00:00:00Z") + 86_400_000;
      t.mock.timers.enable({ apis: ["Date"], now: cutoff - 1 });
      const pending = status === "PENDING";
      const fixture = order({
        createdAt: new Date(cutoff - 10 * 86_400_000), paidAt: new Date(cutoff - 10 * 86_400_000),
        estimatedDeliveryDate: new Date(day + "T20:00:00Z"), fulfillmentStatus: status,
        shippedAt: pending ? null : new Date(cutoff - 2 * 86_400_000),
        trackingNumber: pending ? null : "tracking-fixture", trackingCarrier: pending ? null : "UPS",
      });
      const before = await detail("buyer", fixture);
      assert.match(before.timelineHtml, /Estimated delivery:/);
      assert.doesNotMatch(before.html, /href="#order-help"/);
      for (const now of [cutoff, cutoff + 30 * 60_000]) {
        t.mock.timers.setTime(now);
        const { html, timelineHtml } = await detail("buyer", fixture);
        assert.match(timelineHtml, /Original estimate:/);
        assert.ok(timelineHtml.includes(visible));
        assert.doesNotMatch(html, /has passed|Your maker is on it/);
        assert.equal(html.includes("Open case fixture"), before.html.includes("Open case fixture"));
        if (pending) {
          assert.match(html, /marked as shipped.*href="#order-help"/);
          assert.equal((html.match(/id="order-help"/g) ?? []).length, 1);
          assert.match(html, /Open case fixture/);
        } else {
          assert.match(html, /Marked as shipped.*Original estimate: <time/);
          assert.match(html, /tracknum=tracking-fixture/);
          assert.doesNotMatch(html, /href="#order-help"/);
        }
      }
    });
  }
}

for (const scenario of ["dismissed", "closed", "partial refund", "pickup"]) {
  test(`buyer estimate wording keeps pending facts and existing options after ${scenario}`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-31T00:30:00Z") });
    const pickup = scenario === "pickup";
    const partial = scenario === "partial refund";
    const thread = pickup || partial ? null : {
      id: "case", reason: "OTHER", status: scenario === "closed" ? "CLOSED" : "RESOLVED",
      resolution: scenario === "dismissed" ? "DISMISSED" : null,
    };
    const fixture = order({
      createdAt: new Date("2026-12-15T20:00:00Z"), paidAt: new Date("2026-12-15T20:00:00Z"),
      fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, trackingCarrier: null,
      estimatedDeliveryDate: new Date("2026-12-20T20:00:00Z"),
      ...(pickup && { fulfillmentMethod: "PICKUP", shippingAmountCents: 0 }),
      ...(partial && { sellerRefundState: "RECORDED", sellerRefundAmountCents: 2000 }),
    });
    const outcome = partial ? { amountCents: 2000, currency: "usd", status: "succeeded" } : null;
    const { html } = await detail("buyer", fixture, null, outcome, thread);
    assert.doesNotMatch(html, /Your maker is on it|has passed|(?:href="#|id=")order-help"/);
    assert.match(html, /Message maker/);
    if (pickup) {
      assert.match(html, /marked as ready for pickup/);
      assert.match(html, /Open case fixture/);
      assert.doesNotMatch(html, /marked as shipped|Original estimate:/);
    } else {
      assert.match(html, /marked as shipped/);
      assert.doesNotMatch(html, /Open case fixture/);
      assert.match(html, partial ? /Partially refunded.*\$20\.00/ : /id="case-thread".*This case is/);
    }
  });
}

test("Sales keeps the destination visible without instructing shipment while a refund blocks dispatch", async () => {
  const sale = order({
    fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null, pendingPaymentHold: false,
    sellerRefundState: "RECORDED", sellerRefundAmountCents: 300,
  });
  const partial = { amountCents: 300, currency: "usd", status: "succeeded", evidence: "PARTIAL", observedSavedCents: 300 };
  const full = { ...partial, evidence: "FULL", observedSavedCents: 5500, amountCents: 5200 };
  const clear = await detail("seller", sale, null, partial);
  assert.match(clear.html, />Ship to<.*Fixture street/);
  assert.match(clear.html, /Get label rates/);

  for (const [changes, outcome] of [
    [{ sellerRefundState: "PROCESSING", sellerRefundAmountCents: null }, null],
    [{}, { ...partial, evidence: "REVIEW" }],
    [{}, full], // The second success arrived after the first order read.
    [{ sellerRefundAmountCents: 5500 }, full],
  ]) {
    const { html } = await detail("seller", { ...sale, ...changes }, null, outcome);
    assert.match(html, />Shipping address<.*Fixture street/);
    assert.doesNotMatch(html, />Ship to<|Get label rates|Enter tracking manually|Fulfillment actions|Ship by /);
    if (!changes.sellerRefundAmountCents) assert.doesNotMatch(html, /Fully refunded|Partially refunded/);
  }
});

test("a maker sees the pending refund amount without releasing the order or reprinting postage", async () => {
  const sale = order({
    sellerRefundAmountCents: null, reviewNeeded: false,
    fulfillmentStatus: "PENDING", shippedAt: null, trackingNumber: null,
  });
  const pending = { currency: "usd", status: "pending", amountCents: 300, evidence: "PENDING", observedSavedCents: null };
  const { html } = await detail("seller", sale, null, pending);
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(text, /Refund processing \$3\.00/);
  assert.match(text, /On hold/);
  assert.doesNotMatch(text, /Refund needs review|Refund issued|Refund in full|Try the refund again|Fulfillment actions|Get label rates|Enter tracking manually/);

  const dispatched = order({ labelStatus: "PURCHASED", labelCarrier: "UPS", labelTrackingNumber: "tracking-fixture" });
  const shipped = await detail("seller", dispatched, null, pending);
  assert.match(shipped.html, /tracking-fixture/);
  assert.doesNotMatch(shipped.html, /Download Label|api\/orders\/order-fixture\/label|Enter tracking manually/);

  for (const outcome of [
    { ...pending, observedSavedCents: 300 },
    { ...pending, evidence: "REVIEW", status: null, amountCents: null },
  ]) {
    const held = await detail("seller", sale, null, outcome);
    assert.match(held.html, /Refund needs review/);
    assert.match(held.html, /On hold/);
    assert.doesNotMatch(held.html, /\$3\.00|Refund issued|Try the refund again|Fulfillment actions/);
  }
});

test("Sales detail keeps the order total separate from an unresolved cumulative refund", async () => {
  const base = order({
    sellerRefundState: "RECORDED", sellerRefundAmountCents: 1150, fulfillmentStatus: "PENDING",
    itemsSubtotalCents: 1000, shippingAmountCents: 100, taxAmountCents: 50,
    shippedAt: null, trackingNumber: null,
  });
  base.items[0].priceCents = 1000;
  for (const [status, amountCents] of [["succeeded", 850], ["refunded", 1150], ["pending", 300]]) {
    const { html } = await detail("maker", base, null, {
      status, amountCents, currency: "usd", evidence: "PENDING", observedSavedCents: 1150,
    });
    assert.match(html, /On hold/);
    assert.match(html, /Refund confirmation pending/);
    assert.doesNotMatch(html, /Refund issued|Try the refund again|Refund in full/);
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(text, /\$11\.50/);
    assert.doesNotMatch(text, /Refund (processing|status unconfirmed) \$/);
  }
});

for (const area of ["account", "dashboard", "receipt"]) {
  test(`buyer ${area} keeps an unresolved cumulative amount separate from the pending refund`, async () => {
    const { orderPaymentRefundOutcomesFromRows } = await import("../src/lib/orderPaymentEventReadState.ts");
    const record = order({
      sellerRefundState: "RECORDED", sellerRefundAmountCents: 1150, fulfillmentStatus: "PENDING",
      itemsSubtotalCents: 1000, shippingAmountCents: 100, taxAmountCents: 50,
      shippedAt: null, trackingNumber: null, itemCount: 1,
    });
    record.items[0].priceCents = 1000;
    // The $3 pending event is not the selected receipt in either projection.
    for (const [status, amount, saved] of [["succeeded", 850, 1150], ["refunded", 1150, 1150], ["pending", 300, 300]]) {
      const row = { ...record, sellerRefundAmountCents: saved };
      const outcomes = orderPaymentRefundOutcomesFromRows([{
        order_id: row.id, amount_cents: amount, currency: "usd", status,
        created_at_epoch_millis: 1001000, evidence_state: "PENDING", observed_saved_cents: saved,
      }]);
      let html;
      if (area === "receipt") {
        const view = await detail("buyer", row, null, outcomes.get(row.id));
        html = view.html;
        assert.match(html, /On hold/);
        assert.equal(view.print, undefined);
      } else {
        const Page = loadWithStubs(source(`src/app/${area}/orders/page.tsx`), {
          "next/link": { default: Link },
          "@clerk/nextjs/server": { auth: async () => ({ userId: "fixture" }) },
          "@/lib/pageAuth": { ensureUserForPage: async () => ({ id: "buyer" }) },
          "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "buyer" }) },
          "@/lib/orderParticipantReadAuthority": {
            countBuyerOrders: async () => 1, readBuyerOrderSummaryPage: async () => ({ rows: [row] }),
          },
          "@/lib/orderPaymentEventReadAuthority": { buyerRefundOutcomes: async (actor, ids) => {
            assert.equal(actor, "buyer");
            assert.deepEqual(ids, [row.id]);
            return outcomes;
          } },
          "@/lib/orderTotals": totals, "@/lib/money": money, "@/lib/orderPaymentPresentation": payment,
          "@/lib/fulfillmentLabels": fulfillment, "@/lib/orderHistoryCursor": await import("../src/lib/orderHistoryCursor.ts"),
        }).default;
        const page = await Page({ searchParams: Promise.resolve({}) });
        html = renderToStaticMarkup(area === "account" ? page : await page.props.children.type());
      }
      const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      assert.match(text, /\$11\.50/);
      assert.doesNotMatch(text, /Refund issued|Fully refunded|Net total|Partially refunded/);
      if (status === "pending") assert.match(text, /\$3\.00/);
      else {
        assert.doesNotMatch(text, /\$3\.00|\$8\.50/);
        assert.doesNotMatch(text, /A refund of \$|\(Refund processing: \$11/);
        if (area === "receipt") assert.match(text, /Your refund is awaiting confirmation/);
        assert.equal(text.split("$11.50").length, area === "receipt" ? 3 : 2, text);
      }
    }
  });
}

function blockedMakerPreview() {
  let blocked = null;
  const Checklist = loadWithStubs(source("src/components/MakerPackingChecklist.tsx"), {
    "./BuyerPrintOptions": buyerPrint,
    react: { ...React, useState: () => [blocked, value => { blocked = value; }] },
  }).default;
  const render = packing => renderToStaticMarkup(React.createElement(Checklist, packing));
  function tryPreview(packing, name) {
    const button = nodes(Checklist(packing)).find(n => n.type === "button" && n.props.children === name);
    // This helper first opens and prints a separate document, then simulates a refused tab.
    const [printed] = previewTabs([button], () => assert.doesNotMatch(render(packing), /role="alert"|<details|handmade piece/));
    return { printed, inline: render(packing) };
  }
  return { render, tryPreview };
}

test("blocked maker checklist keeps temporary labels with the right item, quantity and option", async () => {
  const fixture = packingOrder({ id: "private-prefix-sameAB12", giftWrapping: true });
  fixture.items[0].selectedVariants[0].optionLabel = "A   B";
  const { packing } = await detail("seller", fixture);
  const view = blockedMakerPreview();
  assert.doesNotMatch(view.render(packing), /checkbox|<details|role="alert"/);
  const { inline, printed } = view.tryPreview(packing, "Preview packing checklist");
  assert.match(inline, /print:hidden.*role="alert".*<details.*<summary.*checklist/s);
  const labels = [...inline.matchAll(/<label\b[^>]*>(.*?)<\/label>/gs)].map(match => match[1]);
  assert.equal(labels.length, 2);
  for (const [i, label] of labels.entries()) {
    assert.match(label, /type="checkbox"/);
    assert.match(label, /Tray &lt;img&gt;/);
    assert.ok(label.includes("Quantity " + (2 - i)));
    assert.doesNotMatch(label, /<img| checked| name=|onchange/i);
  }
  assert.match(labels[0], /whitespace-pre-wrap[^>]*>Finish: A   B/);
  assert.match(labels[1], /No option details shown/);
  assert.match(inline, /Gift wrapping requested.*Gift note: see the order/s);
  assert.doesNotMatch(inline, /private-prefix|Hidden gift|Hidden notes|\$|<form|<a /);
  assert.ok(printed.text.includes("Finish: A   B"));
  assert.doesNotMatch(view.render({ ...packing, items: structuredClone(packing.items) }), /checkbox|role="alert"/);
  view.tryPreview(packing, "Preview packing checklist");
});

test("blocked maker gift insert offers only the piece count, separate from workshop details", async () => {
  const view = blockedMakerPreview();
  for (const count of [3, 1]) {
    const fixture = packingOrder({ id: "different-" + count + "-sameAB12", giftNote: "Private message" });
    if (count === 1) {
      fixture.items = [fixture.items[1]];
      fixture.itemsSubtotalCents = 1742;
    }
    const { packing } = await detail("seller", fixture);
    assert.doesNotMatch(view.render(packing), /handmade piece|role="alert"/);
    view.tryPreview(packing, "Preview packing checklist");
    const { inline, printed } = view.tryPreview(packing, "Preview gift insert");
    const label = count === 1 ? "One handmade piece" : "3 handmade pieces";
    assert.ok(printed.text.includes(label));
    assert.ok(inline.includes(label));
    assert.match(inline, /role="alert"/);
    assert.doesNotMatch(inline, /checkbox|<details|Tray|Oil|Hidden|Private message|sameAB12|\$/);
  }
});
