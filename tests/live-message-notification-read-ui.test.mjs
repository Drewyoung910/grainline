import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFileSync(new URL(path, root), "utf8");

function deliverReadBroadcast(state, id, summaryUnreadCount) {
  return {
    ...state,
    notifications: state.notifications.map((notification) =>
      notification.id === id ? { ...notification, read: true } : notification
    ),
    unreadCount: summaryUnreadCount,
    summaryRefreshes: state.summaryRefreshes + 1,
  };
}

describe("live message read receipts", () => {
  it("coalesces only participant inbound messages and retries deferred work", () => {
    const thread = source("src/components/ThreadMessages.tsx");
    const queue = thread.slice(
      thread.indexOf("const queueLiveInboundRead"),
      thread.indexOf("React.useEffect(() => {", thread.indexOf("const queueLiveInboundRead")),
    );
    const flush = thread.slice(
      thread.indexOf("const flushPendingReadRequests"),
      thread.indexOf("const queueLiveInboundRead"),
    );

    assert.match(queue, /!liveUpdates/);
    assert.match(queue, /message\.recipientId === meId && !message\.readAt/);
    assert.match(queue, /state\.requested \+= 1/);
    assert.match(flush, /state\.inFlight/);
    assert.match(flush, /state\.completed >= state\.requested/);
    assert.match(flush, /document\.hidden/);
    assert.match(flush, /fetch\(`\/api\/messages\/\$\{convoId\}\/read`/);
    assert.match(flush, /if \(!response\.ok/);
    assert.match(flush, /state\.completed = Math\.max\(state\.completed, requested\)/);
    assert.match(flush, /while \([\s\S]*state\.completed < state\.requested/);
    assert.match(thread, /if \(!document\.hidden\) void flushPendingReadRequests\(\)/);
    assert.equal(thread.match(/queueLiveInboundRead\(fresh\)/g)?.length, 2);
  });
});

describe("notification page read receipts", () => {
  it("keeps list semantics valid and never traps row navigation", () => {
    const page = source("src/app/dashboard/notifications/page.tsx");
    const link = source("src/components/NotificationPageLink.tsx");

    assert.match(page, /<ul[\s\S]*notifications\.map[\s\S]*return \(\s*<li/);
    assert.match(page, /<li[\s\S]*<NotificationPageLink[\s\S]*id=\{n\.id\}[\s\S]*read=\{n\.read\}/);
    assert.doesNotMatch(page, /<Link key=\{n\.id\}[\s\S]*\{row\}/);
    assert.match(link, /fetch\(`\/api\/notifications\/\$\{id\}\/read`/);
    assert.match(link, /keepalive: true/);
    assert.match(link, /if \(!response\.ok\) return/);
    // The bells drop unscoped messages, so the receipt names its account.
    assert.match(link, /broadcastNotificationRead\(id, sourceId, accountId\)/);
    assert.match(link, /postMessage\(\{ type: "read", id, sourceId, accountId \}\)/);
    assert.match(link, /onClick=\{\(\) => \{\s*if \(!read\) void markRead\(\);/);
    assert.doesNotMatch(link, /preventDefault|router\.push/u);
  });

  it("keeps duplicate read broadcasts on the authoritative summary path", () => {
    const bell = source("src/components/NotificationBell.tsx");
    const handler = bell.slice(
      bell.indexOf("channel.onmessage"),
      bell.indexOf("return () => channel.close()"),
    );
    const initial = {
      notifications: [
        { id: "notification-1", read: false },
        { id: "notification-2", read: false },
      ],
      unreadCount: 2,
      summaryRefreshes: 0,
    };

    const once = deliverReadBroadcast(initial, "notification-1", 1);
    const twice = deliverReadBroadcast(once, "notification-1", 1);
    assert.equal(twice.unreadCount, 1, "duplicate delivery must retain the owner summary count");
    assert.equal(twice.notifications[0].read, true);
    assert.equal(twice.summaryRefreshes, 2);
    assert.match(handler, /message\.type === "read"[\s\S]*void fetchNotifications\(\)/);
    assert.doesNotMatch(
      handler.slice(handler.indexOf('message.type === "read"')),
      /setUnreadCount\(\(count\) =>/,
    );
    assert.match(bell, /\}, \[fetchNotifications, syncSourceId\]\);/);
  });
});
