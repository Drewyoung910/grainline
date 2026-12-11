import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.MENU_EXIT_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join("");
  return tree && typeof tree === "object" ? text(tree.props?.children) : "";
}

// Actual components, hooks, breakpoint helper, handlers and cleanup. Explicit
// commit/removal/focus/media/clock ports model DOM ownership; no real account,
// Clerk call, native resize or browser paint is performed by this fixture.
function fixture(t, kind = "pill", linkMode = false) {
  const original = { window: globalThis.window, document: globalThis.document };
  const slots = [], effects = [], timers = new Map(), listeners = new Map(), mediaListeners = new Set(), elements = new Map();
  const changes = [], focusCalls = [], signOutCalls = [];
  const refKeys = new WeakMap(); let refSerial = 0;
  let cursor = 0, dirty = false, tree, serial = 0, now = 0, pathname = "/dashboard/analytics", mounted = true;
  let value = "last30";
  const media = { matches: true, addEventListener: (type, fn) => { assert.equal(type, "change"); mediaListeners.add(fn); }, removeEventListener: (_type, fn) => mediaListeners.delete(fn) };
  const same = (a, b) => a && b && a.length === b.length && a.every((entry, index) => Object.is(entry, b[index]));
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], next => {
        if (!mounted) return;
        const nextValue = typeof next === "function" ? next(slots[index]) : next;
        if (!Object.is(nextValue, slots[index])) dirty = true;
        slots[index] = nextValue;
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useId() { const index = cursor++; return slots[index] ??= `menu-fixture-${index}`; },
    useCallback(fn, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) slots[index] = { deps, fn };
      return slots[index].fn;
    },
    useEffect(fn, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) {
        const cleanup = slots[index]?.cleanup; slots[index] = { deps };
        effects.push(() => { cleanup?.(); slots[index].cleanup = fn(); });
      }
    },
  };
  function element(key) {
    if (!elements.has(key)) elements.set(key, {
      key, isConnected: false, parent: null,
      contains(target) { while (target) { if (target === this) return true; target = target.parent; } return false; },
      focus(options) { document.activeElement = this; focusCalls.push({ key, options }); },
      blur() { if (document.activeElement === this) document.activeElement = body; },
    });
    return elements.get(key);
  }
  const body = element("body"), outside = element("outside"); body.isConnected = outside.isConnected = true;
  globalThis.document = {
    body, activeElement: body,
    addEventListener: (type, fn) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener: (type, fn) => listeners.get(type)?.delete(fn),
  };
  globalThis.window = {
    setTimeout: (fn, delay) => { const id = ++serial; timers.set(id, { fn, due: now + delay }); return id; },
    clearTimeout: id => timers.delete(id),
    matchMedia: query => { assert.equal(query, "(min-width: 1024px)"); return media; },
  };
  const breakpoint = loadWithStubs(source("src/hooks/useBreakpointChange.ts"), { react: hooks });
  const provider = () => { throw new Error("No actual sign-out is permitted in this fixture"); };
  const Component = loadWithStubs(source(kind === "pill" ? "src/components/PillSelect.tsx" : "src/components/UserAvatarMenu.tsx"), {
    react: hooks, "react/jsx-runtime": jsx, "next/link": { default: "link" },
    "next/navigation": { usePathname: () => pathname }, "@clerk/nextjs": { useClerk: () => ({ signOut: provider }) },
    "@/hooks/useBreakpointChange": breakpoint,
    "@/lib/signOutWithRetry": { signOutWithRetry: async (...args) => { signOutCalls.push(args); } },
    "@/lib/avatarInitials": { avatarInitial: () => "O" }, "@/components/IconHoverTip": { default: "hover-tip" },
  }).default;
  let domNodes = new Map();
  function commit(node, key = "root", parent = null) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach((child, index) => commit(child, `${key}.${index}`, parent)); return; }
    const ref = node.props?.ref;
    if (ref && typeof ref === "object" && !refKeys.has(ref)) refKeys.set(ref, `ref-${++refSerial}`);
    const el = element(refKeys.get(ref) ?? node.props?.id ?? node.props?.["aria-label"] ?? `${key}:${node.type}`);
    el.parent = parent; el.isConnected = true; domNodes.set(node, el);
    if (node.props?.ref && typeof node.props.ref === "object") node.props.ref.current = el;
    commit(node.props?.children, `${key}.children`, el);
  }
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 15, "menu effects must converge"); cursor = 0; dirty = false;
      tree = Component(kind === "pill" ? {
        label: "Date range", value, options: [{ value: "last30", label: "Last 30 days" }, { value: "week", label: "This week" }],
        onChange: next => { changes.push(next); value = next; }, hrefFor: linkMode ? next => `/browse?range=${next}` : undefined,
      } : { name: "Oak fixture", imageUrl: null, avatarImageUrl: null, role: "USER", hasSeller: true });
      for (const [key, el] of elements) if (key !== "body" && key !== "outside") el.isConnected = false;
      domNodes = new Map(); commit(tree);
      if (!document.activeElement.isConnected) document.activeElement = body;
      while (effects.length) effects.shift()();
    } while (dirty);
    return tree;
  }
  const trigger = () => nodes(tree).find(node => node.type === "button" && (node.props["aria-label"] ?? "").startsWith(kind === "pill" ? "Date range:" : "Account menu"));
  const choice = label => nodes(tree).find(node => ["button", "link"].includes(node.type) && text(node) === label);
  function dispatch(type, target, rest = {}) { for (const fn of [...(listeners.get(type) ?? [])]) fn({ target, ...rest }); render(); }
  let retired = false;
  function cleanup() {
    if (retired) return; retired = true; mounted = false;
    for (const slot of slots) slot?.cleanup?.(); Object.assign(globalThis, original);
  }
  t.after(cleanup); render();
  return {
    render, tree: () => tree, trigger, choice, timers, listeners, mediaListeners, changes, focusCalls, signOutCalls, provider, cleanup,
    focused: () => document.activeElement.key,
    triggerFocused: () => document.activeElement === domNodes.get(trigger()),
    dialog: () => nodes(tree).find(node => node.props?.role === "dialog"),
    open() { trigger().props.onClick(); render(); },
    pick(label, detail = 0, overrides = {}) {
      const node = choice(label); assert.ok(node); document.activeElement = domNodes.get(node);
      node.props.onClick({ detail, button: 0, ...overrides }); render();
    },
    escape() { dispatch("keydown", document.activeElement, { key: "Escape" }); },
    outside(pointer = false) {
      document.activeElement = outside;
      if (pointer) dispatch(kind === "pill" ? "pointerdown" : "mousedown", outside);
      else {
        tree.props.onBlur?.({ currentTarget: domNodes.get(tree), relatedTarget: outside });
        dispatch("focusin", outside);
      }
    },
    resize(matches) { media.matches = matches; for (const fn of [...mediaListeners]) fn({ matches }); render(); },
    navigate(next) { pathname = next; render(); },
    advance(ms) {
      const end = now + ms; let turns = 0;
      while ([...timers.values()].some(item => item.due <= end)) {
        assert.ok(turns++ < 30, "timers must settle");
        const [id, timer] = [...timers].sort((a, b) => a[1].due - b[1].due)[0];
        now = timer.due; timers.delete(id); timer.fn(); render();
      }
      now = end;
    },
  };
}

for (const [label, changes] of [["Last 30 days", []], ["This week", ["week"]]]) {
  test(`keyboard pill choice ${label} hands focus to the persistent trigger before removing the option`, t => {
    const f = fixture(t); f.open(); f.pick(label);
    assert.equal(f.triggerFocused(), true); assert.deepEqual(f.changes, changes);
    assert.equal(f.dialog().props.inert, true, "the fading choices cannot regain keyboard focus"); f.advance(160);
    assert.equal(f.dialog(), undefined); assert.equal(f.triggerFocused(), true);
    assert.match(f.trigger().props["aria-label"], new RegExp(label));
  });
}
test("pointer pill selection retains the existing no-trigger-focus path", t => {
  const f = fixture(t); f.open(); f.pick("This week", 1); f.advance(160);
  assert.equal(f.dialog(), undefined); assert.equal(f.triggerFocused(), false); assert.deepEqual(f.focusCalls, []);
});
test("Tab after a keyboard pill choice is not pulled back by its exit timer", t => {
  const f = fixture(t); f.open(); f.pick("This week"); f.outside(); f.advance(160);
  assert.equal(f.focused(), "outside"); assert.equal(f.dialog(), undefined);
});
test("Escape hands off focus immediately so a later outside choice is not overwritten", t => {
  const f = fixture(t); f.open(); f.pick("Last 30 days", 1); f.advance(160);
  f.open(); f.escape(); assert.equal(f.triggerFocused(), true);
  f.outside(); f.advance(160); assert.equal(f.focused(), "outside");
});
for (const pointer of [true, false]) {
  test(`outside ${pointer ? "pointer" : "focus"} dismissal preserves the outside control`, t => {
    const f = fixture(t); f.open(); f.outside(pointer); f.advance(160);
    assert.equal(f.dialog(), undefined); assert.equal(f.focused(), "outside");
    assert.deepEqual(f.focusCalls, []);
  });
}
test("link-mode pill choices keep native modified navigation and do not reclaim trigger focus", t => {
  const f = fixture(t, "pill", true); f.open(); f.pick("This week", 0, { metaKey: true }); f.advance(160);
  assert.ok(f.dialog()); assert.equal(f.choice("This week").props.href, "/browse?range=week");
  f.pick("This week"); f.advance(160);
  assert.equal(f.dialog(), undefined); assert.deepEqual(f.focusCalls, []); assert.deepEqual(f.changes, []);
});
test("pill unmount cancels its exit timer and removes document listeners", t => {
  const f = fixture(t); f.open(); f.pick("This week"); f.cleanup();
  assert.equal(f.timers.size, 0); assert.ok([...f.listeners.values()].every(set => set.size === 0));
});
test("account popup closes immediately when its desktop owner crosses below lg and does not return stale", t => {
  const f = fixture(t, "avatar"); f.open(); f.advance(0); assert.ok(f.dialog());
  f.resize(false); assert.equal(f.dialog(), undefined); assert.equal(f.trigger().props["aria-expanded"], false);
  f.resize(true); assert.equal(f.dialog(), undefined); assert.equal(f.signOutCalls.length, 0);
});
test("breakpoint cleanup cancels an Escape exit and never focuses the hidden account trigger", t => {
  const f = fixture(t, "avatar"); f.open(); f.advance(0); f.escape();
  assert.ok(f.timers.size > 0); f.outside(); f.resize(false);
  assert.equal(f.dialog(), undefined); assert.equal(f.timers.size, 0);
  f.advance(200); f.resize(true); assert.equal(f.focused(), "outside"); assert.equal(f.dialog(), undefined);
});
test("closed account breakpoint changes do not open, focus or schedule anything", t => {
  const f = fixture(t, "avatar"); f.resize(false); f.resize(true);
  assert.equal(f.dialog(), undefined); assert.deepEqual(f.focusCalls, []); assert.equal(f.timers.size, 0);
});
test("account Escape retains animated closure and its ordinary trigger focus handoff", t => {
  const f = fixture(t, "avatar"); f.open(); f.advance(0); f.escape(); assert.ok(f.dialog());
  f.advance(160); assert.equal(f.dialog(), undefined); assert.equal(f.triggerFocused(), true);
});
test("account pathname navigation still cancels an open popup immediately", t => {
  const f = fixture(t, "avatar"); f.open(); f.advance(0); f.navigate("/account");
  assert.equal(f.dialog(), undefined); assert.equal(f.timers.size, 0);
});
test("account unmount removes the actual breakpoint subscription, document listeners and timer", t => {
  const f = fixture(t, "avatar"); f.open();
  assert.ok(f.mediaListeners.size <= 1); f.cleanup(); assert.equal(f.mediaListeners.size, 0);
  assert.equal(f.timers.size, 0); assert.ok([...f.listeners.values()].every(set => set.size === 0));
});
test("account sign-out retains its existing shared-helper call without invoking a provider", t => {
  const f = fixture(t, "avatar"); f.open(); f.pick("Sign out"); f.advance(160);
  assert.equal(f.dialog(), undefined); assert.deepEqual(f.signOutCalls, [[f.provider, "user-avatar-menu"]]);
});
