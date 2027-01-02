import { orderNumber } from "../src/lib/orderNumber.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as money from "../src/lib/money.ts";
import * as paymentPresentation from "../src/lib/orderPaymentPresentation.ts";
import { orderTotalCents } from "../src/lib/orderTotals.ts";
import { fulfillmentStatusLabel } from "../src/lib/fulfillmentLabels.ts";

// Renders the real JSX/logic slices of the buyer order pages (#1256, #1257,
// #1260) so the displayed status, receipt and case guidance are exercised,
// not just matched as source text.

const ACCOUNT_PAGE = "src/app/account/page.tsx";
const ACCOUNT_ORDERS_PAGE = "src/app/account/orders/page.tsx";
const BUYER_ORDER_PAGE = "src/app/dashboard/orders/[id]/page.tsx";
const { OrderEmailNumber } = loadWithStubs("src/components/OrderEmailNumber.tsx");
const ORDER_TIMELINE = "src/components/OrderTimeline.tsx";

function parse(path) {
  const text = readFileSync(path, "utf8");
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function smallest(sf, predicate, label) {
  let best = null;
  const visit = (node) => {
    if (predicate(node) && (!best || node.getWidth(sf) < best.getWidth(sf))) best = node;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  assert.ok(best, `${label} is absent`);
  return best.getText(sf);
}

function compile(code) {
  return ts.transpileModule(code, {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

function run(code, scope) {
  const names = Object.keys(scope);
  return new Function("React", ...names, `${compile(code)}; return __result;`)(
    React,
    ...names.map((name) => scope[name]),
  );
}

const Link = ({ href, className, children }) =>
  React.createElement("a", { href, className }, children);
const LocalDate = ({ date }) =>
  React.createElement("time", null, new Date(date).toISOString().slice(0, 10));
const fmtMoney = (cents, currency = money.DEFAULT_CURRENCY) =>
  money.formatCurrencyCents(cents, currency);

function summaryOrder(overrides = {}) {
  return {
    id: "order_1",
    createdAt: new Date("2026-10-01T12:00:00Z"),
    paidAt: new Date("2026-10-01T12:00:00Z"),
    currency: "usd",
    itemsSubtotalCents: 9000,
    shippingTitle: null,
    shippingAmountCents: 1000,
    taxAmountCents: 0,
    giftWrappingPriceCents: null,
    sellerRefundAmountCents: null,
    fulfillmentStatus: "PENDING",
    labelCarrier: null,
    labelTrackingNumber: null,
    itemCount: 1,
    items: [{
      id: "item_1",
      listingId: "listing_1",
      priceCents: 9000,
      quantity: 1,
      title: "Walnut tray",
      imageUrl: null,
      sellerName: "Maker",
    }],
    ...overrides,
  };
}

function orderRowRenderer(path) {
  const sf = parse(path);
  const formatStatus = smallest(
    sf,
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === "formatStatus",
    "formatStatus",
  );
  const statusColor = smallest(
    sf,
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === "statusColor",
    "statusColor",
  );
  const row = smallest(
    sf,
    (node) => ts.isArrowFunction(node) && node.getText(sf).includes("formatStatus(order.fulfillmentStatus)"),
    "order row renderer",
  );
  // My Account shares one payment helper between its top line and its rows.
  const paymentFor = row.includes("paymentFor(order)")
    ? smallest(
        sf,
        (node) => ts.isFunctionDeclaration(node) && node.name?.text === "paymentFor",
        "paymentFor",
      )
    : "";
  return (order, outcomes = new Map()) => renderToStaticMarkup(run(
    `${formatStatus}\n${statusColor}\n${paymentFor}\nconst __result = (${row})(__order);`,
    {
      orderNumber, __order: order,
      OrderEmailNumber,
      Link,
      LocalDate,
      publicListingPath: (id, ...extra) => { assert.deepEqual(extra, []); return `/listing/${id}`; },
      refundOutcomes: outcomes,
      refunds: outcomes,
      orderTotalCents,
      fulfillmentStatusLabel,
      formatCurrencyCents: money.formatCurrencyCents,
      ...paymentPresentation,
    },
  ));
}

function statusBadge(html) {
  const match = html.match(/<span class="[^"]*rounded-full[^"]*">([^<]+)<\/span>/);
  assert.ok(match, "status badge is absent");
  return match[1];
}

describe("My Account recent-order status (#1256)", () => {
  const myAccountRow = orderRowRenderer(ACCOUNT_PAGE);
  const accountOrdersRow = orderRowRenderer(ACCOUNT_ORDERS_PAGE);

  it("distinguishes identical past purchases from different makers in the existing listing links", () => {
    const names = ["Cedar Studio", "Maple Works"].map((sellerName, index) => {
      const item = { ...summaryOrder().items[0], sellerName, listingId: "tray_" + index };
      const html = accountOrdersRow(summaryOrder({ id: "order_" + index, fulfillmentStatus: "DELIVERED", items: [item] }));
      const links = [...html.matchAll(/<a href="(\/listing\/[^"]+)"[^>]*>(.*?)<\/a>/gs)];
      assert.equal(links.length, 1);
      assert.equal(links[0][1], "/listing/" + item.listingId);
      assert.match(html, /Qty 1 .*\$90\.00 each/);
      return links[0][2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    });
    assert.deepEqual(names, ["Walnut tray Cedar Studio", "Walnut tray Maple Works"]);
  });

  // A label can be bought during a refund and held for staff without dispatch.
  const label = { labelCarrier: "UPS", labelTrackingNumber: "TRACK123" };

  it("keeps a held label out of order history and preserves post-dispatch tracking", () => {
    for (const sellerRefundAmountCents of [10000, 2500, null]) {
      const order = summaryOrder({ ...label, sellerRefundAmountCents });
      assert.doesNotMatch(accountOrdersRow(order), /UPS|TRACK123/);
      for (const fulfillmentStatus of ["SHIPPED", "DELIVERED"]) {
        assert.match(accountOrdersRow({ ...order, fulfillmentStatus }), /UPS · TRACK123/);
      }
    }
  });

  it("shows label tracking in the active order card only once shipped", () => {
    const sf = parse(ACCOUNT_PAGE);
    const line = smallest(
      sf,
      (node) => ts.isJsxElement(node) && node.openingElement.tagName.getText(sf) === "p"
        && node.getText(sf).includes("onItsWay.id"),
      "active order details",
    );
    const render = (fulfillmentStatus) => renderToStaticMarkup(run(`const __result = (${line});`, {
      orderNumber,
      onItsWay: summaryOrder({ ...label, sellerRefundAmountCents: 2500, fulfillmentStatus }),
    }));
    assert.doesNotMatch(render("PENDING"), /UPS|TRACK123/);
    assert.match(render("SHIPPED"), /UPS TRACK123/);
  });

  const dashboardRow = smallest(
    parse("src/app/dashboard/orders/page.tsx"),
    (node) => ts.isArrowFunction(node) && node.getText().includes("refundOutcomes.get(o.id)"),
    "dashboard buyer order row",
  );
  const dashboardOrdersRow = (order, outcomes) => renderToStaticMarkup(run(
    `const __result = (${dashboardRow})(__order);`,
    {
      orderNumber, __order: order, refundOutcomes: outcomes, OrderEmailNumber, Link, LocalDate, fmtMoney, orderTotalCents,
      DEFAULT_CURRENCY: money.DEFAULT_CURRENCY,
      publicListingPath: (id, ...extra) => { assert.deepEqual(extra, []); return `/listing/${id}`; },
      ...paymentPresentation,
    },
  ));

  for (const [page, render] of [["account", accountOrdersRow], ["dashboard", dashboardOrdersRow]]) {
    it(`opens the ${page} listing by ID without sending the old title or order URL`, () => {
      const order = summaryOrder();
      const html = render(order, new Map());
      const links = [...html.matchAll(/<a href="(\/listing\/[^"]+)"([^>]*)>/gi)];
      assert.equal(links.length, 1);
      assert.equal(links[0][1], "/listing/" + order.items[0].listingId);
      assert.match(links[0][2], /referrerpolicy="no-referrer"/i);
    });

    it(`keeps the ${page} refund amount consistent with the provider status`, () => {
      const order = summaryOrder({ sellerRefundAmountCents: 2500 });
      const show = (status, amountCents = 2500) => render(order, new Map([
        [order.id, { status, amountCents, currency: "usd" }],
      ])).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

      for (const status of [null, "refunded", "requires_action"]) {
        const text = show(status);
        assert.match(text, /Refund status unconfirmed:? \$25\.00/);
        assert.doesNotMatch(text, /pending refund|refund pending|-\$25\.00/i);
      }
      assert.match(show("pending"), /Refund processing:? \$25\.00/);
      assert.match(show("succeeded"), /Refund:? -\$25\.00/);
      for (const text of [show("failed"), show("succeeded", 1000)]) {
        assert.match(text, /Refund needs review/);
        assert.doesNotMatch(text, /\$25\.00|\$10\.00/);
      }
    });
  }

  it("My Account distinguishes a full refund with unknown status from a pending or confirmed refund", () => {
    const order = summaryOrder({ sellerRefundAmountCents: 10000 });
    const badge = status => statusBadge(myAccountRow(order, new Map([
      [order.id, { status, amountCents: 10000, currency: "usd" }],
    ])));
    for (const status of [null, "refunded", "requires_action"]) {
      assert.equal(badge(status), "Refund status unconfirmed");
    }
    assert.equal(badge("pending"), "Refund processing");
    assert.equal(badge("succeeded"), "Fully refunded");
  });

  it("keeps cumulative refunds unconfirmed in both account lists", () => {
    const order = summaryOrder({ sellerRefundAmountCents: 10000 });
    const outcomes = new Map([[order.id, { amountCents: 3000, status: "succeeded", currency: "usd" }]]);
    for (const render of [myAccountRow, accountOrdersRow]) {
      assert.equal(statusBadge(render(order, outcomes)), "Refund needs review");
    }
  });

  it("labels a fully refunded, unfulfilled order as refunded instead of Preparing", () => {
    const html = myAccountRow(summaryOrder({ sellerRefundAmountCents: 10000 }));
    assert.equal(statusBadge(html), "Fully refunded");
    assert.doesNotMatch(html, /Preparing/);
  });

  it("matches /account/orders for every refund and fulfillment combination it can see", () => {
    const fixtures = [
      summaryOrder(),
      summaryOrder({ sellerRefundAmountCents: 10000 }),
      summaryOrder({ sellerRefundAmountCents: 2500 }),
      summaryOrder({ sellerRefundAmountCents: 10000, fulfillmentStatus: "SHIPPED" }),
      summaryOrder({ sellerRefundAmountCents: 10000, fulfillmentStatus: "DELIVERED" }),
      summaryOrder({ sellerRefundAmountCents: 10000, fulfillmentStatus: "PICKED_UP" }),
      summaryOrder({ sellerRefundAmountCents: 10000, fulfillmentStatus: "READY_FOR_PICKUP" }),
      summaryOrder({ fulfillmentStatus: "SHIPPED" }),
    ];
    for (const order of fixtures) {
      assert.equal(
        statusBadge(myAccountRow(order)),
        statusBadge(accountOrdersRow(order)),
        `${order.fulfillmentStatus} / refund ${order.sellerRefundAmountCents}`,
      );
    }
  });
});

describe("My Account long email wrapping (#1260)", () => {
  it("lets every rendered email wrap inside a shrinkable column", () => {
    const sf = parse(ACCOUNT_PAGE);
    const emailElements = [];
    const visit = (node) => {
      if (ts.isJsxElement(node) && node.children.some(
        (child) => ts.isJsxExpression(child) && child.expression?.getText(sf) === "me.email",
      )) {
        emailElements.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    // #1263: the email renders once, in the header (not again under Account Settings).
    assert.equal(emailElements.length, 1);
    for (const element of emailElements) {
      assert.match(element.openingElement.getText(sf), /className="[^"]*\bbreak-all\b/);
    }
    const header = smallest(
      sf,
      (node) => ts.isJsxElement(node) && node.openingElement.tagName.getText(sf) === "div"
        && node.getText(sf).includes("My Account</h1>"),
      "account header text column",
    );
    assert.match(header, /^<div className="[^"]*\bmin-w-0\b/);
  });
});

describe("buyer order detail early Case access (#1224)", () => {
  const sf = parse(BUYER_ORDER_PAGE);
  const statement = smallest(
    sf,
    (node) => ts.isVariableStatement(node) && node.getText(sf).startsWith("const canOpenCase"),
    "canOpenCase",
  );
  const canOpenCase = (order, overrides = {}) => run(
    `${statement}\nconst __result = canOpenCase;`,
    {
      order,
      deliveryPassed: false,
      caseWindowClosed: false,
      activeCase: null,
      hasRefund: false,
      ...overrides,
    },
  );
  const activeMaker = {
    paidAt: new Date("2026-11-01T12:00:00Z"),
    sellerRefundState: "NONE",
    reviewNeeded: false,
    sellerUserId: "maker",
    deauthorizedCaseAccess: false,
    caseOpenLabelBlocked: false,
  };

  it("offers the Case the database accepts once the maker is banned or deleted", () => {
    assert.equal(canOpenCase({ ...activeMaker, sellerUserId: null }), true);
  });

  it("still makes the buyer of an active maker wait for the estimated date", () => {
    assert.equal(canOpenCase(activeMaker), false);
    assert.equal(canOpenCase(activeMaker, { deliveryPassed: true }), true);
  });

  it("uses the estimate where present, even for early delivery or pickup", () => {
    const estimate = smallest(
      sf,
      (node) => ts.isVariableStatement(node) && node.getText(sf).startsWith("const deliveryPassed"),
      "deliveryPassed",
    );
    const now = new Date("2026-11-10T12:00:00Z");
    function eligible(status, estimatedDeliveryDate) {
      const order = { ...activeMaker, estimatedDeliveryDate };
      const deliveryPassed = run(estimate + "\nconst __result = deliveryPassed;", {
        status, order, now, isTerminal: ["DELIVERED", "PICKED_UP"].includes(status),
      });
      return canOpenCase(order, { deliveryPassed });
    }
    for (const status of ["PENDING", "SHIPPED", "READY_FOR_PICKUP", "DELIVERED", "PICKED_UP"]) {
      assert.equal(eligible(status, new Date(now.getTime() + 1)), false, status);
      assert.equal(eligible(status, new Date(now.getTime() - 1)), true, status);
      assert.equal(eligible(status, now), status !== "PENDING", status);
      assert.equal(eligible(status, null), status !== "PENDING", status);
    }
  });

  it("allows a flagged order early while preserving payment and existing case fences", () => {
    const flagged = { ...activeMaker, reviewNeeded: true };
    assert.equal(canOpenCase(flagged), true);
    assert.equal(canOpenCase({ ...flagged, paidAt: null }), false);
    assert.equal(canOpenCase(flagged, { activeCase: { id: "existing" } }), false);
    for (const sellerRefundState of ["PROCESSING", "AMBIGUOUS", "RECORDED"]) {
      assert.equal(canOpenCase({ ...flagged, sellerRefundState }, { deliveryPassed: true }), false);
    }
  });

  it("keeps the refusals the database also applies", () => {
    const banned = { ...activeMaker, sellerUserId: null };
    assert.equal(canOpenCase({ ...banned, caseOpenLabelBlocked: true }), false);
    assert.equal(canOpenCase(banned, { caseWindowClosed: true }), false);
    assert.equal(canOpenCase(banned, { hasRefund: true }), false);
  });
});

describe("buyer case submission help", () => {
  it("keeps the unsent report open and passes no purchase data in the support link", () => {
    const form = parse("src/components/OpenCaseForm.tsx");
    const guidance = smallest(
      form,
      (node) => ts.isJsxElement(node) && node.openingElement.tagName.getText(form) === "p"
        && node.getText(form).includes('href="/support"'),
      "submission help",
    );
    const html = renderToStaticMarkup(run("const __result = (" + guidance + ");", {
      Link: (props) => React.createElement("a", props),
    }));
    assert.match(html, /href="\/support" target="_blank" rel="noopener noreferrer"/);
    assert.match(html, /new tab/);
    assert.match(html, /does not open a case or extend the deadline/);
  });
});

describe("buyer order detail refund presentation (#1257)", () => {
  const sf = parse(BUYER_ORDER_PAGE);
  const receiptSummary = smallest(
    sf,
    (node) => ts.isJsxElement(node) && node.getText(sf).includes("Items subtotal")
      && node.getText(sf).includes("Net total"),
    "receipt summary",
  );
  function renderReceipt(
    pending,
    claimPending = false,
    status = pending && !claimPending ? "pending" : "succeeded",
    cents = 4000,
    provider = {},
  ) {
    const externalRefund = cents == null ? null : { amountCents: cents, currency: "usd", status, ...provider };
    const presentation = paymentPresentation.orderRefundPresentation({
      paid: true,
      claimPending,
      orderTotalCents: 10000,
      currency: "usd",
      recordedCents: cents,
      refundRecorded: true,
      outcome: externalRefund,
      fulfillmentStatus: "DELIVERED",
    });
    assert.equal(presentation.paymentState === "REFUND_PROCESSING", pending);
    return renderToStaticMarkup(run(`const __result = (${receiptSummary});`, {
      fmtMoney,
      itemsSubtotal: 9000,
      order: { shippingTitle: null, shippingCarrier: null, shippingService: null },
      shipping: 1000,
      tax: 0,
      giftWrapping: 0,
      hasRefund: true,
      currency: "usd",
      total: 10000,
      ...presentation,
      refundPending: presentation.paymentState === "REFUND_PROCESSING",
      externalRefund,
      orderPaymentPresentationLabel: paymentPresentation.orderPaymentPresentationLabel,
    }));
  }

  it("keeps the total and never labels a saved refund as a different pending amount", () => {
    const html = renderReceipt(true, false, "pending", 4000, {
      evidence: "PENDING", observedSavedCents: 4000, amountCents: 1500,
    });
    assert.match(html, />Total<\/div><div class="font-semibold">\$100\.00</);
    assert.doesNotMatch(html, /Refund issued|Refund pending|Net total|Order total less|\$(?:15|40|60|85)\.00/);
  });

  it("shows a provider-pending refund as pending without reducing the total", () => {
    const html = renderReceipt(true);
    assert.match(html, /Refund pending/);
    assert.doesNotMatch(html, /Refund issued/);
    assert.doesNotMatch(html, /Net total|Order total less/);
    assert.doesNotMatch(html, /\$60\.00/);
    assert.match(html, />Total<\/div><div class="font-semibold">\$100\.00</);
  });

  it("does not present an unconfirmed status as a pending refund", () => {
    for (const status of [null, "refunded", "unknown", "requires_action"]) {
      const html = renderReceipt(true, false, status);
      assert.match(html, /Refund status unconfirmed/);
      assert.match(html, /\$40\.00/);
      assert.doesNotMatch(html, /Refund pending|Refund issued|Net total|Order total less|\$60\.00/);
    }
  });

  it("identifies a reported refund without deducting it while the local decision is pending", () => {
    const html = renderReceipt(true, true);
    assert.match(html, /Reported refund/);
    assert.match(html, /\$40\.00/);
    assert.match(html, />Total<\/div><div class="font-semibold">\$100\.00</);
    assert.doesNotMatch(html, /Refund pending|Refund issued|Net total|Order total less|\$60\.00/);
  });

  it("labels the subtraction for a partial refund without claiming a final balance", () => {
    const html = renderReceipt(false);
    assert.match(html, /<div class="flex items-center justify-between text-red-600"><div>Refund issued/);
    assert.match(html, /−\$40\.00/);
    assert.doesNotMatch(html, /Net total/);
    assert.match(html, /Order total less the refund shown<\/div><div class="font-semibold">\$60\.00/);
    assert.doesNotMatch(html, /text-green-700/);
  });

  it("keeps the original total when no refund amount is shown", () => {
    const html = renderReceipt(false, false, undefined, null);
    assert.doesNotMatch(html, /Net total|Order total less|Refund issued/);
    assert.match(html, />Total<\/div><div class="font-semibold">\$100\.00</);
  });

  it("keeps a zero net total for the full refund", () => {
    const html = renderReceipt(false, false, "succeeded", 10000);
    assert.match(html, /−\$100\.00/);
    assert.match(html, /Net total<\/div><div class="font-semibold">\$0\.00/);
    assert.doesNotMatch(html, /Order total less/);
  });

  it("does not promise a case after delivery once the order has a refund", () => {
    const guidance = smallest(
      sf,
      (node) => ts.isConditionalExpression(node) && node.getText(sf).includes("You can open a case")
        && node.getText(sf).includes("contact the maker directly"),
      "case guidance",
    );
    const renderGuidance = (hasRefund) => renderToStaticMarkup(run(
      `const __result = (${guidance});`,
      {
        deliveryInFuture: true,
        isTerminal: false,
        caseWindowClosedAt: null,
        hasRefund,
        messageHref: "/messages/convo_1",
        order: {
          estimatedDeliveryDate: new Date("2026-11-20T12:00:00Z"),
          paidAt: new Date("2026-11-01T12:00:00Z"),
          sellerRefundState: "NONE",
          caseOpenLabelBlocked: false,
        },
        Link,
        LocalDate,
      },
    ));
    const refunded = renderGuidance(true);
    assert.doesNotMatch(refunded, /You can open a case/);
    assert.match(refunded, /contact the maker directly via messages/);
    assert.match(renderGuidance(false), /You can open a case/);
    assert.match(renderGuidance(false), /<a href="\/support"[^>]*>contact support now<\/a>/);
  });
});

describe("order timeline processing window wording (#1257)", () => {
  const compiled = ts.transpileModule(readFileSync(ORDER_TIMELINE, "utf8"), {
    compilerOptions: {
      jsx: ts.JsxEmit.React,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const timelineModule = { exports: {} };
  new Function("require", "module", "exports", "React", compiled)(
    (specifier) => {
      const modules = {
        "@/lib/money": money,
        "@/components/LocalDate": loadWithStubs("src/components/LocalDate.tsx"),
      };
      assert.ok(Object.hasOwn(modules, specifier), specifier);
      return modules[specifier];
    },
    timelineModule,
    timelineModule.exports,
    React,
  );
  const OrderTimeline = timelineModule.exports.default;
  const render = (fulfillmentMethod) => renderToStaticMarkup(React.createElement(OrderTimeline, {
    placedAt: new Date("2026-10-01T12:00:00Z"),
    fulfillmentMethod,
    fulfillmentStatus: "PENDING",
    estimateHasPassed: false,
    processingTimeMinDays: 3,
    processingTimeMaxDays: 5,
  }));

  it("uses pickup wording for pickup orders", () => {
    const html = render("PICKUP");
    assert.match(html, /Ready for pickup in 3-5 days/);
    assert.doesNotMatch(html, /Ships/);
  });

  it("keeps shipping wording for shipped orders", () => {
    assert.match(render("SHIPPING"), /Ships in 3-5 days/);
  });

  // The checkout-time estimate stays as history but never reads as a current
  // forecast once the shipment went past it or the order was delivered.
  const shipped = (extra) => renderToStaticMarkup(React.createElement(OrderTimeline, {
    placedAt: new Date("2026-10-01T12:00:00Z"),
    fulfillmentMethod: "SHIPPING",
    estimatedDeliveryDate: new Date("2026-11-10T12:00:00Z"),
    ...extra,
  }));

  for (const [method, status, first, last] of [
    ["SHIPPING", "PENDING", "Awaiting shipment", "Delivery to follow"],
    ["SHIPPING", "SHIPPED", "Shipped", "Awaiting delivery No tracking number is available."],
    ["SHIPPING", "DELIVERED", "Shipped", "Delivered"],
    ["PICKUP", "PENDING", "Awaiting pickup notice", "Pickup to follow"],
    ["PICKUP", "READY_FOR_PICKUP", "Ready for pickup", "Awaiting pickup"],
    ["PICKUP", "PICKED_UP", "Ready for pickup", "Picked up"],
  ]) {
    it(`distinguishes completed and upcoming ${method} steps in text at ${status}`, () => {
      const html = shipped({ fulfillmentMethod: method, fulfillmentStatus: status, estimatedDeliveryDate: null });
      const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      assert.ok(text.endsWith(`${first} ${last}`), text);
    });
  }

  it("does not predict an earlier step after the final handoff is recorded", () => {
    const when = new Date("2026-11-09T12:00:00Z");
    const delivered = shipped({ fulfillmentStatus: "PENDING", deliveredAt: when });
    const collected = shipped({ fulfillmentMethod: "PICKUP", fulfillmentStatus: "PENDING", pickedUpAt: when });
    assert.match(delivered, /Delivered/);
    assert.match(collected, /Picked up/);
    assert.doesNotMatch(delivered + collected, /Awaiting|to follow/);
  });

  it("retains the recorded pickup milestone without advertising further progress while paused", () => {
    const html = shipped({
      fulfillmentMethod: "PICKUP", fulfillmentStatus: "READY_FOR_PICKUP",
      fulfillmentStopped: true, refundAmountCents: 150,
    });
    assert.match(html, /Previously marked ready for pickup/);
    assert.doesNotMatch(html, /Awaiting pickup|Pickup to follow|Picked up/);
    assert.match(html, /Refund issued/);
  });

  it("uses one day for single-day windows and keeps the supplied bounds", () => {
    const renderWindow = (method, min, max) => shipped({
      fulfillmentMethod: method, fulfillmentStatus: "PENDING",
      processingTimeMinDays: min, processingTimeMaxDays: max,
    });
    for (const [method, verb] of [["SHIPPING", "Ships"], ["PICKUP", "Ready for pickup"]]) {
      assert.ok(renderWindow(method, 1, 1).includes(`${verb} in 1 day<`));
      assert.ok(renderWindow(method, null, 1).includes(`${verb} within 1 day<`));
      assert.ok(renderWindow(method, 1, null).includes(`${verb} in 1 day or more<`));
      assert.ok(renderWindow(method, 2, 2).includes(`${verb} in 2 days<`));
      assert.ok(renderWindow(method, 1, 3).includes(`${verb} in 1-3 days<`));
    }
  });

  it("labels an estimate a late shipment went past as the original one", () => {
    const html = shipped({ fulfillmentStatus: "SHIPPED", shippedAt: new Date("2026-11-20T12:00:00Z"), estimateHasPassed: true });
    assert.match(html, /Original estimate: <time [^>]+>Nov 10, 2026<\/time>/);
    assert.doesNotMatch(html, /Estimated delivery/);
  });

  it("keeps a still-ahead estimate as the estimate", () => {
    const html = shipped({ fulfillmentStatus: "SHIPPED", shippedAt: new Date("2026-11-05T12:00:00Z"), estimateHasPassed: false });
    assert.match(html, /Estimated delivery: <time [^>]+>Nov 10, 2026<\/time>/);
  });

  it("drops the estimate once delivered", () => {
    const html = shipped({
      fulfillmentStatus: "DELIVERED",
      shippedAt: new Date("2026-11-05T12:00:00Z"),
      deliveredAt: new Date("2026-11-08T12:00:00Z"),
      estimateHasPassed: false,
    });
    assert.doesNotMatch(html, /Estimated delivery|Original estimate/);
  });
});
