import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import * as renderedAccount from "../src/lib/renderedAccountPrecondition.ts";
import * as privateResponse from "../src/lib/privateResponse.ts";
import * as originGuard from "../src/lib/requestOriginGuard.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { normalizeFormLineBreaks, normalizeUserText, sanitizeText } from "../src/lib/sanitize.ts";
import { htmlToText } from "../src/lib/emailText.ts";
import { codePointLength } from "../src/lib/textLength.ts";
import { parsePendingPrivateMessageAttachments } from "../src/lib/privateMessageAttachmentInput.ts";
import { firstSearchParams } from "../src/lib/queryParams.ts";
import { messageRouteId, messageSearchQuery } from "../src/lib/messageInputState.ts";
import { readApiErrorMessage } from "../src/lib/apiError.ts";
import { parseMessageCursor } from "../src/lib/messageCursor.ts";
import * as navigation from "../src/lib/messageInboxNavigation.ts";
import * as draftNavigation from "../src/lib/messageDraftNavigation.ts";
import { parseConversationRailPage } from "../src/lib/messageInboxPage.ts";
import {
  CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH,
  CUSTOM_ORDER_REQUEST_VIEWER_HEADER,
  hasUsefulCustomOrderDescription,
} from "../src/lib/customOrderRequestInput.ts";
import { parseMoneyInputToCents } from "../src/lib/money.ts";

const { messageInboxReturnPath } = navigation;
const source = (file) => path.join(process.env.GRAINLINE_FEEDBACK_BASELINE_ROOT || process.cwd(), file);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const nodes = (tree) => !tree || typeof tree !== "object" ? [] : Array.isArray(tree)
  ? tree.flatMap(nodes) : [tree, ...nodes(tree.props?.children)];
const flush = () => new Promise((resolve) => setImmediate(resolve));

// Native fieldsets disable their descendant controls as well as submit buttons.
function enabledFields(tree, inherited = false) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap((node) => enabledFields(node, inherited));
  const disabled = inherited || tree.props?.disabled === true;
  return [
    ...(["input", "textarea", "select"].includes(tree.type) && !disabled ? [tree] : []),
    ...enabledFields(tree.props?.children, tree.type === "fieldset" ? disabled : inherited),
  ];
}

function hooks() {
  const slots = [];
  let cursor = 0;
  let effects = [];
  const transitions = [];
  return {
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (next) => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
      },
      useRef(initial) { return slots[cursor++] ??= { current: initial }; },
      useId() { const index = cursor++; return slots[index] ??= `fixture-${index}`; },
      useTransition() { return [false, (action) => transitions.push(action())]; },
      useEffect(action, deps) {
        const index = cursor++;
        const previous = slots[index];
        if (!previous || !deps || deps.some((value, i) => value !== previous.deps?.[i])) {
          effects.push(() => {
            previous?.cleanup?.();
            slots[index] = { deps, cleanup: action() };
          });
        }
      },
    },
    render(component, props) {
      cursor = 0;
      effects = [];
      const tree = component(props);
      for (const effect of effects) effect();
      return tree;
    },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
    async settle() { await Promise.all(transitions); await flush(); },
  };
}

function archiveFixture(props) {
  const h = hooks();
  const toasts = [];
  const navigations = [];
  let refreshes = 0;
  const Button = loadWithStubs(source("src/components/ConversationArchiveButton.tsx"), {
    "@/lib/messageInboxNavigation": navigation,
    react: { ...h.react, createContext: () => ({}), useContext: () => props.archived }, "react/jsx-runtime": jsx,
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
    "next/navigation": { useRouter: () => ({ push: (href) => navigations.push(href), refresh: () => { refreshes += 1; } }) },
  }).default;
  return { ...h, button: h.render(Button, props), toasts, navigations, refreshes: () => refreshes };
}

test("archive feedback waits for confirmation, preserves its return path and offers one inverse write", async () => {
  let resolve;
  let archives = 0;
  let restores = 0;
  const pending = new Promise((done) => { resolve = done; });
  const f = archiveFixture({
    archived: false,
    archiveAction: async () => { archives += 1; return pending; },
    unarchiveAction: async () => { restores += 1; return { ok: true }; },
  });
  f.button.props.onClick();
  f.button.props.onClick();
  assert.equal(archives, 1, "duplicate clicks cannot submit twice");
  assert.deepEqual(f.toasts, []);
  assert.deepEqual(f.navigations, []);
  resolve({ ok: true, href: "/messages?workspace=workshop&tab=archived" });
  await f.settle();
  assert.equal(f.toasts[0][0], "Conversation archived");
  assert.deepEqual(f.navigations, ["/messages?workspace=workshop&tab=archived"]);
  const undo = f.toasts[0][2].action;
  assert.equal(undo.label, "Undo");
  undo.onClick();
  undo.onClick();
  await f.settle();
  assert.equal(restores, 1);
  assert.equal(f.refreshes(), 1);
  assert.equal(f.navigations.length, 1, "Undo refreshes the present page rather than hijacking later navigation");
});

test("archive failure or lost response never announces success, navigates, or offers Undo", async () => {
  for (const archiveAction of [async () => ({ ok: false, error: "Unavailable" }), async () => { throw new Error("lost response"); }]) {
    const f = archiveFixture({ archived: false, archiveAction, unarchiveAction: async () => ({ ok: true }) });
    f.button.props.onClick();
    await f.settle();
    assert.equal(f.toasts.length, 1);
    assert.equal(f.toasts[0][1], "error");
    assert.equal(f.toasts[0][2], undefined);
    assert.deepEqual(f.navigations, []);
  }
});

test("unarchive offers archive as its inverse and preserves a failed inverse as an error", async () => {
  const f = archiveFixture({
    archived: true, compact: true,
    unarchiveAction: async () => ({ ok: true, href: "/messages?workspace=account" }),
    archiveAction: async () => ({ ok: false, error: "Too many changes" }),
  });
  assert.equal(f.button.props["aria-label"], "Unarchive conversation");
  f.button.props.onClick();
  await f.settle();
  f.toasts[0][2].action.onClick();
  await f.settle();
  assert.equal(f.toasts[1][0], "Too many changes");
  assert.equal(f.toasts[1][1], "error");
  assert.equal(f.refreshes(), 0);
});

function blockFixture(t, response, errorReader = async () => "Unavailable", target = {}) {
  const originals = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, Node: globalThis.Node };
  globalThis.Node = EventTarget;
  t.after(() => Object.assign(globalThis, originals));
  const events = [];
  globalThis.window = Object.assign(new EventTarget(), { setTimeout: () => 1, clearTimeout() {} });
  window.addEventListener("grainline:blocks-changed", (event) => events.push(event.type));
  globalThis.document = Object.assign(new EventTarget(), { body: {} });
  const requests = [];
  globalThis.fetch = async (url, options) => { requests.push({ url, ...options }); return response(options.method, url, options); };
  const h = hooks();
  const toasts = [];
  const navigations = [];
  const Button = loadWithStubs(source("src/components/BlockReportButton.tsx"), {
    "@/lib/textLength": { codePointLength },
    "@/hooks/useOutsidePress": loadWithStubs(source("src/hooks/useOutsidePress.ts"), { react: h.react }),
    react: h.react, "react/jsx-runtime": jsx, "react-dom": { createPortal: (tree) => tree },
    "@/lib/dialogFocus": { useDialogFocus() {} },
    "@/lib/apiError": { readApiErrorMessage: errorReader },
    "@/lib/renderedAccountPrecondition": renderedAccount,
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
    "next/navigation": { useRouter: () => ({ push: (href) => navigations.push(href), refresh() {} }) },
  }).default;
  const props = { viewerId: "clerk-original", targetUserId: "fixture-user", targetName: "Fixture maker", afterBlockHref: "/browse", ...target };
  const render = () => h.render(Button, props);
  render();
  let tree = render();
  nodes(tree).find((node) => node.props?.["aria-label"] === "More options").props.onClick();
  tree = render();
  const block = nodes(tree).find((node) => node.type === "button" && node.props.children === (target.initialBlocked ? "Unblock Fixture maker" : "Block Fixture maker"));
  assert.ok(block);
  return { ...h, block, render, requests, toasts, navigations, events };
}

test("thread block explains draft loss before the action without delaying a block", async t => {
  const ok = () => Response.json({ ok: true, blocked: true });
  const thread = { targetType: "MESSAGE_THREAD", targetId: "thread", afterBlockHref: undefined };
  for (const other of [{}, { ...thread, initialBlocked: true }, { targetType: "LISTING", targetId: "item" }]) {
    const menu = blockFixture(t, ok, undefined, other);
    assert.equal(menu.block.props["aria-describedby"], undefined);
    menu.unmount();
  }

  const menu = blockFixture(t, ok, undefined, thread);
  const hintId = menu.block.props["aria-describedby"];
  assert.ok(hintId, "a block closes this composer and drops its draft");
  const hint = nodes(menu.render()).find(node => node.props?.id === hintId);
  assert.match(hint.props.children, /unsent reply/i);
  assert.equal(menu.requests.length, 0);
  await menu.block.props.onClick();
  assert.deepEqual(menu.requests.map(request => request.method), ["POST"]);
  assert.equal(menu.toasts[0][2].action.label, "Unblock");
  assert.deepEqual(menu.navigations, []);
  menu.unmount();
});

function blockRouteFixture(t) {
  const state = { actor: "original", writes: [], after: [] };
  const route = loadWithStubs(source("src/app/api/users/[id]/block/route.ts"), {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-" + state.actor }) },
    "@/lib/ensureUser": { ensureUser: async () => ({ id: state.actor }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/privateResponse": privateResponse,
    "@/lib/requestOriginGuard": originGuard,
    "@/lib/renderedAccountPrecondition": renderedAccount,
    "@/lib/blockMutationAccess": {
      async createUserBlock(me, target) { state.writes.push(["create", me, target]); return true; },
      async deleteUserBlock(me, target) { state.writes.push(["delete", me, target]); return 1; },
    },
    "next/server": { after: (callback) => state.after.push(callback) },
  });
  const button = blockFixture(t, (method, url, options) =>
    route[method](new Request(new URL(url, "https://example.invalid"), options), {
      params: Promise.resolve({ id: "fixture-user" }),
    }));
  return { state, button };
}

test("an old block menu cannot block or expire checkouts for a different account", async (t) => {
  const { state, button } = blockRouteFixture(t);
  state.actor = "third";
  await button.block.props.onClick();
  assert.deepEqual(state.writes, []);
  assert.equal(state.after.length, 0);
  assert.deepEqual(button.toasts, []);
  assert.deepEqual(button.navigations, []);
});

test("a block that finishes after leaving the old page cannot redirect or show its toast", async (t) => {
  let resolve;
  const pending = new Promise((done) => { resolve = done; });
  const button = blockFixture(t, () => pending);
  const result = button.block.props.onClick();
  button.unmount();
  resolve(Response.json({ ok: true, blocked: true }));
  await result;
  assert.deepEqual(button.navigations, []);
  assert.deepEqual(button.toasts, []);
  assert.deepEqual(button.events, ["grainline:blocks-changed"]);
});

test("Unblock still works after navigation but never removes another account's block", async (t) => {
  for (const actor of ["original", "third"]) {
    const { state, button } = blockRouteFixture(t);
    await button.block.props.onClick();
    assert.deepEqual(button.navigations, ["/browse"]);
    button.unmount();
    state.actor = actor;
    button.toasts[0][2].action.onClick();
    await flush();
    const expected = [["create", "original", "fixture-user"]];
    if (actor === "original") expected.push(["delete", "original", "fixture-user"]);
    assert.deepEqual(state.writes, expected);
    assert.equal(state.after.length, 1);
    assert.equal(button.toasts[1][1], actor === "original" ? "success" : "error");
  }
});

test("blocked account settings refuse a stale viewer before removing a block", async () => {
  const writes = [];
  const { unblockUser } = loadWithStubs(source("src/app/account/blocked/actions.ts"), {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-current" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "current" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/blockMutationAccess": { deleteUserBlock: async (...args) => writes.push(args) },
    "next/cache": { revalidatePath: (path) => writes.push(path) },
  });
  assert.equal((await unblockUser("target", "previous")).ok, false);
  assert.equal((await unblockUser("target")).ok, false);
  assert.deepEqual(writes, []);
  assert.equal((await unblockUser("target", "current")).ok, true);
  assert.deepEqual(writes, [["current", "target"], "/account/blocked"]);
});

test("dismissing a report consumes the outside click without trapping later input", (t) => {
  const f = blockFixture(t, () => { throw new Error("should not write"); });
  const press = () => document.dispatchEvent(new Event("pointerdown", { cancelable: true }));
  const click = () => {
    const event = new Event("click", { cancelable: true });
    return window.dispatchEvent(event) && document.dispatchEvent(event);
  };
  assert.equal(press(), false, "dismissal must not focus an underlying control");
  // No pointerup is guaranteed. The menu stays until an outside click or Escape.
  assert.ok(nodes(f.render()).some(node => node.props?.role === "dialog"));
  assert.equal(click(), false);
  assert.equal(nodes(f.render()).some(node => node.props?.role === "dialog"), false);
  assert.equal(click(), true, "another click must not be cancelled");
  assert.equal(f.requests.length, 0);
});

test("confirmed block provides an honest Unblock action, not restoration of irreversible side effects", async (t) => {
  const f = blockFixture(t, (method) => ({ ok: true, json: async () => ({ ok: true, blocked: method === "POST" }) }));
  await f.block.props.onClick();
  assert.deepEqual(f.requests.map((request) => request.method), ["POST"]);
  assert.deepEqual(f.navigations, ["/browse"]);
  const action = f.toasts[0][2]?.action;
  assert.equal(action?.label, "Unblock");
  action.onClick();
  action.onClick();
  await flush();
  assert.deepEqual(f.requests.map((request) => request.method), ["POST", "DELETE"]);
  assert.match(f.toasts[1][0], /aren't restored/);
  assert.deepEqual(f.events, ["grainline:blocks-changed", "grainline:blocks-changed"]);
});

test("failed or malformed block responses offer no inverse and leave the menu closable", async (t) => {
  const f = blockFixture(t, () => ({ ok: true, json: async () => ({ ok: false, blocked: false }) }));
  await f.block.props.onClick();
  assert.deepEqual(f.toasts, []);
  assert.deepEqual(f.navigations, []);
  let tree = f.render();
  nodes(tree).find((node) => node.props?.["aria-label"] === "More options").props.onClick();
  tree = f.render();
  assert.equal(nodes(tree).find((node) => node.props?.["aria-label"] === "More options").props["aria-expanded"], false);
});

test("report details count code points like the API and keep overlong drafts editable", async (t) => {
  const f = blockFixture(t, () => Response.json({ ok: true }));
  nodes(f.render()).find((node) => node.props?.children === "Report Fixture maker").props.onClick();
  const details = () => nodes(f.render()).find((node) => node.type === "textarea").props;
  const send = () => nodes(f.render()).find((node) => node.props?.children === "Send report").props;
  const exact = "x".repeat(499) + "🪵";
  details().onChange({ target: { value: exact + "y" } });
  assert.equal(details().value, exact + "y");
  assert.equal(details().maxLength, undefined);
  assert.equal(details()["aria-invalid"], true);
  const reason = nodes(f.render()).find((node) => node.type === "select").props;
  assert.ok(reason.id);
  assert.notEqual(reason.id, details().id);
  assert.ok(nodes(f.render()).some((node) => node.type === "label" && node.props.htmlFor === reason.id));
  assert.ok(details()["aria-describedby"]);
  assert.ok(nodes(f.render()).some((node) => node.props?.id === details()["aria-describedby"]));
  assert.ok(nodes(f.render()).some((node) => node.type === "label" && node.props.htmlFor === details().id));
  assert.equal(send().disabled, true);
  await send().onClick();
  assert.equal(f.requests.length, 0);
  details().onChange({ target: { value: exact } });
  assert.equal(send().disabled, false);
  await send().onClick();
  assert.equal(JSON.parse(f.requests[0].body).details, exact);
  f.unmount();
});

test("report double clicks send once and leave the dialog open until confirmation", async (t) => {
  let resolve;
  const pending = new Promise((done) => { resolve = done; });
  const f = blockFixture(t, () => pending);
  nodes(f.render()).find((node) => node.props?.children === "Report Fixture maker").props.onClick();
  const send = nodes(f.render()).find((node) => node.props?.children === "Send report");
  const first = send.props.onClick();
  const second = send.props.onClick();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].headers[renderedAccount.RENDERED_ACCOUNT_HEADER], "clerk-original");
  nodes(f.render()).find((node) => node.props?.["aria-label"] === "More options").props.onClick();
  assert.equal(nodes(f.render()).some((node) => node.props?.role === "dialog"), true);
  resolve({ ok: true, json: async () => ({ ok: true }) });
  await Promise.all([first, second]);
  assert.equal(nodes(f.render()).some((node) => node.props?.role === "status"), true);
});

test("unconfirmed report responses preserve the draft rather than thanking the user", async (t) => {
  const f = blockFixture(t, () => ({ ok: true, json: async () => ({ ok: false }) }));
  nodes(f.render()).find((node) => node.props?.children === "Report Fixture maker").props.onClick();
  nodes(f.render()).find((node) => node.type === "textarea").props.onChange({ target: { value: "Keep these report details" } });
  await nodes(f.render()).find((node) => node.props?.children === "Send report").props.onClick();
  const tree = f.render();
  assert.equal(nodes(tree).some((node) => node.props?.role === "status"), false);
  assert.equal(nodes(tree).find((node) => node.type === "textarea").props.value, "Keep these report details");
  assert.match(nodes(tree).find((node) => node.props?.role === "alert").props.children, /Couldn't confirm/);
});

test("a pending report locks its submitted fields and restores them unchanged after refusal", async (t) => {
  let resolve;
  const pending = new Promise((done) => { resolve = done; });
  const f = blockFixture(t, () => pending);
  nodes(f.render()).find((node) => node.props?.children === "Report Fixture maker").props.onClick();
  nodes(f.render()).find((node) => node.type === "select").props.onChange({ target: { value: "OTHER" } });
  nodes(f.render()).find((node) => node.type === "textarea").props.onChange({ target: { value: "Fixture report details" } });
  const sending = nodes(f.render()).find((node) => node.props?.children === "Send report").props.onClick();
  const activeFields = enabledFields(f.render()).length;
  const submitted = JSON.parse(f.requests[0].body);
  resolve({ ok: false, json: async () => ({ error: "Fixture refusal" }) });
  await sending;
  const tree = f.render();
  assert.equal(activeFields, 0, "success must not discard report edits made during sending");
  assert.deepEqual(submitted, { reason: "OTHER", details: "Fixture report details" });
  assert.equal(enabledFields(tree).length, 2);
  assert.equal(nodes(tree).find((node) => node.type === "select").props.value, "OTHER");
  assert.equal(nodes(tree).find((node) => node.type === "textarea").props.value, "Fixture report details");
  assert.equal(nodes(tree).some((node) => node.props?.role === "status"), false);
  assert.deepEqual(f.toasts, []);
});

for (const operation of ["block", "report"]) {
  test(`${operation} shows retry-aware text from an actual 429 response without announcing success`, async (t) => {
    const f = blockFixture(t, () => new Response("Too many requests", {
      status: 429,
      headers: { "content-type": "text/plain", "Retry-After": "120" },
    }), readApiErrorMessage);
    if (operation === "block") {
      await f.block.props.onClick();
    } else {
      nodes(f.render()).find((node) => node.props?.children === "Report Fixture maker").props.onClick();
      await nodes(f.render()).find((node) => node.props?.children === "Send report").props.onClick();
    }
    const tree = f.render();
    assert.equal(nodes(tree).find((node) => node.props?.role === "alert").props.children, "Too many requests Try again in 2 minutes.");
    assert.deepEqual(f.toasts, []);
    assert.deepEqual(f.navigations, []);
    assert.deepEqual(f.events, []);
    assert.equal(nodes(tree).some((node) => node.props?.role === "status"), false);
  });
}

function customRequestFixture(t, response, inboxReturnPath, triggerProps) {
  const originals = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, FormData: globalThis.FormData };
  t.after(() => Object.assign(globalThis, originals));
  globalThis.window = { confirm: () => true };
  globalThis.document = { body: {}, addEventListener() {}, removeEventListener() {} };
  const fields = { description: "A small white oak table for the hallway", dimensions: "24 by 12 inches", budget: "250", timeline: "no_rush" };
  globalThis.FormData = class { get(name) { return fields[name] ?? ""; } };
  const requests = [];
  globalThis.fetch = async (url, options) => { requests.push({ url, ...options }); return response(); };
  const h = hooks();
  const navigations = [];
  const Form = loadWithStubs(source("src/components/CustomOrderRequestForm.tsx"), {
    react: h.react, "react/jsx-runtime": jsx, "react-dom": { createPortal: (tree) => tree },
    "@/lib/dialogFocus": { useDialogFocus() {}, useBodyScrollLock() {} },
    "@/lib/customOrderRequestInput": {
      CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH,
      CUSTOM_ORDER_REQUEST_VIEWER_HEADER,
      hasUsefulCustomOrderDescription,
    },
    "@/lib/money": { parseMoneyInputToCents },
    "@/lib/messageInputState": { messageRouteId },
    "@/lib/apiError": { readApiErrorMessage },
    "@/lib/messageInboxNavigation": { messageInboxReturnPath },
    "next/navigation": { useRouter: () => ({ push: (href) => navigations.push(href) }) },
  }).default;
  const props = triggerProps ?? { viewerId: "original-viewer", sellerUserId: "fixture-maker", sellerName: "Fixture maker", inboxReturnPath };
  const render = () => h.render(Form, props);
  render();
  nodes(render()).find((node) => node.type === "button").props.onClick();
  nodes(render()).find((node) => node.type === "textarea").props.onChange({ target: { value: fields.description } });
  const form = () => nodes(render()).find((node) => node.type === "form");
  const submit = () => form().props.onSubmit({ preventDefault() {}, currentTarget: {} });
  return { fields, render, requests, navigations, submit, submitHandler: () => form().props.onSubmit, description: fields.description };
}

test("custom requests omit only a blank budget and preserve the buyer's text for server validation", async t => {
  const f = customRequestFixture(t, () => Response.json({ error: "Check your budget." }, { status: 400 }));
  for (const budget of ["", "125.50", "999999999999999"]) {
    f.fields.budget = budget;
    await f.submit();
    assert.equal(JSON.parse(f.requests.at(-1).body).budget, budget || undefined);
  }
});

test("custom requests reject duplicate submits before the pending render and retain their draft on failure", async (t) => {
  let resolve;
  const pending = new Promise((done) => { resolve = done; });
  const f = customRequestFixture(t, () => pending);
  const first = f.submit();
  const second = f.submit();
  assert.equal(f.requests.length, 1);
  const close = nodes(f.render()).find((node) => node.props?.["aria-label"] === "Sending request; close unavailable");
  close.props.onClick();
  assert.equal(nodes(f.render()).some((node) => node.props?.role === "dialog"), true);
  resolve(Response.json({ error: "Temporarily unavailable" }, { status: 400 }));
  await Promise.all([first, second]);
  assert.equal(nodes(f.render()).find((node) => node.type === "textarea").props.value, f.description);
  assert.match(nodes(f.render()).find((node) => node.props?.role === "alert").props.children, /Temporarily unavailable/);
  assert.deepEqual(f.navigations, []);
});

test("a pending custom request locks fields without dropping its submitted form values", async (t) => {
  let resolve;
  const pending = new Promise((done) => { resolve = done; });
  const f = customRequestFixture(t, () => pending);
  const sending = f.submit();
  const tree = f.render();
  const activeFields = enabledFields(tree).length;
  const submitted = JSON.parse(f.requests[0].body);
  const pendingStatus = nodes(tree).find((node) => node.props?.role === "status");
  resolve(Response.json({ error: "Fixture refusal" }, { status: 400 }));
  await sending;
  const restored = f.render();
  assert.equal(activeFields, 0, "success must not discard custom-request edits made during sending");
  assert.deepEqual(submitted, {
    sellerUserId: "fixture-maker", description: f.description,
    dimensions: "24 by 12 inches", budget: "250", timeline: "no_rush",
  });
  assert.match(pendingStatus.props.children, /Sending your custom order request/);
  assert.equal(enabledFields(restored).length, 4);
  assert.equal(nodes(restored).find((node) => node.type === "textarea").props.value, f.description);
  assert.equal(nodes(restored).some((node) => node.props?.children === "Request sent"), false);
  assert.deepEqual(f.navigations, []);
});

test("custom requests require a confirmed conversation instead of displaying false success", async (t) => {
  const f = customRequestFixture(t, () => Response.json({}));
  await f.submit();
  const tree = f.render();
  assert.equal(nodes(tree).some((node) => node.props?.role === "status"), false);
  assert.equal(nodes(tree).find((node) => node.type === "textarea").props.value, f.description);
  assert.match(nodes(tree).find((node) => node.props?.role === "alert").props.children, /Check Messages before sending again/);
});

test("reopening an unconfirmed request keeps the submitted details available without allowing edits or a second send", async t => {
  const f = customRequestFixture(t, () => { throw new TypeError("Lost response"); });
  f.fields.timeline = "2_weeks";
  const submit = f.submitHandler();
  await f.submit();
  const sent = JSON.parse(f.requests[0].body);
  nodes(f.render()).find(node => node.props?.["aria-label"] === "Close custom order request").props.onClick();
  assert.equal(nodes(f.render()).some(node => node.type === "form"), false);
  nodes(f.render()).find(node => node.type === "button").props.onClick();
  const tree = nodes(f.render());
  const field = name => tree.find(node => node.props?.name === name).props;
  for (const name of ["description", "dimensions", "budget", "timeline"]) {
    assert.equal(field(name).value ?? field(name).defaultValue, sent[name], name);
  }
  for (const name of ["description", "dimensions", "budget"]) assert.equal(field(name).readOnly, true);
  assert.equal(field("timeline").disabled, true);
  assert.match(tree.find(node => node.props?.role === "alert").props.children, /Check Messages before sending again/);
  assert.ok(tree.some(node => node.props?.children === "Close"));
  await submit({ preventDefault() {}, currentTarget: {} });
  await f.submit();
  assert.equal(f.requests.length, 1);
});

test("a definite custom-request refusal still allows correction and clears the next form after success", async t => {
  let response = Response.json({ error: "Correct your dimensions" }, { status: 400 });
  const f = customRequestFixture(t, () => response);
  await f.submit();
  assert.equal(enabledFields(f.render()).length, 4);
  for (const field of enabledFields(f.render())) assert.equal(Boolean(field.props.readOnly), false);
  f.fields.dimensions = "18 by 9 inches";
  response = Response.json({ conversationId: "fixture-thread" });
  await f.submit();
  assert.equal(JSON.parse(f.requests[1].body).dimensions, "18 by 9 inches");
  nodes(f.render()).find(node => node.props?.["aria-label"] === "Close custom order request").props.onClick();
  nodes(f.render()).find(node => node.type === "button").props.onClick();
  for (const field of enabledFields(f.render())) assert.ok(!field.props.value && !field.props.defaultValue);
});

test("opening the confirmed custom request keeps only bounded inbox context and closes its dialog", async (t) => {
  const f = customRequestFixture(t, () => Response.json({ conversationId: "fixture-thread" }), "/messages?workspace=workshop&tab=unread&q=oak&extra=discard");
  await f.submit();
  nodes(f.render()).find((node) => node.props?.children === "View conversation").props.onClick();
  assert.equal(nodes(f.render()).some((node) => node.props?.role === "dialog"), false);
  assert.deepEqual(f.navigations, ["/messages/fixture-thread?returnTo=%2Fmessages%3Fworkspace%3Dworkshop%26tab%3Dunread%26q%3Doak"]);
});

function threadRequestButton(query) {
  return loadWithStubs(source("src/components/ThreadCustomOrderButton.tsx"), {
    "react/jsx-runtime": jsx,
    "next/navigation": { useSearchParams: () => new URLSearchParams(query) },
    "@/lib/messageInboxNavigation": { messageInboxReturnPath },
    "@/components/CustomOrderRequestForm": { default: "request-form" },
  }).default;
}

test("one responsive thread request keeps the same lock after an uncertain send", async (t) => {
  const maker = { sellerProfileId: "shop", displayName: "Oak Shop", acceptsCustomOrders: true };
  const { requestButtons } = await serverArchiveFixture(undefined, maker);
  assert.equal(requestButtons.length, 1, "a second hidden form would have an independent send lock");
  assert.equal(requestButtons[0].key, JSON.stringify(["clerk-fixture", "other"]), "keep the draft scoped to both parties");
  const trigger = threadRequestButton("workspace=workshop")(requestButtons[0].props);
  assert.equal(trigger.props.triggerAriaLabel, "Request custom order");
  assert.equal(trigger.props.viewerId, "clerk-fixture");
  assert.equal(trigger.props.sellerUserId, "other");
  assert.equal(trigger.props.sellerName, "Oak Shop");
  const f = customRequestFixture(t, () => { throw new TypeError("Lost response"); }, undefined, trigger.props);
  await f.submit();
  nodes(f.render()).find(node => node.props?.children === "Close").props.onClick();
  assert.equal(nodes(f.render()).some(node => node.type === "form"), false);
  nodes(f.render()).find(node => node.type === "button").props.onClick();
  assert.equal(nodes(f.render()).find(node => node.props?.children === "Send request").props.disabled, true);
  await f.submit();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].headers[CUSTOM_ORDER_REQUEST_VIEWER_HEADER], "clerk-fixture");
  assert.equal(JSON.parse(f.requests[0].body).sellerUserId, "other");
});

test("listing and shop request dialogs reset when the displayed buyer or maker changes", async () => {
  const { publicShopLayoutFixture } = await import("./helpers/public-shop-layout-fixture.mjs");
  const paths = await import("../src/lib/publicPaths.ts");
  const root = process.env.GRAINLINE_FEEDBACK_BASELINE_ROOT || process.cwd();
  async function requests(userId, ownerUserId) {
    const seller = {
      id: "artificial-shop", displayName: "Fixture", userId: ownerUserId, ownerAccountActive: true,
      createdAt: new Date("2025-01-01Z"), viewerIsOwner: false, acceptsCustomOrders: true,
      galleryImageUrls: [], galleryAltTexts: [], featuredListingIds: [], faqs: [],
    };
    const shared = {
      "@clerk/nextjs/server": { auth: async () => ({ userId }) },
      "@/lib/userIdentityAccess": {
        userClerkGate: () => ({ id: `db-${userId}` }), userIdByClerkId: () => ({ id: `db-${userId}` }),
      },
      "@/components/CustomOrderRequestForm": { default: "custom-request" },
    };
    const shop = await publicShopLayoutFixture(root, {
      ...shared,
      "@/lib/sellerProfilePublicAccess": {
        sellerPublicProfile: () => seller, sellerPublicViewTarget: () => ({ ownerUserId }),
      },
    });
    const Page = loadWithStubs(source("src/app/listing/[id]/page.tsx"), {
      ...shared,
      react: { cache: fn => fn },
      "@/lib/db": { prisma: { review: {
        aggregate: () => ({ _avg: { ratingX2: null }, _count: { _all: 0 } }), findMany: () => [],
      } } },
      "@/lib/listingDetailAccess": { listingActorDetailSource: () => ({
        id: "desk", title: "Desk", sellerId: seller.id, status: "ACTIVE", stockQuantity: 1,
        listingType: "IN_STOCK", priceCents: 20000, currency: "usd", photos: [], variantGroups: [], tags: [],
      }) },
      "@/lib/queryParams": await import("../src/lib/queryParams.ts"),
      "@/lib/publicPaths": paths,
      "@/lib/listingVisibility": { canViewListingDetail: () => true, isPublicListingDetail: () => true },
      "@/lib/sellerProfileListingDetailAccess": { sellerListingDetailProfile: () => seller },
      "@/lib/blocks": { getBlockedUserIdsFor: () => new Set() },
      "@/lib/favoriteAccess": { ownerFavoriteListingIds: () => new Set() },
      "@/lib/sellerRatingSummary": { getSellerRatingMap: () => new Map() },
      "@/lib/listingPublicCatalogAccess": { listingPublicCatalogPage: async () => ({ listings: [] }) },
    }).default;
    const listing = await Page({
      params: Promise.resolve({ id: paths.routeSegmentWithSlug("desk", "Desk", "listing") }),
      searchParams: Promise.resolve({}),
    });
    return [listing, shop].map(page => {
      const request = nodes(page).find(node => node.type === "custom-request");
      assert.equal(request.props.viewerId, userId);
      assert.equal(request.props.sellerUserId, ownerUserId);
      return request.key;
    });
  }
  const original = await requests("buyer-a", "maker-a");
  assert.deepEqual(original, await requests("buyer-a", "maker-a"));
  for (const next of [await requests("buyer-b", "maker-a"), await requests("buyer-a", "maker-b")]) {
    assert.deepEqual({
      listingRetainsDraft: next[0] === original[0],
      shopRetainsDraft: next[1] === original[1],
    }, { listingRetainsDraft: false, shopRetainsDraft: false });
  }
});

test("no thread request action is offered when the maker is on vacation", async () => {
  const { requestButtons } = await serverArchiveFixture(undefined, {
    sellerProfileId: "shop", acceptsCustomOrders: true, vacationMode: true,
  });
  assert.equal(requestButtons.length, 0);
});

test("the thread custom-order trigger carries its current workspace through the real client wrapper", () => {
  for (const query of ["returnTo=%2Fmessages%3Fworkspace%3Daccount%26tab%3Dsent", "workspace=workshop"]) {
    const Button = threadRequestButton(query);
    const tree = Button({ viewerId: "original-viewer", sellerUserId: "fixture-maker", sellerName: "Fixture maker" });
    assert.equal(tree.props.viewerId, "original-viewer");
    assert.equal(tree.props.inboxReturnPath, query.startsWith("returnTo") ? "/messages?workspace=account&tab=sent" : "/messages?workspace=workshop");
  }
});

test("custom requests bind the rendered viewer and require an exact confirmed conversation", async (t) => {
  const ambiguousResponses = [
    ["lost response", () => { throw new TypeError("Failed to fetch"); }],
    ["server failure", () => Response.json({ conversationId: "fixture-thread" }, { status: 500 })],
    ["contradictory receipt", () => Response.json({ conversationId: "fixture-thread", error: "contradiction" })],
    ["invalid conversation", () => Response.json({ conversationId: ".." })],
    ["negative receipt", () => Response.json({ conversationId: "fixture-thread", ok: false })],
  ];
  for (const [name, response] of ambiguousResponses) {
    await t.test(name, async (t) => {
      const f = customRequestFixture(t, response);
      const capturedSubmit = f.submitHandler();
      await capturedSubmit({ preventDefault() {}, currentTarget: {} });
      await capturedSubmit({ preventDefault() {}, currentTarget: {} });
      const tree = nodes(f.render());
      assert.match(tree.find((node) => node.props?.role === "alert").props.children, /Check Messages before sending again/);
      assert.equal(tree.find((node) => node.type === "textarea").props.value, f.description);
      assert.equal(tree.find((node) => node.props?.children === "Send request").props.disabled, true);
      assert.equal(f.requests.length, 1, "an ambiguous create cannot be retried from the stale form");
    });
  }

  await t.test("confirmed receipt", async (t) => {
    const f = customRequestFixture(t, () => Response.json({ conversationId: "fixture-thread" }));
    const confirmedSubmit = f.submitHandler();
    await confirmedSubmit({ preventDefault() {}, currentTarget: {} });
    await confirmedSubmit({ preventDefault() {}, currentTarget: {} });
    assert.equal(f.requests.length, 1, "a captured handler cannot repeat a confirmed request");
    assert.equal(f.requests.at(-1).headers[CUSTOM_ORDER_REQUEST_VIEWER_HEADER], "original-viewer");
    assert.equal(f.requests.at(-1).redirect, "error");
    assert.equal(nodes(f.render()).some((node) => node.props?.children === "Request sent"), true);
  });
});

test("an account switch stops a custom request before it consumes quota", async () => {
  let quotaChecks = 0;
  const { POST } = loadWithStubs(source("src/app/api/messages/custom-order-request/route.ts"), {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "changed-viewer" }) },
    "@/lib/customOrderRequestInput": {
      CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH,
      CUSTOM_ORDER_REQUEST_VIEWER_HEADER,
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/ratelimit": {
      safeRateLimit: async () => {
        quotaChecks += 1;
        return { success: false, reset: Date.now() + 1_000 };
      },
      rateLimitResponse: () => new Response(null, { status: 429 }),
    },
    zod: await import("zod"),
  });

  const response = await POST(new Request("https://fixture.invalid/api/messages/custom-order-request", {
    method: "POST",
    headers: { [CUSTOM_ORDER_REQUEST_VIEWER_HEADER]: "original-viewer" },
  }));
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /account changed/i);
  assert.equal(quotaChecks, 0);

  const stalePageResponse = await POST(new Request("https://fixture.invalid/api/messages/custom-order-request", {
    method: "POST",
  }));
  assert.equal(stalePageResponse.status, 409);
  assert.match((await stalePageResponse.json()).error, /page is out of date/i);
  assert.equal(quotaChecks, 0, "an older page cannot bypass the rendered-viewer binding");
});

const messageEmail = loadWithStubs(source("src/lib/email.ts"), {
  "@/lib/sanitize": { normalizeUserText },
  "@/lib/emailBaseUrl": { EMAIL_APP_URL: "https://example.invalid" },
  "@/lib/env": { requiredProductionEnv: () => "" },
  "@/lib/emailSuppression": { normalizeEmailAddress: value => value },
});

async function serverArchiveFixture(search = { returnTo: "/messages?workspace=workshop" }, maker = null, archiveDates = {}) {
  const actor = { id: "actor", name: "Person", banned: false, deletedAt: null };
  const other = { id: "other", name: "Other" };
  const people = new Map([["clerk-fixture", actor], ["clerk-other", other]]);
  const state = {
    clerkId: "clerk-fixture",
    rateChecks: [],
    allowed: true,
    deferred: [],
    deliveries: [],
    refreshes: [],
    sends: [],
    signedIn: true,
    writable: true,
    writes: [],
  };
  const Page = loadWithStubs(source("src/app/messages/[id]/page.tsx"), {
    "@/lib/queryParams": { firstSearchParams },
    "@/lib/messageInputState": { messageRouteId },
    "@/lib/textLength": { codePointLength },
    "@/lib/profanity": { containsProfanity: () => ({ flagged: false }) },
    "@/lib/sanitize": { normalizeFormLineBreaks, sanitizeText },
    "@/lib/privateMessageAttachmentInput": { parsePendingPrivateMessageAttachments },
    "@/lib/privateMessageAttachments": {
      privateMessageAttachmentsEnabled: () => true,
      verifyPrivateMessageUpload: (_actorId, _viewerId, _threadId, key) =>
        key === state.expiredKey ? null : "upload",
      sendPrivateMessageAttachment: async () => {
        state.sends.push("image");
        return { messageId: "image", recipientId: "other" };
      },
    },
    "@/lib/db": { prisma: { $transaction: async (fn) => {
      const result = await fn({});
      if (state.rejectCommit) throw new Error("commit failed");
      state.committed = true;
      return result;
    } } },
    "next/server": { after: callback => {
      assert.equal(state.committed, true);
      state.deferred.push(callback);
    } },
    "@/lib/userEmailDeliveryAccess": {
      userEmailDeliveryRecipient: async () => state.emailJob
        ? { email: "test@example.invalid", name: "Recipient" }
        : null,
    },
    "@/lib/emailBaseUrl": { EMAIL_APP_URL: "https://example.invalid" },
    "@/lib/email": messageEmail,
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerCore: async () => {
        if (state.lookupFailed) throw new Error("shop unavailable");
        return state.senderShop ?? null;
      },
    },
    "@/lib/emailOutboxImmediate": loadWithStubs(
      source("src/lib/emailOutboxImmediate.ts"),
    ),
    "@/lib/emailOutbox": {
      processEmailOutboxJobById: id => state.deliveries.push(id),
    },
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { MESSAGE: "MESSAGE" } },
    "@/components/ActionForm": { default: "send-form" },
    "@/components/MessageThreadBackLink": { default: "back-link" },
    "@/components/MessageComposer": { default: "message-composer" },
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicProfile: async () => maker,
      sellerParticipantConversationListingTarget: async (...args) => {
        state.listing = args;
        return args[2] === "oak" ? { id: "oak", title: "Oak table" } : null;
      },
    },
    "react/jsx-runtime": { ...jsx, jsx: (type, props, key) => ({ type, props, key }) },
    "@clerk/nextjs/server": { auth: async () => ({ userId: state.clerkId }) },
    "next/navigation": { redirect: (href) => { throw new Error(`REDIRECT:${href}`); } },
    "next/cache": { revalidatePath: (...args) => state.refreshes.push(args) },
    "@/lib/userIdentityAccess": {
      userClerkGate: async (_db, id) => people.get(id) ?? null,
      userClerkActor: async (_db, id) => state.signedIn ? people.get(id) ?? null : null,
    },
    "@/lib/conversationMessageAuthority": {
      enqueueActorConversationMessageEmail: (_actor, messageId, email) => {
        state.rendered = email;
        state.emailSource = messageId;
        return state.emailJob;
      },
      sendActorOrdinaryMessage: async (sender, _thread, { body }) => {
        state.sends.push(body);
        return { messageId: "sent", recipientId: sender === actor.id ? other.id : actor.id };
      },
      getActorConversation: async () => ({ id: "thread", userAId: "actor", userBId: "other", contextListingId: null, ...archiveDates }),
      listLatestActorMessages: async () => [],
      setActorConversationArchived: async (...args) => { state.writes.push(args); return state.writable; },
    },
    "@/lib/userRelationshipAccess": { userConversationParticipants: async () => [actor, other] },
    "@/lib/blockAccess": { userBlockPairIsBlocked: async () => false },
    "@/lib/messageRecipientState": { messagingUnavailableReason: () => null },
    "@/lib/sellerProfileParticipantAccess": { sellerConversationParticipantCards: async () => maker ? [maker] : [] },
    "@/components/ThreadCustomOrderButton": { default: "thread-request" },
    "@/lib/ratelimit": { safeRateLimit: async (_limiter, id) => {
      state.rateChecks.push(id);
      return { success: state.allowed };
    } },
    "@/lib/messageInboxNavigation": {
      messageInboxReturnPath: (returnTo) => returnTo || "/messages",
      messageInboxActionPath: (returnTo, archived) => `${returnTo}${archived ? "&tab=archived" : ""}`,
      messageThreadInboxPath: navigation.messageThreadInboxPath,
    },
    "@/components/ConversationArchiveButton": { default: "archive-button", ThreadArchiveProvider: "archive-provider" },
  }).default;
  const tree = await Page({ params: Promise.resolve({ id: "thread" }), searchParams: Promise.resolve(search) });
  state.back = nodes(tree).find(node => node.type === "back-link")?.props;
  state.composer = nodes(tree).find(node => node.type === "message-composer")?.props;
  const button = nodes(tree).find((node) => node.type === "archive-button");
  assert.ok(button, "thread exposes its protected archive and unarchive actions to the feedback control");
  const send = nodes(tree).find(node => node.type === "send-form")?.props.action;
  const copy = nodes(tree).find(node => node.type === "send-form")?.props.connectionErrorMessage;
  const requestButtons = nodes(tree).filter(node => node.type === "thread-request");
  const archiveButtons = nodes(tree).filter(node => node.type === "archive-button").map(node => node.props);
  const formId = nodes(tree).find(node => node.type === "send-form")?.props.id;
  const archivedAt = nodes(tree).find(node => node.type === "archive-provider")?.props.archivedAt;
  const threadUser = nodes(tree).find(node => node.props?.otherUser)?.props.otherUser;
  return { threadUser, ...state, state, actor, send, copy, requestButtons, archiveButtons, formId, archivedAt, ...button.props };
}

test("the composer warns an unanswered send may already be saved, even if now offline", async () => {
  const f = await serverArchiveFixture();
  for (const copy of [f.copy?.offline, f.copy?.unconfirmed]) {
    assert.match(copy, /confirm/i);
    assert.match(copy, /check the conversation/i);
  }
});

test("multipart messages count each textarea newline once before checking and saving", async () => {
  const f = await serverArchiveFixture();
  const form = new FormData();
  const body = "😀\n".repeat(100) + "x".repeat(1797) + "END";
  form.set("body", body + "!");
  const tooLong = await f.send(null, await new Response(form).formData());
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /2,000/);
  assert.deepEqual(f.sends, []);

  form.set("body", body);
  const submitted = await new Response(form).formData();
  assert.equal(codePointLength(submitted.get("body")), 2100);
  assert.equal((await f.send(null, submitted)).ok, true);
  assert.deepEqual(f.sends, [body]);
});

for (const action of ["send", "archiveAction", "unarchiveAction"]) {
  test(`a stale thread cannot run ${action} as the other participant`, async () => {
    const f = await serverArchiveFixture();
    const form = new FormData();
    if (action === "send") form.set("body", "😀\n".repeat(100) + "x".repeat(1800));
    const submitted = await new Response(form).formData();
    if (action === "send") assert.equal(codePointLength(submitted.get("body")), 2100);
    f.state.clerkId = "clerk-other";
    const result = await f[action](null, submitted);
    assert.equal(result.ok, false);
    assert.match(result.error, /account changed.*refresh/i);
    assert.deepEqual(f.rateChecks, []);
    assert.deepEqual(f.sends, []);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.refreshes, []);
  });
}

test("ordinary messages save visible plain text and keep the original ampersand", async () => {
  const f = await serverArchiveFixture();
  const data = new FormData();
  data.set("body", " <b>Oak</b> & Iron ");
  assert.equal((await f.send(null, data)).ok, true);
  assert.deepEqual(f.sends, ["Oak & Iron"]);
});

for (const [description, shop, expected] of [
  ["shop using a support name", "Grainline Support", "from the shop Grainline Support"],
  ["ordinary shop", "Oak & Iron", "from the shop Oak & Iron"],
  ["stored escaped shop", "O'Brien &amp; Daughters", "from the shop O'Brien & Daughters"],
  ["member without a shop", null, "from the profile Person"],
  ["failed shop lookup", null, null],
]) {
  test(`new message email identifies the display name source (${description})`, async () => {
    const f = await serverArchiveFixture();
    f.state.senderShop = shop ? { displayName: shop } : null;
    f.state.lookupFailed = expected === null;
    f.state.emailJob = { created: false, job: null };
    const data = new FormData();
    data.set("body", "Private message fixture");
    assert.equal((await f.send(null, data)).ok, true);
    const { recipientEmail, subject, html } = f.state.rendered;
    const text = htmlToText(html);
    assert.equal(recipientEmail, "test@example.invalid");
    assert.equal(subject, "New message on Grainline");
    assert.ok(text.includes(`Hi Recipient,\nYou have a new message ${expected ?? "on Grainline"}.`), text);
    assert.doesNotMatch(text, /The sender uses|Someone/);
    assert.match(html, /href="https:\/\/example\.invalid\/messages\/thread"/);
    assert.match(text, /Open the conversation to read and reply/);
    assert.doesNotMatch(html, /Private message fixture|&amp;amp;|sent you a message/);
    if (shop === "Oak & Iron") assert.match(html, /Oak &amp; Iron/);
    if (!expected) assert.doesNotMatch(text, /from the (?:shop|profile)/);
    if (!expected || shop) assert.doesNotMatch(text, /Person/);
    assert.deepEqual(f.deliveries, []);
  });
}

test("message sends acknowledge before a newly queued email delivery attempt", async () => {
  for (const imageOnly of [false, true]) {
    const f = await serverArchiveFixture();
    const data = new FormData();
    if (imageOnly) {
      data.set(
        "attachments",
        JSON.stringify([{ key: "messagePrivateImage/clerk/thread/photo.jpg" }]),
      );
    } else {
      data.set("body", "Hello");
    }
    f.state.emailJob = { created: true, job: { id: "job" } };

    assert.equal((await f.send(null, data)).ok, true);
    assert.equal(f.state.emailSource, imageOnly ? "image" : "sent");
    assert.deepEqual(f.deliveries, []);
    assert.equal(f.deferred.length, 1);

    await f.deferred.shift()();
    assert.deepEqual(f.deliveries, ["job"]);
  }
});

test("message send does not reschedule an existing email job", async () => {
  for (const emailJob of [
    null,
    { created: false, job: { id: "existing" } },
  ]) {
    const f = await serverArchiveFixture();
    f.state.emailJob = emailJob;
    const data = new FormData();
    data.set("body", "Follow up");

    assert.equal((await f.send(null, data)).ok, true);
    assert.deepEqual(f.deferred, []);
    assert.deepEqual(f.deliveries, []);
  }
});

test("a rejected message commit cannot start an email delivery attempt", async () => {
  const f = await serverArchiveFixture();
  f.state.rejectCommit = true;
  f.state.emailJob = { created: true, job: { id: "uncommitted" } };
  const data = new FormData();
  data.set("body", "Uncommitted reply");

  await assert.rejects(f.send(null, data), /commit failed/);
  assert.equal(f.state.emailSource, "sent");
  assert.deepEqual(f.deferred, []);
  assert.deepEqual(f.deliveries, []);
});

test("no clipped or missing message leaves the composer with an image", async () => {
  const f = await serverArchiveFixture();
  const data = new FormData();
  data.set("attachments", JSON.stringify([{ key: "messagePrivateImage/clerk/thread/photo.jpg" }]));
  for (const body of ["½".repeat(800), "<b></b>", "x".repeat(2001)]) {
    data.set("body", body);
    const result = await f.send(null, data);
    assert.equal(result.ok, false);
    assert.ok(result.error);
    assert.deepEqual(f.sends, []);
  }
  data.set("body", "😀".repeat(2000));
  assert.equal((await f.send(null, data)).ok, true);
  assert.deepEqual(f.sends, [data.get("body"), "image"]);
});

test("an expired attachment identifies its position without exposing its storage key", async () => {
  const f = await serverArchiveFixture();
  f.state.expiredKey = "messagePrivateImage/clerk/thread/expired.jpg";
  const data = new FormData();
  data.set("body", "Two images");
  data.set("attachments", JSON.stringify([
    { key: "messagePrivateImage/clerk/thread/confirmed.jpg" },
    { key: f.state.expiredKey },
  ]));

  const result = await f.send(null, data);
  assert.equal(result.ok, false);
  assert.match(result.error, /Image 2 of 2 expired or may already have been sent/i);
  assert.doesNotMatch(result.error, /messagePrivateImage|expired\.jpg/);
  assert.deepEqual(f.sends, []);
});

test("losing account access before submit produces visible feedback", async () => {
  const f = await serverArchiveFixture();
  f.state.signedIn = false;
  const result = await f.send(null, new FormData());
  assert.equal(result.ok, false);
  assert.ok(result.error);
  assert.deepEqual(f.sends, []);
});

test("repeated thread parameters use only the first listing and inbox", async () => {
  const f = await serverArchiveFixture({ listing: ["oak", "ash"], returnTo: ["/messages?workspace=account", "/wrong"] });
  assert.deepEqual(f.state.listing, ["actor", "other", "oak"]);
  assert.equal((await f.archiveAction(null, new FormData())).href, "/messages?workspace=account&tab=archived");
});

function inboxSearch(props) {
  const Controls = loadWithStubs(source("src/components/MessageInboxControls.tsx"), {
    "react/jsx-runtime": jsx, "next/link": { default: "link" },
    "@/components/SegmentedControl": { default: "tabs" },
  }).default;
  const tree = nodes(Controls({ tab: "unread", query: "", unreadTotal: 1, awaitingReplyTotal: 0, ...props }));
  return {
    field: tree.find(n => n.props?.name === "q").props,
    clear: tree.find(n => n.props?.["aria-label"] === "Clear message search"),
    tabs: tree.find(n => n.type === "tabs").props.options,
  };
}

test("phone inbox clears an unsent search locally without adding it to tab links", () => {
  const { field, clear, tabs } = inboxSearch({ workspace: "workshop" });
  const input = { value: "oak & iron", focus() { this.focused = true; } };
  assert.equal(field.defaultValue, "");
  assert.equal(clear?.type, "button");
  assert.equal(clear.props.type, "button");
  assert.match(field.className, /\bpeer\b/);
  assert.match(clear.props.className, /peer-placeholder-shown:hidden/);
  clear.props.onClick({ currentTarget: { form: { querySelector(selector) {
    assert.equal(selector, 'input[name="q"]');
    return input;
  } } } });
  assert.equal(input.value, "");
  assert.equal(input.focused, true);
  assert.equal(tabs.find(tab => tab.value === "sent").href, "/messages?workspace=workshop&tab=sent");
});

test("rail Clear keeps its existing query callback and returns focus to its own search", () => {
  const changes = [];
  const { clear } = inboxSearch({ compact: true, query: "maple", onQueryChange: value => changes.push(value) });
  clear.props.onClick({ currentTarget: { form: { querySelector: () => ({ focus: () => changes.push("focused") }) } } });
  assert.deepEqual(changes, ["", "focused"]);
});

test("phone inbox still clears a committed search by link and keeps the workspace and tab", () => {
  const { clear, tabs } = inboxSearch({ query: "oak & iron", workspace: "account" });
  assert.equal(clear.type, "link");
  assert.equal(clear.props.href, "/messages?workspace=account&tab=unread");
  assert.equal(tabs.find(tab => tab.value === "sent").href, "/messages?workspace=account&tab=sent&q=oak+%26+iron");
});

test("mobile inbox keeps the first cursor, search and workspace even on an empty filtered page", async () => {
  const reads = [];
  const Page = loadWithStubs(source("src/app/messages/page.tsx"), {
    "react/jsx-runtime": jsx,
    "next/link": { default: "link" },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-fixture" }) },
    "@/lib/queryParams": { firstSearchParams },
    "@/lib/messageInputState": { messageSearchQuery },
    "@/lib/messageCursor": { parseMessageCursor },
    "@/lib/messageInboxNavigation": navigation,
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "actor" }) },
    "@/lib/sellerProfileParticipantAccess": { sellerConversationParticipantCards: async () => [] },
    "@/lib/conversationMessageAuthority": {
      listActorConversationInbox: async (_, options) => {
        reads.push(options);
        return Array.from({ length: 51 }, (_, i) => ({
          id: "thread-" + (99 - i), userAId: "actor", userB: { id: "other" },
          updatedAt: new Date(1710000000000), unreadCount: i === 50 ? 1 : 0,
        }));
      },
      countActorUnreadMessages: async () => 1,
    },
  }).default;
  const child = Page({ searchParams: Promise.resolve({
    tab: ["unread", "sent"], workspace: ["account", "workshop"], q: ["oak", "ash"],
    before: ["1720000000000", "1"], beforeId: ["first", "second"],
  }) }).props.children;
  const tree = await child.type(child.props);
  assert.equal(reads[0].cursor.id, "first");
  assert.equal(reads[0].query, "oak");
  assert.equal(reads[0].archived, false);
  const base = "/messages?workspace=account&tab=unread&q=oak";
  assert.deepEqual(nodes(tree).filter(n => n.type === "link").map(n => n.props.href),
    [base, base + "&before=1710000000000&beforeId=thread-50"]);
});

test("thread actions return confirmed destinations only after the existing actor-bound write", async () => {
  const f = await serverArchiveFixture();
  assert.deepEqual(await f.archiveAction(null, new FormData()), { ok: true, href: "/messages?workspace=workshop&tab=archived" });
  assert.deepEqual(await f.unarchiveAction(null, new FormData()), { ok: true, href: "/messages?workspace=workshop" });
  assert.deepEqual(f.writes, [["actor", "thread", true], ["actor", "thread", false]]);
  assert.deepEqual(f.refreshes, [["/messages", "layout"], ["/messages", "layout"]]);
});

test("archive feedback cannot bypass account, rate-limit or unavailable-conversation denial", async () => {
  const f = await serverArchiveFixture();
  f.actor.banned = true;
  assert.equal((await f.archiveAction(null, new FormData())).ok, false);
  assert.deepEqual(f.writes, []);
  f.actor.banned = false;
  f.state.allowed = false;
  assert.equal((await f.unarchiveAction(null, new FormData())).ok, false);
  assert.deepEqual(f.writes, []);
  f.state.allowed = true;
  f.state.writable = false;
  const denied = await f.archiveAction(null, new FormData());
  assert.equal(denied.ok, false);
  assert.equal(denied.href, undefined);
  assert.deepEqual(f.refreshes, []);
});

test("admin order lists link known shops without inventing a profile for legacy orders", async () => {
  for (const pagePath of ["src/app/admin/orders/page.tsx", "src/app/admin/flagged/page.tsx"]) {
    const row = { id: "order-fixture", sellerProfileId: "shop-fixture", sellerLabel: "Fixture workshop", items: [], itemCount: 0, createdAt: new Date("2026-12-08T00:00:00Z") };
    const Page = loadWithStubs(source(pagePath), {
      "react/jsx-runtime": jsx, "next/link": { default: "a" },
      "@/lib/adminPageAccess": { requireAdminPageAccess: async () => ({ id: "staff" }) },
      "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
      "@/lib/orderStaffReadAuthority": { readStaffOrderPage: async () => ({ totalCount: 1, safePage: 1, orders: [row] }) },
      "@/lib/publicPaths": { publicSellerPath: (id) => `/seller/${id}` },
    }).default;
    const render = () => Page({ searchParams: Promise.resolve({}) });
    const linked = nodes(await render()).find((node) => node.props?.href === "/seller/shop-fixture");
    assert.equal(linked?.props.children, row.sellerLabel);
    row.sellerProfileId = null;
    assert.equal(nodes(await render()).some((node) => node.props?.href?.startsWith("/seller/")), false);
  }
});

test("contextual Messages opts into a shared viewport frame instead of stacking a second full-height page", async () => {
  const Shell = loadWithStubs(source("src/components/MessageWorkspaceShell.tsx"), {
    "react/jsx-runtime": jsx,
    "next/navigation": {
      usePathname: () => "/messages/thread",
      useSearchParams: () => new URLSearchParams("returnTo=%2Fmessages%3Fworkspace%3Daccount"),
    },
    "@/lib/messageInboxNavigation": await import("../src/lib/messageInboxNavigation.ts"),
    "@/components/WorkspaceShell": { default: "workspace-shell" },
  }).default;
  const tree = Shell({ children: "thread", workshopSidebar: "workshop", accountSidebar: "account" });
  assert.equal(tree.props.kindOverride, "account");
  assert.equal(tree.props.fitViewport, true);
  assert.equal(tree.props.children, "thread");
});

test("message-only viewport sizing does not constrain ordinary account or Workshop pages", () => {
  const Shell = loadWithStubs(source("src/components/WorkspaceShell.tsx"), {
    "react/jsx-runtime": jsx,
    "next/navigation": { usePathname: () => "/account" },
    "@/lib/workspaceNav": { workspaceKindForPath: () => "account" },
  }).default;
  const normal = Shell({ children: "settings", accountSidebar: "account" });
  assert.doesNotMatch(normal.props.className, /grid-rows|100dvh/);
  const messages = Shell({ children: "thread", accountSidebar: "account", fitViewport: true });
  assert.match(messages.props.className, /grid-cols-\[minmax\(0,1fr\)\]/);
  assert.match(messages.props.className, /grid-rows-\[auto_auto_minmax\(0,1fr\)\]/);
  assert.match(messages.props.className, /100dvh/);
});

test("a confirmed reply clears only the sender's captured archive version", async () => {
  const archivedAAt = new Date("2026-12-01T10:00:00Z");
  const archivedBAt = new Date("2026-12-02T10:00:00Z");
  const f = await serverArchiveFixture({}, null, { archivedAAt, archivedBAt });
  assert.equal(f.archivedAt, archivedAAt.toISOString());
  assert.equal((await serverArchiveFixture({}, null, { archivedBAt })).archivedAt, null);

  const h = hooks();
  const { ThreadArchiveProvider } = loadWithStubs(source("src/components/ConversationArchiveButton.tsx"), {
    react: { ...h.react, createContext: () => ({ Provider: "provider" }), useCallback: fn => fn },
    "react/jsx-runtime": jsx,
  });
  const render = archivedAt => h.render(ThreadArchiveProvider, { archivedAt }).props.value;
  const olderSend = render(f.archivedAt);
  olderSend();
  assert.equal(render(f.archivedAt), undefined);
  const newer = archivedBAt.toISOString();
  const newerSend = render(newer);
  olderSend();
  assert.equal(typeof render(newer), "function");
  newerSend();
  olderSend();
  assert.equal(render(newer), undefined);
});

test("both archive controls target only this thread's reply form", async () => {
  const { formId, archiveButtons } = await serverArchiveFixture();
  assert.equal(formId, "message-composer-thread");
  assert.deepEqual(archiveButtons.map(button => button.composerFormId), [formId, formId]);
});

test("archive and restore keep drafts started before or during the write in the same thread", async t => {
  const previous = { window: globalThis.window, document: globalThis.document };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.window = { location: new URL("https://fixture.invalid/messages/thread") };
  for (const archived of [true, false]) {
    for (const initial of [true, false]) {
      let dirty = initial;
      globalThis.document = Object.assign(new EventTarget(), {
        getElementById: id => id === "message-composer-thread" ? {
          querySelector: selector => selector === "[data-unsent-reply]" && dirty ? {} : null,
        } : null,
      });
      let finish;
      const change = () => new Promise(resolve => { finish = resolve; });
      const f = archiveFixture({ archived, composerFormId: "message-composer-thread", archiveAction: change, unarchiveAction: change });
      f.button.props.onClick();
      dirty = !initial;
      finish({ ok: true, href: "/messages" });
      await f.settle();
      assert.deepEqual(f.navigations, []);
      assert.equal(f.refreshes(), 0);
      assert.equal(f.toasts[0][2].action.label, "Undo");
    }
  }
});

test("archive follows the current inbox filters when the rail changes during a save", async t => {
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const target = (returnTo) => new URL("https://example.test/messages/thread?" + new URLSearchParams({ returnTo }));
  for (const archived of [false, true]) {
    const start = "/messages?workspace=workshop&q=oak";
    globalThis.window = { location: target(start) };
    const server = await serverArchiveFixture({ returnTo: start });
    const f = archiveFixture({ ...server, archived });
    f.button.props.onClick();
    const current = "/messages?workspace=workshop&q=maple&before=1000&beforeId=other";
    window.location = target(current);
    await f.settle();
    assert.deepEqual(server.state.writes, [["actor", "thread", !archived]]);
    assert.deepEqual(f.navigations, [navigation.messageInboxActionPath(current, !archived)]);
    assert.equal(f.toasts[0][2].action.label, "Undo");
  }
});

test("a late archive confirmation cannot move the reader out of a different thread", async t => {
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  globalThis.window = { location: new URL("https://example.test/messages/thread") };
  let settle;
  const f = archiveFixture({ archived: false, archiveAction: () => new Promise(resolve => { settle = resolve; }) });
  f.button.props.onClick();
  window.location = new URL("https://example.test/messages/other");
  settle({ ok: true, href: "/messages?tab=archived" });
  await f.settle();
  assert.deepEqual(f.navigations, []);
  assert.equal(f.refreshes(), 0);
});

function desktopInbox(t) {
  const previous = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, previous));
  const h = hooks();
  const location = new URL("https://fixture.invalid/messages/thread?listing=oak");
  const router = {};
  const timers = new Set();
  globalThis.window = Object.assign(new EventTarget(), {
    location, matchMedia: () => Object.assign(new EventTarget(), { matches: true }),
    history: { replaceState(_, __, path) { location.href = new URL(path, location).href; } },
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
  });
  globalThis.document = new EventTarget();
  const page = {
    conversations: [{ id: "oak", unreadCount: 0 }], hasMore: true,
    nextCursor: { before: "1000", beforeId: "oak" },
    unreadTotal: 0, awaitingReplyTotal: 0, awaitingReplyMore: false,
  };
  globalThis.fetch = async () => Response.json(page);
  const controls = loadWithStubs(source("src/components/MessageInboxControls.tsx"));
  const viewer = { user: { id: "original-viewer" } };
  const account = loadWithStubs(source("src/lib/renderedAccountPrecondition.ts"));
  const Rail = loadWithStubs(source("src/components/ConversationRail.tsx"), {
    "@/lib/messageDraftNavigation": draftNavigation,
    react: { ...h.react, useLayoutEffect: h.react.useEffect, useCallback(fn, deps) {
      const memo = h.react.useRef(null);
      if (!memo.current || deps.some((value, i) => value !== memo.current.deps[i])) memo.current = { fn, deps };
      return memo.current.fn;
    } },
    "react/jsx-runtime": { ...jsx, jsx: (type, props, key) => ({ type, props, key }) },
    "@clerk/nextjs": { useUser: () => viewer },
    "@/lib/renderedAccountPrecondition": account,
    "@/components/UnreadBadge": { useSharedUnreadMessageCount: () => viewer.unread ?? 0 },
    "@/components/ConversationListItem": { default: "row" },
    "next/navigation": { usePathname: () => location.pathname, useRouter: () => router, useSearchParams: () => location.searchParams },
    "@/lib/messageInboxNavigation": navigation, "@/lib/messageInboxPage": { parseConversationRailPage },
    "@/lib/messageInputState": { messageRouteId },
    "@/components/MessageInboxControls": { ...controls, default: "controls" },
  }).default;
  const results = { focus() { document.activeElement = this; } };
  const render = () => h.render(() => {
    const root = Rail();
    const tree = nodes(typeof root.type === "function" ? root.type(root.props) : root);
    const box = tree.find(n => n.props["aria-busy"] !== undefined);
    if (box.props.ref) box.props.ref.current = results;
    const retry = tree.find(n => n.type === "button" && n.props.children === "Try again");
    if (retry?.props.ref) retry.props.ref.current = retry;
    return tree;
  });
  const load = async () => {
    for (const timer of timers) timer();
    timers.clear();
    await flush();
    return render();
  };
  const press = (tree, label) => {
    const button = tree.find(n => n.type === "button" && n.props.children === label);
    document.activeElement = button;
    button.props.onClick({ currentTarget: button, detail: 0 });
  };
  render();
  render();
  return { load, press, render, results, page, viewer, Rail, header: account.RENDERED_ACCOUNT_HEADER };
}

test("removing a message listing follows the current inbox, including in-place filters and paging", async t => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const f = desktopInbox(t);
  const { state } = await serverArchiveFixture({ listing: "oak" });
  let link;
  const imports = {
    "next/navigation": { useSearchParams: () => window.location.searchParams },
    "next/link": { default: props => { link = props; return null; } },
    "@/lib/messageInboxNavigation": navigation,
    "@/lib/textLength": { codePointLength },
  };
  const Composer = loadWithStubs(source("src/components/MessageComposer.tsx"), imports).default;
  const Back = loadWithStubs(source("src/components/MessageThreadBackLink.tsx"), imports).default;
  const check = expected => {
    link = null;
    renderToStaticMarkup(createElement(Back, { staffReview: false }));
    assert.equal(link.href, expected);
    link = null;
    const html = renderToStaticMarkup(createElement(Composer, state.composer));
    assert.match(html, /name="contextListingId" value="oak"/);
    assert.equal(link.children, "Remove");
    const url = new URL(link.href, window.location.href);
    assert.equal(url.pathname, "/messages/thread");
    assert.deepEqual([...url.searchParams.keys()], expected === "/messages" ? [] : ["returnTo"]);
    assert.equal(navigation.threadInboxPath(url.searchParams), expected);
  };
  check("/messages");
  const controls = () => f.render().find(n => n.type === "controls").props;
  controls().onTabChange("unread");
  controls().onQueryChange("oak & pine");
  f.render();
  check("/messages?tab=unread&q=oak+%26+pine");
  f.press(await f.load(), "Older conversations");
  check("/messages?tab=unread&q=oak+%26+pine&before=1000&beforeId=oak");
  window.location.search = new URLSearchParams({ workspace: "account", listing: "oak",
    returnTo: "/messages?workspace=workshop&tab=sent&extra=ignore" }).toString();
  check("/messages?workspace=workshop&tab=sent");
  window.location.search = "listing=oak&workspace=account";
  check("/messages?workspace=account");
  window.location.search = "listing=oak";
  check("/messages");
  assert.deepEqual(state.sends, []);
});

test("the inbox rail selects an encoded order link once and ignores malformed paths", async t => {
  const f = desktopInbox(t);
  f.page.conversations.push({ id: "pair:test", unreadCount: 1 });
  await f.load();
  const selected = path => {
    window.location.pathname = path;
    return f.render().filter(n => n.type === "row" && n.props.current).map(n => n.props.id);
  };
  assert.deepEqual(selected("/messages/pair%3Atest"), ["pair:test"]);
  assert.deepEqual(selected("/messages/pair:test"), ["pair:test"]);
  assert.deepEqual(selected("/messages/oak"), ["oak"]);
  for (const path of ["/messages", "/messages/pair%253Atest", "/messages/oak%2F", "/messages/oak%", "/messages/%FF"]) {
    assert.deepEqual(selected(path), [], path);
  }
});

test("a changed header count refreshes the visible desktop conversation list without losing the draft", async t => {
  const f = desktopInbox(t);
  const reads = [];
  globalThis.fetch = async (url, options) => {
    reads.push([url, options.headers[f.header]]);
    return Response.json(f.page);
  };
  await f.load();
  f.render().find(n => n.type === "controls").props.onQueryChange("oak");
  f.render();
  await f.load();
  const before = reads.length;
  const href = window.location.href;
  const composer = { value: "Draft" };
  document.activeElement = composer;
  f.page.unreadTotal = 1;
  f.page.conversations = [{ id: "another", unreadCount: 1 }];
  f.viewer.unread = 1;
  f.render();
  const rows = (await f.load()).filter(n => n.type === "row");
  assert.equal(reads.length, before + 1);
  assert.deepEqual(reads.at(-1), ["/api/messages/inbox?q=oak", "original-viewer"]);
  assert.deepEqual(rows.map(n => [n.props.id, n.props.unreadCount]), [["another", 1]]);
  assert.equal(window.location.href, href);
  assert.equal(document.activeElement, composer);
  assert.equal(composer.value, "Draft");
  await f.load();
  assert.equal(reads.length, before + 1, "an unchanged count does not poll the full inbox");
  window.matchMedia = () => ({ matches: false });
  f.viewer.unread = 2;
  f.render();
  await f.load();
  assert.equal(reads.length, before + 1, "the phone has no desktop list");
});

test("inbox rails send the rendered viewer and reset on account changes", async t => {
  const f = desktopInbox(t);
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, ...options };
    return Response.json(f.page);
  };
  await f.load();
  assert.equal(request.headers?.[f.header], "original-viewer");
  assert.equal(request.redirect, "error");
  assert.doesNotMatch(request.url, /original-viewer/);
  assert.equal(f.Rail().key, "original-viewer");
  f.viewer.user = { id: "next-viewer" };
  assert.equal(f.Rail().key, "next-viewer");
  f.viewer.user = null;
  assert.equal(typeof f.Rail().type, "string");
});

test("staying in a draft refreshes the existing rail only after an acknowledged archive or Undo", async t => {
  const rail = desktopInbox(t);
  const page = rail.page;
  const initial = () => ({ ...page, conversations: [{ id: "thread", unreadCount: 0 }] });
  let archived = false;
  const reads = [];
  globalThis.fetch = async (url, options) => {
    reads.push([url, options.headers[rail.header]]);
    return Response.json(archived ? { ...page, conversations: [], hasMore: false, nextCursor: null } : initial());
  };
  const ids = async () => (await rail.load()).filter(n => n.type === "row").map(n => n.props.id);
  document.getElementById = id => id === "message-composer-thread" ? { querySelector: () => ({}) } : null;
  assert.deepEqual(await ids(), ["thread"]);
  const props = { archived: false, composerFormId: "message-composer-thread" };
  const denied = archiveFixture({ ...props, archiveAction: async () => ({ ok: false }) });
  denied.button.props.onClick();
  await denied.settle();
  assert.deepEqual(await ids(), ["thread"]);
  assert.equal(reads.length, 1);
  const f = archiveFixture({
    ...props,
    archiveAction: async () => { archived = true; return { ok: true, href: "/messages" }; },
    unarchiveAction: async () => { archived = false; return { ok: true, href: "/messages" }; },
  });
  f.button.props.onClick();
  await f.settle();
  assert.deepEqual(await ids(), []);
  assert.deepEqual(f.navigations, []);
  f.toasts[0][2].action.onClick();
  await f.settle();
  assert.deepEqual(await ids(), ["thread"]);
  assert.deepEqual(reads, Array(3).fill(["/api/messages/inbox", "original-viewer"]));
});

test("access refusals clear private rows and counts, but transient failures preserve the same page", async t => {
  const f = desktopInbox(t);
  f.page.unreadTotal = 4;
  const ok = globalThis.fetch;
  for (const status of [503, 429, 401, 403, 409]) {
    globalThis.fetch = ok;
    window.dispatchEvent(new Event("focus"));
    assert.ok((await f.load()).some(n => n.type === "row"));
    globalThis.fetch = async () => new Response(null, { status });
    window.dispatchEvent(new Event("focus"));
    const tree = await f.load();
    const keep = status === 503 || status === 429;
    assert.equal(tree.some(n => n.type === "row"), keep, String(status));
    assert.equal(tree.find(n => n.type === "controls").props.unreadTotal, keep ? 4 : 0);
    assert.equal(tree.some(n => n.props.children === "Older conversations"), keep);
  }
});

test("superseded replies cannot hide a refreshed page or refill a refused rail", async t => {
  const f = desktopInbox(t);
  await f.load();
  for (const latestOk of [true, false]) {
    let resolve;
    globalThis.fetch = () => new Promise(done => { resolve = done; });
    window.dispatchEvent(new Event("focus"));
    const denied = () => new Response(null, { status: 409 });
    globalThis.fetch = async () => latestOk ? Response.json(f.page) : denied();
    window.dispatchEvent(new Event("focus"));
    await flush();
    resolve(latestOk ? denied() : Response.json(f.page));
    await flush();
    assert.equal(f.render().some(n => n.type === "row"), latestOk);
  }
});

test("keyboard paging lands on the new inbox results without moving focus on filter edits", async t => {
  const f = desktopInbox(t);
  f.press(await f.load(), "Older conversations");
  const box = f.render().find(n => n.props["aria-busy"] === true);
  assert.equal(document.activeElement, f.results);
  assert.equal(box.props.tabIndex, -1);
  assert.equal(box.props["aria-label"], "Conversation results");
  Object.assign(f.page, { hasMore: false, nextCursor: null });
  f.press(await f.load(), "Newest");
  f.render();
  assert.equal(document.activeElement, f.results);
  const search = document.activeElement = {};
  (await f.load()).find(n => n.type === "controls").props.onQueryChange("oak");
  f.render();
  assert.equal(document.activeElement, search);
});

test("a successful inbox retry returns focus only while the reader is still on Try again", async t => {
  const f = desktopInbox(t);
  const fetchPage = globalThis.fetch;
  for (const action of ["reply", "retry", "refocus"]) {
    globalThis.fetch = async () => Response.error();
    window.dispatchEvent(new Event("focus"));
    const tree = await f.load();
    globalThis.fetch = fetchPage;
    f.press(tree, "Try again");
    const reply = {};
    if (action === "reply") document.activeElement = reply;
    if (action === "refocus") window.dispatchEvent(new Event("focus"));
    await flush();
    f.render();
    assert.equal(document.activeElement, action === "reply" ? reply : f.results, action);
  }
});

test("starting a conversation requires the account that reviewed the recipient and listing", async () => {
  let viewer = "buyer";
  let banned = false;
  const calls = [];
  const { default: NewConversation } = loadWithStubs(source("src/app/messages/new/page.tsx"), {
    "react/jsx-runtime": jsx,
    "@clerk/nextjs/server": { auth: async () => ({ userId: viewer }) },
    "next/navigation": { redirect: url => { throw new Error("redirect " + url); } },
    "@/components/ActionForm": { default: "start-form" },
    "@/lib/messageInputState": { messageRouteId },
    "@/lib/userIdentityAccess": { userClerkGate: async (_, id) => ({ id: "local-" + id, banned }) },
    "@/lib/userRelationshipAccess": { userRelationshipTargetState: async () => ({ id: "maker" }) },
    "@/lib/blockAccess": { userBlockPairIsBlocked: async () => false },
    "@/lib/conversationStartState": { canStartConversationWith: () => true },
    "@/lib/sellerProfilePublicAccess": {
      sellerParticipantConversationListingTarget: async () => ({ id: "table", title: "Table" }),
    },
    "@/lib/conversationMessageAuthority": { findActorConversationPair: async () => null },
    "@/lib/ratelimit": { safeRateLimit: async (_, id) => {
      calls.push(["rate", id]);
      return { success: true };
    } },
    "@/lib/conversationStartAccess": { startConversationForUser: async (...args) => {
      calls.push(["start", ...args]);
      return { ok: true, conversationId: "thread" };
    } },
  });
  const tree = await NewConversation({ searchParams: Promise.resolve({ to: "maker", listing: "table" }) });
  const submit = nodes(tree).find(node => node.type === "start-form").props.action;
  viewer = "other";
  const stale = await submit();
  assert.equal(stale.ok, false);
  assert.match(stale.error, /account changed/i);
  viewer = null;
  assert.match((await submit()).error, /sign in/i);
  viewer = "buyer";
  banned = true;
  assert.match((await submit()).error, /not available/i);
  assert.deepEqual(calls, []);
  banned = false;
  await assert.rejects(submit, /redirect \/messages\/thread\?listing=table/);
  assert.deepEqual(calls, [["rate", "local-buyer"], ["start", "local-buyer", "maker", "table"]]);
});

test("a chat with a shop shows the shop name, never the maker's account name", async () => {
  const shop = { displayName: "Oak & Iron", sellerProfileId: "shop", avatarImageUrl: null, acceptsCustomOrders: false };
  assert.equal((await serverArchiveFixture(undefined, shop)).threadUser.name, "Oak & Iron");
  const { default: NewConversation } = loadWithStubs(source("src/app/messages/new/page.tsx"), {
    "react/jsx-runtime": jsx,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "buyer" }) },
    "next/navigation": { redirect: url => { throw new Error("redirect " + url); } },
    "@/components/ActionForm": { default: "start-form" },
    "@/lib/messageInputState": { messageRouteId },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "buyer" }) },
    "@/lib/userRelationshipAccess": { userRelationshipTargetState: async () => ({ id: "maker", name: "Private Person" }) },
    "@/lib/blockAccess": { userBlockPairIsBlocked: async () => false },
    "@/lib/conversationStartState": { canStartConversationWith: () => true },
    "@/lib/conversationMessageAuthority": { findActorConversationPair: async () => null },
  });
  const tree = await NewConversation({ searchParams: Promise.resolve({ to: "maker" }) });
  assert.doesNotMatch(JSON.stringify(tree), /Private Person/);
});

test("Back to conversations asks before leaving a reply and keeps the current inbox destination", async t => {
  const { state, formId } = await serverArchiveFixture();
  const previous = { window: globalThis.window, document: globalThis.document };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  let dirty = false;
  let leave = false;
  const prompts = [];
  globalThis.window = { confirm: message => { prompts.push(message); return leave; } };
  globalThis.document = { getElementById: id => id === formId ? {
    querySelector: selector => dirty && selector === "[data-unsent-reply]" ? {} : null,
  } : null };
  const search = new URLSearchParams({ workspace: "account" });
  const Back = loadWithStubs(source("src/components/MessageThreadBackLink.tsx"), {
    "@/lib/messageDraftNavigation": draftNavigation,
    "react/jsx-runtime": jsx,
    "next/navigation": { useSearchParams: () => search },
    "next/link": { default: "link" },
    "@/lib/messageInboxNavigation": navigation,
  }).default;
  function follow(props) {
    const { href, onNavigate } = Back(props).props;
    let cancelled = false;
    onNavigate?.({ preventDefault() { cancelled = true; } });
    return cancelled ? null : href;
  }
  assert.equal(follow(state.back), "/messages?workspace=account");
  assert.equal(prompts.length, 0);
  dirty = true;
  assert.equal(follow(state.back), null, "cancel stays with the draft");
  assert.match(prompts[0], /draft/i);
  const inbox = "/messages?workspace=workshop&tab=sent&q=oak&before=1000&beforeId=oak";
  search.set("returnTo", inbox);
  leave = true;
  assert.equal(follow(state.back), inbox);
  assert.equal(prompts.length, 2);
  assert.equal(follow({ ...state.back, staffReview: true }), "/admin/reports");
  dirty = false;
  assert.equal(follow(state.back), inbox);
  assert.equal(prompts.length, 2);
  assert.deepEqual(state.sends, []);
  assert.deepEqual(state.writes, []);
});

function departingReply(t) {
  const f = desktopInbox(t);
  let formId, dirty = false, leave = false;
  const prompts = [];
  window.confirm = message => { prompts.push(message); return leave; };
  document.getElementById = id => id === formId ? {
    querySelector: selector => dirty && selector === "[data-unsent-reply]" ? {} : null,
  } : null;
  return {
    ...f, prompts,
    edit(id) { formId = id; dirty = true; },
    clear() { dirty = false; },
    accept() { leave = true; },
    follow(link) {
      let stopped = false;
      link.props.onNavigate?.({ preventDefault() { stopped = true; } });
      return stopped ? null : link.props.href;
    },
  };
}

test("switching desktop conversations checks the current draft at activation and preserves the filtered destination", async t => {
  const f = departingReply(t);
  const { formId } = await serverArchiveFixture();
  const Row = loadWithStubs(source("src/components/ConversationListItem.tsx"), {
    "react/jsx-runtime": jsx,
    "next/link": { default: "link" },
    "@/lib/avatarInitials": { avatarInitials: () => "M" },
  }).default;
  const inbox = "/messages?workspace=workshop&tab=sent&q=oak&before=1000&beforeId=oak";
  window.location.search = new URLSearchParams({ returnTo: inbox }).toString();
  f.render();
  f.render();
  Object.assign(f.page, { hasMore: false, nextCursor: null });
  const row = (await f.load()).find(n => n.type === "row" && n.props.id === "oak");
  const link = nodes(Row(row.props)).find(n => n.type === "link");
  const destination = "/messages/oak?returnTo=" + encodeURIComponent(inbox);
  assert.equal(f.follow(link), destination);
  assert.equal(f.prompts.length, 0);
  f.edit(formId);
  assert.equal(f.follow(link), null, "cancel keeps the reply in the current thread");
  assert.match(f.prompts[0], /draft/i);
  f.accept();
  assert.equal(f.follow(link), destination);
  f.clear();
  assert.equal(f.follow(link), destination);
  assert.equal(f.prompts.length, 2);
});

test("the desktop inbox fallback checks the decoded active composer only, including after a failed list load", async t => {
  const f = departingReply(t);
  window.location.pathname = "/messages/pair%3Atest";
  window.location.search = "?workspace=account";
  globalThis.fetch = async () => new Response(null, { status: 503 });
  f.render();
  f.render();
  const link = (await f.load()).find(n => n.props.children === "open the inbox");
  f.edit("message-composer-other");
  assert.equal(f.follow(link), "/messages?workspace=account");
  assert.equal(f.prompts.length, 0);
  f.edit("message-composer-pair:test");
  assert.equal(f.follow(link), null);
  f.accept();
  assert.equal(f.follow(link), "/messages?workspace=account");
  assert.equal(f.prompts.length, 2);
});

test("a new message alert refreshes the filtered desktop inbox even when one unread replaces another", async t => {
  const f = desktopInbox(t);
  f.viewer.unread = 1;
  f.page.unreadTotal = 1;
  f.page.conversations = [{ id: "first", unreadCount: 1 }];
  f.render();
  await f.load();
  f.render().find(n => n.type === "controls").props.onQueryChange("oak");
  f.render();
  await f.load();
  const composer = { value: "Unsent" };
  document.activeElement = composer;
  document.visibilityState = "visible";
  const previousUrl = window.location.href;
  const reads = [];
  const message = (id, read = false) => ({
    id, type: "NEW_MESSAGE", read, title: "Message", body: "Private text", link: null, createdAt: "2027-01-02",
  });
  let notices = [message("first")];
  globalThis.fetch = async (url, options) => {
    if (url === "/api/notifications") return Response.json({ unreadCount: 1, notifications: notices });
    reads.push([url, options.headers[f.header]]);
    return Response.json(f.page);
  };
  const events = [];
  document.addEventListener("grainline:message-alert", e => events.push(e.detail));
  const h = hooks();
  const Bell = loadWithStubs(source("src/components/NotificationBell.tsx"), {
    react: { ...h.react, useCallback: fn => fn },
    "react/jsx-runtime": jsx,
    "@clerk/nextjs": { useUser: () => ({ isLoaded: true, isSignedIn: true, user: f.viewer.user }) },
    "next/navigation": { usePathname: () => window.location.pathname, useRouter: () => ({}) },
    "@/hooks/useOutsidePress": { useOutsidePress() {} },
    "@/components/notificationIcon": { notificationIcon: () => ({ Icon: "i", color: "" }) },
  }).default;
  try {
    h.render(Bell, { initialUnreadCount: 0, refreshMessageList: true });
    await flush();
    const refresh = async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await flush();
      return (await f.load()).filter(n => n.type === "row").map(n => n.props.id);
    };
    assert.deepEqual(await refresh(), ["first"]);
    assert.deepEqual(reads, []);
    f.page.conversations = [{ id: "second", unreadCount: 1 }];
    notices = [message("second"), message("first", true)];
    document.hidden = true;
    assert.deepEqual(await refresh(), ["first"]);
    document.hidden = false;
    assert.deepEqual(await refresh(), ["second"]);
    assert.deepEqual(reads, [["/api/messages/inbox?q=oak", "original-viewer"]]);
    assert.equal(document.activeElement, composer);
    assert.equal(composer.value, "Unsent");
    assert.equal(window.location.href, previousUrl);
    await refresh();
    notices = [{ id: "missing-fields" }];
    await refresh();
    notices = [{ ...message("other"), type: "CASE_MESSAGE" }, message("second"), message("old", true)];
    await refresh();
    assert.equal(reads.length, 1);
    assert.deepEqual(events, [undefined], "only a refresh signal, with no private data");
    window.matchMedia = () => ({ matches: false });
    notices = [message("third")];
    await refresh();
    assert.equal(reads.length, 1);
  } finally {
    h.unmount();
  }
});

test("muted conversation refreshes use the desktop inbox and bound burst reads", async t => {
  const f = desktopInbox(t);
  await f.load();
  f.render().find(n => n.type === "controls").props.onQueryChange("oak");
  f.render();
  await f.load();
  const reads = [];
  globalThis.fetch = async (url, init) => {
    reads.push([url, init.headers[f.header]]);
    return Response.json(f.page);
  };
  const draft = { value: "Still writing" };
  document.activeElement = draft;
  const before = window.location.href;
  const timers = new Map();
  window.setTimeout = (fn, delay) => { timers.set(fn, delay); return fn; };
  window.clearTimeout = fn => timers.delete(fn);
  const arrive = () => document.dispatchEvent(new Event("grainline:thread-arrival"));
  const fire = async () => {
    assert.equal(timers.size, 1);
    const [fn] = timers.keys();
    timers.delete(fn);
    fn();
    await flush();
    return f.render().filter(n => n.type === "row").map(n => n.props.id);
  };
  f.page.conversations = [{ id: "newer", unreadCount: 0 }];
  arrive();
  arrive();
  assert.deepEqual([...timers.values()], [500]);
  assert.deepEqual(await fire(), ["newer"]);
  assert.deepEqual(reads, [["/api/messages/inbox?q=oak", f.viewer.user.id]]);
  for (let i = 0; i < 10; i++) arrive();
  assert.equal(timers.size, 1);
  assert.ok([...timers.values()][0] > 55_000);
  document.dispatchEvent(new Event("actionform:ok"));
  assert.deepEqual([...timers.values()], [500], "sending a reply takes priority and replaces the delayed refresh");
  await fire();
  assert.equal(reads.length, 2);
  assert.equal(document.activeElement, draft);
  assert.equal(window.location.href, before);
  window.matchMedia = () => ({ matches: false });
  arrive();
  assert.equal(timers.size, 0);
});
