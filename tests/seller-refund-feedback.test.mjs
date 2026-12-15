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
    await other();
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

test("the same click handler cannot submit twice before React paints", async t => {
  const p = panel(t);
  const submit = p.button("Confirm full refund");
  submit(); submit();
  assert.equal(p.requests.length, 1);
  assert.deepEqual(p.requests[0].body, { type: "FULL", intent: "START", amountCents: 5000, currency: "usd" });
  p.requests[0].resolve(Response.json({ ok: true, orderId: "order", refundFinal: false, currency: "usd", refundAmountCents: 5000 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(p.render(), /issued|Confirm full refund|Try the refund again/i);
  const uncertain = p.render({ providerRefundPending: true, refundState: "RECORDED" });
  assert.match(uncertain, /Don’t issue another refund/);
  assert.match(uncertain, /Contact Grainline support/);
  assert.doesNotMatch(uncertain, /Refund issued|<button|no additional refund is needed/);
  assert.match(p.render({ providerRefundPending: false, alreadyRefundedCents: 5000 }), /Refund issued/);
  assert.equal(p.refreshes(), 1);
});

for (const mode of ["network", "bad JSON", "empty", "server error", "wrong amount"]) {
  test("an uncertain response requires fresh status before further action: " + mode, async t => {
    const p = panel(t);
    p.button("Confirm full refund")();
    const req = p.requests[0];
    if (mode === "network") req.reject(new Error("sensitive transport details"));
    else if (mode === "bad JSON") req.resolve(new Response("<html>Sign in</html>"));
    else if (mode === "server error") req.resolve(Response.json({ error: "Server error" }, { status: 500 }));
    else req.resolve(Response.json(mode === "empty" ? {} :
      { ok: true, orderId: "order", refundFinal: true, currency: "usd", refundAmountCents: 1 }));
    await new Promise(resolve => setImmediate(resolve));
    const html = p.render();
    assert.equal(p.refreshes(), 1);
    assert.doesNotMatch(html, /issued|sensitive transport details|Confirm full refund|Refund in full/i);
    assert.match(html, /check refund status/i);
    assert.match(p.render({ refundState: "AMBIGUOUS" }), /Refund needs review/);
    assert.equal(p.requests.length, 1);
  });
}

test("recovery after a lost response sends an explicit replay request", async t => {
  const p = panel(t, { refundState: "PROCESSING" });
  p.button("Try the refund again")();
  assert.deepEqual(p.requests[0].body, { type: "FULL", intent: "RETRY", amountCents: 5000, currency: "usd" });
  p.requests[0].resolve(Response.json({ error: "Refund state changed" }, { status: 409 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(p.render(), /Refund state changed/);
  assert.equal(p.refreshes(), 1);
});

test("a later provider exception takes precedence over recorded status and hides retry", t => {
  const p = panel(t, { refundState: "RECORDED", providerRefundPending: true,
    providerRefundReview: true, alreadyRefundedCents: 5000 });
  const html = p.render();
  assert.match(html, /Refund needs review/);
  assert.match(html, /Don’t issue another refund/);
  assert.doesNotMatch(html, /Refund issued|Refund processing|<button/);
  assert.equal(p.requests.length, 0);
});

for (const refundState of ["NONE", "PROCESSING"]) {
  test("a staff hold prevents another submission before refresh from " + refundState, async t => {
    const p = panel(t, { refundState });
    const submit = p.button(refundState === "NONE" ? "Confirm full refund" : "Try the refund again");
    submit();
    p.requests[0].resolve(Response.json({ error: "Do not retry or ship" }, { status: 409 }));
    await new Promise(resolve => setImmediate(resolve));
    const html = p.render();
    assert.match(html, /Do not retry or ship/);
    assert.match(html, /Check refund status/);
    assert.doesNotMatch(html, /Try the refund again|retry the existing|Refund in full|Confirm full refund/);
    submit();
    assert.equal(p.requests.length, 1);
    assert.match(p.render({ refundState: "AMBIGUOUS" }), /Refund needs review/);
    assert.match(p.render({ refundState: "RECORDED" }), /Refund issued/);
  });
}
