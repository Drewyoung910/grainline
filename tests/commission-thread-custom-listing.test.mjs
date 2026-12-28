import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as messageBodies from "../src/lib/messageBodies.ts";
import * as inboxTime from "../src/lib/inboxTime.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function renderThread(meId, canCreateCustomListings = true, message = {}) {
  const messageTime = loadWithStubs("src/components/MessageTime.tsx", { "@/lib/inboxTime": inboxTime });
  const { default: ThreadMessages } = loadWithStubs("src/components/ThreadMessages.tsx", {
    "next/link": { __esModule: true, default: ({ href, children }) => React.createElement("a", { href }, children) },
    "@/lib/messageBodies": messageBodies,
    "@/lib/inboxTime": inboxTime,
    "@/components/MessageTime": messageTime,
  });
  return renderToStaticMarkup(React.createElement(ThreadMessages, {
    convoId: "convo-1",
    meId,
    canCreateCustomListings,
    initial: [{
      id: "message-1",
      senderId: "maker-1",
      recipientId: "buyer-1",
      kind: "commission_interest_card",
      isSystemMessage: true,
      createdAt: "2026-11-04T00:00:00.000Z",
      body: JSON.stringify({ commissionId: "commission-1", commissionTitle: "Walnut desk", sellerName: "Oak Shop" }),
      ...message,
    }],
  }));
}

test("the maker in a commission thread can create the private listing the page promises", () => {
  const html = renderThread("maker-1");
  assert.match(html, /\/dashboard\/listings\/custom\?conversationId=convo-1&amp;buyerId=buyer-1/);
});

test("the buyer and a read-only viewer get no create-listing action", () => {
  assert.doesNotMatch(renderThread("buyer-1"), /\/dashboard\/listings\/custom/);
  assert.doesNotMatch(renderThread("maker-1", false), /\/dashboard\/listings\/custom/);
});

const instant = Date.parse("2026-11-04T00:00:00.000Z");
const commission = {
  id: "selected", senderId: "maker", recipientId: "buyer", kind: "commission_interest_card",
  createdAt: new Date(instant), body: JSON.stringify({ commissionTitle: "Original desk", commissionId: "desk" }),
};
const direct = {
  id: "custom", senderId: "buyer", recipientId: "maker", kind: "custom_order_request",
  createdAt: new Date(instant), body: JSON.stringify({ description: "Original chair" }),
};
const newer = { ...direct, id: "newer", body: JSON.stringify({ description: "Different shelf" }) };

function listingFixture(messages, actor = "maker") {
  const reads = [];
  const page = loadWithStubs("src/app/dashboard/listings/custom/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "fixture" }) },
    "next/navigation": { redirect(href) { throw new Error(href); } },
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ me: { id: actor }, seller: { id: "shop" } }) },
    "@/lib/userRelationshipAccess": { userConversationParticipants: async () => [] },
    "@/lib/messageBodies": messageBodies,
    "@/lib/conversationMessageAuthority": {
      getActorConversation: async () => ({ id: "thread", userAId: "maker", userBId: "buyer" }),
      listLatestActorMessages: async (user, convo, limit) => {
        reads.push(["recent", user, convo.id, limit]);
        return messages.slice(-limit);
      },
      listActorMessages: async (user, thread, { direction, cursor, limit }) => {
        reads.push([direction, user, thread, cursor.createdAt.getTime(), limit]);
        return messages.filter(row => row.createdAt < cursor.createdAt
          || (row.createdAt.getTime() === cursor.createdAt.getTime() && row.id < cursor.id)).reverse().slice(0, limit);
      },
      findLatestActorCustomOrderRequest: async (...args) => {
        reads.push(["latest", ...args]);
        return newer;
      },
    },
  }).default;
  const render = async params => renderToStaticMarkup(await page({
    searchParams: Promise.resolve({ conversationId: "thread", buyerId: "buyer", ...params }),
  }));
  return { render, reads };
}

test("a specific request beyond the newest 200 uses a bounded lookup for either kind of card", async () => {
  const later = Array.from({ length: 200 }, (_, i) => ({
    ...newer, id: "later-" + i, createdAt: new Date(instant + 10 + i),
  }));
  for (const card of [commission, direct]) {
    const html = renderThread("maker", true, card);
    assert.ok(html.includes("requestId=" + card.id + "&amp;requestAt=" + instant));
    const { render, reads } = listingFixture([card, ...later]);
    const chosen = await render({ requestId: card.id, requestAt: String(instant) });
    assert.match(chosen, card === direct ? /Original chair/ : /Original desk/);
    assert.doesNotMatch(chosen, /Different shelf/);
    assert.deepEqual(reads, [["before", "maker", "thread", instant + 1, 12]]);
  }
});

test("missing, malformed and wrong-participant selections never substitute a different project", async () => {
  for (const row of [null, { ...commission, recipientId: "another" }, { ...direct, senderId: "another" },
    { ...commission, body: "{}" }, { ...direct, kind: "file" }]) {
    const { render, reads } = listingFixture(row ? [row] : []);
    for (const params of [{ requestId: row?.id ?? "missing" }, { requestId: "" },
      { requestId: ["selected", "custom"] }, { requestAt: String(instant) }]) {
      const html = await render(params);
      assert.match(html, /href="\/messages\/thread\?workspace=workshop">Check the conversation/);
      assert.doesNotMatch(html, /Original desk|Original chair|Different shelf/);
    }
    assert.equal(reads.some(([kind]) => kind === "latest"), false);
  }
});

test("legacy ID-only links use the exact recent card and only an unselected form reads the latest request", async () => {
  const { render, reads } = listingFixture([commission, newer]);
  assert.match(await render({ requestId: commission.id }), /Original desk/);
  assert.match(await render({}), /Different shelf/);
  assert.deepEqual(reads, [["recent", "maker", "thread", 200], ["latest", "maker", "thread", "buyer"]]);
  for (const [actor, buyerId, destination] of [["outsider", "buyer", "/messages"], ["maker", "another", "/dashboard"]]) {
    const other = listingFixture([commission], actor);
    await assert.rejects(other.render({ requestId: commission.id, requestAt: String(instant), buyerId }), { message: destination });
    assert.deepEqual(other.reads, []);
  }
});

test("a time hint can locate a page but cannot choose a different ID or expand the read", async () => {
  const sameTime = Array.from({ length: 12 }, (_, i) => ({ ...newer, id: "tie-" + i }));
  const { render, reads } = listingFixture([commission, ...sameTime]);
  const html = await render({ requestId: commission.id, requestAt: String(instant) });
  assert.doesNotMatch(html, /Different shelf|Original desk/);
  assert.match(html, /Check the conversation/);
  assert.deepEqual(reads, [["before", "maker", "thread", instant + 1, 12]]);
  const legacy = listingFixture([commission, ...Array(200).fill(newer)]);
  assert.doesNotMatch(await legacy.render({ requestId: commission.id }), /Different shelf|Original desk/);
  assert.deepEqual(legacy.reads, [["recent", "maker", "thread", 200]]);
});

test("custom listing recovery sends old failed-delivery links to drafts after checking the participants", async () => {
  const { render, reads } = listingFixture([commission]);
  await assert.rejects(render({ readyLink: "unavailable" }), { message: "/dashboard/listings?status=draft" });
  await assert.rejects(render({ readyLink: "unavailable", buyerId: "other" }), { message: "/dashboard" });
  assert.deepEqual(reads, []);
});

test("selected commission and custom requests can wrap long finish names", async () => {
  const finish = "BookmatchedWhiteOakWithQuarterSawnWalnutInlayBurnishedHoney";
  for (const card of [commission, direct]) {
    const body = card === commission ? { commissionTitle: finish } : { description: finish };
    const { render } = listingFixture([{ ...card, body: JSON.stringify(body) }]);
    const html = await render({ requestId: card.id, requestAt: String(instant) });
    assert.match(html, /<div class="[^"]*wrap-anywhere[^"]*">[^]*?<p [^>]*>BookmatchedWhiteOak/);
    assert.ok(html.includes(finish));
  }
});
