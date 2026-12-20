import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

// Runs the real PhoneHeaderFrame effect against a small page: a 64px header, an
// optional bar, and scroll events. The browser does the sticking, so what these
// prove is where script rests the header and its bar, and when. How Safari
// draws it was checked on film (see PhoneHeaderFrame).
const HEADER = 64, CLOCK = 70;

function box() {
  const attributes = new Set();
  return {
    style: {}, attributes, firstElementChild: null,
    toggleAttribute(name, on) { if (on) attributes.add(name); else attributes.delete(name); },
    setAttribute(name) { attributes.add(name); },
    removeAttribute(name) { attributes.delete(name); },
    hasAttribute: (name) => attributes.has(name),
  };
}

function page(t, { bar: barPlace = null, desktop = false, height = 6000, at = 0 } = {}) {
  const original = { window: globalThis.window, document: globalThis.document };
  const listeners = new Map(), timers = new Map();
  let serial = 0, cleanup = () => {};
  const frame = { ...box(), offsetHeight: desktop ? 0 : HEADER, expanded: false, querySelector() { return this.expanded ? {} : null; } };
  const track = box(), refs = [frame, track], slots = [];
  let cursor = 0;
  const root = { ...box(), scrollHeight: height };
  const media = { matches: desktop, addEventListener() {}, removeEventListener() {} };
  globalThis.document = { documentElement: root };
  globalThis.window = {
    scrollY: at, innerHeight: 800, matchMedia: () => media,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type); },
    setTimeout: (fn, ms) => { timers.set(++serial, { fn, ms }); return serial; },
    clearTimeout: (id) => timers.delete(id),
  };
  const shared = { bar: null, update: () => {}, glide: () => {} };
  let slot = null;
  if (barPlace) {
    slot = box(); slot.getBoundingClientRect = () => ({ top: barPlace.top - globalThis.window.scrollY });
    const bar = { getBoundingClientRect: () => ({ height: barPlace.height }) };
    slot.firstElementChild = { ...box(), firstElementChild: { firstElementChild: bar } };
    shared.bar = slot;
  }
  const controls = { current: null };
  const Frame = loadWithStubs("src/components/PhoneHeaderFrame.tsx", {
    react: {
      useRef: (initial) => slots[cursor++] ??= { current: refs.shift() ?? initial },
      useLayoutEffect: (fn) => { cleanup = fn() ?? cleanup; },
    },
    "react/jsx-runtime": { jsx: () => null, jsxs: () => null },
    "@/lib/phoneHeader": { phoneHeader: shared },
  }).default;
  const open = (pathname) => { cleanup(); cursor = 0; Frame({ enabled: true, pathname, controlsRef: controls, children: null }); };
  open("/");
  t.after(() => { cleanup(); Object.assign(globalThis, original); });
  const end = (element) => parseFloat(element.style.height);
  return {
    frame, root, shared, controls, listeners, timers, media,
    leave: () => cleanup(),
    open,
    to(y, step = 20) {
      const from = globalThis.window.scrollY, n = Math.max(1, Math.ceil(Math.abs(y - from) / step));
      for (let i = 1; i <= n; i++) { globalThis.window.scrollY = from + ((y - from) * i) / n; listeners.get("scroll")(); }
    },
    /** The page stays still for this long. */
    rest(ms = Infinity) { for (const [id, timer] of [...timers]) if (timer.ms <= ms) { timers.delete(id); timer.fn(); } },
    touch: () => listeners.get("touchstart")(),
    tracking: () => frame.attributes.has("data-track"),
    /** Kept in view: the track runs to the end of the page. */
    held: () => track.style.height === `${root.scrollHeight - 1}px`,
    /** Where the header rests in the page; 0 is its own place at the top. */
    get y() { return this.tracking() ? end(track) - HEADER : 0; },
    barAttached: () => slot.attributes.has("data-track"),
    /** The lowest edge the bar's track allows: the bar rests just above it. */
    get barEnd() { return barPlace.top + end(slot.firstElementChild); },
    slot,
  };
}

test("the header is plain page content until the visitor turns upward further down", (t) => {
  const p = page(t);
  p.to(40); p.to(0); p.to(900);
  assert.equal(p.tracking(), false);
  p.to(895);
  assert.equal(p.tracking(), false, "a wobble does not bring it back");
  p.to(880);
  assert.equal(p.tracking(), true);
  assert.ok(p.y + HEADER <= 880 - CLOCK, "placed out of sight, above the clock");
});

test("it stays at the edge on the way up and is left behind on the way down", (t) => {
  const p = page(t);
  p.to(900); p.to(500);
  assert.equal(p.y, 500);
  p.to(520);
  assert.equal(p.y, 500, "scrolling down moves the page, not the header");
  p.to(500 + HEADER + CLOCK + 20);
  assert.equal(p.tracking(), false, "back to its place once nothing of it can be seen");
  p.to(300); p.to(0);
  assert.equal(p.tracking(), false, "plain content again at the top");
});

test("a quick flick that stops dead leaves the header just out of sight, not far above", (t) => {
  const p = page(t);
  p.to(2000);
  p.to(1700, 300);
  assert.ok(p.y + HEADER < 1700 - CLOCK - 100, "extra room while the page is moving fast");
  p.rest();
  assert.equal(p.y + HEADER, 1700 - CLOCK);
  p.rest();
  assert.equal(p.y + HEADER, 1700 - CLOCK);
});

test("a bar comes back attached under the header and leaves with it", (t) => {
  const p = page(t, { bar: { top: 64, height: 69 } });
  p.to(0);
  assert.equal(p.barAttached(), false, "in its own place it is ordinary content");
  p.to(1200); p.to(1180);
  assert.equal(p.barAttached(), true);
  assert.equal(p.slot.style.height, "69px", "its own place keeps its size");
  assert.ok(p.barEnd <= 1180 - CLOCK, "the pair starts out of sight, bar included");
  p.to(800);
  assert.equal(p.y, 800);
  assert.equal(p.barEnd, 800 + HEADER - 1 + 69, "one pixel up under the header");
  p.to(830);
  assert.equal(p.barEnd, 800 + HEADER - 1 + 69, "they leave together");
  p.to(800 + HEADER + 60);
  assert.equal(p.barAttached(), true, "the bar is still in view");
  p.to(1100);
  assert.equal(p.barAttached(), false);
  assert.equal(p.slot.style.height, "");
});

test("a bar further down the page keeps its place until the header reaches it", (t) => {
  const p = page(t, { bar: { top: 646, height: 48 } });
  // Its own place is still in view: the header comes back without it.
  p.to(640); p.to(560);
  assert.equal(p.barAttached(), false);
  assert.ok(p.y + HEADER <= 646);
  p.to(1500); p.to(1000);
  assert.equal(p.barAttached(), true);
  p.to(400);
  assert.equal(p.y, 400);
  assert.equal(p.barAttached(), false, "back in its own place once the header is above it");
});

test("a tap on a tab keeps the header and bar in view until the page stops", (t) => {
  const p = page(t, { bar: { top: 646, height: 48 } });
  p.to(300);
  p.shared.glide();
  assert.equal(p.held(), true);
  p.to(2400, 60);
  assert.equal(p.held(), true, "scrolling down on its own does not hide them");
  assert.ok(p.barEnd > 5900, "the bar can follow to the end of the page");
  assert.ok(p.barEnd < p.root.scrollHeight, "without making the page longer");
  p.rest(400);
  assert.equal(p.held(), true, "a stall on a busy phone is not the end of it");
  p.rest();
  assert.equal(p.held(), false);
  assert.equal(p.y, 2400);
  assert.equal(p.barEnd, 2400 + HEADER - 1 + 48);
});

test("touching the page ends the glide", (t) => {
  const p = page(t, { bar: { top: 646, height: 48 } });
  p.to(300); p.shared.glide(); p.to(900, 60);
  p.touch(); p.to(960);
  assert.equal(p.held(), false);
  p.to(1400);
  assert.equal(p.tracking(), false);
});

test("an open menu holds the header, and leaving the page resets everything", (t) => {
  const p = page(t, { bar: { top: 64, height: 69 } });
  p.to(1200); p.to(800);
  p.controls.current.hold(true);
  assert.equal(p.held(), true);
  p.controls.current.hold(false);
  assert.equal(p.held(), false);
  assert.equal(p.y, 800);
  p.leave();
  assert.equal(p.tracking(), false);
  assert.equal(p.barAttached(), false);
  assert.equal(p.listeners.size, 0);
  assert.equal(p.timers.size, 0);
});

test("a page opened from a link near the top keeps the header in view, with its bar below", (t) => {
  const p = page(t, { bar: { top: 64, height: 69 } });
  p.to(900); p.to(50);
  p.open("/browse");
  assert.equal(p.y, 50);
  p.shared.update();
  assert.equal(p.barEnd, 50 + HEADER - 1 + 69);
  p.to(900); p.to(500);
  p.open("/blog");
  assert.equal(p.tracking(), false, "from further down the new page starts at its top");
});

test("a page loaded part way down starts with the header in its own place", (t) => {
  const p = page(t, { bar: { top: 64, height: 69 }, at: 30 });
  assert.equal(p.tracking(), false);
  p.to(25); p.to(0);
  assert.equal(p.tracking(), false);
});

test("nothing happens on a computer", (t) => {
  const p = page(t, { desktop: true, bar: { top: 646, height: 48 } });
  p.to(1500); p.to(900); p.shared.glide(); p.rest();
  assert.equal(p.tracking(), false);
  assert.equal(p.barAttached(), false);
  assert.equal(p.root.attributes.size, 0);
  assert.equal(p.timers.size, 0);
});

test("a window made wider puts everything back", (t) => {
  const p = page(t, { bar: { top: 64, height: 69 } });
  p.to(1200); p.to(800);
  assert.equal(p.barAttached(), true);
  p.media.matches = true; p.to(820);
  assert.equal(p.tracking(), false);
  assert.equal(p.barAttached(), false);
  assert.equal(p.root.attributes.size, 0);
});
