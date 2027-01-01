import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as categories from "../src/lib/categories.ts";
import * as tags from "../src/lib/tags.ts";
import * as listingPrice from "../src/lib/listingPrice.ts";
import * as sorts from "../src/lib/browseSortOptions.ts";
import * as availability from "../src/lib/listingAvailabilityFilter.ts";
import * as searchAreas from "../src/lib/searchAreas.ts";
import * as pendingQueries from "../src/lib/browsePendingQuery.ts";

const prices = loadWithStubs("src/lib/browsePriceInput.ts", { "@/lib/listingPrice": listingPrice });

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
function fixture(t, { mobile = false, query = "", mount, areaName, cityHint, sharedQuery } = {}) {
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
    location: { origin: "https://fixture.invalid", search: query ? `?${query}` : "" },
    matchMedia: () => media, scrollTo: options => scrolls.push(options),
    setTimeout: () => 0, clearTimeout() {},
  };
  globalThis.document = { body: {}, activeElement: null, addEventListener() {}, removeEventListener() {} };
  globalThis.FormData = class { constructor(form) { this.values = form.values; }
    get(name) { return this.values.find(([key]) => key === name)?.[1] ?? null; }
    entries() { return this.values.values(); }
  };
  let cursor = 0, dirty = false, tree, searchParams = new URLSearchParams(query);
  const owner = pendingQueries.createBrowsePendingQuery(query);
  const pendingParamsRef = { current: query };
  const queryContext = sharedQuery ?? {
    get query() { return pendingParamsRef.current; }, pendingParamsRef,
    resetFilterDraftsRef: { current: null },
    navigateQuery(next, options) { pendingParamsRef.current = owner.request(next); dirty = true; navigations.push([pendingQueries.browseQueryHref(next), options]); },
  };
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
  let onEscape;
  const source = mobile ? "MobileFilterBar" : "FilterSidebar";
  const Component = loadWithStubs(`${process.env.BROWSE_FILTER_SOURCE_ROOT ?? "."}/src/components/${source}.tsx`, {
    react: hooks, "react/jsx-runtime": jsx, "react-dom": { createPortal: tree => tree },
    "next/link": { default: "a" },
    "next/navigation": { useRouter: () => ({ push: (...args) => navigations.push(args) }), useSearchParams: () => searchParams },
    "@/lib/categories": categories, "@/lib/tags": tags, "@/lib/browsePriceInput": prices,
    "@/lib/searchAreas": searchAreas,
    "@/lib/browsePendingQuery": pendingQueries,
    "@/lib/browseSortOptions": sorts, "@/lib/listingAvailabilityFilter": availability,
    "@/lib/photoMotion": loadWithStubs("src/lib/photoMotion.ts"),
    "@/lib/searchSuggestionResults": { humanizeSearchTag: value => value.replaceAll("-", " ") },
    "@/lib/dialogFocus": { useBodyScrollLock() {}, useDialogFocus(open, _ref, close) { if (open) onEscape = close; } },
    "@/hooks/useBreakpointChange": { useBreakpointChange() {} },
    "@/components/SegmentedControl": { default: "segmented" },
    "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => queryContext },
  }).default;
  const QueryLink = loadWithStubs("src/components/BrowseQueryLink.tsx", {
    "react/jsx-runtime": jsx, "next/link": { default: "a" },
    "next/navigation": { useRouter: () => ({ push: (...args) => navigations.push(args) }), useSearchParams: () => searchParams },
    "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => queryContext },
    "@/lib/browsePendingQuery": pendingQueries,
    "@/lib/photoMotion": loadWithStubs("src/lib/photoMotion.ts"),
  }).default;
  let chipEffectDeps;
  const Chip = loadWithStubs(`${process.env.BROWSE_FILTER_SOURCE_ROOT ?? "."}/src/components/FilterChipLink.tsx`, {
    react: { useEffect(callback, deps) { if (!same(chipEffectDeps, deps)) { chipEffectDeps = deps; callback(); } } },
    "react/jsx-runtime": jsx, "next/link": { default: "a" },
    "next/navigation": { useRouter: () => ({ push: (...args) => navigations.push(args) }), useSearchParams: () => searchParams },
    "@/components/BrowseQueryLink": { default: QueryLink },
    "@/components/BrowsePendingQuery": { useBrowsePendingQuery: () => queryContext },
    "@/lib/browsePendingQuery": pendingQueries,
  }).default;
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 15, "component effects must converge");
      cursor = 0; dirty = false;
      tree = Component({ popularTags: ["oak", "walnut"], areaName, cityHint });
      mount?.(tree);
      while (effects.length) effects.shift()();
    } while (dirty);
  }
  function click(label, extras = {}) {
    render();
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
    click, navigations, positionRequests, scrolls, render, queryContext,
    escape() { onEscape(); render(); },
    all: () => nodes(tree),
    input: name => nodes(tree).find(node => node.type === "input" && node.props.name === name),
    alerts: () => nodes(tree).filter(node => node.props?.role === "alert").map(text),
    route(query) { searchParams = new URLSearchParams(query); pendingParamsRef.current = owner.synchronize(query); render(); },
    clearAll(extras) {
      return this.removeChip(["category", "type", "ships", "rating", "lat", "lng", "radius", "min", "max", "tag"], undefined, extras, "clear");
    },
    removeChip(removeKeys = [], removeTag, extras = {}, variant = "chip") {
      const oldQuery = pendingQueries.editBrowseQuery(searchParams.toString(), { removeKeys, removeTag });
      let link = Chip({ href: pendingQueries.browseQueryHref(oldQuery), label: "test", removeKeys, removeTag, variant });
      if (link.type === QueryLink) link = QueryLink(link.props);
      const event = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }, ...extras };
      link.props.onClick(event); render();
      return { ...event, href: link.props.href };
    },
    price(name, value) { nodes(tree).find(node => node.type === "input" && node.props.name === name).props.onChange({ target: { value } }); render(); },
    submitMobile(min, max = "", checked = false) {
      const form = nodes(tree).find(node => node.type === "form");
      const values = nodes(form).filter(node => node.type === "input"
        && (node.props.type !== "checkbox" || checked)).map(node => [node.props.name,
        node.props.name === "min" ? min : node.props.name === "max" ? max : node.props.value ?? node.props.defaultValue ?? ""]);
      // The SegmentedControl stub stands in for a named hidden input.
      for (const node of nodes(form).filter(n => n.type === "segmented" && n.props.name)) {
        values.push([node.props.name, node.props.value]);
      }
      form.props.onSubmit({ preventDefault() {}, currentTarget: { values } }); render();
    },
    submitDesktop() { nodes(tree).find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); render(); },
    succeed(index = 0) { positionRequests[index].success({ coords: { latitude: 40.7, longitude: -74 } }); render(); },
    deny(index = 0) { positionRequests[index].failure({ code: 1, PERMISSION_DENIED: 1 }); render(); },
  };
}

function params(href) { return new URL(href, "https://fixture.invalid").searchParams; }

test("desktop category Escape never takes focus back from a later Tab", t => {
  const f = fixture(t);
  let keydown, finish;
  document.addEventListener = (type, handler) => { if (type === "keydown") keydown = handler; };
  window.setTimeout = callback => { finish = callback; return 1; };
  f.click("All categories");
  const trigger = f.all().find(n => n.props?.["aria-controls"] === "fixture-category-options");
  const target = { focus() { document.activeElement = target; } };
  trigger.props.ref.current = target;
  keydown({ key: "Escape" });
  f.render();
  const returned = document.activeElement === target;
  const closing = f.all().find(n => n.props?.id === "fixture-category-options");
  const next = f.input("min");
  document.activeElement = next;
  finish();
  f.render();
  assert.equal(document.activeElement, next);
  assert.equal(returned, true);
  assert.equal(closing.props.inert, true);
  assert.ok(!f.all().some(n => n.props?.id === "fixture-category-options"));
  assert.deepEqual(f.navigations, []);
});

test("desktop category can reopen while its blur animation is ending", t => {
  const f = fixture(t);
  let pending = false;
  window.setTimeout = () => { pending = true; return 1; };
  window.clearTimeout = () => { pending = false; };
  f.click("All categories");
  const menu = f.all().find(n => n.props?.onBlur && n.type === "div");
  menu.props.onBlur({ currentTarget: { contains: () => false }, relatedTarget: f.input("min") });
  f.render();
  assert.equal(pending, true);
  f.click("All categories");
  assert.equal(pending, false);
  assert.equal(f.all().find(n => n.props?.id === "fixture-category-options").props.inert, false);
  assert.deepEqual(f.navigations, []);
});

test("desktop category choices leave modified or prevented clicks alone", t => {
  const f = fixture(t, { query: "q=desk" });
  f.click("All categories");
  const trigger = f.all().find(n => n.props?.["aria-controls"] === "fixture-category-options");
  let focused = 0;
  trigger.props.ref.current = { focus() { focused++; } };
  for (const extras of [{ metaKey: true }, { ctrlKey: true }, { defaultPrevented: true }]) {
    f.click("Gifts", extras);
    assert.ok(f.all().some(n => n.props?.id === "fixture-category-options"));
    assert.equal(focused, 0);
    assert.deepEqual(f.navigations, []);
  }
});

test("desktop category selection hands focus to its trigger only for keyboard activation", t => {
  const f = fixture(t, { query: "q=desk" });
  f.click("All categories");
  const trigger = f.all().find(n => n.props?.["aria-controls"] === "fixture-category-options");
  let focused = 0;
  trigger.props.ref.current = { focus() { focused++; } };
  f.click("Gifts", { detail: 0 });
  assert.equal(focused, 1);
  assert.equal(f.navigations.length, 1);
  assert.equal(params(f.navigations[0][0]).get("q"), "desk");
  assert.equal(params(f.navigations[0][0]).get("category"), "STORAGE");
  assert.ok(!f.all().some(n => n.props?.id === "fixture-category-options"));
  f.click("Gifts");
  f.click("All categories", { detail: 1 });
  assert.equal(focused, 1);
  assert.equal(f.navigations.length, 2);
  assert.equal(params(f.navigations[1][0]).has("category"), false);
});

test("desktop category button names its displayed choice through pending changes", t => {
  const f = fixture(t, { query: "q=desk&category=TOOLS&max=450" });
  function category() {
    const button = f.all().find(n => n.type === "button" && n.props["aria-haspopup"] === "true");
    const name = button.props["aria-labelledby"].split(/\s+/).map(id => {
      const labels = f.all().filter(n => n.props.id === id);
      assert.equal(labels.length, 1);
      return text(labels[0]);
    }).join(" ");
    return [text(button), name];
  }
  const choices = [category()];
  f.click("Home & Office");
  f.click("Gifts");
  choices.push(category());
  f.click("Gifts");
  f.click("All categories");
  choices.push(category());
  f.route("q=desk&category=STORAGE&max=450");
  choices.push(category());
  f.route("q=desk&max=450");
  choices.push(category());
  assert.deepEqual(choices, ["Home & Office", "Gifts", "All categories", "All categories", "All categories"]
    .map(value => [value, "Category " + value]));
});

test("phone category radios expose only the selected choice to Tab and keep arrow selection in the draft", t => {
  const f = fixture(t, { mobile: true, query: "q=desk&category=FURNITURE&tag=walnut" });
  f.click("Filters");
  f.click("Furniture");
  const radios = () => f.all().filter(node => node.props?.role === "radio");
  let focused = "";
  function selected(label) {
    assert.deepEqual(radios().filter(n => (n.props.tabIndex ?? 0) >= 0).map(text), [label]);
    assert.deepEqual(radios().filter(n => n.props["aria-checked"]).map(text), [label]);
  }
  selected("Furniture");
  for (const [key, label] of [
    ["ArrowDown", "Kitchen"], ["ArrowUp", "Furniture"], ["Home", "All categories"],
    ["ArrowLeft", "Other"], ["ArrowRight", "All categories"], ["End", "Other"],
  ]) {
    for (const n of radios()) n.props.ref?.({ focus() { focused = text(n); } });
    const active = radios().find(n => n.props["aria-checked"]);
    let prevented = false;
    active.props.onKeyDown?.({ key, preventDefault() { prevented = true; } });
    f.render();
    assert.equal(prevented, true);
    assert.equal(focused, label);
    selected(label);
    assert.equal(f.navigations.length, 0);
  }
  assert.equal(f.input("category").props.value, "OTHER");
  f.escape();
  assert.equal(radios().length, 0);
  f.submitMobile("");
  const submitted = params(f.navigations[0][0]);
  assert.equal(submitted.get("category"), "OTHER");
  assert.equal(submitted.get("q"), "desk");
  assert.equal(submitted.get("tag"), "walnut");
});

test("phone category choices leave shortcuts alone and closing Filters discards the draft", t => {
  const f = fixture(t, { mobile: true });
  f.click("Filters");
  f.click("All categories");
  const current = () => f.all().find(n => n.props?.role === "radio" && n.props["aria-checked"]);
  for (const event of [{ key: "Tab" }, { key: "Escape" }, { key: "ArrowLeft", altKey: true }]) {
    current().props.onKeyDown?.({ ...event, preventDefault() { assert.fail("shortcut intercepted"); } });
  }
  current().props.onKeyDown?.({ key: "ArrowDown", preventDefault() {} });
  f.render();
  assert.equal(f.input("category").props.value, "FURNITURE");
  f.click("Kitchen");
  assert.equal(f.input("category").props.value, "KITCHEN");
  assert.equal(current(), undefined);
  f.escape();
  f.click("Filters");
  assert.equal(f.input("category").props.value, "");
  assert.equal(f.navigations.length, 0);
});

for (const mobile of [false, true]) {
  for (const [min, max, expected] of [
    ["100000.01", "", "Prices cannot exceed $100,000."],
    ["", "$200,000", "Prices cannot exceed $100,000."],
    ["500", "100", "Minimum price cannot exceed maximum price."],
    ["", "12,50", "Enter a price like $1,250 or 49.99."],
    ["1 2", "", "Enter a price like $1,250 or 49.99."],
    ["", "1$2", "Enter a price like $1,250 or 49.99."],
    ["$", "", "Enter a price like $1,250 or 49.99."],
  ]) {
    test(`filter limits: ${mobile ? "mobile" : "desktop"} refuses ${min || "open"}–${max || "open"} without navigating`, t => {
      const f = fixture(t, { mobile, query: "q=desk&view=list" });
      if (mobile) { f.click("Filters"); f.submitMobile(min, max); }
      else { f.price("min", min); f.price("max", max); f.submitDesktop(); }
      assert.equal(f.navigations.length, 0); assert.deepEqual(f.alerts(), [expected]);
      for (const name of ["min", "max"]) {
        assert.equal(f.input(name).props["aria-invalid"], true);
        assert.ok(f.all().some(node => node.props?.role === "alert" && node.props.id === f.input(name).props["aria-describedby"]));
      }
      if (mobile) f.submitMobile("$1,250", "100,000");
      else { f.price("min", "$1,250"); f.price("max", "100,000"); f.submitDesktop(); }
      const submitted = params(f.navigations.at(-1)[0]);
      assert.equal(submitted.get("min"), "1250"); assert.equal(submitted.get("max"), "100000");
      assert.deepEqual(f.alerts(), []);
    });
  }
}

test("filter limits: an invalid desktop price draft cannot piggyback or block another valid filter", t => {
  const f = fixture(t, { query: "q=desk&min=10&max=200&tag=walnut" });
  f.price("min", "500"); f.click("oak");
  assert.equal(f.navigations.length, 1);
  assert.equal(params(f.navigations[0][0]).get("min"), "10");
  assert.equal(params(f.navigations[0][0]).get("max"), "200");
  assert.deepEqual(params(f.navigations[0][0]).getAll("tag"), ["walnut", "oak"]);
  assert.deepEqual(f.alerts(), ["Minimum price cannot exceed maximum price."]);
  assert.equal(f.input("min").props.value, "500");
  f.price("min", "50"); f.submitDesktop();
  const submitted = params(f.navigations.at(-1)[0]);
  assert.equal(submitted.get("min"), "50"); assert.equal(submitted.get("max"), "200");
  assert.deepEqual(submitted.getAll("tag"), ["walnut", "oak"]);
});

test("filter limits: blank, zero and exact-boundary prices remain valid", () => {
  for (const pair of [["", ""], ["0", ""], [".50", "$1,250"], ["100000", "100000"]]) {
    assert.equal(prices.browsePriceRangeError(...pair), null);
  }
  assert.equal(prices.cleanBrowsePriceInput(" $ 1,250.99 "), "1250.99");
  assert.match(prices.browsePriceRangeError("9".repeat(400), ""), /\$100,000/);
  assert.match(prices.browsePriceRangeError("1.234", ""), /Enter a price/);
});

test("filter limits: Reset still discards an invalid desktop draft immediately", t => {
  const f = fixture(t, { query: "q=desk&tag=oak&min=10" });
  f.price("min", "200000"); f.submitDesktop(); assert.equal(f.alerts().length, 1);
  f.click("Reset filters"); assert.equal(f.navigations.at(-1)[0], "/browse?q=desk");
  assert.equal(f.input("min").props.value, ""); assert.deepEqual(f.alerts(), []);
  f.click("walnut"); const submitted = params(f.navigations.at(-1)[0]);
  assert.deepEqual(submitted.getAll("tag"), ["walnut"]); assert.equal(submitted.has("min"), false);
});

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

test("settling the last Apply leaves the reopened phone sheet and its newer choices intact", t => {
  const f = fixture(t, { mobile: true, query: "q=desk" });
  f.click("Filters"); f.click("3 days"); f.submitMobile("50");
  const first = params(f.navigations[0][0]).toString();
  f.click("Filters"); f.click("7 days"); f.click("oak");
  f.route(first);
  assert.equal(f.input("ships")?.props.value, "7");
  f.submitMobile("50");
  const second = params(f.navigations[1][0]);
  assert.equal(second.get("ships"), "7");
  assert.equal(second.get("tag"), "oak");
  assert.equal(second.get("q"), "desk");
});

test("a phone location request belongs to the reopened sheet until its query changes", t => {
  const f = fixture(t, { mobile: true, query: "q=desk&rating=4" });
  f.removeChip(["rating"]);
  f.click("Filters"); f.click("Use my location");
  f.route("q=desk"); f.succeed();
  assert.ok(f.all().some(n => n.props?.["aria-label"] === "Distance from this location"));
  f.click("Clear location"); f.click("Use my location");
  f.route("q=lamp"); f.succeed(1);
  assert.equal(f.input("ships"), undefined);
  f.click("Filters");
  assert.equal(f.input("q").props.value, "lamp");
  assert.equal(f.all().some(n => n.props?.["aria-label"] === "Distance from this location"), false);
});

test("a late chip removal leaves the newly opened Sort sheet until another query replaces it", t => {
  const f = fixture(t, { mobile: true, query: "q=desk&rating=4" });
  const sorting = () => f.all().some(n => n.props?.["aria-label"] === "Sort listings");
  f.removeChip(["rating"]); f.click("Sort: Relevant");
  assert.equal(sorting(), true);
  f.route("q=desk");
  assert.equal(sorting(), true);
  f.route("q=lamp");
  assert.equal(sorting(), false);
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
  assert.equal(f.all().some(node => node.props?.["aria-label"] === "Distance from this location"), false);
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
    assert.equal(f.all().some(node => node.props?.["aria-label"] === "Distance from this location"), true);
  });
  test(`mobile ${modifier} Reset leaves the current sheet and draft alone`, t => {
    const f = fixture(t, { mobile: true }); f.click("Filters"); f.submitMobile("abc");
    f.click("Reset", { [modifier]: true });
    assert.equal(f.alerts().length, 1);
    assert.equal(f.all().some(node => node.props?.["aria-label"] === "Filters"), true);
    assert.deepEqual(f.navigations, []);
  });
}

function locationFixture(t, mobile) {
  const focused = [];
  const f = fixture(t, { mobile, mount(tree) {
    for (const node of nodes(tree)) {
      if (node.type !== "div" || !node.props.ref || typeof node.props.ref !== "object") continue;
      node.props.ref.current = { querySelector(tag) {
        const target = nodes(node.props.children).find(child => child.type === tag);
        return target && { focus: () => focused.push(text(target).trim()) };
      } };
    }
  } });
  if (mobile) f.click("Filters");
  function press(label) {
    document.activeElement = {};
    f.click(label, { currentTarget: document.activeElement, detail: 0 });
  }
  press("Use my location");
  return { ...f, press, focused };
}

for (const mobile of [false, true]) {
  const surface = mobile ? "phone" : "desktop";
  test(`${surface} location keeps the trigger focusable through waiting and denial without duplicate requests`, t => {
    const f = locationFixture(t, mobile);
    const pending = f.all().find(n => n.type === "button" && text(n) === "Finding you…");
    assert.equal(Boolean(pending.props.disabled), false);
    assert.equal(pending.props["aria-disabled"], true);
    f.press("Finding you…");
    assert.equal(f.positionRequests.length, 1);
    f.deny();
    assert.deepEqual(f.focused, []);
    assert.match(f.alerts()[0], /denied/);
    f.press("Use my location");
    assert.equal(f.positionRequests.length, 2);
  });

  test(`${surface} location hands focus to a replacement without applying a distance`, t => {
    const f = locationFixture(t, mobile);
    assert.ok(f.all().some(n => n.type === "p" && text(n) === "We round your location to about a mile."));
    f.succeed();
    assert.deepEqual(f.focused, ["10 mi"]);
    if (mobile) {
      f.press("Clear location");
      assert.deepEqual(f.focused, ["10 mi", "Use my location"]);
    }
    assert.deepEqual(f.navigations, []);
  });

  test(`${surface} location success does not interrupt a price edit`, t => {
    const f = locationFixture(t, mobile);
    document.activeElement = f.input("min");
    f.price("min", "75");
    f.succeed();
    assert.deepEqual(f.focused, []);
    assert.ok(f.all().some(n => n.props?.["aria-label"] === "Distance from this location"));
    assert.deepEqual(f.navigations, []);
  });
}

test("a committed route change retires the old geolocation request independently of Reset", t => {
  const f = fixture(t); f.click("Use my location"); f.route("lat=35&lng=-80&radius=25"); f.succeed();
  f.click("10 mi");
  assert.equal(params(f.navigations.at(-1)[0]).get("lat"), "35");
  assert.equal(params(f.navigations.at(-1)[0]).get("lng"), "-80");
});

test("Back to city results discards a detected point that never had a distance", t => {
  const city = "category=FURNITURE&lat=0.12&lng=-0.24&radius=50&sort=price_asc";
  const f = fixture(t, { query: city });
  f.removeChip(["lat", "lng", "radius"]);
  f.route(params(f.navigations.at(-1)[0]).toString());
  f.click("Use my location"); f.succeed();
  assert.equal(f.navigations.length, 1);
  f.route(city);
  f.click("10 mi");
  assert.deepEqual(Object.fromEntries(params(f.navigations.at(-1)[0])), {
    category: "FURNITURE", lat: "0.12", lng: "-0.24", radius: "10", sort: "price_asc",
  });
});

for (const when of ["before", "after"]) {
  test(`a point detected ${when} a new filter request cannot follow it or return with history`, t => {
    const f = fixture(t);
    f.click("Use my location");
    if (when === "before") f.succeed();
    f.click("oak");
    if (when === "after") f.succeed();
    const hasDistances = () => f.all().some(n => n.props?.["aria-label"] === "Distance from this location");
    assert.equal(hasDistances(), false);
    f.route("tag=oak"); f.route("");
    assert.equal(hasDistances(), false);
  });
}

test("a matching filter commit keeps a new detection and rapid distance choices", t => {
  const f = fixture(t);
  f.click("oak"); f.click("Use my location");
  f.route("tag=oak"); f.succeed();
  f.click("10 mi"); f.click("25 mi");
  const applied = params(f.navigations.at(-1)[0]);
  assert.deepEqual(Object.fromEntries(applied), { tag: "oak", lat: "40.70", lng: "-74.00", radius: "25" });
  f.removeChip(["lat", "lng", "radius"]);
  assert.ok(f.all().some(node => node.type === "button" && text(node) === "Use my location"));
});

test("mobile Reset also retires unapplied desktop prices before the next filter choice", async t => {
  const query = "q=desk&type=IN_STOCK";
  const sidebar = fixture(t, { query });
  sidebar.price("min", "$49.99");
  sidebar.price("max", "$1,250.01");
  await t.test("both layouts share the same query owner", t => {
    const phone = fixture(t, { query, mobile: true, sharedQuery: sidebar.queryContext });
    phone.click("Filters");
    phone.click("Reset", { metaKey: true });
    sidebar.render();
    assert.equal(sidebar.input("min").props.value, "$49.99");
    assert.deepEqual(sidebar.navigations, []);
    phone.click("Reset");
  });
  sidebar.render();
  assert.equal(sidebar.input("min").props.value, "");
  assert.equal(sidebar.input("max").props.value, "");
  sidebar.click("oak");
  assert.deepEqual(sidebar.navigations.map(([href]) => href), ["/browse?q=desk", "/browse?q=desk&tag=oak"]);
});

test("a valid mobile Apply preserves query/view and normalizes the price", t => {
  const f = fixture(t, { mobile: true, query: "q=desk&view=list" }); f.click("Filters");
  f.submitMobile("$1,250", "2,000");
  const submitted = params(f.navigations.at(-1)[0]);
  assert.equal(submitted.get("q"), "desk"); assert.equal(submitted.get("view"), "list");
  assert.equal(submitted.get("min"), "1250"); assert.equal(submitted.get("max"), "2000");
});

test("shared query: a chip removal preserves the sidebar's pending added tag", t => {
  const f = fixture(t, { query: "tag=walnut&rating=4" }); f.click("oak"); f.removeChip(["rating"]);
  const requested = params(f.navigations.at(-1)[0]);
  assert.deepEqual(requested.getAll("tag"), ["walnut", "oak"]);
  assert.equal(requested.has("rating"), false);
});

test("shared query: adding a tag cannot restore a rating just removed by its chip", t => {
  const f = fixture(t, { query: "tag=walnut&rating=4" }); f.removeChip(["rating"]); f.click("oak");
  const requested = params(f.navigations.at(-1)[0]);
  assert.deepEqual(requested.getAll("tag"), ["walnut", "oak"]);
  assert.equal(requested.has("rating"), false);
});

test("shared query: a removed price is not reapplied from an unedited sidebar input", t => {
  const f = fixture(t, { query: "min=50&max=100&rating=4" });
  f.removeChip(["min", "max"]); f.click("oak");
  const requested = params(f.navigations.at(-1)[0]);
  assert.equal(requested.has("min"), false); assert.equal(requested.has("max"), false);
  assert.deepEqual(requested.getAll("tag"), ["oak"]);
});

test("shared query: removed prices clear the unedited fields before URL commitment", t => {
  const f = fixture(t, { query: "min=50&max=100" }); f.removeChip(["min", "max"]);
  assert.equal(f.input("min").props.value, ""); assert.equal(f.input("max").props.value, "");
});

test("shared query: Go can deliberately restore a removed price still present in the old URL", t => {
  const f = fixture(t, { query: "min=50" }); f.removeChip(["min", "max"]);
  f.price("min", "50"); f.submitDesktop();
  assert.equal(params(f.navigations.at(-1)[0]).get("min"), "50");
});

test("shared query: an actually edited price still accompanies a later sidebar choice", t => {
  const f = fixture(t, { query: "min=50&rating=4" }); f.price("min", "75");
  f.removeChip(["rating"]); f.click("oak");
  const requested = params(f.navigations.at(-1)[0]);
  assert.equal(requested.get("min"), "75"); assert.equal(requested.has("rating"), false);
});

for (const [raw, key] of [["DJ_TABLE", "dj-table"], ["Ébène", "ebene"], ["ébène-à-thé", "ebene-a-the"], ["DJ_⓿", "dj-⓿"]]) {
  test(`shared query: removing a normalized tag chip clears all spellings of ${raw} only`, t => {
    const query = new URLSearchParams({ q: "desk", max: "500", page: "3", category: "FURNITURE" });
    const siblings = ["Raw_Oak", `${key}-legs`, "Raw_Oak"];
    for (const tag of [raw, ...siblings, key]) query.append("tag", tag);
    const f = fixture(t, { query: query.toString() });
    const native = f.removeChip([], key, { metaKey: true });
    assert.equal(f.navigations.length, 0);
    f.price("max", "425"); f.submitDesktop();
    f.removeChip([], key);
    const requested = params(f.navigations.at(-1)[0]);
    assert.equal(requested.get("max"), "425");
    assert.equal(params(native.href).get("max"), "500");
    for (const result of [requested, params(native.href)]) {
      assert.deepEqual(result.getAll("tag"), siblings);
      assert.equal(result.get("q"), "desk");
      assert.equal(result.get("category"), "FURNITURE");
      assert.equal(result.has("page"), false);
    }
  });
}

test("shared query: sidebar tag feedback learns a chip removal before URL commitment", t => {
  const f = fixture(t, { query: "tag=walnut" }); f.removeChip([], "walnut");
  assert.equal(f.all().find(node => node.props?.["data-filter-tag"] === "walnut").props["aria-current"], undefined);
  f.click("walnut");
  assert.deepEqual(params(f.navigations.at(-1)[0]).getAll("tag"), ["walnut"]);
});

test("desktop tag toggle removes active URL variants before allowing re-selection", t => {
  const f = fixture(t, { query: "tag=WALNUT&tag=Raw_Oak&tag=walnut&page=3&max=500" });
  const toggle = () => f.all().find(node => node.props?.["data-filter-tag"] === "walnut");
  assert.equal(toggle().props["aria-current"], "true");
  const native = params(toggle().props.href);
  f.price("max", "425"); f.click("walnut");
  const next = params(f.navigations.at(-1)[0]);
  assert.deepEqual(next.getAll("tag"), ["Raw_Oak"]);
  assert.equal(next.get("max"), "425");
  assert.equal(next.has("page"), false);
  assert.deepEqual(native.getAll("tag"), ["Raw_Oak"]);
  assert.equal(toggle().props["aria-current"], undefined);
  f.click("walnut");
  assert.deepEqual(params(f.navigations.at(-1)[0]).getAll("tag"), ["Raw_Oak", "walnut"]);
});

test("shared query: an intermediate requested URL cannot retire a newer pending choice", t => {
  const f = fixture(t, { query: "tag=walnut&rating=4&category=FURNITURE" });
  f.click("oak"); const first = params(f.navigations.at(-1)[0]).toString();
  f.removeChip(["rating"]); f.route(first); f.removeChip(["category"]);
  const requested = params(f.navigations.at(-1)[0]);
  assert.deepEqual(requested.getAll("tag"), ["walnut", "oak"]);
  assert.equal(requested.has("rating"), false); assert.equal(requested.has("category"), false);
});

test("shared query: an unrelated committed URL retires old pending choices", t => {
  const f = fixture(t, { query: "tag=walnut&rating=4" }); f.click("oak");
  f.route("q=chair&category=KITCHEN"); f.removeChip(["category"]);
  assert.deepEqual(Object.fromEntries(params(f.navigations.at(-1)[0])), { q: "chair" });
});

test("shared query: clear-all removals compose with a quick following sidebar choice", t => {
  const f = fixture(t, { query: "q=desk&tag=walnut&rating=4&min=50" });
  f.clearAll();
  f.click("oak");
  assert.deepEqual(Object.fromEntries(params(f.navigations.at(-1)[0])), { q: "desk", tag: "oak" });
});

test("Clear all cannot reapply a typed price on the next sidebar choice", t => {
  const f = fixture(t, { query: "q=desk&tag=walnut&rating=4&view=list" });
  f.price("min", "100"); f.price("max", "250");
  f.clearAll();
  f.click("oak");
  assert.deepEqual(Object.fromEntries(params(f.navigations.at(-1)[0])), { q: "desk", view: "list", tag: "oak" });
  assert.equal(f.input("min").props.value, "");
  assert.equal(f.input("max").props.value, "");
});

test("Clear all discards invalid prices and a detected point without a radius", t => {
  const f = fixture(t, { query: "tag=walnut&rating=4" });
  f.click("Use my location"); f.succeed();
  f.price("min", "200000"); f.submitDesktop();
  assert.equal(f.alerts().length, 1);
  f.clearAll(); f.route("");
  assert.deepEqual(f.alerts(), []);
  assert.equal(f.input("min").props.value, "");
  assert.equal(f.all().some(node => node.props?.["aria-label"] === "Distance from this location"), false);
});

test("Clear all retires pending location detection before navigation settles", t => {
  const f = fixture(t, { query: "tag=walnut&rating=4" });
  f.click("Use my location"); f.clearAll(); f.succeed();
  assert.equal(f.all().some(node => node.props?.["aria-label"] === "Distance from this location"), false);
});

test("modified and prevented Clear all clicks leave the current sidebar draft alone", t => {
  const f = fixture(t, { query: "tag=walnut&rating=4" });
  f.price("max", "250"); f.click("Use my location");
  f.clearAll({ metaKey: true }); f.clearAll({ defaultPrevented: true });
  assert.deepEqual(f.navigations, []);
  assert.equal(f.input("max").props.value, "250");
  f.succeed();
  assert.equal(f.all().some(node => node.props?.["aria-label"] === "Distance from this location"), true);
});

test("shared query: prevented chip removal has no query or navigation side effect", t => {
  const f = fixture(t, { query: "tag=walnut" }); f.removeChip([], "walnut", { defaultPrevented: true });
  assert.deepEqual(f.navigations, []);
  f.click("oak"); assert.deepEqual(params(f.navigations.at(-1)[0]).getAll("tag"), ["walnut", "oak"]);
});

test("shared query: two chip removals still compose before navigation commits", t => {
  const f = fixture(t, { query: "q=desk&tag=walnut&rating=4" });
  f.removeChip(["rating"]); f.removeChip([], "walnut");
  assert.deepEqual(Object.fromEntries(params(f.navigations.at(-1)[0])), { q: "desk" });
});

test("shared owner: history reset retires an intent even when its URL matches an earlier request", () => {
  const owner = pendingQueries.createBrowsePendingQuery("rating=4");
  owner.request("rating=3"); owner.request("rating=2");
  owner.reset("rating=3");
  assert.equal(owner.synchronize("rating=3"), "rating=3");
});

test("shared owner: separate Browse page instances cannot share pending choices", () => {
  const first = pendingQueries.createBrowsePendingQuery("rating=4");
  const second = pendingQueries.createBrowsePendingQuery("rating=4");
  first.request("rating=3");
  assert.equal(second.synchronize("rating=4"), "rating=4");
});

test("shared owner: returning to the committed query does not retain obsolete requested targets", () => {
  const owner = pendingQueries.createBrowsePendingQuery("rating=4");
  owner.request("rating=3"); owner.request("rating=4");
  assert.equal(owner.synchronize("rating=3"), "rating=3");
});

test("shared query: mobile Apply starts from pending chip removals, not the old URL", t => {
  const f = fixture(t, { mobile: true, query: "q=desk&rating=4&min=50&view=list" });
  f.removeChip(["rating", "min"]); f.click("Filters"); f.submitMobile("");
  const requested = params(f.navigations.at(-1)[0]);
  assert.equal(requested.get("q"), "desk"); assert.equal(requested.get("view"), "list");
  assert.equal(requested.has("min"), false); assert.equal(requested.has("rating"), false);
});

test("shared query: page edits preserve other pending choices while filter edits reset pagination", () => {
  const page = pendingQueries.editBrowseQuery("tag=oak&view=list&sort=popular&page=2", { changes: { page: "3" } });
  assert.deepEqual(Object.fromEntries(new URLSearchParams(page)), { tag: "oak", view: "list", sort: "popular", page: "3" });
  const filtered = pendingQueries.editBrowseQuery(page, { changes: { rating: "3" } });
  assert.equal(new URLSearchParams(filtered).has("page"), false);
});

test("shared owner: Browse's real server wrapper contains the owner above both result branches", () => {
  const Browse = loadWithStubs("src/app/browse/page.tsx", {
    "react/jsx-runtime": jsx,
    "@/components/BrowsePendingQuery": { default: "browse-query-owner" },
  }).default;
  const tree = Browse({ searchParams: Promise.resolve({}) });
  const provider = nodes(tree).find(node => node.type === "browse-query-owner");
  assert.ok(provider);
  assert.equal(provider.props.children.type.name, "BrowseContent");
});

const cityQuery = "q=tray&lat=0.12&lng=-0.24&radius=50&area=austin-tx&tag=oak&page=3";
for (const mobile of [true, false]) {
  test((mobile ? "phone" : "desktop") + " distance follows the selected city without geolocation", t => {
    const f = fixture(t, { mobile, query: cityQuery, areaName: "Austin, TX" });
    if (mobile) f.click("Filters");
    assert.ok(f.all().some(n => n.props?.["aria-label"] === "Distance from Austin, TX"));
    assert.ok(f.all().some(n => n.type === "p" && text(n).includes("from Austin, TX")));
    f.click("25 mi");
    if (mobile) f.submitMobile("");
    const next = params(f.navigations.at(-1)[0]);
    assert.equal(next.get("area"), "austin-tx");
    assert.equal(next.get("radius"), "25");
    assert.equal(next.get("lat"), "0.12");
    assert.equal(next.get("lng"), "-0.24");
    assert.equal(next.has("page"), false);
    assert.equal(f.positionRequests.length, 0);
  });
  test((mobile ? "phone" : "desktop") + " saved distance assumes neither a device location nor a specific city", t => {
    const f = fixture(t, { mobile, query: "q=tray&lat=0.12&lng=-0.24&radius=50&tag=oak" });
    if (mobile) f.click("Filters");
    const field = f.all().find(n => n.type === "fieldset" && text(n).includes("Near location"));
    const hint = nodes(field).find(n => n.type === "p");
    const group = nodes(field).find(n => n.props?.role === "group");
    assert.deepEqual([text(hint), group?.props["aria-label"]],
      ["Distance from this location", "Distance from this location"]);
    f.click("25 mi");
    if (mobile) f.submitMobile("");
    const next = params(f.navigations.at(-1)[0]);
    assert.deepEqual(["lat", "lng", "radius", "area", "q", "tag"].map(k => next.get(k)),
      ["0.12", "-0.24", "25", null, "tray", "oak"]);
    assert.equal(f.positionRequests.length, 0);
  });
  test((mobile ? "phone" : "desktop") + " clearing a distance removes the entire city", t => {
    const f = fixture(t, { mobile, query: cityQuery, areaName: "Austin, TX" });
    if (mobile) { f.click("Filters"); f.click("Clear location"); f.submitMobile(""); }
    else f.click("Any distance");
    const next = params(f.navigations.at(-1)[0]);
    for (const key of ["lat", "lng", "radius", "area", "page"]) assert.equal(next.has(key), false);
    assert.equal(next.get("q"), "tray");
    assert.equal(next.get("tag"), "oak");
  });
}

test("mobile Escape dismisses categories before the sheet and keeps the draft", t => {
  const f = fixture(t, { mobile: true });
  f.click("Filters");
  f.click("3 days");
  f.click("All categories");
  const hasPicker = () => f.all().some(node => node.props?.role === "radiogroup");
  assert.equal(hasPicker(), true);
  f.escape();
  assert.equal(hasPicker(), false);
  assert.equal(f.input("ships")?.props.value, "3");
  assert.equal(f.navigations.length, 0);
  f.escape();
  assert.equal(f.input("ships"), undefined);
});

test("mobile surfaces the location control before price and shipping speed", t => {
  const f = fixture(t, { mobile: true });
  f.click("Filters");
  const labels = f.all().filter(node => node.type === "legend").map(text);
  assert.ok(labels.includes("Near location"));
  for (const other of ["Price (USD)", "Ships within"]) {
    assert.ok(labels.indexOf("Near location") < labels.indexOf(other));
  }
  assert.equal(f.positionRequests.length, 0);
});

test("switching layout keeps the current slice in native links and the latest requested slice on click", () => {
  const query = "q=desk&lat=0.12&lng=-0.24&radius=50&tag=oak&tag=wood&sort=popular&page=3";
  const pendingParamsRef = { current: query.replace("page=3", "page=4") };
  const requests = [];
  const View = loadWithStubs("src/components/BrowseViewControl.tsx", {
    "react/jsx-runtime": jsx,
    "@/lib/browsePendingQuery": pendingQueries,
    "@/components/SegmentedControl": { default: "segmented" },
    "@/components/BrowsePendingQuery": {
      useBrowsePendingQuery: () => ({ query, pendingParamsRef, navigateQuery: next => requests.push(next) }),
    },
  }).default;
  const control = View().props;
  for (const { value, href } of control.options) {
    assert.equal(href, "/browse?" + query + "&view=" + value);
    control.navigateHref(href, { scroll: false });
    assert.equal(requests.at(-1), pendingParamsRef.current + "&view=" + value);
  }
  assert.equal(requests.length, 2);
  pendingParamsRef.current = pendingQueries.editBrowseQuery(query, { removeTag: "oak" });
  control.navigateHref(control.options[1].href, { scroll: false });
  const changed = new URLSearchParams(requests.at(-1));
  assert.equal(changed.has("page"), false);
  assert.deepEqual(changed.getAll("tag"), ["wood"]);
});

test("only a layout change keeps pagination when edits are combined", () => {
  const query = "view=list&tag=walnut&sort=popular&page=3";
  for (const edit of [
    { changes: { view: "grid", sort: "newest" } },
    { changes: { view: "grid" }, removeKeys: ["sort"] },
    { changes: { view: "grid" }, removeTag: "walnut" },
  ]) assert.equal(new URLSearchParams(pendingQueries.editBrowseQuery(query, edit)).has("page"), false);
  assert.equal(pendingQueries.editBrowseQuery(query, { changes: { view: "grid" } }), "view=grid&tag=walnut&sort=popular&page=3");
});

const cityHint = {
  query: "tray in Austin", label: "Within 50 mi of Austin, TX",
  area: { slug: "austin-tx", name: "Austin", state: "TX", lat: 0.12, lng: -0.24 },
};
const cityText = "q=tray+in+Austin&tag=oak&tag=walnut&page=3";

for (const mobile of [false, true]) {
  test((mobile ? "phone" : "desktop") + " named city is opt-in under Near location and keeps filter edits", t => {
    const f = fixture(t, { mobile, query: cityText, cityHint });
    if (mobile) f.click("Filters");
    const group = f.all().find(n => n.type === "fieldset" && text(n).includes("Near location"));
    assert.ok(group && text(group).includes(cityHint.label));
    assert.ok(!nodes(group).some(n => n.type === "select"));
    assert.equal(f.navigations.length, 0);
    if (mobile) {
      f.submitMobile("", "49.95", true);
    } else {
      f.price("max", "49.95");
      f.click(cityHint.label);
    }
    const next = params(f.navigations.at(-1)[0]);
    assert.equal(next.get("q"), "tray");
    assert.equal(next.get("area"), "austin-tx");
    assert.equal(next.get("radius"), "50");
    assert.equal(next.get("max"), "49.95");
    assert.deepEqual(next.getAll("tag"), ["oak", "walnut"]);
    assert.equal(next.has("page"), false);
    assert.equal(next.has("useCity"), false);
    assert.equal(f.positionRequests.length, 0);
  });
}
test("Apply on the phone never selects a typed area by default", t => {
  const f = fixture(t, { mobile: true, query: cityText, cityHint });
  f.click("Filters");
  f.submitMobile("");
  const next = params(f.navigations[0][0]);
  assert.equal(next.get("q"), cityHint.query);
  assert.ok(!next.has("area") && !next.has("lat") && !next.has("radius"));
});

test("switching keywords retires an old city action before the next server render", t => {
  const f = fixture(t, { query: cityText, cityHint });
  const previous = f.all().find(n => n.type === "button" && text(n) === cityHint.label);
  assert.ok(previous);
  f.route("q=desk+in+Portland");
  assert.ok(!f.all().some(n => text(n) === cityHint.label));
  previous.props.onClick();
  assert.equal(f.navigations.length, 0);
});

for (const mobile of [false, true]) {
  test((mobile ? "phone" : "desktop") + " keeps an unmatched city literal when applying a price", t => {
    const f = fixture(t, { mobile, query: "q=walnut+bowl+in+Austin&type=IN_STOCK&tag=oak&tag=walnut" });
    if (mobile) f.click("Filters");
    const group = f.all().find(n => n.type === "fieldset" && text(n).includes("Near location"));
    assert.ok(group && !text(group).includes("Austin"));
    assert.ok(!f.input("useCity"));
    assert.equal(f.navigations.length, 0);
    if (mobile) f.submitMobile("", "49.95");
    else { f.price("max", "49.95"); f.submitDesktop(); }
    const next = params(f.navigations.at(-1)[0]);
    assert.deepEqual([next.get("q"), next.get("type"), next.get("max")], ["walnut bowl in Austin", "IN_STOCK", "49.95"]);
    assert.deepEqual(next.getAll("tag"), ["oak", "walnut"]);
    for (const key of ["area", "lat", "lng", "radius"]) assert.equal(next.has(key), false);
    assert.equal(f.positionRequests.length, 0);
  });
}

test("phone filters without a search leave the sort alone, so a later search shows best matches", t => {
  const f = fixture(t, { mobile: true });
  f.click("Filters");
  f.submitMobile("20");
  assert.equal(params(f.navigations.at(-1)[0]).has("sort"), false);
  f.route("sort=newest");
  f.click("Filters");
  f.submitMobile("20");
  assert.equal(params(f.navigations.at(-1)[0]).get("sort"), "newest");
});
