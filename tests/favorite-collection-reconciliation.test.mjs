import assert from "node:assert/strict";
import { resolve } from "node:path";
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
    "@/lib/favoriteFeedback": feedback, "@/lib/internalReturnUrl": returns,
  });
  const mounted = [];
  const f = {
    requests, pushes, toasts, errors,
    mount(listingId = "oak", saved = initialSaved) { const owner = r.mount(FavoriteButton, { listingId, initialSaved: saved }); mounted.push(owner); return owner; },
    click(owner) { owner.tree.props.onClick(); },
    saved(owner) { owner.render(); return owner.tree.props["aria-pressed"]; },
    async answer(owner, index, status = 200, data = {}) {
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
  for (const request of f.requests) request.resolve({ ok: true, status: 200 });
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

function collection(t, kind) {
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
  const props = saved ? { tab: post ? "posts" : "listings", listingTotal: 1, postTotal: 1,
    itemKeys: [key], emptyMessage: "No saved items", listClassName: "list", pagination: "Pages", children: "Row" }
    : { initialTotal: 1, sellerProfileIds: [key], emptyState: "No followed makers", pagination: "Pages", children: "Row" };
  const owner = r.mount(Component, props); t.after(owner.unmount);
  const providerType = `${saved ? (post ? "posts" : "favorites") : "following"}-provider`;
  return {
    remove() { const node = nodes(owner.tree).find(node => node.type === providerType); node.props[saved ? "onSavedChange" : "onFollowingChange"]("oak", false); owner.render(); },
    refresh(ids = [key]) { owner.render({ ...owner.props, [saved ? "itemKeys" : "sellerProfileIds"]: ids }); },
    rerender: () => owner.render(),
    removed: () => nodes(owner.tree).find(node => node.type === "context-provider" && node.props.value instanceof Set)?.props.value ?? new Set(),
    content: () => text(owner.tree), key, refreshes: () => refreshes,
    listingCount: () => nodes(owner.tree).find(node => node.type === "segments")?.props.options[0].label,
  };
}

for (const kind of ["listings", "posts", "following"]) {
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
