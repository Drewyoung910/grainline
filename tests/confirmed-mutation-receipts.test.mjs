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

test("commission interest navigates only with the exact durable receipt", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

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

  let response = { conversationId: "thread" };
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json(response);
  };

  const malformedClick = render().props.children[0].props.onClick;
  assert.equal(render().props.children[0].props.type, "button");
  await Promise.all([malformedClick(), malformedClick()]);
  assert.equal(calls, 1);
  assert.deepEqual(navigation, []);
  assert.equal(render().props.children[1].props.role, "alert");

  state.reset();
  response = { conversationId: "..", alreadyInterested: false };
  await render().props.children[0].props.onClick();
  assert.deepEqual(navigation, []);
  assert.equal(render().props.children[1].props.role, "alert");

  state.reset();
  response = { conversationId: "thread", alreadyInterested: true };
  await render().props.children[0].props.onClick();
  assert.deepEqual(navigation, ["/messages/thread"]);
  assert.equal(render().props.href, "/messages/thread");

  state.reset();
  globalThis.fetch = async () => {
    const redirected = Response.json({ conversationId: "other", alreadyInterested: true });
    Object.defineProperty(redirected, "redirected", { value: true });
    return redirected;
  };
  await render().props.children[0].props.onClick();
  assert.deepEqual(navigation, ["/messages/thread"]);
  assert.equal(render().props.children[1].props.role, "alert");
});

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

test("saved posts accept only the requested server-confirmed state", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const state = stateHooks();
  const feedback = [];
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ saved: false });
  };
  const Button = loadWithStubs("src/components/SaveBlogButton.tsx", {
    react: state.hooks,
    "react/jsx-runtime": { ...jsx, jsxs: jsx.jsx },
    "next/navigation": { useRouter: () => ({ push() {} }) },
    "@/components/Toast": {
      useToast: () => ({ toast: (message, kind) => feedback.push([message, kind]) }),
    },
    "@/lib/signInHere": { signInPathForCurrentPage: () => "/sign-in" },
  }).default;
  const render = () => state.rerender(() => Button({ slug: "maker/story", initialSaved: false }));

  const click = render().props.onClick;
  await Promise.all([click(), click()]);
  assert.equal(calls, 1);
  assert.equal(render().props["aria-pressed"], false);
  assert.deepEqual(feedback, [[
    "Couldn’t confirm the change. Refresh to check your saved posts.",
    "error",
  ]]);
});
