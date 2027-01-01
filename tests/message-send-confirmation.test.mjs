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
      useEffect() {}, useLayoutEffect() {}, useRef: (current) => ({ current }), useState: (value) => [value, () => {}],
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

function composerFixture(t, reopen) {
  const original = globalThis.document;
  globalThis.document = new EventTarget();
  t.after(() => { globalThis.document = original; });
  const form = new EventTarget(), field = Object.assign(new EventTarget(), { form, value: "" });
  const effects = [], slots = [];
  let cursor = 0;
  const jsx = (type, props) => ({ type, props });
  let pending = false;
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
    "@/components/ConversationArchiveButton": { useReopenThread: () => reopen },
    "@/components/ActionForm": { useActionFormPending: () => pending },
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
    return { input, picker: find(tree, "picker").props, unsent: tree.props["data-unsent-reply"] };
  }
  const { input, picker } = render();
  for (const run of effects.splice(0)) run();
  const type = value => { field.value = value; input.onChange({ target: field }); };
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
  const acknowledge = formId => document.dispatchEvent(new CustomEvent("actionform:ok", { detail: { formId } }));
  function paste(start, end, text) {
    const previous = field.value;
    field.selectionStart = start;
    field.selectionEnd = end;
    const event = name => Object.assign(new Event(name, { cancelable: name === "beforeinput" }), { inputType: "insertFromPaste" });
    if (!field.dispatchEvent(event("beforeinput"))) return;
    field.value = previous.slice(0, start) + text + previous.slice(end);
    field.dispatchEvent(event("input"));
    if (previous !== field.value) input.onChange({ target: field });
  }
  return { render, type, field, submit, acknowledge, picker, paste, setPending(value) { pending = value; } };
}

test("confirmed sends clear only the submitted prefix and preserve replacement drafts", t => {
  let reopened = 0;
  const { render, type, submit, acknowledge, picker } = composerFixture(t, () => { reopened += 1; });
  type("Oak");
  picker.onBlocked(true);
  assert.equal(submit(), false);
  picker.onBlocked(false);
  assert.equal(submit(), true);
  type("Oak\n  Next line");
  acknowledge("unrelated");
  assert.equal(reopened, 0);
  assert.equal(render().input.value, "Oak\n  Next line");
  acknowledge("chat");
  acknowledge("chat");
  assert.equal(reopened, 1);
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

for (const replacement of ["Oak table", "Oak"]) {
  test(`one-step replacement with "${replacement}" survives confirmation of the original "Oak"`, t => {
    const f = composerFixture(t);
    f.type("Oak"); f.submit();
    f.paste(0, 3, replacement);
    f.acknowledge("chat");
    assert.equal(f.render().input.value, replacement);
    f.submit();
    f.acknowledge("chat");
    assert.equal(f.render().input.value, "");
  });
}

test("appending, replacing only the suffix and cancelled pastes still clear the sent text", t => {
  const f = composerFixture(t);
  f.type("Oak 🪵"); f.submit();
  f.field.addEventListener("beforeinput", event => event.preventDefault(), { once: true });
  f.paste(0, 6, "Oak 🪵 shelf");
  f.paste(6, 6, " shelf");
  f.paste(7, 12, "table");
  f.acknowledge("chat");
  assert.equal(f.render().input.value, " table");
});

test("the reply marker exposes only presence for text, photos and unfinished work", t => {
  const f = composerFixture(t);
  const marked = () => f.render().unsent;
  assert.equal(marked(), undefined);
  f.type("unfinished");
  assert.equal(marked(), true);
  f.type("");
  f.picker.onBlocked(true);
  assert.equal(marked(), true);
  f.picker.onBlocked(false);
  assert.equal(marked(), undefined);
  f.picker.onChange([{ key: "fixture", name: "piece.jpg" }]);
  assert.equal(marked(), true);
  f.picker.onChange([]);
  f.setPending(true);
  assert.equal(marked(), true);
  f.setPending(false);
  assert.equal(marked(), undefined);
});

function replyExits(t) {
  const composer = composerFixture(t);
  const previous = globalThis.window;
  const prompts = [];
  let allow = false;
  globalThis.window = Object.assign(new EventTarget(), {
    location: new URL("https://fixture.invalid/messages/thread"),
    history: { state: null },
    confirm(message) { prompts.push(message); return allow; },
  });
  t.after(() => { globalThis.window = previous; });
  const effects = [], cleanups = [];
  const react = {
    useRef: current => ({ current }),
    useEffect: fn => effects.push(fn),
    useLayoutEffect() {},
    useCallback: fn => fn,
  };
  const guard = loadWithStubs("src/hooks/useUnsavedChangesGuard.ts", { react });
  const draft = loadWithStubs("src/lib/messageDraftNavigation.ts");
  const Shell = loadWithStubs("src/components/MessagesShell.tsx", {
    react,
    "next/navigation": { usePathname: () => window.location.pathname },
    "@/hooks/useUnsavedChangesGuard": guard,
    "@/lib/messageDraftNavigation": draft,
  }).default;
  const shell = Shell({ children: null });
  let attached = true;
  const querySelector = selector => attached && selector === "[data-unsent-reply]" && composer.render().unsent ? {} : null;
  // Node's EventTarget needs the options object to remove a capture listener.
  const remove = document.removeEventListener.bind(document);
  document.removeEventListener = (name, listener, capture) => remove(name, listener, { capture });
  document.getElementById = id => id === "chat" ? { querySelector } : null;
  if (shell.props.ref) shell.props.ref.current = { querySelector, contains: anchor => anchor.inside };
  for (const effect of effects) cleanups.push(effect());
  function click(href, options = {}, inside = false, target = "") {
    document.closest = selector => selector === "a[href]" ? { href, target, inside } : null;
    const event = Object.assign(new Event("click", { cancelable: true }), { button: 0, ...options });
    if (!document.dispatchEvent(event)) return false;
    if (inside === "inbox") draft.guardReplyNavigation("chat")(event);
    return !event.defaultPrevented;
  }
  return { composer, prompts, click, guard, detachComposer() { attached = false; }, approve() { allow = true; }, unmount() { cleanups.forEach(fn => fn?.()); } };
}

test("header and sidebar links check the current reply while Back and rail still prompt once", t => {
  const f = replyExits(t);
  assert.equal(f.click("/browse"), true);
  assert.equal(f.guard.confirmDraftNavigation(), true);
  assert.deepEqual(f.prompts, []);
  f.composer.type("Oak");
  for (const path of ["/", "/browse", "/cart", "/dashboard", "/messages"]) assert.equal(f.click(path), false);
  assert.equal(f.prompts.length, 5);
  assert.equal(f.composer.render().input.value, "Oak");
  assert.equal(f.click("/messages", {}, "inbox"), false);
  f.approve();
  assert.equal(f.click("/messages/other", {}, "inbox"), true);
  assert.equal(f.prompts.length, 7);
  assert.equal(f.click("/browse"), true);
  assert.equal(f.prompts.length, 8);
  assert.equal(new Set(f.prompts).size, 1);
  assert.equal(f.composer.render().input.value, "Oak", "a cancelled transition can leave the form mounted");
  f.composer.submit();
  f.composer.acknowledge("chat");
  assert.equal(f.click("/cart"), true);
  assert.equal(f.prompts.length, 8);
});

test("reply navigation skips modified clicks and respects pending work, refresh and cleanup", t => {
  const f = replyExits(t);
  f.composer.picker.onBlocked(true);
  for (const options of [{ button: 1 }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }]) {
    assert.equal(f.click("/browse", options), true);
  }
  assert.equal(f.click("/browse", {}, false, "_blank"), true);
  assert.equal(f.click("#latest"), true);
  assert.equal(f.click("https://other.invalid/"), true);
  assert.equal(f.guard.canRefreshCurrentPage(), false);
  assert.deepEqual(f.prompts, []);
  assert.equal(f.guard.confirmDraftNavigation(), false);
  f.composer.picker.onBlocked(false);
  f.composer.picker.onChange([{ key: "fixture", name: "piece.jpg" }]);
  assert.equal(f.click("/cart"), false);
  f.composer.picker.onChange([]);
  f.composer.setPending(true);
  assert.equal(f.click("/dashboard"), false);
  assert.equal(f.prompts.length, 3);
  const unload = () => {
    const event = new Event("beforeunload", { cancelable: true });
    Object.defineProperty(event, "returnValue", { writable: true });
    return window.dispatchEvent(event);
  };
  assert.equal(unload(), false);
  f.composer.setPending(false);
  assert.equal(unload(), true);
  assert.equal(f.guard.canRefreshCurrentPage(), true);
  f.composer.type("New reply");
  f.unmount();
  assert.equal(f.click("/browse"), true);
  assert.equal(f.guard.confirmDraftNavigation(), true);
  assert.equal(unload(), true);
  assert.equal(f.prompts.length, 3);
});

test("thread shop, listing, commission and custom order links keep the current reply on cancel", t => {
  const f = replyExits(t);
  const exits = ["/seller/maker", "/listing/chair", "/commission/request",
    "/dashboard/listings/custom?conversationId=thread&buyerId=buyer&requestId=fixture"];
  for (const href of exits) assert.equal(f.click(href, {}, true), true);
  f.composer.type("My question");
  window.location.search = "?listing=chair";
  assert.equal(f.click("/messages/thread?returnTo=%2Fmessages", {}, true), true, "Remove listing keeps the same composer");
  assert.equal(f.click(exits[2], { metaKey: true }, true), true);
  assert.equal(f.click(exits[1], {}, true, "_blank"), true);
  assert.equal(f.prompts.length, 0);
  for (const href of exits) assert.equal(f.click(href, {}, true), false, href);
  assert.equal(f.prompts.length, exits.length);
  assert.equal(f.composer.render().input.value, "My question");
  f.approve();
  assert.equal(f.click(exits[3], {}, true), true);
  assert.equal(f.prompts.length, exits.length + 1);
  assert.equal(f.composer.render().input.value, "My question");
});

test("thread exits track live send edits, photos and removal of the composer", t => {
  const f = replyExits(t);
  const leave = () => f.click("/commission/request", {}, true);
  f.composer.picker.onChange([{ key: "fixture", name: "piece.jpg" }]);
  assert.equal(leave(), false);
  f.composer.picker.onChange([]);
  f.composer.type("Sent");
  assert.equal(f.composer.submit(), true);
  f.composer.setPending(true);
  f.composer.type("Sent and another question");
  assert.equal(leave(), false);
  f.composer.acknowledge("chat");
  f.composer.setPending(false);
  assert.equal(f.composer.render().input.value, " and another question");
  assert.equal(leave(), false);
  f.composer.submit();
  f.composer.acknowledge("chat");
  assert.equal(leave(), true);
  f.composer.type("Visible only in this composer");
  assert.equal(leave(), false);
  f.detachComposer();
  assert.equal(leave(), true);
  assert.equal(f.prompts.length, 4);
});
