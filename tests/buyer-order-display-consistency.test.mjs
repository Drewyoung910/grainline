import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
      __order: order,
      Link,
      LocalDate,
      publicListingPath: (id) => `/listing/${id}`,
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
  const renderReceipt = (refundPending) => renderToStaticMarkup(run(
    `const __result = (${receiptSummary});`,
    {
      fmtMoney,
      itemsSubtotal: 9000,
      order: { shippingTitle: null, shippingCarrier: null, shippingService: null },
      shipping: 1000,
      tax: 0,
      giftWrapping: 0,
      hasRefund: true,
      refundCents: 4000,
      conflict: false,
      currency: "usd",
      total: 10000,
      refundPending,
    },
  ));

  it("shows a provider-pending refund as pending without reducing the total", () => {
    const html = renderReceipt(true);
    assert.match(html, /Refund pending/);
    assert.doesNotMatch(html, /Refund issued/);
    assert.doesNotMatch(html, /Net total/);
    assert.doesNotMatch(html, /\$60\.00/);
    assert.match(html, />Total<\/div><div class="font-semibold">\$100\.00</);
  });

  it("shows a completed refund in the site's refund red with the net total", () => {
    const html = renderReceipt(false);
    assert.match(html, /<div class="flex items-center justify-between text-red-600"><div>Refund issued/);
    assert.match(html, /−\$40\.00/);
    assert.match(html, /Net total<\/div><div class="font-semibold">\$60\.00/);
    assert.doesNotMatch(html, /text-green-700/);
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
      const modules = { "@/lib/money": money };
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

  it("labels an estimate a late shipment went past as the original one", () => {
    const html = shipped({ fulfillmentStatus: "SHIPPED", shippedAt: new Date("2026-11-20T12:00:00Z"), estimateHasPassed: true });
    assert.match(html, /Original estimate: Nov 10, 2026/);
    assert.doesNotMatch(html, /Estimated delivery/);
  });

  it("keeps a still-ahead estimate as the estimate", () => {
    const html = shipped({ fulfillmentStatus: "SHIPPED", shippedAt: new Date("2026-11-05T12:00:00Z"), estimateHasPassed: false });
    assert.match(html, /Estimated delivery: Nov 10, 2026/);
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
