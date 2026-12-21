import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { RENDERED_ACCOUNT_HEADER } from "../src/lib/renderedAccountPrecondition.ts";

const VIEWER_ID = "user_original";
const renderJsx = (type, props) => ({ type, props });
const jsx = { jsx: renderJsx, jsxs: renderJsx };

function findElement(node, type) {
  if (!node || typeof node !== "object") return null;
  if (node.type === type) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const match = findElement(child, type);
    if (match) return match;
  }
  return null;
}

function fixture(t, respond) {
  const states = [];
  const refs = [];
  const calls = [];
  const notices = [];
  const signOuts = [];
  let stateCursor = 0;
  let refCursor = 0;
  let localClears = 0;
  const clerk = {
    user: { id: VIEWER_ID },
    signOut: async options => { signOuts.push(options); },
  };

  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(init);
    return respond();
  });

  const Component = loadWithStubs("src/components/AccountDeletionButton.tsx", {
    react: {
      useState(initial) {
        const index = stateCursor++;
        if (!(index in states)) states[index] = initial;
        return [states[index], value => { states[index] = value; }];
      },
      useRef(initial) {
        const index = refCursor++;
        if (!(index in refs)) refs[index] = { current: initial };
        return refs[index];
      },
    },
    "react/jsx-runtime": jsx,
    "@clerk/nextjs": {
      useClerk: () => clerk,
      useUser: () => ({ user: clerk.user }),
      useReverification: fn => fn,
    },
    "@clerk/nextjs/errors": { isReverificationCancelledError: () => false },
    "@/components/Toast": {
      useToast: () => ({ toast: (message, kind) => notices.push([message, kind]) }),
    },
    "@/lib/signInHere": { signInPathForCurrentPage: () => "/sign-in" },
    "@/lib/localAccountState": {
      clearSignedOutLocalAccountState: () => { localClears += 1; },
    },
    "@/lib/renderedAccountPrecondition": { RENDERED_ACCOUNT_HEADER },
  }).AccountDeletionButton;

  const render = () => {
    stateCursor = 0;
    refCursor = 0;
    return Component({ viewerId: VIEWER_ID });
  };
  const confirm = () => {
    findElement(render(), "input").props.onChange({ target: { value: "DELETE" } });
  };
  const click = () => findElement(render(), "button").props.onClick();

  return {
    calls,
    click,
    confirm,
    notices,
    signOuts,
    localClears: () => localClears,
  };
}

test("account deletion accepts only its exact nonredirected JSON receipt", async t => {
  const redirected = Response.json({ ok: true });
  Object.defineProperty(redirected, "redirected", { value: true });
  const unexpected = Response.json({ ok: true, source: "another handler" });
  const contradictory = Response.json({ ok: true, error: "not actually confirmed" });
  const responses = [redirected, unexpected, contradictory, Response.json({ ok: true })];
  const subject = fixture(t, () => responses.shift());
  subject.confirm();

  await subject.click();
  assert.match(subject.notices.at(-1)[0], /couldn't confirm account deletion/i);
  assert.equal(subject.signOuts.length, 0);

  await subject.click();
  assert.match(subject.notices.at(-1)[0], /couldn't confirm account deletion/i);
  assert.equal(subject.signOuts.length, 0);

  await subject.click();
  assert.match(subject.notices.at(-1)[0], /couldn't confirm account deletion/i);
  assert.equal(subject.signOuts.length, 0);

  await subject.click();
  assert.equal(subject.signOuts.length, 1);
  assert.equal(subject.localClears(), 1);
  assert.equal(subject.calls[0].redirect, "error");
  assert.equal(subject.calls[0].headers[RENDERED_ACCOUNT_HEADER], VIEWER_ID);
});

test("same-tick deletion clicks share one client lock", async t => {
  let resolveResponse;
  const subject = fixture(t, () => new Promise(resolve => { resolveResponse = resolve; }));
  subject.confirm();

  const first = subject.click();
  const second = subject.click();
  assert.equal(subject.calls.length, 1);
  resolveResponse(Response.json({ error: "Account deletion is already in progress." }, { status: 409 }));
  await Promise.all([first, second]);

  assert.equal(subject.calls.length, 1);
  assert.equal(subject.signOuts.length, 0);
  assert.match(subject.notices.at(-1)[0], /already in progress/i);
});
