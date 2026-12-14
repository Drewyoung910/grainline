import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as money from "../src/lib/money.ts";
import * as codes from "../src/lib/httpStatus.ts";
import * as responses from "../src/lib/privateResponse.ts";
import * as sql from "../src/lib/prismaRawSqlError.ts";
import * as refundState from "../src/lib/refundRouteState.ts";
import { staffPaymentView } from "./helpers/staff-payment-view.mjs";

const now = new Date("2026-12-13T15:04Z");
const order = {
  id: "order", currency: "usd", createdAt: now, paidAt: now, fulfillmentStatus: "PENDING",
  items: [{ id: "line", quantity: 2, priceCents: 500, snapshot: { imageUrls: [], title: "Piece" } }],
  itemsSubtotalCents: 1000, shippingAmountCents: 99, taxAmountCents: 101, giftWrappingPriceCents: 100,
  chargedTotalCents: 1300, sellerRefundState: "NONE", refundClaimState: null,
  processingDeadline: null, pickupReadyAt: null, pickedUpAt: null, shippedAt: null,
  estimatedDeliveryDate: null, deliveredAt: null,
};
const refund = {
  id: "first", eventType: "REFUND", stripeObjectType: "refund", stripeObjectId: "re_A",
  stripeEventId: "evt_A", amountCents: 400, status: "succeeded", currency: "usd", createdAt: now,
};

test("staff order total distinguishes recorded charge, reconstruction, component mismatch and missing evidence", async () => {
  const show = overrides => staffPaymentView({ order: { ...order, ...overrides } });
  assert.match(await show({}), /Recorded checkout total \$13\.00/);
  assert.match(await show({ chargedTotalCents: null }), /Calculated total \$13\.00/);
  assert.match(await show({ chargedTotalCents: null, itemsSubtotalCents: 0 }), /Items subtotal.*\$10\.00.*Calculated total \$13\.00/);
  assert.match(await show({ chargedTotalCents: 0 }), /Recorded checkout total \$0\.00.*components add up to \$13\.00/);
  assert.match(await show({ itemsSubtotalCents: 800, chargedTotalCents: 1100 }), /Item lines add up to \$10\.00/);
  assert.match(await show({ items: [], itemsSubtotalCents: 0, chargedTotalCents: null }), /Order total unavailable/);
});

test("staff never see a pending, failed or delayed event as the external refund total", async () => {
  const events = [
    { ...refund, id: "failed", status: "failed" },
    { ...refund, id: "pending", status: "pending" },
    { ...refund, id: "second", stripeEventId: "evt_B", stripeObjectId: "external:evt_B", amountCents: 1300 },
    refund,
  ];
  const view = await staffPaymentView({ order, events });
  assert.doesNotMatch(view, /External Stripe refund/);
  assert.match(view, /Refund · failed/);
  assert.match(view, /Refund · pending/);
  assert.match(view, /Refunded on charge at event time \$13\.00/);
  assert.match(view, /Individual refund \$4\.00/);
  assert.match(view, /Do not add/);
  assert.match(view, /Recorded .*UTC/);
  assert.doesNotMatch(view, /\$25\.00/);
});

test("a case decision and an order record can describe the same refund", async () => {
  const view = await staffPaymentView({
    order: { ...order, sellerRefundState: "RECORDED", sellerRefundId: "re_A", sellerRefundAmountCents: 1300 },
    caseRecord: { resolution: "REFUND_FULL", refundAmountCents: 1300 },
    events: [{ ...refund, stripeEventId: "local:case_refund_recorded:re_A" }],
  });
  assert.match(view, /Order refund record.*\$13\.00/);
  assert.match(view, /Case decision.*Full refund.*\$13\.00/);
  assert.match(view, /Grainline record/);
  assert.doesNotMatch(view, /Seller refund|External Stripe refund/);
  assert.match(view, /same refund/);
});

test("staff queues label calculated amounts and never present shipping alone as an order total", async () => {
  const rows = [order, { ...order, id: "old", chargedTotalCents: null },
    { ...order, id: "missing", chargedTotalCents: null, itemsSubtotalCents: 0 }];
  for (const path of ["src/app/admin/orders/page.tsx", "src/app/admin/flagged/page.tsx"]) {
    const view = await staffPaymentView({ path, order, rows });
    assert.match(view, /\$13\.00 Calculated/);
    assert.match(view, /See details/);
    assert.doesNotMatch(view, /\$3\.00/);
    assert.equal(await staffPaymentView({ path, order, access: false }), "PIN required");
  }
  assert.equal(await staffPaymentView({ order, access: false }), "PIN required");
});

test("staff can spot conflicting totals and missing subtotals from either paginated queue", async () => {
  for (const path of ["src/app/admin/orders/page.tsx", "src/app/admin/flagged/page.tsx"]) {
    const show = changes => staffPaymentView({ path, order: { ...order, ...changes } });
    assert.match(await show({ chargedTotalCents: 1500 }), /Check totals/);
    assert.match(await show({ itemsSubtotalCents: 0 }), /Missing subtotal/);
    assert.doesNotMatch(await show({}), /Check totals|Missing subtotal/);
  }
});

test("a staff review flag alone does not imply blocked fulfillment or a successful refund", async () => {
  const show = (state, events = []) => staffPaymentView({ order: { ...order, reviewNeeded: true,
    reviewReason: "Check original evidence", sellerRefundState: state }, events });
  const pending = await show("PROCESSING");
  assert.match(pending, /The review flag alone does not stop shipment.*Check original evidence/);
  assert.match(pending, /Refund processing Pending/);
  assert.match(await show("AMBIGUOUS"), /Refund needs review Manual review/);
  const dispute = await show("NONE", [{ ...refund, eventType: "DISPUTE", stripeObjectType: "dispute",
    stripeObjectId: "du_A", status: "needs_response" }]);
  assert.match(dispute, /Dispute amount \$4\.00/);
  assert.doesNotMatch(dispute, /same refund|Individual refund/);
});

test("staff see the source of a Case total and can only check existing refunds when amounts disagree", async () => {
  const show = (changes, access = true) => staffPaymentView({
    path: "src/app/admin/cases/[id]/page.tsx",
    order: { ...order, buyerId: "buyer", sellerUserId: "maker", ...changes },
    caseRecord: { id: "case", orderId: order.id, status: "OPEN", createdAt: now,
      reason: "DAMAGED", buyerId: "buyer", sellerId: "maker" }, access,
  });
  assert.equal(await show({}, false), "PIN required");
  assert.match(await show({}), /Recorded checkout total \$13\.00.*Full Refund.*Partial Refund/);
  assert.match(await show({ chargedTotalCents: null }), /Calculated total \$13\.00.*Full Refund/);
  for (const changes of [{ chargedTotalCents: 1400 }, { chargedTotalCents: 0 },
    { itemsSubtotalCents: 0, chargedTotalCents: null }]) {
    const view = await show(changes);
    assert.match(view, /Check the order amounts.*Dismiss in Seller/);
    assert.doesNotMatch(view, /Full Refund|Partial Refund|Check existing/);
  }
  const active = await show({ chargedTotalCents: 1400, sellerRefundState: "PROCESSING" });
  assert.match(active, /Check existing full refund.*Check existing partial refund/);
  assert.doesNotMatch(active, /Full Refund|Partial Refund/);
});

test("Case amount conflicts stop before Stripe and checking an existing claim skips preparation", async () => {
  const calls = [];
  let matched = false;
  const conflict = { name: "PrismaClientKnownRequestError", code: "P2010",
    clientVersion: "test", meta: { code: "G1303" } };
  const { POST } = loadWithStubs("src/app/api/cases/[id]/resolve/route.ts", {
    zod: { z }, "@/lib/httpStatus": codes, "@/lib/privateResponse": responses, "@/lib/prismaRawSqlError": sql,
    "@/lib/refundRouteState": refundState, "@/lib/requestBody": { readBoundedJson: req => req.json() },
    "@clerk/nextjs/server": { auth: () => ({ userId: "admin", sessionId: "session" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: "admin", role: "ADMIN" }) },
    "@/lib/adminPinApi": { requireStaffAdminPinForApi: () => { calls.push("pin"); } },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/orderLegacyRefundLockAuthority": { releaseCaseLegacyRefundLock: () => calls.push("legacy") },
    "@/lib/caseStaffResolutionAuthority": {
      prepareCaseStaffResolution: () => { calls.push("prepare"); throw conflict; },
      loadCaseStaffResolutionProviderRecovery: input => {
        calls.push(input.resolution, input.partialRefundAmountCents);
        return { action: "replay", resolution: input.resolution, status: "PROVIDER_PENDING" };
      },
      recordAmbiguousCaseStaffResolutionProvider: () => calls.push("ambiguous"),
      recordCaseStaffResolutionProvider: () => calls.push("record"),
    },
    "@/lib/caseRefundProviderReconciliation": {
      resolveCaseRefundProviderOutcome: (_actor, claim, options) => {
        calls.push(options?.existingOnly ? "inspect" : "create");
        if (!matched) return null;
        return { prepared: claim, providerResult: { primaryRefundId: "re_seen", refundIds: ["re_seen"],
          refundStatuses: ["pending"], accountingEvidence: {} } };
      },
    },
    "@/lib/caseStaffResolutionFinalization": {
      finalizeCaseStaffResolutionWithSideEffects: () => { calls.push("finalize"); throw conflict; },
    },
  });
  const send = body => POST(new Request("https://example.test", {
    method: "POST", body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: "case" }) });
  const blocked = await send({ resolution: "REFUND_FULL" });
  assert.equal(blocked.status, 409);
  assert.match(blocked.headers.get("cache-control"), /no-store/);
  assert.match((await blocked.json()).error, /order amounts/);
  assert.deepEqual(calls.splice(0), ["pin", "legacy", "prepare"]);
  conflict.meta.code = "G1304";
  const postage = await send({ resolution: "REFUND_FULL" });
  assert.equal(postage.status, 409);
  assert.match((await postage.json()).error, /shipping deductions/);
  assert.deepEqual(calls.splice(0), ["pin", "legacy", "prepare"]);
  conflict.meta.code = "G1303";
  for (const [resolution, cents] of [["CHECK_FULL", null], ["CHECK_PARTIAL", 500]]) {
    const result = await send({ resolution, refundAmountCents: cents });
    assert.equal(result.status, 409);
    assert.match((await result.json()).error, /No matching refund/);
    assert.deepEqual(calls.splice(0), ["pin", cents ? "REFUND_PARTIAL" : "REFUND_FULL", cents, "inspect"]);
  }
  matched = true;
  const recorded = await send({ resolution: "CHECK_FULL" });
  assert.equal(recorded.status, 409);
  assert.match((await recorded.json()).error, /refund is recorded.*case remains open.*Do not refund again/);
  assert.deepEqual(calls.splice(0), ["pin", "REFUND_FULL", null, "inspect", "record", "finalize"]);
  assert.equal((await send({ resolution: "CHECK_PARTIAL" })).status, 400);
  assert.equal((await send({ resolution: "CHECK_FULL", restoreStock: [{ listingId: "a", quantity: 1 }] })).status, 400);
  assert.deepEqual(calls, ["pin", "pin"]);
});

test("the staff panel sends distinct recovery commands and never repeats a stock decision", async t => {
  const prior = { window: globalThis.window, fetch: globalThis.fetch };
  t.after(() => {
    globalThis.fetch = prior.fetch;
    if (prior.window === undefined) delete globalThis.window;
    else globalThis.window = prior.window;
  });
  const requests = [];
  let accept = true;
  globalThis.window = { confirm: () => accept };
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return Response.json({}, { status: 409 });
  };
  const state = [];
  let index = 0;
  const Panel = loadWithStubs("src/components/CaseResolutionPanel.tsx", {
    "@/lib/money": money,
    react: { useState(initial) {
      const key = index++;
      if (!(key in state)) state[key] = initial;
      return [state[key], value => { state[key] = typeof value === "function" ? value(state[key]) : value; }];
    } },
  }).default;
  function elements(mode) {
    index = 0;
    const controls = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (["form", "button", "input"].includes(node.type)) controls.push(node.props);
      visit(node.props.children);
    }
    visit(Panel({ caseId: "case", currency: "usd", orderTotalCents: 300, refundMode: mode,
      canRestoreStock: true, restorableItems: [{ listingId: "a", quantity: 2, title: "Piece" }] }));
    return controls;
  }
  const click = (mode, text) => elements(mode).find(props => props.children === text).onClick();
  await click("normal", "Full Refund");
  accept = false;
  await click("existing", "Check existing full refund");
  accept = true;
  await click("existing", "Check existing full refund");
  click("existing", "Check existing partial refund");
  const partial = elements("existing");
  assert.equal(partial.filter(props => props.onChange).length, 1);
  partial.find(props => props.onChange).onChange({ target: { value: "5.00" } });
  elements("existing").find(props => props.onSubmit).onSubmit({ preventDefault() {} });
  assert.deepEqual(requests, [
    { resolution: "REFUND_FULL" }, { resolution: "CHECK_FULL" },
    { resolution: "CHECK_PARTIAL", refundAmountCents: 500 },
  ]);
  assert.equal(elements("blocked").length, 1);
});

test("staff order and case show the same packages after PIN without substituting the last label", async () => {
  for (const path of ["src/app/admin/orders/[id]/page.tsx", "src/app/admin/cases/[id]/page.tsx"]) {
    const show = (packages, access = true, extra = {}) => staffPaymentView({ path, access,
      order: { ...order, buyerId: "buyer", sellerUserId: "maker", trackingNumber: "OLDTRACK", packages, ...extra },
      caseRecord: { id: "case", orderId: order.id, status: "OPEN", createdAt: now,
        reason: "DAMAGED", buyerId: "buyer", sellerId: "maker" },
    });
    const first = { itemId: "line", unit: 1, carrier: "UPS", tracking: "TRACK1" };
    const pending = { itemId: "line", unit: 2, carrier: null, tracking: null };
    assert.equal(await show([first, pending], false), "PIN required");
    const partial = await show([first, pending]);
    assert.match(partial, /Package 1 · Piece UPS · TRACK1 Package 2 · Piece Awaiting shipment/);
    assert.doesNotMatch(partial, /OLDTRACK/);
    const complete = await show([first, { ...pending, carrier: "USPS", tracking: "TRACK2" }]);
    assert.match(complete, /UPS · TRACK1.*USPS · TRACK2/);
    assert.doesNotMatch(complete, /OLDTRACK|Awaiting shipment/);
    assert.doesNotMatch(await show([], true, { buyerDataPurgedAt: now }), /OLDTRACK/);
    if (path.includes("orders")) assert.match(await show([]), /OLDTRACK/);
  }
});

test("staff can return to the label queue from a sale only after package preparation", async () => {
  const searchParams = { labelPage: "2" };
  assert.match(await staffPaymentView({ order, searchParams, packagesEnabled: true }), /← Label review/);
  assert.match(await staffPaymentView({ order, searchParams }), /← All orders/);
  assert.match(await staffPaymentView({ order, packagesEnabled: true }), /← All orders/);
});
