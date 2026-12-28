import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.RELATED_VIEWER_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { Fragment: "fragment", jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) };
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
const url = letter => `https://fixture.invalid/${letter}.jpg`;
const photo = letter => ({ id: letter, url: url(letter), altText: `${letter} alt`, listingId: `listing-${letter}`, listingTitle: `${letter} piece` });
const event = extra => ({ stopPropagation() {}, preventDefault() { this.defaultPrevented = true; }, defaultPrevented: false, ...extra });

// Actual components, shared focus/scroll hooks and motion-lifecycle hook with
// explicit commit/DOM/focus/animation ports. No native gesture recognition,
// image download, real animation paint or account/provider operation occurs.
function fixture(t, kind, initial = ["A", "B", "C"]) {
  const original = Object.fromEntries(["window", "document", "Element", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLSelectElement"]
    .map(key => [key, globalThis[key]]));
  const documentHandlers = new Map(), windowHandlers = new Map(), timers = new Map(), elements = new Map();
  const grows = [], shrinks = [], slots = []; let cursor = 0, dirty = false, effects = [], tree, letters = initial, workshop = null, timerSerial = 0;
  const add = (map, type, fn) => { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn); };
  const remove = (map, type, fn) => map.get(type)?.delete(fn);
  class Element {
    constructor() { this.props = {}; this.children = []; this.parentElement = null; this.isConnected = true; }
    closest() { return null; }
    contains(other) { while (other) { if (other === this) return true; other = other.parentElement; } return false; }
    matches(selector) { return selector === ":disabled" && !!this.props.disabled; }
    querySelectorAll() { return this.children.flatMap(child => [...(child.type === "button" || child.props.href ? [child] : []), ...child.querySelectorAll()]); }
    focus() { document.activeElement = this; }
  }
  globalThis.Element = globalThis.HTMLElement = Element;
  globalThis.HTMLInputElement = class extends Element {};
  globalThis.HTMLTextAreaElement = class extends Element {};
  globalThis.HTMLSelectElement = class extends Element {};
  const body = new Element(), outside = new Element(); outside.parentElement = body;
  globalThis.document = { body, documentElement: new Element(), activeElement: outside,
    addEventListener: (type, fn) => add(documentHandlers, type, fn), removeEventListener: (type, fn) => remove(documentHandlers, type, fn) };
  globalThis.window = {
    visualViewport: { scale: 1 }, getComputedStyle: () => ({ visibility: "visible", display: "block", overflowY: "visible" }),
    addEventListener: (type, fn) => add(windowHandlers, type, fn), removeEventListener: (type, fn) => remove(windowHandlers, type, fn),
    setTimeout: fn => { const id = ++timerSerial; timers.set(id, fn); return id; }, clearTimeout: id => timers.delete(id),
  };
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], value => { const next = typeof value === "function" ? value(slots[index]) : value; if (!Object.is(slots[index], next)) { slots[index] = next; dirty = true; } }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useMemo(create, deps) { const index = cursor++; if (!same(slots[index]?.deps, deps)) slots[index] = { deps, value: create() }; return slots[index].value; },
    useEffect(create, deps) {
      const index = cursor++, previous = slots[index];
      if (!same(previous?.deps, deps)) effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: create() }; });
    },
  };
  hooks.useLayoutEffect = hooks.useEffect;
  hooks.useCallback = (fn, deps) => hooks.useMemo(() => fn, deps);
  const guards = loadWithStubs(source("src/lib/dialogFocus.ts"), { react: hooks });
  const motion = loadWithStubs(source("src/lib/usePhotoViewerMotion.ts"), { react: hooks,
    "@/lib/photoMotion": { growPhotoFrom: (...args) => grows.push(args), shrinkPhotoTo: (...args) => shrinks.push(args) } });
  const loaded = loadWithStubs(source(`src/components/${kind === "customer" ? "CustomerPhotosGallery" : kind === "seller" ? "SellerGallery" : "ImageLightbox"}.tsx`), {
    react: hooks, "react/jsx-runtime": jsx, "next/link": { default: "link" },
    "@/components/MediaImage": { default: "media-image" }, "@/lib/dialogFocus": guards,
    "@/lib/usePhotoNavigation": loadWithStubs(source("src/lib/usePhotoNavigation.ts"), { react: hooks, "@/lib/dialogFocus": guards }),
    "@/lib/usePhotoViewerMotion": motion, "@/lib/publicPaths": { publicListingPath: id => `/listing/${id}` },
  });
  const Component = loaded.ImageLightbox ?? loaded.default;
  let refSerial = 0; const refKeys = new WeakMap();
  function commit(node, path = "root", parent = body) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach((child, i) => commit(child, `${path}.${i}`, parent)); return; }
    const ref = node.props?.ref;
    if (ref && typeof ref === "object" && !refKeys.has(ref)) refKeys.set(ref, `ref-${++refSerial}`);
    const key = refKeys.get(ref) ?? node.key ?? `${path}:${String(node.type)}`;
    if (!elements.has(key)) elements.set(key, new Element());
    const el = elements.get(key); el.type = node.type; el.props = node.props ?? {}; el.children = []; el.parentElement = parent; el.isConnected = true;
    parent.children.push(el);
    if (typeof ref === "function") ref(el); else if (ref) ref.current = el;
    commit(node.props?.children, `${path}.children`, el);
  }
  const f = {
    grows, shrinks,
    render() {
      for (let turn = 0; turn < 20; turn += 1) {
        cursor = 0; dirty = false; effects = [];
        const props = kind === "customer" ? { photos: letters.map(photo) } : { images: letters.map(url), workshopImageUrl: workshop ? url(workshop) : null };
        if (kind === "review") {
          props.itemLabel = "review photo";
          props.images = letters.map(letter => ({ url: url(letter), altText: letter === "A" ? "  " : letter === "B" ? "  Oak edge  " : null }));
        }
        tree = Component(props);
        // Render-phase reconciliation must settle before refs/effects commit.
        if (dirty) continue;
        elements.forEach(el => { el.isConnected = false; }); body.children = [];
        commit(tree);
        for (const effect of effects) effect();
        if (!dirty) {
          for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
          return tree;
        }
      }
      assert.fail("viewer did not settle");
    },
    replace(next, workshopPhoto = workshop) { letters = next; workshop = workshopPhoto; return f.render(); },
    dialog: () => nodes(tree).find(node => node.props?.role === "dialog"),
    source: () => nodes(f.dialog()).find(node => node.type === "img" || node.type === "media-image")?.props.src,
    open(index = 0) {
      const buttons = nodes(tree).filter(node => node.type === "button" && /^(Open photo|View gallery image|Open reference image|Open review photo)/.test(node.props["aria-label"] ?? ""));
      assert.ok(buttons[index]); buttons[index].props.onClick(); return f.render();
    },
    action(label) { const control = nodes(f.dialog()).find(node => node.props?.["aria-label"] === label); assert.ok(control, label); control.props.onClick(event()); return f.render(); },
    key(key, modifiers = {}) { const e = event({ key, ...modifiers, target: document.activeElement }); for (const fn of documentHandlers.get("keydown") ?? []) fn(e); for (const fn of windowHandlers.get("keydown") ?? []) fn(e); return f.render(); },
    finishClose() { assert.ok(shrinks.length); shrinks.at(-1)[3](); return f.render(); },
    swipe(dx, dy, { scale = 1, remaining = false } = {}) {
      window.visualViewport.scale = scale;
      const touch = (x, y) => ({ identifier: 1, clientX: x, clientY: y });
      const dialog = f.dialog(); assert.ok(dialog);
      dialog.props.onTouchStart(event({ touches: [touch(500, 500)], targetTouches: [touch(500, 500)] }));
      dialog.props.onTouchMove?.(event({ touches: [touch(500 - dx, 500 - dy)], targetTouches: [touch(500 - dx, 500 - dy)] }));
      dialog.props.onTouchEnd(event({ touches: remaining ? [touch(500 - dx, 500 - dy)] : [], changedTouches: [touch(500 - dx, 500 - dy)] }));
      return f.render();
    },
    wheelBlocked() { const e = event({ target: body, deltaY: 100 }); for (const fn of documentHandlers.get("wheel") ?? []) fn(e); return e.defaultPrevented; },
    wheelGuards: () => documentHandlers.get("wheel")?.size ?? 0,
    focus: () => document.activeElement,
    outside,
  };
  t.after(() => {
    for (const slot of [...slots].reverse()) slot?.cleanup?.();
    for (const [key, value] of Object.entries(original)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
  });
  f.render(); return f;
}

test("review photos preserve their description through reorder and keyboard navigation", t => {
  const f = fixture(t, "review");
  const alt = () => nodes(f.dialog()).find(node => node.type === "img").props.alt;
  f.open(1);
  assert.equal(alt(), "Oak edge");
  f.replace(["B", "C", "A"]);
  assert.equal(f.source(), url("B"));
  assert.equal(alt(), "Oak edge");
  f.key("ArrowRight");
  assert.equal(alt(), "review photo 2");
  f.key("ArrowRight");
  assert.equal(alt(), "review photo 3");
});

test("commission reference images keep their original viewer labels", t => {
  const f = fixture(t, "reference");
  f.open(0);
  assert.equal(nodes(f.dialog()).find(node => node.type === "img").props.alt, "Reference 1");
});

for (const kind of ["customer", "seller", "reference"]) {
  test(`${kind}: selection follows its photo across reorder, then falls back within the reduced collection`, t => {
    const f = fixture(t, kind); f.open(1); assert.equal(f.source(), url("B"));
    f.replace(["B", "A", "C"]); assert.equal(f.source(), url("B"));
    f.replace(["A", "C"]); assert.ok([url("A"), url("C")].includes(f.source()));
    assert.ok(!/3 \/ 2/.test(text(f.dialog()))); assert.equal(f.wheelGuards(), 1);
  });
  test(`${kind}: shrinking the selected last photo to one never renders an empty media source`, t => {
    const f = fixture(t, kind); f.open(2); f.replace(["A"]);
    assert.equal(f.source(), url("A")); assert.ok(f.dialog());
    assert.doesNotMatch(text(f.dialog()), /\d \/ \d/);
  });
  test(`${kind}: empty props close the viewer and release actual scroll/focus guards; restoration does not reopen it`, t => {
    const f = fixture(t, kind); f.open(1); assert.equal(f.wheelBlocked(), true);
    f.replace([]); assert.equal(f.dialog(), undefined); assert.equal(f.wheelGuards(), 0); assert.equal(f.wheelBlocked(), false);
    assert.equal(f.focus(), f.outside);
    f.replace(["C", "A"]); assert.equal(f.dialog(), undefined); assert.equal(f.wheelGuards(), 0);
    f.open(0); assert.equal(f.source(), url("C"));
  });
  test(`${kind}: mostly vertical gestures and stationary taps do not change photos`, t => {
    const f = fixture(t, kind); f.open(0); f.swipe(60, 350); assert.equal(f.source(), url("A"));
    f.swipe(0, 0); assert.equal(f.source(), url("A"));
  });
  test(`${kind}: horizontal swipes navigate both directions and wrap`, t => {
    const f = fixture(t, kind); f.open(0); f.swipe(100, 10); assert.equal(f.source(), url("B"));
    f.swipe(-100, 10); assert.equal(f.source(), url("A"));
    f.swipe(-100, 10); assert.equal(f.source(), url("C"));
  });
  test(`${kind}: zoomed panning and incomplete multi-touch gestures do not select another photo`, t => {
    const f = fixture(t, kind); f.open(0); f.swipe(100, 10, { scale: 2 }); assert.equal(f.source(), url("A"));
    f.swipe(100, 10, { remaining: true }); assert.equal(f.source(), url("A"));
  });
  test(`${kind}: finishing a pinch cannot select a different photo`, t => {
    const f = fixture(t, kind);
    f.open();
    const touch = (identifier, clientX) => ({ identifier, clientX, clientY: 80 });
    const first = touch(1, 260), second = touch(2, 40), end = touch(1, 160);
    const dialog = f.dialog().props;
    dialog.onTouchStart(event({ touches: [first], targetTouches: [first] }));
    dialog.onTouchStart(event({ touches: [first, second], targetTouches: [first, second] }));
    dialog.onTouchEnd(event({ touches: [end], changedTouches: [second] }));
    dialog.onTouchEnd(event({ touches: [], changedTouches: [end] }));
    f.render();
    assert.equal(f.source(), url("A"));
    dialog.onTouchStart(event({ touches: [first], targetTouches: [first] }));
    dialog.onTouchMove(event({ touches: [first, second] }));
    dialog.onTouchEnd(event({ touches: [], changedTouches: [end] }));
    f.render();
    assert.equal(f.source(), url("A"));
    dialog.onTouchStart(event({ touches: [first], targetTouches: [first] }));
    dialog.onTouchEnd(event({ touches: [], changedTouches: [second] }));
    f.render();
    assert.equal(f.source(), url("A"));
    dialog.onTouchStart(event({ touches: [first], targetTouches: [first] }));
    dialog.onTouchCancel();
    dialog.onTouchEnd(event({ touches: [], changedTouches: [end] }));
    f.render();
    assert.equal(f.source(), url("A"));
    f.swipe(100, 0);
    assert.equal(f.source(), url("B"));
  });
  test(`${kind}: modified, composing or consumed arrows leave the photo alone`, t => {
    const f = fixture(t, kind);
    f.open();
    for (const flag of ["altKey", "metaKey", "ctrlKey", "shiftKey", "isComposing", "defaultPrevented"]) {
      f.key("ArrowLeft", { [flag]: true });
      assert.equal(f.source(), url("A"), flag);
    }
    f.key("ArrowLeft");
    assert.equal(f.source(), url("C"));
  });
  test(`${kind}: ordinary keyboard navigation and Escape retain existing guard cleanup`, t => {
    const f = fixture(t, kind); f.open(0); f.key("ArrowLeft"); assert.equal(f.source(), url("C"));
    f.key("ArrowRight"); assert.equal(f.source(), url("A"));
    f.key("Escape"); if (kind !== "customer") f.finishClose();
    assert.equal(f.dialog(), undefined); assert.equal(f.wheelGuards(), 0); assert.equal(f.focus(), f.outside);
  });
  test(`${kind}: props changing while closed do not create a dialog or scroll lock`, t => {
    const f = fixture(t, kind); f.replace(["C", "A"]); assert.equal(f.dialog(), undefined); assert.equal(f.wheelGuards(), 0);
    f.replace([]); assert.equal(f.dialog(), undefined); assert.equal(f.wheelBlocked(), false);
  });
}

for (const kind of ["seller", "reference"]) {
  test(`${kind}: retiring an empty viewer invalidates its pending close before a new viewer opens`, t => {
    const f = fixture(t, kind); f.open(0); f.action("Close"); assert.equal(f.shrinks.length, 1);
    f.replace([]); f.replace(["C"]); f.open(0);
    f.finishClose(); assert.ok(f.dialog()); assert.equal(f.source(), url("C")); assert.equal(f.wheelGuards(), 1);
  });
  test(`${kind}: repeated normal Close stays serialized and completes once`, t => {
    const f = fixture(t, kind); f.open(1); f.action("Close"); f.action("Close");
    assert.equal(f.shrinks.length, 1); f.finishClose(); assert.equal(f.dialog(), undefined); assert.equal(f.wheelGuards(), 0);
  });
  test(`${kind}: collection refresh within the same viewer does not discard its valid close completion`, t => {
    const f = fixture(t, kind); f.open(1); f.action("Close"); f.replace(["B", "A", "C"]);
    f.finishClose(); assert.equal(f.dialog(), undefined); assert.equal(f.wheelGuards(), 0);
  });
}

test("seller: inserting a workshop cover keeps the selected gallery photo, not its old numeric position", t => {
  const f = fixture(t, "seller"); f.open(1); f.replace(["A", "B", "C"], "workshop");
  assert.equal(f.source(), url("B")); assert.match(text(f.dialog()), /3 \/ 4/);
  f.replace(["A", "B", "C"], null); assert.equal(f.source(), url("B"));
});
