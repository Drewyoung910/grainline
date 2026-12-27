import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.SAVED_SEARCH_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

// Executes the real component, handlers, effects and serializers. React commits,
// Next query changes and HTTP responses are explicit ports; no saved row is made.
function fixture(t, initial = "q=oak", signedIn = true) {
  const prior = Object.fromEntries(["fetch", "window"].map(key => [key, { exists: key in globalThis, value: globalThis[key] }]));
  const requests = [], toasts = [], writesAfterUnmount = [];
  const slots = [], effects = [];
  let query = new URLSearchParams(initial), props = { signedIn }, cursor = 0, dirty = false, closed = false, tree;
  const pendingParamsRef = { current: query.toString() };
  const location = { pathname: "/browse", search: `?${initial}`, href: "" };
  globalThis.window = { location };
  globalThis.fetch = (url, options) => {
    const request = { url, options, ...deferred() }; requests.push(request); return request.promise;
  };
  const hooks = {
    useState(initialValue) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initialValue;
      return [slots[i], next => {
        if (closed) writesAfterUnmount.push(next);
        const value = typeof next === "function" ? next(slots[i]) : next;
        if (!Object.is(value, slots[i])) dirty = true;
        slots[i] = value;
      }];
    },
    useRef(initialValue) { const i = cursor++; return slots[i] ??= { current: initialValue }; },
    useEffect(fn, deps) {
      const i = cursor++;
      const same = slots[i]?.deps?.length === deps.length && deps.every((value, index) => Object.is(value, slots[i].deps[index]));
      if (!same) {
        const cleanup = slots[i]?.cleanup; slots[i] = { deps };
        effects.push(() => { cleanup?.(); slots[i].cleanup = fn(); });
      }
    },
  };
  const Component = loadWithStubs(source("src/components/SaveSearchButton.tsx"), {
    react: hooks, "react/jsx-runtime": jsx,
    "next/navigation": { useSearchParams: () => query },
    "@/components/BrowsePendingQuery": {
      useBrowsePendingQuery: () => ({ query: pendingParamsRef.current, pendingParamsRef }),
    },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
    "@/lib/internalReturnUrl": loadWithStubs(source("src/lib/internalReturnUrl.ts")),
    "@/lib/money": loadWithStubs(source("src/lib/money.ts")),
    "@/lib/queryParams": loadWithStubs(source("src/lib/queryParams.ts")),
    "@/lib/browsePriceInput": loadWithStubs("src/lib/browsePriceInput.ts", {
      "@/lib/listingPrice": loadWithStubs("src/lib/listingPrice.ts"),
    }),
    "@/lib/listingAvailabilityFilter": loadWithStubs(source("src/lib/listingAvailabilityFilter.ts")),
  }).default;
  function render() {
    if (closed) return tree;
    let turns = 0;
    do {
      assert.ok(turns++ < 10, "effects must settle"); cursor = 0; dirty = false;
      tree = Component(props); while (effects.length) effects.shift()();
    } while (dirty);
    return tree;
  }
  function close() { if (closed) return; closed = true; for (const slot of slots) slot?.cleanup?.(); }
  t.after(() => {
    close();
    for (const [key, value] of Object.entries(prior)) {
      if (value.exists) globalThis[key] = value.value; else delete globalThis[key];
    }
  });
  render();
  return {
    requests, toasts, location, writesAfterUnmount, render, close,
    state: () => tree.props["data-state"],
    click() { const pending = tree.props.onClick(); render(); return pending; },
    select(next, commitRender = true) {
      pendingParamsRef.current = next;
      if (commitRender) render();
    },
    navigate(next, nextSignedIn = props.signedIn) {
      query = new URLSearchParams(next); props = { signedIn: nextSignedIn };
      pendingParamsRef.current = next; location.search = `?${next}`; render();
    },
  };
}
const ok = (existing = false) => Response.json({ ok: true, id: "saved-id", existing });
const failure = message => ({ ok: false, status: 400, json: async () => ({ error: message }) });

for (const [query, expected] of [
  ["min=100000.01", "Prices cannot exceed $100,000."],
  ["max=200000", "Prices cannot exceed $100,000."],
  ["min=500&max=100", "Minimum price cannot exceed maximum price."],
  ["min=1.234", "Enter a price like $1,250 or 49.99."],
  ["min=%241250", "Apply valid price filters before saving this search."],
  ["rating=4.5", "Choose a whole-number rating from 1 to 5 before saving this search."],
  ["rating=6", "Choose a whole-number rating from 1 to 5 before saving this search."],
  ["radius=25.5", "Choose a whole-number distance from 1 to 500 before saving this search."],
  ["radius=501", "Choose a whole-number distance from 1 to 500 before saving this search."],
  ["rating=1e0", "Choose a whole-number rating from 1 to 5 before saving this search."],
  ["radius=0x19", "Choose a whole-number distance from 1 to 500 before saving this search."],
]) {
  test(`filter limits: save rejects ${query} with actionable feedback before making a request`, async t => {
    const f = fixture(t, `q=oak&${query}`);
    // Do not await a bad predecessor's deliberately unanswered POST.
    f.click(); await flush();
    assert.equal(f.requests.length, 0); assert.equal(f.state(), "idle");
    assert.deepEqual(f.toasts, [[expected, "error"]]);
    f.navigate("q=oak&min=0&max=100000&rating=5&radius=500&lat=30&lng=-97");
    const retry = f.click(); const body = JSON.parse(f.requests[0].options.body);
    assert.equal(body.minPrice, 0); assert.equal(body.maxPrice, 10000000);
    assert.equal(body.minRating, 5); assert.equal(body.radiusMiles, 500);
    f.requests[0].resolve(ok()); await retry; f.render(); assert.equal(f.state(), "saved");
  });
}

test("a current successful save retains its payload and saved feedback", async t => {
  const f = fixture(t, "q=oak&category=FURNITURE&type=IN_STOCK&ships=14&rating=4&lat=30&lng=-97&radius=25&sort=popular&min=12.50&max=500&tag=oak&tag=desk&page=3&view=list");
  const saving = f.click(); assert.equal(f.state(), "saving");
  assert.equal(f.requests[0].url, "/api/search/saved");
  assert.deepEqual(JSON.parse(f.requests[0].options.body), {
    q: "oak", category: "FURNITURE", type: "IN_STOCK", shipsWithinDays: 14,
    minRating: 4, lat: 30, lng: -97, radiusMiles: 25, sort: "popular",
    minPrice: 1250, maxPrice: 50000, tags: ["oak", "desk"],
  });
  f.requests[0].resolve(ok()); await saving; f.render();
  assert.equal(f.state(), "saved"); assert.equal(f.toasts.length, 0);
  await f.click(); assert.equal(f.requests.length, 1);
});

test("current refusal and network failure still allow a deliberate retry", async t => {
  const f = fixture(t); const first = f.click();
  f.requests[0].resolve(failure("Search limit reached")); await first; f.render();
  assert.equal(f.state(), "idle"); assert.deepEqual(f.toasts, [["Search limit reached", "error"]]);
  const second = f.click(); f.requests[1].reject(new Error("offline")); await second; f.render();
  assert.equal(f.state(), "idle"); assert.equal(f.toasts[1][0], "Network error. Please try again.");
  const third = f.click(); f.requests[2].resolve(ok()); await third; f.render(); assert.equal(f.state(), "saved");
});

test("a current 401 and an initially signed-out save retain sign-in return recovery", async t => {
  const f = fixture(t, "q=oak&tag=desk"); const saving = f.click();
  f.requests[0].resolve({ ok: false, status: 401 }); await saving;
  assert.match(f.location.href, /^\/sign-in\?redirect_url=/);
  assert.equal(new URL(f.location.href, "https://grainline.local").searchParams.get("redirect_url"), "/browse?q=oak&tag=desk");
  const guest = fixture(t, "q=walnut", false); await guest.click();
  assert.equal(guest.requests.length, 0);
  assert.equal(new URL(guest.location.href, "https://grainline.local").searchParams.get("redirect_url"), "/browse?q=walnut");
});

test("a sign-in-state change retires pending feedback even when the query is unchanged", async t => {
  const f = fixture(t); const old = f.click(); f.navigate("q=oak", false);
  f.requests[0].resolve(ok()); await old; f.render();
  assert.equal(f.state(), "idle"); assert.equal(f.toasts.length, 0);
  await f.click(); assert.equal(f.requests.length, 1);
  assert.match(f.location.href, /^\/sign-in\?redirect_url=/);
});

test("a malformed current error body keeps generic recovery and permits retry", async t => {
  const f = fixture(t); const saving = f.click();
  f.requests[0].resolve({ ok: false, status: 502, json: async () => { throw new Error("not JSON"); } });
  await saving; f.render(); assert.equal(f.state(), "idle");
  assert.deepEqual(f.toasts, [["Couldn’t save this search.", "error"]]);
  const retry = f.click(); f.requests[1].resolve(ok()); await retry; f.render(); assert.equal(f.state(), "saved");
});

test("made-to-order saves still omit the incompatible ships-within filter", async t => {
  const f = fixture(t, "q=oak&type=MADE_TO_ORDER&ships=14"); const saving = f.click();
  const payload = JSON.parse(f.requests[0].options.body);
  assert.equal(payload.type, "MADE_TO_ORDER"); assert.equal(payload.shipsWithinDays, undefined);
  f.requests[0].resolve(ok()); await saving; f.render(); assert.equal(f.state(), "saved");
});

for (const outcome of ["success", "refusal", "network failure", "401"]) {
  test(`an abandoned search ${outcome} cannot affect its replacement`, async t => {
    const f = fixture(t); const old = f.click(); f.navigate("q=walnut");
    if (outcome === "network failure") f.requests[0].reject(new Error("old offline"));
    else f.requests[0].resolve(outcome === "success" ? ok() : outcome === "401" ? { ok: false, status: 401 } : failure("Old error"));
    await old; f.render();
    assert.equal(f.state(), "idle"); assert.equal(f.toasts.length, 0); assert.equal(f.location.href, "");
  });
}

for (const outcome of ["success", "refusal", "network failure"]) {
  test(`leaving and returning to the same query does not let the earlier ${outcome} finish a new save`, async t => {
    const f = fixture(t); const old = f.click(); f.navigate("q=walnut"); f.navigate("q=oak");
    const current = f.click(); assert.equal(f.requests.length, 2); assert.equal(f.state(), "saving");
    if (outcome === "network failure") f.requests[0].reject(new Error("old offline"));
    else f.requests[0].resolve(outcome === "success" ? ok() : failure("Old error"));
    await old; f.render(); assert.equal(f.state(), "saving"); assert.equal(f.toasts.length, 0);
    f.requests[1].resolve(ok()); await current; f.render(); assert.equal(f.state(), "saved");
  });
}

test("navigation while an error body is loading retires that response, including a return to the same query", async t => {
  const f = fixture(t), body = deferred(); const old = f.click();
  f.requests[0].resolve({ ok: false, status: 400, json: () => body.promise }); await flush();
  f.navigate("q=walnut"); f.navigate("q=oak"); const current = f.click();
  body.resolve({ error: "Retired error body" }); await old; f.render();
  assert.equal(f.state(), "saving"); assert.equal(f.toasts.length, 0);
  f.requests[1].resolve(ok()); await current; f.render(); assert.equal(f.state(), "saved");
});

for (const outcome of ["success", "refusal", "network failure", "401"]) {
  test(`unmounting retires ${outcome} UI effects without claiming to cancel the POST`, async t => {
    const f = fixture(t); const old = f.click(); f.close();
    if (outcome === "network failure") f.requests[0].reject(new Error("offline"));
    else f.requests[0].resolve(outcome === "success" ? ok() : outcome === "401" ? { ok: false, status: 401 } : failure("Old error"));
    await old;
    assert.equal(f.toasts.length, 0); assert.equal(f.location.href, ""); assert.equal(f.writesAfterUnmount.length, 0);
    assert.equal(f.requests[0].options.signal, undefined, "retirement is not a write rollback or automatic replay");
  });
}

test("guest and expired sessions return to filters without passing a location to sign-in", async t => {
  for (const signedIn of [false, true]) {
    const f = fixture(t, "q=oak&lat=36.98765&lng=-96.12345&radius=25&tag=desk&tag=chair&lat=0", signedIn);
    const click = f.click();
    if (signedIn) f.requests[0].resolve({ ok: false, status: 401 });
    await click;
    const url = new URL(f.location.href, "https://grainline.local");
    assert.equal(url.searchParams.get("redirect_url"), "/browse?q=oak&tag=desk&tag=chair");
  }
});

test("a successful status needs a confirmed saved row before the bookmark fills", async t => {
  const f = fixture(t);
  for (const reply of [new Response("<html>Sign in</html>"), Response.json({ ok: true }),
    Response.json({ ok: false, id: "wrong" }), Response.json({ ok: true, id: " " })]) {
    const pending = f.click();
    f.requests.at(-1).resolve(reply); await pending; f.render();
    assert.equal(f.state(), "idle");
    assert.match(f.toasts.at(-1)[0], /confirm/);
  }
  const retry = f.click();
  f.requests.at(-1).resolve(ok(true)); await retry; f.render();
  assert.equal(f.state(), "saved");
});

test("a changed filter prevents saving old criteria even before the next render", async t => {
  const f = fixture(t, "q=oak");
  f.select("q=oak&max=500", false);
  f.click(); await flush();
  assert.equal(f.requests.length, 0);
  assert.equal(f.state(), "updating");
  assert.equal(f.render().props["aria-disabled"], true);
  assert.equal(f.render().props["aria-busy"], true);
  f.navigate("q=oak&max=500");
  const pending = f.click();
  assert.equal(JSON.parse(f.requests[0].options.body).maxPrice, 50000);
  f.requests[0].resolve(ok()); await pending; f.render();
  assert.equal(f.state(), "saved");
});

for (const outcome of ["success", "refusal", "offline", "401"]) {
  test(`an earlier ${outcome} cannot announce, redirect or claim a pending selection`, async t => {
    const f = fixture(t);
    const pending = f.click();
    f.select("q=oak&category=FURNITURE");
    if (outcome === "offline") f.requests[0].reject(new Error("offline"));
    else f.requests[0].resolve(outcome === "401" ? { status: 401 } : outcome === "success" ? ok() : failure("Old selection"));
    await pending; f.render();
    assert.deepEqual(f.toasts, []); assert.equal(f.location.href, "");
    assert.equal(f.state(), "updating");
    f.select("q=oak"); // Navigation was interrupted. Restore the confirmed original only.
    assert.equal(f.state(), outcome === "success" ? "saved" : "idle");
    f.navigate("q=oak&category=FURNITURE");
    assert.equal(f.state(), "idle");
  });
}

test("late confirmation for an old save cannot complete a new save after Back", async t => {
  const f = fixture(t), body = deferred(), pending = f.click();
  f.requests[0].resolve({ status: 200, ok: true, json: () => body.promise });
  await flush(); f.render(); assert.equal(f.state(), "saving");
  f.navigate("q=desk"); f.navigate("q=oak");
  const next = f.click();
  body.resolve({ ok: true, id: "previous" }); await pending; f.render();
  assert.equal(f.state(), "saving"); assert.deepEqual(f.toasts, []);
  f.requests[1].resolve(ok()); await next; f.render();
  assert.equal(f.state(), "saved");
});
