import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function setup(t) {
  const previous = globalThis.window;
  globalThis.window = { setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout };
  const slots = [], effects = [], requests = [];
  let cursor, viewer;
  t.mock.method(globalThis, "fetch", (_url, { signal }) =>
    new Promise(resolve => requests.push({ signal, answer: count => resolve(Response.json({ count })) })));
  const react = {
    useRef(value) { return slots[cursor++] ??= { current: value }; },
    useState(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = value;
      return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useCallback: fn => fn,
    useEffect(fn) { effects.push(fn); },
  };
  const mod = loadWithStubs("src/components/UnreadBadge.tsx", {
    react, "@clerk/nextjs": { useUser: () => viewer }, "next/navigation": { usePathname: () => "/" },
  });
  let cleanups = [];
  const cleanup = () => { for (const fn of cleanups) fn?.(); cleanups = []; };
  t.after(() => {
    try { cleanup(); } finally {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    }
  });
  function render(id, loaded = true) {
    cursor = effects.length = 0;
    viewer = { isLoaded: loaded, isSignedIn: !!id, user: id ? { id } : null };
    return mod.useUnreadMessageCount();
  }
  return { requests, render, commit() { cleanup(); cleanups = effects.map(fn => fn()); } };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test("unread totals belong to the current header viewer even before new effects run", async t => {
  const { requests, render, commit } = setup(t);
  assert.equal(render("one"), 0);
  commit();
  requests[0].answer(17);
  await flush();
  assert.equal(render("one"), 17);
  assert.equal(render("one", false), 0);
  assert.equal(render("two"), 0);
  commit();
  requests[1].answer(2);
  await flush();
  assert.equal(render("two"), 2);
  assert.equal(render(null), 0);
  commit();
  assert.equal(requests.length, 2);
});

test("a delayed response cannot replace the next viewer's unread total", async t => {
  const { requests, render, commit } = setup(t);
  render("one");
  commit();
  render("two");
  commit();
  assert.equal(requests[0].signal.aborted, true);
  requests[1].answer(5);
  requests[0].answer(26);
  await flush();
  assert.equal(render("two"), 5);
});

test("unloaded and signed-out headers do not poll private counts", t => {
  const { requests, render, commit } = setup(t);
  assert.equal(render("one", false), 0);
  commit();
  assert.equal(render(null), 0);
  commit();
  assert.equal(requests.length, 0);
});

test("large message counts keep the complete accessible link name", () => {
  const Badge = loadWithStubs("src/components/UnreadBadge.tsx").default;
  const Link = loadWithStubs("src/components/MessageIconLink.tsx", {
    "next/link": { default: "a" }, "@/components/UnreadBadge": { default: Badge },
  }).default;
  assert.equal(Link({ count: 0 }).props["aria-label"], "Messages");
  assert.equal(Link({ count: 126 }).props["aria-label"], "Messages, 126 unread");
  assert.equal(Badge({ count: 126 }).props.children, "99+");
  assert.equal(Badge({ count: 0 }), null);
});
