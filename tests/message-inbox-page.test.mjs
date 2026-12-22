import assert from "node:assert/strict";
import test from "node:test";

import { parseConversationRailPage } from "../src/lib/messageInboxPage.ts";

function conversation(overrides = {}) {
  return {
    id: "conversation-1",
    title: "Oak Works",
    avatarUrl: null,
    snippet: "Hello",
    latestAt: "2026-12-22T00:00:00.000Z",
    unreadCount: 2,
    ...overrides,
  };
}

function page(overrides = {}) {
  return {
    hasMore: false,
    nextCursor: null,
    unreadTotal: 2,
    awaitingReplyTotal: 1,
    awaitingReplyMore: false,
    conversations: [conversation()],
    ...overrides,
  };
}

test("a complete inbox response commits rows and counts together", () => {
  assert.deepEqual(parseConversationRailPage(page(), "/messages?workspace=account"), {
    conversations: [conversation()],
    olderPath: null,
    unreadTotal: 2,
    awaitingReplyTotal: 1,
    awaitingReplyMore: false,
  });
});

test("cosmetic row fields fall back without changing the conversation target", () => {
  const parsed = parseConversationRailPage(page({
    conversations: [conversation({ title: "", avatarUrl: 7, snippet: null, latestAt: "not-a-date" })],
  }), "/messages");
  assert.deepEqual(parsed.conversations, [{
    id: "conversation-1",
    title: "User",
    avatarUrl: null,
    snippet: "",
    latestAt: null,
    unreadCount: 2,
  }]);
});

test("an older-page cursor must be valid and remain inside the inbox", () => {
  const parsed = parseConversationRailPage(page({
    hasMore: true,
    nextCursor: { before: "1710000000000", beforeId: "conversation-50" },
  }), "/messages?workspace=workshop&tab=unread");
  assert.equal(
    parsed.olderPath,
    "/messages?workspace=workshop&tab=unread&before=1710000000000&beforeId=conversation-50",
  );

  assert.throws(() => parseConversationRailPage(page({
    hasMore: true,
    nextCursor: { before: "1710000000000", beforeId: "../outside" },
  }), "/messages"), /Invalid inbox page/u);
});

test("identity or count corruption rejects the whole response", () => {
  for (const payload of [
    page({ conversations: [conversation(), conversation()] }),
    page({ conversations: [conversation({ id: "../outside" })] }),
    page({ conversations: [conversation({ unreadCount: -1 })] }),
    page({ conversations: [conversation({ unreadCount: 1.5 })] }),
    page({ unreadTotal: Number.NaN }),
    page({ awaitingReplyTotal: -1 }),
    page({ awaitingReplyMore: "no" }),
    page({ hasMore: "yes" }),
    page({ hasMore: false, nextCursor: { before: "1", beforeId: "conversation-1" } }),
    page({ error: "partial failure" }),
  ]) {
    assert.throws(() => parseConversationRailPage(payload, "/messages"), /Invalid inbox/u);
  }
});

test("a rail response cannot exceed the server page bound", () => {
  const conversations = Array.from({ length: 51 }, (_, index) => conversation({ id: `conversation-${index}` }));
  assert.throws(
    () => parseConversationRailPage(page({ conversations }), "/messages"),
    /Invalid inbox list/u,
  );
});
