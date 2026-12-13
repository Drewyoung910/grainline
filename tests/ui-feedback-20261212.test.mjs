import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const source = (path) => readFileSync(path, "utf8");
const tsxFiles = () =>
  readdirSync("src", { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => `src/${file}`);

test("a wide button and a small one press in by the same number of pixels", (t) => {
  class FakeElement {
    constructor(width, height, className = "") {
      Object.assign(this, { offsetWidth: width, offsetHeight: height, className, values: {} });
      this.style = { setProperty: (name, value) => { this.values[name] = Number(value); } };
    }
    closest() { return this; }
  }
  const saved = { Element: globalThis.Element, document: globalThis.document };
  t.after(() => Object.assign(globalThis, saved));
  let press;
  globalThis.Element = FakeElement;
  globalThis.document = { addEventListener: (_type, listener) => { press = listener; }, removeEventListener() {} };
  loadWithStubs("src/components/PressDepth.tsx", { react: { useEffect: (run) => run() } }).default();

  const depth = (element) => {
    press({ target: element });
    return (1 - element.values["--press"]) * Math.max(element.offsetWidth, element.offsetHeight);
  };
  for (const [width, height] of [[40, 40], [136, 38], [360, 50]]) {
    assert.ok(Math.abs(depth(new FakeElement(width, height)) - 3.2) < 0.05, `${width}px`);
  }
  // Something tiny still can't collapse, and Clerk's own buttons are left alone.
  const tiny = new FakeElement(16, 16);
  press({ target: tiny });
  assert.equal(tiny.values["--press"], 0.9);
  const clerk = new FakeElement(100, 40, "cl-formButtonPrimary");
  press({ target: clerk });
  assert.deepEqual(clerk.values, {});
});

test("no control writes its own whole-button press percentage", () => {
  const offenders = tsxFiles().filter((file) => /(?<![\w-])(?:motion-safe:)?active:(?:scale-|translate-y-)/u.test(source(file)));
  assert.deepEqual(offenders, []);
});

test("sideways scrollers hold their cards' hidden text, so a phone never zooms the page out", () => {
  assert.match(source("src/components/ScrollFadeRow.tsx"), /className=\{`relative \$\{fadeClass\}/u);
  assert.match(source("src/components/MakersMapExplorer.tsx"), /maker-list-fade scrollbar-hidden relative /u);
});

test("the message thread height ignores Safari's toolbar sliding in and out", () => {
  for (const file of ["src/app/messages/[id]/page.tsx", "src/app/messages/[id]/loading.tsx"]) {
    assert.match(source(file), /100svh/u);
    assert.doesNotMatch(source(file), /\[[^\]]*100dvh[^\]]*\]/u);
  }
});

test("the shipping form says what is missing itself instead of the browser's bubble", () => {
  const form = source("src/components/FulfillmentActionForm.tsx");
  assert.match(form, /noValidate/u);
  assert.doesNotMatch(form, /\srequired\n/u);
  assert.match(form, /Choose the carrier\./u);
  assert.match(form, /Enter the tracking number\./u);
  // Nothing is sent until both are there.
  assert.ok(form.indexOf("if (gap)") < form.indexOf("fetch("));
  for (const file of ["src/components/FulfillmentActionForm.tsx", "src/components/LabelSection.tsx"]) {
    assert.doesNotMatch(source(file), /<button(?![^>]*\btype=)[^>]*>/u, file);
  }
});

test("a slow message says it is still going", () => {
  const composer = source("src/components/MessageComposer.tsx");
  assert.match(composer, /setSendingFor\("moment"\), 600/u);
  assert.match(composer, /setSendingFor\("while"\), 8000/u);
  assert.match(composer, /Still sending\./u);
});

test("the cart and Buy now share one step bar, and only the step's content is replaced", () => {
  const cart = source("src/app/cart/page.tsx");
  const buyNow = source("src/components/BuyNowCheckoutModal.tsx");
  for (const checkout of [cart, buyNow]) assert.match(checkout, /<CheckoutSteps\b/u);
  assert.match(cart, /<div key=\{step\} data-step-content/u);
  assert.match(source("src/app/globals.css"), /\[data-cart-steps\] > \[data-step-content\]/u);
  // The delivery address is never cut off with an ellipsis.
  assert.doesNotMatch(buyNow, /truncate[^"]*">\s*<span[^>]*>\s*Delivering to/u);
});

test("leaving Buy now's payment step cancels that payment first", () => {
  const buyNow = source("src/components/BuyNowCheckoutModal.tsx");
  const back = buyNow.slice(0, buyNow.indexOf("← Back to shipping")).lastIndexOf("onClick=");
  assert.match(buyNow.slice(back, back + 90), /resetCheckoutState\(\{ rollback: true \}\)/u);
});

test("every header count is the same red, and so is the unread count in the conversation list", () => {
  const header = source("src/components/Header.tsx");
  const cartCounts = header.match(/<span key=\{cartBumpCount\}[^>]*>/gu);
  assert.equal(cartCounts.length, 2);
  for (const badge of cartCounts) assert.match(badge, /bg-red-600 [^`]*text-white/u);
  assert.match(source("src/components/ConversationListItem.tsx"), /bg-red-600 px-1/u);
});

test("the conversation tabs keep to their column when they carry counts", () => {
  const controls = source("src/components/MessageInboxControls.tsx");
  assert.match(controls, /<SegmentedControl[\s\S]*?\bdense\b/u);
  assert.match(controls, /grid-cols-\[minmax\(0,1fr\)\]/u);
});
