import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

function fixture(t, { links = false, resolveHref } = {}) {
  const priorWindow = globalThis.window;
  globalThis.window = { setTimeout: () => 0 };
  t.after(() => { globalThis.window = priorWindow; });
  const slots = [];
  let cursor = 0, rendering = false, renderChanged = false;
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (next) => {
        const value = typeof next === "function" ? next(slots[index]) : next;
        if (rendering && value !== slots[index]) renderChanged = true;
        slots[index] = value;
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useEffect() {}, useLayoutEffect() {},
  };
  const changes = [], navigations = [], focus = [], focusOptions = [], blurs = [], linkClicks = [];
  const push = (href, options) => navigations.push([href, options]);
  const Component = loadWithStubs(
    process.env.SEGMENTED_CONTROL_SOURCE ?? "src/components/SegmentedControl.tsx", {
      react: hooks, "react/jsx-runtime": jsx, "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ push }) },
    },
  ).default;
  const options = ["week", "month", "all"].map(value => ({ value, label: value,
    ...(links ? { href: `/fixture?range=${value}` } : {}) }));
  let propValue = "week", propResetKey, tree;
  const captured = new Set();
  const target = {
    setPointerCapture: id => captured.add(id),
    hasPointerCapture: id => captured.has(id),
    releasePointerCapture: id => captured.delete(id),
  };
  const controls = () => nodes(tree).filter(node => node.props?.role === "radio" || node.props?.href);
  function render(nextValue = propValue, nextResetKey = propResetKey) {
    propValue = nextValue;
    propResetKey = nextResetKey;
    let count = 0;
    do {
      assert.ok(count++ < 10, "render-phase state must converge");
      cursor = 0; renderChanged = false; rendering = true;
      tree = Component({ options, value: propValue, resetKey: propResetKey, name: "period", label: "Period", linkScroll: false,
        onChange: value => changes.push(value), onLinkClick: () => linkClicks.push(true),
        navigateHref: resolveHref ? (href, options) => push(resolveHref(href), options) : undefined });
      rendering = false;
    } while (renderChanged);
    controls().forEach((control, index) => control.props.ref({
      getBoundingClientRect: () => ({ left: index * 100, width: 100 }),
      focus: optionsArg => { focus.push(options[index].value); focusOptions.push(optionsArg); },
      blur: () => blurs.push(options[index].value),
    }));
    return tree;
  }
  const pointer = (x, { id = 1, y = 0 } = {}) => ({ pointerId: id, button: 0, isPrimary: id === 1,
    clientX: x, clientY: y, currentTarget: target, target });
  function click(value, modifiers = {}) {
    const control = controls().find(control => control.props.children === value);
    let prevented = false;
    const event = { button: 0, detail: 1, ...modifiers, preventDefault() { prevented = true; } };
    control.props.onClick(event);
    // This is the Link's default navigation port, not an actual App Router.
    if (links && !prevented && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
      push(control.props.href, { scroll: false });
    render();
  }
  function beginDrag(from, to) {
    tree.props.onPointerDown(pointer(from));
    tree.props.onPointerMove(pointer(to));
    render();
  }
  render();
  return { get tree() { return tree; }, render, pointer, click, beginDrag, changes, navigations, focus, focusOptions, blurs, linkClicks,
    captured, selected: () => nodes(tree).find(node => node.props?.name === "period").props.value };
}

test("dragging back to the current URL supersedes an earlier pending link choice", t => {
  const f = fixture(t, { links: true });
  f.click("month");
  f.beginDrag(150, 25);
  f.tree.props.onPointerUp(f.pointer(25));
  f.render();
  assert.deepEqual(f.navigations.map(([href]) => href), ["/fixture?range=month", "/fixture?range=week"]);
  assert.equal(f.selected(), "week");
  assert.equal(f.linkClicks.length, 2);
  assert.deepEqual(f.navigations[1][1], { scroll: false });
});

test("radio-mode navigation callbacks also receive a deliberate return to the unsettled original value", t => {
  const f = fixture(t);
  f.click("month");
  f.beginDrag(150, 25);
  f.tree.props.onPointerUp(f.pointer(25));
  f.render();
  assert.deepEqual(f.changes, ["month", "week"]);
  assert.equal(f.selected(), "week");
  assert.deepEqual(f.navigations, []);
});

test("cancelling a preview preserves the already-requested choice instead of rewinding its highlight", t => {
  const f = fixture(t, { links: true });
  f.click("month");
  f.beginDrag(150, 250);
  f.tree.props.onPointerCancel(f.pointer(250));
  f.render();
  assert.equal(f.selected(), "month");
  assert.equal(f.navigations.length, 1);
});

test("a preview returning to the already-requested choice does not duplicate navigation", t => {
  const f = fixture(t, { links: true });
  f.click("month");
  f.beginDrag(140, 160);
  f.tree.props.onPointerUp(f.pointer(160));
  f.render();
  assert.equal(f.selected(), "month");
  assert.equal(f.navigations.length, 1);
  assert.deepEqual(f.changes, []);
});

for (const eventName of ["onPointerUp", "onPointerCancel"]) {
  test(`another pointer's ${eventName} cannot discard the primary gesture`, t => {
    const f = fixture(t);
    f.beginDrag(25, 150);
    f.tree.props[eventName](f.pointer(150, { id: 2 }));
    f.render();
    assert.equal(f.selected(), "month");
    f.tree.props.onPointerUp(f.pointer(150));
    f.render();
    assert.deepEqual(f.changes, ["month"]);
    assert.equal(f.captured.has(1), false);
  });
}

test("unexpected capture loss cancels only its preview and cannot commit on a later release", t => {
  const f = fixture(t);
  f.beginDrag(25, 150);
  f.captured.delete(1);
  f.tree.props.onLostPointerCapture?.(f.pointer(150));
  f.render();
  assert.equal(f.selected(), "week");
  f.tree.props.onPointerUp(f.pointer(150));
  assert.deepEqual(f.changes, []);
});

test("a child's implicit capture transfer does not cancel the track's active gesture", t => {
  const f = fixture(t);
  f.beginDrag(25, 150);
  f.tree.props.onLostPointerCapture?.({ ...f.pointer(150), target: {} });
  f.render();
  assert.equal(f.selected(), "month");
  f.tree.props.onPointerUp(f.pointer(150));
  assert.deepEqual(f.changes, ["month"]);
});

test("settling an earlier navigation mid-gesture cannot erase the newer release's preview", t => {
  const f = fixture(t, { links: true });
  f.click("month");
  f.beginDrag(150, 250);
  f.render("month");
  f.tree.props.onPointerUp(f.pointer(250));
  f.render();
  assert.equal(f.selected(), "all");
  assert.deepEqual(f.navigations.map(([href]) => href), ["/fixture?range=month", "/fixture?range=all"]);
});

test("a release already matched by fresh props makes no extra request", t => {
  const f = fixture(t);
  f.beginDrag(25, 250);
  f.render("all");
  f.tree.props.onPointerUp(f.pointer(250));
  f.render();
  assert.equal(f.selected(), "all");
  assert.deepEqual(f.changes, []);
});

test("cancellation cannot resurrect an earlier choice after another navigation settles at the same value", t => {
  const f = fixture(t, { links: true });
  f.click("month");
  f.beginDrag(150, 250);
  f.render("week", "other-filter-settled");
  f.tree.props.onPointerCancel(f.pointer(250));
  f.render();
  assert.equal(f.selected(), "week");
  assert.equal(f.navigations.length, 1);
});

test("returning to the settled value after a navigation reset remains a no-op", t => {
  const f = fixture(t, { links: true });
  f.click("month");
  f.beginDrag(150, 25);
  f.render("week", "other-filter-settled");
  f.tree.props.onPointerUp(f.pointer(25));
  f.render();
  assert.equal(f.selected(), "week");
  assert.equal(f.navigations.length, 1);
  assert.deepEqual(f.changes, []);
});

test("pointer release hands sequential keyboard focus past the released option without scrolling or a halo", t => {
  const f = fixture(t);
  f.beginDrag(25, 250);
  f.tree.props.onPointerUp(f.pointer(250));
  f.render();
  assert.equal(f.selected(), "all");
  assert.deepEqual(f.focus, ["all"]);
  assert.deepEqual(f.focusOptions, [{ preventScroll: true }]);
  assert.deepEqual(f.blurs, ["all"]);
});

for (const modifier of ["altKey", "ctrlKey", "metaKey"]) {
  test(`${modifier} arrow shortcuts are left to the browser or operating system`, t => {
    const f = fixture(t);
    let prevented = false;
    f.tree.props.onKeyDown({ key: "ArrowLeft", [modifier]: true,
      preventDefault() { prevented = true; } });
    assert.equal(prevented, false);
    assert.deepEqual(f.changes, []);
    assert.deepEqual(f.focus, []);
  });
}

test("ordinary keyboard selection still aligns focus, radio selection and submitted value", t => {
  const f = fixture(t);
  for (const key of ["ArrowRight", "End", "Home", "ArrowLeft"]) {
    f.tree.props.onKeyDown({ key, preventDefault() {} });
    f.render();
    const checked = nodes(f.tree).filter(node => node.props?.["aria-checked"]);
    assert.equal(checked.length, 1);
    assert.equal(checked[0].props.children, f.selected());
    assert.equal(f.focus.at(-1), f.selected());
  }
  assert.deepEqual(f.changes, ["month", "all", "week", "all"]);
});

test("ordinary and vertical-scroll cancellation make no request", t => {
  const f = fixture(t);
  f.beginDrag(25, 150);
  f.tree.props.onPointerCancel(f.pointer(150));
  f.render();
  assert.equal(f.selected(), "week");
  f.tree.props.onPointerDown(f.pointer(25));
  f.tree.props.onPointerMove(f.pointer(27, { y: 70 }));
  f.tree.props.onPointerUp(f.pointer(160, { y: 75 }));
  assert.deepEqual(f.changes, []);
  assert.deepEqual(f.navigations, []);
});

test("a modified link click preserves its native new-tab intent and the current selection", t => {
  const f = fixture(t, { links: true });
  f.click("month", { metaKey: true });
  assert.equal(f.selected(), "week");
  assert.deepEqual(f.navigations, []);
  assert.deepEqual(f.linkClicks, []);
});

test("link clicks resolve the latest shared query exactly once without duplicate default navigation", t => {
  const resolved = [];
  const f = fixture(t, { links: true, resolveHref: href => { resolved.push(href); return `${href}&tag=oak`; } });
  f.click("month");
  assert.deepEqual(resolved, ["/fixture?range=month"]);
  assert.deepEqual(f.navigations.map(([href]) => href), ["/fixture?range=month&tag=oak"]);
});

test("a link drag resolves its destination at release, not pointer-down", t => {
  const resolved = [];
  const f = fixture(t, { links: true, resolveHref: href => { resolved.push(href); return `${href}&tag=oak`; } });
  f.beginDrag(25, 250);
  assert.deepEqual(resolved, []);
  f.tree.props.onPointerUp(f.pointer(250)); f.render();
  assert.deepEqual(resolved, ["/fixture?range=all"]);
  assert.deepEqual(f.navigations.map(([href]) => href), ["/fixture?range=all&tag=oak"]);
});

test("native modified links do not invoke or mutate the shared query resolver", t => {
  let calls = 0;
  const f = fixture(t, { links: true, resolveHref: href => { calls++; return href; } });
  for (const modifier of ["metaKey", "ctrlKey", "shiftKey", "altKey", "defaultPrevented"])
    f.click("month", { [modifier]: true });
  assert.equal(calls, 0);
  assert.deepEqual(f.navigations, []);
  assert.deepEqual(f.linkClicks, []);
});

test("sliders: a link option can't start the browser's own drag, which cancelled the slide", () => {
  const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
  const react = {
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }), useEffect() {}, useLayoutEffect() {},
  };
  const SegmentedControl = loadWithStubs("src/components/SegmentedControl.tsx", {
    react, "react/jsx-runtime": jsx, "next/link": { default: "a" }, "next/navigation": { useRouter: () => ({}) },
  }).default;
  const tree = SegmentedControl({ label: "Filter", value: "all", options: [{ value: "all", label: "All", href: "/a" }, { value: "sold", label: "Sold", href: "/b" }] });
  const links = [tree.props.children].flat(2).filter((node) => node?.type === "a");
  assert.equal(links.length, 2);
  assert.ok(links.every((link) => link.props.draggable === false));
  let prevented = false;
  tree.props.onDragStart({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
});

test("a resized tab row centers its selection relative to the scroller, not the page", t => {
  const observed = new Set(), scrolls = [], slots = [];
  let index, layout, effect, resize;
  const row = { clientWidth: 200, clientLeft: 1, scrollWidth: 500, scrollLeft: 30,
    getBoundingClientRect: () => ({ left: 320 }), scrollTo: options => scrolls.push(options) };
  const track = { parentElement: row, offsetLeft: 780, getBoundingClientRect: () => ({ left: 301 }) };
  const globals = {
    window: { matchMedia: () => ({ matches: true }) },
    getComputedStyle: () => ({ overflowX: "auto" }),
    ResizeObserver: class {
      constructor(fn) { resize = fn; }
      observe(node) { observed.add(node); }
      disconnect() { observed.clear(); }
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => { if (prior) Object.defineProperty(globalThis, name, prior); else delete globalThis[name]; });
  }
  const hooks = {
    useRef(value) { return slots[index++] ??= { current: value }; },
    useState(value) {
      const cell = hooks.useRef(value);
      return [cell.current, next => { cell.current = typeof next === "function" ? next(cell.current) : next; }];
    },
    useLayoutEffect(fn) { layout = fn; },
    useEffect(fn) { effect = fn; },
  };
  const Control = loadWithStubs("src/components/SegmentedControl.tsx", {
    react: hooks, "react/jsx-runtime": jsx, "next/navigation": { useRouter: () => ({}) },
  }).default;
  function render() {
    index = 0;
    const tree = Control({ label: "Filter", value: "all", options: [{ label: "All", value: "all" }] });
    tree.props.ref.current = track;
    nodes(tree).find(node => node.props?.role === "radio").props.ref({ offsetLeft: 200, offsetWidth: 60 });
    return tree;
  }
  render();
  const cleanup = layout();
  assert.ok(observed.has(row));
  assert.match(render().props.className, /touch-auto/);
  effect();
  assert.deepEqual(scrolls, [{ left: 140, behavior: "auto" }]);
  row.clientWidth = 160;
  resize();
  render();
  effect();
  assert.equal(scrolls.at(-1).left, 160);
  row.clientWidth = 600;
  resize();
  assert.match(render().props.className, /touch-pan-y/);
  cleanup();
  assert.equal(observed.size, 0);
});
