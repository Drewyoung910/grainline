import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CATEGORY_LABELS, normalizeBrowseCategory } from "../src/lib/categories.ts";
import * as listingPrice from "../src/lib/listingPrice.ts";
import { browsePhraseContext, normalizeSearchQueryParameter } from "../src/lib/queryParams.ts";
import * as areas from "../src/lib/searchAreas.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { safeInternalPath } from "../src/lib/internalReturnUrl.ts";
import * as recent from "../src/lib/recentSearches.ts";
import * as smart from "../src/lib/smartSearch.ts";
import * as results from "../src/lib/searchSuggestionResults.ts";
import { pageSearchPhrases } from "../src/lib/searchTagMatches.ts";
import * as presentation from "../src/lib/searchSuggestionPresentation.ts";
import { isPublicCatalogTagCandidate } from "../src/lib/listingPublicCatalogFilter.ts";
import * as requests from "../src/lib/searchSuggestionState.ts";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "../src/lib/localAccountState.ts";

const browsePriceInput = loadWithStubs("src/lib/browsePriceInput.ts", { "@/lib/listingPrice": listingPrice });
const term = "walnut desk under $500 in stock";
const plain = "/browse?q=" + encodeURIComponent(term);
const filtered = "/browse?category=FURNITURE&max=500&type=IN_STOCK&q=walnut+desk";
const direct = "/browse?max=500&type=IN_STOCK&q=walnut+desk";
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}

// Run the real SearchBar handlers, parser and request reader with a local clock,
// deferred fetches and a small hook lifecycle, as in the blog search tests.
function fixture(t, { mobile = false, phonePopup = false, history = false, pathname = "/browse", search = "", tags = ["wood"], pagePhrases = "", onNavigate, listbox } = {}) {
  const previous = { window: globalThis.window, document: globalThis.document };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stored = new Map(), pending = [], pushed = [], urls = [];
  globalThis.window = Object.assign(new EventTarget(), {
    setTimeout, clearTimeout,
    location: { pathname, search },
    localStorage: {
      getItem: key => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: key => stored.delete(key),
    },
  });
  globalThis.document = Object.assign(new EventTarget(), {
    getElementById: () => null,
    querySelectorAll(selector) {
      assert.equal(selector, "main[data-search-phrases]");
      return [
        { getClientRects: () => [], dataset: { searchPhrases: "walnut from previous page" } },
        { getClientRects: () => [{}], dataset: { searchPhrases: pagePhrases } },
      ];
    },
  });
  if (history) recent.rememberRecentSearch("old search");
  t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    urls.push(url);
    if (!url.includes("?q=")) return Response.json({
      tags: typeof tags === "function" ? await tags() : tags,
      recent: [{ type: "listing", label: "Walnut bowl", href: "/listing/one" }],
    });
    return new Promise((resolve, reject) => pending.push({ resolve, reject, signal }));
  });

  let cursor, dirty, tree, phoneTree;
  const slots = [], effects = [], guardCleanups = [];
  t.after(() => {
    for (const cleanup of guardCleanups) cleanup();
    for (const slot of slots) slot?.cleanup?.();
    Object.assign(globalThis, previous);
  });
  const changed = (slot, deps) => !slot || deps.some((dep, i) => !Object.is(dep, slot.deps[i]));
  const hooks = {
    useId: () => "search",
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useState(initial) {
      const slot = slots[cursor++] ??= { value: typeof initial === "function" ? initial() : initial };
      return [slot.value, next => {
        const value = typeof next === "function" ? next(slot.value) : next;
        if (!Object.is(value, slot.value)) dirty = true;
        slot.value = value;
      }];
    },
    useMemo(fn, deps) {
      const i = cursor++;
      if (changed(slots[i], deps)) slots[i] = { value: fn(), deps };
      return slots[i].value;
    },
    useCallback(fn, deps) { return hooks.useMemo(() => fn, deps); },
    useLayoutEffect(fn, deps) { hooks.useEffect(fn, deps); },
    useEffect(fn, deps) {
      const i = cursor++, previous = slots[i];
      if (changed(previous, deps)) effects.push(() => {
        previous?.cleanup?.();
        slots[i] = { deps, cleanup: fn() };
      });
    },
  };
  const guard = loadWithStubs("src/hooks/useUnsavedChangesGuard.ts", {
    react: {
      useRef: current => ({ current }), useCallback: fn => fn,
      useEffect(effect) { const cleanup = effect(); if (cleanup) guardCleanups.push(cleanup); },
    },
  });
  const SearchBar = loadWithStubs("src/components/SearchBar.tsx", {
    react: hooks,
    "next/navigation": { usePathname: () => pathname, useRouter: () => ({ push: url => pushed.push(url) }) },
    "@/components/SearchParamsListener": { default: "query-listener" },
    "@/hooks/useUnsavedChangesGuard": guard,
    "@/lib/listingPublicCatalogFilter": { isPublicCatalogTagCandidate },
    "@/lib/categories": { CATEGORY_LABELS, normalizeBrowseCategory },
    "@/lib/browsePriceInput": browsePriceInput,
    "@/lib/queryParams": { browsePhraseContext, normalizeSearchQueryParameter },
    "@/lib/searchAreas": areas, "@/lib/internalReturnUrl": { safeInternalPath },
    "@/lib/smartSearch": smart, "@/lib/recentSearches": recent,
    "@/lib/searchSuggestionPresentation": presentation, "@/lib/searchSuggestionResults": results,
    "@/lib/searchSuggestionState": requests, "@/lib/localAccountState": { LOCAL_ACCOUNT_STATE_CLEARED_EVENT },
  }).default;
  function render() {
    let turns = 0;
    do {
      assert.ok(++turns < 15, "effects must converge");
      cursor = 0;
      dirty = false;
      tree = nodes(SearchBar({ autoFocus: mobile, onNavigate }));
      // The phone popup mounts alongside the desktop bar in Header. Give
      // both their own consecutive hook slots in the same module.
      if (phonePopup) phoneTree = nodes(SearchBar({ autoFocus: true }));
      const list = tree.find(node => node.props.role === "listbox");
      if (listbox && list?.props.ref) list.props.ref.current = listbox;
      while (effects.length) effects.shift()();
    } while (dirty);
  }
  const input = () => tree.find(node => node.type === "input").props;
  const role = role => tree.filter(node => node.props.role === role).map(node => node.props);
  render();
  input().onFocus();
  render();
  return {
    input, role, pushed, pending, render, guard, urls,
    hoverSearch() { tree.find(node => node.props["data-search-tone"]).props.onPointerEnter(); render(); },
    phoneLabels: () => phoneTree.filter(node => node.props.role === "option").map(node => node.props["aria-label"]),
    clear() { tree.find(node => node.props["aria-label"] === "Clear search").props.onClick(); render(); },
    change(value) { input().onChange({ target: { value } }); render(); },
    key(key) { input().onKeyDown({ key, nativeEvent: {}, preventDefault() {} }); render(); },
    tick(ms) { t.mock.timers.tick(ms); render(); },
    navigate(href, { popstate = false, pathOnly = false, address = href } = {}) {
      window.location = new URL(address, "https://grainline.test");
      const previousPath = pathname;
      pathname = new URL(href, "https://grainline.test").pathname;
      if (popstate) window.dispatchEvent(new Event("popstate"));
      // The listener's effect receives the callback from the incoming render.
      if (pathOnly || pathname !== previousPath) render();
      if (pathOnly) return;
      tree.find(node => node.type === "query-listener").props.onChange(window.location.searchParams.toString());
      render();
    },
    async answer(data) {
      const request = pending.shift();
      if (data instanceof Error) request.reject(data);
      else request.resolve(Response.json(data));
      await new Promise(resolve => setImmediate(resolve));
      render();
    },
  };
}

for (const mobile of [false, true]) {
  test("route-bound header keeps inbox terms out while Browse is pending on " + (mobile ? "phone" : "desktop"), t => {
    const f = fixture(t, { mobile, pathname: "/messages" });
    f.navigate("/messages?q=inbox+words");
    assert.equal(f.input().value, "");
    // usePathname sees the new page before the query listener's passive effect.
    const target = "/browse?q=walnut+desk&max=50&type=IN_STOCK";
    f.navigate(target, { pathOnly: true, address: "/messages?q=inbox+words" });
    assert.equal(f.input().value, "");
    if (mobile) f.role("search")[0].onSubmit({ preventDefault() {} });
    else f.key("Enter");
    assert.deepEqual(f.pushed, [], "An unresolved Browse address keeps its filters");
    f.navigate(target);
    assert.equal(f.input().value, "walnut desk");
    f.key("Enter");
    assert.deepEqual(f.pushed, []);
    assert.deepEqual(recent.loadRecentSearches(), []);
  });
}

for (const mobile of [false, true]) {
  test("route-bound header Clear preserves filters before the query listener reports on " + (mobile ? "phone" : "desktop"), t => {
    const f = fixture(t, { mobile, pathname: "/messages" });
    f.navigate("/messages?q=inbox+words");
    const target = "/browse?q=walnut+desk&max=50&type=IN_STOCK&page=3";
    f.navigate(target, { pathOnly: true });
    f.change("oak");
    f.clear();
    f.navigate(target);
    assert.equal(f.input().value, "");
    assert.deepEqual(f.pushed, ["/browse?max=50&type=IN_STOCK"]);
    f.navigate(f.pushed[0]);
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?max=50&type=IN_STOCK"]);
    assert.deepEqual(recent.loadRecentSearches(), []);
  });
}

test("route-bound header cannot replay pending inbox text as a marketplace search", t => {
  const f = fixture(t, { pathname: "/messages" });
  f.navigate("/messages?q=inbox+words");
  f.navigate("/browse", { pathOnly: true });
  f.key("Enter");
  assert.ok(f.pushed.every(href => !new URL(href, "https://browse.invalid").searchParams.has("q")), f.pushed.join(","));
  assert.deepEqual(recent.loadRecentSearches(), []);
});

test("route-bound header still accepts an intentional edit before the new query arrives", t => {
  const f = fixture(t, { pathname: "/messages" });
  f.navigate("/messages?q=inbox+words");
  f.navigate("/browse?q=desk&max=50", { pathOnly: true });
  f.change("lamp");
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=lamp"]);
});

for (const mobile of [false, true]) {
  test("route-bound header keeps a newer edit for the arrival it belongs to on " + (mobile ? "phone" : "desktop"), t => {
    const f = fixture(t, { mobile, pathname: "/messages" });
    f.navigate("/messages?q=inbox+words");
    const target = "/browse?q=walnut+desk&max=50&type=IN_STOCK";
    f.navigate(target, { pathOnly: true });
    f.change("oak bowl under $24 in stock");
    f.navigate(target);
    assert.equal(f.input().value, "oak bowl under $24 in stock");
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?max=24&type=IN_STOCK&q=oak+bowl"]);
    f.navigate("/browse?q=bench");
    assert.equal(f.input().value, "bench");
  });
}

for (const address of ["/browse?type=IN_STOCK&max=50", "/browse?q=desk&max=50"]) {
  test("route-bound header preserves an intentional fresh search while receiving " + address, t => {
    const f = fixture(t, { pathname: "/messages" });
    f.navigate(address, { pathOnly: true });
    f.change("desk");
    f.navigate(address);
    assert.equal(f.input().value, "desk");
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?q=desk"]);
  });
}

for (const popstate of [true, false]) {
  test("route-bound header lets " + (popstate ? "history" : "another destination") + " replace a transient edit", t => {
    const f = fixture(t, { pathname: "/messages" });
    f.navigate("/messages?q=inbox+words");
    const target = "/browse?q=walnut+desk&max=50";
    // First the route renders. Only the history event supplies the new address.
    f.navigate(target, { pathOnly: true, address: "/messages?q=inbox+words" });
    f.change("lamp");
    f.navigate(popstate ? target : "/browse?q=bench", { popstate });
    assert.equal(f.input().value, popstate ? "walnut desk" : "bench");
  });
}

test("route-bound header keeps edits at the same URL and restores different Back and Forward destinations", t => {
  const f = fixture(t, { pathname: "/messages" });
  f.navigate("/messages?q=inbox+words");
  const target = "/browse?q=walnut+desk&max=50";
  f.navigate(target, { pathOnly: true });
  assert.equal(f.input().value, "walnut desk");
  f.change("lamp");
  f.navigate(target, { popstate: true });
  assert.equal(f.input().value, "lamp");
  f.navigate("/browse?q=birch&max=75", { popstate: true });
  assert.equal(f.input().value, "birch");
  f.navigate(target, { popstate: true });
  assert.equal(f.input().value, "walnut desk");
});

test("route-bound header accepts identical query strings from different pages", t => {
  const f = fixture(t, { pathname: "/messages" });
  f.navigate("/messages?q=oak");
  f.navigate("/browse?q=oak", { pathOnly: true, address: "/messages?q=oak" });
  assert.equal(f.input().value, "");
  f.navigate("/browse?q=oak");
  assert.equal(f.input().value, "oak");
  f.navigate("/messages", { pathOnly: true });
  assert.equal(f.input().value, "");
});

const matches = { items: [{ type: "search", label: "desk", href: "/browse?q=desk" }] };
for (const action of ["enter", "submit", "smart", "pointer"]) {
  test(`header search respects a pending Workshop draft before ${action}`, t => {
    const pathname = "/dashboard/blog/new";
    const f = fixture(t, { pathname });
    window.location = new URL(pathname, "https://grainline.test");
    window.history = { state: null, pushState(state) { this.state = state; } };
    let dirty = true, allow = false, prompts = 0;
    window.confirm = () => { prompts++; return allow; };
    f.guard.useUnsavedChangesGuard({
      message: "Discard this draft?", isDirty: () => dirty, onDiscard: () => { dirty = false; },
    }).armHistoryGuard();
    f.change(term);
    if (action === "smart") { f.key("ArrowDown"); f.key("ArrowDown"); }
    const go = () => {
      if (action === "submit") f.role("search")[0].onSubmit({ preventDefault() {} });
      else if (action === "pointer") f.role("option")[0].children.props.onMouseDown({ preventDefault() {} });
      else f.key("Enter");
    };
    go();
    assert.deepEqual(f.pushed, []);
    assert.equal(prompts, 1);
    assert.equal(dirty, true);
    assert.deepEqual(recent.loadRecentSearches(), []);
    allow = true;
    go();
    assert.equal(prompts, 2);
    assert.equal(dirty, true, "an attempted navigation does not clear edits on a page that stays mounted");
    assert.deepEqual(f.pushed, [action === "smart" ? filtered : action === "pointer" ? plain : direct]);
  });
}

for (const [action, expected] of [
  ["enter", "/browse?max=50&type=IN_STOCK"],
  ["smart", "/browse?max=50&type=IN_STOCK"],
  ["literal", "/browse?q=under%2050%20in%20stock"],
  ["same query", "/browse?q=walnut"],
]) {
  test(`phone search dismisses after ${action} even without a new query`, t => {
    let dismissals = 0;
    const f = fixture(t, { mobile: true, search: "?q=walnut", onNavigate: () => dismissals++ });
    if (action !== "same query") f.change("under 50 in stock");
    if (action === "smart") f.key("ArrowUp");
    if (action === "literal") f.key("ArrowDown");
    f.key("Enter");
    assert.deepEqual(f.pushed, [expected]);
    assert.equal(dismissals, 1);
  });
}

for (const action of ["pointer", "keyboard", "native button click"]) {
  test(`phone search dismisses only after an accepted category choice by ${action}`, async t => {
    let allowed = false, dismissals = 0, prompts = 0;
    const f = fixture(t, { mobile: true, onNavigate: () => dismissals++ });
    window.history = { state: null };
    window.confirm = () => { prompts++; return allowed; };
    f.guard.useUnsavedChangesGuard({ isDirty: () => true, message: "Discard this draft?" });
    f.change("furn");
    f.tick(150);
    await f.answer({ categories: [{ value: "FURNITURE", label: "Furniture" }] });
    if (action === "keyboard") f.key("ArrowUp");
    const choose = () => {
      if (action === "keyboard") return f.key("Enter");
      const button = f.role("option").at(-1).children;
      assert.equal(button.type, "button");
      assert.equal(button.props.type, "button");
      if (action === "pointer") {
        const down = new Event("mousedown", { cancelable: true });
        button.props.onMouseDown(down);
        assert.equal(down.defaultPrevented, true);
        f.render();
      }
      // Enter or Space on a focused button, and synthetic activation, can
      // produce a click with no preceding mousedown. Model that click once.
      f.role("option").at(-1).children.props.onClick?.({ detail: action === "pointer" ? 1 : 0 });
    };
    choose();
    assert.equal(prompts, 1);
    assert.deepEqual(f.pushed, []);
    assert.equal(dismissals, 0);
    assert.equal(f.input().value, "furn");
    assert.equal(f.input()["aria-expanded"], true);
    allowed = true;
    choose();
    assert.equal(prompts, 2);
    assert.deepEqual(f.pushed, ["/browse?category=FURNITURE"]);
    assert.equal(dismissals, 1);
  });
}

test("Clear keeps phone search open when the remaining URL is a category", t => {
  let dismissals = 0;
  const f = fixture(t, {
    mobile: true, search: "?q=walnut&category=KITCHEN", onNavigate: () => dismissals++,
  });
  f.clear();
  assert.deepEqual(f.pushed, ["/browse?category=KITCHEN"]);
  assert.equal(dismissals, 0);
  assert.equal(f.input().value, "");
  assert.equal(f.input()["aria-expanded"], true);
});

test("a later refusal leaves every draft protected", t => {
  const f = fixture(t, { pathname: "/dashboard/blog/new" });
  window.history = { state: null };
  const discarded = [], prompts = [];
  window.confirm = message => { prompts.push(message); return message === "First"; };
  for (const message of ["First", "Second"]) {
    f.guard.useUnsavedChangesGuard({
      message, isDirty: () => true, onDiscard: () => discarded.push(message),
    });
  }
  f.change(term);
  f.key("Enter");
  assert.deepEqual(prompts, ["First", "Second"]);
  assert.deepEqual(f.pushed, []);
  assert.deepEqual(discarded, []);
});

for (const [outcome, reply] of Object.entries({ matches, empty: {}, partial: { partial: true }, failed: new Error("offline") })) {
  for (const [row, href] of [plain, filtered].entries()) {
    test(`late suggestions (${outcome}) keep the chosen ${row ? "Smart" : "literal"} search`, async t => {
      const f = fixture(t);
      f.change(term);
      f.tick(150);
      f.key("ArrowDown");
      if (row) f.key("ArrowDown");
      const selected = f.role("option")[row].id;
      assert.equal(f.input()["aria-activedescendant"], selected);
      await f.answer(reply);
      assert.equal(f.input()["aria-activedescendant"], selected);
      assert.equal(f.role("option")[row]["aria-selected"], true);
      f.key("Enter");
      assert.deepEqual(f.pushed, [href]);
    });
  }
}

test("a delayed Browse submission keeps newer typing, selection and suggestions", async t => {
  const f = fixture(t);
  f.change("oak tray");
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=oak%20tray"]);
  f.change(term);
  f.key("ArrowUp");
  f.tick(150);
  f.navigate(f.pushed[0]);
  assert.equal(f.input().value, term);
  assert.equal(f.input()["aria-expanded"], true);
  assert.equal(f.pending[0].signal.aborted, false);
  await f.answer(matches);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=oak%20tray", filtered]);
  f.navigate(filtered);
  assert.equal(f.input().value, "walnut desk");
  assert.equal(f.input()["aria-expanded"], false);
});

test("typing while Clear removes q survives the category-only URL", t => {
  const f = fixture(t, { mobile: true, search: "?q=oak&category=KITCHEN" });
  f.clear();
  f.change("walnut");
  f.navigate(f.pushed[0]);
  assert.equal(f.input().value, "walnut");
  assert.equal(f.input()["aria-expanded"], true);
});

test("Back to the pending URL and Forward both restore the history entry", t => {
  const f = fixture(t);
  f.navigate("/browse?q=oak");
  f.navigate("/browse?q=pine");
  f.change("oak");
  f.key("Enter");
  f.change("walnut");
  f.tick(150);
  f.navigate(f.pushed[0], { popstate: true });
  assert.equal(f.input().value, "oak");
  assert.equal(f.input()["aria-expanded"], false);
  assert.equal(f.pending[0].signal.aborted, true);
  f.navigate("/browse?q=pine", { popstate: true });
  assert.equal(f.input().value, "pine");
});

test("a different Browse destination supersedes the pending search", t => {
  const f = fixture(t);
  f.change("oak");
  f.key("Enter");
  f.change("walnut");
  f.navigate("/browse?q=oak&category=FURNITURE");
  assert.equal(f.input().value, "oak");
  assert.equal(f.input()["aria-expanded"], false);
  f.change("pine");
  f.navigate(f.pushed[0]);
  assert.equal(f.input().value, "oak");
});

test("a new query retires the old choice and ignores its late response", async t => {
  const f = fixture(t);
  f.change("oak");
  f.tick(150);
  f.key("ArrowDown");
  f.change(term);
  assert.equal(f.pending[0].signal.aborted, true);
  await f.answer(matches);
  assert.equal(f.input()["aria-activedescendant"], undefined);
  f.key("Enter");
  assert.deepEqual(f.pushed, [direct]);
});

test("clearing account state retires a selected suggestion and its pending request", async t => {
  const f = fixture(t);
  f.change(term);
  f.tick(150);
  f.key("ArrowDown");
  window.dispatchEvent(new Event(LOCAL_ACCOUNT_STATE_CLEARED_EVENT));
  assert.equal(f.pending[0].signal.aborted, true);
  await f.answer(matches);
  assert.equal(f.input()["aria-activedescendant"], undefined);
  assert.equal(f.role("option").length, 2);
});

test("clearing recent searches stays on the page without asking to discard a draft", t => {
  let dismissals = 0;
  const f = fixture(t, { history: true, pathname: "/dashboard/blog/new", onNavigate: () => dismissals++ });
  window.history = { state: null };
  let prompts = 0;
  window.confirm = () => { prompts++; return false; };
  f.guard.useUnsavedChangesGuard({ isDirty: () => true, message: "Discard this draft?" });
  f.key("ArrowDown");
  f.key("ArrowDown");
  f.key("Enter");
  assert.equal(prompts, 0);
  assert.equal(dismissals, 0);
  assert.deepEqual(recent.loadRecentSearches(), []);
  assert.deepEqual(f.pushed, []);
});

test("a Clear recent button click returns focus without reviving stale suggestions", async t => {
  const f = fixture(t, { history: true });
  f.change("desk");
  f.tick(150);
  f.change("");
  assert.equal(f.pending[0].signal.aborted, true);

  const focus = t.mock.fn(() => f.input().onFocus());
  f.input().ref.current = { focus };
  f.role("option")[1].children.props.onClick({ detail: 0 });
  f.render();
  assert.equal(focus.mock.callCount(), 1);
  assert.deepEqual(focus.mock.calls[0].arguments, [{ preventScroll: true }]);

  await f.answer(matches);
  assert.deepEqual(recent.loadRecentSearches(), []);
  assert.equal(f.input()["aria-expanded"], true);
  assert.deepEqual(f.role("option").map(row => row["aria-label"]), ["Search for wood"]);
  assert.deepEqual(f.pushed, []);
});

test("Enter and a button click during the Escape fade cannot activate Clear recent searches", t => {
  const f = fixture(t, { history: true });
  f.key("ArrowDown");
  f.key("ArrowDown");
  assert.equal(f.role("option")[1]["aria-selected"], true);
  f.key("Escape");
  assert.equal(f.input()["aria-expanded"], false);
  f.role("option")[1].children.props.onClick?.({ detail: 0 });
  f.key("Enter");
  assert.deepEqual(recent.loadRecentSearches().map(entry => entry.term), ["old search"]);
});

test("Escape drops the active row immediately and Enter uses the unhighlighted search", t => {
  const f = fixture(t);
  f.change(term);
  f.key("ArrowDown");
  f.key("ArrowDown");
  f.key("Escape");
  assert.equal(f.input()["aria-activedescendant"], undefined);
  f.key("Enter");
  assert.deepEqual(f.pushed, [direct]);
});

for (const delay of [0, 140]) {
  for (const [arrow, href] of [["ArrowDown", plain], ["ArrowUp", filtered]]) {
    test(`${arrow} reopens the same typed choice ${delay}ms after Escape`, t => {
      const f = fixture(t);
      f.change(term);
      f.key("ArrowDown");
      f.key("Escape");
      f.tick(delay);
      f.key(arrow);
      f.tick(140);
      assert.equal(f.input()["aria-expanded"], true);
      assert.ok(f.input()["aria-activedescendant"]);
      f.key("Enter");
      assert.deepEqual(f.pushed, [href]);
    });
  }

  test(`reopening recent searches after ${delay}ms never selects stale history`, t => {
    const f = fixture(t, { history: true });
    f.key("Escape");
    f.tick(delay);
    f.key("ArrowDown");
    assert.equal(f.input()["aria-expanded"], true);
    assert.equal(f.input()["aria-activedescendant"], undefined);
  });
}

test("editing after dismissal offers both local actions before any response", async t => {
  const f = fixture(t);
  f.change("oak");
  f.key("Escape");
  f.tick(140);
  f.change(term);
  assert.equal(f.input()["aria-expanded"], true);
  assert.equal(f.role("option").length, 2);
  f.key("ArrowDown");
  f.key("ArrowDown");
  f.tick(150);
  await f.answer(new Error("offline"));
  f.key("Enter");
  assert.deepEqual(f.pushed, [filtered]);
});

test("typed actions stay ahead of loading feedback on mobile", async t => {
  const f = fixture(t, { mobile: true });
  assert.equal(f.role("status")[0].children, "Loading search suggestions");
  assert.equal(f.role("option").length, 0);
  f.change(term);
  f.tick(150);
  const ids = f.role("option").map(option => option.id);
  assert.equal(ids.length, 2);
  const menu = f.role("listbox")[0];
  assert.equal(menu["aria-busy"], true);
  assert.equal(nodes(menu.children).find(node => node.type === "li").props.id, ids[0]);
  assert.deepEqual(f.role("status").map(status => status.children), ["Finding matches…"]);
  await f.answer(matches);
  assert.deepEqual(f.role("option").slice(0, 2).map(option => option.id), ids);
  assert.equal(f.role("option").length, 3);
  assert.equal(f.role("status").length, 0);
});

for (const [text, target] of [
  ["walnut desk not in stock", "/browse?q=walnut%20desk%20not%20in%20stock"],
  ["lamp under 75 dollars", "/browse?max=75&q=lamp"],
  ["cutting board under $50 each", "/browse?max=50&q=cutting+board"],
  ["lamp under $50", "/browse?max=50&q=lamp"],
  ["Under 200 bucks", "/browse?max=200"],
  ["table under 200 bucks", "/browse?max=200&q=table"],
  ["under 200 dollars walnut table", "/browse?max=200&q=walnut+table"],
  ["No knots walnut table under $400", "/browse?max=400&q=No+knots+walnut+table"],
  ["table or desk under $500 in stock", "/browse?max=500&type=IN_STOCK&q=table+or+desk"],
  ["table or desk $500 or less", "/browse?max=500&q=table+or+desk"],
  ["No knots walnut table under $400 in stock", "/browse?max=400&type=IN_STOCK&q=No+knots+walnut+table"],
  ["table or desk under $500", "/browse?max=500&q=table+or+desk"],
  ["under $900 free shipping", "/browse?max=900&q=free+shipping"],
  ["lamp made to order", "/browse?type=MADE_TO_ORDER&q=lamp"],
]) {
  test("Enter and recent search agree for " + text, t => {
    const f = fixture(t);
    f.change(text);
    f.key("Enter");
    assert.deepEqual(f.pushed, [target]);
    assert.deepEqual(recent.loadRecentSearches()[0], { term: text, href: target });
  });
}

const austin = { slug: "austin-tx", name: "Austin", state: "TX", lat: 0.12, lng: -0.24 };
const makerItems = results.buildSearchSuggestionItems({
  listingTitles: Array.from({ length: 4 }, (_, i) => ({ id: "sign" + i, title: "Oak Hollow sign " + i })),
  tags: [], makers: [{ id: "signs", displayName: "East Oak Hollow" }, { id: "oak", displayName: "Oak Hollow" }],
  fuzzyListingTitles: [{ id: "red", title: "Oak Hollowed" }, { id: "blue", title: "Oak Hollowing" }],
});
const menu = f => f.role("option").map(row => row.children.props.children.props.option);
test("W is local and Wal keeps the chosen phrase when a maker and duplicate tags arrive", async t => {
  const tags = ["bowl", "walnut-bowl", "wall-clock", "walnut-bowls", "wood-box", "w-⓿"];
  const f = fixture(t, { tags, history: true });
  await new Promise(resolve => setImmediate(resolve));
  f.render();
  assert.equal(menu(f)[0].label, "old search");
  assert.ok(!menu(f).some(o => o.kind === "item"));
  f.change("W"); f.tick(200);
  assert.deepEqual(f.urls, ["/api/search/popular-tags?scope=header"]);
  assert.deepEqual(menu(f).map(o => o.label), ["W", "walnut bowl", "wall clock", "wood box"]);
  f.change("Wal"); f.tick(150);
  assert.equal(f.urls.at(-1), "/api/search/suggestions?q=Wal&scope=header");
  assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut bowl", "wall clock"]);
  f.key("ArrowDown"); f.key("ArrowDown");
  await f.answer({ items: [
    { type: "tag", label: "Walnut bowls", href: "/tag/walnut-bowls" },
    { type: "maker", label: "Wal", href: "/seller/wal" },
    { type: "listing", label: "Walnut bowl", href: "/listing/one" },
  ] });
  assert.equal(menu(f).filter(o => /^walnut bowl/i.test(o.label)).length, 1);
  assert.ok(menu(f).some(o => o.item?.type === "maker"));
  const chosen = f.role("option").find(o => o["aria-selected"]);
  assert.equal(chosen["aria-label"], "Search for walnut bowl");
  assert.equal(f.input()["aria-activedescendant"], chosen.id);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=walnut%20bowl"]);
});

for (const labels of [
  ["walnut trays", "wall clock"],
  ["walnut bowl", "wall clock", "walking stick", "walnut box"],
]) {
  test("a selected page phrase survives late " + (labels.length === 2 ? "pluralization" : "crowding"), async t => {
    const f = fixture(t, { tags: [], pagePhrases: "walnut tray" });
    f.change("Wal"); f.tick(150);
    f.key("ArrowDown"); f.key("ArrowDown");
    assert.equal(f.role("option")[1]["aria-selected"], true);
    await f.answer({ items: labels.map(label => ({ type: "tag", label, href: "/tag/" + label.replace(" ", "-") })) });
    assert.equal(f.role("option").find(o => o["aria-selected"])?.["aria-label"], "Search for walnut tray");
    assert.equal(menu(f).filter(o => /^walnut tray/i.test(o.label)).length, 1);
    assert.ok(menu(f).length <= 5);
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?q=walnut%20tray"]);
  });
}

test("a sparse page supplies visible phrases only, with literal phone Enter and no static completions", async t => {
  const f = fixture(t, { mobile: true, tags: [], pagePhrases: "walnut tray|walnut trays|wall shelf" });
  await new Promise(resolve => setImmediate(resolve));
  f.render();
  f.change("F");
  assert.deepEqual(menu(f).map(o => o.label), ["F"]);
  f.change("W");
  assert.deepEqual(menu(f).map(o => o.label), ["W", "walnut tray", "wall shelf"]);
  f.change("Wal"); f.tick(150);
  await f.answer({});
  assert.equal(menu(f)[0].section, "Search");
  assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut tray", "wall shelf"]);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=Wal"]);
});

test("the header limits empty recommendations but completes against the larger catalog", async t => {
  const tags = [...Array.from({ length: 15 }, (_, i) => "oak-" + i), "walnut-bowl"];
  const f = fixture(t, { tags });
  await new Promise(resolve => setImmediate(resolve));
  f.render();
  assert.equal(menu(f).length, 8);
  f.change("W");
  assert.deepEqual(menu(f).map(o => o.label), ["W", "walnut bowl"]);
});

test("a legacy reply offers an accessible phrase and drops plain and detailed pieces", async t => {
  const f = fixture(t);
  await new Promise(resolve => setImmediate(resolve));
  f.render();
  function checkName(index, expected) {
    assert.ok(index >= 0);
    const row = f.role("option")[index];
    assert.equal(row["aria-label"], expected);
    assert.equal(row.children.props["aria-label"], expected);
  }
  const recommended = menu(f).findIndex(o => o.kind === "tag" && o.label === "wood");
  checkName(recommended, "Search for wood");

  f.change("walnut"); f.tick(150);
  await f.answer({ items: results.buildSearchSuggestionItems({
    listingTitles: [
      { id: "plain", title: "walnut bowl" },
      { id: "rich", title: "walnut bowl", detail: { priceCents: 4500, currency: "USD", makerName: "Oak" } },
    ],
    tags: ["walnut-bowl"], makers: [], fuzzyListingTitles: [],
  }) });
  const options = menu(f);
  assert.deepEqual(options.map(o => o.label), ["walnut", "walnut bowl"]);
  checkName(1, "Search for walnut bowl");
  assert.ok(!options.some(o => o.item?.type === "listing" || o.item?.detail));
});

for (const mobile of [false, true]) {
  test("exact maker is easy to select despite six legacy pieces on " + (mobile ? "phone" : "desktop"), async t => {
    let closed = 0;
    const f = fixture(t, { mobile, onNavigate: () => closed++ });
    f.change("oak  HOLLOW");
    f.tick(150);
    await f.answer({ items: makerItems });
    const options = menu(f);
    assert.equal(options[0].kind, "query");
    assert.equal(options[1].item.href, "/seller/oak--oak-hollow");
    assert.equal(options[2].item.href, "/seller/signs--east-oak-hollow");
    assert.equal(options.filter(o => o.item?.type === "maker").length, 2);
    assert.equal(options.length, 3);
    assert.equal(f.role("option")[1]["aria-label"], "View maker Oak Hollow");
    if (mobile) f.role("option")[1].children.props.onMouseDown({ preventDefault() {} });
    else { f.key("ArrowDown"); f.key("ArrowDown"); f.key("Enter"); }
    assert.deepEqual(f.pushed, ["/seller/oak--oak-hollow"]);
    assert.equal(closed, 1);
  });
}
test("plain Enter still browses products for an exact maker", async t => {
  const f = fixture(t);
  f.change("Oak Hollow"); f.tick(150); await f.answer({ items: makerItems });
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=Oak%20Hollow"]);
});
test("a typed area and price remain explicit choices ahead of a similar maker", async t => {
  const f = fixture(t, { mobile: true });
  f.change("Oak Hollow under $50 in Austin"); f.tick(150);
  await f.answer({ items: makerItems, areas: [austin] });
  const options = menu(f);
  assert.deepEqual(options.slice(0, 3).map(o => o.kind), ["query", "smart", "area"]);
  assert.equal(options[3].item.type, "maker");
  f.role("option")[2].children.props.onMouseDown({ preventDefault() {} });
  const target = new URL(f.pushed[0], "https://example.test");
  assert.equal(target.pathname, "/browse");
  assert.deepEqual(Object.fromEntries(target.searchParams), {
    q: "Oak Hollow", max: "50", area: austin.slug, lat: "0.12", lng: "-0.24", radius: "50",
  });
});

for (const [text, target] of [
  ["lamp under 75 dollars", "/browse?max=75&q=lamp"],
  ["cutting board under $50 each", "/browse?category=KITCHEN&max=50&q=cutting+board"],
  ["table under 200 bucks", "/browse?category=FURNITURE&max=200&q=table"],
]) {
  test("Smart row keeps the price unit out of the product: " + text, t => {
    const f = fixture(t, { mobile: true });
    f.change(text);
    f.role("option")[1].children.props.onMouseDown({ preventDefault() {} });
    assert.deepEqual(f.pushed, [target]);
  });
}

const rangeTerm = "walnut bowl $19.01–$25.90 in stock";
for (const action of ["Enter", "Smart row", "literal row", "city row"]) {
  test("explicit price range via " + action, async t => {
    const f = fixture(t, { mobile: action !== "Enter", search: "?q=old&min=4&max=44&tag=ash&page=2" });
    const input = action === "city row" ? rangeTerm + " in Austin" : rangeTerm;
    f.change(input);
    if (action === "city row") {
      f.tick(150);
      await f.answer({ areas: [austin] });
    }
    if (action === "Enter") f.key("Enter");
    else {
      const index = action === "literal row" ? 0 : action === "Smart row" ? 1 : -1;
      f.role("option").at(index).children.props.onMouseDown({ preventDefault() {} });
    }
    const bounds = { q: "walnut bowl", min: "19.01", max: "25.90", type: "IN_STOCK" };
    const expected = action === "literal row" ? { q: input }
      : action === "Smart row" ? { ...bounds, category: "KITCHEN" }
      : action === "city row" ? { ...bounds, lat: "0.12", lng: "-0.24", radius: "50", area: austin.slug }
      : bounds;
    assert.equal(f.pushed.length, 1);
    assert.deepEqual(Object.fromEntries(new URL(f.pushed[0], "https://example.test").searchParams), expected);
    assert.deepEqual(recent.loadRecentSearches(), action === "city row" ? [] : [{ term: input, href: f.pushed[0] }]);
  });
}

test("an explicit minimum only replays as part of a range, never with inherited filters", () => {
  const stored = href => recent.loadRecentSearches({ getItem: () => JSON.stringify([{ term: "bowl", href }]) })[0].href;
  const range = "/browse?q=bowl&min=25&max=50";
  assert.equal(stored(range), range);
  for (const url of ["/browse?min=25", range + "&min=25", range + "&page=3", range + "&lat=12"]) {
    assert.equal(stored(url), null);
  }
});

const areaTerm = "walnut bowl under $49.95 in stock in Austin";
for (const mobile of [false, true]) {
  test("explicit city starts fresh and keeps typed constraints " + (mobile ? "phone" : "desktop"), async t => {
    let dismissals = 0;
    const f = fixture(t, {
      mobile, search: "?q=old&category=TOYS&min=3&tag=old&lat=1&lng=2&radius=10&page=3",
      onNavigate: () => dismissals++,
    });
    f.change(areaTerm);
    f.tick(150);
    await f.answer({ areas: [austin] });
    const options = f.role("option");
    assert.equal(options.length, 3);
    if (mobile) options[2].children.props.onMouseDown({ preventDefault() {} });
    else {
      f.key("ArrowUp");
      assert.equal(f.input()["aria-activedescendant"], options[2].id);
      f.key("Enter");
    }
    assert.equal(dismissals, 1);
    assert.equal(f.pushed.length, 1);
    const destination = new URL(f.pushed[0], "https://grainline.test");
    assert.equal(destination.pathname, "/browse");
    assert.deepEqual(Object.fromEntries(destination.searchParams), {
      q: "walnut bowl", max: "49.95", type: "IN_STOCK", lat: "0.12", lng: "-0.24",
      radius: "50", area: austin.slug,
    });
    assert.deepEqual(recent.loadRecentSearches(), []);
  });
}
for (const literal of [false, true]) {
  test("city suggestion leaves " + (literal ? "the literal row" : "ordinary Enter") + " intact", async t => {
    const f = fixture(t);
    const input = literal ? areaTerm : "coat rack in Austin";
    f.change(input);
    f.tick(150);
    if (literal) f.key("ArrowDown");
    await f.answer({ areas: [austin] });
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?q=" + encodeURIComponent(input)]);
  });
}
test("a city cannot override a declined draft or survive new typing", async t => {
  const f = fixture(t, { pathname: "/dashboard/blog/new" });
  window.history = { state: null };
  let prompts = 0;
  window.confirm = () => { prompts++; return false; };
  f.guard.useUnsavedChangesGuard({ isDirty: () => true, message: "Discard?" });
  f.change(areaTerm);
  f.tick(150);
  await f.answer({ areas: [austin] });
  assert.equal(f.role("option").length, 3);
  f.key("ArrowUp");
  f.key("Enter");
  assert.equal(prompts, 1);
  assert.deepEqual(f.pushed, []);
  assert.deepEqual(recent.loadRecentSearches(), []);
  f.change("stool");
  assert.equal(f.role("option").length, 1);
  f.tick(150);
  await f.answer({ areas: [austin] });
  assert.equal(f.role("option").length, 1);
});

for (const [name, text] of [
  ["one code point", "🪵"],
  ["longer than the suggestion limit", "a".repeat(80) + " + oak"],
  ["expanded by normalization", "a".repeat(78) + "ﬃ"],
  ["at the Browse limit", "x".repeat(200)],
]) {
  test("literal search stays usable without a prefix lookup for input " + name, t => {
    const f = fixture(t);
    f.change(text);
    f.tick(150);
    assert.equal(f.pending.length, 0);
    assert.ok(!f.role("listbox")[0]["aria-busy"]);
    f.key("Escape");
    f.tick(200);
    f.key("ArrowDown");
    f.tick(150);
    assert.equal(f.pending.length, 0);
    assert.ok(!f.role("listbox")[0]["aria-busy"]);
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?q=" + encodeURIComponent(text)]);
  });
}

test("a longer search cancels the old reply and can return to the Austin limit", async t => {
  const f = fixture(t, { mobile: true });
  const term = "a".repeat(80 - areaTerm.length) + areaTerm;
  f.change(term);
  f.tick(150);
  assert.equal(f.pending.length, 1);
  f.change(term + " style");
  f.tick(150);
  assert.equal(f.pending[0].signal.aborted, true);
  await f.answer({ areas: [austin], ...matches });
  assert.equal(f.pending.length, 0);
  assert.equal(f.role("option").length, 2);
  f.change(term);
  f.tick(150);
  await f.answer({ areas: [austin] });
  assert.equal(f.role("option").length, 3);
  f.key("ArrowUp");
  f.key("Enter");
  const params = new URL(f.pushed[0], "https://grainline.test").searchParams;
  assert.equal(params.get("area"), austin.slug);
  assert.equal(params.get("max"), "49.95");
  assert.equal(params.get("type"), "IN_STOCK");
});

test("area choice ignores the stale cheap query and keeps the current stock and price", async t => {
  const f = fixture(t);
  f.change("table or desk under $25 in stock in Austin");
  f.tick(150);
  f.change("table or desk under $500 in stock in Austin");
  f.tick(150);
  await f.answer({ areas: [austin] });
  assert.equal(menu(f).some(option => option.kind === "area"), false);
  await f.answer({ areas: [austin] });
  assert.equal(menu(f).at(-1).kind, "area");
  f.key("ArrowUp");
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?max=500&type=IN_STOCK&q=table+or+desk&lat=0.12&lng=-0.24&radius=50&area=austin-tx"]);
  assert.deepEqual(recent.loadRecentSearches(), []);
});

for (const action of ["ordinary Enter", "explicit area", "literal row"]) {
  test("alternative range via " + action, async t => {
    const f = fixture(t);
    const term = "table or desk $50 to $500";
    const input = action === "explicit area" ? term + " in Austin" : term;
    f.change(input);
    if (action === "explicit area") {
      f.tick(150);
      await f.answer({ areas: [austin] });
      f.key("ArrowUp");
    }
    if (action === "literal row") f.key("ArrowDown");
    f.key("Enter");
    const bounds = { q: "table or desk", min: "50", max: "500" };
    const expected = action === "literal row" ? { q: input }
      : action === "explicit area" ? { ...bounds, lat: "0.12", lng: "-0.24", radius: "50", area: austin.slug }
      : bounds;
    assert.deepEqual(Object.fromEntries(new URL(f.pushed[0], "https://example.test").searchParams), expected);
  });
}

for (const action of ["plain", "literal", "hover", "click"]) {
  test("a newly mounted row under a resting pointer preserves intent: " + action, async t => {
    const f = fixture(t);
    f.change(term);
    f.tick(150);
    if (action === "literal") f.key("ArrowDown");
    const href = "/seller/wood--walnut-desk";
    await f.answer({ items: [{ type: "maker", label: "Walnut desk", href }] });
    const button = f.role("option").at(-1).children.props;
    // A result mounting below a stationary pointer generates enter without move.
    button.onMouseEnter?.({});
    f.render();
    if (action === "hover") {
      button.onMouseMove?.({});
      f.render();
    }
    if (action === "click") button.onMouseDown({ preventDefault() {} });
    else f.key("Enter");
    assert.deepEqual(f.pushed, [action === "plain" ? direct : action === "literal" ? plain : href]);
  });
}

for (const action of ["Enter", "literal", "Smart", "in Austin", "near Austin"]) {
  test("ready to ship with a price and a city via " + action, async t => {
    const f = fixture(t, { mobile: action !== "Enter" });
    const suffix = action === "near Austin" || action === "Smart" ? "near Austin" : "in Austin";
    const input = "walnut table under $500 ready to ship " + suffix;
    f.change(input);
    if (action === "Enter") f.key("Enter");
    else {
      f.tick(150);
      await f.answer({ areas: [austin] });
      const options = f.role("option");
      if (action === suffix) assert.equal(options.length, suffix === "in Austin" ? 2 : 3);
      const index = action === "literal" ? 0 : action === "Smart" ? 1 : options.length - 1;
      options[index].children.props.onMouseDown({ preventDefault() {} });
    }
    const typed = { max: "500", type: "IN_STOCK", q: "walnut table " + suffix };
    const expected = action === "Enter" || action === "literal" ? { q: input }
      : action === "Smart" ? { ...typed, category: "FURNITURE" }
      : { ...typed, q: "walnut table", lat: "0.12", lng: "-0.24", radius: "50", area: austin.slug };
    assert.equal(f.pushed.length, 1);
    assert.deepEqual(Object.fromEntries(new URL(f.pushed[0], "https://example.test").searchParams), expected);
  });
}

for (const action of ["Enter", "literal", "area"]) {
  test("city with a hyphenated stock filter via " + action, async t => {
    const f = fixture(t, { mobile: action === "area" });
    const input = "oak cuttingboard under $500 in-stock in Austin";
    f.change(input); f.tick(150);
    await f.answer({ areas: [austin] });
    if (action === "Enter") f.key("Enter");
    else {
      const index = menu(f).findIndex(row => row.kind === (action === "literal" ? "query" : "area"));
      assert.ok(index >= 0, action);
      f.role("option")[index].children.props.onMouseDown({ preventDefault() {} });
    }
    const filters = { max: "500", type: "IN_STOCK" };
    const expected = action === "literal" ? { q: input }
      : action === "Enter" ? { ...filters, q: "oak cuttingboard in Austin" }
      : { ...filters, q: "oak cuttingboard", lat: "0.12", lng: "-0.24", radius: "50", area: austin.slug };
    assert.equal(f.pushed.length, 1);
    assert.deepEqual(Object.fromEntries(new URL(f.pushed[0], "https://browse.invalid").searchParams), expected);
  });
}

for (const [input, label, expected] of [
  ["walnut d under $50", "walnut desk up to $50", { max: "50" }],
  ["in stock walnut under $500", "walnut desk up to $500 in stock", { max: "500", type: "IN_STOCK" }],
  ["made to order walnut", "walnut desk made to order", { type: "MADE_TO_ORDER" }],
  ["W $19.01–$25.90 in stock", "walnut desk $19.01–$25.90 in stock", { min: "19.01", max: "25.90", type: "IN_STOCK" }],
]) {
  test("completion and recent replay keep only typed filters for " + input, t => {
    const f = fixture(t, {
      pagePhrases: "walnut desk", search: "?category=ART&min=600&tag=ash&lat=1&lng=2&radius=10&page=3&ships=5",
    });
    recent.rememberRecentSearch("walnut desk", "/browse?q=walnut%20desk");
    f.change(input);
    assert.deepEqual(menu(f).map(o => o.kind), ["query", "smart", "tag"]);
    f.key("ArrowUp");
    assert.equal(f.role("option").at(-1)["aria-label"], "Search for " + label);
    f.key("Enter");
    const [href] = f.pushed;
    assert.deepEqual(Object.fromEntries(new URL(href, "https://example.test").searchParams), { q: "walnut desk", ...expected });
    assert.deepEqual(recent.loadRecentSearches(), [
      { term: label, href }, { term: "walnut desk", href: "/browse?q=walnut%20desk" },
    ]);
    f.tick(150);
    f.navigate("/browse?max=1&tag=oak");
    f.change(""); f.key("ArrowDown"); f.key("Enter");
    assert.deepEqual(f.pushed, [href, href]);
  });
}

test("phone completion honors dimensions and leaves place selection to the area row", async t => {
  const f = fixture(t, { mobile: true, tags: ["oak-48-inch", "oak-4-foot", "oak-in-austin"] });
  await new Promise(resolve => setImmediate(resolve));
  f.change("oak under $50 in Austin"); f.tick(150);
  await f.answer({ areas: [austin] });
  assert.deepEqual(menu(f).map(o => o.kind), ["query", "smart", "area"]);
  f.change("oak 4 under $50");
  assert.deepEqual(menu(f).map(o => o.kind), ["query", "smart", "tag"]);
  f.role("option")[2].children.props.onMouseDown({ preventDefault() {} });
  assert.deepEqual(f.pushed, ["/browse?max=50&q=oak+4+foot"]);
});

const capInput = "walnut desk under $50";
for (const [action, expected] of [
  ["Enter", { q: "walnut desk", max: "50" }],
  ["query", { q: capInput }],
  ["smart", { q: "walnut desk", max: "50", category: "FURNITURE" }],
  ["tag", { q: "walnut writing desk", max: "50" }],
]) {
  test("a constrained completion leaves each choice distinct: " + action, t => {
    const f = fixture(t, { pagePhrases: "walnut writing desk" });
    f.change(capInput);
    if (action === "Enter") f.key("Enter");
    else {
      const index = menu(f).findIndex(o => o.kind === action);
      assert.ok(index >= 0);
      f.role("option")[index].children.props.onMouseDown({ preventDefault() {} });
    }
    assert.deepEqual(Object.fromEntries(new URL(f.pushed[0], "https://example.test").searchParams), expected);
  });
}

test("a shorter listbox keeps its selected row visible without changing the choice", async t => {
  let resize;
  const listbox = {
    scrollTop: 120, clientHeight: 448,
    querySelector: () => ({ offsetTop: 506, offsetHeight: 62 }),
  };
  const f = fixture(t, { listbox });
  window.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(list) { assert.equal(list, listbox); }
    disconnect() { resize = undefined; }
  };
  f.change("Wal"); f.tick(150);
  await f.answer({ items: makerItems });
  f.key("End");
  const selected = f.input()["aria-activedescendant"];
  assert.ok(selected);
  listbox.clientHeight = 216;
  resize?.();
  assert.equal(listbox.scrollTop, 352);
  assert.equal(f.input()["aria-activedescendant"], selected);
  f.change("Elm");
  assert.equal(resize, undefined);
});

test("editing a search starts the new list at its first row", t => {
  const listbox = { scrollTop: 0 };
  const f = fixture(t, { listbox });
  f.change("Wal");
  listbox.scrollTop = 77;
  f.change("Elm");
  assert.equal(listbox.scrollTop, 0);
});

for (const mobile of [false, true]) {
  test("empty city suggestions keep the price and stock on Enter " + (mobile ? "phone" : "desktop"), async t => {
    const f = fixture(t, { mobile });
    f.change(areaTerm); f.tick(150);
    await f.answer({ areas: [] });
    assert.ok(!menu(f).some(option => option.kind === "area"));
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?max=49.95&type=IN_STOCK&q=walnut+bowl+in+Austin"]);
  });
}

for (const input of ["W", "Wal", "Wal under $50 in stock"]) {
  test("an earlier Browse arrival keeps the next selected catalog phrase for " + input, async t => {
    const f = fixture(t, { tags: input === "Wal" ? [] : ["walnut-bowl"], pagePhrases: "wall clock" });
    await new Promise(resolve => setImmediate(resolve));
    f.change("oak"); f.key("Enter");
    f.change(input); f.tick(150);
    if (input === "Wal") await f.answer({ items: [
      { type: "maker", label: "Wal", href: "/seller/wal" },
      { type: "tag", label: "walnut bowl", href: "/tag/walnut-bowl" },
    ] });
    const index = menu(f).findIndex(o => o.kind === "tag" && o.label.startsWith("walnut bowl"));
    assert.ok(index > 0);
    for (let i = 0; i <= index; ++i) f.key("ArrowDown");
    assert.equal(f.role("option")[index]["aria-selected"], true);
    f.navigate(f.pushed[0]);
    assert.ok(!menu(f).some(o => o.label === "wall clock"));
    const chosen = f.role("option").find(o => o["aria-selected"]);
    const activeId = f.input()["aria-activedescendant"];
    f.key("Enter");
    const filters = input.includes("$") ? { max: "50", type: "IN_STOCK" } : {};
    assert.deepEqual(Object.fromEntries(new URL(f.pushed[1], "https://example.test").searchParams),
      { q: "walnut bowl", ...filters });
    assert.ok(chosen);
    assert.equal(activeId, chosen.id);
  });
}

test("an earlier Browse arrival drops a selected phrase unique to the old page", async t => {
  const f = fixture(t, { tags: [], pagePhrases: "walnut bowl" });
  f.change("oak"); f.key("Enter");
  f.change("Wal"); f.key("ArrowUp");
  assert.equal(f.role("option").at(-1)["aria-label"], "Search for walnut bowl");
  f.navigate(f.pushed[0]);
  assert.equal(f.input()["aria-activedescendant"], undefined);
  assert.deepEqual(menu(f).map(o => o.label), ["Wal"]);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=oak", "/browse?q=Wal"]);
});

function tagClock(t) {
  let now = 10_000;
  t.mock.method(Date, "now", () => now);
  return ms => { now += ms; };
}
async function settleTags(f) {
  await new Promise(resolve => setImmediate(resolve));
  f.render();
}
function refocus(f) {
  f.key("Escape"); f.tick(150);
  f.input().onFocus(); f.render();
}

test("tag cache: ordinary focus and navigation share a request, later demand replaces old tags", async t => {
  const advance = tagClock(t);
  let reads = 0;
  const f = fixture(t, { tags: () => ++reads === 1 ? ["walnut-desk"] : ["wall-clock"] });
  await settleTags(f);
  f.navigate("/browse?category=DECOR");
  advance(3_599_999);
  refocus(f); await settleTags(f);
  assert.equal(reads, 1);
  assert.deepEqual(menu(f).map(o => o.label), ["walnut desk"]);
  advance(1);
  f.navigate("/browse");
  assert.equal(reads, 1, "no background refresh");
  refocus(f);
  assert.deepEqual(menu(f), [], "do not flash old or fallback tags");
  f.input().onFocus(); f.render();
  await settleTags(f);
  f.change("W");
  assert.deepEqual(menu(f).map(o => o.label), ["W", "wall clock"]);
  assert.equal(reads, 2);
  assert.equal(f.urls.length, 2);
});

test("tag cache: a resolved reply cannot reintroduce an expired tag on renewed focus", async t => {
  const advance = tagClock(t);
  let reads = 0;
  const f = fixture(t, { tags: () => ++reads === 1 ? ["walnut-desk"] : ["wall-clock"], pagePhrases: "walnut bowl" });
  await settleTags(f);
  f.change("Wal"); f.tick(150);
  await f.answer({ items: [{ type: "tag", label: "walnut desk", href: "/tag/walnut-desk" }] });
  advance(3_600_001);
  refocus(f); await settleTags(f);
  assert.deepEqual(menu(f).map(o => o.label), ["Wal", "wall clock", "walnut bowl"]);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=Wal"]);
});

test("tag cache: do not replace an open selection even past the deadline", async t => {
  const advance = tagClock(t);
  const f = fixture(t, { tags: ["walnut-desk"] });
  await settleTags(f);
  f.change("W");
  f.key("ArrowDown"); f.key("ArrowDown");
  advance(3_600_001);
  f.input().onFocus(); f.render();
  await settleTags(f);
  assert.equal(f.urls.length, 1);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=walnut%20desk"]);
});

test("tag cache: a page phrase chosen while refreshing keeps its filters and exact wording", async t => {
  const advance = tagClock(t);
  const delayed = Promise.withResolvers();
  let reads = 0;
  const f = fixture(t, { mobile: true, tags: () => ++reads === 1 ? ["walnut-desk"] : delayed.promise, pagePhrases: "walnut bowl" });
  await settleTags(f);
  advance(3_600_001);
  refocus(f);
  f.change("Wal under $50 in stock"); f.tick(150);
  const index = f.role("option").findIndex(row => row["aria-label"] === "Search for walnut bowl up to $50 in stock");
  assert.ok(index >= 0);
  for (let i = 0; i <= index; i++) f.key("ArrowDown");
  delayed.resolve(["walnut-bowls", "wall-clock"]);
  await settleTags(f);
  await f.answer({ items: [] });
  assert.equal(reads, 2);
  assert.equal(f.role("option").find(row => row["aria-selected"])?.["aria-label"], "Search for walnut bowl up to $50 in stock");
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?max=50&type=IN_STOCK&q=walnut+bowl"]);
});

for (const event of [LOCAL_ACCOUNT_STATE_CLEARED_EVENT, "grainline:blocks-changed"]) {
  test("tag cache: a late refresh cannot revive the old view after " + event, async t => {
    const advance = tagClock(t);
    const delayed = Promise.withResolvers();
    let reads = 0;
    const f = fixture(t, { tags: () => [["walnut-desk"], delayed.promise, ["wall-clock"]][reads++] });
    await settleTags(f);
    advance(3_600_001);
    refocus(f);
    assert.equal(reads, 2);
    window.dispatchEvent(new Event(event)); f.render();
    refocus(f);
    await settleTags(f);
    delayed.resolve(["walnut-bowl"]);
    await settleTags(f);
    assert.equal(reads, 3);
    f.change("W");
    assert.deepEqual(menu(f).map(o => o.label), ["W", "wall clock"]);
  });
}

test("tag cache: a failed renewal still allows retry and keeps page phrases usable", async t => {
  const advance = tagClock(t);
  let reads = 0;
  const f = fixture(t, { pagePhrases: "walnut bowl", tags: () => {
    if (++reads === 2) throw new Error("offline");
    return reads === 1 ? ["walnut-desk"] : ["wall-clock"];
  } });
  await settleTags(f);
  advance(3_600_001);
  refocus(f); await settleTags(f);
  f.change("Wal");
  assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut bowl"]);
  refocus(f); await settleTags(f);
  assert.equal(reads, 3);
  assert.deepEqual(menu(f).map(o => o.label), ["Wal", "wall clock", "walnut bowl"]);
});

test("tag cache: one account reset refreshes both mounted header bars with one request", async t => {
  const tags = ["walnut-desk"];
  const f = fixture(t, { phonePopup: true, tags });
  await settleTags(f);
  assert.equal(f.urls.length, 1);
  assert.deepEqual(f.phoneLabels(), ["Search for walnut desk"]);
  tags[0] = "wall-clock";
  window.dispatchEvent(new Event(LOCAL_ACCOUNT_STATE_CLEARED_EVENT));
  await settleTags(f);
  assert.deepEqual(f.urls, Array(2).fill("/api/search/popular-tags?scope=header"));
  assert.deepEqual(f.role("option").map(row => row["aria-label"]), ["Search for wall clock"]);
  assert.deepEqual(f.phoneLabels(), ["Search for wall clock"]);
});

for (const key of ["ArrowUp", "ArrowDown"]) {
  test("tag reopen: " + key + " after Back retires expired phrases without changing the restored query", async t => {
    const advance = tagClock(t);
    const tags = ["walnut-desk"];
    const f = fixture(t, { tags, pathname: "/blog" });
    await settleTags(f);
    f.key("Escape"); f.tick(150);
    advance(3_600_001);
    tags[0] = "wall-clock";
    const input = "Wal under $50 in stock";
    f.navigate("/browse?q=" + encodeURIComponent(input), { popstate: true });
    assert.equal(f.urls.length, 1);
    f.key(key);
    await settleTags(f);
    assert.equal(f.input().value, input);
    const phrases = menu(f).filter(o => o.kind === "tag").map(o => o.label);
    f.key("Enter");
    assert.deepEqual(f.pushed, [key === "ArrowDown"
      ? "/browse?q=" + encodeURIComponent(input)
      : "/browse?max=50&type=IN_STOCK&q=Wal"]);
    assert.deepEqual(phrases, ["wall clock up to $50 in stock"]);
    assert.equal(f.urls.length, 2);
  });
}

test("tag reopen: ArrowUp on an empty box obtains current recommendations", async t => {
  const advance = tagClock(t);
  const tags = ["walnut-desk"];
  const f = fixture(t, { tags });
  await settleTags(f); f.key("Escape"); f.tick(150);
  advance(3_600_001);
  tags[0] = "wall-clock";
  f.key("ArrowUp");
  await settleTags(f);
  assert.deepEqual(menu(f).map(o => o.label), ["wall clock"]);
  assert.equal(f.input()["aria-activedescendant"], undefined);
});

test("tag reopen: paste after Escape gets fresh phrases for an explicit pointer choice", async t => {
  const advance = tagClock(t);
  const tags = ["walnut-desk"];
  const f = fixture(t, { tags });
  await settleTags(f); f.key("Escape"); f.tick(150);
  advance(3_600_001);
  tags[0] = "wall-clock";
  f.change("Wal under $50 in stock");
  await settleTags(f);
  const row = f.role("option").find(o => o["aria-label"] === "Search for wall clock up to $50 in stock");
  assert.ok(row);
  row.children.props.onMouseDown({ preventDefault() {} });
  assert.deepEqual(f.pushed, ["/browse?max=50&type=IN_STOCK&q=wall+clock"]);
});

test("tag reopen: an unexpired ArrowUp still selects the final phrase", async t => {
  const f = fixture(t, { tags: ["walnut-desk"] });
  await settleTags(f);
  f.change("Wal under $50 in stock"); f.key("Escape"); f.tick(150);
  f.key("ArrowUp"); f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?max=50&type=IN_STOCK&q=walnut+desk"]);
  assert.equal(f.urls.length, 1);
});

test("tag reopen: pointer warming and focus share a request, preserving a visible title", async t => {
  const advance = tagClock(t);
  const arrival = Promise.withResolvers();
  let requests = 0;
  const f = fixture(t, { tags: () => ++requests === 1 ? ["walnut-desk"] : arrival.promise, pagePhrases: "walnut bowl" });
  await settleTags(f); f.key("Escape"); f.tick(150);
  advance(3_600_001);
  f.hoverSearch();
  f.input().onFocus(); f.render();
  f.change("W");
  const row = f.role("option").find(o => o["aria-label"] === "Search for walnut bowl");
  row.children.props.onMouseMove({}); f.render();
  arrival.resolve(["wall-clock"]); await settleTags(f);
  f.key("Enter");
  assert.equal(requests, 2);
  assert.deepEqual(f.pushed, ["/browse?q=walnut%20bowl"]);
});

test("tag reopen: a still visible page title stays a keyboard choice across expiry", async t => {
  const advance = tagClock(t);
  const tags = ["walnut-desk"];
  const f = fixture(t, { tags, pagePhrases: "walnut bowl" });
  await settleTags(f);
  f.change("Wal"); f.key("Escape"); f.tick(150);
  advance(3_600_001);
  tags[0] = "wall-clock";
  f.key("ArrowUp"); await settleTags(f);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=walnut%20bowl"]);
  assert.equal(f.urls.length, 2);
});

for (const age of [100, 3_600_001]) {
  test("tag reopen: a hidden page cannot reinstate the previous last phrase at " + age + "ms", async t => {
    const advance = tagClock(t);
    const tags = ["walnut-desk"];
    const f = fixture(t, { tags, pagePhrases: "walnut bowl" });
    await settleTags(f);
    f.change("Wal"); f.key("Escape"); f.tick(150);
    advance(age);
    tags[0] = "wall-clock";
    document.querySelectorAll = () => [
      { getClientRects: () => [], dataset: { searchPhrases: "walnut bowl" } },
      { getClientRects: () => [{}], dataset: { searchPhrases: "walnut tray" } },
    ];
    f.key("ArrowUp"); await settleTags(f);
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?q=Wal"]);
  });
}

test("suggestions keep search phrases and makers above categories", async t => {
  const f = fixture(t, { tags: ["walnut-desk"] });
  await settleTags(f);
  f.change("wal"); f.tick(150);
  await f.answer({
    items: [{ type: "maker", label: "Walnut Works", href: "/seller/oak--walnut-works" }],
    categories: [{ value: "DECOR", label: "Decor" }],
  });
  assert.deepEqual(menu(f).map(row => row.label), ["wal", "walnut desk", "Walnut Works", "Decor"]);
});

test("choosing a category encodes its value as one parameter on a fresh browse URL", async t => {
  const f = fixture(t, { tags: [], search: "?q=previous&page=2&max=300" });
  f.change("furn"); f.tick(150);
  const value = "FURNITURE & office=desk+#";
  await f.answer({ categories: [{ value, label: "Furniture" }] });
  f.key("ArrowUp"); f.key("Enter");
  assert.equal(f.pushed.length, 1);
  const target = new URL(f.pushed[0], "https://example.test");
  assert.equal(target.origin, "https://example.test");
  assert.equal(target.pathname, "/browse");
  assert.deepEqual([...target.searchParams], [["category", value]]);
  assert.equal(target.hash, "");
});

const furnitureReply = { categories: [{ value: "FURNITURE", label: "Furniture" }] };
const typedDepartment = "furn under $400";

for (const mobile of [false, true]) {
  test("typed category replaces only its prefix on " + (mobile ? "phone" : "desktop"), async t => {
    const f = fixture(t, { mobile, search: "?q=old&category=TOYS&min=600&tag=oak&lat=1&lng=2&radius=10&page=3" });
    f.change(typedDepartment);
    const labels = () => menu(f).filter(row => row.kind === "category").map(row => row.label);
    assert.deepEqual(labels(), ["Furniture up to $400"]);
    if (!mobile) f.key("ArrowUp");
    f.tick(150);
    await f.answer(mobile ? {} : furnitureReply);
    assert.deepEqual(labels(), ["Furniture up to $400"]);
    if (mobile) f.role("option").at(-1).children.props.onMouseDown({ preventDefault() {} });
    else f.key("Enter");
    const url = new URL(f.pushed[0], "https://example.test");
    assert.equal(url.pathname, "/browse");
    assert.deepEqual(Object.fromEntries(url.searchParams), { category: "FURNITURE", max: "400" });
  });
}

test("typed category keeps both price bounds and availability on a first letter", t => {
  const f = fixture(t, { tags: [] });
  f.change("F");
  assert.deepEqual(menu(f).map(row => row.label), ["F"]);
  f.change("F $19.01 to $25.90 in stock");
  assert.equal(menu(f).at(-1).label, "Furniture $19.01–$25.90 in stock");
  f.key("ArrowUp"); f.key("Enter");
  assert.deepEqual(Object.fromEntries(new URL(f.pushed[0], "https://example.test").searchParams),
    { category: "FURNITURE", min: "19.01", max: "25.90", type: "IN_STOCK" });
});

test("typed category retires on editing and cannot consume the explicit area", async t => {
  const f = fixture(t);
  f.change(typedDepartment); f.tick(150);
  f.key("ArrowUp");
  assert.equal(menu(f).at(-1).kind, "category");
  f.change(typedDepartment + " in Austin"); f.tick(150);
  await f.answer(furnitureReply);
  assert.ok(!menu(f).some(row => row.kind === "category"));
  await f.answer({ areas: [austin] });
  assert.deepEqual(menu(f).map(row => row.kind), ["query", "smart", "area"]);
  f.key("ArrowUp"); f.key("Enter");
  assert.deepEqual(Object.fromEntries(new URL(f.pushed[0], "https://example.test").searchParams),
    { q: "furn", max: "400", lat: "0.12", lng: "-0.24", radius: "50", area: austin.slug });
});

for (const literal of [false, true]) {
  test("typed category leaves the " + (literal ? "literal row" : "ordinary Enter") + " intact", t => {
    const f = fixture(t);
    f.change(typedDepartment);
    if (literal) f.key("ArrowDown");
    f.key("Enter");
    assert.deepEqual(Object.fromEntries(new URL(f.pushed[0], "https://example.test").searchParams),
      literal ? { q: typedDepartment } : { q: "furn", max: "400" });
  });
}

for (const mobile of [false, true]) {
  test("category fallback after " + (mobile ? "a failed request" : "an empty response"), async t => {
    const f = fixture(t, { mobile, tags: ["wood", "furn!"], search: "?q=old&max=900&tag=old&page=2" });
    await settleTags(f);
    f.change("Furn"); f.tick(150);
    assert.deepEqual(menu(f).map(row => row.kind), ["query"]);
    await f.answer(mobile ? new Error("offline") : {});
    assert.deepEqual(menu(f).map(row => row.label), ["Furn", "Furniture"]);
    assert.equal(f.role("option")[1]["aria-label"], "Browse Furniture");
    if (mobile) f.role("option")[1].children.props.onMouseDown({ preventDefault() {} });
    else { f.key("ArrowUp"); f.key("Enter"); }
    assert.deepEqual(f.pushed, ["/browse?category=FURNITURE"]);
  });
}

test("a current tag, page phrase or maker stays ahead of fallback departments", async t => {
  const f = fixture(t, { tags: ["kitchen-knife"], pagePhrases: "art print" });
  await settleTags(f);
  for (const [prefix, reply, kind] of [
    ["kit", {}, "tag"],
    ["art", {}, "tag"],
    ["fur", { items: [{ type: "maker", label: "Fur Works", href: "/seller/fur" }] }, "item"],
  ]) {
    f.change(prefix); f.tick(150); await f.answer(reply);
    assert.ok(menu(f).some(row => row.kind === kind));
    assert.ok(!menu(f).some(row => row.kind === "category"));
  }
});

test("a selected fallback category survives late tags but retires on editing", async t => {
  const delay = Promise.withResolvers();
  const f = fixture(t, { tags: () => delay.promise });
  f.change("furn"); f.tick(150); await f.answer({});
  f.key("ArrowUp");
  delay.resolve(["furniture-legs"]); await settleTags(f);
  assert.deepEqual(menu(f).map(row => row.label), ["furn", "furniture legs", "Furniture"]);
  const chosen = f.role("option").find(row => row["aria-selected"]);
  assert.equal(chosen["aria-label"], "Browse Furniture");
  assert.equal(f.input()["aria-activedescendant"], chosen.id);
  f.change("furn in Austin"); f.tick(150); await f.answer({});
  assert.ok(!menu(f).some(row => row.kind === "category"));
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=furn%20in%20Austin"]);
});

test("an empty response leaves unselected Enter literal", async t => {
  const f = fixture(t, { tags: [] });
  f.change("ki"); f.tick(150); await f.answer({});
  assert.ok(menu(f).some(row => row.label === "Kitchen"));
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=ki"]);
});

for (const [query, expected] of [
  ["home off", { category: "TOOLS" }],
  ["Home AND Off", { category: "TOOLS" }],
  ["homeoffice", { category: "TOOLS" }],
  ["home&off under $40", { category: "TOOLS", max: "40" }],
  ["home-office $19.01 to $25.90 in stock", { category: "TOOLS", min: "19.01", max: "25.90", type: "IN_STOCK" }],
  ["décor", { category: "DECOR" }],
  ["DE\u0301COR under $35 made to order", { category: "DECOR", max: "35", type: "MADE_TO_ORDER" }],
]) {
  test("a local category spelling keeps the explicit constraints on " + query, async t => {
    const mobile = expected.category === "DECOR";
    const f = fixture(t, { mobile, tags: [], search: "?max=900&tag=old&page=4&category=ART" });
    f.change(query); f.tick(150); await f.answer({});
    const rows = menu(f);
    const i = rows.findIndex(row => row.kind === "category");
    assert.equal(rows.filter(row => row.kind === "category").length, 1);
    assert.ok(rows[i].label.startsWith(CATEGORY_LABELS[expected.category]));
    if (mobile) f.role("option")[i].children.props.onMouseDown({ preventDefault() {} });
    else { f.key("End"); f.key("Enter"); }
    const target = new URL(f.pushed[0], "https://example.test");
    assert.equal(target.pathname, "/browse");
    assert.deepEqual(Object.fromEntries(target.searchParams), expected);
  });
}

test("normalizing a category spelling never changes the literal search", async t => {
  const f = fixture(t, { tags: [] });
  f.change("décor"); f.tick(150); await f.answer({});
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=d%C3%A9cor"]);
});

test("extra words, arbitrary joins and internal category keys stay literal", async t => {
  const f = fixture(t, { tags: [] });
  for (const text of ["home off desk", "homeoff", "home/off", "home o ff", "décor in Austin", "décor lamp", "d ecor", "tools", "storage"]) {
    f.change(text); f.tick(150); await f.answer({});
    assert.ok(!menu(f).some(row => row.kind === "category"), text);
  }
});

test("a compound phrase keeps explicit limits when selected and leaves plain Enter literal", async t => {
  const f = fixture(t, { tags: ["walnut-desk-lamp", "walnut-writing-desk"] });
  await new Promise(resolve => setImmediate(resolve));
  f.render();
  f.change("walnut d under $50 in stock");
  const at = menu(f).findIndex(o => o.label === "walnut writing desk up to $50 in stock");
  assert.ok(at >= 0);
  for (let i = 0; i <= at; i++) f.key("ArrowDown");
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?max=50&type=IN_STOCK&q=walnut+writing+desk"]);
  f.change("walnut d");
  f.key("Enter");
  assert.equal(f.pushed.at(-1), "/browse?q=walnut%20d");
});

for (const next of ["W", "Wal"]) {
  test("editing an open header after Browse arrives uses the new page for " + next, async t => {
    const f = fixture(t, { tags: [], pagePhrases: "walnut chair" });
    await settleTags(f);
    f.change("walnut"); f.key("Enter");
    f.change("Wa"); f.key("ArrowUp");
    assert.equal(f.role("option").at(-1)["aria-label"], "Search for walnut chair");
    document.querySelectorAll = () => [
      { getClientRects: () => [], dataset: { searchPhrases: "walnut chair" } },
      { getClientRects: () => [{}], dataset: { searchPhrases: "walnut desk|desk|walnut table|table" } },
    ];
    f.navigate(f.pushed[0]);
    assert.equal(f.input().value, "Wa");
    assert.equal(f.input()["aria-activedescendant"], undefined);
    f.change(next);
    assert.deepEqual(menu(f).map(o => o.label), [next, "walnut desk", "walnut table"]);
    if (next === "W") { f.key("ArrowDown"); f.key("ArrowDown"); }
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?q=walnut", next === "W" ? "/browse?q=walnut%20desk" : "/browse?q=Wal"]);
  });
}

test("typing through the Browse fallback picks up visible titles and honors block changes", async t => {
  const f = fixture(t, { tags: [] });
  await settleTags(f);
  const visible = [];
  document.querySelectorAll = () => visible;
  refocus(f);
  f.change("W");
  assert.deepEqual(menu(f).map(o => o.label), ["W"]);
  visible.push({ getClientRects: () => [{}], dataset: { searchPhrases: "walnut desk" } });
  f.change("Wal");
  assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut desk"]);
  window.dispatchEvent(new Event("grainline:blocks-changed")); f.render();
  f.change("W");
  assert.deepEqual(menu(f).map(o => o.label), ["W"]);
});

for (const replace of [false, true]) {
  test("a delayed Browse view cannot restore its outgoing phrases " + (replace ? "on replacement" : "on reuse"), async t => {
    const f = fixture(t, { tags: [] });
    await settleTags(f);
    const row = text => ({ getClientRects: () => [{}], dataset: { searchPhrases: text } });
    let page = row("walnut chair");
    document.querySelectorAll = () => [page];
    refocus(f);
    f.change("walnut"); f.key("Enter");
    f.change("W");
    assert.deepEqual(menu(f).map(o => o.label), ["W", "walnut chair"]);
    f.navigate(f.pushed[0]);
    f.change("Wa");
    assert.deepEqual(menu(f).map(o => o.label), ["Wa"]);
    if (replace) page = row("walnut desk");
    else page.dataset.searchPhrases = "walnut desk";
    f.change("Wal");
    assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut desk"]);
    f.key("ArrowUp"); f.key("Enter");
    assert.equal(f.pushed[1], "/browse?q=walnut%20desk");
  });
}

for (const event of [LOCAL_ACCOUNT_STATE_CLEARED_EVENT, "grainline:blocks-changed"]) {
  test("reopening cannot restore a retired page after " + event, async t => {
    const f = fixture(t, { tags: [] });
    await settleTags(f);
    const page = { getClientRects: () => [{}], dataset: { searchPhrases: "walnut chair" } };
    document.querySelectorAll = () => [page];
    refocus(f); f.change("Wal"); f.tick(150);
    window.dispatchEvent(new Event(event)); f.render();
    assert.ok(f.pending[0].signal.aborted);
    await f.answer({ items: [{ type: "tag", label: "walnut bowl", href: "/tag/walnut-bowl" }] });
    refocus(f); f.change("W");
    assert.deepEqual(menu(f).map(o => o.label), ["W"]);
    page.dataset.searchPhrases = "walnut desk";
    f.change("Wa");
    assert.deepEqual(menu(f).map(o => o.label), ["Wa", "walnut desk"]);
  });
}

test("a previously unseen page cannot supply phrases for a different Browse query", async t => {
  const f = fixture(t, { tags: [] });
  await settleTags(f);
  const page = {
    getClientRects: () => [{}],
    dataset: { searchContext: "browse:chair", searchPhrases: "walnut chair" },
  };
  f.navigate("/browse?q=desk");
  document.querySelectorAll = () => [page];
  refocus(f); f.change("W");
  assert.deepEqual(menu(f).map(o => o.label), ["W"]);
  page.dataset.searchContext = "browse:desk";
  page.dataset.searchPhrases = "walnut desk";
  f.change("Wa");
  assert.deepEqual(menu(f).map(o => o.label), ["Wa", "walnut desk"]);
});

test("a new Browse query can confirm the same phrases on the same element", async t => {
  const f = fixture(t, { tags: [] });
  await settleTags(f);
  const page = {
    getClientRects: () => [{}],
    dataset: { searchContext: "browse:desk", searchPhrases: "walnut desk" },
  };
  document.querySelectorAll = () => [page];
  f.navigate("/browse?q=desk");
  refocus(f); f.change("W");
  assert.deepEqual(menu(f).map(o => o.label), ["W", "walnut desk"]);
  f.navigate("/browse?q=walnut");
  refocus(f); f.change("Wa");
  assert.deepEqual(menu(f).map(o => o.label), ["Wa"]);
  page.dataset.searchContext = "browse:walnut";
  f.change("Wal");
  assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut desk"]);
});

test("only visible phrases for the first normalized Browse query can be used", async t => {
  const f = fixture(t, { tags: [] });
  await settleTags(f);
  const page = (searchContext, searchPhrases, visible = true) => ({
    getClientRects: () => visible ? [{}] : [], dataset: { searchContext, searchPhrases },
  });
  f.navigate("/browse?q=%20%EF%BD%84esk%20&q=chair");
  document.querySelectorAll = () => [
    page("home", "walnut frame"),
    page("browse:chair", "walnut chair"),
    page("browse:desk", "walnut lamp", false),
    page("browse:desk", "walnut desk"),
  ];
  refocus(f); f.change("Wa");
  assert.deepEqual(menu(f).map(o => o.label), ["Wa", "walnut desk"]);
});

test("show the same page phrases again after changing only the view or tracking parameters", async t => {
  const f = fixture(t, { tags: [] });
  await settleTags(f);
  const page = { getClientRects: () => [{}], dataset: { searchContext: "browse:desk", searchPhrases: "walnut desk" } };
  document.querySelectorAll = () => [page];
  for (const url of ["/browse?q=desk", "/browse?q=desk&view=list", "/browse?q=desk&utm_source=test"]) {
    f.navigate(url);
    refocus(f); f.change("Wal");
    assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut desk"], url);
  }
});

for (const filter of ["sort=price_asc", "page=2", "max=45", "tag=desk&tag=walnut"]) {
  test("wait for matching Browse results, then reuse identical words after " + filter, async t => {
    const f = fixture(t, { tags: [] });
    await settleTags(f);
    const page = { getClientRects: () => [{}], dataset: { searchContext: "browse:desk", searchPhrases: "walnut desk" } };
    document.querySelectorAll = () => [page];
    f.navigate("/browse?q=desk");
    refocus(f); f.change("Wa");
    assert.deepEqual(menu(f).map(o => o.label), ["Wa", "walnut desk"]);
    f.navigate("/browse?" + filter + "&q=desk");
    refocus(f); f.change("W");
    assert.deepEqual(menu(f).map(o => o.label), ["W"]);
    page.dataset.searchContext = "browse?q=desk&" + filter;
    f.change("Wal");
    assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut desk"]);
    f.navigate("/browse?q=desk&" + filter);
    refocus(f); f.change("Wa");
    assert.deepEqual(menu(f).map(o => o.label), ["Wa", "walnut desk"]);
    f.navigate("/browse?q=desk", { popstate: true });
    refocus(f); f.change("W");
    assert.deepEqual(menu(f).map(o => o.label), ["W"]);
    page.dataset.searchContext = "browse:desk";
    f.change("Wal");
    assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut desk"]);
  });
}

test("the search popup uses the same first sort value as Browse", async t => {
  const f = fixture(t, { tags: [] });
  await settleTags(f);
  const page = {
    getClientRects: () => [{}],
    dataset: { searchContext: "browse?q=desk&sort=newest", searchPhrases: "walnut desk" },
  };
  document.querySelectorAll = () => [page];
  f.navigate("/browse?q=desk&sort=newest&sort=ignored");
  refocus(f); f.change("Wal");
  assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut desk"]);
});

for (const action of ["Enter", "keyboard", "tap"]) {
  test("a supplied coffee-table tag offers an optional joined spelling via " + action, async t => {
    const tags = [...Array.from({length: 8}, (_, i) => "tray-" + i), "coffee-table"];
    const f = fixture(t, { tags, mobile: action === "tap" });
    await new Promise(resolve => setImmediate(resolve));
    f.render();
    f.change("coffeetable");
    f.tick(150);
    await f.answer({ items: [] });
    assert.deepEqual(f.urls, [
      "/api/search/popular-tags?scope=header",
      "/api/search/suggestions?q=coffeetable&scope=header",
    ]);
    if (action !== "Enter") {
      assert.deepEqual(menu(f).map(row => row.label), ["coffeetable", "coffee table"]);
      assert.equal(f.role("option")[1]["aria-label"], "Search for coffee table");
    }
    if (action === "tap") f.role("option")[1].children.props.onMouseDown({ preventDefault() {} });
    else {
      if (action === "keyboard") {
        f.key("ArrowDown");
        f.key("ArrowDown");
      }
      f.key("Enter");
    }
    assert.deepEqual(f.pushed, [action === "Enter" ? "/browse?q=coffeetable" : "/browse?q=coffee%20table"]);
  });
}

test("an approved two-word page phrase can supply a spacing option without tags", async t => {
  const f = fixture(t, { tags: [], pagePhrases: "oak picture frame|picture frame" });
  f.change("PiCtUreFrAmE");
  assert.deepEqual(menu(f).map(row => row.label), ["PiCtUreFrAmE", "picture frame"]);
});

for (const [query, tags] of [
  ["litterbox", ["litter", "box"]],
  ["litterbox", ["litter-box-cabinet"]],
  ["litterbox", ["litter-box", "litterbox"]],
  ["litterbox", ["litter-box", "lit-terbox"]],
  ["litterbox", ["litter_box"]],
  ["litterbox", ["litter-boxes"]],
  ["notable", ["no-table"]],
  ["nowhere", ["now-here"]],
  ["pineapple", ["pine-apple"]],
  ["cabnet", ["cabinet"]],
]) {
  test("no unsupported reinterpretation of " + query + " given " + tags.join(", "), async t => {
    const f = fixture(t, { tags });
    await new Promise(resolve => setImmediate(resolve));
    f.render();
    f.change(query);
    assert.deepEqual(menu(f).map(row => row.label), [query]);
  });
}

for (const action of ["Enter", "literal", "phrase", "Escape"]) {
  test("optional spacing with explicit price and availability via " + action, async t => {
    const f = fixture(t, { tags: ["coffee-table"], search: "?tag=oak&category=ART&page=4&sort=newest" });
    await settleTags(f);
    const typed = "coffeetable $19.01–$25.90 in stock";
    f.change(typed);
    assert.equal(f.input().value, typed);
    assert.equal(menu(f)[0].label, typed);
    assert.deepEqual(f.pushed, []);
    if (action === "literal") f.key("ArrowDown");
    if (action === "phrase" || action === "Escape") {
      f.key("ArrowUp");
      const chosen = f.role("option").find(row => row["aria-selected"]);
      assert.equal(chosen?.["aria-label"], "Search for coffee table $19.01–$25.90 in stock");
      assert.equal(f.input()["aria-activedescendant"], chosen.id);
      f.tick(150);
      await f.answer({ items: [] });
      assert.equal(f.input().value, typed);
      if (action === "Escape") f.key("Escape");
    }
    f.key("Enter");
    assert.equal(f.pushed.length, 1);
    assert.deepEqual(Object.fromEntries(new URL(f.pushed[0], "https://example.test").searchParams),
      action === "literal" ? { q: typed } : {
        q: action === "phrase" ? "coffee table" : "coffeetable", min: "19.01", max: "25.90", type: "IN_STOCK",
      });
  });
}

test("editing a selected spacing option and changing result filters both retire the old words", async t => {
  const f = fixture(t, { tags: [] });
  await settleTags(f);
  const page = { getClientRects: () => [{}], dataset: { searchContext: "browse?q=art&tag=oak", searchPhrases: "picture frame" } };
  document.querySelectorAll = () => [page];
  f.navigate("/browse?q=art&tag=oak");
  refocus(f); f.change("pictureframe");
  assert.deepEqual(menu(f).map(o => o.label), ["pictureframe", "picture frame"]);
  f.key("ArrowUp"); f.change("pictureframes");
  assert.equal(f.role("option").some(row => row["aria-selected"]), false);
  f.navigate("/browse?q=art&tag=maple");
  refocus(f); f.change("pictureframe");
  assert.deepEqual(menu(f).map(o => o.label), ["pictureframe"]);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=pictureframe"]);
});

for (const event of [LOCAL_ACCOUNT_STATE_CLEARED_EVENT, "grainline:blocks-changed"]) {
  test("a reused Browse node cannot revive retired phrases through a partial edit after " + event, async t => {
    const f = fixture(t, { tags: [] });
    await settleTags(f);
    const page = {
      getClientRects: () => [{}],
      dataset: { searchContext: "browse:desk", searchPhrases: "walnut writing desk|writing desk" },
    };
    document.querySelectorAll = () => [page];
    f.navigate("/browse?q=desk");
    refocus(f); f.change("Wal");
    assert.deepEqual(menu(f).map(r => r.label), ["Wal", "walnut writing desk"]);
    window.dispatchEvent(new Event(event)); f.render();
    page.dataset.searchPhrases += "|walnut tray";
    refocus(f); f.change("Wal");
    assert.ok(!menu(f).some(r => r.label === "walnut writing desk"));

    f.navigate("/browse?q=desk&sort=price_asc");
    refocus(f); f.change("W");
    assert.deepEqual(menu(f).map(r => r.label), ["W"]);
    page.dataset.searchContext = "browse?q=desk&sort=price_asc";
    page.dataset.searchPhrases = "walnut tray|walnut writing desks";
    refocus(f); f.change("Wal");
    assert.deepEqual(menu(f).map(r => r.label), ["Wal", "walnut tray"]);

    window.dispatchEvent(new Event(event)); f.render();
    page.dataset.searchPhrases = "walnut writing desk|walnut tray";
    refocus(f); f.change("W");
    assert.deepEqual(menu(f).map(r => r.label), ["W"]);
    page.dataset.searchPhrases = "walnut stool";
    refocus(f); f.change("Wal");
    assert.deepEqual(menu(f).map(r => r.label), ["Wal", "walnut stool"]);
  });
}

test("a full reset guard never drops earlier phrases to make room for more", async t => {
  const f = fixture(t, { tags: [] });
  await settleTags(f);
  const words = ["walnut desk", ...Array.from({ length: 31 }, (_, i) => "desk " + i)];
  const page = {
    getClientRects: () => [{}],
    dataset: { searchContext: "browse:desk", searchPhrases: words.join("|") },
  };
  let current = page;
  document.querySelectorAll = () => [current];
  f.navigate("/browse?q=desk");
  window.dispatchEvent(new Event(LOCAL_ACCOUNT_STATE_CLEARED_EVENT)); f.render();
  page.dataset.searchPhrases = "walnut chair";
  refocus(f); f.change("Wal");
  assert.deepEqual(menu(f).map(r => r.label), ["Wal", "walnut chair"]);
  window.dispatchEvent(new Event("grainline:blocks-changed")); f.render();
  page.dataset.searchPhrases = "walnut desk|walnut stool";
  refocus(f); f.change("Wa");
  assert.deepEqual(menu(f).map(r => r.label), ["Wa"]);
  current = { ...page, dataset: { ...page.dataset, searchPhrases: "walnut stool" } };
  refocus(f); f.change("Wal");
  assert.deepEqual(menu(f).map(r => r.label), ["Wal", "walnut stool"]);
});

for (const event of [LOCAL_ACCOUNT_STATE_CLEARED_EVENT, "grainline:blocks-changed"]) {
  for (const reverse of [false, true]) {
    test("retired page products cannot return as " + (reverse ? "singulars" : "plurals") + " after " + event, async t => {
      const f = fixture(t, { tags: [] });
      await settleTags(f);
      const products = ["nightstand", "bookcase", "media console"];
      const phrases = (plural, materials) => pageSearchPhrases(materials.flatMap(material =>
        products.map(product => ({
          id: material + product, title: material + " " + (plural ? presentation.productPlural(product) : product),
        }))
      ));
      const page = {
        getClientRects: () => [{}],
        dataset: { searchContext: "browse:desk", searchPhrases: phrases(reverse, ["black walnut"]) },
      };
      let current = page;
      document.querySelectorAll = () => [current];
      f.navigate("/browse?q=desk");
      refocus(f); f.change("black walnut");
      const choices = () => menu(f).filter(row => row.kind === "tag").map(row => row.label);
      assert.equal(choices().length, 3);
      window.dispatchEvent(new Event(event)); f.render();
      page.dataset.searchPhrases = phrases(!reverse, ["black walnut", "oak"]);
      refocus(f); f.change("black walnut");
      assert.deepEqual(choices(), []);
      f.change("oak");
      assert.equal(choices().length, 3);
      current = { ...page };
      refocus(f); f.change("black walnut");
      assert.equal(choices().length, 3);
    });
  }
}

for (const [q, label, action, expected] of [
  ["furnture", "Furniture", "Enter", { q: "furnture" }],
  ["furnture", "Furniture", "keys", { category: "FURNITURE" }],
  ["kithen", "Kitchen", "tap", { category: "KITCHEN" }],
  ["jewlry", "Jewelry", "keys", { category: "JEWELRY" }],
  ["outdor", "Outdoor", "keys", { category: "OUTDOOR" }],
  ["furnture $19.01–$25.90 in stock", "Furniture", "tap", { category: "FURNITURE", min: "19.01", max: "25.90", type: "IN_STOCK" }],
  ["furnture under $50", "Furniture", "Enter", { q: "furnture", max: "50" }],
]) {
  test("optional department after one missing interior letter via " + action + " on " + q, async t => {
    const f = fixture(t, { mobile: action === "tap", tags: [], pathname: "/blog" });
    await settleTags(f);
    f.change(q); f.tick(150);
    assert.ok(!menu(f).some(row => row.kind === "category"));
    await f.answer({});
    const i = menu(f).findIndex(row => row.kind === "category");
    assert.ok(i > 0);
    assert.ok(f.role("option")[i]["aria-label"].startsWith("Browse " + label));
    assert.equal(f.input().value, q);
    assert.deepEqual(f.pushed, []);
    assert.deepEqual(f.urls, ["/api/search/popular-tags?scope=header",
      "/api/search/suggestions?q=" + encodeURIComponent(q) + "&scope=header"]);
    if (action === "tap") f.role("option")[i].children.props.onMouseDown({ preventDefault() {} });
    else {
      if (action === "keys") f.key("End");
      f.key("Enter");
    }
    assert.equal(f.pushed.length, 1);
    const target = new URL(f.pushed[0], "https://example.test");
    assert.equal(target.pathname, "/browse");
    assert.deepEqual(Object.fromEntries(target.searchParams), expected);
  });
}

test("missing-letter choices stay out of products, names, tags, sizes and areas", async t => {
  const f = fixture(t, { tags: ["kitchn", "outdor-light", "cabinet", "planter"] });
  await settleTags(f);
  for (const q of ["chiel", "cabnet", "hanle", "wedgee", "clampp", "stars", "canes", "caster", "plans", "gates",
    "planer", "credensa", "Furnture", "kitchn", "outdor", "gits", "furnture 24in", "furnture in Austin", "homeoffce"]) {
    f.change(q); f.tick(150); await f.answer({});
    assert.ok(!menu(f).some(row => row.kind === "category"), q);
  }
  f.change("furnture"); f.tick(150);
  await f.answer({ items: [{ type: "maker", label: "Furnture", href: "/seller/maker" }] });
  assert.ok(menu(f).some(row => row.kind === "item"));
  assert.ok(!menu(f).some(row => row.kind === "category"));
  assert.deepEqual(f.pushed, []);
});

for (const action of ["Enter", "literal", "keys", "tap"]) {
  test("alternate name keeps typed price and stock on " + action, async t => {
    const f = fixture(t, { mobile: action === "tap", tags: ["leather-couch"] });
    await settleTags(f);
    const text = "leather sofa under $500 in stock";
    f.change(text);
    const at = menu(f).findIndex(row => row.label === "leather couch up to $500 in stock");
    assert.ok(at > 0);
    assert.equal(f.input().value, text);
    assert.deepEqual(f.urls, ["/api/search/popular-tags?scope=header"]);
    if (action === "tap") f.role("option")[at].children.props.onMouseDown({ preventDefault() {} });
    else {
      if (action === "keys" || action === "literal") {
        for (let i = 0; i <= (action === "literal" ? 0 : at); i++) f.key("ArrowDown");
      }
      f.key("Enter");
    }
    const expected = action === "literal" ? "/browse?q=" + encodeURIComponent(text)
      : "/browse?max=500&type=IN_STOCK&q=leather+" + (action === "Enter" ? "sofa" : "couch");
    assert.deepEqual(f.pushed, [expected]);
  });
}

test("alternate names leave the explicit city destination intact", async t => {
  const f = fixture(t, { tags: ["couch"] });
  await settleTags(f);
  f.change("sofa under $500 in stock in Austin"); f.tick(150);
  await f.answer({ areas: [austin] });
  assert.ok(!menu(f).some(row => row.label.includes("couch")));
  f.key("ArrowUp"); f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?max=500&type=IN_STOCK&q=sofa&lat=0.12&lng=-0.24&radius=50&area=austin-tx"]);
});

for (const event of [LOCAL_ACCOUNT_STATE_CLEARED_EVENT, "grainline:blocks-changed"]) {
  test("alternate name disappears with its retired source after " + event, async t => {
    const f = fixture(t, { tags: [] });
    await settleTags(f);
    const page = { getClientRects: () => [{}], dataset: { searchPhrases: "bedside table" } };
    document.querySelectorAll = () => [page];
    refocus(f); f.change("nightstand"); f.tick(150); await f.answer({});
    f.key("ArrowUp");
    assert.equal(f.role("option").at(-1)["aria-label"], "Search for bedside table");
    window.dispatchEvent(new Event(event)); f.render();
    page.dataset.searchPhrases += "|walnut desk";
    refocus(f); f.change("nightstand"); f.tick(150); await f.answer({});
    assert.ok(!menu(f).some(row => row.label === "bedside table"));
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?q=nightstand"]);
  });
}

test("alternate name cannot displace the fourth direct result on a late reply", async t => {
  const f = fixture(t, { tags: ["couch"] });
  await settleTags(f);
  f.change("sofa"); f.tick(150); f.key("ArrowUp");
  const labels = ["sofa bed", "sofa pillow", "sofa blanket", "sofa cover"];
  await f.answer({ items: labels.map(label => ({ type: "tag", label, href: "/tag/" + label.replace(" ", "-") })) });
  assert.deepEqual(menu(f).filter(row => row.kind === "tag").map(row => row.label), labels);
});

test("alternate name waits for late tags, then opens the supplied label only on selection", async t => {
  const delay = Promise.withResolvers();
  const f = fixture(t, { tags: () => delay.promise, pagePhrases: "bedside table" });
  f.change("nightstand"); f.tick(150); await f.answer({});
  assert.ok(!menu(f).some(row => row.label === "bedside table"));
  delay.resolve(["nightstand-lamp"]); await settleTags(f);
  assert.deepEqual(menu(f).filter(row => row.kind === "tag").map(row => row.label), ["nightstand lamp", "bedside table"]);
  f.key("ArrowUp"); f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=bedside%20table"]);
  assert.deepEqual(f.urls, ["/api/search/popular-tags?scope=header", "/api/search/suggestions?q=nightstand&scope=header"]);
});

test("alternate name leaves plain Enter and a newly edited query alone", async t => {
  const f = fixture(t, { tags: ["couch"], search: "?tag=old&page=3&max=100" });
  await settleTags(f);
  f.change("sofa"); f.tick(150); await f.answer({});
  assert.ok(menu(f).some(row => row.label === "couch"));
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=sofa"]);
  f.change("sofa"); f.tick(150); await f.answer({});
  f.key("ArrowUp"); f.change("sofa legs");
  assert.ok(!menu(f).some(row => row.label === "couch"));
  f.key("Enter");
  assert.equal(f.pushed.at(-1), "/browse?q=sofa%20legs");
});

for (const action of ["Enter", "literal", "keyboard", "tap"]) {
  test("material spacing retains typed limits and waits for a choice via " + action, async t => {
    const pagePhrases = pageSearchPhrases([{ id: "x", title: "Black Walnut Coffee Table" }]);
    const f = fixture(t, { tags: [], pagePhrases, mobile: action === "tap", search: "?tag=old&page=3&max=100" });
    await settleTags(f);
    const typed = "black walnut coffeetable $19.01–$25.90 in stock";
    f.change(typed);
    assert.equal(menu(f)[0].label, typed);
    const choice = f.role("option").find(row => row["aria-label"] === "Search for black walnut coffee table $19.01–$25.90 in stock");
    if (action === "keyboard" || action === "tap") assert.ok(choice);
    assert.equal(f.input().value, typed);
    assert.deepEqual(f.pushed, []);
    assert.deepEqual(f.urls, ["/api/search/popular-tags?scope=header"]);
    if (action === "tap") choice.children.props.onMouseDown({ preventDefault() {} });
    else {
      if (action === "literal") f.key("ArrowDown");
      if (action === "keyboard") {
        f.key("ArrowUp");
        assert.equal(f.input()["aria-activedescendant"], choice.id);
      }
      f.key("Enter");
    }
    assert.equal(f.pushed.length, 1);
    const q = action === "Enter" ? "black walnut coffeetable" : "black walnut coffee table";
    assert.deepEqual(Object.fromEntries(new URL(f.pushed[0], "https://example.test").searchParams),
      action === "literal" ? { q: typed } : { q, min: "19.01", max: "25.90", type: "IN_STOCK" });
  });
}

test("material spacing preserves a keyboard choice across a late direct tag", async t => {
  const delay = Promise.withResolvers();
  const f = fixture(t, { tags: () => delay.promise, pagePhrases: "oak cutting board|cutting board" });
  f.change("oak cuttingboard");
  assert.deepEqual(menu(f).map(row => row.label), ["oak cuttingboard", "oak cutting board"]);
  f.key("ArrowUp");
  delay.resolve(["oak-cuttingboard-set"]); await settleTags(f);
  f.tick(150); await f.answer({});
  assert.equal(f.role("option").find(row => row["aria-selected"])?.["aria-label"], "Search for oak cutting board");
  assert.equal(f.input().value, "oak cuttingboard");
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=oak%20cutting%20board"]);
});

test("material spacing respects the public tag limit, city intent and subsequent edits", async t => {
  const f = fixture(t, { tags: ["black-walnut-coffee-table", "oak-cutting-board"] });
  await settleTags(f);
  f.change("black walnut coffeetable");
  assert.deepEqual(menu(f).map(row => row.label), ["black walnut coffeetable"]);
  f.change("oak cuttingboard");
  assert.deepEqual(menu(f).map(row => row.label), ["oak cuttingboard", "oak cutting board"]);
  f.key("ArrowUp"); f.change("oak cuttingboard legs");
  assert.ok(!f.role("option").some(row => row["aria-selected"]));
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=oak%20cuttingboard%20legs"]);
  f.change("oak cuttingboard under $500 in stock in Austin"); f.tick(150);
  await f.answer({ areas: [austin] });
  assert.ok(!menu(f).some(row => row.label.includes("oak cutting board")));
  f.key("ArrowUp"); f.key("Enter");
  assert.equal(f.pushed.at(-1), "/browse?max=500&type=IN_STOCK&q=oak+cuttingboard&lat=0.12&lng=-0.24&radius=50&area=austin-tx");
});

for (const event of [LOCAL_ACCOUNT_STATE_CLEARED_EVENT, "grainline:blocks-changed"]) {
  test("material spacing cannot revive a retired page phrase after " + event, async t => {
    const f = fixture(t, { tags: [] });
    await settleTags(f);
    const page = { getClientRects: () => [{}], dataset: { searchPhrases: "white oak wall shelf|wall shelf" } };
    document.querySelectorAll = () => [page];
    refocus(f); f.change("white oak wallshelf"); f.key("ArrowUp");
    assert.equal(f.role("option").find(row => row["aria-selected"])?.["aria-label"], "Search for white oak wall shelf");
    window.dispatchEvent(new Event(event)); f.render();
    page.dataset.searchPhrases += "|walnut desk";
    refocus(f); f.change("white oak wallshelf");
    assert.deepEqual(menu(f).map(row => row.label), ["white oak wallshelf"]);
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?q=white%20oak%20wallshelf"]);
  });
}

test("material spacing retires an unselected hint when a matching whole term arrives", async t => {
  const delay = Promise.withResolvers();
  const f = fixture(t, { tags: () => delay.promise, pagePhrases: "oak coffee table" });
  f.change("oak coffeetable");
  assert.deepEqual(menu(f).map(row => row.label), ["oak coffeetable", "oak coffee table"]);
  delay.resolve(["oak-coffeetable"]); await settleTags(f);
  assert.deepEqual(menu(f).map(row => row.label), ["oak coffeetable"]);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=oak%20coffeetable"]);
});

function phraseAppearance(f, label) {
  const name = "Search for " + label;
  const row = f.role("option").find(item => item["aria-label"] === name);
  assert.ok(row, name);
  const button = row.children.props;
  assert.equal(button["aria-label"], name);
  const html = renderToStaticMarkup(button.children);
  assert.equal(html.replace(/<[^>]+>/g, ""), label);
  return html;
}

test("predicted suffix follows the exact supplied prefix without changing keyboard selection", async t => {
  const f = fixture(t, { tags: ["walnut-desk", "walnut-bowl"] });
  await settleTags(f);
  assert.doesNotMatch(phraseAppearance(f, "walnut desk"), /font-semibold/);
  f.change("W");
  assert.match(phraseAppearance(f, "walnut desk"), /w<span class="font-semibold">alnut desk<\/span>/);
  f.change("Wal");
  assert.match(phraseAppearance(f, "walnut bowl"), /wal<span class="font-semibold">nut bowl<\/span>/);
  f.key("ArrowDown"); f.key("ArrowDown");
  f.input().onKeyDown({ key: "Enter", nativeEvent: { isComposing: true } });
  assert.equal(f.input().value, "Wal");
  assert.deepEqual(f.pushed, []);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=walnut%20desk"]);
});

test("predicted suffix excludes typed limits on a phone choice", async t => {
  const f = fixture(t, { tags: ["walnut-desk"], mobile: true });
  await settleTags(f);
  const typed = "Wal under $50 in stock";
  f.change(typed);
  const label = "walnut desk up to $50 in stock";
  assert.match(phraseAppearance(f, label), /wal<span class="font-semibold">nut desk<\/span> up to \$50 in stock/);
  assert.equal(f.input().value, typed);
  const target = f.role("option").find(row => row["aria-label"] === "Search for " + label);
  target.children.props.onMouseDown({ preventDefault() {} });
  assert.deepEqual(f.pushed, ["/browse?max=50&type=IN_STOCK&q=walnut+desk"]);
});

test("predicted suffix leaves nonprefix choices and literal emoji input alone", async t => {
  const f = fixture(t, { tags: ["oak-coffee-table", "coffee-table", "walnut-desk", "couch"] });
  await settleTags(f);
  for (const [typed, label] of [["desk", "walnut desk"], ["oak coffeetable", "oak coffee table"], ["sofa", "couch"]]) {
    f.change(typed); f.tick(150); await f.answer({});
    assert.doesNotMatch(phraseAppearance(f, label), /font-semibold/);
  }
  f.change("🪵");
  assert.equal(f.input().value, "🪵");
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=" + encodeURIComponent("🪵")]);
});

test("partial joins keep the literal first as the shopper types and retire on an edit", async t => {
  const pagePhrases = pageSearchPhrases([{ id: "x", title: "Walnut Cutting Board by Maple Works" }]);
  const f = fixture(t, { tags: [], pagePhrases });
  await settleTags(f);
  for (const typed of ["W", "Wal", "walnut cutting", "walnut cuttingb", "walnut cuttingbo",
    "walnut cuttingboa", "walnut cuttingboar", "walnut cuttingboard", "walnut cuttingbo"]) {
    f.change(typed);
    assert.deepEqual(menu(f).map(row => row.label), [typed, "walnut cutting board"]);
    assert.equal(f.input().value, typed);
  }
  assert.deepEqual(f.urls, ["/api/search/popular-tags?scope=header"]);
  f.key("ArrowUp"); f.change("walnut cuttingbox");
  assert.deepEqual(menu(f).map(row => row.label), ["walnut cuttingbox"]);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=walnut%20cuttingbox"]);
});

for (const action of ["Enter", "keyboard", "tap"]) {
  test("partial joins keep the typed budget and stock via " + action, async t => {
    const f = fixture(t, { mobile: action === "tap", tags: ["white-oak-coffee-table"] });
    await settleTags(f);
    const typed = "white oak coffeet under $500 in stock";
    f.change(typed);
    assert.equal(f.input().value, typed);
    assert.equal(menu(f)[0].label, typed);
    if (action === "tap") {
      const row = f.role("option").find(row => row["aria-label"] === "Search for white oak coffee table up to $500 in stock");
      assert.ok(row);
      row.children.props.onMouseDown({ preventDefault() {} });
    } else {
      if (action === "keyboard") f.key("ArrowUp");
      f.key("Enter");
    }
    const query = action === "Enter" ? "white+oak+coffeet" : "white+oak+coffee+table";
    assert.deepEqual(f.pushed, ["/browse?max=500&type=IN_STOCK&q=" + query]);
  });
}

test("partial joins retire when an exact tag arrives late", async t => {
  const delay = Promise.withResolvers();
  const f = fixture(t, { tags: () => delay.promise, pagePhrases: "oak coffee table" });
  f.change("oak coffeet");
  assert.deepEqual(menu(f).map(row => row.label), ["oak coffeet", "oak coffee table"]);
  delay.resolve(["oak-coffeet"]); await settleTags(f);
  assert.deepEqual(menu(f).map(row => row.label), ["oak coffeet"]);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=oak%20coffeet"]);
});

for (const event of [LOCAL_ACCOUNT_STATE_CLEARED_EVENT, "grainline:blocks-changed"]) {
  test("partial joins drop a selected phrase after " + event, async t => {
    const f = fixture(t, { tags: [] });
    await settleTags(f);
    const page = { getClientRects: () => [{}], dataset: { searchPhrases: "oak coffee table" } };
    document.querySelectorAll = () => [page];
    refocus(f); f.change("oak coffeet"); f.key("ArrowUp");
    assert.equal(f.role("option").find(row => row["aria-selected"])?.["aria-label"], "Search for oak coffee table");
    window.dispatchEvent(new Event(event)); f.render();
    refocus(f); f.change("oak coffeet");
    assert.deepEqual(menu(f).map(row => row.label), ["oak coffeet"]);
    f.key("Enter");
    assert.deepEqual(f.pushed, ["/browse?q=oak%20coffeet"]);
  });
}

test("partial joins yield to a late direct match while Enter stays literal", async t => {
  const f = fixture(t, { tags: [], pagePhrases: "oak coffee table" });
  await settleTags(f);
  f.change("oak coffeet");
  assert.deepEqual(menu(f).map(row => row.label), ["oak coffeet", "oak coffee table"]);
  f.tick(150);
  await f.answer({ items: [{ type: "tag", label: "oak coffeetable", href: "/tag/oak-coffeetable" }] });
  assert.deepEqual(menu(f).map(row => row.label), ["oak coffeet", "oak coffeetable"]);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=oak%20coffeet"]);
});

function touchRow(f, index, handler = "onPointerDown") {
  f.role("option")[index].children.props[handler]?.({ pointerType: "touch", isPrimary: true });
  f.render();
}

function mousePress(f, index) {
  f.role("option")[index].children.props.onMouseDown({ preventDefault() {} });
  f.render();
}

async function touchBeforeReply(t) {
  const f = fixture(t, { mobile: true, tags: [], pagePhrases: "oak coffee table" });
  await settleTags(f);
  f.change("oak coffeet");
  assert.equal(menu(f)[1].label, "oak coffee table");
  touchRow(f, 1);
  f.tick(150);
  await f.answer({ items: [{ type: "tag", label: "oak coffeetable", href: "/tag/oak-coffeetable" }] });
  assert.deepEqual(f.pushed, []);
  return f;
}

test("a late direct match cannot replace the phrase under a finger before mousedown", async t => {
  const f = await touchBeforeReply(t);
  touchRow(f, 1, "onPointerUp");
  assert.deepEqual(f.pushed, []);
  assert.equal(menu(f)[1].label, "oak coffee table");
  mousePress(f, 1);
  assert.deepEqual(f.pushed, ["/browse?q=oak%20coffee%20table"]);
});

for (const cancel of ["scroll", "no mouse event", "edit", LOCAL_ACCOUNT_STATE_CLEARED_EVENT, "grainline:blocks-changed"]) {
  test("a canceled search press releases suggestions and ignores its trailing mousedown after " + cancel, async t => {
    const f = await touchBeforeReply(t);
    if (cancel === "scroll") touchRow(f, 1, "onPointerCancel");
    else if (cancel === "no mouse event") { touchRow(f, 1, "onPointerUp"); f.tick(1000); }
    else if (cancel === "edit") f.change("walnut");
    else { window.dispatchEvent(new Event(cancel)); f.render(); }
    const simple = cancel === "scroll" || cancel === "no mouse event";
    assert.deepEqual(menu(f).map(row => row.label), simple ? ["oak coffeet", "oak coffeetable"]
      : [cancel === "edit" ? "walnut" : "oak coffeet"]);
    mousePress(f, 0);
    assert.deepEqual(f.pushed, []);
    const index = simple ? 1 : 0;
    touchRow(f, index);
    touchRow(f, index, "onPointerUp");
    mousePress(f, index);
    assert.deepEqual(f.pushed, [simple ? "/browse?q=oak%20coffeetable"
      : cancel === "edit" ? "/browse?q=walnut" : "/browse?q=oak%20coffeet"]);
  });
}

test("an earlier Browse navigation retires the pressed page phrase but keeps newer text", async t => {
  const f = fixture(t, { tags: [], pagePhrases: "walnut chair" });
  await settleTags(f);
  f.change("walnut"); f.key("Enter");
  f.change("Wa");
  assert.equal(menu(f)[1].label, "walnut chair");
  touchRow(f, 1);
  f.navigate(f.pushed[0]);
  assert.deepEqual(menu(f).map(row => row.label), ["Wa"]);
  mousePress(f, 0);
  assert.deepEqual(f.pushed, ["/browse?q=walnut"]);
  f.key("Enter");
  assert.equal(f.pushed[1], "/browse?q=Wa");
});

test("releasing over a different action does not choose it or block a new mouse press", async t => {
  const f = await touchBeforeReply(t);
  touchRow(f, 1, "onPointerUp");
  mousePress(f, 0);
  assert.deepEqual(f.pushed, []);
  f.role("option")[0].children.props.onPointerDown?.({ pointerType: "mouse", isPrimary: true });
  f.render();
  mousePress(f, 0);
  assert.deepEqual(f.pushed, ["/browse?q=oak%20coffeet"]);
});

test("a pressed phrase keeps its price and stock limits when popular tags arrive", async t => {
  const delay = Promise.withResolvers();
  const f = fixture(t, { mobile: true, tags: () => delay.promise, pagePhrases: "oak coffee table" });
  f.change("oak coffeet under $500 in stock");
  const label = "oak coffee table up to $500 in stock";
  const index = menu(f).findIndex(row => row.label === label);
  assert.ok(index > 0);
  touchRow(f, index);
  delay.resolve(["oak-coffeetable"]); await settleTags(f);
  assert.equal(menu(f)[index].label, label);
  touchRow(f, index, "onPointerUp");
  mousePress(f, index);
  assert.deepEqual(f.pushed, ["/browse?max=500&type=IN_STOCK&q=oak+coffee+table"]);
});

for (const input of ["W", "Wal", "Wal under $50 in stock"]) {
  test("menu families leave room for distinct visible choices at " + input, async t => {
    const constrained = input.includes("$");
    const pagePhrases = pageSearchPhrases([
      "Walnut Bookcase", "Walnut Bookcases", "Walnut Credenza", "Walnut Credenzas", "Walnut Desk", "Walnut Table",
    ].map((title, i) => ({ id: String(i), title })));
    const f = fixture(t, { mobile: constrained, tags: [], pagePhrases });
    await new Promise(resolve => setImmediate(resolve));
    f.change(input); f.tick(160);
    const expected = ["walnut bookcase", "walnut credenza", "walnut desk", "walnut table"];
    const suffix = constrained ? " up to $50 in stock" : "";
    assert.deepEqual(menu(f).filter(o => o.kind === "tag").map(o => o.label), expected.map(s => s + suffix));
    if (input === "W") {
      assert.deepEqual(f.urls, ["/api/search/popular-tags?scope=header"]);
      f.key("Enter");
      assert.deepEqual(f.pushed, ["/browse?q=W"]);
    } else if (constrained) {
      const desk = f.role("option").find(o => o["aria-label"] === "Search for walnut desk" + suffix);
      desk.children.props.onMouseDown({ preventDefault() {} });
      assert.deepEqual(f.pushed, ["/browse?max=50&type=IN_STOCK&q=walnut+desk"]);
    } else {
      f.key("End"); f.key("Enter");
      assert.deepEqual(f.pushed, ["/browse?q=walnut%20table"]);
    }
  });
}

test("menu families keep the chosen plural when a singular tag arrives", async t => {
  const f = fixture(t, { tags: [], pagePhrases: "walnut bookcases|walnut desk|walnut table|walnut tray" });
  f.change("Wal"); f.tick(150);
  f.key("ArrowDown"); f.key("ArrowDown");
  assert.equal(f.role("option")[1]["aria-selected"], true);
  await f.answer({ items: [{ type: "tag", label: "walnut bookcase", href: "/tag/walnut-bookcase" }] });
  assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut bookcases", "walnut desk", "walnut table", "walnut tray"]);
  const chosen = f.role("option").find(o => o["aria-selected"]);
  assert.equal(chosen["aria-label"], "Search for walnut bookcases");
  assert.equal(f.input()["aria-activedescendant"], chosen.id);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=walnut%20bookcases"]);
});

function crowdedSearchCards() {
  const oak = ["bookcase", "credenza", "dresser", "vase", "mug", "planter", "mirror", "sideboard"];
  return [...oak.flatMap(p => ["Oak " + p, "Oak " + presentation.productPlural(p)]),
    "Walnut Desk by Sample Studio", "Walnut Table with carved leaves",
  ].map((title, i) => ({ id: "product-" + i, title }));
}

for (const input of ["W", "Wal", "Wal under $50 in stock"]) {
  test("crowded marker keeps distinct phrases at " + input, async t => {
    const mobile = input.includes("$");
    const pagePhrases = pageSearchPhrases(crowdedSearchCards());
    assert.equal(pagePhrases.split("|").length, 32);
    assert.doesNotMatch(pagePhrases, /sample|studio|product-|carved/);
    const f = fixture(t, { mobile, tags: [], pagePhrases });
    await settleTags(f);
    f.change(input); f.tick(160);
    const suffix = mobile ? " up to $50 in stock" : "";
    const choices = () => menu(f).filter(o => o.kind === "tag").map(o => o.label);
    assert.deepEqual(choices(), ["walnut desk" + suffix, "walnut table" + suffix]);
    if (input === "W") {
      assert.deepEqual(f.urls, ["/api/search/popular-tags?scope=header"]);
      f.key("Enter");
      assert.deepEqual(f.pushed, ["/browse?q=W"]);
    } else if (mobile) {
      const desk = f.role("option").find(o => o["aria-label"] === "Search for walnut desk" + suffix);
      desk.children.props.onMouseDown({ preventDefault() {} });
      assert.deepEqual(f.pushed, ["/browse?max=50&type=IN_STOCK&q=walnut+desk"]);
    } else {
      f.key("End");
      await f.answer({ items: [{ type: "listing", label: "Sample Studio", href: "/listing/product-17" }] });
      assert.deepEqual(menu(f).map(o => o.label), ["Wal", "walnut desk", "walnut table"]);
      f.key("Enter");
      assert.deepEqual(f.pushed, ["/browse?q=walnut%20table"]);
    }
  });
}

test("crowded marker preserves popular variants, skips duplicate IDs and stays ordered", () => {
  const cards = crowdedSearchCards();
  const phrases = rows => pageSearchPhrases(rows).split("|");
  const popular = [...cards, { id: "another", title: "Oak Sideboards" }, { id: "third", title: "Oak Sideboard" }];
  const labels = phrases(popular);
  assert.deepEqual(labels, phrases([...popular].reverse()));
  assert.deepEqual(labels, phrases([...popular, ...popular]));
  assert.deepEqual(labels.slice(0, 4), ["oak sideboard", "oak sideboards", "sideboard", "sideboards"]);
  assert.equal(new Set(labels.map(presentation.menuPhraseFamily)).size, 20);
  assert.deepEqual(phrases(cards.slice(0, 2)), ["bookcase", "bookcases", "oak bookcase", "oak bookcases"]);
});

test("crowded marker retains precise joined words and supplied alternatives", () => {
  const labels = pageSearchPhrases(crowdedSearchCards()).split("|");
  assert.deepEqual(presentation.phraseCompletions("oakvases", labels), ["oak vases"]);
  const names = ["Bookcase", "Bookcases", "Bowl", "Rack", "Tray", "Shelf", "Sideboard", "Lamp", "Mirror",
    "Chair", "Desk", "Cabinet", "Sofa", "Vase", "Dresser", "Stool", "Planter"];
  const aliases = pageSearchPhrases(names.map((name, i) => ({ id: String(i), title: "Oak " + name }))).split("|");
  assert.deepEqual(presentation.phraseCompletions("bookshelves", aliases), ["bookcases"]);
  assert.deepEqual(presentation.phraseCompletions("oak bookshelves", aliases), ["oak bookcases"]);
});

for (const mobile of [false, true]) {
  test("resubmit untouched Browse keeps the chosen city, price and stock on " + (mobile ? "phone" : "desktop"), async t => {
    let dismissals = 0;
    const f = fixture(t, { mobile, onNavigate: () => dismissals++ });
    f.change(areaTerm);
    f.tick(150);
    await f.answer({ areas: [austin] });
    f.key("ArrowUp"); f.key("Enter");
    const [href] = f.pushed;
    assert.deepEqual(Object.fromEntries(new URL(href, "https://grainline.test").searchParams), {
      q: "walnut bowl", max: "49.95", type: "IN_STOCK", lat: "0.12", lng: "-0.24",
      radius: "50", area: austin.slug,
    });
    f.navigate(href);
    assert.equal(f.input().value, "walnut bowl");
    if (mobile) f.role("search")[0].onSubmit({ preventDefault() {} });
    else f.key("Enter");
    assert.deepEqual(f.pushed, [href]);
    assert.equal(dismissals, 2);
    assert.deepEqual(recent.loadRecentSearches(), []);
  });
}

test("resubmit untouched Browse keeps the completed phrase, range and recent destination", t => {
  const f = fixture(t, { pagePhrases: "walnut desk" });
  f.change("W $19.01–$25.90 in stock");
  f.key("ArrowUp"); f.key("Enter");
  const [href] = f.pushed;
  assert.deepEqual(Object.fromEntries(new URL(href, "https://grainline.test").searchParams),
    { q: "walnut desk", min: "19.01", max: "25.90", type: "IN_STOCK" });
  f.navigate(href);
  assert.equal(f.input().value, "walnut desk");
  const saved = recent.loadRecentSearches();
  f.key("Enter");
  assert.deepEqual(f.pushed, [href]);
  assert.deepEqual(recent.loadRecentSearches(), saved);
});

test("resubmit untouched Browse preserves the applied cap until Smart is chosen", t => {
  const f = fixture(t, { mobile: true, search: "?max=75&q=" + encodeURIComponent(term) });
  assert.equal(f.input().value, term);
  f.key("Enter");
  assert.deepEqual(f.pushed, []);
  assert.deepEqual(recent.loadRecentSearches(), []);
  f.tick(150);
  f.input().onFocus(); f.render();
  f.key("ArrowDown"); f.key("ArrowDown"); f.key("Enter");
  assert.deepEqual(f.pushed, [filtered]);
});

test("resubmit untouched Browse after Back keeps tags and paging, editing back starts fresh", t => {
  const f = fixture(t);
  const route = "/browse?q=walnut+desk&tag=craft&tag=oak&max=75&sort=price_asc&page=3&view=list";
  f.navigate(route, { popstate: true });
  f.key("Enter");
  assert.deepEqual(f.pushed, []);
  f.change("walnut"); f.change("walnut desk"); f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=walnut%20desk"]);
});

test("resubmit untouched Browse does not change an explicit literal row or a new search", t => {
  const f = fixture(t, { mobile: true, search: "?q=walnut+desk&max=75&tag=craft" });
  f.key("ArrowDown"); f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=walnut%20desk"]);
  f.navigate(f.pushed[0]);
  f.change("oak bowl under $60");
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=walnut%20desk", "/browse?max=60&q=oak+bowl"]);
});

test("resubmit untouched Browse leaves normal price parsing on unfiltered and tracking URLs", t => {
  const f = fixture(t, { mobile: true, search: "?q=" + encodeURIComponent(term) });
  f.key("Enter");
  f.navigate(plain + "&utm_source=example", { popstate: true });
  f.key("Enter");
  assert.deepEqual(f.pushed, [direct, direct]);
});

test("resubmit untouched Browse does not swallow a newer edit matching the arriving keywords", t => {
  const f = fixture(t);
  f.change("desk under $40"); f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?max=40&q=desk"]);
  f.change("desk");
  f.navigate(f.pushed[0]);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?max=40&q=desk", "/browse?q=desk"]);
});

for (const mobile of [false, true]) {
  const bar = mobile ? "phone submit" : "desktop Enter";
  const city = "/browse?max=49.95&type=IN_STOCK&q=walnut+bowl&lat=0.12&lng=-0.24&radius=50&area=austin-tx";
  const cleared = city.replace("&q=walnut+bowl", "");
  function submit(f) {
    if (mobile) f.role("search")[0].onSubmit({ preventDefault() {} });
    else f.key("Enter");
    f.render();
  }
  for (const arrived of [false, true]) {
    test("Browse Clear and " + bar + " retain the chosen area " + (arrived ? "after" : "before") + " arrival", async t => {
      let dismissed = 0;
      const f = fixture(t, { mobile, onNavigate: () => dismissed++ });
      f.change(areaTerm); f.tick(150);
      await f.answer({ areas: [austin] });
      f.key("ArrowUp"); f.key("Enter");
      assert.deepEqual(f.pushed, [city]);
      f.navigate(city);
      f.change("oak tray"); f.tick(150);
      f.clear();
      assert.equal(f.input().value, "");
      assert.equal(f.input()["aria-expanded"], true);
      assert.equal(f.pending[0].signal.aborted, true);
      assert.equal(dismissed, 1);
      if (arrived) f.navigate(cleared);
      await f.answer(matches);
      submit(f);
      assert.deepEqual(f.pushed, [city, cleared]);
      assert.equal(dismissed, 2);
      assert.equal(f.input()["aria-expanded"], false);
      assert.deepEqual(recent.loadRecentSearches(), []);
      if (!arrived) f.navigate(cleared);
      f.navigate(city, { popstate: true });
      assert.equal(f.input().value, "walnut bowl");
      submit(f);
      assert.deepEqual(f.pushed, [city, cleared]);
    });
  }
  test("Browse Clear and " + bar + " after Back keep queryless filters, tags and manual sort", t => {
    const f = fixture(t, { mobile });
    f.navigate(cleared + "&sort=price_asc&tag=oak&tag=craft&view=list", { popstate: true });
    submit(f);
    assert.deepEqual(f.pushed, []);
    f.change("ash tray under $15"); submit(f);
    assert.deepEqual(f.pushed, ["/browse?max=15&q=ash+tray"]);
  });
  test("Browse Clear and " + bar + " keep the next edit fresh even when the words return", t => {
    const f = fixture(t, { mobile });
    f.navigate(city);
    f.clear();
    f.change("ash tray"); f.change("walnut bowl");
    f.navigate(cleared);
    submit(f);
    assert.deepEqual(f.pushed, [cleared, "/browse?q=walnut%20bowl"]);
    f.navigate(f.pushed[1]);
    f.navigate(city, { popstate: true });
    submit(f);
    assert.equal(f.pushed.length, 2);
    f.change("oak table under $20"); submit(f);
    f.navigate(f.pushed[2]);
    f.change("walnut bowl"); submit(f);
    assert.deepEqual(f.pushed.slice(2), ["/browse?max=20&q=oak+table", "/browse?q=walnut%20bowl"]);
  });
}

for (const mobile of [false, true]) {
  test("empty recommendations reserve room for distinct supplied products on " + (mobile ? "phone" : "desktop"), async t => {
    const tags = ["walnut-desks", "walnut-desk", "oak-shelf", "oak-shelves", "mug", "mugs",
      "bookcase", "bookcases", "walnut-table", "clock", "chair", "tray", "wallet"];
    const f = fixture(t, { mobile, tags, pagePhrases: "walnut cabinet" });
    await settleTags(f);
    assert.deepEqual(menu(f).map(row => row.label), [
      "walnut desks", "oak shelf", "mug", "bookcase", "walnut table", "clock", "chair", "tray",
    ]);
    assert.deepEqual(f.urls, ["/api/search/popular-tags?scope=header"]);
    if (mobile) {
      touchRow(f, 4);
      touchRow(f, 4, "onPointerUp");
      mousePress(f, 4);
      assert.deepEqual(f.pushed, ["/browse?q=walnut%20table"]);
    } else {
      f.key("End"); f.key("Enter");
      assert.deepEqual(f.pushed, ["/browse?q=tray"]);
    }
  });
}

test("empty recommendations keep the earliest repeats when fewer than eight families exist", async t => {
  const f = fixture(t, { tags: ["desk", "desks", "bowl", "bowls", "shelf", "shelves", "walker", "walkers", "tray"] });
  await settleTags(f);
  assert.deepEqual(menu(f).map(row => row.label), ["desk", "desks", "bowl", "bowls", "shelf", "walker", "walkers", "tray"]);
});

test("sparse recommendations keep both spellings and leave priced phrase choices alone", async t => {
  const f = fixture(t, { tags: ["wallets", "wallet", "oak-desk"], pagePhrases: "walnut desk" });
  await settleTags(f);
  assert.deepEqual(menu(f).map(row => row.label), ["wallets", "wallet", "oak desk"]);
  f.change("Wal under $50 in stock");
  const row = f.role("option").find(o => o["aria-label"] === "Search for walnut desk up to $50 in stock");
  assert.ok(row);
  row.children.props.onMouseDown({ preventDefault() {} });
  assert.deepEqual(f.pushed, ["/browse?max=50&type=IN_STOCK&q=walnut+desk"]);
});

test("empty recommendations do not promote a separator-only tag into a spare slot", async t => {
  const tags = ["desk", "desks", "bowl", "shelf", "chair", "bench", "tray", "table", "---", "clock"];
  const f = fixture(t, { tags });
  await settleTags(f);
  assert.deepEqual(menu(f).map(row => row.label), ["desk", "bowl", "shelf", "chair", "bench", "tray", "table", "clock"]);
});

test("empty recommendations skip blank and repeated visible labels in a sparse list", async t => {
  const tags = ["---", "Oak-Table", "oak--table", "-oak-table-", "bowl", "bowls"];
  const f = fixture(t, { tags });
  await settleTags(f);
  assert.deepEqual(menu(f).map(row => row.label), ["Oak Table", "bowl", "bowls"]);
  f.key("Home"); f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=Oak%20Table"]);
});

test("empty recommendations reserve a spare slot for a different spelling over an identical label", async t => {
  const tags = ["oak-table", "oak--table", "desk", "desks", "shelf", "chair", "bench", "tray", "wallet", "---"];
  const f = fixture(t, { tags, mobile: true });
  await settleTags(f);
  assert.deepEqual(menu(f).map(row => row.label), [
    "oak table", "desk", "desks", "shelf", "chair", "bench", "tray", "wallet",
  ]);
});

test("empty recommendations skip blank and repeated visible labels before allocating spare slots", async t => {
  const tags = ["desk", "desks", "oak-table", "oak--table", "shelf", "chair", "bench", "tray", "clock", "---", "wallet"];
  const f = fixture(t, { tags, mobile: true });
  await settleTags(f);
  assert.deepEqual(menu(f).map(row => row.label), [
    "desk", "oak table", "shelf", "chair", "bench", "tray", "clock", "wallet",
  ]);
  f.change("W");
  assert.deepEqual(menu(f).map(row => row.label), ["W", "wallet"]);
  assert.deepEqual(f.urls, ["/api/search/popular-tags?scope=header"]);
});

test("empty recommendations skip blank labels without turning unrelated words into suggestions", async t => {
  const f = fixture(t, { tags: ["---", "-", "--"] });
  await settleTags(f);
  assert.deepEqual(menu(f), []);
  f.change("W");
  assert.deepEqual(menu(f).map(row => row.label), ["W"]);
  f.key("Enter");
  assert.deepEqual(f.pushed, ["/browse?q=W"]);
});

for (const mobile of [false, true]) {
  for (const choice of ["recent", "tag"]) {
    for (const crowded of [false, true]) {
      test(`same-label recent and recommendation: ${choice} on ${mobile ? "phone" : "keyboard"} (${crowded ? "crowded" : "sparse"})`, async t => {
        const tags = crowded ? ["desk", "desks", "bowl", "bowls", "shelf", "chair", "bench", "tray", "oak-table"] : ["oak-table"];
        const f = fixture(t, { mobile, tags });
        await settleTags(f);
        const term = "oak table";
        const filtered = "/browse?category=FURNITURE&q=oak+table";
        f.change(term);
        mousePress(f, menu(f).findIndex(row => row.kind === "smart"));
        assert.deepEqual(f.pushed, [filtered]);
        f.tick(150);
        f.navigate(filtered);
        f.change("");
        assert.deepEqual(recent.loadRecentSearches(), [{ term, href: filtered }]);

        const rows = menu(f);
        assert.deepEqual(rows.filter(row => row.label === term).map(row => [row.kind, row.section, row.href]), [
          ["recent", "Recent", filtered], ["tag", "Recommended searches", undefined],
        ]);
        const saved = f.role("option")[0];
        assert.equal(saved["aria-label"], "Recent search for oak table, Furniture");
        assert.equal(saved.children.props["aria-label"], saved["aria-label"]);
        const html = renderToStaticMarkup(saved.children.props.children);
        assert.match(html, />oak table<\/span><span class="[^"]*block[^"]*">Furniture</);
        assert.equal(f.role("option").at(-1)["aria-label"], "Search for oak table");
        const index = choice === "recent" ? 0 : rows.length - 1;
        if (mobile) {
          touchRow(f, index);
          touchRow(f, index, "onPointerUp");
          mousePress(f, index);
        } else {
          f.key(choice === "recent" ? "Home" : "End");
          assert.equal(f.input()["aria-activedescendant"], f.role("option")[index].id);
          f.key("Enter");
        }
        const href = choice === "recent" ? filtered : "/browse?q=oak%20table";
        assert.deepEqual(f.pushed, [filtered, href]);
        assert.deepEqual(recent.loadRecentSearches(), [{ term, href }]);
      });
    }
  }
}

test("recent filters describe the saved destination without changing the words or click target", t => {
  const f = fixture(t, { mobile: true });
  f.key("Escape"); f.tick(500);
  const href = "/browse?q=desk&min=19.01&max=25.90&type=IN_STOCK";
  recent.rememberRecentSearch("old search");
  recent.rememberRecentSearch("oak table", "/browse?q=oak+table");
  recent.rememberRecentSearch("unknown", "/browse?q=unknown&category=INVALID&max=broken&type=INVALID");
  recent.rememberRecentSearch("desk", href);
  const saved = recent.loadRecentSearches();
  f.input().onFocus(); f.render();
  const rows = f.role("option").slice(0, saved.length);
  assert.deepEqual(rows.map(row => row["aria-label"]), [
    "Recent search for desk, $19.01–$25.90 in stock", "Recent search for unknown",
    "Recent search for oak table", "Recent search for old search",
  ]);
  assert.match(renderToStaticMarkup(rows[0].children.props.children), />desk<.*>\$19.01–\$25.90 in stock</);
  assert.deepEqual(recent.loadRecentSearches(), saved);
  rows[0].children.props.onClick({ detail: 0 });
  assert.deepEqual(f.pushed, [href]);
  assert.deepEqual(recent.loadRecentSearches(), saved);
});

for (const source of ["browse", "home", "same"]) {
  test("Retry chosen area with price and stock before a URL report from " + source, async t => {
    const href = "/browse?max=400&type=IN_STOCK&q=No+knots+walnut+table&lat=0.12&lng=-0.24&radius=50&area=austin-tx";
    const f = fixture(t, { pathname: source === "home" ? "/" : "/browse" });
    if (source === "same") f.navigate(href);
    f.change("No knots walnut table under $400 in stock near Austin");
    f.tick(150);
    await f.answer({ areas: [austin] });
    f.key("ArrowUp"); f.key("Enter");
    assert.deepEqual(f.pushed, [href]);
    f.key("Enter");
    f.tick(500); f.input().onFocus(); f.render();
    f.role("search")[0].onSubmit({ preventDefault() {} }); f.render();
    assert.deepEqual(f.pushed, [href, href, href]);
    assert.deepEqual(recent.loadRecentSearches(), []);
    f.navigate(href);
    f.key("Enter");
    assert.equal(f.pushed.at(-1), href);
    if (source !== "same") assert.equal(f.pushed.length, 3);
    assert.equal(f.input().value, "No knots walnut table");
  });
}

test("Retry chosen destination ignores key auto-repeat and honors a new choice or edit", t => {
  const f = fixture(t);
  f.change(term); f.key("ArrowDown"); f.key("Enter");
  f.input().onKeyDown({ key: "Enter", repeat: true, nativeEvent: {}, preventDefault() {} });
  f.render();
  assert.deepEqual(f.pushed, [plain]);
  f.key("ArrowDown"); f.key("ArrowDown"); f.key("Enter");
  assert.deepEqual(f.pushed, [plain, filtered]);
  f.change("oak bowl under $25"); f.key("Enter");
  assert.equal(f.pushed.at(-1), "/browse?max=25&q=oak+bowl");
});

for (const [row, target] of [["literal", plain], ["Smart", filtered]]) {
  test("Retry chosen " + row + " destination until retyping", t => {
    const f = fixture(t);
    f.change(term); f.key("ArrowDown");
    if (row === "Smart") f.key("ArrowDown");
    f.key("Enter"); f.tick(500); f.key("Enter");
    assert.deepEqual(f.pushed, [target, target]);
    assert.deepEqual(recent.loadRecentSearches(), [{ term, href: target }]);
    f.change(""); f.change(term); f.key("Enter");
    assert.equal(f.pushed.at(-1), direct);
  });
}

for (const action of [LOCAL_ACCOUNT_STATE_CLEARED_EVENT, "grainline:blocks-changed", "Back", "Clear", "change"]) {
  test("Retry chosen destination retires on " + action, t => {
    const f = fixture(t, { pathname: "/" });
    f.change(term); f.key("ArrowDown"); f.key("ArrowDown"); f.key("Enter");
    if (action === "Clear") f.clear();
    else if (action === "Back") f.navigate("/", { popstate: true });
    else if (action === "change") f.change("oak bowl under $10");
    else { window.dispatchEvent(new Event(action)); f.render(); }
    f.key("Enter");
    const expected = action === "Clear" ? "/browse" : action === "change" ? "/browse?max=10&q=oak+bowl" : direct;
    assert.deepEqual(f.pushed, [filtered, expected]);
  });
}
