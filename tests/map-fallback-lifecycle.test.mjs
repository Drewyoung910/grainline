import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import * as mapPoints from "../src/lib/makerMapPoints.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const sourceRoot = process.env.MAP_LIFECYCLE_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(sourceRoot, path);
const jsx = { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
const cases = [
  ["AllSellersMap", { points: [{ id: "oak", name: "Oak", lat: 30, lng: -97, city: "Austin", state: "TX" }], embedded: true },
    props => ({ ...props, points: props.points.map(point => ({ ...point, lat: 31 })) })],
  ["SellersMap", { sellers: [{ id: "oak", name: "Oak", lat: 30, lng: -97 }] },
    props => ({ sellers: props.sellers.map(seller => ({ ...seller, lat: 31 })) })],
  ["MapCard", { displayLat: 30, displayLng: -97 }, props => ({ ...props, displayLat: 31 })],
];

// Real component effects and the real failure watcher; MapLibre/GPU, timers,
// React commits and observers are explicit ports, not a live style-service test.
function fixture(t, name, initialProps, supported = true, constructorFails = false) {
  let cleanup = () => {};
  const previous = Object.fromEntries(["window", "ResizeObserver", "IntersectionObserver", "requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout"]
    .map(key => [key, { value: globalThis[key], exists: key in globalThis }]));
  t.after(() => {
    try { cleanup(); } finally {
      for (const [key, prior] of Object.entries(previous)) {
        if (prior.exists) globalThis[key] = prior.value;
        else delete globalThis[key];
      }
    }
  });
  const timers = new Map(), frames = new Map(), observers = [], maps = [], slots = [], effects = [], attached = new Set();
  let cursor = 0, dirty = false, nextId = 0, tree, viewKey, props = initialProps, support = supported;
  let failConstruction = constructorFails;
  globalThis.setTimeout = fn => { const id = ++nextId; timers.set(id, fn); return id; };
  globalThis.clearTimeout = id => timers.delete(id);
  globalThis.requestAnimationFrame = fn => { const id = ++nextId; frames.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  globalThis.window = { matchMedia: (query) => ({ matches: query === "(pointer: coarse)" && initialProps?.__coarse === true }) };
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
    observe() {} disconnect() { this.disconnected = true; }
  };
  globalThis.IntersectionObserver = globalThis.ResizeObserver;
  const element = () => ({
    style: {}, attributes: {}, setAttribute(key, value) { this.attributes[key] = value; },
    get tabIndex() { return Number(this.attributes.tabindex ?? -1); },
    isConnected: true, hasAttribute: () => false, handlers: {},
    addEventListener(key, handler) { this.handlers[key] = handler; }, querySelector: () => null,
  });
  class MapPort {
    constructor(options) {
      if (failConstruction) throw new Error("map initialization failed");
      this.options = options;
      this.handlers = new Map(); this.removals = 0; this.resizes = 0; this.sources = new Map(); maps.push(this);
    }
    on(event, layer, callback) {
      const listener = typeof layer === "function" ? layer : callback;
      const list = this.handlers.get(event) ?? []; list.push(listener); this.handlers.set(event, list); return this;
    }
    off(event, listener) { this.handlers.set(event, (this.handlers.get(event) ?? []).filter(fn => fn !== listener)); return this; }
    once(event, callback) { const once = data => { this.off(event, once); callback(data); }; return this.on(event, once); }
    emit(event, data) { for (const fn of [...(this.handlers.get(event) ?? [])]) fn(data); }
    isStyleLoaded() { return false; }
    addControl() {} fitBounds() {} addLayer() {} easeTo() {}
    addSource(id, data) { this.sources.set(id, data); }
    getSource(id) { return this.sources.get(id); }
    isSourceLoaded() { return true; } querySourceFeatures() { return []; }
    getContainer() { return element(); } getCanvas() { return element(); }
    resize() { this.resizes += 1; }
    remove() { this.removals += 1; }
  }
  const markers = [];
  class MarkerPort {
    constructor(options) { this.element = options.element ?? element(); markers.push(this); }
    on() { return this; }
    setLngLat(point) { this.point = point; return this; }
    setPopup() { return this; } addTo() { return this; } remove() {}
    getLngLat() { return this.point; }
    getElement() { return this.element; }
  }
  const same = (a, b) => a && b && a.length === b.length && a.every((item, i) => Object.is(item, b[i]));
  const hooks = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], next => {
        const value = typeof next === "function" ? next(slots[i]) : next;
        if (!Object.is(value, slots[i])) dirty = true;
        slots[i] = value;
      }];
    },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useMemo(fn, deps) {
      const i = cursor++; if (!same(slots[i]?.deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value;
    },
    useId: () => "map-summary",
    useEffect(fn, deps) {
      const i = cursor++;
      if (!same(slots[i]?.deps, deps)) {
        const cleanup = slots[i]?.cleanup; slots[i] = { deps };
        effects.push(() => { cleanup?.(); slots[i].cleanup = fn(); });
      }
    },
  };
  const actualSupport = loadWithStubs(source("src/lib/mapSupport.ts"));
  const Control = loadWithStubs(source(`src/components/${name}.tsx`), {
    "@/lib/makerMapPoints": mapPoints,
    react: hooks, "react/jsx-runtime": jsx,
    "@/lib/maplibreClient": { Map: MapPort, Marker: MarkerPort, NavigationControl: class {}, LngLatBounds: class { coordinates = []; extend(point) { this.coordinates.push(point); return this; } } },
    "@/lib/mapSupport": { ...actualSupport, maplibreSupported: () => support },
    "@/lib/mapPinElement": { ...loadWithStubs(source("src/lib/mapPinElement.ts")), createMapPinElement: element },
    "@/lib/publicPaths": { publicSellerPath: id => `/seller/${id}` },
    "@/lib/locationDisplay": { formatCityState: () => "Austin, TX" },
    "@/components/MapFallback": { default: "fallback" },
    "@/components/MakerMapCard": { default: "maker-card" },
  }).default;
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 12, "map effects must converge");
      cursor = 0; dirty = false; tree = Control(props);
      // MapCard deliberately keys its inner view by coordinates/retry. Model
      // that explicit React remount instead of retaining the retired hooks.
      if (name === "MapCard" && typeof tree.type === "function") {
        if (viewKey !== tree.key) {
          for (const slot of slots.slice(cursor)) slot?.cleanup?.();
          slots.splice(cursor); viewKey = tree.key;
        }
        tree = tree.type(tree.props);
      }
      const refs = new Set(nodes(tree).map(node => node.props?.ref).filter(ref => ref && typeof ref === "object"));
      for (const ref of attached) if (!refs.has(ref)) { ref.current = null; attached.delete(ref); }
      for (const ref of refs) { ref.current ??= element(); attached.add(ref); }
      while (effects.length) effects.shift()();
    } while (dirty);
  }
  render();
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    for (const ref of attached) ref.current = null;
    attached.clear();
    for (const slot of slots) slot?.cleanup?.();
  };
  cleanup = unmount;
  return {
    maps, markers, timers, frames, observers, render, unmount,
    card: () => nodes(tree).find(node => node.type === "maker-card"),
    fallback: () => nodes(tree).find(node => node.type === "fallback"),
    change(next) { props = next; render(); },
    retry() {
      const callback = nodes(tree).find(node => node.type === "fallback")?.props.onRetry;
      assert.equal(typeof callback, "function", "a transient failure offers a deliberate retry");
      callback(); render();
    },
    support(value) { support = value; },
    failConstruction(value) { failConstruction = value; },
  };
}

for (const state of ["visible", "clipped", "removed", "replaced"]) {
  test(`closing maker details returns to the visible pin or the map canvas (${state})`, t => {
    const { points } = cases[0][1];
    const f = fixture(t, "AllSellersMap", { points });
    const map = f.maps[0], focus = [];
    map.getCanvas = () => ({ focus: options => focus.push(["canvas", options]) });
    map.getContainer = () => ({ clientWidth: 340, clientHeight: 360 });
    map.project = () => ({ x: 170, y: 180 });
    const features = () => points.map(point => ({
      properties: point, geometry: { coordinates: [point.lng, point.lat] },
    }));
    map.querySourceFeatures = features;
    map.emit("load");
    map.emit("sourcedata", { sourceId: "sellers" });
    f.markers[0].getElement().handlers.keydown({ key: "Enter", preventDefault() {}, stopPropagation() {} });
    f.render();
    if (state === "removed" || state === "replaced") map.querySourceFeatures = () => [];
    if (state === "clipped") map.project = () => ({ x: 490, y: 180 });
    map.emit("moveend");
    if (state === "replaced") {
      map.querySourceFeatures = features;
      map.emit("moveend");
    }
    f.markers.forEach((pin, index) => {
      pin.getElement().focus = options => focus.push([index, options]);
    });
    assert.deepEqual(focus, []);
    f.card().props.onClose();
    f.render();
    assert.equal(f.card(), undefined);
    const target = state === "visible" ? 0 : state === "replaced" ? 1 : "canvas";
    assert.deepEqual(focus, [[target, { preventScroll: true }]]);
  });
}

test("Tab skips fully clipped map pins and follows retained markers back into view", t => {
  const points = [
    { id: "oak", name: "Oak", lat: 31.80, lng: -96.60 },
    { id: "elm", name: "Elm", lat: 31.80, lng: -96.38 },
  ];
  const f = fixture(t, "AllSellersMap", { points });
  const map = f.maps[0];
  // One source tile can extend beyond the viewport. The marker anchor is
  // the bottom center, so the drawing can still be visible just off an edge.
  map.querySourceFeatures = () => points.map(point => ({
    properties: point, geometry: { coordinates: [point.lng, point.lat] },
  }));
  map.getContainer = () => ({ clientWidth: 340, clientHeight: 360 });
  let offset = 0, y = 180;
  map.project = ([lng]) => ({ x: (lng === points[0].lng ? 170 : 490) - offset, y });
  const stops = () => f.markers.filter(pin => pin.getElement().attributes.tabindex === "0")
    .map(pin => pin.getElement().attributes["aria-label"]);
  map.emit("load");
  map.emit("sourcedata", { sourceId: "sellers" });
  assert.deepEqual(stops(), ["Show maker details for Oak"]);
  offset = 320;
  map.emit("moveend");
  assert.deepEqual(stops(), ["Show maker details for Elm"]);
  offset = 180; y = 370;
  map.emit("moveend");
  assert.equal(stops().length, 2);
  y = 420;
  map.isSourceLoaded = () => false;
  map.emit("moveend");
  assert.deepEqual(stops(), []);
  y = 180;
  map.emit("moveend");
  assert.equal(stops().length, 2);
  assert.equal(f.markers.length, 2);
});

test("an early resize or failed replacement cannot strand the list in an empty viewport", t => {
  const reports = [];
  const props = { ...cases[0][1], embedded: false, onVisiblePointsChange: ids => reports.push(ids) };
  const f = fixture(t, "AllSellersMap", props);
  let visible = false;
  const map = f.maps[0];
  map.getBounds = () => ({ contains: () => visible });
  map.getCenter = () => ({ lat: 31, lng: -98 });
  map.emit("moveend");
  assert.equal(reports.at(-1) ?? null, null, "ignore moves before the style loads");
  map.emit("load");
  assert.deepEqual(reports.at(-1), [], "an empty viewport is real after load");
  visible = true;
  map.emit("moveend");
  assert.deepEqual(reports.at(-1), ["oak"]);
  visible = false;
  map.emit("moveend");
  assert.deepEqual(reports.at(-1), []);
  f.change({ ...props, initialCenter: { lat: 32, lng: -98 } });
  f.maps[1].emit("error", {});
  f.render();
  assert.ok(f.fallback());
  assert.equal(reports.at(-1), null, "use the full list if the new map cannot open");
  map.emit("moveend");
  assert.equal(reports.at(-1), null);
});

test("a wrapped viewport reports each visible maker once in nearest-first order", t => {
  const points = [
    { id: "west", name: "West", lat: 52, lng: 178, city: null, state: null },
    { id: "east", name: "East", lat: 52, lng: -179.8, city: null, state: null },
    { id: "south", name: "South", lat: 49, lng: 179, city: null, state: null },
    { id: "away", name: "Away", lat: 52, lng: -120, city: null, state: null },
  ];
  const reports = [];
  const f = fixture(t, "AllSellersMap", {
    points,
    onVisiblePointsChange: ids => reports.push(ids),
  });
  const map = f.maps[0];
  let center = 179.9;
  map.getCenter = () => ({ lat: 52, lng: center });
  map.getBounds = () => ({ contains: ([lng, lat]) => Math.abs(lng - center) < 4 && lat >= 50 });
  map.emit("load");
  assert.deepEqual(reports.at(-1), ["east", "west"]);
  center -= 360;
  map.emit("moveend");
  assert.deepEqual(reports.at(-1), ["east", "west"]);
  assert.equal(points[1].lng, -179.8);
});

test("LocationPicker releases a failed map before the search-only fallback", t => {
  const f = fixture(t, "LocationPicker", {});
  const map = f.maps[0];
  map.options.container.matches = () => false;
  map.emit("error", { tile: {} });
  assert.equal(map.removals, 0);
  map.emit("error", { error: new Error("style request unavailable") });
  assert.equal(map.removals, 1);
  f.render();
  assert.doesNotMatch(f.fallback().props.message, /WebGL|unsupported|device/u);
  f.unmount();
  assert.equal(map.removals, 1);
});

for (const [name, props, move] of cases) {
  test(`${name}: fatal initial style error immediately disposes owned resources exactly once`, t => {
    const f = fixture(t, name, props), map = f.maps[0];
    map.emit("error", { error: new Error("style request unavailable") });
    assert.equal(map.removals, 1, "release the map before React paints the fallback");
    f.render();
    assert.ok(f.fallback()); assert.equal(map.removals, 1);
    assert.equal((map.handlers.get("error") ?? []).length, 0);
    assert.equal(f.timers.size, 0); assert.equal(f.frames.size, 0);
    assert.equal(f.observers.every(observer => observer.disconnected), true);
    f.unmount(); assert.equal(map.removals, 1);
  });
  test(`${name}: transient failure is not mislabeled as unsupported WebGL`, t => {
    const f = fixture(t, name, props); f.maps[0].emit("error", {}); f.render();
    assert.doesNotMatch(f.fallback().props.message, /WebGL|unsupported|device/u);
    if (name !== "MapCard") assert.ok(f.fallback().props.links.length, "maker profile alternatives remain available");
  });
  test(`${name}: retry recreates an attached map and can recover without an automatic retry loop`, t => {
    const f = fixture(t, name, props); f.maps[0].emit("error", {}); f.render();
    assert.equal(f.maps.length, 1); f.retry(); assert.equal(f.maps.length, 2);
    assert.equal(f.fallback(), undefined); f.maps[1].emit("load"); f.render();
    assert.equal(f.maps[1].removals, 0);
  });
  test(`${name}: new coordinates recover after a failure instead of stopping at a detached ref`, t => {
    const f = fixture(t, name, props); f.maps[0].emit("error", {}); f.render();
    f.change(move(props)); assert.equal(f.maps.length, 2); assert.equal(f.fallback(), undefined);
  });
  test(`${name}: individual tile errors and post-load errors keep the healthy map`, t => {
    const f = fixture(t, name, props), map = f.maps[0];
    map.emit("error", { sourceId: "tile-source" }); f.render();
    map.emit("error", { tile: {} }); f.render(); assert.equal(f.fallback(), undefined);
    map.emit("load"); map.emit("error", {}); f.render();
    assert.equal(f.fallback(), undefined); assert.equal(map.removals, 0);
    f.unmount(); assert.equal(map.removals, 1);
  });
  test(`${name}: unsupported capability constructs no map and gives truthful fallback`, t => {
    const f = fixture(t, name, props, false);
    assert.equal(f.maps.length, 0); assert.match(f.fallback().props.message, /unsupported|not supported/u);
  });
  test(`${name}: initialization failure offers recovery rather than claiming unsupported capability`, t => {
    const f = fixture(t, name, props, true, true);
    assert.equal(f.maps.length, 0); assert.doesNotMatch(f.fallback().props.message, /WebGL|unsupported|device/u);
    f.failConstruction(false); f.retry(); assert.equal(f.maps.length, 1);
    assert.equal(f.fallback(), undefined);
  });
}

for (const coarse of [false, true]) {
  test(`embedded maps: desktop wheel zooms at once, phones keep page scroll (coarse=${coarse})`, t => {
    // The fixture's window reports a coarse pointer only when asked to.
    const make = (name, props) => fixture(t, name, { ...props, __coarse: coarse });
    const points = [{ id: "oak", name: "Oak", lat: 30, lng: -97, city: "Austin", state: "TX" }];
    const card = make("MapCard", { displayLat: 30, displayLng: -97 });
    const embedded = make("AllSellersMap", { points, embedded: true });
    const fullPage = make("AllSellersMap", { points, embedded: false });
    assert.equal(card.maps[0].options.cooperativeGestures, coarse);
    assert.equal(embedded.maps[0].options.cooperativeGestures, coarse);
    assert.equal(fullPage.maps[0].options.cooperativeGestures, false);
    card.unmount();
    embedded.unmount();
    fullPage.unmount();
  });
}

test("MaplibreMap disposes a failed style instance before rendering its fallback", t => {
  const f = fixture(t, "MaplibreMap", { lat: 30, lng: -97 });
  const map = f.maps[0];
  map.emit("error", { error: new Error("style request unavailable") });
  assert.equal(map.removals, 1);
  f.render();
  assert.ok(f.fallback());
  assert.equal(map.removals, 1);
  assert.equal((map.handlers.get("error") ?? []).length, 0);
  f.unmount();
  assert.equal(map.removals, 1);
});

test("MapCard keeps private-radius coordinates out of either failure fallback", t => {
  const props = { displayLat: 30, displayLng: -97, radiusMeters: 10000 };
  const f = fixture(t, "MapCard", props);
  f.maps[0].emit("error", {}); f.render();
  assert.equal(f.fallback().props.lat, null); assert.equal(f.fallback().props.lng, null);
  assert.match(f.fallback().props.message, /Exact pickup details are private/u);
  f.support(false); f.change({ ...props, displayLat: 31 });
  assert.equal(f.fallback().props.lat, null); assert.equal(f.fallback().props.lng, null);
});

test("MapFallback exposes an optional ordinary retry button without replacing profile alternatives", () => {
  const Fallback = loadWithStubs(source("src/components/MapFallback.tsx"), { "react/jsx-runtime": jsx }).default;
  let retries = 0;
  const props = { links: [{ href: "/seller/oak", label: "Oak" }], onRetry: () => { retries += 1; } };
  const tree = Fallback(props), button = nodes(tree).find(node => node.type === "button");
  assert.equal(button?.props.type, "button"); button.props.onClick(); assert.equal(retries, 1);
  assert.ok(nodes(tree).some(node => node.props?.href === "/seller/oak"));
  assert.equal(nodes(Fallback({})).some(node => node.type === "button"), false);
});

test("an explicit shop search fits matching public coordinates once without rebuilding the map", t => {
  const points = [
    { id: "oak", name: "Oak", lat: 31, lng: -96 },
    { id: "pine", name: "Pine", lat: 35, lng: -93 },
  ];
  const f = fixture(t, "AllSellersMap", { points });
  const fits = [];
  f.maps[0].fitBounds = (bounds, options) => fits.push([bounds.coordinates, options.maxZoom]);
  const fitRequest = [points[1]];
  f.change({ points, fitRequest });
  f.change({ points, fitRequest, highlightedId: "pine" });
  assert.deepEqual(fits, [[[[-93, 35]], 9]]);
  f.change({ points, fitRequest: [...points] });
  assert.deepEqual(fits[1], [[[-96, 31], [-93, 35]], 9]);
  assert.equal(f.maps.length, 1);
});
