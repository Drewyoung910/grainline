import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.ANALYTICS_CHART_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
// Compile the actual page module and expose its existing local chart only to
// this in-memory test. No duplicate chart implementation or app export is added.
const javascript = ts.transpileModule(`${readFileSync(source("src/app/dashboard/analytics/page.tsx"), "utf8")}\nexports.chart = LineChartSection;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const money = loadWithStubs(source("src/lib/money.ts"));
const layout = loadWithStubs(source("src/app/dashboard/analytics/chartLayout.ts"));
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

// Actual hooks/JSX/handlers with explicit commit, SVG geometry, pointer capture
// and resize ports. Not native React timing, touch arbitration or focus proof.
function fixture({ metric = "orders", values = [100, 200, 300] } = {}) {
  const slots = [], captured = new Set(), listeners = new Set(); let cursor = 0, effects = [], changed = false, tree;
  const props = { metric, onMetricChange: () => {}, chartData: values.map((revenue, index) => ({ label: `Day ${index + 1}`, timestamp: `2026-12-${index + 1}`, revenue, orders: index + 1, views: (index + 1) * 10, clicks: 0 })) };
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], value => { const next = typeof value === "function" ? value(slots[index]) : value; if (!Object.is(next, slots[index])) { slots[index] = next; changed = true; } }];
    },
    useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
    useEffect(create, deps) {
      const index = cursor++, previous = slots[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: create() }; });
    },
  };
  react.useLayoutEffect = react.useEffect;
  const modules = {
    react, "react/jsx-runtime": jsx, "next/link": {}, "@/components/icons": {}, "@/lib/publicPaths": {},
    "@/lib/orderTotals": {}, "@/lib/money": money, "./chartLayout": layout, "@/lib/metricsState": {},
    "@/components/SegmentedControl": { default: "segmented-control" }, "@/components/PillSelect": {},
    "@/components/LocalDate": { default: "local-date" }, "@/lib/fulfillmentLabels": {},
  };
  const loaded = { exports: {} };
  new Function("require", "module", "exports", "window", javascript)(name => {
    assert.ok(name in modules, `Unexpected runtime import: ${name}`); return modules[name];
  }, loaded, loaded.exports, { addEventListener: (_kind, fn) => listeners.add(fn), removeEventListener: (_kind, fn) => listeners.delete(fn) });
  const box = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 232 }), clientWidth: 800, offsetWidth: 100, style: {} };
  const render = () => {
    for (let turn = 0; turn < 20; turn += 1) {
      cursor = 0; effects = []; changed = false; tree = loaded.exports.chart(props);
      for (const node of nodes(tree)) if (node.props?.ref) node.props.ref.current = box;
      for (const effect of effects) effect();
      if (!changed) return tree;
    }
    assert.fail("chart did not settle");
  };
  const surface = () => nodes(render()).find(node => node.props?.role === "slider");
  return {
    render, captured, surface,
    axis: () => nodes(render()).filter(node => node.type === "text" && node.props.dominantBaseline === "middle").map(text),
    tooltip: () => text(nodes(render()).find(node => node.type === "div" && node.props.className?.includes("z-20"))),
    selection: () => surface()?.props["aria-valuetext"],
    setMetric(value) { props.metric = value; render(); },
    send(handler, overrides = {}) {
      let prevented = false;
      surface().props[handler]({ pointerType: "mouse", pointerId: 1, clientX: 58, clientY: 50, preventDefault: () => { prevented = true; },
        currentTarget: { setPointerCapture: id => captured.add(id), hasPointerCapture: id => captured.has(id), releasePointerCapture: id => captured.delete(id) }, ...overrides });
      render(); return prevented;
    },
    cleanup() { for (const slot of slots) slot?.cleanup?.(); assert.equal(listeners.size, 0); },
  };
}
const instructions = "Use the arrow keys to inspect the chart";
test("chart input: keyboard blur releases its selection instead of retaining a keyboard pin", () => {
  const f = fixture(); f.send("onFocus"); f.send("onKeyDown", { key: "ArrowRight" });
  assert.equal(f.selection(), "Day 2: 2"); f.send("onBlur");
  assert.equal(f.selection(), instructions); assert.equal(f.tooltip(), ""); f.cleanup();
});
for (const blur of [false, true]) {
  test(`chart input: mouse hover owns the point after keyboard inspection${blur ? " and blur" : " while focused"}`, () => {
    const f = fixture(); f.send("onFocus"); f.send("onKeyDown", { key: "ArrowRight" });
    if (blur) f.send("onBlur");
    f.send("onPointerMove", { clientX: 58 }); assert.equal(f.selection(), "Day 1: 1");
    f.send("onPointerMove", { clientX: 780 }); assert.equal(f.selection(), "Day 3: 3");
    f.send("onPointerLeave"); assert.equal(f.selection(), instructions); f.cleanup();
  });
}
test("chart input: a keyboard selection remains inspectable when the stationary pointer leaves", () => {
  const f = fixture(); f.send("onFocus"); f.send("onKeyDown", { key: "End" }); f.send("onPointerLeave");
  assert.equal(f.selection(), "Day 3: 3"); f.cleanup();
});
test("chart input: touch tap stays pinned across leave/blur/focus, then a real mouse move takes over", () => {
  const f = fixture(); f.send("onPointerDown", { pointerType: "touch", clientX: 780 }); f.send("onPointerUp", { pointerType: "touch", clientX: 780 });
  f.send("onPointerLeave"); f.send("onBlur"); f.send("onFocus"); assert.equal(f.selection(), "Day 3: 3");
  f.send("onPointerMove", { clientX: 58 }); assert.equal(f.selection(), "Day 1: 1"); f.cleanup();
});
test("chart input: keyboard navigation after a touch pin becomes keyboard-owned and clears on blur", () => {
  const f = fixture(); f.send("onPointerDown", { pointerType: "touch", clientX: 419 }); f.send("onPointerUp", { pointerType: "touch", clientX: 419 });
  f.send("onFocus"); f.send("onKeyDown", { key: "ArrowRight" }); assert.equal(f.selection(), "Day 3: 3");
  f.send("onBlur"); assert.equal(f.selection(), instructions); f.cleanup();
});
test("chart input: ordinary mouse click/drag/release never leaves a persistent tooltip", () => {
  const f = fixture(); assert.equal(f.send("onMouseDown"), true);
  f.send("onPointerDown"); assert.equal(f.captured.size, 1);
  f.send("onPointerMove", { clientX: 419 }); f.send("onPointerUp", { clientX: 419 });
  assert.equal(f.captured.size, 0); assert.equal(f.selection(), "Day 2: 2");
  f.send("onPointerLeave"); assert.equal(f.selection(), instructions); f.cleanup();
});
test("chart input: cancelled mouse drag clears and releases capture", () => {
  const f = fixture(); f.send("onPointerDown"); f.send("onPointerMove", { clientX: 780 }); f.send("onPointerCancel");
  assert.equal(f.selection(), instructions); assert.equal(f.captured.size, 0); f.cleanup();
});
test("chart input: vertical touch scroll cancellation does not choose a point", () => {
  const f = fixture(); f.send("onPointerDown", { pointerType: "touch" });
  f.send("onPointerMove", { pointerType: "touch", clientX: 60, clientY: 100 }); f.send("onPointerCancel", { pointerType: "touch" });
  assert.equal(f.selection(), instructions); assert.equal(f.captured.size, 0); f.cleanup();
});
test("chart input: sideways touch drag and cancellation keep the last inspected point", () => {
  const f = fixture(); f.send("onPointerDown", { pointerType: "touch" });
  f.send("onPointerMove", { pointerType: "touch", clientX: 419, clientY: 52 }); f.send("onPointerCancel", { pointerType: "touch" });
  f.send("onPointerLeave"); assert.equal(f.selection(), "Day 2: 2"); assert.equal(f.captured.size, 0); f.cleanup();
});
for (const modifier of ["altKey", "ctrlKey", "metaKey"]) {
  test(`chart input: ${modifier} navigation remains with the browser or operating system`, () => {
    const f = fixture(); f.send("onFocus"); assert.equal(f.send("onKeyDown", { key: "ArrowRight", [modifier]: true }), false);
    assert.equal(f.selection(), "Day 1: 1"); f.cleanup();
  });
}
test("chart input: keyboard bounds and metric changes retain the existing slider contract", () => {
  const f = fixture(); f.send("onFocus");
  assert.equal(f.send("onKeyDown", { key: "Home" }), true); f.send("onKeyDown", { key: "ArrowLeft" }); assert.equal(f.selection(), "Day 1: 1");
  f.send("onKeyDown", { key: "End" }); f.send("onKeyDown", { key: "ArrowUp" }); assert.equal(f.selection(), "Day 3: 3");
  f.setMetric("views"); assert.equal(f.selection(), instructions); assert.equal(f.surface().props["aria-label"], "Views over time"); f.cleanup();
});
test("chart labels: one-dollar data shows distinct cent-aware axis values", () => {
  const f = fixture({ metric: "revenue", values: [100] });
  assert.deepEqual(f.axis(), ["$0", "$0.25", "$0.5", "$0.75", "$1", "$1.25"]); f.cleanup();
});
for (const cents of [1, 4, 20, 101, 250, 9999]) {
  test(`chart labels: ${cents}-cent data never gives neighboring ticks the same label`, () => {
    const f = fixture({ metric: "revenue", values: [cents] }), axis = f.axis();
    assert.equal(new Set(axis).size, axis.length); assert.ok(axis.length >= 2); f.cleanup();
  });
}
test("chart labels: ordinary whole-dollar, order and view ticks keep their existing compact labels", () => {
  const revenue = fixture({ metric: "revenue", values: [100000] });
  assert.deepEqual(revenue.axis(), ["$0", "$250", "$500", "$750", "$1,000", "$1,250"]); revenue.cleanup();
  for (const metric of ["orders", "views"]) {
    const f = fixture({ metric }); assert.ok(f.axis().every(value => !value.includes("$") && !value.includes("."))); f.cleanup();
  }
});
test("chart labels: exact revenue tooltip and no-data behavior do not change", () => {
  const revenue = fixture({ metric: "revenue", values: [150] }); revenue.send("onFocus");
  assert.equal(revenue.selection(), "Day 1: $1.50"); assert.equal(revenue.tooltip(), "Day 1$1.50"); revenue.cleanup();
  const empty = fixture({ values: [] }); assert.equal(empty.surface(), undefined); assert.match(text(empty.render()), /No data for this period/); empty.cleanup();
});

test("a single current hour or Monday remains inspectable without future points", () => {
  const f = fixture({ values: [100] });
  f.send("onFocus");
  f.send("onKeyDown", { key: "End" });
  assert.equal(f.selection(), "Day 1: 1");
  f.send("onPointerMove", { clientX: 780 });
  assert.equal(f.selection(), "Day 1: 1");
  f.cleanup();
});
