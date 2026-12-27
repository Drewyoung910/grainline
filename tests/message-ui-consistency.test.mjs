import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFileSync(new URL(path, root), "utf8");
const {
  messageInboxReturnPath,
  messageThreadInboxPath,
  threadInboxPath,
} = await import("../src/lib/messageInboxNavigation.ts");

describe("message UI consistency", () => {
  it("shares the inbox controls between the inbox and an open thread", () => {
    const inbox = source("src/app/messages/page.tsx");
    const rail = source("src/components/ConversationRail.tsx");
    const controls = source("src/components/MessageInboxControls.tsx");
    assert.match(inbox, /<MessageInboxControls/);
    assert.match(rail, /<MessageInboxControls/);
    assert.match(inbox, /<ConversationListItem/);
    assert.match(rail, /<ConversationListItem/);
    assert.match(rail, /onTabChange=\{changeTab\}/);
    assert.match(rail, /onQueryChange=\{changeQuery\}/);
    assert.match(controls, /const controlled = Boolean\(onTabChange \|\| onQueryChange\)/);
    assert.match(controls, /event\.preventDefault\(\)/);
    assert.doesNotMatch(inbox, />\s*Back to browse\s*</);
    assert.doesNotMatch(rail, /className="sticky/);
    assert.match(source("src/components/MessagesShell.tsx"), /grid-cols-\[minmax\(260px,336px\)_minmax\(0,1fr\)\]/);
  });

  it("distinguishes Grainline account pages from provider sign-in security", () => {
    for (const path of ["src/components/Header.tsx", "src/components/UserAvatarMenu.tsx"]) {
      const component = source(path);
      assert.match(component, /My Account/);
      assert.doesNotMatch(component, />\s*Manage Account\s*</);
    }
    assert.match(source("src/components/UserAvatarMenu.tsx"), /Sign-in &amp; security/);
    assert.doesNotMatch(source("src/components/Header.tsx"), />\s*Sign-in &amp; security\s*</);
  });

  it("keeps active inbox counts when archived or searched results are selected", () => {
    const inbox = source("src/app/messages/page.tsx");
    assert.match(inbox, /isArchivedTab \|\| q \|\| pageCursor/);
    assert.match(inbox, /archived: false, query: "", cursor: null, limit: 51/);
    assert.match(inbox, /countActorUnreadMessages\(me\.id\)/);
    assert.match(inbox, /unreadTotal=\{unreadTotal\}/);
    assert.match(inbox, /awaitingReplyTotal=\{sentTotal\}/);
  });

  it("keeps a bounded path to older conversations beside an open thread", () => {
    const route = source("src/app/api/messages/inbox/route.ts");
    const rail = source("src/components/ConversationRail.tsx");
    const page = source("src/lib/messageInboxPage.ts");
    assert.match(route, /limit: RAIL_CONVERSATIONS \+ 1/);
    assert.match(route, /hasMore: conversations\.length > RAIL_CONVERSATIONS/);
    assert.match(route, /url\.searchParams\.get\("tab"\)/);
    assert.match(route, /url\.searchParams\.get\("q"\)/);
    assert.match(route, /countActorUnreadMessages\(me\.id\)/);
    assert.match(rail, /Older conversations/);
    assert.match(rail, /parseConversationRailPage\(data, inboxReturnPath\)/);
    assert.match(page, /messageInboxPagePath\(inboxReturnPath, page\.nextCursor\)/);
    assert.match(rail, /replaceInboxReturnPath\(olderPath\)/);
    assert.match(rail, /replaceInboxReturnPath\(newestPath\)/);
  });

  it("preserves inbox filters and pagination when a thread opens", () => {
    const inbox = source("src/app/messages/page.tsx");
    const item = source("src/components/ConversationListItem.tsx");
    const rail = source("src/components/ConversationRail.tsx");
    const thread = source("src/app/messages/[id]/page.tsx");
    const backLink = source("src/components/MessageThreadBackLink.tsx");
    const route = source("src/app/api/messages/inbox/route.ts");
    const navigation = source("src/lib/messageInboxNavigation.ts");
    assert.match(inbox, /inboxReturnPath=\{currentInboxPath\}/);
    assert.match(item, /returnTo=\$\{encodeURIComponent\(inboxReturnPath\)\}/);
    assert.match(rail, /pathname === "\/messages"[\s\S]*?threadInboxPath\(params\)/);
    assert.match(thread, /<MessageThreadBackLink staffReview=\{isStaffReviewMode\}/);
    assert.match(backLink, /useSearchParams\(\)/);
    assert.match(backLink, /threadInboxPath\(searchParams\)/);
    assert.match(rail, /window\.history\.replaceState\(null/);
    assert.match(rail, /new URL\(inboxReturnPath, window\.location\.origin\)\.searchParams/);
    assert.match(rail, /params\.delete\("workspace"\)/);
    assert.match(route, /parseMessageCursor\(/);
    assert.match(route, /cursor,\s*limit: RAIL_CONVERSATIONS \+ 1/);
    assert.match(navigation, /parseMessageCursor/);
  });

  it("normalizes preserved inbox state without accepting an external return target", () => {
    assert.equal(messageInboxReturnPath(null), "/messages");
    assert.equal(messageInboxReturnPath("//example.com/messages"), "/messages");
    assert.equal(messageInboxReturnPath("/messages/not-a-thread?tab=unread"), "/messages");
    assert.equal(
      messageInboxReturnPath("/messages?tab=unread&q=%20oak%20&before=1710000000000&beforeId=msg_1"),
      "/messages?tab=unread&q=oak&before=1710000000000&beforeId=msg_1",
    );
    assert.equal(
      messageInboxReturnPath("/messages?tab=unknown&q=oak&before=bad&beforeId=bad%2Fid&extra=1"),
      "/messages?q=oak",
    );
  });

  it("uses one allowlisted inbox context for direct and list-opened threads", () => {
    assert.equal(messageThreadInboxPath(undefined, "workshop"), "/messages?workspace=workshop");
    assert.equal(messageThreadInboxPath(undefined, "account"), "/messages?workspace=account");
    assert.equal(messageThreadInboxPath(undefined, "admin"), "/messages");
    assert.equal(
      messageThreadInboxPath("/messages?workspace=workshop&tab=unread&q=oak&extra=drop", "account"),
      "/messages?workspace=workshop&tab=unread&q=oak",
    );
    assert.equal(messageThreadInboxPath("//evil.example/messages", "workshop"), "/messages");
    assert.equal(threadInboxPath(new URLSearchParams("workspace=workshop")), "/messages?workspace=workshop");
    assert.equal(threadInboxPath(new URLSearchParams("workspace=account")), "/messages?workspace=account");
    assert.equal(threadInboxPath(new URLSearchParams("workspace=admin")), "/messages");
    assert.equal(
      threadInboxPath(new URLSearchParams({
        workspace: "account",
        returnTo: "/messages?workspace=workshop&tab=unread&q=oak&extra=drop",
      })),
      "/messages?workspace=workshop&tab=unread&q=oak",
    );
    assert.equal(
      threadInboxPath(new URLSearchParams({ workspace: "workshop", returnTo: "//evil.example/messages" })),
      "/messages",
    );
  });

  it("preserves every thread action while the surrounding layout changes", () => {
    const thread = source("src/app/messages/[id]/page.tsx");
    for (const contract of [
      /<MarkReadClient id=\{id\}/,
      /<ThreadMessages/,
      /<MessageComposer/,
      /<ThreadCustomOrderButton/,
      /<BlockReportButton/,
      /async function archiveThread/,
      /async function unarchiveThread/,
    ]) {
      assert.match(thread, contract);
    }
    assert.match(thread, /workspace\?: string \| string\[\]/);
    assert.match(thread, /messageThreadInboxPath\(\s*requestedReturnTo,\s*requestedWorkspace/);
    assert.match(thread, /messageInboxActionPath\(threadInbox, true\)/);
    assert.match(thread, /messageInboxActionPath\(threadInbox, false\)/);
    const composer = source("src/components/MessageComposer.tsx");
    assert.match(composer, /threadInboxPath\(useSearchParams\(\)\)/);
    assert.match(composer, /<Link href=\{href\} prefetch=\{false\}/);
    assert.match(thread, /new URLSearchParams\(\{ redirect_url: threadPath \}\)/);
  });
});
