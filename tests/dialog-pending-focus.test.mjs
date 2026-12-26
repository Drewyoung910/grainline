import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function fixture(t, entries, onClose = () => {}) {
  const original = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement };
  const timers = [];
  const cleanups = [];
  t.after(() => {
    cleanups.forEach((cleanup) => cleanup?.());
    Object.assign(globalThis, original);
  });
  const handlers = new Map();
  class Element {
    constructor({ inheritedDisabled = false, hidden = false } = {}) {
      this.inheritedDisabled = inheritedDisabled;
      this.hidden = hidden;
      this.disabled = false; // No own disabled attribute; the fieldset supplies it.
      this.isConnected = true;
    }
    matches(selector) {
      assert.equal(selector, ":disabled");
      return this.disabled || this.inheritedDisabled;
    }
    focus() {
      // A native disabled form control cannot receive focus().
      if (!this.disabled && !this.inheritedDisabled) document.activeElement = this;
    }
  }
  globalThis.HTMLElement = Element;
  const body = new Element();
  const trigger = new Element();
  const fields = entries.map((entry) => new Element(entry));
  const dialog = new Element();
  // These native-query candidates pass :not([disabled]); inherited disabled
  // controls must still be excluded by the real focus helper.
  dialog.querySelectorAll = () => fields;
  dialog.contains = (element) => fields.includes(element);
  globalThis.document = {
    body, activeElement: trigger,
    addEventListener: (name, handler) => handlers.set(name, handler),
    removeEventListener: (name) => handlers.delete(name),
  };
  globalThis.window = {
    getComputedStyle: (element) => ({ visibility: "visible", display: element.hidden ? "none" : "block" }),
    setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout() {},
  };
  const source = path.join(process.env.GRAINLINE_DIALOG_FOCUS_BASELINE_ROOT || process.cwd(), "src/lib/dialogFocus.ts");
  const { useDialogFocus: runDialogFocus } = loadWithStubs(source, {
    react: { useRef: (value) => ({ current: value }), useEffect: (effect) => cleanups.push(effect()) },
  });
  runDialogFocus(true, { current: dialog }, onClose);
  timers.forEach((fn) => fn());
  return { dialog, fields, body, trigger, escape(init = {}) {
    const event = { key: "Escape", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...init };
    handlers.get("keydown")(event);
    return event.defaultPrevented;
  }, tab(shiftKey = false) {
    let prevented = false;
    handlers.get("keydown")({ key: "Tab", shiftKey, preventDefault: () => { prevented = true; } });
    return prevented;
  } };
}

test("Escape can cancel text composition or close a nested popup without discarding the dialog draft", (t) => {
  let closes = 0;
  const f = fixture(t, [{}], () => { closes += 1; });
  assert.equal(f.escape({ isComposing: true }), false);
  assert.equal(f.escape({ isComposing: false, keyCode: 229 }), false);
  f.escape({ defaultPrevented: true });
  assert.equal(closes, 0);
  assert.equal(f.escape(), true);
  assert.equal(closes, 1);
});

test("opening a pending dialog focuses its available action, not a field disabled by its fieldset", (t) => {
  const f = fixture(t, [{ inheritedDisabled: true }, {}]);
  assert.equal(document.activeElement, f.fields[1]);
});

test("Tab remains on the dialog when all its fields are disabled by pending fieldsets", (t) => {
  const f = fixture(t, [{ inheritedDisabled: true }, { inheritedDisabled: true }]);
  assert.equal(document.activeElement, f.dialog);
  for (const shiftKey of [false, true]) {
    document.activeElement = f.body;
    assert.equal(f.tab(shiftKey), true);
    assert.equal(document.activeElement, f.dialog);
  }
});

test("Tab and Shift-Tab wrap the available action instead of trying an inherited-disabled field", (t) => {
  const f = fixture(t, [{ inheritedDisabled: true }, {}, { hidden: true }]);
  for (const shiftKey of [false, true]) {
    document.activeElement = f.fields[1];
    assert.equal(f.tab(shiftKey), true);
    assert.equal(document.activeElement, f.fields[1]);
  }
});

test("ordinary enabled dialog controls retain their forward and backward focus cycle", (t) => {
  const f = fixture(t, [{}, {}]);
  assert.equal(document.activeElement, f.fields[0]);
  document.activeElement = f.fields[1];
  assert.equal(f.tab(), true);
  assert.equal(document.activeElement, f.fields[0]);
  assert.equal(f.tab(true), true);
  assert.equal(document.activeElement, f.fields[1]);
});
