import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "../src/lib/localAccountState.ts";
import { readSuggestionJson } from "../src/lib/searchSuggestionState.ts";

const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

// Execute the real component and its handlers. Only React scheduling, the
// debounce clock, fetch and navigation are ports; this is not browser E2E.
function fixture(t, initialSearch = "") {
  const previous = Object.fromEntries(["window", "document", "fetch", "setTimeout", "clearTimeout"]
    .map(key => [key, globalThis[key]]));
  t.after(() => { Object.assign(globalThis, previous); });
  const timers = new Map(), listeners = new Map(), windowListeners = new Map(), requests = [], navigations = [];
  let timerId = 0, cursor = 0, tree, dirty = false, searchParams = new URLSearchParams(initialSearch);
  const slots = [], effects = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const schedule = (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; };
  globalThis.setTimeout = schedule;
  globalThis.clearTimeout = id => timers.delete(id);
  globalThis.window = {
    setTimeout: schedule,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: (name, callback) => windowListeners.set(name, callback),
    removeEventListener: (name, callback) => {
      if (windowListeners.get(name) === callback) windowListeners.delete(name);
    },
  };
  globalThis.document = {
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name); },
    getElementById: () => null,
  };
  globalThis.fetch = (url, init = {}) => new Promise(resolve => requests.push({ url, init, resolve }));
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
        const previousCleanup = slots[index]?.cleanup;
        slots[index] = { deps };
        effects.push(() => { previousCleanup?.(); slots[index].cleanup = callback(); });
      }
    },
  };
  const Component = loadWithStubs(process.env.BLOG_SEARCH_SOURCE ?? "src/components/BlogSearchBar.tsx", {
    react: hooks, "react/jsx-runtime": jsx,
    "next/navigation": { useRouter: () => ({ push: href => navigations.push(href) }), useSearchParams: () => searchParams },
    "@/components/icons": { Search: "Search", X: "X" },
    "@/lib/localAccountState": { LOCAL_ACCOUNT_STATE_CLEARED_EVENT },
    "@/lib/publicPaths": { publicBlogAuthorPath: id => `/blog/author/${id}` },
    "@/lib/searchSuggestionState": { readSuggestionJson },
  }).default;
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 15, "effects must converge");
      cursor = 0; dirty = false;
      tree = Component({ initialQ: searchParams.get("bq") ?? "" });
      while (effects.length) effects.shift()();
    } while (dirty);
  }
  const input = () => nodes(tree).find(node => node.type === "input");
  function key(keyName, extras = {}) {
    let prevented = false;
    input().props.onKeyDown({ key: keyName, nativeEvent: {}, ...extras, preventDefault() { prevented = true; } });
    render();
    return prevented;
  }
  render();
  return {
    input, requests, navigations, key,
    get tree() { return tree; },
    options: () => nodes(tree).filter(node => node.props?.role === "option"),
    statuses: () => nodes(tree).filter(node => node.props?.role === "status"),
    change(value) { input().props.onChange({ target: { value } }); render(); },
    focus() { input().props.onFocus(); render(); },
    clear() { nodes(tree).find(node => node.props?.["aria-label"] === "Clear search").props.onClick(); render(); },
    route(query) { searchParams = new URLSearchParams(query); render(); },
    runTimers(delay) {
      const ready = [...timers].filter(([, timer]) => timer.delay === delay);
      for (const [id, timer] of ready) { timers.delete(id); timer.callback(); }
      render();
    },
    async respond(index, data, status = 200) {
      requests[index].resolve({ ok: status >= 200 && status < 300, status, json: async () => data });
      for (let i = 0; i < 6; i++) await Promise.resolve();
      render();
    },
    submit() { nodes(tree).find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); render(); },
  };
}

const oak = { type: "post", label: "Oak story", slug: "oak-story" };
const walnut = { type: "post", label: "Walnut story", slug: "walnut-story" };
async function loadOak(f) {
  f.change("oak"); f.runTimers(300);
  await f.respond(0, { suggestions: [oak] });
  assert.equal(f.options().length, 1);
}

test("typing a different query removes the previous pointer-selectable result immediately", async t => {
  const f = fixture(t); await loadOak(f);
  f.change("walnut");
  assert.equal(f.options().length, 0);
});

test("ArrowDown and Enter cannot reselect the previous query while the next query debounces", async t => {
  const f = fixture(t); await loadOak(f);
  f.change("walnut"); f.key("ArrowDown"); f.key("Enter");
  assert.deepEqual(f.navigations, []);
  f.submit();
  assert.equal(f.navigations.at(-1), "/blog?bq=walnut&sort=relevant");
});

test("clearing cancels an in-flight answer even before its navigation commits", async t => {
  const f = fixture(t);
  f.change("oak"); f.runTimers(300); f.clear();
  assert.equal(f.requests[0].init.signal.aborted, true);
  await f.respond(0, { suggestions: [oak] });
  assert.equal(f.input().props.value, "");
  assert.equal(f.options().some(node => nodes(node).some(child => child.props?.children === "Oak story")), false);
});

test("clearing also cancels a request that has not left the debounce queue", t => {
  const f = fixture(t); f.change("oak"); f.clear(); f.runTimers(300);
  assert.equal(f.requests.length, 0);
});

test("refocusing after Escape restarts the cancelled typed query", async t => {
  const f = fixture(t); f.change("oak"); f.runTimers(300); f.key("Escape");
  f.runTimers(140); f.focus(); f.runTimers(300);
  const typed = f.requests.filter(request => request.url.includes("/suggestions?"));
  assert.equal(typed.length, 2);
  await f.respond(f.requests.indexOf(typed[1]), { suggestions: [oak] });
  assert.equal(f.options().length, 1);
});

test("a same-page navigation cannot reopen a result belonging to the previous URL query", async t => {
  const f = fixture(t); await loadOak(f);
  f.route("bq=walnut"); f.runTimers(140); f.focus();
  assert.equal(f.options().length, 0);
  f.runTimers(300);
  assert.ok(f.requests.some(request => request.url.endsWith("bq=walnut")));
});

test("non-success HTTP responses never become clickable results", async t => {
  const f = fixture(t); f.change("oak"); f.runTimers(300);
  await f.respond(0, { suggestions: [oak] }, 503);
  assert.equal(f.options().length, 0);
});

test("a failed popular-topics HTTP response remains retryable", async t => {
  const f = fixture(t); f.focus(); await f.respond(0, { error: "unavailable" }, 503);
  f.key("Escape"); f.runTimers(140); f.focus();
  assert.equal(f.requests.filter(request => request.url.includes("popular-blog-tags")).length, 2);
});

test("repeated focus coalesces an in-flight popular-topics request", t => {
  const f = fixture(t); f.focus(); f.focus();
  assert.equal(f.requests.length, 1);
});

test("first focus keeps fallback topics hidden until the owned request settles", async t => {
  const f = fixture(t);
  f.focus();
  assert.equal(f.options().length, 0);
  assert.deepEqual(f.statuses().map(node => node.props.children), ["Loading topics…"]);
  await f.respond(0, { tags: ["joinery", "finishing"] });
  assert.equal(f.statuses().length, 0);
  assert.match(JSON.stringify(f.options()[0]), /joinery/);
  assert.match(JSON.stringify(f.options()[1]), /finishing/);
});

test("failed first focus shows stable local topics instead of swapping visible rows", async t => {
  const f = fixture(t);
  f.focus();
  await f.respond(0, { error: "unavailable" }, 503);
  assert.equal(f.statuses().length, 0);
  assert.equal(f.options().length, 4);
});

test("a late superseded response cannot displace the new query's accepted result", async t => {
  const f = fixture(t); f.change("oak"); f.runTimers(300);
  f.change("walnut"); f.runTimers(300);
  await f.respond(1, { suggestions: [walnut] });
  await f.respond(0, { suggestions: [oak] });
  f.key("ArrowDown"); f.key("Enter");
  assert.deepEqual(f.navigations, ["/blog/walnut-story"]);
});

test("dismissal cannot reopen the dropdown when an old request resolves", async t => {
  const f = fixture(t); f.change("oak"); f.runTimers(300); f.key("Escape"); f.runTimers(140);
  await f.respond(0, { suggestions: [oak] });
  assert.equal(f.options().length, 0);
});

test("Enter after Escape submits the typed blog search even while the story fades", async t => {
  const f = fixture(t, "type=guide"); await loadOak(f);
  f.key("ArrowDown");
  assert.ok(f.input().props["aria-activedescendant"]);
  f.key("Escape");
  assert.equal(f.input().props["aria-expanded"], false);
  if (!f.key("Enter")) f.submit();
  assert.deepEqual(f.navigations, ["/blog?type=guide&bq=oak&sort=relevant"]);
});

test("Escape retires the keyboard choice before the closing animation finishes", async t => {
  const f = fixture(t); await loadOak(f);
  f.key("ArrowDown"); f.key("Escape");
  assert.equal(f.input().props["aria-activedescendant"], undefined);
  assert.equal(f.options().some(option => option.props["aria-selected"]), false);
  assert.equal(f.key("Home"), false);
  assert.equal(f.key("End"), false);
  assert.equal(f.key("Enter"), false);
  assert.deepEqual(f.navigations, []);
});

for (const [arrow, slug] of [["ArrowDown", "oak-story"], ["ArrowUp", "walnut-story"]]) {
  for (const timing of ["during", "after"]) {
    test(`${arrow} selects the right cached story ${timing} dismissal`, async t => {
      const f = fixture(t);
      f.change("wood"); f.runTimers(300);
      await f.respond(0, { suggestions: [oak, walnut] });
      f.key(arrow); f.key("Escape");
      if (timing === "after") {
        f.runTimers(140);
        assert.equal(f.options().length, 0);
      }
      f.key(arrow); f.runTimers(140);
      assert.equal(f.key("Enter"), true);
      assert.deepEqual(f.navigations, ["/blog/" + slug]);
      assert.equal(f.requests.length, 1);
    });
  }
}

test("reopening cached popular topics selects only the requested topic", async t => {
  const f = fixture(t, "type=guide");
  f.focus(); await f.respond(0, { tags: ["joinery", "finishing"] });
  f.key("ArrowDown"); f.key("Escape"); f.runTimers(140);
  assert.equal(f.options().length, 0);
  f.key("ArrowUp");
  assert.equal(f.key("Enter"), true);
  assert.deepEqual(f.navigations, ["/blog?type=guide&bq=finishing&sort=relevant"]);
  assert.equal(f.requests.length, 1);
});

for (const key of ["ArrowDown", "ArrowUp"]) {
  test(`${key} reopens a completed list during its closing animation`, async t => {
    const f = fixture(t); await loadOak(f);
    f.key("Escape"); f.key(key); f.runTimers(140);
    assert.equal(f.input().props["aria-expanded"], true);
    assert.equal(f.options().length, 1);
  });
}

test("refocusing a completed query reuses its matching results without another request", async t => {
  const f = fixture(t); await loadOak(f); f.key("Escape"); f.runTimers(140); f.focus();
  assert.equal(f.requests.length, 1);
  assert.equal(f.options().length, 1);
});

test("a failed suggestion request is retryable without editing the query", async t => {
  const f = fixture(t); f.change("oak"); f.runTimers(300);
  await f.respond(0, { error: "unavailable" }, 503);
  f.focus(); f.runTimers(300);
  assert.equal(f.requests.length, 2);
  await f.respond(1, { suggestions: [oak] });
  assert.equal(f.options().length, 1);
});

test("IME confirmation does not select a highlighted result", async t => {
  const f = fixture(t); await loadOak(f); f.key("ArrowDown");
  assert.equal(f.key("Enter", { nativeEvent: { isComposing: true } }), false);
  assert.deepEqual(f.navigations, []);
});

test("a shorter query aborts the previous request and never offers its answer", async t => {
  const f = fixture(t); f.change("oak"); f.runTimers(300); f.change("o");
  assert.equal(f.requests[0].init.signal.aborted, true);
  await f.respond(0, { suggestions: [oak] });
  assert.equal(f.options().length, 0);
});

for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
  test(`modified navigation keys preserve native ${modifier} behavior`, async t => {
    const f = fixture(t); await loadOak(f);
    for (const key of ["ArrowUp", "ArrowDown", "Home", "End"]) assert.equal(f.key(key, { [modifier]: true }), false);
  });
}

test("ordinary keyboard selection still opens the matched story", async t => {
  const f = fixture(t); await loadOak(f);
  assert.equal(f.key("ArrowDown"), true); assert.equal(f.key("Enter"), true);
  assert.deepEqual(f.navigations, ["/blog/oak-story"]);
});

test("ordinary pointer selection keeps a chosen blog type for topic destinations", async t => {
  const f = fixture(t, "type=guide"); f.change("oak"); f.runTimers(300);
  await f.respond(0, { suggestions: [{ type: "tag", label: "oak", tag: "oak" }] });
  nodes(f.options()[0]).find(node => node.type === "button").props.onMouseDown({ preventDefault() {} });
  assert.deepEqual(f.navigations, ["/blog?type=guide&tags=oak"]);
});

for (const sort of ["newest", "alpha", "relevant", "unsupported"]) {
  test("editing blog keywords keeps filters, resets the page and honors sort " + sort, t => {
    const f = fixture(t, "type=GIFT_GUIDE&tags=oak,wood-turning&author=maker&page=3&bq=oak&sort=" + sort + "&other=drop");
    f.change(" repair "); f.submit();
    const filters = "/blog?type=GIFT_GUIDE&tags=oak%2Cwood-turning&author=maker";
    const edited = filters + "&bq=repair&sort=" + (sort === "unsupported" ? "relevant" : sort);
    assert.deepEqual(f.navigations, [edited]);
    f.route(edited.split("?")[1]); f.clear();
    assert.deepEqual(f.navigations, [edited, filters]);
    assert.equal(f.input().props.value, "");
  });
}

test("clearing unsent words leaves the current stories and page alone", t => {
  const f = fixture(t, "tags=oak&author=maker&page=3");
  f.change("paint"); f.clear();
  assert.equal(f.input().props.value, "");
  assert.deepEqual(f.navigations, []);
});

test("clearing a submitted search before navigation still removes those words", t => {
  const f = fixture(t, "tags=oak&author=maker&page=3");
  f.change("repair"); f.submit(); f.clear();
  assert.deepEqual(f.navigations, [
    "/blog?tags=oak&author=maker&bq=repair&sort=relevant", "/blog?tags=oak&author=maker",
  ]);
});

test("choosing a topic suggestion still starts a fresh topic within this story type", async t => {
  const f = fixture(t, "type=GIFT_GUIDE&tags=oak&author=maker&sort=alpha&page=3");
  f.change("lat"); f.runTimers(300);
  await f.respond(0, { suggestions: [{ type: "tag", label: "lathe", tag: "lathe" }] });
  f.key("ArrowDown"); f.key("Enter");
  assert.deepEqual(f.navigations, ["/blog?type=GIFT_GUIDE&tags=lathe"]);
});

test("choosing the current topic clears an unsubmitted keyword even without a URL change", async t => {
  const f = fixture(t, "type=GIFT_GUIDE&tags=oak");
  f.change("oa"); f.runTimers(300);
  await f.respond(0, { suggestions: [{ type: "tag", label: "oak", tag: "oak" }] });
  f.key("ArrowDown"); f.key("Enter"); f.runTimers(140);
  assert.deepEqual(f.navigations, ["/blog?type=GIFT_GUIDE&tags=oak"]);
  assert.equal(f.input().props.value, "");
});

async function blogPage(blogPost) {
  return loadWithStubs("src/app/blog/page.tsx", {
    "react/jsx-runtime": jsx,
    "next/link": { default: "link" },
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@prisma/client": { BlogPostType: { GIFT_GUIDE: "GIFT_GUIDE" } },
    "@/lib/db": { prisma: { blogPost } },
    "@/lib/popularBlogTags": { getPopularBlogTagRows: async () => [] },
    "@/lib/queryParams": await import("../src/lib/queryParams.ts"),
    "@/lib/blogVisibility": { publicBlogPostWhere: where => where, publicBlogAuthorPresentation: () => ({ name: "Maker" }) },
    "@/lib/blocks": { getBlockedIdsFor: async () => ({ blockedUserIds: [], blockedSellerIds: [] }) },
    "@/lib/blog": { BLOG_TYPE_LABELS: {}, BLOG_TYPE_COLORS: {} },
  }).default;
}

test("a maker filter remains removable and paging keeps the explicit newest order", async () => {
  const page = await blogPage({
    count: async () => 25,
    findMany: async () => [{ id: "a", slug: "a", type: "GIFT_GUIDE", tags: [] }],
  });
  const search = { bq: "repair", sort: "newest", tags: "oak", type: "GIFT_GUIDE", author: "maker", page: "2" };
  const child = page({ searchParams: Promise.resolve(search) }).props.children;
  const links = nodes(await child.type(child.props)).filter(n => n.type === "link");
  const params = href => Object.fromEntries(new URL(href, "https://example.test").searchParams);
  const pageLinks = links.map(n => params(n.props.href));
  assert.deepEqual(pageLinks.find(p => p.page === "3"), { ...search, page: "3" });
  const remove = links.find(n => String(n.props.children).includes("Remove maker filter"));
  assert.ok(remove);
  assert.deepEqual(params(remove.props.href), { bq: "repair", sort: "newest", tags: "oak", type: "GIFT_GUIDE" });
});

test("empty blog distinguishes retained filters from a workshop with no stories yet", async () => {
  const page = await blogPage({ count: async () => 0, findMany: async () => [] });
  const filtered = "No posts match these filters.";
  for (const [search, expected] of [
    [{}, "The first workshop stories are coming soon."],
    [{ type: "GIFT_GUIDE" }, "No posts of this type yet."],
    [{ bq: "repair", sort: "newest", tags: "oak" }, 'No posts found for "repair"'],
    [{ tags: "oak", author: "maker" }, filtered],
    [{ tags: "oak" }, filtered],
    [{ author: "maker" }, filtered],
    [{ type: "GIFT_GUIDE", author: "maker" }, filtered],
  ]) {
    const child = page({ searchParams: Promise.resolve(search) }).props.children;
    const paragraphs = nodes(await child.type(child.props)).filter(n => n.type === "p");
    assert.ok(paragraphs.some(n => n.props.children === expected), JSON.stringify(search));
  }
});

test("a partial Blog suggestion is immediately selectable, then retries on reopening", async t => {
  const f = fixture(t, "type=GIFT_GUIDE&tags=ash&author=maker&page=3&sort=alpha");
  f.change("oak"); f.runTimers(300);
  await f.respond(0, { partial: true, suggestions: [oak] });
  f.key("ArrowDown");
  assert.ok(f.input().props["aria-activedescendant"]);
  f.key("Escape"); f.runTimers(140);
  f.key("ArrowDown"); f.runTimers(300);
  assert.equal(f.requests.length, 2);
  assert.equal(f.options().length, 0);
  await f.respond(1, { suggestions: [oak, { type: "tag", label: "oak", tag: "oak" }] });
  assert.equal(f.options().length, 2);
  f.key("Escape"); f.runTimers(140); f.focus(); f.runTimers(300);
  assert.equal(f.requests.length, 2);
  f.key("ArrowUp"); f.key("Enter");
  assert.deepEqual(f.navigations, ["/blog?type=GIFT_GUIDE&tags=oak"]);
});

test("an unavailable topic section cannot change a literal search and its filters", async t => {
  const f = fixture(t, "type=GIFT_GUIDE&tags=ash&author=maker&page=3&sort=alpha");
  f.change("oak"); f.runTimers(300);
  await f.respond(0, { partial: true, suggestions: [] });
  assert.equal(f.options().length, 0);
  f.submit();
  assert.deepEqual(f.navigations, ["/blog?type=GIFT_GUIDE&tags=ash&author=maker&bq=oak&sort=alpha"]);
});

test("a topic still opens within the current type when another section fails", async t => {
  const f = fixture(t, "type=GIFT_GUIDE&tags=ash&author=maker&page=3&sort=alpha");
  f.change("oak"); f.runTimers(300);
  await f.respond(0, { partial: true, suggestions: [{ type: "tag", label: "oak", tag: "oak" }] });
  f.key("ArrowDown"); f.key("Enter");
  assert.deepEqual(f.navigations, ["/blog?type=GIFT_GUIDE&tags=oak"]);
});

for (const action of ["dismiss", "new words"]) {
  test("a late partial Blog answer stays retired after " + action, async t => {
    const f = fixture(t);
    f.change("oak"); f.runTimers(300);
    if (action === "dismiss") {
      f.key("Escape"); f.runTimers(140);
    } else {
      f.change("walnut"); f.runTimers(300);
      await f.respond(1, { suggestions: [walnut] });
    }
    await f.respond(0, { partial: true, suggestions: [oak] });
    assert.equal(f.requests[0].init.signal.aborted, true);
    if (action === "dismiss") {
      assert.equal(f.options().length, 0);
      assert.equal(f.input().props.value, "oak");
      assert.equal(f.input().props["aria-expanded"], false);
    } else {
      f.key("Escape"); f.runTimers(140); f.focus(); f.runTimers(300);
      assert.equal(f.requests.length, 2);
      f.key("ArrowDown"); f.key("Enter");
      assert.deepEqual(f.navigations, ["/blog/walnut-story"]);
    }
  });
}

test("a failed Blog lookup retries on focus, but a genuine empty answer stays complete", async t => {
  const f = fixture(t, "type=GIFT_GUIDE&tags=ash&author=maker&page=3&sort=newest");
  f.change("oak repair"); f.runTimers(300);
  await f.respond(0, { partial: true, suggestions: [] });
  assert.equal(f.options().length, 0);
  f.focus(); f.runTimers(300);
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].url, f.requests[0].url);
  assert.equal(f.input().props.value, "oak repair");
  await f.respond(1, { suggestions: [] });
  f.focus(); f.runTimers(300);
  assert.equal(f.requests.length, 2);
  f.submit();
  assert.deepEqual(f.navigations, ["/blog?type=GIFT_GUIDE&tags=ash&author=maker&bq=oak+repair&sort=newest"]);
});

test("editing text during a retry keeps the newer text and choice", async t => {
  const f = fixture(t);
  f.change("oak"); f.runTimers(300);
  await f.respond(0, { partial: true, suggestions: [oak] });
  f.key("Escape"); f.runTimers(140); f.focus(); f.runTimers(300);
  f.change("walnut"); f.runTimers(300);
  await f.respond(2, { suggestions: [walnut] });
  await f.respond(1, { suggestions: [oak] });
  assert.equal(f.input().props.value, "walnut");
  assert.equal(f.options().length, 1);
  f.key("ArrowDown"); f.key("Enter");
  assert.deepEqual(f.navigations, ["/blog/walnut-story"]);
});

for (const failure of ["stories", "tags", "authors", "verify", "blocks", "identity", "all", "one author", null]) {
  test("Blog suggestions preserve working sections and require block checks: " + (failure ?? "complete"), async () => {
    const reads = [], logs = [];
    const read = (kind, result) => async () => {
      reads.push(kind);
      if (failure === kind || (failure === "all" && kind !== "blocks")) throw new Error("synthetic lookup failure");
      return result;
    };
    const { GET } = loadWithStubs("src/app/api/blog/search/suggestions/route.ts", {
      "@/lib/searchSuggestionState": await import("../src/lib/searchSuggestionState.ts"),
      "@/lib/searchSuggestionResults": await import("../src/lib/searchSuggestionResults.ts"),
      "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }), getIP: () => "" },
      "@/lib/privateResponse": { privateJson: value => value },
      "@/lib/serverErrorLogger": { logServerError: (error, context) => logs.push([error.message, context]) },
      "@clerk/nextjs/server": { auth: async () => ({ userId: failure === "identity" ? "account" : null }) },
      "@/lib/ensureUser": { ensureUserByClerkId: read("identity") },
      "@/lib/sanitize": { normalizeDisplayNameForLookup: text => text },
      "@/lib/blocks": { getBlockedIdsFor: read("blocks", { blockedUserIds: new Set(), blockedSellerIds: [] }) },
      "@/lib/db": { prisma: { $transaction: read("stories", [{ title: "Oak story", slug: "oak-story" }]) } },
      "@/lib/popularBlogTags": { getPopularBlogTags: read("tags", ["oak"]) },
      "@/lib/sellerProfilePublicAccess": {
        sellerPublicNameSuggestions: read("authors", [
          { id: "maker", displayName: "Oak Works" },
          ...(failure === "one author" ? [
            { id: "unavailable", displayName: "Oak Studio" },
            { id: "unpublished", displayName: "Oak Garage" },
          ] : []),
        ]),
        sellerPublicBlogAuthor: async id => {
          if (id === "unavailable") throw new Error("synthetic lookup failure");
          return read("verify", id === "maker" ? { id, displayName: "Oak Works" } : null)();
        },
      },
    });
    const get = () => GET({ nextUrl: { searchParams: new URLSearchParams({ bq: "oak" }) } });
    if (failure === "blocks" || failure === "identity") {
      await assert.rejects(get, /synthetic lookup failure/);
      assert.deepEqual(reads, [failure]);
      return;
    }
    const result = await get();
    assert.equal(Boolean(result.partial), Boolean(failure));
    const expected = failure === "all" ? [] : ["post", "tag", "author"].filter((_, i) =>
      ["stories", "tags", "authors"][i] !== failure && !(i === 2 && failure === "verify"));
    assert.deepEqual(result.suggestions.map(item => item.type), expected);
    if (failure === "one author") {
      assert.deepEqual(result.suggestions.filter(s => s.type === "author").map(s => s.sellerProfileId), ["maker"]);
    }
    assert.equal(logs.length, failure === "all" ? 3 : failure ? 1 : 0);
    assert.doesNotMatch(JSON.stringify(logs), /synthetic lookup failure|oak/i);
  });
}
