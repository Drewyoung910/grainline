import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as nav from "../src/lib/workspaceNav.ts";

const maker = {
  personName: "Person A", shopName: "Shop A", avatarUrl: "/a.png", hasSeller: true,
  guildLabel: "Member A", counts: { ordersToShip: 50, ordersToShipCapped: true, messages: 7, notifications: 126 },
};

// Run the client effect after each render, including a switch between layouts.
function fixture() {
  const effects = [];
  const icons = loadWithStubs("src/components/icons/index.tsx");
  const Sidebar = loadWithStubs("src/components/WorkspaceSidebar.tsx", {
    react: { ...React, useEffect: effect => effects.push(effect) },
    "next/navigation": { usePathname: () => "/dashboard" },
    "next/link": { default: "a" },
    "@/components/icons": icons,
    "@/components/MediaImage": { default: ({ src }) => React.createElement("img", { src, alt: "" }) },
    "@/components/ScrollFadeRow": { default: ({ children }) => children },
    "@/lib/workspaceNav": nav,
  }).default;
  return (kind, identity) => {
    const html = renderToStaticMarkup(React.createElement(Sidebar, { kind, identity }));
    effects.splice(0).forEach(run => run());
    return html;
  };
}

test("neither a streaming fallback nor a failed identity lookup reuses a preceding viewer", () => {
  const render = fixture();
  assert.match(render("workshop", maker), /Shop A/);
  for (const absent of [undefined, null]) {
    const html = render("account", absent);
    assert.match(html, /Messages/);
    assert.doesNotMatch(html, /Person A|Shop A|a\.png|Member A|>7<|>99\+</);
  }
  const next = render("account", { personName: "Person B", hasSeller: false, counts: {} });
  assert.match(next, /Person B/);
  assert.doesNotMatch(next, /Person A|Shop A|a\.png/);
});

test("both sidebar layouts give counts a meaning and preserve lower bounds", () => {
  const render = fixture();
  const account = render("account", maker);
  const workshop = render("workshop", maker);
  for (const html of [account, workshop]) {
    assert.equal(html.match(/class="sr-only"> 7 unread</g)?.length, 2);
  }
  assert.equal(account.match(/>99\+</g)?.length, 2);
  assert.equal(account.match(/class="sr-only"> 126 unread</g)?.length, 2);
  assert.equal(workshop.match(/>50\+</g)?.length, 2);
  assert.equal(workshop.match(/class="sr-only"> at least 50 to fulfill</g)?.length, 2);
  assert.doesNotMatch(render("account", { ...maker, counts: { messages: 0 } }), /0 unread/);
});

// Simulate one server render. Each fixture has its own cache.
function sidebarData({ seller = true, banned = false, failOrders = false } = {}) {
  const calls = [];
  const port = (name, value) => async () => {
    calls.push(name);
    if (failOrders && name === "orders") throw new Error("fixture");
    return value;
  };
  const cache = fn => {
    const results = new Map();
    return (...args) => {
      const key = JSON.stringify(args);
      if (!results.has(key)) results.set(key, fn(...args));
      return results.get(key);
    };
  };
  const identity = loadWithStubs("src/lib/workspaceIdentity.ts", {
    react: { ...React, cache },
    "@clerk/nextjs/server": { auth: port("auth", { userId: "user_a" }) },
    "@/lib/userIdentityAccess": {
      userAccountByClerkId: port("user", { id: "a", name: "Person A", imageUrl: "/a.png", banned }),
    },
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerAccountSummary: port("summary", seller ? { sellerProfileId: "shop", avatarImageUrl: "/shop.png" } : null),
      sellerOwnerCore: port("shop", { displayName: "Shop A" }),
      sellerOwnerDashboardState: port("dashboard", { guildLevel: null }),
    },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerGuildApplicationState: port("guild", null) },
    "@/lib/workspaceNav": nav,
    "@/lib/workshopData": { readWorkshopOrderQueue: port("orders", { awaiting: [{}], capped: true }) },
    "@/lib/conversationMessageAuthority": { countActorUnreadMessages: port("messages", 7) },
    "@/lib/notificationOwnerAccess": { countUnreadOwnerNotifications: port("notifications", 126) },
  });
  const Data = loadWithStubs("src/components/WorkspaceSidebarData.tsx", {
    "@/lib/workspaceIdentity": identity,
    "@/components/WorkspaceSidebar": { default: "aside" },
  }).default;
  return { calls, read: async kind => (await Data({ kind })).props.identity };
}

test("account navigation never loads the maker queue, shop controls or Guild", async () => {
  const { calls, read } = sidebarData();
  const profile = await read("account");
  assert.deepEqual(calls.sort(), ["auth", "messages", "notifications", "summary", "user"]);
  assert.equal(profile.hasSeller, true);
  assert.equal(profile.avatarUrl, "/shop.png");
  assert.equal(profile.counts.notifications, 126);
  assert.equal(profile.counts.messages, 7);
  assert.equal(profile.counts.ordersToShip, null);
  assert.equal(profile.shopName, null);
});

test("mixed sidebars share identity and unread messages without sharing maker counts", async () => {
  const { calls, read } = sidebarData();
  const [shop, account] = await Promise.all([read("workshop"), read("account")]);
  assert.equal(shop.counts.ordersToShip, 1);
  assert.equal(shop.counts.ordersToShipCapped, true);
  assert.equal(shop.shopName, "Shop A");
  assert.equal(account.counts.ordersToShip, null);
  assert.equal(account.counts.notifications, 126);
  assert.deepEqual(calls.sort(), ["auth", "dashboard", "guild", "messages", "notifications", "orders", "shop", "summary", "user"]);
  const failed = sidebarData({ failOrders: true });
  assert.equal((await failed.read("workshop")).counts.ordersToShip, null);
  assert.equal(failed.calls.includes("notifications"), false);
  const buyer = sidebarData({ seller: false });
  assert.equal((await buyer.read("account")).hasSeller, false);
  assert.equal(buyer.calls.includes("orders"), false);
  const blocked = sidebarData({ banned: true });
  assert.equal(await blocked.read("workshop"), null);
  assert.deepEqual(blocked.calls, ["auth", "user"]);
});
