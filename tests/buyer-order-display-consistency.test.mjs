import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import * as historyCursor from "../src/lib/orderHistoryCursor.ts";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderBuyerPage } from "./helpers/buyer-order-page.mjs";
import * as tracking from "../src/lib/carrierTracking.ts";
import * as money from "../src/lib/money.ts";
import * as paymentPresentation from "../src/lib/orderPaymentPresentation.ts";
import { canOfferBuyerReceiptConfirmation } from "../src/lib/orderReceiptOfferState.ts";
import { fulfillmentChargeLabel, fulfillmentStatusLabel } from "../src/lib/fulfillmentLabels.ts";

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
    sellerRefundState: overrides.sellerRefundAmountCents == null ? "NONE" : "RECORDED",
    reviewNeeded: false,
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

// Exercise the page, including the progress banner and its bounded lookup.
// Extracting only the row missed both provider evidence and the enclosing helper.
async function buyerSummary(path, order, outcome, { cursor, total = order ? 1 : 0 } = {}) {
  return renderBuyerPage(path, "buyer", {
    "@/lib/orderParticipantReadAuthority": {
      readBuyerOrderSummaryPage: async ({ actorUserId, limit }) => {
        assert.equal(actorUserId, "buyer");
        assert.ok(limit > 0 && limit <= 50);
        return { rows: order ? [order] : [] };
      },
      countBuyerOrders: async () => total,
    },
    "@/lib/orderPaymentEventReadAuthority": {
      buyerRefundOutcomes: async (actor, ids) => {
        assert.equal(actor, "buyer");
        assert.deepEqual(ids, order ? [order.id] : []);
        return outcome ? new Map([[order.id, { currency: order.currency, ...outcome }]]) : new Map();
      },
    },
  }, cursor);
}

function statusBadge(html) {
  const match = html.match(/<span class="[^"]*rounded-full[^"]*">([^<]+)<\/span>/);
  assert.ok(match, "status badge is absent");
  return match[1];
}

describe("My Account recent-order status (#1256)", () => {
  const myAccountRow = (order, outcome) => buyerSummary(ACCOUNT_PAGE, order, outcome);
  const accountOrdersRow = (order, outcome) => buyerSummary(ACCOUNT_ORDERS_PAGE, order, outcome);

  for (const path of [ACCOUNT_PAGE, ACCOUNT_ORDERS_PAGE, "src/app/dashboard/orders/page.tsx"]) {
    for (const [fulfillmentStatus, outcome, notice] of [
      ["SHIPPED", { status: "needs_review", amountCents: null }, "Refund needs review"],
      ["DELIVERED", { status: "pending", amountCents: null }, "Refund processing"],
      ["PICKED_UP", { status: "succeeded", currency: "eur", amountCents: 500 }, "Refund needs review"],
      ["SHIPPED", { status: "succeeded", amountCents: 10000 }, "Fully refunded"],
      ["DELIVERED", { status: "succeeded", amountCents: 10000 }, "Fully refunded"],
      ["PENDING", { status: "succeeded", amountCents: 500 }, "Partially refunded"],
    ]) {
      it("buyer history shows " + fulfillmentStatus + " with " + notice + " on " + path, async () => {
        const order = summaryOrder({ fulfillmentStatus });
        const html = await buyerSummary(path, order, outcome);
        // The overview timeline also lists future milestones. Check the actual order row.
        const row = html.split("Recent orders").at(-1);
        const milestone = fulfillmentStatusLabel(fulfillmentStatus, { audience: "buyer" });
        assert.ok(row.includes("/dashboard/orders/" + order.id));
        assert.ok(row.includes(milestone), "missing " + milestone);
        assert.equal(row.split(notice).length - 1, 1, "expected one " + notice);
        assert.doesNotMatch(row, /Fulfillment closed/);
        if (notice === "Fully refunded") assert.doesNotMatch(html, /In progress/);
        if (notice === "Refund needs review" || notice === "Refund processing") {
          assert.doesNotMatch(row, /Fully refunded|Partially refunded|Refund: -|-\$|€|\$5\.00/);
        }
        if (path === ACCOUNT_PAGE && (fulfillmentStatus === "SHIPPED" || fulfillmentStatus === "PENDING")
            && notice !== "Fully refunded") {
          assert.ok(html.split("Recent orders")[0].includes(notice), "missing notice on progress card");
        }
      });
    }
  }

  for (const [reason, fields, outcome, label] of [
    ["unpaid pickup", { paidAt: null }, null, "Unpaid"],
    ["open case", { handoffHold: "CASE" }, null, "Open case"],
    ["unconfirmed handoff", { handoffHold: "UNKNOWN" }, null, "Check order details"],
    ["disconnected maker", { handoffHold: "DEAUTHORIZED" }, null, "On hold"],
    ["pending refund during a case", { handoffHold: "CASE", sellerRefundState: "PROCESSING" }, null, "Refund processing"],
    ["early claim", { sellerRefundState: "PROCESSING" }, null, "Refund processing"],
    ["reconciliation", { sellerRefundState: "AMBIGUOUS" }, null, "Refund needs review"],
    ["order review", { reviewNeeded: true }, null, "Order under review"],
    ["missing confirmation amount", {}, { status: "succeeded", amountCents: null }, "Refund needs review"],
    ["zero confirmation", {}, { status: "succeeded", amountCents: 0 }, "Refund needs review"],
    ["amount over total", {}, { status: "succeeded", amountCents: 10001 }, "Refund needs review"],
    ["different currency", {}, { status: "succeeded", currency: "eur", amountCents: 10000 }, "Refund needs review"],
    ["conflicting amounts", { sellerRefundAmountCents: 500 }, { status: "succeeded", amountCents: 10000 }, "Refund needs review"],
    ["pending without amount", {}, { status: "pending", amountCents: null }, "Refund processing"],
    ["earlier partial and open claim", { sellerRefundState: "PROCESSING" }, { status: "succeeded", amountCents: 500 }, "Refund processing"],
  ]) {
    it(`keeps all buyer lists consistent during ${reason}`, async () => {
      const order = summaryOrder({ ...fields, fulfillmentStatus: "READY_FOR_PICKUP" });
      for (const path of [ACCOUNT_PAGE, ACCOUNT_ORDERS_PAGE, "src/app/dashboard/orders/page.tsx"]) {
        const html = await buyerSummary(path, order, outcome);
        assert.ok(html.includes(label), path);
        assert.doesNotMatch(html, /In progress|Ready for pickup|Fully refunded|Partially refunded|Refund: -|−\$/);
        if (label === "Refund needs review") assert.doesNotMatch(html, /\$5\.00|\$100\.01|€|Pending refund/);
      }
    });
  }

  it("never prices a six-line order from its five previews or calls that amount a full refund", async () => {
    const item = summaryOrder().items[0];
    const order = summaryOrder({
      itemsSubtotalCents: 0, itemCount: 6,
      items: Array.from({ length: 5 }, (_, i) => ({ ...item, id: "item_" + i })),
    });
    for (const path of [ACCOUNT_PAGE, ACCOUNT_ORDERS_PAGE, "src/app/dashboard/orders/page.tsx"]) {
      const html = await buyerSummary(path, order, { status: "succeeded", amountCents: 46000 });
      assert.match(html, /Total unavailable/);
      assert.match(html, /Refund needs review/);
      assert.doesNotMatch(html, /Fully refunded|Partially refunded|\$460\.00/);
      const complete = await buyerSummary(path, { ...order, itemCount: 5 });
      assert.match(complete, /\$460\.00/);
      assert.doesNotMatch(complete, /Total unavailable/);
      const stored = await buyerSummary(path, { ...order, itemsSubtotalCents: 54000 });
      assert.match(stored, /\$550\.00/);
    }
  });

  it("keeps a late refund warning on the progress card past the five most recent orders", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => summaryOrder({ id: "done" + i, fulfillmentStatus: "DELIVERED" }));
    rows.push(summaryOrder({ id: "older", fulfillmentStatus: "SHIPPED" }));
    const html = await renderBuyerPage(ACCOUNT_PAGE, "buyer", {
      "@/lib/orderParticipantReadAuthority": {
        readBuyerOrderSummaryPage: async () => ({ rows }),
      },
      "@/lib/orderPaymentEventReadAuthority": {
        buyerRefundOutcomes: async (buyer, ids) => {
          assert.equal(buyer, "buyer");
          assert.deepEqual(ids, rows.map(order => order.id));
          return new Map([["older", { status: "needs_review", currency: "usd", amountCents: null }]]);
        },
      },
    });
    const [progress, history] = html.split("Recent orders");
    assert.match(progress, /Refund needs review/);
    assert.ok(progress.includes("/dashboard/orders/older"));
    assert.doesNotMatch(history, /Refund needs review|orders\/older/);
  });

  it("does not subtract an unconfirmed refund when the payment record is missing", async () => {
    for (const path of [ACCOUNT_PAGE, ACCOUNT_ORDERS_PAGE, "src/app/dashboard/orders/page.tsx"]) {
      for (const fulfillmentStatus of ["READY_FOR_PICKUP", "SHIPPED"]) {
        const order = summaryOrder({ fulfillmentStatus, paidAt: null });
        const html = await buyerSummary(path, order, { status: "pending", amountCents: 500 });
        assert.doesNotMatch(html, /Ready for pickup|Refund: -|-\$5|Fully refunded|Partially refunded/);
        assert.match(html, /Refund needs review/);
        if (fulfillmentStatus === "SHIPPED") assert.match(html, /Shipped/);
      }
    }
  });

  it("labels a fully refunded, unfulfilled order as refunded instead of Preparing", async () => {
    const html = await myAccountRow(summaryOrder({ sellerRefundAmountCents: 10000 }));
    assert.equal(statusBadge(html), "Fully refunded");
    assert.doesNotMatch(html, /Preparing/);
  });

  it("uses the provider outcome on both pages without inviting pickup or deducting a pending refund", async () => {
    for (const status of ["pending", "requires_action", null, "succeeded"]) {
      const order = summaryOrder({ sellerRefundAmountCents: 10000, fulfillmentStatus: "READY_FOR_PICKUP" });
      const outcome = { amountCents: 10000, status };
      const overview = await myAccountRow(order, outcome);
      const history = await accountOrdersRow(order, outcome);
      const expected = status === "succeeded" ? "Fully refunded" : "Refund processing";
      assert.equal(statusBadge(overview), expected);
      assert.equal(statusBadge(history), expected);
      assert.doesNotMatch(overview, /In progress|Ready for pickup/);
      if (status !== "succeeded") {
        assert.match(history, /Pending refund/);
        assert.doesNotMatch(history, /-\$100/);
      }
    }
  });

  it("flags a disputed refund without reducing the total or inviting pickup", async () => {
    const order = summaryOrder({ sellerRefundAmountCents: 10000, fulfillmentStatus: "READY_FOR_PICKUP" });
    const outcome = { amountCents: 10000, status: "needs_review" };
    for (const html of [await myAccountRow(order, outcome), await accountOrdersRow(order, outcome)]) {
      assert.equal(statusBadge(html), "Refund needs review");
      assert.doesNotMatch(html, /Fully refunded|Ready for pickup|Pending refund|-\$100/);
    }
  });

  it("keeps shipment and delivery visible during a refund in progress", async () => {
    for (const fulfillmentStatus of ["SHIPPED", "DELIVERED", "PICKED_UP", "PENDING"]) {
      const order = summaryOrder({ fulfillmentStatus });
      const outcome = { status: "pending", amountCents: fulfillmentStatus === "PENDING" ? 500 : 10000 };
      const overview = await myAccountRow(order, outcome);
      const history = await accountOrdersRow(order, outcome);
      const expected = fulfillmentStatusLabel(fulfillmentStatus, { audience: "buyer" });
      assert.equal(statusBadge(overview), expected);
      assert.equal(statusBadge(history), expected);
      assert.match(history, /Pending refund/);
      if (fulfillmentStatus === "SHIPPED") assert.match(overview, /In progress/);
    }
  });

  it("matches /account/orders for every refund and fulfillment combination it can see", async () => {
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
        statusBadge(await myAccountRow(order)),
        statusBadge(await accountOrdersRow(order)),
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

  it("keeps Case access and shows a warning without inventing an amount for a notice alone", () => {
    const refundStatement = smallest(sf,
      node => ts.isVariableStatement(node) && node.getText(sf).startsWith("const hasRefund ="),
      "hasRefund");
    const hasRefund = (amountCents, overrides = {}) => run(
      refundStatement + "\nconst __result = hasRefund;",
      { sellerRefundIssued: false, hasCaseRefund: false,
        externalRefund: { status: "needs_review", amountCents }, ...overrides },
    );
    assert.equal(canOpenCase(activeMaker, { deliveryPassed: true, hasRefund: hasRefund(null) }), true);
    assert.equal(canOpenCase(activeMaker, { deliveryPassed: true, hasRefund: hasRefund(500) }), false);
    assert.equal(hasRefund(null, { sellerRefundIssued: true }), true);
    assert.equal(hasRefund(null, { hasCaseRefund: true }), true);
    const alert = smallest(sf, node => ts.isBinaryExpression(node)
      && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      && node.getText(sf).includes("confirmed the final outcome"), "refund notice");
    const html = renderToStaticMarkup(run("const __result = (" + alert + ");", {
      hasRefund: hasRefund(null), refundReview: true, refundCents: null,
      refundPending: true, Link,
    }));
    assert.match(html, /A refund needs review/);
    assert.match(html, /href="\/support"/);
    assert.doesNotMatch(html, /an amount|has been issued|\$/);
  });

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
  const renderReceipt = (refundPending, refundReview = false) => renderToStaticMarkup(run(
    `const __result = (${receiptSummary});`,
    {
      fmtMoney,
      itemsSubtotal: 9000,
      method: "SHIPPING",
      fulfillmentChargeLabel,
      order: { shippingTitle: null, shippingCarrier: null, shippingService: null },
      shipping: 1000,
      tax: 0,
      giftWrapping: 0,
      hasRefund: true,
      refundCents: 4000,
      currency: "usd",
      total: 10000,
      refundPending,
      refundReview,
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

  it("does not deduct an amount under review or present it as settled", () => {
    const html = renderReceipt(true, true);
    assert.match(html, /Refund needs review/);
    assert.doesNotMatch(html, /Refund issued|Net total|Refund pending/);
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
      const modules = { "@/lib/money": money, "@/lib/carrierTracking": tracking };
      assert.ok(Object.hasOwn(modules, specifier), specifier);
      return modules[specifier];
    },
    timelineModule,
    timelineModule.exports,
    React,
  );
  const OrderTimeline = timelineModule.exports.default;
  // Run both pages' payment and fulfillment decisions with their real timeline.
  // A claim may exist before the payment ledger has any refund to return.
  for (const [role, path] of [["buyer", BUYER_ORDER_PAGE], ["seller", "src/app/dashboard/sales/[orderId]/page.tsx"]]) {
    const sf = parse(path);
    const timeline = smallest(sf, node => ts.isJsxSelfClosingElement(node)
      && node.tagName.getText(sf) === "OrderTimeline", "progress");
    const pickup = smallest(sf, node => ts.isConditionalExpression(node)
      && /coordinate pickup/i.test(node.getText(sf)), "pickup instructions");
    const decisions = sf.text.slice(sf.text.indexOf(role === "buyer" ? "const claimPending =" : "const hasCaseRefund ="),
      sf.text.indexOf(role === "buyer" ? "const caseOpen =" : "const canManageFulfillment ="));
    const renderDetail = (sellerRefundState, status = "READY_FOR_PICKUP", externalRefund = null) => {
      const isPickup = status === "READY_FOR_PICKUP" || status === "PICKED_UP";
      const scope = {
        ...paymentPresentation, canOfferBuyerReceiptConfirmation, LocalDate, OrderTimeline,
        order: { createdAt: new Date("2026-10-02"), paidAt: new Date("2026-10-02"), sellerRefundState, currency: "usd", fulfillmentStatus: status,
          fulfillmentMethod: isPickup ? "PICKUP" : "SHIPPING" },
        total: 10000, orderTotal: 10000, activeCase: null, externalRefund: externalRefund && { currency: "usd", ...externalRefund },
        sellerRefundState, sellerRefundIssued: false, ...(role === "buyer" ? { hasCaseRefund: false } : {}),
        status, isPickup, methodUnconfirmed: false, method: isPickup ? "PICKUP" : "SHIPPING",
        estimateHasPassed: false, processingMins: [3], processingMaxes: [5], currency: "usd",
        shippingDetailsPurged: false, hasStreet: false, hasAddress: false, packages: [], originalEstimateOnly: false,
        hasStoredSubtotal: true, nextBox: null, labelHeld: false, deauthorizedReviewHold: false, due: null,
      };
      const result = run(`${decisions}
        const __result = { paymentState, refundHold, receipt: ${role === "buyer" ? "canOfferReceiptConfirmation" : "false"},
          body: <>{${timeline}}{${pickup}}</> };`, scope);
      return { ...result, html: renderToStaticMarkup(result.body) };
    };

    for (const pending of ["PROCESSING", "AMBIGUOUS"]) {
      it(`${role} pauses pickup before a ${pending} claim has a receipt`, () => {
        const held = renderDetail(pending);
        assert.equal(held.paymentState, "REFUND_PROCESSING");
        assert.equal(held.refundHold, true);
        assert.equal(held.receipt, false);
        assert.match(held.html, /Order placed/);
        assert.match(held.html, /Previously marked ready for pickup/);
        assert.doesNotMatch(held.html, /coordinate pickup|>Ready for pickup|Picked up|Refund issued|3-5 days/i);
        assert.doesNotMatch(renderDetail(pending, "PENDING").html, /Ships in|Delivered|Shipped/);
        // An earlier payment record cannot settle a different unresolved claim.
        const mixed = renderDetail(pending, "READY_FOR_PICKUP", { amountCents: 2000, status: "succeeded" });
        assert.equal(mixed.refundHold, true);
        assert.equal(mixed.receipt, false);
        assert.doesNotMatch(mixed.html, /coordinate pickup|Refund issued/i);
        const shipped = renderDetail(pending, "SHIPPED");
        assert.equal(shipped.refundHold, false);
        assert.equal(shipped.receipt, false);
        assert.match(shipped.html, /Shipped/);
      });
    }

    it(`${role} distinguishes completed, partial and outstanding refunds`, () => {
      const ordinary = renderDetail("NONE");
      assert.match(ordinary.html, /coordinate pickup/i);
      assert.equal(ordinary.receipt, role === "buyer");
      assert.doesNotMatch(renderDetail("NONE", "PICKED_UP").html, /coordinate pickup/i);
      const full = { amountCents: 10000, status: "succeeded" };
      const refunded = renderDetail("NONE", "READY_FOR_PICKUP", full);
      assert.match(refunded.html, /Refund issued/);
      assert.doesNotMatch(refunded.html, /coordinate pickup|Picked up/i);
      const partial = renderDetail("NONE", "READY_FOR_PICKUP", { ...full, amountCents: 2000 });
      assert.match(partial.html, /coordinate pickup/i);
      assert.equal(partial.receipt, role === "buyer");
      const waiting = renderDetail("NONE", "READY_FOR_PICKUP", { ...full, status: "pending" });
      assert.doesNotMatch(waiting.html, /coordinate pickup|Refund issued|Picked up/i);
      assert.equal(waiting.receipt, false);
      const review = renderDetail("NONE", "READY_FOR_PICKUP", { status: "needs_review", amountCents: 2000 });
      assert.equal(review.refundHold, true);
      assert.doesNotMatch(review.html, /coordinate pickup|Refund issued|Picked up/i);
      assert.equal(review.receipt, false);
    });
  }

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

it("empty order history gives recently charged buyers a recovery path", async () => {
  const html = await buyerSummary(ACCOUNT_ORDERS_PAGE, null);
  assert.match(html, /before paying again/);
  assert.match(html, /href="\/support"/);
  assert.match(html, /href="\/browse"/);
});

it("a long buyer history still links to page 1001 using the last order as its boundary", async () => {
  const cursor = historyCursor.buildOrderHistoryCursor({
    direction: "older", page: 1000,
    boundary: { createdAtEpochMillis: 1800000000000, orderId: "previous" },
  });
  const order = summaryOrder();
  const html = await buyerSummary(ACCOUNT_ORDERS_PAGE, order, null, { cursor, total: 20001 });
  const links = [...html.matchAll(/href="\/account\/orders\?cursor=([^"]+)"/g)]
    .map(match => historyCursor.parseOrderHistoryCursor(match[1]));
  assert.deepEqual(links.find(link => link?.direction === "older"), {
    direction: "older", page: 1001, boundary: historyCursor.orderListCursorFromRow(order),
  });
});

it("a label snapshot cannot identify current tracking across multiple boxes or replacements", async () => {
  for (const fulfillmentStatus of ["PENDING", "SHIPPED"]) {
    const order = summaryOrder({ fulfillmentStatus, labelCarrier: "UPS", labelTrackingNumber: "OLDTRACK123" });
    for (const page of [ACCOUNT_PAGE, ACCOUNT_ORDERS_PAGE]) {
      const html = await buyerSummary(page, order);
      assert.doesNotMatch(html, /OLDTRACK123/);
      assert.ok(html.includes('/dashboard/orders/' + order.id));
      assert.match(html, /View order and tracking/);
    }
  }
});

it("a review notice with unknown or conflicting amounts never prompts pickup", async () => {
  for (const amountCents of [null, 500]) {
    const order = summaryOrder({ fulfillmentStatus: "READY_FOR_PICKUP" });
    for (const page of [ACCOUNT_PAGE, ACCOUNT_ORDERS_PAGE]) {
      const html = await buyerSummary(page, order, { status: "needs_review", amountCents });
      assert.equal(statusBadge(html), "Refund needs review");
      assert.doesNotMatch(html, /Ready for pickup|Fully refunded/);
    }
  }
});

it("My account follows the stored delivery method and shipment milestones over a carrier title", async () => {
  for (const fulfillment of [
    { fulfillmentMethod: "SHIPPING", shippingTitle: "Parcel Pickup Point" },
    { fulfillmentMethod: null, shippingTitle: "Pickup", fulfillmentStatus: "SHIPPED" },
    { fulfillmentMethod: "PICKUP", shippingTitle: null },
  ]) {
    const html = await buyerSummary(ACCOUNT_PAGE, summaryOrder(fulfillment));
    assert.match(html, /Order progress/);
    const pickup = fulfillment.fulfillmentMethod === "PICKUP";
    assert.match(html, pickup ? /Picked up/ : /Shipped/);
    assert.doesNotMatch(html, pickup ? /Shipped/ : /Picked up/);
  }
});
