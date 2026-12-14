import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const source = (path) => readFileSync(path, "utf8");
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

test("a slow message says it is still going", () => {
  const composer = source("src/components/MessageComposer.tsx");
  assert.match(composer, /setSendingFor\("moment"\), 600/u);
  assert.match(composer, /setSendingFor\("while"\), 8000/u);
  assert.match(composer, /Still sending\./u);
});

test("the conversation tabs keep to their column when they carry counts", () => {
  const controls = source("src/components/MessageInboxControls.tsx");
  assert.match(controls, /<SegmentedControl[\s\S]*?\bdense\b/u);
  assert.match(controls, /grid-cols-\[minmax\(0,1fr\)\]/u);
});
