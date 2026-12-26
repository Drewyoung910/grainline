import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as recent from "../src/lib/recentSearches.ts";
import * as smart from "../src/lib/smartSearch.ts";
import * as results from "../src/lib/searchSuggestionResults.ts";
import * as presentation from "../src/lib/searchSuggestionPresentation.ts";
import * as requests from "../src/lib/searchSuggestionState.ts";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "../src/lib/localAccountState.ts";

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
function fixture(t, { mobile = false, history = false, pathname = "/browse" } = {}) {
  const previous = { window: globalThis.window, document: globalThis.document };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stored = new Map(), pending = [], pushed = [];
  globalThis.window = Object.assign(new EventTarget(), {
    setTimeout, clearTimeout,
    location: { search: "" },
    localStorage: {
      getItem: key => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: key => stored.delete(key),
    },
  });
  globalThis.document = Object.assign(new EventTarget(), { getElementById: () => null });
  if (history) recent.rememberRecentSearch("old search");
  t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    if (!url.includes("?q=")) return Response.json({ tags: ["wood"], recent: [] });
    return new Promise((resolve, reject) => pending.push({ resolve, reject, signal }));
  });

  let cursor, dirty, tree;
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
    "@/hooks/useUnsavedChangesGuard": guard,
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
      tree = nodes(SearchBar({ autoFocus: mobile }));
      while (effects.length) effects.shift()();
    } while (dirty);
  }
  const input = () => tree.find(node => node.type === "input").props;
  const role = role => tree.filter(node => node.props.role === role).map(node => node.props);
  render();
  input().onFocus();
  render();
  return {
    input, role, pushed, pending, render, guard,
    change(value) { input().onChange({ target: { value } }); render(); },
    key(key) { input().onKeyDown({ key, nativeEvent: {}, preventDefault() {} }); render(); },
    tick(ms) { t.mock.timers.tick(ms); render(); },
    async answer(data) {
      const request = pending.shift();
      if (data instanceof Error) request.reject(data);
      else request.resolve(Response.json(data));
      await new Promise(resolve => setImmediate(resolve));
      render();
    },
  };
}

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
  const f = fixture(t, { history: true, pathname: "/dashboard/blog/new" });
  window.history = { state: null };
  let prompts = 0;
  window.confirm = () => { prompts++; return false; };
  f.guard.useUnsavedChangesGuard({ isDirty: () => true, message: "Discard this draft?" });
  f.key("ArrowDown");
  f.key("ArrowDown");
  f.key("Enter");
  assert.equal(prompts, 0);
  assert.deepEqual(recent.loadRecentSearches(), []);
  assert.deepEqual(f.pushed, []);
});

test("Enter during the Escape fade cannot activate Clear recent searches", t => {
  const f = fixture(t, { history: true });
  f.key("ArrowDown");
  f.key("ArrowDown");
  assert.equal(f.role("option")[1]["aria-selected"], true);
  f.key("Escape");
  assert.equal(f.input()["aria-expanded"], false);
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
