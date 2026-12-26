import { sellerOrderActions } from "./helpers/seller-order-actions.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as money from "../src/lib/money.ts";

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

for (const first of ["refund", "fulfillment"]) {
  test(`a pending ${first} owns the order through a lost reply, even for stale handlers`, async t => {
    const actions = sellerOrderActions();
    const p = panel(t, {}, actions);
    t.mock.method(globalThis, "FormData", class extends FormData {
      constructor() { super(); }
    });
    const Form = loadWithStubs("src/components/FulfillmentActionForm.tsx", {
      "@/components/SellerOrderActions": actions,
      react: { useState: value => [value, () => {}], useRef: current => ({ current }), useId: () => "hint" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
    }).default;
    const form = () => Form({ orderId: "order", action: "ready_for_pickup" });
    const { onSubmit } = form().props;
    const refund = p.button("Confirm full refund");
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
    assert.match(processing, /Refund processing/);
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
      buy: all.find(node => node.type === "button" && renderToStaticMarkup(node).includes("Purchase"))?.props.onClick,
      choose: all.find(node => node.type === "input")?.props.onChange,
    };
  };
}

const rate = { label: "Ground", amountCents: 1200, currency: "usd", objectId: "ground" };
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
