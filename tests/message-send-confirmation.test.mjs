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

test("confirmed sends clear only the submitted prefix and preserve replacement drafts", t => {
  const original = globalThis.document;
  globalThis.document = new EventTarget();
  t.after(() => { globalThis.document = original; });
  const form = new EventTarget(), field = { form, value: "" };
  const effects = [], slots = [];
  let cursor = 0;
  const jsx = (type, props) => ({ type, props });
  const Composer = loadWithStubs("src/components/MessageComposer.tsx", {
    react: {
      useRef(value) { return slots[cursor++] ??= { current: value }; },
      useState(value) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = value;
        return [slots[index], next => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
      },
      useCallback(fn) { return fn; }, useLayoutEffect() {}, useEffect(fn) { effects.push(fn); },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/components/ActionForm": { useActionFormPending: () => false },
    "@/components/PrivateMessageAttachments": { default: "picker" },
    "@/lib/textLength": { codePointLength: text => Array.from(text).length },
  }).default;
  const find = (node, type) => node?.type === type ? node : Array.isArray(node)
    ? node.map(child => find(child, type)).find(Boolean) : node?.props && find(node.props.children, type);
  function render() {
    cursor = 0;
    const tree = Composer({ successEventFormId: "chat", conversationId: "thread", viewerId: "me", attachmentsEnabled: true });
    const input = find(tree, "textarea").props;
    input.ref.current = field;
    field.value = input.value;
    return { input, picker: find(tree, "picker").props };
  }
  const { input, picker } = render();
  for (const run of effects.splice(0)) run();
  const type = value => { field.value = value; input.onChange({ target: field }); };
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
  const acknowledge = formId => document.dispatchEvent(new CustomEvent("actionform:ok", { detail: { formId } }));
  type("Oak");
  picker.onBlocked(true);
  assert.equal(submit(), false);
  picker.onBlocked(false);
  assert.equal(submit(), true);
  type("Oak\n  Next line");
  acknowledge("unrelated");
  assert.equal(render().input.value, "Oak\n  Next line");
  acknowledge("chat");
  assert.equal(render().input.value, "\n  Next line");
  type("Oak");
  submit();
  type("");
  type("Oak table");
  acknowledge("chat");
  assert.equal(render().input.value, "Oak table");
  submit();
  acknowledge("chat");
  assert.equal(render().input.value, "");
});
