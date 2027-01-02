import { sellerOrderActions } from "./helpers/seller-order-actions.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as money from "../src/lib/money.ts";
import { sellerRefundPreflightConflictResponse } from "../src/lib/refundRouteState.ts";

function panel(t, initial = {}, actions = sellerOrderActions()) {
  const slots = [], requests = [];
  let index, tree, refreshes = 0;
  const props = { orderId: "order", orderTotalCents: 5000, currency: "USD",
    refundState: "NONE", alreadyRefundedCents: null, providerRefundPending: false, ...initial };
  t.mock.method(globalThis, "fetch", (url, init) => new Promise((resolve, reject) =>
    requests.push({ url, body: JSON.parse(init.body), resolve, reject })));
  const Panel = loadWithStubs("src/components/SellerRefundPanel.tsx", {
    "@/components/SellerOrderActions": actions,
    react: {
      useState(value) {
        const i = index++;
        if (!(i in slots)) slots[i] = value;
        return [slots[i], next => { slots[i] = next; }];
      },
      useRef(value) { return slots[index++] ??= { current: value }; },
    },
    "next/navigation": { useRouter: () => ({ refresh() { refreshes++; } }) },
    "@/lib/money": money,
  }).default;
  function render(next = {}) {
    index = 0;
    tree = Panel(Object.assign(props, next));
    return renderToStaticMarkup(tree);
  }
  function button(label, node = tree) {
    if (Array.isArray(node)) return node.map(item => button(label, item)).find(Boolean);
    if (!node?.props) return;
    if (node.type === "button" && renderToStaticMarkup(node).includes(label)) return node.props.onClick;
    return button(label, node.props.children);
  }
  render();
  if (props.refundState === "NONE") {
    button("Refund in full")();
    render();
  }
  return { render, button, requests, refreshes: () => refreshes };
}

test("a seller checks listing quantities separately from the refund amount", t => {
  const p = panel(t);
  const preview = p.render();
  assert.match(preview, /entire order through Stripe and cannot be undone/);
  assert.match(preview, /Do not ship or hand over the order after refunding it/);
  assert.match(preview, /Some items may go back into stock automatically/);
  assert.doesNotMatch(preview, /returned to inventory automatically/);
  for (const amount of [1250, 5000, null]) {
    const html = p.render({ refundState: "RECORDED", alreadyRefundedCents: amount });
    assert.match(html, /Refund issued/);
    assert.match(html, /refund amount doesn’t show which items went back into stock/);
    assert.match(html, /Check each listing before adjusting its quantity/);
    if (amount == null) assert.doesNotMatch(html, /Amount:/);
    else assert.ok(html.includes(money.formatCurrencyCents(amount, "USD")));
    assert.doesNotMatch(html, /Confirm full refund|Try the refund again|stock restored/i);
  }
  for (const state of [
    { refundState: "RECORDED", providerRefundPending: true },
    { refundState: "AMBIGUOUS", providerRefundPending: false },
    { refundState: "PROCESSING" },
  ]) {
    assert.doesNotMatch(p.render(state), /Refund issued|went back into stock|adjusting its quantity/);
  }
  assert.equal(p.requests.length, 0);
});

for (const first of ["refund", "fulfillment"]) {
  test(`a pending ${first} owns the order through a lost reply, even for stale handlers`, async t => {
    const actions = sellerOrderActions();
    const p = panel(t, {}, actions);
    t.mock.method(globalThis, "FormData", class extends FormData {
      constructor() { super(); }
    });
    const Form = loadWithStubs("src/components/FulfillmentActionForm.tsx", {
      "@/components/SellerOrderActions": actions,
      react: {
        useSyncExternalStore: (_, snapshot) => snapshot(),
        useState: value => [value, () => {}], useRef: current => ({ current }), useId: () => "hint",
      },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
    }).default;
    const form = () => Form({ orderId: "order", action: "ready_for_pickup" });
    const { onSubmit } = form().props;
    const refund = p.button("Confirm full refund");
    const oldWindow = globalThis.window;
    let confirmations = 0;
    globalThis.window = { confirm() { confirmations++; return true; } };
    t.after(() => {
      if (oldWindow === undefined) delete globalThis.window;
      else globalThis.window = oldWindow;
    });
    const pickup = () => onSubmit({ preventDefault() {} });
    const [start, other] = first === "refund" ? [refund, pickup] : [pickup, refund];
    const pending = start();
    void other();
    assert.equal(p.requests.length, 1);
    assert.equal(p.requests[0].url, "/api/orders/order/" + first);
    p.requests[0].reject(new Error("reply lost"));
    await pending;
    await new Promise(resolve => setImmediate(resolve));
    await other();
    assert.equal(p.requests.length, 1);
    assert.equal(confirmations, first === "refund" ? 0 : 1);
    const unrelated = first === "refund" ? renderToStaticMarkup(form()) : p.render();
    assert.match(unrelated, /<button[^>]+disabled/);
  });
}

const receipt = { ok: true, orderId: "order", currency: "usd", refundAmountCents: 5000, refundPending: true };

for (const [name, patch] of Object.entries({
  absent: { refundPending: undefined }, malformed: { refundPending: "true" },
  amount: { refundAmountCents: 4000 }, currency: { currency: "cad" },
  order: { orderId: "other" }, unconfirmed: { ok: false },
  lost: null, html: "<html>Sign in</html>",
})) {
  test("no success or second submission after " + name + " reply", async t => {
    const p = panel(t);
    const submit = p.button("Confirm full refund");
    const pending = submit();
    if (patch === null) p.requests[0].reject(new Error("reply lost"));
    else p.requests[0].resolve(typeof patch === "string" ? new Response(patch) : Response.json({ ...receipt, ...patch }));
    await pending;
    const html = p.render();
    assert.match(html, /Check refund status/);
    assert.doesNotMatch(html, /Refund issued|Refund in full|Confirm full refund/);
    await submit();
    assert.equal(p.requests.length, 1);
    assert.equal(p.refreshes(), 1);
  });
}

for (const refundPending of [true, false]) {
  test("one submission and server precedence, pending=" + refundPending, async t => {
    const p = panel(t);
    const submit = p.button("Confirm full refund");
    const pending = submit();
    void submit();
    assert.deepEqual(p.requests[0].body, { type: "CONFIRM_FULL", expectedAmountCents: 5000, currency: "usd" });
    p.requests[0].resolve(Response.json({ ...receipt, refundPending }));
    await pending;
    assert.equal(p.requests.length, 1);
    assert.match(p.render(), refundPending ? /waiting for confirmation/ : /Refund recorded/);
    assert.match(p.render({ refundState: "AMBIGUOUS" }), /Refund needs review/);
    const processing = p.render({ refundState: "RECORDED", providerRefundPending: true });
    assert.match(processing, /Refund confirmation pending/);
    assert.doesNotMatch(processing, /Refund issued|Try the refund again/);
    assert.match(p.render({ providerRefundPending: false, alreadyRefundedCents: 5000 }), /Refund issued/);
  });
}

test("an interrupted attempt can retry but a staff hold replaces the button", async t => {
  const p = panel(t, { refundState: "PROCESSING" });
  assert.match(p.render(), /If you started a full refund of \$50\.00.*staff/i);
  p.button("Try the refund again")();
  assert.deepEqual(p.requests[0].body, { type: "RETRY", expectedAmountCents: 5000, currency: "usd" });
  p.requests[0].resolve(Response.json({ error: "Staff review required" }, { status: 409 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(p.render(), /Staff review required/);
  assert.equal(p.button("Try the refund again"), undefined);
  assert.match(p.render({ refundState: "AMBIGUOUS" }), /Refund needs review/);
});

for (const refundState of ["NONE", "PROCESSING"]) {
  test("a bank hold on " + refundState + " explains the next step without guessing the dispute status", async t => {
    const p = panel(t, { refundState });
    const submit = p.button(refundState === "PROCESSING" ? "Try the refund again" : "Confirm full refund");
    const pending = submit();
    const { status, error } = sellerRefundPreflightConflictResponse("OPEN_DISPUTE");
    assert.equal(status, 409);
    p.requests[0].resolve(Response.json({ error }, { status }));
    await pending;
    await new Promise(resolve => setImmediate(resolve));
    const html = p.render();
    assert.match(html, /Contact support to check for a bank inquiry or dispute/);
    assert.match(html, /Wait for confirmation before shipping/);
    assert.match(html, /Check refund status/);
    assert.doesNotMatch(html, /open Stripe dispute|Resolve the dispute|Refund issued|Confirm full refund|Try the refund again/);
    assert.equal(p.requests.length, 1);
  });
}

function labelPicker(actions, shippingAmountCents = 1000) {
  let index;
  const slots = [];
  const Label = loadWithStubs("src/components/LabelSection.tsx", {
    "@/components/SellerOrderActions": actions,
    "@/lib/money": money,
    react: { useState(value) {
      const i = index++;
      if (!(i in slots)) slots[i] = value;
      return [slots[i], next => { slots[i] = next; }];
    } },
  }).default;
  function controls(node) {
    if (Array.isArray(node)) return node.flatMap(controls);
    return node?.props ? [node, ...controls(node.props.children)] : [];
  }
  return () => {
    index = 0;
    const tree = Label({ orderId: "order", currency: "USD", shippingAmountCents, fulfillmentStatus: "PENDING" });
    const all = controls(tree);
    return {
      html: renderToStaticMarkup(tree),
      buy: all.find(node => node.type === "button" && /Get label rates|Purchase/.test(renderToStaticMarkup(node)))?.props.onClick,
      choose: all.find(node => node.type === "input")?.props.onChange,
      cancel: all.find(node => node.type === "button" && node.props.children === "Cancel")?.props.onClick,
    };
  };
}

const rate = { label: "Ground", amountCents: 1200, currency: "usd", objectId: "ground" };
test("requesting label rates is distinct from selecting and buying postage", async t => {
  const actions = sellerOrderActions();
  const p = panel(t, {}, actions);
  const picker = labelPicker(actions, 900);
  const start = picker();
  assert.match(start.html, />Get label rates<\/button>/);
  assert.doesNotMatch(start.html, /Purchase label/i);
  const pending = start.buy();
  assert.match(picker().html, /Checking rates…/);
  assert.deepEqual(p.requests.map(r => r.body), [{}]);
  p.requests[0].resolve(Response.json({ requiresRateSelection: true, rates: [rate] }, { status: 202 }));
  await pending;
  assert.match(picker().html, /<button[^>]*disabled[^>]*>Purchase label<\/button>/);
  picker().choose();
  assert.match(picker().html, /Purchase label for \$12\.00/);
  picker().cancel();
  assert.equal(picker().html, start.html);
  assert.equal(p.requests.length, 1);
});

test("free delivery for the buyer still shows the current label price", async t => {
  const actions = sellerOrderActions();
  const p = panel(t, {}, actions);
  const picker = labelPicker(actions, 0);
  assert.match(picker().html, /Shipping charged at checkout: \$0\.00/);
  const quote = picker().buy();
  p.requests[0].resolve(Response.json({ requiresRateSelection: true, rates: [rate] }, { status: 202 }));
  await quote;
  picker().choose();
  assert.match(picker().html, /Shipping charged at checkout: \$0\.00/);
  assert.match(picker().html, /Purchase label for \$12\.00/);
  assert.equal(p.requests.length, 1);
});

test("a quote releases other actions, a purchase with a lost reply keeps them paused", async t => {
  const actions = sellerOrderActions();
  const p = panel(t, {}, actions);
  const picker = labelPicker(actions);
  const refund = p.button("Confirm full refund");
  const quote = picker().buy();
  void refund();
  assert.equal(p.requests.length, 1);
  p.requests[0].resolve(Response.json({ requiresRateSelection: true, rates: [rate] }, { status: 202 }));
  await quote;
  assert.doesNotMatch(p.render(), /disabled/);
  assert.match(picker().html, /Shipping charged at checkout: \$10\.00/);
  picker().choose();
  assert.match(picker().html, /Purchase label for \$12\.00/);
  const purchase = picker().buy();
  assert.deepEqual(p.requests[1].body, { rateObjectId: "ground" });
  assert.match(p.render(), /disabled/);
  p.requests[1].reject(new Error("reply lost"));
  await purchase;
  assert.match(picker().html, /Check order status/);
  await refund();
  assert.equal(p.requests.length, 2);
});

for (const [name, response] of [
  ["another order", () => Response.json({ ok: true, order: { id: "other", labelStatus: "PURCHASED" } })],
  ["an unverified rate", () => Response.json({ requiresRateSelection: true, rates: [{ ...rate, currency: "cad" }] }, { status: 202 })],
  ["a staff hold", () => Response.json({ error: "Please contact support" }, { status: 409 })],
]) {
  test("a label response for " + name + " never enables a competing refund", async t => {
    const actions = sellerOrderActions();
    const p = panel(t, {}, actions);
    const picker = labelPicker(actions);
    const pending = picker().buy();
    p.requests[0].resolve(response());
    await pending;
    assert.match(picker().html, /Check order status/);
    assert.equal(picker().choose, undefined);
    assert.match(p.render(), /disabled/);
  });
}

const declined = {
  code: "LABEL_DECLINED", orderId: "order",
  error: "The carrier declined this label. Check the order before requesting fresh rates.",
};
const configurationHold = {
  code: "LABEL_PURCHASE_UNAVAILABLE", orderId: "order", error: "Label purchases are unavailable. Contact support.",
};

for (const [status, result] of [[502, declined], [503, configurationHold]]) {
  test("an exact " + result.code + " explains the hold without allowing a second purchase", async t => {
    const actions = sellerOrderActions();
    const p = panel(t, {}, actions);
    const picker = labelPicker(actions);
    const quote = picker().buy();
    p.requests[0].resolve(Response.json({ requiresRateSelection: true, rates: [rate] }, { status: 202 }));
    await quote;
    picker().choose();
    const buy = picker().buy;
    const purchase = buy();
    p.requests[1].resolve(Response.json(result, { status }));
    await purchase;
    const { html } = picker();
    assert.ok(html.includes(result.error));
    assert.match(html, /Check order status/);
    assert.doesNotMatch(html, /couldn’t confirm|Purchase label|Get label rates/);
    assert.match(p.render(), /disabled/);
    void buy();
    void p.button("Confirm full refund")();
    assert.equal(p.requests.length, 2);
  });
}

const unavailable = {
  code: "LABEL_RATES_UNAVAILABLE", orderId: "order", error: "No current shipping label rates are available.",
};

test("no rates before purchase leaves the draft tab open and all purchase attempts locked", async t => {
  const actions = sellerOrderActions();
  const p = panel(t, {}, actions);
  const picker = labelPicker(actions);
  const buy = picker().buy;
  const pending = buy();
  p.requests[0].resolve(Response.json(unavailable, { status: 502 }));
  await pending;
  const { html } = picker();
  assert.match(html, /No current shipping label rates.*This request did not buy a label/);
  assert.match(html, /href="\/dashboard\/sales\/order" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /Check order status \(opens in a new tab\)/);
  assert.doesNotMatch(html, /<button|<form|<input/);
  assert.match(p.render(), /disabled/);
  void buy();
  void p.button("Confirm full refund")();
  assert.equal(p.requests.length, 1);
});

for (const [scenario, response, selected] of [
  ["decline while quoting", declined],
  ["another order declined", { ...declined, orderId: "other" }, true],
  ["contradictory decline", { ...declined, ok: true }, true],
  ["unconfirmed release", { error: declined.error }, true],
  ["unexpected service status", configurationHold, true],
  ["older server", { error: unavailable.error }],
  ["different order", { ...unavailable, orderId: "other" }],
  ["contradictory result", { ...unavailable, ok: true }],
  ["conflicting text", { ...unavailable, error: "Purchase status is unclear." }],
  ["missing error", { ...unavailable, error: undefined }],
  ["selected rate", unavailable, true],
]) {
  test("a 502 after " + scenario + " keeps the uncertain purchase warning and lock", async t => {
    const actions = sellerOrderActions();
    const p = panel(t, {}, actions);
    const picker = labelPicker(actions);
    if (selected) {
      const quote = picker().buy();
      p.requests[0].resolve(Response.json({ requiresRateSelection: true, rates: [rate] }, { status: 202 }));
      await quote;
      picker().choose();
    }
    const buy = picker().buy;
    const pending = buy();
    p.requests.at(-1).resolve(Response.json(response, { status: 502 }));
    await pending;
    assert.match(picker().html, /couldn’t confirm the label purchase/);
    assert.equal(picker().buy, undefined);
    assert.match(p.render(), /disabled/);
    void buy();
    assert.equal(p.requests.length, selected ? 2 : 1);
  });
}

test("prior label review and lost replies point to support without unlocking the picker", async t => {
  for (const lost of [false, true]) {
    const actions = sellerOrderActions();
    const p = panel(t, {}, actions);
    const picker = labelPicker(actions);
    const quote = picker().buy();
    p.requests[0].resolve(Response.json({ requiresRateSelection: true, rates: [rate] }, { status: 202 }));
    await quote;
    picker().choose();
    const buy = picker().buy;
    const request = buy();
    if (lost) p.requests[1].reject(new Error("Reply lost"));
    else p.requests[1].resolve(Response.json({
      code: "LABEL_PURCHASE_UNCONFIRMED", error: "Don’t buy another label.",
    }, { status: 409 }));
    await request;
    const { html } = picker();
    assert.match(html, /don’t buy another label/i);
    assert.match(html, /href="\/support" target="_blank" rel="noopener noreferrer"/);
    assert.match(html, /Check order status/);
    assert.equal(picker().buy, undefined);
    assert.match(p.render(), /disabled/);
    void buy();
    assert.equal(p.requests.length, 2);
  }
});
