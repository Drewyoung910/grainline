import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

// Runs the real hook against a tiny stand-in page.
function fixture(t, options = {}) {
  const originals = { window: globalThis.window, document: globalThis.document, Node: globalThis.Node };
  t.after(() => Object.assign(globalThis, originals));
  class FakeNode {
    constructor(parent = null) { this.parent = parent; }
    contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false; }
  }
  const timers = new Map();
  let nextTimer = 1;
  globalThis.Node = FakeNode;
  globalThis.document = new EventTarget();
  globalThis.window = Object.assign(new EventTarget(), {
    setTimeout: (run) => { timers.set(nextTimer, run); return nextTimer++; },
    clearTimeout: (id) => timers.delete(id),
  });
  // A link guard may be listening before the menu opens.
  let linkClicks = 0;
  document.addEventListener("click", () => { linkClicks += 1; }, { capture: true });
  const cleanups = [];
  const { useOutsidePress: mount } = loadWithStubs("src/hooks/useOutsidePress.ts", {
    react: { useRef: (current) => ({ current }), useEffect: (run) => { const stop = run(); if (stop) cleanups.push(stop); } },
  });
  const card = new FakeNode();
  const trigger = new FakeNode();
  const page = new FakeNode();
  let closes = 0;
  mount({
    active: true,
    inside: [{ current: card }, { current: trigger }],
    onOutsidePress: () => { closes += 1; },
    ...options,
  });
  const send = (type, target, { x = 0, y = 0, id = 1 } = {}) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperties(event, {
      target: { value: target }, clientX: { value: x }, clientY: { value: y }, pointerId: { value: id },
    });
    // Model the window and document capture phases in order.
    if (!window.dispatchEvent(event)) return false;
    return document.dispatchEvent(event);
  };
  return {
    linkClicks: () => linkClicks,
    card: new FakeNode(card), trigger, page, send,
    closes: () => closes,
    close: () => cleanups.splice(0).forEach((stop) => stop()),
    runTimers: () => { const due = [...timers.values()]; timers.clear(); due.forEach((run) => run()); },
  };
}

test("a tap on plain page closes the popover even though iOS sends no click", (t) => {
  const f = fixture(t);
  assert.equal(f.send("pointerdown", f.page), false, "the press must not focus what is underneath");
  assert.equal(f.closes(), 0);
  f.send("pointerup", f.page);
  assert.equal(f.closes(), 1);
});

test("the dismissing tap's click is used up once, and never a later click", (t) => {
  const f = fixture(t);
  f.send("pointerdown", f.page);
  f.send("pointerup", f.page);
  f.close();
  assert.equal(f.send("click", f.page), false, "must not open the photo or link underneath");
  assert.equal(f.send("click", f.page), true);
  assert.equal(f.closes(), 1);
});

test("dismissing a menu over a link precedes document navigation guards", (t) => {
  for (const pointer of [true, false]) {
    const f = fixture(t);
    if (pointer) {
      f.send("pointerdown", f.page);
      f.send("pointerup", f.page);
      f.close();
    }
    assert.equal(f.send("click", f.page), false);
    assert.equal(f.linkClicks(), 0, "a dismissal is not a link activation");
    if (!pointer) f.close();
    assert.equal(f.send("click", f.page), true);
    assert.equal(f.linkClicks(), 1, "the next activation still reaches the guard");
    assert.equal(f.closes(), 1);
  }
});

test("without a click the swallow disarms by itself, or on the next press", (t) => {
  const timed = fixture(t);
  timed.send("pointerdown", timed.page);
  timed.send("pointerup", timed.page);
  timed.close();
  timed.runTimers();
  assert.equal(timed.send("click", timed.page), true);

  const pressed = fixture(t);
  pressed.send("pointerdown", pressed.page);
  pressed.send("pointerup", pressed.page);
  pressed.close();
  pressed.send("pointerdown", pressed.page);
  assert.equal(pressed.send("click", pressed.page), true);
});

test("a scroll, a cancelled touch and another finger do not close it or arm anything", (t) => {
  const f = fixture(t);
  f.send("pointerdown", f.page);
  f.send("pointerup", f.page, { y: 80 });
  f.send("pointerdown", f.page);
  f.send("pointercancel", f.page);
  f.send("pointerup", f.page);
  f.send("pointerdown", f.page, { id: 1 });
  f.send("pointerup", f.page, { id: 2 });
  assert.equal(f.closes(), 0);
});

test("presses on the card and its trigger are left alone", (t) => {
  const f = fixture(t);
  for (const target of [f.card, f.trigger]) {
    assert.equal(f.send("pointerdown", target), true);
    f.send("pointerup", target);
    assert.equal(f.send("click", target), true);
  }
  assert.equal(f.closes(), 0);
});

test("a click with no pointer events (screen reader) closes it, and `when` can opt out", (t) => {
  const f = fixture(t);
  assert.equal(f.send("click", f.page), false);
  assert.equal(f.closes(), 1);
  const desktop = fixture(t, { when: () => false });
  assert.equal(desktop.send("pointerdown", desktop.page), true);
  desktop.send("pointerup", desktop.page);
  assert.equal(desktop.send("click", desktop.page), true);
  assert.equal(desktop.closes(), 0);
});

// iOS Safari skips an invisible full-screen layer, settles on its nearest
// pinned ancestor, and paints that edge solid for as long as the ancestor is on
// the page. Inside the header that meant a solid toolbar on every later page.
test("no invisible full-screen layer exists anywhere in the interface", () => {
  const files = readdirSync("src", { recursive: true }).filter((file) => file.endsWith(".tsx"));
  const offenders = [];
  for (const file of files) {
    const code = readFileSync(join("src", file), "utf8");
    for (const match of code.matchAll(/["'`][^"'`\n]*\bfixed inset-0\b[^"'`\n]*["'`]/g)) {
      if (!/\bbg-/.test(match[0])) offenders.push(`${file}: ${match[0]}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the shop section bar is pinned only from lg up, once it nears the top", () => {
  const tabs = readFileSync("src/components/SectionTabs.tsx", "utf8");
  assert.match(tabs, /rootMargin: "0px 0px -50% 0px"/);
  assert.match(tabs, /relative z-30 \$\{pinned \? "lg:sticky lg:top-\[var\(--site-header-offset\)\]" : ""\}/);
});
