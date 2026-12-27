import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as guard from "../src/lib/requestOriginGuard.ts";
import * as account from "../src/lib/renderedAccountPrecondition.ts";
import * as responses from "../src/lib/privateResponse.ts";

function fixture(signedIn) {
  const calls = [];
  const { POST } = loadWithStubs("src/app/api/messages/[id]/read/route.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: signedIn }) },
    "@/lib/requestOriginGuard": guard,
    "@/lib/renderedAccountPrecondition": account,
    "@/lib/privateResponse": responses,
    "@/lib/ensureUser": { ensureUserByClerkId: async clerkId => {
      calls.push("viewer");
      return { id: clerkId.slice(6) };
    } },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/conversationMessageAuthority": {
      getActorConversation: async () => ({ userAId: "buyer", userBId: "maker" }),
      markActorConversationMessagesRead: async (who, id) => calls.push(["message", who, id]),
    },
    "@/lib/notificationOwnerAccess": {
      markOwnerMessageNotificationsRead: async (who, id) => calls.push(["notification", who, id]),
    },
  });
  const send = (id, origin = "https://fixture.invalid") => POST(
    new Request("https://fixture.invalid/api/messages/thread/read", {
      method: "POST", headers: { origin, ...(id ? { [account.RENDERED_ACCOUNT_HEADER]: id } : {}) },
    }), { params: Promise.resolve({ id: "thread" }) });
  return { calls, send };
}

for (const current of ["buyer", "maker"]) {
  test("read and notification require the rendered participant, signed in as " + current, async () => {
    const f = fixture("clerk-" + current);
    const other = current === "maker" ? "buyer" : "maker";
    for (const stale of ["clerk-" + other, null]) {
      const r = await f.send(stale);
      assert.equal(r.status, 409, JSON.stringify(f.calls));
      assert.match(r.headers.get("cache-control"), /no-store/);
      assert.deepEqual(f.calls, []);
    }
    assert.equal((await f.send("clerk-" + current)).status, 200);
    assert.deepEqual(f.calls, ["viewer", ["message", current, "thread"], ["notification", current, "thread"]]);
  });
}

test("a viewer hint never authorizes a third party or an unsigned or cross-origin write", async () => {
  const third = fixture("clerk-staff");
  assert.equal((await third.send("clerk-staff")).status, 403);
  assert.deepEqual(third.calls, ["viewer"]);
  assert.equal((await fixture(null).send("clerk-buyer")).status, 401);
  const cross = fixture("clerk-buyer");
  assert.equal((await cross.send("clerk-buyer", "https://other.invalid")).status, 403);
  assert.deepEqual(cross.calls, []);
});

test("the opening read sends the rendered viewer only to the same-origin read API", t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (...args) => { calls.push(args); return new Response(); });
  const MarkRead = loadWithStubs("src/components/MarkReadClient.tsx", {
    "react": { useEffect: action => action() },
    "@/lib/renderedAccountPrecondition": account,
  }).default;
  MarkRead({ id: "thread", viewerId: "clerk-buyer" });
  const [[url, init]] = calls;
  assert.equal(url, "/api/messages/thread/read");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.equal(new Headers(init.headers).get(account.RENDERED_ACCOUNT_HEADER), "clerk-buyer");
});
