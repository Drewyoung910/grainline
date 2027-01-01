import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";
import * as viewer from "../src/lib/renderedAccountPrecondition.ts";
import * as origin from "../src/lib/requestOriginGuard.ts";
import { VALID_PREFERENCE_KEYS, isAlwaysOnInAppPreferenceKey, isValidEmailPreferenceKey } from "../src/lib/notificationPreferenceKeys.ts";
import { isAlwaysOnEmailPreferenceKey } from "../src/lib/emailPreferencePolicy.ts";

const require = createRequire(import.meta.url);
const path = "src/app/api/account/notifications/preferences/route.ts";

function fixture() {
  const state = { updates: [], clears: [], lookups: 0 };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    zod: require("zod"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/db": { prisma: { $transaction: async (run) => run({}) } },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => {
      state.lookups++;
      return { id: "me", email: "a@example.com" };
    } },
    "@/lib/requestOriginGuard": origin,
    "@/lib/renderedAccountPrecondition": viewer,
    "@/lib/emailSuppression": { clearOneClickEmailSuppression: async email => state.clears.push(email) },
    "@/lib/notificationPreferenceKeys": { VALID_PREFERENCE_KEYS, isAlwaysOnInAppPreferenceKey, isValidEmailPreferenceKey },
    "@/lib/emailPreferencePolicy": { isAlwaysOnEmailPreferenceKey },
    "@/lib/ratelimit": {
      safeRateLimit: async () => ({ success: true, reset: 0 }),
      rateLimitResponse: () => new Response(null, { status: 429 }),
    },
    "@/lib/privateResponse": {
      privateJson: (json, init) => Response.json(json, init),
      privateResponse: (response) => response,
    },
    "@/lib/requestBody": {
      readBoundedJson: (request) => request.json(),
      isRequestBodyTooLargeError: () => false,
      isInvalidJsonBodyError: () => false,
    },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/userOwnerPrivateAccess": {
      updateUserOwnerNotificationPreference: async (_tx, input) => {
        state.updates.push(input);
        return true;
      },
    },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Response, Error,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  return {
    state,
    post: (type, enabled, account = "clerk") => exports.POST(new Request("https://example.test/x", {
      method: "POST",
      headers: account ? { [viewer.RENDERED_ACCOUNT_HEADER]: account } : {},
      body: JSON.stringify({ type, enabled }),
    })),
  };
}

test("money, case and account notices cannot be switched off", async () => {
  for (const type of ["PAYOUT_FAILED", "PAYMENT_DISPUTE", "ACCOUNT_WARNING", "REFUND_ISSUED", "NEW_ORDER", "ORDER_SHIPPED", "CASE_OPENED", "CASE_MESSAGE", "CASE_RESOLVED"]) {
    const subject = fixture();
    assert.equal((await subject.post(type, false)).status, 400, type);
    assert.equal(subject.state.updates.length, 0, type);
  }
});

test("someone who switched one off earlier can switch it back on", async () => {
  const subject = fixture();
  assert.equal((await subject.post("PAYOUT_FAILED", true)).status, 200);
  assert.equal(subject.state.updates[0].enabled, true);
});

test("review replies can be muted in app and restored without changing email", async () => {
  const { state, post } = fixture();
  assert.equal((await post("REVIEW_REPLY", false, "previous")).status, 409);
  assert.equal((await post("EMAIL_REVIEW_REPLY", true)).status, 400);
  assert.equal((await post("REVIEW_REPLY", false)).status, 200);
  assert.equal((await post("REVIEW_REPLY", true)).status, 200);
  assert.deepEqual(state.updates.map(row => [row.userId, row.preferenceKey, row.enabled]), [
    ["me", "REVIEW_REPLY", false],
    ["me", "REVIEW_REPLY", true],
  ]);
  assert.deepEqual(state.clears, []);
});

test("ordinary notices still toggle both ways", async () => {
  const subject = fixture();
  assert.equal((await subject.post("NEW_FAVORITE", false)).status, 200);
  assert.equal(subject.state.updates[0].enabled, false);
});

test("a stale or unidentified settings page cannot reactivate another account's email", async () => {
  const { state, post } = fixture();
  for (const account of ["old", null]) {
    assert.equal((await post("EMAIL_SELLER_BROADCAST", true, account)).status, 409);
  }
  assert.deepEqual(state, { lookups: 0, updates: [], clears: [] });
  assert.equal((await post("EMAIL_SELLER_BROADCAST", true)).status, 200);
  assert.equal(state.updates.length, 1);
  assert.deepEqual(state.clears, ["a@example.com"]);
});

function preferenceButton(t, type, label, viewerId = "clerk") {
  const subject = fixture();
  const previous = { fetch: globalThis.fetch, window: globalThis.window };
  const requests = [], errors = [], slots = [];
  let i, nextResponse;
  globalThis.window = { location: { href: "https://example.test/account/settings" } };
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/account/notifications/preferences");
    const body = JSON.parse(init.body);
    requests.push(body.enabled);
    return nextResponse ?? subject.post(body.type, body.enabled, init.headers[viewer.RENDERED_ACCOUNT_HEADER]);
  };
  t.after(() => {
    globalThis.fetch = previous.fetch;
    if (previous.window === undefined) delete globalThis.window;
    else globalThis.window = previous.window;
  });
  const { NotificationToggle } = loadWithStubs("src/components/NotificationToggle.tsx", {
    react: {
      useRef(initial) { return slots[i++] ??= { current: initial }; },
      useState(initial) {
        const j = i++;
        if (!(j in slots)) slots[j] = initial;
        return [slots[j], value => { slots[j] = value; }];
      },
    },
    "@/lib/notificationPreferenceKeys": { isAlwaysOnInAppPreferenceKey },
    "@/lib/renderedAccountPrecondition": viewer,
    "@/components/Toast": { useToast: () => ({ toast: message => errors.push(message) }) },
  });
  function view() {
    i = 0;
    return NotificationToggle({ type, label, viewerId, enabled: false });
  }
  return {
    view, requests, errors, writes: subject.state.updates,
    click(response) { nextResponse = response; return view().props.onClick?.({ currentTarget: { isConnected: true } }); },
  };
}

for (const [type, label] of [["ORDER_SHIPPED", "Shipped orders"], ["PAYOUT_FAILED", "Payouts"]]) {
  test(type + " discloses a one-way restoration and becomes Always on after confirmation", async t => {
    const f = preferenceButton(t, type, label);
    const initial = f.view();
    const saving = f.click();
    const pending = f.view();
    await saving;
    await f.click();
    assert.deepEqual(f.requests, [true], "the UI cannot offer a prohibited disable");
    assert.deepEqual(f.writes.map(row => row.enabled), [true]);
    assert.match(initial.props["aria-label"], /cannot be turned off/i);
    assert.equal(pending.props.disabled, true);
    assert.equal(pending.props.children, "Saving…");
    assert.equal(f.view().props.role, "status");
    assert.equal(f.view().props.children, "Always on");
    assert.deepEqual(f.errors, []);
  });
}

test("a missing receipt or changed account never confirms a required notice", async t => {
  const f = preferenceButton(t, "ORDER_SHIPPED", "Shipped orders", "previous");
  for (const response of [Response.json({}), Response.json({ ok: true, error: "Invalid" }), undefined]) {
    await f.click(response);
    assert.equal(f.view().props.children, "Turn on permanently");
    assert.equal(f.view().props.disabled, false);
  }
  assert.equal(f.errors.length, 3);
  assert.deepEqual(f.writes, []);
});

test("the ordinary optional switch keeps both directions", async t => {
  const f = preferenceButton(t, "NEW_FAVORITE", "A saved listing");
  await f.click();
  assert.equal(f.view().props["aria-checked"], true);
  await f.click();
  assert.equal(f.view().props["aria-checked"], false);
  assert.deepEqual(f.requests, [true, false]);
  assert.deepEqual(f.writes.map(row => row.enabled), [true, false]);
});
