import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const navigation = createRequire(import.meta.url)("next/navigation");
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const copy = { offline: "offline copy", unconfirmed: "unconfirmed copy" };

// Runs the action ActionForm hands to React.
function submit(t, action, { onLine = true, connectionErrorMessage = copy } = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { onLine }, configurable: true });
  t.after(() => original ? Object.defineProperty(globalThis, "navigator", original) : delete globalThis.navigator);
  let wrapped;
  const ActionForm = loadWithStubs("src/components/ActionForm.tsx", {
    "next/navigation": navigation,
    react: {
      createContext: () => ({ Provider: "provider" }),
      useActionState: (run, state) => { wrapped = run; return [state, () => {}]; },
      useEffect() {}, useRef: (current) => ({ current }), useState: (value) => [value, () => {}],
    },
    "react/jsx-runtime": { jsx: () => null, jsxs: () => null },
    "@/hooks/useUnsavedChangesGuard": { useUnsavedChangesGuard: () => ({ armHistoryGuard() {} }) },
  }).default;
  ActionForm({ action, children: null, connectionErrorMessage });
  return wrapped({ ok: false }, new FormData());
}
const dropped = async () => { throw new TypeError("Failed to fetch"); };

test("a send that never got an answer is reported, never shown as sent", async (t) => {
  assert.deepEqual(await submit(t, dropped, { onLine: false }), { ok: false, error: "offline copy" });
});

test("with a connection but no answer, it admits it can't tell", async (t) => {
  assert.deepEqual(await submit(t, dropped), { ok: false, error: "unconfirmed copy" });
});

test("redirects from a server action still reach the router", async (t) => {
  const signal = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
  await assert.rejects(submit(t, async () => { throw signal; }), signal);
});

test("forms that did not opt in behave as before", async (t) => {
  await assert.rejects(submit(t, dropped, { connectionErrorMessage: null }), /Failed to fetch/);
});

test("a nested routing error reaches Next even when messages opt in", async t => {
  const signal = Object.assign(new Error("Not found"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  await assert.rejects(submit(t, async () => { throw new Error("wrapped", { cause: signal }); }), signal);
});

test("ordinary server refusals and successful results pass through once", async t => {
  for (const result of [{ ok: false, error: "Please shorten your message." }, { ok: true }]) {
    let calls = 0;
    const answer = await submit(t, async () => { calls++; return result; });
    assert.equal(answer, result);
    assert.equal(calls, 1);
  }
});

test("the thread marks only a saved message as sent, and every refusal has words", () => {
  const thread = readFileSync("src/components/ThreadMessages.tsx", "utf8");
  const page = readFileSync("src/app/messages/[id]/page.tsx", "utf8");
  assert.match(thread, /m\.id === lastOwnMessageId && <> · Sent<\/>/);
  const send = page.slice(page.indexOf("async function sendMessage"), page.indexOf("async function archiveThread"));
  assert.doesNotMatch(send, /return \{ ok: false \}/);
  assert.doesNotMatch(send, /error: "blocked"/);
});
