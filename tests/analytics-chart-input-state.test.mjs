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
function fixture({ overview, onRefresh, missing = false, hourly = false, clicks = [], metric = "orders", values = [100, 200, 300] } = {}) {
  const slots = [], captured = new Set(), listeners = new Set(); let cursor = 0, effects = [], changed = false, tree;
  const props = {
    hourly, metric, onRefresh, onMetricChange: () => {},
    overview: overview ?? {
      totalRevenueCents: values.reduce((a, b) => a + b, 0),
      totalOrders: values.length * (values.length + 1) / 2,
    },
    chartData: values.map((revenue, index) => ({
      label: `Day ${index + 1}`, timestamp: `2026-12-${index + 1}`, revenue, orders: index + 1,
      views: missing && index === 0 ? null : (index + 1) * 10,
      clicks: missing && index === 0 ? null : clicks[index] ?? 0,
    })),
  };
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
    react, "react/jsx-runtime": jsx, "next/navigation": {}, "next/link": {}, "@/components/icons": {}, "@/lib/publicPaths": {},
    "@/lib/orderTotals": {}, "@/lib/money": money, "./chartLayout": layout, "@/lib/metricsState": {},
    "@/components/SegmentedControl": { default: "segmented-control" }, "@/components/PillSelect": {},
    "@/lib/fulfillmentLabels": {}, "@/components/LocalDate": {},
  };
  const loaded = { exports: {} };
  let resize;
  class Observer {
    constructor(notify) { resize = notify; }
    observe() {}
    disconnect() { resize = undefined; }
  }
  new Function("require", "module", "exports", "window", "ResizeObserver", javascript)(name => {
    assert.ok(name in modules, `Unexpected runtime import: ${name}`); return modules[name];
  }, loaded, loaded.exports, { addEventListener: (_kind, fn) => listeners.add(fn), removeEventListener: (_kind, fn) => listeners.delete(fn) }, Observer);
  let transform = { a: 1, d: 1, e: 0, f: 0 };
  const box = { getScreenCTM: () => transform, getBoundingClientRect: () => ({ left: 0, top: 0, width: box.clientWidth, height: 232 }), clientWidth: 800, offsetWidth: 100, style: {} };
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
    resize(width) { box.clientWidth = width; resize(); return render(); },
    setTransform(next) { transform = next; },
    tipCenter: () => parseFloat(box.style.left),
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

test("a partial year of views does not plot a false zero", () => {
  const f = fixture({ metric: "views", missing: true });
  assert.match(text(f.render()), /Choose a shorter range/);
  f.send("onFocus");
  assert.equal(f.selection(), "Day 1: $1.00");
  f.cleanup();
});

test("card clicks can be inspected independently, including zero days", () => {
  const f = fixture({ metric: "clicks", clicks: [4, 0, 7] });
  assert.equal(f.surface().props["aria-label"], "Clicks over time");
  f.send("onFocus");
  assert.equal(f.selection(), "Day 1: 4");
  f.send("onKeyDown", { key: "ArrowRight" });
  assert.equal(f.selection(), "Day 2: 0");
  f.setMetric("views");
  assert.equal(f.selection(), instructions);
  f.cleanup();
  const zero = fixture({ metric: "clicks" });
  assert.match(text(zero.render()), /No card clicks counted/);
  zero.cleanup();
});

test("hourly and partly retained series never offer misleading traffic charts", () => {
  for (const mode of [{ hourly: true }, { missing: true }]) {
    const f = fixture({ ...mode, metric: "clicks", clicks: [8, 2, 5] });
    const control = nodes(f.render()).find(node => node.props?.label === "Chart metric");
    assert.deepEqual(control.props.options.map(item => item.value), ["revenue", "orders"]);
    assert.equal(control.props.value, "revenue");
    f.cleanup();
  }
});

test("sales charts withhold conflicting figures without losing traffic or inventing a zero", () => {
  for (const overview of [{ totalOrders: 7, totalRevenueCents: 600 }, { totalOrders: 6, totalRevenueCents: 601 }]) {
    for (const metric of ["revenue", "orders", "views", "clicks"]) {
      let refreshes = 0;
      const f = fixture({ overview, metric, clicks: [1, 1, 2], onRefresh: () => refreshes++ });
      const chart = f.render();
      if (metric === "views" || metric === "clicks") {
        assert.ok(f.surface());
        assert.doesNotMatch(text(chart), /totals match/);
      } else {
        assert.match(text(chart), /chart and overview disagree/);
        assert.equal(f.surface(), undefined);
        nodes(chart).find(node => node.type === "button" && text(node) === "Refresh analytics").props.onClick();
        assert.equal(refreshes, 1);
        assert.ok(nodes(chart).some(node => node.props?.href === "/dashboard/sales"));
      }
      f.cleanup();
    }
  }
});

test("narrow charts space labels without losing a pinned point or skipping dates", () => {
  const f = fixture({ values: Array(90).fill(100) });
  f.send("onFocus");
  f.send("onKeyDown", { key: "End" });
  for (const width of [256, 311, 720, 1024]) {
    const chart = nodes(f.resize(width));
    const svg = chart.find(node => node.type === "svg");
    assert.equal(svg.props.viewBox, `0 0 ${width} 232`);
    const labels = chart.filter(node => node.type === "text" && !node.props.dominantBaseline);
    assert.equal(text(labels[0]), "Day 1");
    assert.equal(text(labels.at(-1)), "Day 90");
    for (let i = 1; i < labels.length; i++) {
      assert.ok(labels[i].props.x - labels[i-1].props.x >= 52);
    }
    assert.equal(f.selection(), "Day 90: 90");
    assert.equal(f.tipCenter(), width - 58);
  }
  f.send("onKeyDown", { key: "ArrowLeft" });
  assert.equal(f.selection(), "Day 89: 89");
  f.cleanup();
});

test("intermediate chart widths keep neighboring date labels apart", () => {
  for (const length of [7, 12, 13, 24, 30, 90]) {
    const f = fixture({ values: Array(length).fill(100) });
    f.render();
    for (let width = 240; width <= 1080; width += 16) {
      const labels = nodes(f.resize(width)).filter(node => node.type === "text" && !node.props.dominantBaseline);
      assert.equal(text(labels.at(-1)), "Day " + length);
      for (let i = 1; i < labels.length; i++) {
        assert.ok(labels[i].props.x - labels[i-1].props.x >= 55, length + " dates at " + width);
      }
    }
    f.cleanup();
  }
});

test("a tap during resize uses the actual plot scale and left inset", () => {
  const f = fixture({ values: Array(30).fill(300) });
  f.render();
  f.resize(311);
  f.setTransform({ a: 0.75, d: 0.75, e: 60, f: 10 });
  for (const [x, expected] of [[58, 0], [281, 29]]) {
    const tap = { pointerType: "touch", clientX: 60 + x * 0.75 };
    f.send("onPointerDown", tap);
    f.send("onPointerUp", tap);
    assert.equal(f.surface().props["aria-valuenow"], expected);
    assert.equal(f.tipCenter(), Math.min(253, tap.clientX));
  }
  f.cleanup();
});
