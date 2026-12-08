import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.FEEDBACK_FOCUS_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) };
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

// Actual provider/banner callbacks with explicit React commits, timer,
// focus-removal and storage ports; no notification, Undo, account or API action.
function fixture(t, kind = "toast", bannerProps = {}) {
  const original = Object.fromEntries(["window", "document", "setTimeout", "clearTimeout", "localStorage"]
    .map(key => [key, globalThis[key]]));
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const timers = new Map(), slots = [], dom = new Map(), storage = new Map(), writes = [], listeners = new Map();
  let serial = 0, cursor = 0, dirty = false, effects = [], tree;
  const focusCalls = [];
  const makeTarget = name => ({ name, isConnected: true, focus(options) { document.activeElement = this; focusCalls.push({ name, options }); } });
  const body = makeTarget("body"), origin = makeTarget("origin"), outside = makeTarget("outside"), destination = makeTarget("destination");
  globalThis.document = {
    body, activeElement: origin,
    querySelector: selector => dom.get(Number(selector.match(/data-toast-id="(\d+)"/)?.[1])) ?? null,
    getElementById: id => id === "fixture-destination" ? destination : null,
  };
  globalThis.window = { matchMedia: () => ({ matches: true }),
    addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: type => listeners.delete(type) };
  globalThis.setTimeout = (fn, delay = 0) => { const id = ++serial; timers.set(id, { fn, due: Date.now() + delay }); return id; };
  globalThis.clearTimeout = id => timers.delete(id);
  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => { writes.push([key, value]); storage.set(key, value); },
  };
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const hooks = {
    createContext: () => ({ Provider: "toast-context" }), useContext: () => tree.props.value,
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], value => { const next = typeof value === "function" ? value(slots[index]) : value; if (!Object.is(next, slots[index])) { slots[index] = next; dirty = true; } }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useMemo(create, deps) { const index = cursor++; if (!same(slots[index]?.deps, deps)) slots[index] = { deps, value: create() }; return slots[index].value; },
    useEffect(create, deps) {
      const index = cursor++, previous = slots[index];
      if (!same(previous?.deps, deps)) effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: create() }; });
    },
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
  hooks.useCallback = (fn, deps) => hooks.useMemo(() => fn, deps);
  const loaded = loadWithStubs(source(kind === "toast" ? "src/components/Toast.tsx" : "src/components/DismissibleBanner.tsx"), {
    react: hooks, "react/jsx-runtime": jsx, "@/components/icons": { X: "close-icon" },
  });
  const Component = kind === "toast" ? loaded.ToastProvider : loaded.default;
  const props = kind === "toast" ? { children: "Page" } : { children: "Banner", rejectedIds: ["rejected"], dismissFocusTargetId: "fixture-destination", ...bannerProps };
  const bannerButton = makeTarget("banner-dismiss");
  function commit() {
    const live = new Set();
    for (const node of nodes(tree).filter(node => node.props?.["data-toast-id"] !== undefined)) {
      const id = node.props["data-toast-id"]; live.add(id);
      if (!dom.has(id)) dom.set(id, { id, isConnected: true, contains: target => target?.toastId === id });
      dom.get(id).isConnected = true;
    }
    for (const [id, el] of dom) if (!live.has(id)) { el.isConnected = false; if (el.contains(document.activeElement)) document.activeElement = body; }
    if (kind === "banner" && !tree && document.activeElement === bannerButton) document.activeElement = body;
  }
  const f = {
    timers, writes, storage, focusCalls, origin, outside, destination,
    render() {
      for (let turn = 0; turn < 15; turn += 1) {
        cursor = 0; dirty = false; effects = []; tree = Component(props);
        if (dirty) continue;
        commit(); effects.forEach(effect => effect());
        if (!dirty) return tree;
      }
      assert.fail("feedback fixture did not settle");
    },
    tree: () => tree,
    notices: () => nodes(tree).filter(node => node.props?.role === "status" || node.props?.role === "alert"),
    messages: () => f.notices().map(node => text(node.props.children[0])),
    add(message, type = "success", action) { const id = tree.props.value.toast(message, type, action ? { action } : undefined); f.render(); return id; },
    focus(id) {
      const notice = f.notices().find(node => node.props["data-toast-id"] === id); assert.ok(notice);
      const from = document.activeElement; document.activeElement = { toastId: id };
      notice.props.onFocus({ relatedTarget: from, currentTarget: dom.get(id) }); f.render();
    },
    blur(id) {
      const notice = f.notices().find(node => node.props["data-toast-id"] === id); assert.ok(notice);
      document.activeElement = outside; notice.props.onBlur({ relatedTarget: outside, currentTarget: dom.get(id) }); f.render();
    },
    apiDismiss(id) { tree.props.value.dismiss(id); f.render(); },
    action(id) {
      const notice = f.notices().find(node => node.props["data-toast-id"] === id); assert.ok(notice);
      nodes(notice).find(node => node.type === "button" && !node.props["aria-label"]).props.onClick({ currentTarget: { closest: () => dom.get(id) } }); f.render();
    },
    dismissBanner(focused = true) {
      const button = nodes(tree).find(node => node.type === "button"); assert.ok(button);
      document.activeElement = focused ? bannerButton : outside;
      button.props.onClick({ currentTarget: bannerButton }); f.render();
    },
    active: () => document.activeElement,
    blockStorage() { localStorage.getItem = localStorage.setItem = () => { throw new Error("Blocked fixture storage"); }; },
    advance(ms) {
      const target = Date.now() + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.due <= target).sort((a, b) => a[1].due - b[1].due)[0];
        if (!next) break;
        t.mock.timers.setTime(next[1].due); timers.delete(next[0]); next[1].fn(); f.render();
      }
      t.mock.timers.setTime(target);
    },
  };
  t.after(() => {
    for (const slot of [...slots].reverse()) slot?.cleanup?.();
    assert.equal(timers.size, 0, "unmount clears every toast timer");
    for (const [key, value] of Object.entries(original)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
  });
  f.render(); return f;
}

test("capacity keeps the focused Undo and its focus while ordinary messages yield", t => {
  const f = fixture(t); let actions = 0;
  const id = f.add("Removed item", "info", { label: "Undo", onClick: () => { actions += 1; } }); f.focus(id);
  ["One", "Two", "Three", "Four"].forEach(message => f.add(message));
  assert.deepEqual(f.messages(), ["Removed item", "Three", "Four"]); assert.equal(f.active().toastId, id); assert.equal(actions, 0);
});
test("unfocused actions survive ordinary capacity churn until their existing timeout", t => {
  const f = fixture(t), id = f.add("Undo available", "info", { label: "Undo", onClick() {} });
  ["One", "Two", "Three", "Four"].forEach(message => f.add(message));
  assert.ok(f.messages().includes("Undo available")); f.advance(11_999); assert.ok(f.messages().includes("Undo available"));
  f.advance(1); assert.equal(f.notices().some(node => node.props["data-toast-id"] === id), false);
});
test("persistent errors are not silently evicted by later errors or success feedback", t => {
  const f = fixture(t); ["Error A", "Error B", "Error C", "Error D"].forEach(message => f.add(message, "error"));
  f.add("Saved"); f.advance(60_000);
  assert.deepEqual(f.messages(), ["Error A", "Error B", "Error C", "Error D"]);
  assert.ok(f.notices().every(node => node.props.role === "alert"));
});
test("protected overflow has one viewport-bounded scrollable stack rather than offscreen controls", t => {
  const f = fixture(t); for (let index = 0; index < 8; index += 1) f.add(`Error ${index}`, "error");
  const stack = nodes(f.tree()).find(node => /overflow-y-auto/.test(node.props?.className ?? ""));
  assert.ok(stack); assert.match(stack.props.className, /max-h-\[calc\(100dvh/);
  assert.equal(f.messages().length, 8);
});
test("ordinary success/info feedback still keeps only the three newest notices", t => {
  const f = fixture(t); ["One", "Two", "Three", "Four"].forEach(message => f.add(message));
  assert.deepEqual(f.messages(), ["Two", "Three", "Four"]); assert.equal(f.timers.size, 3);
});
test("a focused ordinary notice is retained, then yields after focus safely leaves", t => {
  const f = fixture(t), id = f.add("Saved"); f.focus(id);
  ["A", "B", "C"].forEach(message => f.add(message, "error")); assert.ok(f.messages().includes("Saved"));
  f.blur(id); assert.deepEqual(f.messages(), ["A", "B", "C"]); assert.equal(f.active(), f.outside);
});
test("programmatic dismissal uses the same focus release as the toast buttons", t => {
  const f = fixture(t), id = f.add("Retry available", "info", { label: "Retry", onClick() {} }); f.focus(id);
  f.apiDismiss(id); assert.equal(f.active(), f.origin); assert.deepEqual(f.focusCalls, [{ name: "origin", options: { preventScroll: true } }]);
});
test("dismissal never steals focus that already moved outside the toast", t => {
  const f = fixture(t), id = f.add("Saved"); f.focus(id); f.blur(id); f.apiDismiss(id);
  assert.equal(f.active(), f.outside); assert.deepEqual(f.focusCalls, []);
});
test("action focus handoff occurs before its callback, preserving a new callback destination", t => {
  const f = fixture(t), id = f.add("Open", "info", { label: "Open", onClick: () => f.destination.focus() });
  f.focus(id); f.action(id); assert.equal(f.active(), f.destination); assert.deepEqual(f.messages(), []);
});
test("focus still pauses expiry and resumes only the remaining lifetime", t => {
  const f = fixture(t), id = f.add("Saved"); f.advance(4_000); f.focus(id); f.advance(30_000);
  assert.deepEqual(f.messages(), ["Saved"]); f.blur(id); f.advance(1_999); assert.deepEqual(f.messages(), ["Saved"]);
  f.advance(1); assert.deepEqual(f.messages(), []);
});
test("focused banner dismissal transfers focus to its explicit nearby target and preserves storage behavior", t => {
  const f = fixture(t, "banner"); f.dismissBanner();
  assert.equal(f.tree(), null); assert.equal(f.active(), f.destination);
  assert.deepEqual(f.writes, [["dismissed-rejected-ids", '["rejected"]']]);
});
test("pointer banner dismissal does not steal focus from another control", t => {
  const f = fixture(t, "banner"); f.dismissBanner(false); assert.equal(f.tree(), null); assert.equal(f.active(), f.outside);
  assert.deepEqual(f.focusCalls, []);
});
test("blocked banner storage still permits local dismissal and focused recovery", t => {
  const f = fixture(t, "banner"); f.blockStorage(); f.dismissBanner(); assert.equal(f.tree(), null); assert.equal(f.active(), f.destination);
});

for (const [path, tag] of [["src/app/dashboard/page.tsx", "h1"], ["src/app/dashboard/listings/(manage)/page.tsx", "ul"]]) {
  test(`${path}: the actual banner caller supplies a matching programmatically focusable destination`, () => {
    const sf = ts.createSourceFile(path, readFileSync(source(path), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const openings = [];
    const visit = node => { if (ts.isJsxOpeningElement(node)) openings.push(node); ts.forEachChild(node, visit); }; visit(sf);
    const attr = (node, name) => node.attributes.properties.find(property => ts.isJsxAttribute(property) && property.name.text === name)?.initializer;
    const banner = openings.find(node => node.tagName.getText(sf) === "DismissibleBanner"); assert.ok(banner);
    const targetId = attr(banner, "dismissFocusTargetId"); assert.ok(targetId && ts.isStringLiteral(targetId));
    const destination = openings.find(node => node.tagName.getText(sf) === tag && attr(node, "id")?.text === targetId.text); assert.ok(destination);
    assert.equal(attr(destination, "tabIndex")?.getText(sf), "{-1}");
  });
}
