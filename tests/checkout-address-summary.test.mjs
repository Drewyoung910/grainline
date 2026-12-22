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
    const visits = [];
    const props = {
      current: "shipping", steps: keys.map(key => ({ key, label: key })),
      canRevisit: key => key === "address", onRevisit: key => visits.push(key),
    };
    const tree = Steps(props);
    const html = renderToStaticMarkup(tree);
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
