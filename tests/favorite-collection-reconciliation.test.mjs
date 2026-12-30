import assert from "node:assert/strict";
import { resolve } from "node:path";
import * as viewer from "../src/lib/renderedAccountPrecondition.ts";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.FAVORITE_COLLECTION_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) };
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
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Actual components with explicit React commits and response/event ports.
// No account, API, relationship row or browser/provider state is mutated.
function renderer() {
  let active;
  const hooks = {
    createContext: () => ({ Provider: "context-provider" }),
    useContext() { const owner = active; return (...args) => owner.management.push(args); },
    useState(initial) {
      const owner = active, index = owner.cursor++;
      if (!(index in owner.slots)) owner.slots[index] = typeof initial === "function" ? initial() : initial;
      return [owner.slots[index], value => {
        const next = typeof value === "function" ? value(owner.slots[index]) : value;
        if (!Object.is(next, owner.slots[index])) { owner.slots[index] = next; owner.dirty = true; }
      }];
    },
    useRef(initial) { const index = active.cursor++; return active.slots[index] ??= { current: initial }; },
    useMemo(create, deps) {
      const index = active.cursor++, previous = active.slots[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) active.slots[index] = { deps, value: create() };
      return active.slots[index].value;
    },
    useEffect(create, deps) {
      const owner = active, index = owner.cursor++, previous = owner.slots[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) owner.effects.push(() => {
        previous?.cleanup?.(); owner.slots[index] = { deps, cleanup: create() };
      });
    },
    useTransition() {
      const owner = active, [pending, setPending] = hooks.useState(false);
      return [pending, callback => {
        setPending(true);
        const result = Promise.resolve(callback()).finally(() => setPending(false));
        owner.transitions.push(result);
      }];
    },
  };
  hooks.useCallback = (callback, deps) => hooks.useMemo(() => callback, deps);
  function mount(Component, props) {
    const owner = { slots: [], transitions: [], management: [], props, tree: null };
    owner.render = (next = owner.props) => {
      owner.props = next;
      for (let turn = 0; turn < 15; turn += 1) {
        active = owner; owner.cursor = 0; owner.dirty = false; owner.effects = [];
        owner.tree = Component(owner.props);
        if (owner.dirty) continue;
        owner.effects.forEach(effect => effect());
        if (!owner.dirty) return owner.tree;
      }
      assert.fail("collection fixture did not settle");
    };
    owner.unmount = () => { for (const slot of [...owner.slots].reverse()) slot?.cleanup?.(); };
    owner.render(); return owner;
  }
  return { hooks, mount };
}

function favorites(t, initialSaved = false) {
  const originals = { fetch: globalThis.fetch, window: globalThis.window, error: console.error };
  const events = new EventTarget(), requests = [], pushes = [], toasts = [], errors = [];
  globalThis.window = events;
  window.location = new URL("https://thegrainline.com/listing/oak?variantIds=large");
  globalThis.fetch = (url, options) => { const response = deferred(); requests.push({ url, options, ...response }); return response.promise; };
  console.error = (...args) => errors.push(args);
  const r = renderer();
  const feedback = loadWithStubs(resolve("src/lib/favoriteFeedback.ts"));
  const returns = loadWithStubs(resolve("src/lib/internalReturnUrl.ts"), { "./appBaseUrl.ts": { APP_BASE_URL: "https://thegrainline.com" } });
  const { default: FavoriteButton } = loadWithStubs(source("src/components/FavoriteButton.tsx"), {
    react: r.hooks, "react/jsx-runtime": jsx,
    "next/navigation": { useRouter: () => ({ push: path => pushes.push(path) }) },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
    "@/lib/renderedAccountPrecondition": viewer,
    "@/lib/favoriteFeedback": feedback, "@/lib/internalReturnUrl": returns,
  });
  const mounted = [];
  const f = {
    requests, pushes, toasts, errors,
    mount(listingId = "oak", saved = initialSaved, viewerId) { const owner = r.mount(FavoriteButton, { listingId, initialSaved: saved, viewerId }); mounted.push(owner); return owner; },
    click(owner, currentTarget = { isConnected: true }) { owner.tree.props.onClick({ currentTarget }); },
    saved(owner) { owner.render(); return owner.tree.props["aria-pressed"]; },
    async answer(owner, index, status = 200, data = status === 200 ? { ok: true } : {}) {
      requests[index].resolve({ ok: status >= 200 && status < 300, status, statusText: "Controlled answer", json: async () => data });
      await owner.transitions.at(-1); owner.render();
    },
    async reject(owner, index) { requests[index].reject(new Error("Controlled network failure")); await owner.transitions.at(-1); owner.render(); },
  };
  t.after(() => {
    mounted.forEach(owner => owner.unmount());
    console.error = originals.error;
    for (const key of ["window", "fetch"]) { if (originals[key] === undefined) delete globalThis[key]; else globalThis[key] = originals[key]; }
  });
  return f;
}

test("Saved passes the signed-in viewer to each existing heart without changing destinations", async () => {
  const Page = loadWithStubs(source("src/app/account/saved/page.tsx"), {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "buyer-a" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "local-id" }) },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
    "@/lib/sellerSavedListingAccess": {
      sellerOwnerSavedListingCount: () => 1,
      sellerOwnerSavedListingPage: id => {
        assert.equal(id, "local-id");
        return [{ listing: { id: "oak", photos: [], seller: { id: "shop" } } }];
      },
    },
    "@/lib/unavailableCardIds": { unavailableCardIds: async () => new Set() },
    "@/lib/savedBlogPostOwnerAccess": { countVisibleOwnerSavedBlogPosts: () => 0 },
  }).default;
  const tree = await Page({ searchParams: Promise.resolve({}) });
  const card = nodes(tree).find(node => node.props?.listing?.id === "oak");
  const ListingCard = loadWithStubs(source("src/components/ListingCard.tsx"), {
    react: { useRef: current => ({ current }), useState: initial => [initial], useEffect() {} },
    "@/components/FavoriteButton": { default: "heart" },
    "@/lib/publicPaths": { publicListingPath: id => "/listing/" + id, publicSellerPath: id => "/shop/" + id },
  }).default;
  const controls = nodes(ListingCard(card.props));
  const heart = controls.find(node => node.type === "heart");
  assert.equal(heart.props.initialSaved, true);
  assert.equal(heart.props.viewerId, "buyer-a");
  assert.equal(heart.key, "buyer-a");
  assert.ok(controls.some(node => node.props?.href === "/listing/oak"));
  assert.ok(controls.every(node => !String(node.props?.href).includes("buyer-a")));
});

test("Saved binds both heart actions to the rendered account before any owner change", async t => {
  const f = favorites(t, true);
  const ownerCalls = [];
  const deps = {
    "@clerk/nextjs/server": { auth: () => ({ userId: "buyer-b" }) },
    "@/lib/ensureUser": {
      ensureUserByClerkId: async id => ({ id }),
      ensureUser: async () => ({ id: "buyer-b" }),
    },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/httpStatus": await import("../src/lib/httpStatus.ts"),
    "@/lib/privateResponse": await import("../src/lib/privateResponse.ts"),
    "@/lib/requestOriginGuard": await import("../src/lib/requestOriginGuard.ts"),
    "@/lib/requestBody": await import("../src/lib/requestBody.ts"),
    "@/lib/renderedAccountPrecondition": viewer,
    "@/lib/favoriteAccess": {
      FAVORITE_LISTING_ID_PATTERN: /^[A-Za-z0-9._:-]{1,191}$/u,
      isFavoriteListingId: id => id === "oak",
      addOwnerFavorite: async (actor, id) => {
        ownerCalls.push(["add", actor, id]);
        return { resultStatus: "OK", created: false };
      },
      removeOwnerFavorite: async (actor, id) => ownerCalls.push(["remove", actor, id]),
    },
    zod: await import("zod"),
  };
  const { DELETE } = loadWithStubs(source("src/app/api/favorites/[listingId]/route.ts"), deps);
  const { POST } = loadWithStubs(source("src/app/api/favorites/route.ts"), deps);
  for (const saved of [true, false]) {
    const heart = f.mount("oak", saved, "buyer-a");
    f.click(heart);
    const request = f.requests.at(-1);
    assert.equal(request.url, saved ? "/api/favorites/oak" : "/api/favorites");
    const res = await (saved ? DELETE : POST)(new Request("https://example.test" + request.url, request.options),
      { params: Promise.resolve({ listingId: "oak" }) });
    request.resolve(res);
    await heart.transitions.at(-1);
    assert.deepEqual(ownerCalls, []);
    assert.equal(res.status, 409);
    assert.match(res.headers.get("cache-control"), /private, no-store/);
    assert.equal(f.saved(heart), saved);
    assert.deepEqual(heart.management, []);
    assert.match(f.toasts.at(-1)[0], /account.*reload/i);
    assert.equal(new Headers(request.options.headers).get(viewer.RENDERED_ACCOUNT_HEADER), "buyer-a");
  }
  const current = f.mount("oak", true, "buyer-b");
  f.click(current);
  const { url, options, resolve } = f.requests.at(-1);
  const res = await DELETE(new Request("https://example.test" + url, options), { params: Promise.resolve({ listingId: "oak" }) });
  resolve(res);
  await current.transitions.at(-1);
  assert.deepEqual(ownerCalls, [["remove", "buyer-b", "oak"]]);
  assert.deepEqual(current.management, [["oak", false]]);
});

test("a late Saved removal cannot hide the next account's matching piece", async t => {
  const f = favorites(t, true);
  const previous = f.mount("oak", true, "buyer-a");
  const trigger = { isConnected: true };
  f.click(previous, trigger);
  trigger.isConnected = false;
  previous.unmount();
  const current = f.mount("oak", true, "buyer-b");
  await f.answer(previous, 0);
  assert.equal(f.saved(current), true);
  assert.deepEqual(previous.management, []);
  assert.deepEqual(f.toasts, []);
});

test("a refused second save preserves the same listing's confirmed save in both hearts", async t => {
  const f = favorites(t), first = f.mount(), second = f.mount();
  f.click(first); f.click(second);
  await f.answer(first, 0); await f.answer(second, 1, 503);
  assert.equal(f.saved(first), true); assert.equal(f.saved(second), true);
  assert.equal(second.management.length, 0); assert.equal(f.toasts.at(-1)[1], "error");
});
test("a failed second removal preserves the other heart's confirmed removal", async t => {
  const f = favorites(t, true), first = f.mount(), second = f.mount();
  f.click(first); f.click(second);
  assert.equal(f.requests[0].options.method, "DELETE");
  await f.answer(first, 0); await f.reject(second, 1);
  assert.equal(f.saved(first), false); assert.equal(f.saved(second), false);
});
test("a standalone refusal still restores the original value and does not report success", async t => {
  const f = favorites(t), first = f.mount(); f.click(first); await f.answer(first, 0, 429);
  assert.equal(f.saved(first), false); assert.deepEqual(first.management, []);
  assert.deepEqual(f.toasts, [["Too many save attempts. Try again shortly.", "error"]]);
});
test("same-turn clicks are admitted once before React commits pending state", async t => {
  const f = favorites(t), first = f.mount(); f.click(first); f.click(first);
  const count = f.requests.length;
  // Settle all attempted operations even on the negative control.
  for (const request of f.requests) request.resolve(Response.json({ ok: true }));
  await Promise.all(first.transitions); first.render(); assert.equal(count, 1);
});
test("401 restores confirmed presentation before preserving the sign-in return address", async t => {
  const f = favorites(t), first = f.mount(); f.click(first); await f.answer(first, 0, 401);
  assert.equal(f.saved(first), false);
  assert.deepEqual(f.pushes, ["/sign-in?redirect_url=%2Flisting%2Foak%3FvariantIds%3Dlarge"]);
  assert.deepEqual(f.toasts, []); assert.deepEqual(first.management, []);
});
test("Terms refusal retains an intervening confirmed result and existing bounded redirect", async t => {
  const f = favorites(t), first = f.mount(), second = f.mount(); f.click(first); f.click(second);
  await f.answer(first, 0); await f.answer(second, 1, 428, { code: "TERMS_NOT_ACCEPTED" });
  assert.equal(f.saved(second), true);
  assert.deepEqual(f.pushes, ["/accept-terms?redirect_url=%2Flisting%2Foak%3FvariantIds%3Dlarge"]);
});
for (const [status, path] of [[401, "/sign-in"], [428, "/accept-terms"]]) {
  for (const next of ["stayed", "left", "replaced"]) {
    test(`a late favorite ${status} respects the originating page (${next})`, async t => {
      const f = favorites(t, true), heart = f.mount(), trigger = { isConnected: true };
      window.location = new URL("https://thegrainline.com/browse?tag=oak&lat=30&lng=-97&page=2#results");
      f.click(heart, trigger);
      if (next === "left") window.location.href = "https://thegrainline.com/support";
      if (next === "replaced") trigger.isConnected = false;
      await f.answer(heart, 0, status, status === 428 ? { code: "TERMS_NOT_ACCEPTED" } : {});
      const target = path + "?redirect_url=" + encodeURIComponent("/browse?tag=oak&page=2#results");
      assert.deepEqual(f.pushes, next === "stayed" ? [target] : []);
      assert.equal(f.saved(heart), true);
      assert.deepEqual(heart.management, []);
      assert.equal(f.requests.length, 1);
    });
  }
}

test("a Terms response that finishes parsing after navigation leaves the new page alone", async t => {
  const f = favorites(t), heart = f.mount(), body = deferred();
  f.click(heart);
  f.requests[0].resolve({ ok: false, status: 428, json: () => body.promise });
  await Promise.resolve();
  window.location.hash = "#reviews";
  body.resolve({ code: "TERMS_NOT_ACCEPTED" }); await heart.transitions.at(-1);
  assert.deepEqual(f.pushes, []);
  assert.equal(f.saved(heart), false);
});

test("failure releases admission so the existing control can be retried normally", async t => {
  const f = favorites(t), first = f.mount(); f.click(first); await f.reject(first, 0);
  f.click(first); await f.answer(first, 1);
  assert.equal(f.requests.length, 2); assert.equal(f.saved(first), true);
  assert.deepEqual(first.management, [["oak", true]]);
});
test("confirmed broadcasts synchronize mounted copies but do not affect a different listing", async t => {
  const f = favorites(t), first = f.mount(), copy = f.mount(), other = f.mount("walnut");
  f.click(first); await f.answer(first, 0);
  assert.equal(f.saved(copy), true); assert.equal(f.saved(other), false);
  assert.deepEqual(first.management, [["oak", true]]);
  assert.equal(f.requests[0].options.body, JSON.stringify({ listingId: "oak" }));
});
test("a late error body cannot reverse a confirmed save received during its parsing", async t => {
  const f = favorites(t), first = f.mount(), second = f.mount(), body = deferred();
  f.click(first); f.click(second);
  f.requests[1].resolve({ ok: false, status: 503, json: () => body.promise });
  await Promise.resolve(); await f.answer(first, 0); body.resolve({}); await second.transitions.at(-1);
  assert.equal(f.saved(first), true); assert.equal(f.saved(second), true);
});

for (const initial of [false, true]) {
  for (const [kind, response] of [
    ["empty", () => new Response(null)],
    ["missing", () => Response.json({})],
    ["negative", () => Response.json({ ok: false })],
    ["contradictory", () => Response.json({ ok: true, error: "Refused" })],
    ["accepted", () => Response.json({ ok: true }, { status: 202 })],
    ["redirected", () => ({ ok: true, status: 200, redirected: true, json: async () => ({ ok: true }) })],
  ]) {
    test(`favorite ${initial ? "removal" : "save"} with ${kind} response leaves the collection unchanged`, async t => {
      const f = favorites(t, initial), first = f.mount(), copy = f.mount();
      f.click(first);
      f.requests[0].resolve(response());
      await first.transitions.at(-1);
      assert.equal(f.saved(first), initial);
      assert.equal(f.saved(copy), initial);
      assert.deepEqual(first.management, []);
      assert.equal(f.toasts.at(-1)[1], "error");
      assert.equal(f.requests[0].options.redirect, "error");
      f.click(first);
      await f.answer(first, 1);
      assert.equal(f.saved(copy), !initial);
      assert.deepEqual(first.management, [["oak", !initial]]);
    });
  }
}

test("an unconfirmed body cannot undo another heart's confirmation while it was parsing", async t => {
  const f = favorites(t), first = f.mount(), second = f.mount(), body = deferred();
  f.click(first); f.click(second);
  f.requests[1].resolve({ ok: true, status: 200, json: () => body.promise });
  await Promise.resolve(); await f.answer(first, 0); body.resolve({}); await second.transitions.at(-1);
  assert.equal(f.saved(second), true);
  assert.deepEqual(second.management, []);
  assert.deepEqual(first.management, [["oak", true]]);
});

function collection(t, kind, total = 1) {
  const r = renderer(); let refreshes = 0;
  const saved = kind !== "following", post = kind === "posts", key = saved ? (post ? "post:oak" : "listing:oak") : "oak";
  const { managementCollectionState } = loadWithStubs(resolve("src/app/account/_components/managementCollectionState.ts"));
  const { default: Component } = loadWithStubs(source(saved
    ? "src/app/account/saved/SavedManagementSection.tsx"
    : "src/app/account/following/FollowingManagementSection.tsx"), {
    react: r.hooks, "react/jsx-runtime": jsx,
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshes += 1; } }) },
    "@/components/SegmentedControl": { default: "segments" },
    "@/components/FavoriteButton": { FavoriteManagementProvider: "favorites-provider" },
    "@/components/SaveBlogButton": { BlogSaveManagementProvider: "posts-provider" },
    "@/components/FollowButton": { FollowManagementProvider: "following-provider" },
    "@/app/account/_components/managementCollectionState": { managementCollectionState },
  });
  const props = saved ? { tab: post ? "posts" : "listings", listingTotal: total, postTotal: total,
    itemKeys: [key], emptyMessage: "No saved items", listClassName: "list", pagination: "Pages", children: "Row" }
    : { initialTotal: total, sellerProfileIds: [key], emptyState: "No followed makers", pagination: "Pages", children: "Row" };
  const owner = r.mount(Component, props); t.after(owner.unmount);
  const providerType = `${saved ? (post ? "posts" : "favorites") : "following"}-provider`;
  return {
    remove() { const node = nodes(owner.tree).find(node => node.type === providerType); node.props[saved ? "onSavedChange" : "onFollowingChange"]("oak", false); owner.render(); },
    async settle() { await owner.transitions.at(-1); owner.render(); },
    retry() { nodes(owner.tree).find(node => node.type === "button").props.onClick(); owner.render(); },
    refresh(ids = [key]) { owner.render({ ...owner.props, [saved ? "itemKeys" : "sellerProfileIds"]: ids }); },
    rerender: () => owner.render(),
    removed: () => nodes(owner.tree).find(node => node.type === "context-provider" && node.props.value instanceof Set)?.props.value ?? new Set(),
    content: () => text(owner.tree), key, refreshes: () => refreshes,
    listingCount: () => nodes(owner.tree).find(node => node.type === "segments")?.props.options[0].label,
  };
}

for (const kind of ["listings", "posts", "following"]) {
  test(`${kind}: when the count outlives the page read, recovery awaits a user choice`, async t => {
    const f = collection(t, kind, 25);
    f.refresh([]);
    assert.match(f.content(), /Refresh.*Pages/);
    assert.doesNotMatch(f.content(), /Updating|Row/);
    assert.equal(f.refreshes(), 0);
    f.retry();
    assert.match(f.content(), /Updating.*Pages/);
    await f.settle();
    f.refresh(["remaining"]);
    assert.equal(f.refreshes(), 1);
    assert.match(f.content(), /Row/);
  });
  test(`${kind}: a genuinely empty collection does not show pagination or a retry`, async t => {
    const f = collection(t, kind);
    f.remove(); await f.settle();
    assert.match(f.content(), /No saved items|No followed makers/);
    assert.doesNotMatch(f.content(), /Pages|Refresh|Updating/);
  });

  test(`${kind}: an empty last page keeps navigation and can retry a stale refresh`, async t => {
    const f = collection(t, kind, 25);
    f.remove();
    assert.match(f.content(), /Updating.*Pages/);
    await f.settle();
    assert.match(f.content(), /Refresh.*Pages/);
    f.retry();
    assert.equal(f.refreshes(), 2);
    await f.settle();
    f.refresh(["another"]);
    assert.match(f.content(), /Row/);
    assert.doesNotMatch(f.content(), /Refresh|Updating/);
  });
  test(`${kind}: a fresh same-ID server snapshot restores a locally removed row`, t => {
    const f = collection(t, kind); f.remove(); assert.equal(f.removed().has(f.key), true);
    f.refresh(); assert.equal(f.removed().size, 0); assert.match(f.content(), /Row/);
    if (kind === "listings") assert.equal(f.listingCount(), "Listings (1)");
    assert.equal(f.refreshes(), 1, "reconciliation itself must not request another refresh");
  });
  test(`${kind}: local rerenders retain the removal while waiting for fresh server data`, t => {
    const f = collection(t, kind); f.remove(); f.rerender(); f.rerender();
    assert.equal(f.removed().has(f.key), true); assert.doesNotMatch(f.content(), /Row/);
    assert.equal(f.refreshes(), 1);
  });
  test(`${kind}: a changed-ID snapshot still clears removal markers`, t => {
    const f = collection(t, kind); f.remove(); f.refresh([`${f.key}-new`]);
    assert.equal(f.removed().size, 0); assert.match(f.content(), /Row/);
    assert.equal(f.refreshes(), 1);
  });
}
