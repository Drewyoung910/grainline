import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

import * as renderedAccount from "../src/lib/renderedAccountPrecondition.ts";
import { parseMessageCursor } from "../src/lib/messageCursor.ts";
import * as navigation from "../src/lib/messageInboxNavigation.ts";
import { privateJson, privateResponse } from "../src/lib/privateResponse.ts";

const routePath = "src/app/api/messages/inbox/route.ts";

function row(index, { unreadCount = 0, latestFromMe = false } = {}) {
  return {
    updatedAt: new Date(1710000000000),
    id: `conversation-${index}`,
    userAId: "me",
    userA: { id: "me", name: "Me", imageUrl: null },
    userB: { id: `user-${index}`, name: `User ${index}`, imageUrl: null },
    latestMessage: {
      senderId: latestFromMe ? "me" : `user-${index}`,
      body: "Hello",
      kind: null,
      createdAt: new Date(0),
    },
    unreadCount,
  };
}

async function request(rows, totalUnread, search = "", optionsSeen = [], viewerId = "clerk-me") {
  const javascript = ts.transpileModule(readFileSync(routePath, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const dependencies = {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-me" }) },
    "@/lib/renderedAccountPrecondition": renderedAccount,
    "@/lib/apiAccountAccess": { accountAccessErrorResponse: () => null },
    "@/lib/conversationMessageAuthority": {
      listActorConversationInbox: async (_userId, options) => {
        optionsSeen.push(options);
        return rows;
      },
      countActorUnreadMessages: async () => totalUnread,
    },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "me" }) },
    "@/lib/messageCursor": { parseMessageCursor },
    "@/lib/messageInboxNavigation": navigation,
    "@/lib/messageInputState": { messageSearchQuery: (value) => value ?? "" },
    "@/lib/messageSnippet": { formatSnippet: (body) => body },
    "@/lib/privateResponse": { privateJson, privateResponse },
    "@/lib/ratelimit": {
      messageInboxRatelimit: {},
      safeRateLimit: async () => ({ success: true, reset: 0 }),
      rateLimitResponse: () => new Response(null, { status: 429 }),
    },
    "@/lib/sanitize": { truncateText: (value) => value },
    "@/lib/sellerProfileParticipantAccess": { sellerConversationParticipantCards: async () => [] },
  };
  const exports = {};
  vm.runInNewContext(javascript, {
    exports,
    URL,
    URLSearchParams,
    Request,
    Response,
    Map,
    Set,
    Array,
    require: (name) => {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency ${name}`);
      return dependencies[name];
    },
  }, { filename: routePath });
  return exports.GET(new Request(`https://example.test/api/messages/inbox${search}`, {
    headers: viewerId ? { [renderedAccount.RENDERED_ACCOUNT_HEADER]: viewerId } : {},
  }));
}

async function get(...args) {
  return (await request(...args)).json();
}

test("stale or missing desktop viewers cannot read the active account's inbox", async () => {
  for (const viewerId of ["previous", null]) {
    const calls = [];
    const response = await request([row(1)], 1, "?tab=unread", calls, viewerId);
    assert.deepEqual(calls, []);
    assert.equal(response.status, 409);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.doesNotMatch(await response.text(), /conversation-1/);
  }
});

test("the unread badge counts every conversation, not only the newest page", async () => {
  const rows = Array.from({ length: 51 }, (_, index) => row(index));
  const body = await get(rows, 7, "?tab=unread");
  assert.equal(body.unreadTotal, 7);
  // None of the newest page is unread, and older pages may still be: the rail
  // needs hasMore to avoid claiming the visitor is all caught up.
  assert.equal(body.conversations.length, 0);
  assert.equal(body.hasMore, true);
});

test("the awaiting-reply count says when it stopped at the newest page", async () => {
  const short = await get([row(1, { latestFromMe: true })], 0);
  assert.equal(short.awaitingReplyTotal, 1);
  assert.equal(short.awaitingReplyMore, false);

  const long = await get(
    Array.from({ length: 51 }, (_, index) => row(index, { latestFromMe: index === 0 })),
    0,
  );
  assert.equal(long.awaitingReplyMore, true);
});

test("the rail stays on the full inbox page that opened the thread", async () => {
  const optionsSeen = [];
  await get(
    [row(1)],
    0,
    "?before=1710000000000&beforeId=conversation-50",
    optionsSeen,
  );
  assert.equal(optionsSeen[0].cursor.createdAt.getTime(), 1710000000000);
  assert.equal(optionsSeen[0].cursor.id, "conversation-50");
  assert.equal(optionsSeen[1].cursor, null);
});

test("a filtered-out page advances at row 50 even when all timestamps tie", async () => {
  for (const tab of ["unread", "sent", "archived"]) {
    const path = "/messages?workspace=workshop&tab=" + tab + "&q=oak";
    const rows = Array.from({ length: 51 }, (_, i) =>
      row(99 - i, { unreadCount: i === 50 ? 1 : 0, latestFromMe: i === 50 }));
    const page = await get(rows, 1, new URL(path, "https://example.test").search);
    assert.equal(page.conversations.length, tab === "archived" ? 50 : 0);
    assert.deepEqual(page.nextCursor, { before: "1710000000000", beforeId: "conversation-50" });
    const next = navigation.messageInboxPagePath(path, page.nextCursor);
    assert.equal(next, path + "&before=1710000000000&beforeId=conversation-50");
    const calls = [];
    const last = await get(rows.slice(50), 1, new URL(next, "https://example.test").search, calls);
    assert.equal(calls[0].query, "oak");
    assert.equal(calls[0].archived, tab === "archived");
    assert.equal(calls[0].cursor.id, "conversation-50");
    assert.deepEqual(last.conversations.map(row => row.id), ["conversation-49"]);
    assert.equal(last.nextCursor, null);
    assert.equal(navigation.messageInboxPagePath(next, null), path);
  }
});

test("the rail will not follow a malformed cursor or leave the inbox", async () => {
  const page = await get(Array.from({ length: 50 }, (_, i) => row(i)), 0);
  assert.equal(page.nextCursor, null);
  assert.equal(navigation.messageInboxPagePath("/messages?workspace=account", { before: "1", beforeId: "../bad" }), null);
  assert.equal(navigation.messageInboxPagePath("//other.test/messages", null), "/messages");
});
