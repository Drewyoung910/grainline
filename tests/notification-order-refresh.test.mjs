import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const order = "/dashboard/orders/order-fixture";
const sale = "/dashboard/sales/order-fixture";
const settle = () => new Promise(resolve => setImmediate(resolve));

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

// Open the actual bell and click a rendered row. Run the draft listeners, but
// leave polling and layout effects out of this offline interaction.
async function fixture(t, { path = order, link = path, type = "ORDER_SHIPPED", read = false } = {}) {
  const calls = [], writes = [], broadcasts = [], prompts = [], cleanups = [];
  const previous = { window: globalThis.window, document: globalThis.document, BroadcastChannel: globalThis.BroadcastChannel };
  const receipt = Promise.withResolvers();
  let close;
  class Channel {
    postMessage(message) { broadcasts.push(message); }
    close() {}
  }
  globalThis.BroadcastChannel = Channel;
  globalThis.window = Object.assign(new EventTarget(), {
    location: new URL(path, "https://grainline.test"), history: { state: null },
    BroadcastChannel: Channel, setTimeout(fn) { close = fn; return 1; },
    confirm(message) { prompts.push(message); return false; },
  });
  globalThis.document = new EventTarget();
  t.after(() => {
    for (const cleanup of cleanups) cleanup();
    Object.assign(globalThis, previous);
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/api/notifications") return Response.json({
      notifications: [{ id: "notice", type, link, read, title: "Order update", body: "", createdAt: "2026-12-24" }],
      unreadCount: read ? 0 : 1,
    });
    writes.push([options.method, url]);
    return receipt.promise;
  });

  const guard = loadWithStubs("src/hooks/useUnsavedChangesGuard.ts", {
    react: {
      useRef: current => ({ current }), useCallback: fn => fn,
      useEffect(fn) { const cleanup = fn(); if (cleanup) cleanups.push(cleanup); },
    },
  });
  const slots = [];
  let cursor;
  const Bell = loadWithStubs("src/components/NotificationBell.tsx", {
    react: {
      useEffect() {}, useCallback: fn => fn, useId: () => "bell",
      useRef(initial) { return slots[cursor++] ??= { current: initial }; },
      useState(initial) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
        return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
      },
    },
    "@clerk/nextjs": { useUser: () => ({ isLoaded: true, isSignedIn: true, user: { id: "viewer" } }) },
    "next/navigation": { usePathname: () => window.location.pathname, useRouter: () => ({
      push: href => calls.push(["push", href]), refresh: () => calls.push(["refresh"]),
    }) },
    "@/hooks/useUnsavedChangesGuard": guard,
    "@/lib/notificationLinks": loadWithStubs("src/lib/notificationLinks.ts"),
    "@/components/notificationIcon": { notificationIcon: () => ({ Icon: "i", color: "" }) },
  }).default;
  const render = () => { cursor = 0; return nodes(Bell({ initialUnreadCount: 0 })); };
  const trigger = () => render().find(n => n.type === "button" && n.props["aria-label"] === "Notifications");
  trigger().props.onClick();
  await settle();
  return {
    calls, writes, broadcasts, prompts, guard,
    click() { render().find(n => n.type === "li").props.children.props.onClick(); },
    unread: () => render().some(n => n.props.children === "Unread: "),
    badge: () => nodes(trigger()).some(n => n.props.children === 1),
    finishClose() { close(); assert.equal(trigger().props["aria-expanded"], false); },
    reopen() { trigger().props.onClick(); },
    async respond(ok) { receipt.resolve({ ok }); await settle(); },
  };
}

for (const ok of [true, false]) {
  test(`shipment on the open order refreshes before the read receipt ${ok ? "succeeds" : "fails"}`, async t => {
    const f = await fixture(t);
    assert.ok(f.unread() && f.badge());
    f.click();
    assert.deepEqual(f.calls, [["refresh"]]);
    assert.deepEqual(f.writes, [["POST", "/api/notifications/notice/read"]]);
    assert.ok(!f.unread() && !f.badge());
    await f.respond(ok);
    assert.equal(f.unread(), !ok);
    assert.equal(f.badge(), !ok);
    assert.deepEqual(f.broadcasts.map(m => [m.id, m.accountId]), ok ? [["notice", "viewer"]] : []);
    assert.deepEqual(f.calls, [["refresh"]]);
    f.finishClose();
  });
}

test("an already-read notice refreshes the open sale without a receipt", async t => {
  const f = await fixture(t, { path: sale, type: "NEW_ORDER", read: true });
  f.click();
  assert.deepEqual(f.calls, [["refresh"]]);
  assert.deepEqual(f.writes, []);
  f.finishClose();
});

test("staying on an order silently preserves a dirty draft until saved", async t => {
  const f = await fixture(t);
  let dirty = true;
  f.guard.useUnsavedChangesGuard({ isDirty: () => false, message: "First" });
  f.guard.useUnsavedChangesGuard({
    isDirty: () => dirty, message: "Discard?", onDiscard: () => { dirty = false; },
  });
  f.click();
  await f.respond(true);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.prompts, []);
  assert.equal(f.unread(), false);
  f.finishClose();
  assert.equal(dirty, true);
  assert.equal(f.guard.confirmDraftNavigation(), false);
  assert.deepEqual(f.prompts, ["Discard?"]);
  dirty = false;
  f.reopen();
  f.click();
  assert.deepEqual(f.calls, [["refresh"]]);
  assert.equal(f.writes.length, 1);
});

test("a review reply opens the exact review from a later history page", async t => {
  const link = "/account/reviews?review=review%3A42";
  const f = await fixture(t, { path: "/account/reviews?page=3", type: "REVIEW_REPLY", link, read: true });
  f.click();
  assert.deepEqual(f.calls, [["push", link]]);
});

test("a maker reply refreshes the open review before its read receipt settles", async t => {
  const path = "/account/reviews?review=review%3A42";
  const f = await fixture(t, { path, type: "REVIEW_REPLY" });
  f.click();
  assert.deepEqual(f.calls, [["refresh"]]);
  assert.deepEqual(f.writes, [["POST", "/api/notifications/notice/read"]]);
  await f.respond(false);
  assert.ok(f.unread());
  assert.deepEqual(f.calls, [["refresh"]]);
});

test("an open review with an unsaved draft stays mounted", async t => {
  const path = "/account/reviews?review=review%3A42";
  const f = await fixture(t, { path, type: "REVIEW_REPLY", read: true });
  f.guard.useUnsavedChangesGuard({ isDirty: () => true, message: "Discard?" });
  f.click();
  assert.deepEqual(f.prompts, []);
  assert.deepEqual(f.calls, []);
});

test("a Case anchor still navigates to the target on the same sale", async t => {
  const f = await fixture(t, { path: sale, type: "CASE_OPENED", read: true });
  f.click();
  assert.deepEqual(f.calls, [["push", sale + "#case-status"]]);
});

test("a listing notification leaves the existing editor mounted", async t => {
  const f = await fixture(t, { path: "/dashboard/listings/oak/edit", type: "LISTING_REJECTED" });
  f.guard.useUnsavedChangesGuard({ isDirty: () => true, message: "Discard?" });
  f.click();
  await f.respond(true);
  assert.deepEqual(f.prompts, []);
  assert.deepEqual(f.calls, []);
  assert.equal(f.unread(), false);
  f.finishClose();
});

test("a declined change of order leaves the original draft and unread item alone", async t => {
  const f = await fixture(t, { link: "/dashboard/orders/other" });
  f.guard.useUnsavedChangesGuard({ isDirty: () => true, message: "Discard?" });
  f.click();
  assert.deepEqual(f.prompts, ["Discard?"]);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.calls, []);
  assert.ok(f.unread() && f.badge());
});
