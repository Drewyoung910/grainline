import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.FEED_TARGET_SOURCE_ROOT ?? process.cwd();
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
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

// Actual component, effects, response ownership and target-search handlers.
// Explicit hooks/HTTP/observer ports are not native scroll or API/DB proof.
function fixture(t, query = "broadcast=old-update") {
  const slots = [], effects = [], requests = [];
  let cursor = 0, dirty = false, tree, params = new URLSearchParams(query), active = true;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], next => {
        if (!active) return;
        const value = typeof next === "function" ? next(slots[index]) : next;
        if (!Object.is(value, slots[index])) dirty = true;
        slots[index] = value;
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useCallback(fn, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) slots[index] = { fn, deps };
      return slots[index].fn;
    },
    useEffect(fn, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) {
        const cleanup = slots[index]?.cleanup; slots[index] = { deps };
        effects.push(() => { cleanup?.(); slots[index].cleanup = fn(); });
      }
    },
  };
  const previousFetch = globalThis.fetch, previousObserver = globalThis.IntersectionObserver;
  globalThis.fetch = (url, options) => new Promise((resolve, reject) => {
    requests.push({ url, options, resolve, reject });
    options.signal.addEventListener(
      "abort",
      () => reject(options.signal.reason ?? new DOMException("Aborted", "AbortError")),
      { once: true },
    );
  });
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
  const Feed = loadWithStubs(resolve(root, "src/app/account/feed/FeedClient.tsx"), {
    react: hooks, "react/jsx-runtime": jsx, "next/navigation": { useSearchParams: () => params },
    "next/link": { default: "link" }, "@/components/RouteSkeletons": { FeedSkeleton: "feed-skeleton" },
    "@/components/WorkspacePageHeader": { default: "page-header" },
    "@/lib/publicPaths": { publicListingPath: id => `/listing/${id}`, publicSellerPath: id => `/seller/${id}` },
  }).default;
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 20, "feed effects must converge");
      cursor = 0; dirty = false; tree = Feed();
      while (effects.length) effects.shift()();
    } while (dirty);
    return tree;
  }
  t.after(() => {
    active = false;
    for (const slot of slots) slot?.cleanup?.();
    globalThis.fetch = previousFetch; globalThis.IntersectionObserver = previousObserver;
  });
  render();
  return {
    requests, render, tree: () => tree, text: () => text(tree),
    query(value) { params = new URLSearchParams(value); render(); },
    async respond(index, data, ok = true) {
      assert.ok(requests[index], `request ${index} must actually have started`);
      requests[index].resolve({ ok, json: async () => data });
      await new Promise(resolve => setImmediate(resolve)); render();
    },
  };
}
const empty = { items: [], nextCursor: null, hasMore: false };
const listing = { kind: "listing", id: "oak", title: "Oak table", date: "2026-12-08T00:00:00Z" };
const update = { kind: "broadcast", id: "new-update" };
const firstPage = "/api/account/feed?limit=20";
const cards = f => nodes(f.tree()).filter(node => node.props?.item).map(node => node.props.item.id);

test("linked feed retains its skeleton until the initial response arrives", t => {
  const f = fixture(t); assert.equal(f.tree().type, "feed-skeleton");
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].url, "/api/account/feed?limit=20");
});
test("an empty linked feed explains the unavailable shop update instead of a generic empty state", async t => {
  const f = fixture(t); await f.respond(0, empty);
  assert.match(f.text(), /Shop update unavailable/);
  assert.match(f.text(), /That shop update isn't in your feed.*90 days old or no longer available/);
  assert.doesNotMatch(f.text(), /Your feed is empty|Nothing new yet|Finding that/);
  assert.equal(nodes(f.tree()).find(node => node.type === "link").props.href, "/map");
  assert.equal(f.requests.length, 1, "an exhausted feed is not retried automatically");
});
test("linked empty state keeps the server's useful eligibility explanation too", async t => {
  const f = fixture(t); await f.respond(0, { ...empty, message: "The makers you follow are not currently selling." });
  assert.match(f.text(), /That shop update isn't in your feed/);
  assert.match(f.text(), /makers you follow are not currently selling/);
});
for (const message of [undefined, "There have been no updates in the past 90 days."]) {
  test(`plain empty feed preserves its existing ${message ? "window explanation" : "follow-makers invitation"}`, async t => {
    const f = fixture(t, ""); await f.respond(0, { ...empty, message });
    assert.match(f.text(), message ? /Nothing new yet/ : /Your feed is empty/);
    assert.match(f.text(), message ? /past 90 days/ : /Follow some makers/);
    assert.doesNotMatch(f.text(), /Shop update unavailable|That shop update/);
  });
}
test("clearing the target on an already empty feed updates the explanation without refetching", async t => {
  const f = fixture(t); await f.respond(0, empty); assert.match(f.text(), /Shop update unavailable/);
  f.query(""); assert.match(f.text(), /Your feed is empty/); assert.doesNotMatch(f.text(), /That shop update/);
  assert.equal(f.requests.length, 1);
});
test("a new link on an empty feed checks the first page once, even after exhaustion", async t => {
  const f = fixture(t, "");
  await f.respond(0, empty);
  f.query("broadcast=new-update");
  f.query("broadcast=new-update&other=1");
  assert.deepEqual(f.requests.map(request => request.url), [firstPage, firstPage]);
  assert.match(f.text(), /Finding that shop update/);
  assert.doesNotMatch(f.text(), /unavailable|isn't in your feed|Your feed is empty/);
  await f.respond(1, { ...empty, items: [update] });
  assert.deepEqual(cards(f), [update.id]);
  assert.doesNotMatch(f.text(), /Finding that|isn't in your feed/);
  f.query("");
  f.query("broadcast=new-update");
  assert.equal(f.requests.length, 2, "a loaded update needs no refresh");
});
test("a failed refresh keeps exhausted cards and Retry starts at the top", async t => {
  const f = fixture(t);
  await f.respond(0, { ...empty, items: [listing] });
  f.query("broadcast=new-update");
  assert.equal(f.requests.length, 2);
  assert.deepEqual(cards(f), [listing.id]);
  assert.doesNotMatch(f.text(), /isn't in your feed|all caught up/);
  await f.respond(1, null, false);
  assert.match(f.text(), /Failed to load feed.*Retry/);
  assert.doesNotMatch(f.text(), /isn't in your feed|all caught up/);
  assert.deepEqual(cards(f), [listing.id]);
  assert.equal(f.requests.length, 2);
  const retry = nodes(f.tree()).find(node => node.type === "button" && text(node) === "Retry");
  retry.props.onClick(); retry.props.onClick(); f.render();
  assert.deepEqual(f.requests.map(request => request.url), [firstPage, firstPage, firstPage]);
  await f.respond(2, { items: [listing], hasMore: true, nextCursor: "fresh:cursor" });
  assert.deepEqual(cards(f), [listing.id], "the replacement page must not duplicate cards");
  assert.equal(f.requests[3].url, firstPage + "&cursor=fresh%3Acursor");
  await f.respond(3, { ...empty, items: [update] });
  assert.deepEqual(cards(f), [listing.id, update.id]);
  assert.doesNotMatch(f.text(), /Finding that|isn't in your feed|Failed to load feed/);
});
test("a new link supersedes in-flight history and late data cannot overwrite the fresh feed", async t => {
  const f = fixture(t);
  await f.respond(0, { items: [listing], hasMore: true, nextCursor: "old" });
  assert.equal(f.requests[1].url, firstPage + "&cursor=old");
  let finishOldPage;
  f.requests[1].resolve({ ok: true, json: () => new Promise(resolve => { finishOldPage = resolve; }) });
  await new Promise(resolve => setImmediate(resolve));
  f.query("broadcast=new-update");
  assert.equal(f.requests[1].options.signal.aborted, true);
  assert.equal(f.requests.length, 3);
  assert.equal(f.requests[2].url, firstPage);
  assert.deepEqual(cards(f), [listing.id]);
  await f.respond(2, { ...empty, items: [update] });
  finishOldPage({ ...empty, items: [listing] });
  await new Promise(resolve => setImmediate(resolve)); f.render();
  assert.deepEqual(cards(f), [update.id]);
  assert.doesNotMatch(f.text(), /Failed to load feed|isn't in your feed|Finding that/);
  assert.equal(f.requests.length, 3);
});
test("a new link resets the page budget and never retries a previous search cursor", async t => {
  const f = fixture(t);
  const page = n => ({ items: [{ ...listing, id: `item-${n}` }], hasMore: true, nextCursor: `page-${n + 1}` });
  for (let n = 0; n <= 10; n++) await f.respond(n, page(n));
  assert.equal(f.requests.length, 11);
  f.query("broadcast=new-update");
  assert.equal(f.requests[11]?.url, firstPage);
  await f.respond(11, null, false);
  nodes(f.tree()).find(node => node.type === "button" && text(node) === "Retry").props.onClick();
  f.render();
  assert.equal(f.requests[12]?.url, firstPage);
  for (let n = 0; n <= 10; n++) await f.respond(12 + n, page(n));
  assert.equal(f.requests.length, 23);
  assert.equal(cards(f).length, 11);
  assert.match(f.text(), /isn't among the latest posts/);
});
test("reopening a link during the initial load supersedes the pending first page", async t => {
  const f = fixture(t, "");
  f.query("broadcast=new-update");
  assert.equal(f.requests[0].options.signal.aborted, true);
  f.query("");
  assert.equal(f.requests.length, 2);
  f.query("broadcast=new-update");
  assert.equal(f.requests[1].options.signal.aborted, true);
  assert.deepEqual(f.requests.map(request => request.url), [firstPage, firstPage, firstPage]);
  await f.respond(2, { ...empty, items: [update] });
  assert.deepEqual(cards(f), [update.id]);
  assert.doesNotMatch(f.text(), /Failed to load feed|isn't in your feed|Finding that/);
});
test("choosing a loaded card or clearing the link cancels a pending refresh", async t => {
  const f = fixture(t, "");
  await f.respond(0, { ...empty, items: [update] });
  for (const query of ["broadcast=new-update", ""]) {
    f.query("broadcast=unseen");
    const refresh = f.requests.at(-1);
    f.query(query);
    assert.equal(refresh.options.signal.aborted, true);
    await new Promise(resolve => setImmediate(resolve)); f.render();
    assert.deepEqual(cards(f), [update.id]);
    assert.doesNotMatch(f.text(), /Finding that|Loading more|Failed to load feed/);
  }
  assert.equal(f.requests.length, 3);
});
test("a nonempty exhausted feed uses the same unavailable explanation alongside its cards", async t => {
  const f = fixture(t); await f.respond(0, { ...empty, items: [listing] });
  assert.match(f.text(), /That shop update isn't in your feed.*90 days/);
  assert.equal(nodes(f.tree()).filter(node => node.props?.item?.id === "oak").length, 1);
  assert.match(f.text(), /all caught up/);
});
test("a found linked update has no unavailable or still-searching message", async t => {
  const f = fixture(t); await f.respond(0, { ...empty, items: [{ kind: "broadcast", id: "old-update" }] });
  assert.doesNotMatch(f.text(), /unavailable|isn't in your feed|Finding that/);
  assert.equal(nodes(f.tree()).filter(node => node.props?.item?.id === "old-update").length, 1);
  assert.equal(f.requests.length, 1);
});
test("an unfinished linked search does not flash the generic empty state before its next page", async t => {
  const f = fixture(t); await f.respond(0, { ...empty, hasMore: true, nextCursor: "next:page" });
  assert.match(f.text(), /Finding that shop update/);
  assert.doesNotMatch(f.text(), /Your feed is empty|Shop update unavailable/);
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].url, "/api/account/feed?limit=20&cursor=next%3Apage");
  await f.respond(1, empty); assert.match(f.text(), /Shop update unavailable/);
});
test("a failed linked request retains Retry rather than pretending the update is unavailable", async t => {
  const f = fixture(t); await f.respond(0, null, false);
  assert.match(f.text(), /Failed to load feed/); assert.doesNotMatch(f.text(), /Shop update unavailable|Your feed is empty/);
  assert.equal(f.requests.length, 1);
  nodes(f.tree()).find(node => node.type === "button" && text(node) === "Retry").props.onClick(); f.render();
  assert.equal(f.requests.length, 2);
  await f.respond(1, empty); assert.match(f.text(), /Shop update unavailable/);
});
test("the bounded nonempty search still distinguishes more pages from an exhausted feed", async t => {
  const f = fixture(t);
  for (let page = 0; page <= 10; page += 1) {
    await f.respond(page, { items: [{ ...listing, id: `piece-${page}` }], hasMore: true, nextCursor: `page-${page + 1}` });
  }
  assert.equal(f.requests.length, 11);
  assert.match(f.text(), /isn't among the latest posts.*Scroll on to look further back/);
  assert.doesNotMatch(f.text(), /90 days old or no longer available|Finding that/);
});

test("same-tick Retry clicks own one request instead of replacing an in-flight page", async t => {
  const f = fixture(t, "");
  await f.respond(0, null, false);
  const retry = nodes(f.tree()).find(node => node.type === "button" && text(node) === "Retry");
  retry.props.onClick();
  retry.props.onClick();
  f.render();
  assert.equal(f.requests.length, 2);
  await f.respond(1, empty);
  assert.match(f.text(), /Your feed is empty/);
});

test("a repeated cursor keeps confirmed cards and stops the automatic page loop", async t => {
  const f = fixture(t);
  const page = { items: [listing], hasMore: true, nextCursor: "same-page" };
  await f.respond(0, page);
  await f.respond(1, page);
  assert.equal(f.requests.length, 2);
  assert.equal(nodes(f.tree()).filter(node => node.props?.item?.id === "oak").length, 1);
  assert.match(f.text(), /Failed to load feed.*Retry/);
});

test("a stalled initial request exits the skeleton and can be retried", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t, "");
  t.mock.timers.tick(15_000);
  await new Promise(resolve => setImmediate(resolve));
  f.render();
  assert.match(f.text(), /Failed to load feed.*Retry/);
  const retry = nodes(f.tree()).find(node => node.type === "button" && text(node) === "Retry");
  retry.props.onClick();
  f.render();
  await f.respond(1, empty);
  assert.match(f.text(), /Your feed is empty/);
});
