import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as pendingQueries from "../src/lib/browsePendingQuery.ts";

// Executes the actual provider's hooks/transition callbacks; router completion,
// React scheduling and browser history are explicit ports, not App Router E2E.
function fixture(t, initial = "rating=4") {
  const priorWindow = globalThis.window;
  t.after(() => { globalThis.window = priorWindow; });
  const listeners = new Map(), slots = [], effects = [], navigations = [];
  globalThis.window = { location: { search: `?${initial}` },
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: name => listeners.delete(name) };
  let cursor = 0, dirty = false, query = initial, isPending = false, tree;
  const router = { push: (...args) => navigations.push(args) };
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const hooks = {
    createContext: () => ({ Provider: "provider" }),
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
    useTransition: () => [isPending, action => { isPending = true; dirty = true; action(); }],
    useMemo(callback, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) slots[index] = { deps, value: callback() };
      return slots[index].value;
    },
    useCallback(callback, deps) { return hooks.useMemo(() => callback, deps); },
    useLayoutEffect(callback, deps) { hooks.useEffect(callback, deps); },
    useEffect(callback, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) {
        const cleanup = slots[index]?.cleanup;
        slots[index] = { deps };
        effects.push(() => { cleanup?.(); slots[index].cleanup = callback(); });
      }
    },
  };
  const Provider = loadWithStubs("src/components/BrowsePendingQuery.tsx", {
    react: hooks,
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }) },
    "next/navigation": { useRouter: () => router, useSearchParams: () => new URLSearchParams(query) },
    "@/lib/browsePendingQuery": pendingQueries,
  }).default;
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 15, "provider effects must converge");
      cursor = 0; dirty = false;
      tree = Provider({ children: "unchanged server children" });
      while (effects.length) effects.shift()();
    } while (dirty);
  }
  render();
  return {
    navigations,
    value: () => tree.props.value,
    navigate(next) { tree.props.value.navigateQuery(next, { scroll: false }); render(); },
    commit(next, pending = true) {
      query = next; isPending = pending;
      window.location.search = next ? `?${next}` : ""; render();
    },
    history(next) {
      query = next; window.location.search = next ? `?${next}` : "";
      listeners.get("popstate")(); render();
    },
  };
}

test("provider synchronously publishes each requested query before Next commits", t => {
  const f = fixture(t); f.navigate("rating=3");
  assert.equal(f.value().query, "rating=3"); assert.equal(f.value().pendingParamsRef.current, "rating=3");
  assert.deepEqual(f.navigations, [["/browse?rating=3", { scroll: false }]]);
});

test("provider retains the later choice through an earlier in-flight transition's URL", t => {
  const f = fixture(t); f.navigate("rating=3"); f.navigate("rating=2"); f.commit("rating=3");
  assert.equal(f.value().query, "rating=2");
  f.commit("rating=2", false); assert.equal(f.value().query, "rating=2");
});

test("an interrupted transition adopts an outside destination even if it matches an earlier request", t => {
  const f = fixture(t); f.navigate("rating=3"); f.navigate("rating=2");
  f.commit("rating=3", false);
  assert.equal(f.value().query, "rating=3"); assert.equal(f.value().pendingParamsRef.current, "rating=3");
});

test("returning to the original URL retires the cancelled choice when the transition finishes", t => {
  const f = fixture(t); f.navigate("rating=3"); f.navigate("rating=4"); f.commit("rating=4", false);
  assert.equal(f.value().query, "rating=4");
  f.commit("rating=3", false); assert.equal(f.value().query, "rating=3");
});

test("a refused/interrupted navigation returns to the unchanged actual URL", t => {
  const f = fixture(t); f.navigate("rating=3"); f.commit("rating=4", false);
  assert.equal(f.value().query, "rating=4");
});

test("browser history explicitly retires pending intent while a transition is still active", t => {
  const f = fixture(t); f.navigate("rating=3"); f.navigate("rating=2"); f.history("rating=3");
  assert.equal(f.value().query, "rating=3");
});

test("only a local city request protects a keyword draft on arrival", t => {
  const from = "q=tray+in+Austin&tag=oak";
  const city = "q=tray&tag=oak&area=austin-tx&lat=0.12&lng=-0.24&radius=50";
  const f = fixture(t, from);
  f.navigate(city);
  assert.equal(f.value().applyingArea, false);
  f.commit(city, false);
  assert.equal(f.value().applyingArea, true);
  f.history(from);
  f.history(city);
  assert.equal(f.value().applyingArea, false);
  f.history(from);
  f.navigate(city);
  f.history(city);
  assert.equal(f.value().applyingArea, false);
  f.history(from);
  f.navigate(city);
  f.commit(from, false); // Interrupted, then a separate search reaches the same URL.
  f.commit(city, false);
  assert.equal(f.value().applyingArea, false);
  f.history(from);
  f.navigate(city);
  f.commit(city + "&max=80", false);
  assert.equal(f.value().applyingArea, false);
});

test("history and interruptions never own a local keyword edit", t => {
  const f = fixture(t, "q=basket");
  f.navigate("q=tray");
  f.navigate("q=desk");
  f.commit("q=tray");
  assert.equal(f.value().applyingLocal, true);
  f.commit("q=desk", false);
  assert.equal(f.value().applyingLocal, true);
  f.history("q=basket");
  f.navigate("q=desk");
  f.history("q=desk");
  assert.equal(f.value().applyingLocal, false);
  f.history("q=basket");
  f.navigate("q=desk");
  f.commit("q=lamp", false);
  assert.equal(f.value().applyingLocal, false);
});
