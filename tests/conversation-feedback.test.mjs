import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { sanitizeText } from "../src/lib/sanitize.ts";
import { codePointLength } from "../src/lib/textLength.ts";
import { parsePendingPrivateMessageAttachments } from "../src/lib/privateMessageAttachmentInput.ts";
import { firstSearchParams } from "../src/lib/queryParams.ts";
import { messageRouteId, messageSearchQuery } from "../src/lib/messageInputState.ts";
import { readApiErrorMessage } from "../src/lib/apiError.ts";
import { parseMessageCursor } from "../src/lib/messageCursor.ts";
import * as navigation from "../src/lib/messageInboxNavigation.ts";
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
    async settle() { await Promise.all(transitions); await flush(); },
  };
}

function archiveFixture(props) {
  const h = hooks();
  const toasts = [];
  const navigations = [];
  let refreshes = 0;
  const Button = loadWithStubs(source("src/components/ConversationArchiveButton.tsx"), {
    react: h.react, "react/jsx-runtime": jsx,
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

function blockFixture(t, response, errorReader = async () => "Unavailable") {
  const originals = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, Node: globalThis.Node };
  globalThis.Node = EventTarget;
  t.after(() => Object.assign(globalThis, originals));
  const events = [];
  globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent: (event) => events.push(event.type), setTimeout: () => 1, clearTimeout() {} };
  globalThis.document = Object.assign(new EventTarget(), { body: {} });
  const requests = [];
  globalThis.fetch = async (url, options) => { requests.push({ url, ...options }); return response(options.method); };
  const h = hooks();
  const toasts = [];
  const navigations = [];
  const Button = loadWithStubs(source("src/components/BlockReportButton.tsx"), {
    "@/hooks/useOutsidePress": loadWithStubs(source("src/hooks/useOutsidePress.ts"), { react: h.react }),
    react: h.react, "react/jsx-runtime": jsx, "react-dom": { createPortal: (tree) => tree },
    "@/lib/dialogFocus": { useDialogFocus() {} },
    "@/lib/apiError": { readApiErrorMessage: errorReader },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
    "next/navigation": { useRouter: () => ({ push: (href) => navigations.push(href), refresh() {} }) },
  }).default;
  const props = { targetUserId: "fixture-user", targetName: "Fixture maker", afterBlockHref: "/browse" };
  const render = () => h.render(Button, props);
  render();
  let tree = render();
  nodes(tree).find((node) => node.props?.["aria-label"] === "More options").props.onClick();
  tree = render();
  const block = nodes(tree).find((node) => node.type === "button" && node.props.children === "Block Fixture maker");
  assert.ok(block);
  return { ...h, block, render, requests, toasts, navigations, events };
}

test("dismissing a report consumes the outside click without trapping later input", (t) => {
  const f = blockFixture(t, () => { throw new Error("should not write"); });
  const press = () => document.dispatchEvent(new Event("pointerdown", { cancelable: true }));
  const click = () => document.dispatchEvent(new Event("click", { cancelable: true }));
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

test("report double clicks send once and leave the dialog open until confirmation", async (t) => {
  let resolve;
  const pending = new Promise((done) => { resolve = done; });
  const f = blockFixture(t, () => pending);
  nodes(f.render()).find((node) => node.props?.children === "Report Fixture maker").props.onClick();
  const send = nodes(f.render()).find((node) => node.props?.children === "Send report");
  const first = send.props.onClick();
  const second = send.props.onClick();
  assert.equal(f.requests.length, 1);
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

function customRequestFixture(t, response, inboxReturnPath) {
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
  const props = { viewerId: "original-viewer", sellerUserId: "fixture-maker", sellerName: "Fixture maker", inboxReturnPath };
  const render = () => h.render(Form, props);
  render();
  nodes(render()).find((node) => node.type === "button").props.onClick();
  nodes(render()).find((node) => node.type === "textarea").props.onChange({ target: { value: fields.description } });
  const form = () => nodes(render()).find((node) => node.type === "form");
  const submit = () => form().props.onSubmit({ preventDefault() {}, currentTarget: {} });
  return { render, requests, navigations, submit, submitHandler: () => form().props.onSubmit, description: fields.description };
}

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

test("opening the confirmed custom request keeps only bounded inbox context and closes its dialog", async (t) => {
  const f = customRequestFixture(t, () => Response.json({ conversationId: "fixture-thread" }), "/messages?workspace=workshop&tab=unread&q=oak&extra=discard");
  await f.submit();
  nodes(f.render()).find((node) => node.props?.children === "View conversation").props.onClick();
  assert.equal(nodes(f.render()).some((node) => node.props?.role === "dialog"), false);
  assert.deepEqual(f.navigations, ["/messages/fixture-thread?returnTo=%2Fmessages%3Fworkspace%3Dworkshop%26tab%3Dunread%26q%3Doak"]);
});

test("the thread custom-order trigger carries its current workspace through the real client wrapper", () => {
  for (const query of ["returnTo=%2Fmessages%3Fworkspace%3Daccount%26tab%3Dsent", "workspace=workshop"]) {
    const Button = loadWithStubs(source("src/components/ThreadCustomOrderButton.tsx"), {
      "react/jsx-runtime": jsx,
      "next/navigation": { useSearchParams: () => new URLSearchParams(query) },
      "@/lib/messageInboxNavigation": { messageInboxReturnPath },
      "@/components/CustomOrderRequestForm": { default: "request-form" },
    }).default;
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

async function serverArchiveFixture(search = { returnTo: "/messages?workspace=workshop" }) {
  const actor = { id: "actor", name: "Person", banned: false, deletedAt: null };
  const state = {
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
    "@/lib/sanitize": { sanitizeText },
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
    "@/lib/email": {
      renderNewMessageEmail: () => ({
        to: "test@example.invalid",
        subject: "Message",
        html: "Message",
      }),
    },
    "@/lib/emailOutboxImmediate": loadWithStubs(
      source("src/lib/emailOutboxImmediate.ts"),
    ),
    "@/lib/emailOutbox": {
      processEmailOutboxJobById: id => state.deliveries.push(id),
    },
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { MESSAGE: "MESSAGE" } },
    "@/components/ActionForm": { default: "send-form" },
    "@/lib/sellerProfilePublicAccess": {
      sellerParticipantConversationListingTarget: async (...args) => { state.listing = args; return null; },
    },
    "react/jsx-runtime": jsx,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-fixture" }) },
    "next/navigation": { redirect: (href) => { throw new Error(`REDIRECT:${href}`); } },
    "next/cache": { revalidatePath: (...args) => state.refreshes.push(args) },
    "@/lib/userIdentityAccess": { userClerkGate: async () => actor, userClerkActor: async () => state.signedIn ? actor : null },
    "@/lib/conversationMessageAuthority": {
      enqueueActorConversationMessageEmail: (_actor, messageId) => {
        state.emailSource = messageId;
        return state.emailJob;
      },
      sendActorOrdinaryMessage: async (_actor, _thread, { body }) => {
        state.sends.push(body);
        return { messageId: "sent", recipientId: "other" };
      },
      getActorConversation: async () => ({ id: "thread", userAId: "actor", userBId: "other", contextListingId: null }),
      listLatestActorMessages: async () => [],
      setActorConversationArchived: async (...args) => { state.writes.push(args); return state.writable; },
    },
    "@/lib/userRelationshipAccess": { userConversationParticipants: async () => [actor, { id: "other", name: "Other" }] },
    "@/lib/blockAccess": { userBlockPairIsBlocked: async () => false },
    "@/lib/messageRecipientState": { messagingUnavailableReason: () => null },
    "@/lib/sellerProfileParticipantAccess": { sellerConversationParticipantCards: async () => [] },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: state.allowed }) },
    "@/lib/messageInboxNavigation": {
      messageInboxReturnPath: (returnTo) => returnTo || "/messages",
      messageInboxActionPath: (returnTo, archived) => `${returnTo}${archived ? "&tab=archived" : ""}`,
      messageThreadInboxPath: navigation.messageThreadInboxPath,
    },
    "@/components/ConversationArchiveButton": { default: "archive-button" },
  }).default;
  const tree = await Page({ params: Promise.resolve({ id: "thread" }), searchParams: Promise.resolve(search) });
  const button = nodes(tree).find((node) => node.type === "archive-button");
  assert.ok(button, "thread exposes its protected archive and unarchive actions to the feedback control");
  const send = nodes(tree).find(node => node.type === "send-form")?.props.action;
  const copy = nodes(tree).find(node => node.type === "send-form")?.props.connectionErrorMessage;
  return { ...state, state, actor, send, copy, ...button.props };
}

test("the composer warns an unanswered send may already be saved, even if now offline", async () => {
  const f = await serverArchiveFixture();
  for (const copy of [f.copy?.offline, f.copy?.unconfirmed]) {
    assert.match(copy, /confirm/i);
    assert.match(copy, /check the conversation/i);
  }
});

test("ordinary messages save visible plain text and keep the original ampersand", async () => {
  const f = await serverArchiveFixture();
  const data = new FormData();
  data.set("body", " <b>Oak</b> & Iron ");
  assert.equal((await f.send(null, data)).ok, true);
  assert.deepEqual(f.sends, ["Oak & Iron"]);
});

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

test("contextual Messages opts into a shared viewport frame instead of stacking a second full-height page", () => {
  const Shell = loadWithStubs(source("src/components/MessageWorkspaceShell.tsx"), {
    "react/jsx-runtime": jsx,
    "next/navigation": {
      usePathname: () => "/messages/thread",
      useSearchParams: () => new URLSearchParams("returnTo=%2Fmessages%3Fworkspace%3Daccount"),
    },
    "@/lib/messageInboxNavigation": { threadInboxPath: (params) => params.get("returnTo") ?? "/messages" },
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
