import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as categories from "../src/lib/categories.ts";
import * as tags from "../src/lib/tags.ts";
import * as prices from "../src/lib/browsePriceInput.ts";
import * as sorts from "../src/lib/browseSortOptions.ts";
import * as availability from "../src/lib/listingAvailabilityFilter.ts";

const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join("");
  if (!tree || typeof tree !== "object" || [true, "true"].includes(tree.props?.["aria-hidden"])) return "";
  return text(tree.props?.children);
}

// Actual component/effect handlers with explicit DOM, geolocation, form-data
// and navigation ports. No browser permission or external request is used.
function fixture(t, { mobile = false, query = "" } = {}) {
  const originals = Object.fromEntries(["window", "document", "navigator", "FormData"]
    .map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const positionRequests = [], navigations = [], scrolls = [], effects = [], slots = [];
  const media = { matches: false, addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    geolocation: { getCurrentPosition: (success, failure) => positionRequests.push({ success, failure }) },
  } });
  globalThis.window = {
    matchMedia: () => media, scrollTo: options => scrolls.push(options),
    setTimeout: () => 0, clearTimeout() {},
  };
  globalThis.document = { body: {}, activeElement: null, addEventListener() {}, removeEventListener() {} };
  globalThis.FormData = class { constructor(form) { this.values = form.values; }
    get(name) { return this.values.find(([key]) => key === name)?.[1] ?? null; }
    entries() { return this.values.values(); }
  };
  let cursor = 0, dirty = false, tree, searchParams = new URLSearchParams(query);
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const hooks = {
    useId: () => "fixture",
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
    useMemo(callback, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) slots[index] = { deps, value: callback() };
      return slots[index].value;
    },
    useCallback(callback, deps) { return hooks.useMemo(() => callback, deps); },
    useEffect(callback, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) {
        const cleanup = slots[index]?.cleanup;
        slots[index] = { deps };
        effects.push(() => { cleanup?.(); slots[index].cleanup = callback(); });
      }
    },
  };
  const source = mobile ? "MobileFilterBar" : "FilterSidebar";
  const Component = loadWithStubs(`${process.env.BROWSE_FILTER_SOURCE_ROOT ?? "."}/src/components/${source}.tsx`, {
    react: hooks, "react/jsx-runtime": jsx, "react-dom": { createPortal: tree => tree },
    "next/link": { default: "a" },
    "next/navigation": { useRouter: () => ({ push: (...args) => navigations.push(args) }), useSearchParams: () => searchParams },
    "@/lib/categories": categories, "@/lib/tags": tags, "@/lib/browsePriceInput": prices,
    "@/lib/browseSortOptions": sorts, "@/lib/listingAvailabilityFilter": availability,
    "@/lib/photoMotion": loadWithStubs("src/lib/photoMotion.ts"),
    "@/lib/searchSuggestionResults": { humanizeSearchTag: value => value.replaceAll("-", " ") },
    "@/lib/dialogFocus": { useBodyScrollLock() {}, useDialogFocus() {} },
    "@/hooks/useBreakpointChange": { useBreakpointChange() {} },
    "@/components/SegmentedControl": { default: "segmented" },
  }).default;
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 15, "component effects must converge");
      cursor = 0; dirty = false;
      tree = Component({ popularTags: ["oak", "walnut"] });
      while (effects.length) effects.shift()();
    } while (dirty);
  }
  function click(label, extras = {}) {
    const node = nodes(tree).find(node => ["button", "a"].includes(node.type)
      && (node.props["aria-label"] === label || text(node).trim() === label
        || (label === "Filters" && /^Filters\d*$/.test(text(node).trim()))));
    assert.ok(node, `missing control ${label}`);
    const event = { button: 0, defaultPrevented: false, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
      currentTarget: { dataset: { filterChanges: node.props["data-filter-changes"], filterTag: node.props["data-filter-tag"] } },
      preventDefault() { this.defaultPrevented = true; }, ...extras };
    node.props.onClick?.(event);
    // Link's default destination is a port, not an App Router commitment.
    if (node.type === "a" && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
      navigations.push([node.props.href, { scroll: node.props.scroll }]);
    render();
  }
  render();
  return {
    click, navigations, positionRequests, scrolls,
    all: () => nodes(tree),
    input: name => nodes(tree).find(node => node.type === "input" && node.props.name === name),
    alerts: () => nodes(tree).filter(node => node.props?.role === "alert").map(text),
    route(query) { searchParams = new URLSearchParams(query); render(); },
    price(name, value) { nodes(tree).find(node => node.type === "input" && node.props.name === name).props.onChange({ target: { value } }); render(); },
    submitMobile(min, max = "") {
      const form = nodes(tree).find(node => node.type === "form");
      const values = nodes(form).filter(node => node.type === "input").map(node => [node.props.name,
        node.props.name === "min" ? min : node.props.name === "max" ? max : node.props.value ?? node.props.defaultValue ?? ""]);
      form.props.onSubmit({ preventDefault() {}, currentTarget: { values } }); render();
    },
    succeed(index = 0) { positionRequests[index].success({ coords: { latitude: 40.7, longitude: -74 } }); render(); },
    deny(index = 0) { positionRequests[index].failure({ code: 1, PERMISSION_DENIED: 1 }); render(); },
  };
}

function params(href) { return new URL(href, "https://fixture.invalid").searchParams; }

test("mobile reopening retires the previous discarded price error", t => {
  const f = fixture(t, { mobile: true }); f.click("Filters"); f.submitMobile("abc");
  assert.equal(f.alerts().length, 1);
  f.click("Close filters"); f.click("Filters");
  assert.deepEqual(f.alerts(), []);
});

test("mobile reopening retires the previous location-denial feedback", t => {
  const f = fixture(t, { mobile: true }); f.click("Filters"); f.click("Use my location"); f.deny();
  assert.equal(f.alerts().length, 1);
  f.click("Close filters"); f.click("Filters");
  assert.deepEqual(f.alerts(), []);
});

test("mobile active-submit errors remain visible until the draft is corrected or discarded", t => {
  const f = fixture(t, { mobile: true }); f.click("Filters"); f.submitMobile("abc");
  f.click("3 days"); assert.equal(f.alerts().length, 1);
  assert.deepEqual(f.navigations, []);
});

test("closing mobile filters already retires the abandoned location callback", t => {
  const f = fixture(t, { mobile: true, query: "lat=30&lng=-97&radius=50" });
  f.click("Filters"); f.click("Clear location"); f.click("Use my location");
  f.click("Close filters"); f.click("Filters"); f.succeed();
  assert.equal(f.input("lat").props.value, "30");
  assert.equal(f.input("lng").props.value, "-97");
  assert.deepEqual(f.navigations, []);
});

test("an abandoned mobile location failure cannot enter the next draft", t => {
  const f = fixture(t, { mobile: true }); f.click("Filters"); f.click("Use my location");
  f.click("Close filters"); f.click("Filters"); f.deny();
  assert.deepEqual(f.alerts(), []);
});

test("desktop Reset followed by a rating does not resurrect removed filters before URL commitment", t => {
  const f = fixture(t, { query: "q=desk&tag=walnut&category=FURNITURE&min=50&rating=4" });
  f.click("Reset filters"); f.click("3 stars and up");
  assert.deepEqual(Object.fromEntries(params(f.navigations.at(-1)[0])), { q: "desk", rating: "3" });
});

test("desktop Reset also retires filters that were requested but not yet committed", t => {
  const f = fixture(t, { query: "q=desk&tag=walnut&category=FURNITURE" });
  f.click("3 stars and up"); f.click("Reset filters"); f.click("oak");
  assert.deepEqual(Object.fromEntries(params(f.navigations.at(-1)[0])), { q: "desk", tag: "oak" });
});

test("desktop tag highlights describe the reset intent before its URL commits", t => {
  const f = fixture(t, { query: "tag=walnut" });
  assert.equal(f.all().find(node => node.props?.["data-filter-tag"] === "walnut").props["aria-current"], "true");
  f.click("Reset filters");
  assert.equal(f.all().find(node => node.props?.["data-filter-tag"] === "walnut").props["aria-current"], undefined);
});

test("desktop tag highlights follow rapid toggles along with the requested query", t => {
  const f = fixture(t, { query: "tag=walnut" }); f.click("oak");
  assert.equal(f.all().find(node => node.props?.["data-filter-tag"] === "oak").props["aria-current"], "true");
  f.click("oak");
  assert.equal(f.all().find(node => node.props?.["data-filter-tag"] === "oak").props["aria-current"], undefined);
  assert.deepEqual(params(f.navigations.at(-1)[0]).getAll("tag"), ["walnut"]);
});

test("a committed URL becomes the source of truth for tag highlights again", t => {
  const f = fixture(t, { query: "tag=walnut" }); f.click("oak"); f.route("tag=cherry");
  const active = f.all().filter(node => node.props?.["data-filter-tag"] && node.props["aria-current"] === "true");
  assert.deepEqual(active.map(node => node.props["data-filter-tag"]), ["cherry"]);
});

test("desktop Reset cancels a pending geolocation success before its URL navigation commits", t => {
  const f = fixture(t); f.click("Use my location"); f.click("Reset filters"); f.succeed();
  assert.equal(f.all().some(node => node.props?.["aria-label"] === "Distance from you"), false);
});

test("desktop Reset cancels a pending geolocation failure before its URL navigation commits", t => {
  const f = fixture(t); f.click("Use my location"); f.click("Reset filters"); f.deny();
  assert.deepEqual(f.alerts(), []);
});

for (const modifier of ["metaKey", "ctrlKey", "shiftKey", "altKey", "defaultPrevented"]) {
  test(`desktop ${modifier} Reset leaves this page's draft and pending request alone`, t => {
    const f = fixture(t); f.price("min", "75"); f.click("Use my location");
    f.click("Reset filters", { [modifier]: true });
    assert.equal(f.input("min").props.value, "75");
    assert.deepEqual(f.scrolls, []);
    f.succeed();
    assert.equal(f.all().some(node => node.props?.["aria-label"] === "Distance from you"), true);
  });
  test(`mobile ${modifier} Reset leaves the current sheet and draft alone`, t => {
    const f = fixture(t, { mobile: true }); f.click("Filters"); f.submitMobile("abc");
    f.click("Reset", { [modifier]: true });
    assert.equal(f.alerts().length, 1);
    assert.equal(f.all().some(node => node.props?.["aria-label"] === "Filters"), true);
    assert.deepEqual(f.navigations, []);
  });
}

test("a committed route change retires the old geolocation request independently of Reset", t => {
  const f = fixture(t); f.click("Use my location"); f.route("lat=35&lng=-80&radius=25"); f.succeed();
  f.click("10 mi");
  assert.equal(params(f.navigations.at(-1)[0]).get("lat"), "35");
  assert.equal(params(f.navigations.at(-1)[0]).get("lng"), "-80");
});

test("a valid mobile Apply preserves query/view and normalizes the price", t => {
  const f = fixture(t, { mobile: true, query: "q=desk&view=list" }); f.click("Filters");
  f.submitMobile("$1,250", "2,000");
  const submitted = params(f.navigations.at(-1)[0]);
  assert.equal(submitted.get("q"), "desk"); assert.equal(submitted.get("view"), "list");
  assert.equal(submitted.get("min"), "1250"); assert.equal(submitted.get("max"), "2000");
});
