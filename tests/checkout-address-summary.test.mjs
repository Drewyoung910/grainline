import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const { default: Summary, PickupSummary } = loadWithStubs("src/components/CheckoutAddressSummary.tsx");
const address = {
  name: "A & B", line1: "123 Main St", city: "Austin",
  state: "TX", postalCode: "78701", phone: "555-0100",
};

function render(fields) {
  return renderToStaticMarkup(createElement(Summary, { address: { ...address, ...fields } }));
}

test("delivery preview shows the recipient and unit as text and leaves the phone out", () => {
  const html = render({ line2: " Suite <5> " });
  assert.match(html, /A &amp; B, 123 Main St, Suite &lt;5&gt;, Austin, TX 78701/);
  assert.doesNotMatch(html, /555-0100|truncate|line-clamp/);
});

test("a blank or absent unit including a resumed checkout renders without extra punctuation", () => {
  for (const fields of [{}, { line2: "" }, { line2: "   " }, { line2: null }]) {
    assert.match(render(fields), /123 Main St, Austin, TX 78701/);
  }
});

test("cart shipping, cart payment and Buy Now shipping use the same address preview", () => {
  for (const file of ["src/app/cart/page.tsx", "src/components/BuyNowCheckoutModal.tsx"]) {
    const source = readFileSync(file, "utf8");
    assert.match(source, /<CheckoutAddressSummary address=\{shippingAddress\}/);
    assert.doesNotMatch(source, /Delivering to:/);
    if (file.includes("/cart/")) {
      for (const step of ["shipping", "payment"]) {
        const start = source.lastIndexOf(`step === "${step}"`);
        assert.ok(start >= 0);
        assert.match(source.slice(start, start + 700), /<CheckoutAddressSummary|\{addressSummary\}/);
      }
    }
  }
});

test("choosing rates is neutral and pickup never presents a shipping destination", () => {
  const pending = renderToStaticMarkup(createElement(Summary, { address, label: "Checkout address" }));
  assert.match(pending, /Checkout address:/);
  assert.doesNotMatch(pending, /Delivering to/);
  const pickup = renderToStaticMarkup(createElement(PickupSummary));
  assert.match(pickup, /Local pickup/);
  assert.doesNotMatch(pickup, /Delivering to|123 Main St|Austin|78701|555-0100/);
});

for (const keys of [["address", "shipping", "payment"], ["review", "address", "shipping", "payment"]]) {
  test(`${keys.length}-step progress keeps one active step and only revisits allowed steps`, () => {
    const Steps = loadWithStubs("src/components/CheckoutSteps.tsx").default;
    const StaticSteps = loadWithStubs("src/components/CheckoutSteps.tsx", {
      react: { useRef: current => ({ current }), useLayoutEffect() {}, useEffect() {} },
    }).default;
    const visits = [];
    const props = {
      current: "shipping", steps: keys.map(key => ({ key, label: key })),
      canRevisit: key => key === "address", onRevisit: key => visits.push(key),
    };
    const tree = StaticSteps(props);
    const html = renderToStaticMarkup(createElement(Steps, props));
    assert.equal(html.match(/aria-current="step"/g)?.length, 1);
    assert.equal(html.match(/<button/g)?.length, 1);
    assert.match(html, /motion-reduce:transition-none/);
    assert.match(html, /overflow-wrap:anywhere/);
    if (keys.length === 4) {
      assert.match(html, /@\[17rem\]:grid-cols-4/);
      assert.match(html, /gap-y-2/);
    }
    const entries = tree.props.children.props.children.flat();
    entries.find(entry => entry.key === "address").props.children.props.onClick();
    assert.deepEqual(visits, ["address"]);
  });
}

test("step changes recover lost checkout focus without taking it on mount or from another control", t => {
  const old = globalThis.document;
  t.after(() => { globalThis.document = old; });
  const owner = {}, outside = {};
  const body = { closest: () => null };
  const button = { closest: () => owner };
  const other = { closest: () => outside };
  const doc = globalThis.document = Object.assign(new EventTarget(), {
    body, activeElement: body, hidden: false, hasFocus: () => true,
  });
  const focus = el => { doc.activeElement = el; doc.dispatchEvent(new Event("focusin")); };
  const refs = [], cleanup = [], calls = [];
  let cursor, effects;
  const schedule = (fn, deps) => {
    const n = cursor++;
    if (!refs[n] || deps.some((value, i) => value !== refs[n][i])) {
      refs[n] = deps;
      effects.push(() => { cleanup[n]?.(); cleanup[n] = fn(); });
    }
  };
  const Steps = loadWithStubs("src/components/CheckoutSteps.tsx", {
    react: { useRef: current => refs[cursor++] ??= { current }, useLayoutEffect: schedule, useEffect: schedule },
  }).default;
  const steps = ["review", "address", "shipping", "payment"].map(key => ({ key, label: key }));
  function render(current) {
    cursor = 0;
    effects = [];
    const tree = Steps({ current, steps });
    const row = tree.props.children.props.children.flat().find(entry => entry.props["aria-current"] === "step");
    const ref = row.props.ref;
    if (ref) ref.current = {
      closest: () => owner,
      focus: options => calls.push([row.key, options.preventScroll]),
    };
    for (const effect of effects) effect();
  }
  render("review");
  render("address");
  assert.deepEqual(calls, [], "no focus on initial load or passive recovery");
  focus(button);
  doc.activeElement = body;
  render("shipping");
  render("shipping");
  assert.deepEqual(calls, [["shipping", true]]);
  focus(button);
  render("address");
  focus(other);
  doc.activeElement = body;
  render("shipping");
  focus(button);
  doc.hidden = true;
  doc.activeElement = body;
  render("payment");
  assert.deepEqual(calls, [["shipping", true]]);
  for (const stop of cleanup) stop?.();
});
