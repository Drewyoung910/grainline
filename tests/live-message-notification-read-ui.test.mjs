import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFileSync(new URL(path, root), "utf8");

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
    assert.match(link, /broadcastNotificationRead\(id, sourceId\)/);
    assert.match(link, /onClick=\{\(\) => \{\s*if \(!read\) void markRead\(\);/);
    assert.doesNotMatch(link, /preventDefault|router\.push/u);
  });
});
