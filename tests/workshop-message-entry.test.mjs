import test from "node:test";
import assert from "node:assert/strict";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as input from "../src/lib/messageInputState.ts";
import * as navigation from "../src/lib/messageInboxNavigation.ts";
import * as payment from "../src/lib/orderPaymentPresentation.ts";
import * as totals from "../src/lib/orderTotals.ts";
import * as money from "../src/lib/money.ts";

const workshop = "/messages?workspace=workshop";
const thread = "/messages/pair?workspace=workshop";
const params = path => Object.fromEntries(new URL(path, "https://example.invalid").searchParams);
const nodes = t => Array.isArray(t) ? t.flatMap(nodes)
  : t?.props ? [t, ...nodes(t.props.children)] : [];
const redirect = path => { throw Object.assign(new Error("redirect"), { path }); };
async function destination(run) {
  try { await run(); } catch (error) { if (error.path) return error.path; throw error; }
  assert.fail("Expected a redirect");
}

async function sale(buyerId) {
  const Page = loadWithStubs("src/app/dashboard/sales/[orderId]/page.tsx", {
    "@clerk/nextjs/server": { auth: () => ({ userId: "viewer" }) },
    "next/navigation": { redirect, notFound: () => assert.fail("missing order") },
    "@/lib/userIdentityAccess": { userIdByClerkId: () => ({ id: "maker" }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: () => ({ sellerProfileId: "shop" }) },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: () => ({}) },
    "@/lib/orderParticipantDetailAuthority": { readSellerOrderDetail: (actor, id) => {
      assert.deepEqual([actor, id], ["maker", "order"]);
      return { id, buyerId, items: [], itemsSubtotalCents: 500, createdAt: new Date(0), paidAt: new Date(1),
        currency: "usd", sellerRefundState: "NONE", fulfillmentStatus: "SHIPPED", fulfillmentMethod: "SHIPPING" };
    } },
    "@/lib/makerFeeAuthority": { sellerMakerFee: async () => null },
    "@/lib/makerBalanceAuthority": { makerBalancePaidByOrder: async () => 0, makerBalanceOwed: async () => ({ owedCents: 0, currency: "usd" }) },
    "@/lib/orderPaymentEventReadAuthority": { sellerRefundOutcomes: () => new Map() },
    "@/lib/orderPaymentPresentation": payment, "@/lib/orderTotals": totals, "@/lib/money": money,
  }).default;
  const tree = await Page({ params: Promise.resolve({ orderId: "order" }), searchParams: Promise.resolve({}) });
  return nodes(tree).find(n => n.props.children === "Message buyer")?.props.href;
}

function entry({ pair = false, blocked = false, available = true, allow = true } = {}) {
  const calls = [];
  const state = { userId: "viewer" };
  const New = loadWithStubs("src/app/messages/new/page.tsx", {
    "@clerk/nextjs/server": { auth: () => ({ userId: state.userId }) },
    "next/navigation": { redirect },
    "@/components/ActionForm": { default: "confirm" },
    "@/lib/messageInputState": input,
    "@/lib/userIdentityAccess": { userClerkGate: () => ({ id: "maker" }) },
    "@/lib/userRelationshipAccess": { userRelationshipTargetState: (_db, args) => {
      assert.deepEqual(args, { actorId: "maker", targetId: "buyer" });
      return available ? { id: "buyer", name: "Buyer" } : null;
    } },
    "@/lib/blockAccess": { userBlockPairIsBlocked: () => blocked },
    "@/lib/conversationStartState": loadWithStubs("src/lib/conversationStartState.ts"),
    "@/lib/sellerProfilePublicAccess": { sellerParticipantConversationListingTarget: (...args) => {
      calls.push(["listing", ...args]);
      return args[2] === "table" ? { id: "table", title: "Table" } : null;
    } },
    "@/lib/conversationMessageAuthority": { findActorConversationPair: (...args) => {
      calls.push(["pair", ...args]); return pair ? { id: "pair" } : null;
    } },
    "@/lib/ratelimit": { safeRateLimit: async (_, actor) => { calls.push(["rate", actor]); return { success: allow }; } },
    "@/lib/conversationStartAccess": { startConversationForUser: (...args) => {
      calls.push(["start", ...args]); return { ok: true, conversationId: "pair" };
    } },
  }).default;
  return { calls, state, open: args => New({ searchParams: Promise.resolve(args) }) };
}

test("Sale offers Workshop messaging only when a buyer is available", async () => {
  assert.equal(await sale("buyer"), "/messages/new?to=buyer&workspace=workshop");
  assert.equal(await sale("buyer:test"), "/messages/new?to=buyer%3Atest&workspace=workshop");
  assert.equal(await sale(null), undefined);
});

test("an existing conversation from Sales keeps Workshop without starting another pair", async () => {
  const f = entry({ pair: true });
  const href = await sale("buyer");
  const opened = await destination(() => f.open(params(href)));
  assert.equal(opened, thread);
  assert.equal(navigation.threadInboxPath(new URL(opened, "https://example.invalid").searchParams), workshop);
  assert.deepEqual(f.calls, [["pair", "maker", "buyer"]]);
});

test("Workshop Cancel returns to the inbox and confirmation still checks the original account", async () => {
  const f = entry();
  const elements = nodes(await f.open({ to: "buyer", workspace: "workshop" }));
  assert.equal(elements.find(n => n.props.children === "Cancel").props.href, workshop);
  const confirm = elements.find(n => n.type === "confirm").props.action;
  f.state.userId = "switched";
  assert.match((await confirm()).error, /account changed/i);
  assert.deepEqual(f.calls, [["pair", "maker", "buyer"]]);
  f.state.userId = "viewer";
  assert.equal(await destination(confirm), thread);
  assert.deepEqual(f.calls.slice(1), [["rate", "maker"], ["start", "maker", "buyer", null]]);
});

test("only validated listing and recognized workspace values go to a thread", async () => {
  for (const [workspace, listing, suffix] of [
    ["workshop", "table", "?listing=table&workspace=workshop"],
    ["account", "table", "?listing=table&workspace=account"],
    ["workshop", "unavailable", "?workspace=workshop"],
    [undefined, "table", "?listing=table"],
    ["other", undefined, ""],
    [["account", "workshop"], undefined, "?workspace=account"],
    ["other&workspace=workshop", "a/b", ""],
  ]) {
    const f = entry({ pair: true });
    const result = await destination(() => f.open({ to: "buyer", workspace, listing, returnTo: "/ignored", tab: "sent" }));
    assert.equal(result, "/messages/pair" + suffix);
  }
});

test("sign-in only carries the requested IDs and the recognized workspace", async () => {
  const f = entry();
  f.state.userId = null;
  for (const [query, expected] of [
    [{ to: "buyer", listing: "table", workspace: "workshop" }, "/messages/new?to=buyer&listing=table&workspace=workshop"],
    [{ to: "buyer", listing: "../bad", workspace: "other", returnTo: "/ignored" }, "/messages/new?to=buyer"],
  ]) {
    assert.equal(params(await destination(() => f.open(query))).redirect_url, expected);
  }
  assert.deepEqual(f.calls, []);
});

test("blocked or unavailable recipients keep Workshop without a pair read or start", async () => {
  for (const opts of [{ blocked: true }, { available: false }]) {
    const f = entry(opts);
    assert.equal(await destination(() => f.open({ to: "buyer", workspace: "workshop" })), workshop);
    assert.deepEqual(f.calls, []);
  }
  const limited = entry({ allow: false });
  const tree = await limited.open({ to: "buyer", workspace: "workshop" });
  assert.equal((await nodes(tree).find(n => n.type === "confirm").props.action()).ok, false);
  assert.deepEqual(limited.calls, [["pair", "maker", "buyer"], ["rate", "maker"]]);
});

test("the phone Messages link returns to view on reveal and narrowing without resetting manual scroll", async t => {
  const active = { offsetLeft: 0, offsetWidth: 0 };
  const row = { clientWidth: 0, scrollLeft: 0, querySelector: () => active };
  let resize, cleanup;
  const original = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "ResizeObserver", original);
    else delete globalThis.ResizeObserver;
  });
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(node) { assert.equal(node, row); }
    disconnect() { resize = null; }
  };
  const Sidebar = loadWithStubs("src/components/WorkspaceSidebar.tsx", {
    react: { useEffect() {}, useRef: () => ({ current: row }), useLayoutEffect: fn => { cleanup = fn(); } },
    "next/navigation": { usePathname: () => "/messages/pair%3Atest" },
    "@/lib/workspaceNav": await import("../src/lib/workspaceNav.ts"),
  }).default;
  Sidebar({ kind: "account" });
  function size(width) {
    row.clientWidth = width;
    resize?.();
  }
  assert.equal(row.scrollLeft, 0, "hidden row");
  Object.assign(active, { offsetLeft: 725, offsetWidth: 110 });
  size(1023);
  assert.equal(row.scrollLeft, 0, "already visible");
  size(320);
  assert.equal(row.scrollLeft, 620, "clipped on the right");
  row.scrollLeft = 120;
  size(320);
  size(390);
  assert.equal(row.scrollLeft, 120, "the reader scrolled to a different link");
  size(0);
  active.offsetLeft = 340;
  row.scrollLeft = 358;
  size(1023);
  assert.equal(row.scrollLeft, 0, "clipped on the left after desktop");
  cleanup();
  assert.equal(resize, null);
});
