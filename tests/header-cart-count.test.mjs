import assert from "node:assert/strict";
import { it } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const member = id => ({ isLoaded: true, isSignedIn: true, user: { id } });
const count = value => () => Response.json({ count: value });
const offline = () => { throw new TypeError("offline"); };

async function fixture(t, channels = false) {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.document = new EventTarget();
  globalThis.window = Object.assign(new EventTarget(), { matchMedia: () => new EventTarget() });
  const listeners = new Set();
  if (channels) {
    window.BroadcastChannel = t.mock.method(globalThis, "BroadcastChannel", function () {
      const channel = { close() { listeners.delete(channel); } };
      listeners.add(channel);
      return channel;
    });
  }
  let path = "/cart";
  const events = loadWithStubs("src/lib/cartEvents.ts");
  let auth = member("a"), reply = count(5);
  const viewers = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    if (path === "/api/me") return Response.json({ role: "USER" });
    if (path === "/api/notifications") return Response.json({ count: 0 });
    assert.equal(path, "/api/cart?view=count");
    viewers.push(options.headers["X-Checkout-Viewer"]);
    return reply();
  });

  // Commit effects after each render so the first frame of an account change
  // is observable separately from its async requests.
  let cursor;
  const slots = [], effects = [];
  function slot() { return slots[cursor++] ??= {}; }
  function changed(s, deps) {
    const same = deps && s.deps?.length === deps.length && deps.every((d, i) => Object.is(d, s.deps[i]));
    s.deps = deps;
    return !same;
  }
  function effect(run, deps) {
    const s = slot();
    if (changed(s, deps)) effects.push(() => { s.cleanup?.(); s.cleanup = run(); });
  }
  t.after(() => {
    slots.forEach(s => s.cleanup?.());
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });
  const Header = loadWithStubs("src/components/Header.tsx", {
    react: {
      useState(initial) {
        const s = slot();
        if (!("value" in s)) s.value = typeof initial === "function" ? initial() : initial;
        return [s.value, value => { s.value = typeof value === "function" ? value(s.value) : value; }];
      },
      useRef: current => slot().ref ??= { current },
      useCallback(fn, deps) {
        const s = slot();
        if (changed(s, deps)) s.fn = fn;
        return s.fn;
      },
      useId: () => "id", useEffect: effect, useLayoutEffect: effect,
    },
    "@clerk/nextjs": { useUser: () => auth, useClerk: () => ({}), Show: "show" },
    "next/navigation": { usePathname: () => path },
    "next/link": { default: "link" },
    "@/lib/cartEvents": events,
    "@/lib/checkoutRequest": loadWithStubs("src/lib/checkoutRequest.ts"),
    "@/lib/anonymousCart": { anonymousCartCount: () => 2 },
  }).default;
  const nodes = node => Array.isArray(node) ? node.flatMap(nodes)
    : node?.props ? [node, ...nodes(node.props.children)] : [];
  function expectCount(n) {
    cursor = 0;
    const links = nodes(Header()).filter(node => node.props["data-cart-target"] === "");
    assert.equal(links.length, 2);
    for (const link of links) {
      assert.equal(link.props["aria-label"], n ? `Cart, ${n} ${n === 1 ? "item" : "items"}` : "Cart");
      const badges = nodes(link).map(node => node.props.children).filter(v => typeof v === "number");
      assert.deepEqual(badges, n ? [n] : []);
    }
    effects.splice(0).forEach(run => run());
  }
  expectCount(0);
  await settle();
  expectCount(5);
  assert.deepEqual(viewers, ["a"]);
  return {
    expectCount, viewers, listeners,
    setReply(next) { reply = next; },
    navigate() { path = "/browse"; expectCount(5); },
    switchTo(identity, next) { auth = identity; reply = next; expectCount(0); },
    refresh(next) { reply = next; events.notifyCartUpdated(); return settle(); },
  };
}

it("a route change keeps the cart listener that already has a queued update", async t => {
  const f = await fixture(t, true);
  const [listener] = f.listeners;
  assert.equal(f.listeners.size, 1);
  f.setReply(count(4));
  f.navigate();
  if (f.listeners.has(listener)) listener.onmessage({ data: { type: "cart:updated" } });
  await settle();
  f.expectCount(4);
  assert.equal(f.viewers.length, 2);
});

it("focus or reconnect repairs a missed count without refreshing a healthy badge twice", async t => {
  const f = await fixture(t);
  await f.refresh(() => new Response(null, { status: 503 }));
  f.expectCount(5);
  f.setReply(count(2));
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("focus"));
  await settle();
  f.expectCount(2);
  window.dispatchEvent(new Event("focus"));
  await settle();
  assert.equal(f.viewers.length, 3);
});

it("offline Undo and failed refreshes keep the verified count until a successful zero", async t => {
  const { refresh, expectCount } = await fixture(t);
  for (const failure of [offline, () => new Response(null, { status: 503 }), () => new Response(null, { status: 429 })]) {
    await refresh(failure);
    expectCount(5);
  }
  await refresh(count(0));
  expectCount(0);
});

it("only valid counts or complete legacy carts can replace the badge", async t => {
  const { refresh, expectCount } = await fixture(t);
  for (const body of ["{", {}, { count: "0" }, { count: -1 }, { count: null, items: [] },
    { count: 1.5 }, { count: Number.MAX_SAFE_INTEGER + 1 }, { items: [null] },
    { items: [{ quantity: 4 }, { quantity: -1 }] }, { items: [{ quantity: 0 }] }]) {
    await refresh(() => typeof body === "string" ? new Response(body) : Response.json(body));
    expectCount(5);
  }
  await refresh(() => Response.json({ items: [{ quantity: 1 }, { quantity: 2 }] }));
  expectCount(3);
  await refresh(() => Response.json({ items: [] }));
  expectCount(0);
});

it("denial or an account conflict hides the badge even if an older count arrives late", async t => {
  const { refresh, expectCount } = await fixture(t);
  for (const status of [401, 403, 409]) {
    await refresh(count(1));
    expectCount(1);
    const late = Promise.withResolvers();
    await refresh(() => late.promise);
    await refresh(() => new Response(null, { status }));
    expectCount(0);
    late.resolve(Response.json({ count: 8 }));
    await settle();
    expectCount(0);
  }
});

it("a new account cannot inherit a count, including before logout effects run", async t => {
  const { refresh, switchTo, expectCount, viewers } = await fixture(t);
  switchTo(member("b"), offline);
  await settle();
  expectCount(0);
  assert.deepEqual(viewers, ["a", "b"]);
  await refresh(count(7));
  expectCount(7);
  switchTo({ isLoaded: true, isSignedIn: false, user: null });
  await settle();
  expectCount(2);
  assert.deepEqual(viewers, ["a", "b", "b"]);
});

it("cart events wait for a resolved identity before refreshing private counts", async t => {
  const { refresh, switchTo, expectCount, viewers } = await fixture(t);
  switchTo({ isLoaded: false });
  await refresh(count(7));
  expectCount(0);
  switchTo(member(null));
  await refresh(count(7));
  expectCount(0);
  assert.deepEqual(viewers, ["a"]);
});

it("malformed count replies retry once on focus while a rate limit waits for a cart event", async t => {
  const f = await fixture(t);
  for (const body of [{ count: -1 }, { items: [{ quantity: 1 }, { quantity: 0 }] }]) {
    await f.refresh(count(5));
    await f.refresh(() => Response.json(body));
    f.expectCount(5);
    const before = f.viewers.length;
    f.setReply(count(2));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    await settle();
    f.expectCount(2);
    window.dispatchEvent(new Event("focus"));
    await settle();
    assert.equal(f.viewers.length, before + 1);
  }
  await f.refresh(() => new Response(null, { status: 429 }));
  const limited = f.viewers.length;
  f.setReply(count(0));
  window.dispatchEvent(new Event("focus"));
  await settle();
  f.expectCount(2);
  assert.equal(f.viewers.length, limited);
  await f.refresh(count(0));
  f.expectCount(0);
});
