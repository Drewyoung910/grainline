import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const jsx = { jsx: (type, props) => ({ type, props }) };

function stateHooks() {
  const slots = [];
  let cursor = 0;
  return {
    hooks: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (value) => { slots[index] = value; }];
      },
      useRef(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { current: initial };
        return slots[index];
      },
      createContext: () => ({ Provider: "provider" }),
      useContext: () => null,
    },
    rerender(render) {
      cursor = 0;
      return render();
    },
    reset() {
      slots.length = 0;
      cursor = 0;
    },
  };
}

async function interestFixture(t) {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  globalThis.window = { location: new URL("https://grainline.test/commission?page=2") };

  const state = stateHooks();
  const navigation = [];
  const Button = loadWithStubs("src/app/commission/CommissionInterestButton.tsx", {
    react: state.hooks,
    "react/jsx-runtime": { ...jsx, jsxs: jsx.jsx },
    "next/navigation": { useRouter: () => ({ push: (href) => navigation.push(href) }) },
    "@/lib/messageInputState": await import("../src/lib/messageInputState.ts"),
  }).default;
  const render = () => state.rerender(() => Button({
    requestId: "brief",
    initialInterested: false,
  }));
  const trigger = { isConnected: true };
  const click = () => render().props.children[0].props.onClick({ currentTarget: trigger });
  return { state, render, navigation, trigger, click };
}

test("commission interest navigates only with the exact durable receipt", async (t) => {
  const { state, render, navigation, trigger, click } = await interestFixture(t);

  let response = { conversationId: "thread" };
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json(response);
  };

  const malformedClick = render().props.children[0].props.onClick;
  assert.equal(render().props.children[0].props.type, "button");
  await Promise.all([malformedClick({ currentTarget: trigger }), malformedClick({ currentTarget: trigger })]);
  assert.equal(calls, 1);
  assert.deepEqual(navigation, []);
  assert.equal(render().props.children[1].props.role, "alert");

  state.reset();
  response = { conversationId: "..", alreadyInterested: false };
  await click();
  assert.deepEqual(navigation, []);
  assert.equal(render().props.children[1].props.role, "alert");

  state.reset();
  response = { conversationId: "thread", alreadyInterested: true };
  await click();
  assert.deepEqual(navigation, ["/messages/thread"]);
  assert.equal(render().props.href, "/messages/thread");

  state.reset();
  globalThis.fetch = async () => {
    const redirected = Response.json({ conversationId: "other", alreadyInterested: true });
    Object.defineProperty(redirected, "redirected", { value: true });
    return redirected;
  };
  await click();
  assert.deepEqual(navigation, ["/messages/thread"]);
  assert.equal(render().props.children[1].props.role, "alert");
});

for (const departed of [false, true]) {
  test(`commission interest sign-in ${departed ? "ignores a removed card" : "returns to the current request"}`, async t => {
    const { click, trigger, navigation } = await interestFixture(t);
    let finish;
    globalThis.fetch = () => new Promise(resolve => { finish = resolve; });
    const pending = click();
    if (departed) trigger.isConnected = false;
    finish(new Response(null, { status: 401 }));
    await pending;
    assert.deepEqual(navigation, departed ? [] : ["/sign-in?redirect_url=/commission/brief"]);
  });
}

for (const change of ["removed card", "new filters"]) {
  test(`commission interest respects a later choice while reading a receipt (${change})`, async t => {
    const { click, render, trigger, navigation } = await interestFixture(t);
    let finish;
    globalThis.fetch = async () => ({
      ok: true, redirected: false, status: 200,
      json: () => new Promise(resolve => { finish = resolve; }),
    });
    const pending = click();
    await Promise.resolve();
    if (change === "removed card") trigger.isConnected = false;
    else window.location.search = "?tab=near";
    finish({ conversationId: "thread", alreadyInterested: false });
    await pending;
    assert.deepEqual(navigation, []);
    if (trigger.isConnected) assert.equal(render().props.href, "/messages/thread");
  });
}

test("final commission decisions stay disabled until an exact outcome is known", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });

  globalThis.window = { confirm: () => true, location: { reload() {} } };
  const state = stateHooks();
  const feedback = [];
  let refreshes = 0;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ id: "other", status: "CLOSED" });
  };
  const Button = loadWithStubs("src/app/commission/[param]/MarkStatusButtons.tsx", {
    react: state.hooks,
    "react/jsx-runtime": { ...jsx, jsxs: jsx.jsx, Fragment: "fragment" },
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshes += 1; } }) },
    "@/components/Toast": {
      useToast: () => ({ toast: (message, kind) => feedback.push([message, kind]) }),
    },
  }).default;
  const render = () => state.rerender(() => Button({ requestId: "brief" }));

  const [fulfilled, closed] = render().props.children;
  await Promise.all([closed.props.onClick(), fulfilled.props.onClick()]);
  assert.equal(calls, 1);
  assert.equal(refreshes, 1);
  assert.deepEqual(feedback, []);
  assert.equal(render().props.role, "status");
  assert.match(render().props.children[0], /couldn’t confirm/i);

  const receipt = { id: "brief", status: "CLOSED" };
  for (const response of [
    Response.json(receipt, { status: 202 }),
    new Response("Not JSON"),
    new Response(null, { status: 409 }),
    Response.json({ ...receipt, error: "Refused" }),
    Response.json({ id: "brief" }),
    Response.json({ ...receipt, status: "FULFILLED" }),
    Object.defineProperty(Response.json(receipt), "redirected", { value: true }),
    Response.json({ ...receipt, error: "Commission request is no longer open" }, { status: 409 }),
  ]) {
    state.reset();
    globalThis.fetch = async () => response;
    await render().props.children[1].props.onClick();
    assert.deepEqual(feedback, []);
    assert.match(render().props.children[0], /couldn’t confirm/i);
  }
  state.reset();
  globalThis.fetch = async () => Response.json(receipt);
  await render().props.children[1].props.onClick();
  assert.deepEqual(feedback, [["Request closed.", "success"]]);
});

test("a definite commission refusal reports the server error and remains retryable", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });

  globalThis.window = { confirm: () => true, location: { reload() {} } };
  const state = stateHooks();
  const feedback = [];
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ error: "A maker must express interest first." }, { status: 400 });
  };
  const Button = loadWithStubs("src/app/commission/[param]/MarkStatusButtons.tsx", {
    react: state.hooks,
    "react/jsx-runtime": { ...jsx, jsxs: jsx.jsx, Fragment: "fragment" },
    "next/navigation": { useRouter: () => ({ refresh() {} }) },
    "@/components/Toast": {
      useToast: () => ({ toast: (message, kind) => feedback.push([message, kind]) }),
    },
  }).default;
  const render = () => state.rerender(() => Button({ requestId: "brief" }));

  await render().props.children[0].props.onClick();
  await render().props.children[0].props.onClick();

  assert.equal(calls, 2);
  assert.deepEqual(feedback, [
    ["A maker must express interest first.", "error"],
    ["A maker must express interest first.", "error"],
  ]);
});

test("only the commission route's exact conflict is treated as a terminal state", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });

  globalThis.window = { confirm: () => true, location: { reload() {} } };
  const state = stateHooks();
  globalThis.fetch = async () => Response.json(
    { error: "Temporary conflict" },
    { status: 409 },
  );
  const Button = loadWithStubs("src/app/commission/[param]/MarkStatusButtons.tsx", {
    react: state.hooks,
    "react/jsx-runtime": { ...jsx, jsxs: jsx.jsx, Fragment: "fragment" },
    "next/navigation": { useRouter: () => ({ refresh() {} }) },
    "@/components/Toast": { useToast: () => ({ toast() {} }) },
  }).default;
  const render = () => state.rerender(() => Button({ requestId: "brief" }));

  await render().props.children[1].props.onClick();
  assert.match(render().props.children[0], /couldn’t confirm/i);

  state.reset();
  globalThis.fetch = async () => Response.json(
    { error: "Commission request is no longer open" },
    { status: 409 },
  );
  await render().props.children[1].props.onClick();
  assert.match(render().props.children[0], /no longer open/i);
});

async function bookmark(t, respond, initialSaved = false) {
  const previous = globalThis.window;
  const location = new URL(initialSaved ? "/account/saved?tab=posts&page=2" : "/blog/oak?comments=2#comments", "https://grainline.test");
  globalThis.window = { location };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const currentTarget = { isConnected: true };
  const state = stateHooks();
  const feedback = [], visits = [], changes = [];
  state.hooks.useContext = () => (...args) => changes.push(args);
  const request = t.mock.method(globalThis, "fetch", respond);
  const Button = loadWithStubs("src/components/SaveBlogButton.tsx", {
    react: state.hooks,
    "react/jsx-runtime": { ...jsx, jsxs: jsx.jsx },
    "next/navigation": { useRouter: () => ({ push: href => visits.push(href) }) },
    "@/components/Toast": {
      useToast: () => ({ toast: (message, kind) => feedback.push([message, kind]) }),
    },
    "@/lib/signInHere": loadWithStubs("src/lib/signInHere.ts", {
      "@/lib/internalReturnUrl": await import("../src/lib/internalReturnUrl.ts"),
    }),
  }).default;
  const render = () => state.rerender(() => Button({ slug: "maker/story", initialSaved }));
  const submit = render().props.onClick;
  return { render, click: () => submit({ currentTarget }), request, visits, feedback, changes, currentTarget, location };
}

test("saved posts accept only the requested server-confirmed state", async (t) => {
  const { click, render, request, feedback } = await bookmark(t, async () => Response.json({ saved: false }));
  await Promise.all([click(), click()]);
  assert.equal(request.mock.callCount(), 1);
  assert.equal(request.mock.calls[0].arguments[0], "/api/blog/maker%2Fstory/save");
  assert.equal(render().props["aria-pressed"], false);
  assert.deepEqual(feedback, [[
    "Couldn’t confirm the change. Refresh to check your saved posts.",
    "error",
  ]]);
});

for (const initial of [false, true]) {
  for (const [kind, response] of [
    ["contradictory", saved => Response.json({ saved, error: "Rejected" })],
    ["accepted", saved => Response.json({ saved }, { status: 202 })],
    ["redirected", saved => ({ ok: true, status: 200, redirected: true, json: async () => ({ saved }) })],
  ]) {
    test(`post ${initial ? "removal" : "save"} with ${kind} response leaves Saved unchanged until confirmed`, async t => {
      let first = true;
      const f = await bookmark(t, async () => first ? response(!initial) : Response.json({ saved: !initial }), initial);
      await f.click();
      assert.equal(f.render().props["aria-pressed"], initial);
      assert.deepEqual(f.changes, []);
      assert.equal(f.feedback.at(-1)[1], "error");
      assert.equal(f.request.mock.calls[0].arguments[1].redirect, "error");
      first = false;
      await f.click();
      assert.equal(f.render().props["aria-pressed"], !initial);
      assert.deepEqual(f.changes, [["maker/story", !initial]]);
    });
  }

  for (const next of ["left", "reopened", "stayed"]) {
    test(`late sign-in on post ${initial ? "removal" : "save"} respects the active page (${next})`, async t => {
      const pending = Promise.withResolvers();
      const f = await bookmark(t, () => pending.promise, initial);
      const url = f.location.pathname + f.location.search + f.location.hash;
      const saving = f.click();
      if (next === "left") f.location.href = "https://grainline.test/support";
      if (next === "reopened") f.currentTarget.isConnected = false;
      pending.resolve(Response.json({ error: "Unauthorized" }, { status: 401 }));
      await saving;
      assert.deepEqual(f.visits, next === "stayed" ? ["/sign-in?redirect_url=" + encodeURIComponent(url)] : []);
      assert.equal(f.request.mock.callCount(), 1);
      assert.equal(f.request.mock.calls[0].arguments[1].method, initial ? "DELETE" : "POST");
      assert.equal(f.render().props["aria-pressed"], initial);
    });
  }
}
