import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.SHOP_SECTION_NAV_SOURCE_ROOT ?? process.cwd();
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const sections = [{ id: "shop", label: "Shop" }, { id: "about", label: "About" }, { id: "policies", label: "Policies & FAQ" }];
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

// Actual SectionTabs hooks, click/scroll/settle handlers and anchor props, with
// explicit DOM geometry/history/clock ports. Native App Router Back/Forward and
// painting need a separate browser run; this history port proves only calls.
function fixture(t, { url = "https://fixture.local/seller/oak?sort=recent&city=Austin", reduce = false, entries = sections } = {}) {
  const original = { window: globalThis.window, document: globalThis.document, now: Date.now };
  const slots = [], effects = [], listeners = new Map(), timers = new Map(), frames = new Map(), pushes = [], scrolls = [], focus = [], sideways = [], glides = [];
  let cursor = 0, dirty = false, tree, now = 1000, serial = 0;
  const location = new URL(url);
  const targets = new Map(entries.map(({ id }, index) => [id, {
    id,
    getBoundingClientRect: () => ({ top: index * 1200 - window.scrollY }),
    scrollIntoView: options => scrolls.push({ id, options }),
    focus: options => { focus.push({ id, options }); document.activeElement = targets.get(id); },
  }]));
  const nav = { getBoundingClientRect: () => ({ bottom: 140 }) };
  const list = { clientWidth: 230, scrollLeft: 0, scrollTo: options => sideways.push(options) };
  const tabElements = new Map(entries.map(({ id }, index) => [id, { offsetLeft: index * 120, offsetWidth: 110 }]));
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], next => {
        const value = typeof next === "function" ? next(slots[index]) : next;
        if (!Object.is(value, slots[index])) dirty = true;
        slots[index] = value;
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useEffect(fn, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) {
        const cleanup = slots[index]?.cleanup; slots[index] = { deps };
        effects.push(() => { cleanup?.(); slots[index].cleanup = fn(); });
      }
    },
  };
  Date.now = () => now;
  globalThis.window = {
    location, scrollY: 0, innerHeight: 800,
    matchMedia: () => ({ matches: reduce }),
    history: { pushState(state, title, href) { pushes.push({ state, title, href }); location.href = new URL(href, location).href; } },
    addEventListener: (type, handler) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(handler); },
    removeEventListener: (type, handler) => listeners.get(type)?.delete(handler),
    setTimeout: (fn, delay) => { const id = ++serial; timers.set(id, { fn, due: now + delay }); return id; },
    clearTimeout: id => timers.delete(id),
    requestAnimationFrame: fn => { const id = ++serial; frames.set(id, fn); return id; },
    cancelAnimationFrame: id => frames.delete(id),
  };
  globalThis.document = { getElementById: id => targets.get(id) ?? null, documentElement: { scrollHeight: 5000 }, activeElement: null };
  const Component = loadWithStubs(resolve(root, "src/components/SectionTabs.tsx"), {
    react: hooks, "react/jsx-runtime": jsx, "@/components/ScrollFadeRow": { default: "fade-row" },
    "@/components/PhoneHeaderBar": { default: "phone-bar" },
    // On phones this keeps the header and tabs in view while the page glides.
    "@/lib/phoneHeader": { phoneHeader: { glide: () => glides.push(scrolls.length) } },
  }).default;
  let retired = false;
  function cleanup() {
    if (retired) return; retired = true;
    for (const slot of slots) slot?.cleanup?.();
    Object.assign(globalThis, { window: original.window, document: original.document }); Date.now = original.now;
  }
  t.after(cleanup);
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 15, "section effects must converge");
      cursor = 0; dirty = false; tree = Component({ sections: entries, label: "Shop sections" });
      const navigation = nodes(tree).find(node => node.type === "nav");
      if (navigation) navigation.props.ref.current = nav;
      const row = nodes(tree).find(node => node.type === "fade-row");
      if (row) row.props.scrollRef.current = list;
      for (const node of nodes(tree).filter(node => node.type === "a")) node.props.ref(tabElements.get(node.props.href.slice(1)));
      while (effects.length) effects.shift()();
    } while (dirty);
    return tree;
  }
  render();
  return {
    tree: () => tree, render, location, pushes, scrolls, focus, sideways, glides, timers, frames, listeners, cleanup,
    active: () => nodes(tree).find(node => node.type === "a" && node.props["aria-current"] === "location")?.props.href,
    click(id, overrides = {}) {
      const anchor = nodes(tree).find(node => node.type === "a" && node.props.href === `#${id}`); assert.ok(anchor);
      const event = { button: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...overrides };
      anchor.props.onClick(event); render(); return event;
    },
    scroll(y) {
      window.scrollY = y;
      for (const handler of listeners.get("scroll") ?? []) handler();
      const pending = [...frames.values()]; frames.clear(); for (const frame of pending) frame();
      render();
    },
    advance(ms) {
      now += ms;
      const due = [...timers].filter(([, item]) => item.due <= now);
      for (const [id, timer] of due) { timers.delete(id); timer.fn(); }
      render();
    },
  };
}

test("ordinary shop section activation records its fragment without losing pathname/query or scrolling twice", t => {
  const f = fixture(t), event = f.click("about");
  assert.equal(event.defaultPrevented, true);
  assert.equal(f.location.href, "https://fixture.local/seller/oak?sort=recent&city=Austin#about");
  assert.deepEqual(f.pushes, [{ state: null, title: "", href: "#about" }]);
  assert.equal(f.active(), "#about");
  assert.deepEqual(f.scrolls, [{ id: "about", options: { behavior: "smooth", block: "start" } }]);
  assert.deepEqual(f.focus, [{ id: "about", options: { preventScroll: true } }]);
  assert.deepEqual(f.glides, [0], "the header is told once, before the page moves");
});
test("keyboard-generated primary activation shares the fragment/focus behavior", t => {
  const f = fixture(t); f.click("policies", { detail: 0 });
  assert.equal(f.location.hash, "#policies"); assert.equal(f.focus.at(-1).id, "policies");
});
test("choosing successive sections records successive destinations rather than replacing the current entry", t => {
  const f = fixture(t); f.click("about"); f.click("policies");
  assert.deepEqual(f.pushes.map(call => call.href), ["#about", "#policies"]);
  assert.equal(f.location.search, "?sort=recent&city=Austin");
});
test("reselecting the current fragment still focuses/scrolls but does not add duplicate history", t => {
  const f = fixture(t, { url: "https://fixture.local/seller/oak?sort=recent#about" });
  f.click("about"); assert.deepEqual(f.pushes, []); assert.equal(f.scrolls.length, 1);
  f.click("policies"); f.click("policies"); assert.equal(f.pushes.length, 1); assert.equal(f.scrolls.length, 3);
});
test("reduced motion updates the fragment but retains auto scrolling", t => {
  const f = fixture(t, { reduce: true }); f.click("about");
  assert.equal(f.location.hash, "#about"); assert.equal(f.scrolls[0].options.behavior, "auto");
  f.scroll(1200); assert.equal(f.active(), "#about");
});
for (const gesture of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
  test(`modified/non-primary activation remains native: ${JSON.stringify(gesture)}`, t => {
    const f = fixture(t), event = f.click("about", gesture);
    assert.equal(event.defaultPrevented, !!gesture.defaultPrevented);
    assert.deepEqual(f.pushes, []); assert.deepEqual(f.scrolls, []); assert.deepEqual(f.focus, []);
    assert.equal(nodes(f.tree()).find(node => node.type === "a" && node.props.href === "#about").props.href, "#about");
  });
}
test("a missing destination leaves the actual anchor unhandled", t => {
  const f = fixture(t); document.getElementById = () => null;
  assert.equal(f.click("about").defaultPrevented, false); assert.deepEqual(f.pushes, []);
});
test("section IDs are encoded as fragments, never interpreted as a path or query", t => {
  const id = "care & finish", f = fixture(t, { entries: [sections[0], { id, label: "Care" }] });
  f.click(id); assert.equal(f.location.hash, "#care%20%26%20finish");
  assert.equal(f.location.pathname, "/seller/oak"); assert.equal(f.location.search, "?sort=recent&city=Austin");
  assert.equal(f.focus.at(-1).id, id);
});
test("scroll spy updates the active tab without writing navigation history", t => {
  const f = fixture(t); f.scroll(1200); assert.equal(f.active(), "#about");
  f.scroll(2400); assert.equal(f.active(), "#policies"); assert.deepEqual(f.pushes, []); assert.equal(f.location.hash, "");
});
test("an interrupted smooth glide still settles its indicator without rewriting the clicked fragment", t => {
  const f = fixture(t); f.click("policies"); f.scroll(1200);
  assert.equal(f.active(), "#policies"); f.advance(1000); assert.equal(f.active(), "#about");
  assert.equal(f.location.hash, "#policies"); assert.equal(f.pushes.length, 1);
});
test("unmount retires scroll/resize listeners, pending frame and glide timer", t => {
  const f = fixture(t); f.click("about"); f.scroll(200);
  assert.ok(f.timers.size > 0); f.cleanup();
  assert.equal(f.timers.size, 0); assert.equal(f.frames.size, 0);
  assert.ok([...f.listeners.values()].every(set => set.size === 0));
});
