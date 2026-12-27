import * as options from "../src/lib/listingVariantSelection.ts";
import * as money from "../src/lib/money.ts";
import { resolveListingVariantSelection } from "../src/lib/listingVariants.ts";
import * as rollbackConcurrency from "../src/lib/concurrency.ts";
import * as checkoutRequest from "../src/lib/checkoutRequest.ts";
import * as repair from "../src/lib/checkoutStockReservationRepairState.ts";
import * as handles from "../src/lib/checkoutSessionHandle.ts";
import { preferredAutomaticShippingRate } from "../src/lib/shippingQuoteState.ts";
import * as shippingRateBounds from "../src/lib/shippingRateBounds.ts";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { checkoutRouteFixture } from "./helpers/checkout-route-fixture.mjs";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as states from "../src/lib/usStates.ts";
import * as checkoutAddress from "../src/lib/checkoutAddress.ts";
import * as renderedAccount from "../src/lib/renderedAccountPrecondition.ts";
import * as internalReturnUrl from "../src/lib/internalReturnUrl.ts";

const source = (file) => path.join(process.env.GRAINLINE_PENDING_UI_BASELINE_ROOT || process.cwd(), file);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const nodes = (tree) => !tree || typeof tree !== "object" ? [] : Array.isArray(tree)
  ? tree.flatMap(nodes) : [tree, ...nodes(tree.props?.children)];
const flush = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

// Small explicit lifecycle port: actual components and their handlers execute,
// while all network calls below are local promises, never account/provider IO.
function hooks() {
  const slots = [];
  const writes = [];
  let cursor = 0;
  let effects = [];
  const same = (left, right) => left && right && left.length === right.length && left.every((value, i) => Object.is(value, right[i]));
  return {
    writes,
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { value: typeof initial === "function" ? initial() : initial };
        return [slots[index].value, (next) => {
          slots[index].value = typeof next === "function" ? next(slots[index].value) : next;
          writes.push([index, slots[index].value]);
        }];
      },
      useRef(initial) { return (slots[cursor++] ??= { current: initial }); },
      useId() { const index = cursor++; return slots[index] ??= `pending-fixture-${index}`; },
      useCallback(fn, deps) {
        const index = cursor++;
        if (!same(slots[index]?.deps, deps)) slots[index] = { deps, fn };
        return slots[index].fn;
      },
      useEffect(effect, deps) {
        const index = cursor++;
        const previous = slots[index];
        if (same(previous?.deps, deps)) return;
        const slot = { deps, cleanup: null };
        slots[index] = slot;
        effects.push(() => { previous?.cleanup?.(); slot.cleanup = effect(); });
      },
    },
    render(component, props) {
      cursor = 0;
      effects = [];
      const tree = component(props);
      for (const effect of effects) effect();
      return tree;
    },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

function fixture(t, file, props, request, modules = {}) {
  const originalFetch = globalThis.fetch;
  const h = hooks();
  const requests = [];
  globalThis.fetch = (url, options = {}) => {
    const entry = { url, ...options };
    requests.push(entry);
    return request(entry);
  };
  const Component = loadWithStubs(source(file), { react: h.react, "react/jsx-runtime": jsx, ...modules }).default;
  t.after(() => { h.unmount(); globalThis.fetch = originalFetch; });
  return { ...h, requests, render: () => h.render(Component, props) };
}
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const stats = (value, range = "last30") => ({ range, overview: { totalRevenueCents: value, totalOrders: value }, engagement: { totalViews: value, favoritesCount: value } });
const amount = (tree) => nodes(tree).find((node) => node.type === "rolling-amount")?.props.cents;
function workshop(t) {
  const pending = [];
  const f = fixture(t, "src/components/WorkshopStats.tsx", {}, () => {
    const next = deferred(); pending.push(next); return next.promise;
  }, {
    "@/components/SegmentedControl": { default: "segments" },
    "@/components/RollingAmount": { default: "rolling-amount" },
  });
  f.render();
  return { ...f, pending, choose: (range = "last7") => {
    nodes(f.render()).find((node) => node.type === "segments").props.onChange(range);
    return f.render();
  } };
}

test("a winning Listings page link clears a pending filter even when the last page disappears", async () => {
  let total = 31;
  const reads = [];
  const Page = loadWithStubs(source("src/app/dashboard/listings/(manage)/page.tsx"), {
    "react/jsx-runtime": jsx,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "maker" }) },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ me: { id: "owner" }, seller: { id: "shop" } }) },
    "@/lib/workshopQueue": loadWithStubs(source("src/lib/workshopQueue.ts")),
    "@/lib/queryParams": loadWithStubs(source("src/lib/queryParams.ts")),
    "@/lib/workshopData": {
      readWorkshopListingsPage: async (owner, filter, requestedPage) => {
        reads.push([owner, filter, requestedPage]);
        const summary = { statusCounts: { ACTIVE: total - 1, PENDING_REVIEW: 1 }, inStock: 0 };
        const totalPages = Math.ceil(total / 30);
        const page = Math.min(requestedPage, totalPages);
        const rows = Array.from({ length: page === 1 ? 30 : 1 }, (_, i) => ({
          id: String(i), title: "Piece", photos: [], status: (page - 1) * 30 + i === total - 1 ? "PENDING_REVIEW" : "ACTIVE",
        }));
        return { summary, rows, page, totalPages };
      },
    },
    "@/lib/stockNotificationAccess": { sellerStockNotificationCounts: async (_id, ids) => new Map(ids.map(id => [id, 0])) },
  }).default;
  const read = async params => nodes(await Page({ searchParams: Promise.resolve(params) }));
  const filterProps = tree => tree.find(node => node.props.label === "Filter listings").props;
  const first = await read({});
  const next = first.find(node => node.props.children === "Next").props.href;
  assert.equal(next, "/dashboard/listings?page=2");
  for (total of [31, 30]) {
    const h = hooks();
    const Control = loadWithStubs(source("src/components/SegmentedControl.tsx"), {
      "react/jsx-runtime": jsx, react: { ...h.react, useLayoutEffect() {} },
    }).default;
    const links = props => nodes(h.render(Control, props)).filter(node => node.props.href);
    const current = props => links(props).find(node => node.props["aria-current"] === "page").props.href;
    const start = filterProps(first);
    const review = "/dashboard/listings?status=review";
    links(start).find(node => node.props.href === review).props.onClick({ button: 0 });
    assert.equal(current(start), review);
    const settled = filterProps(await read(Object.fromEntries(new URL(next, "https://example.test").searchParams)));
    assert.deepEqual(reads.at(-1), ["owner", "all", 2]);
    links(settled); // Flush the reset effect on the same mounted filter control.
    assert.equal(current(settled), "/dashboard/listings");
    h.unmount();
  }
});

for (const [area, choice] of [["sales", "?tab=done"], ["notifications", "?filter=unread"]]) {
  test(`a winning ${area} page link clears a different pending filter`, async () => {
    const path = "/dashboard/" + area;
    const Page = loadWithStubs(source("src/app" + path + "/page.tsx"), {
      "react/jsx-runtime": jsx,
      "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
      "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "user" }) },
      "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: "shop", chargesEnabled: true }) },
      "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: async () => ({ onboardingComplete: true }) },
      "@/lib/queryParams": await import("../src/lib/queryParams.ts"),
      "@/lib/orderHistoryCursor": await import("../src/lib/orderHistoryCursor.ts"),
      "@/lib/orderTotals": await import("../src/lib/orderTotals.ts"),
      "@/lib/orderPaymentPresentation": await import("../src/lib/orderPaymentPresentation.ts"),
      "@/lib/fulfillmentLabels": await import("../src/lib/fulfillmentLabels.ts"),
      "@/components/notificationIcon": { notificationIcon: () => ({ Icon: () => null }) },
      "@/lib/notificationOwnerAccess": { ownerNotificationPageData: async (_id, { requestedPage, pageSize }) => ({
        totalPages: 2, page: requestedPage, unreadCount: 1,
        notifications: Array.from({ length: requestedPage === 1 ? pageSize : 1 }, (_, i) => ({
          id: "item_" + i, type: "ORDER_RECEIVED", read: i !== 1, createdAt: new Date(),
        })),
      }) },
      "@/lib/orderPaymentEventReadAuthority": { sellerRefundOutcomes: async () => new Map() },
      "@/lib/orderParticipantReadAuthority": {
        countSellerOrders: async () => 26,
        readSellerOrderGroupCounts: async () => ({ ALL: 26, TO_SHIP: 26, SENT: 0, DONE: 0 }),
        readSellerOrderGroupPage: async ({ cursor, limit }) => ({
          rows: Array.from({ length: cursor ? 1 : limit }, (_, i) => ({
            id: "order_abcdefgh" + i, createdAt: new Date(1796126400000 - i * 1000), paidAt: new Date(),
            currency: "usd", itemsSubtotalCents: 1000, shippingAmountCents: 100, taxAmountCents: 0,
            fulfillmentStatus: "PENDING", listGroup: "TO_SHIP", buyerName: "Bo", itemCount: 1,
            items: [{ id: "item_1", title: "Box", quantity: 1, priceCents: 1000 }],
          })),
        }),
      },
    }).default;
    async function read(params) {
      let tree = await Page({ searchParams: Promise.resolve(params) });
      if (area === "sales") tree = await tree.props.children.type(tree.props.children.props);
      const all = nodes(tree);
      return {
        props: all.find(node => node.props.label?.startsWith("Filter "))?.props,
        next: all.find(node => node.props.children === "Next" && node.props.href)?.props.href,
      };
    }
    const h = hooks();
    const Control = loadWithStubs(source("src/components/SegmentedControl.tsx"), {
      "react/jsx-runtime": jsx, react: { ...h.react, useLayoutEffect() {} },
    }).default;
    const links = props => nodes(h.render(Control, props)).filter(node => node.props.href);
    const current = props => links(props).find(node => node.props["aria-current"] === "page").props.href;
    const { props, next } = await read({});
    assert.ok(next);
    const original = current(props);
    links(props).find(node => node.props.href === path + choice).props.onClick({ button: 0 });
    assert.equal(current(props), path + choice);
    const second = await read(Object.fromEntries(new URL(next, "https://example.test").searchParams));
    links(second.props);
    assert.equal(current(second.props), original);
    h.unmount();
  });
}

test("an old analytics body cannot replace the newly selected range", async (t) => {
  const f = workshop(t);
  const body = deferred();
  f.pending[0].resolve({ ok: true, status: 200, json: () => body.promise });
  await flush();
  f.choose();
  f.pending[1].resolve(response(stats(700, "last7")));
  await flush();
  body.resolve(stats(3000));
  await flush();
  assert.equal(f.requests[0].signal.aborted, true);
  assert.equal(amount(f.render()), 700);
});

test("an obsolete setup response cannot hide the current analytics range", async (t) => {
  const f = workshop(t);
  f.choose();
  f.pending[1].resolve(response(stats(700, "last7")));
  await flush();
  f.pending[0].resolve(response({}, 409));
  await flush();
  assert.equal(amount(f.render()), 700);
});

test("range changes expose loading state while keeping the previous totals available", async (t) => {
  const f = workshop(t);
  f.pending[0].resolve(response(stats(3000)));
  await flush();
  f.choose();
  const tree = f.render();
  assert.equal(nodes(tree).find((node) => node.props?.["aria-busy"] !== undefined).props["aria-busy"], true);
  assert.equal(amount(tree), 3000);
  assert.match(nodes(tree).find(node => node.props?.role === "status")?.props.children ?? "", /30 days/);
  f.pending[1].resolve(response(stats(700, "last7")));
  await flush();
  assert.equal(amount(f.render()), 700);
});

test("Workshop requests the compact report and labels retained totals until the next range arrives", async (t) => {
  const f = workshop(t);
  const status = () => nodes(f.render()).find(node => node.props?.role === "status")?.props.children ?? "";
  assert.equal(f.requests[0].url, "/api/seller/analytics?range=last30&view=workshop");
  f.pending[0].resolve(response(stats(3000)));
  await flush();
  f.choose("last90");
  f.choose();
  assert.equal(f.requests[2].url, "/api/seller/analytics?range=last7&view=workshop");
  assert.match(status(), /30 days/);
  assert.equal(amount(f.render()), 3000);
  f.pending[1].resolve(response(stats(9000, "last90")));
  f.pending[2].resolve(response(stats(700, "last7")));
  await flush();
  assert.equal(amount(f.render()), 700);
  assert.doesNotMatch(status(), /30 days/);
});

test("Workshop declines a mismatched range and invalid totals, then accepts a genuine zero on retry", async (t) => {
  const f = workshop(t);
  for (const body of [stats(700, "last7"), stats(-1), stats(0.5)]) {
    f.pending.at(-1).resolve(response(body));
    await flush();
    assert.equal(amount(f.render()), undefined);
    nodes(f.render()).find(node => node.props?.children === "Try again").props.onClick();
    f.render();
  }
  f.pending.at(-1).resolve(response(stats(0)));
  await flush();
  assert.equal(amount(f.render()), 0);
});

test("Workshop Full analytics link follows the selection during a pending refresh", t => {
  const f = workshop(t);
  const href = () => nodes(f.render()).find(node => node.props?.href?.startsWith("/dashboard/analytics")).props.href;
  assert.equal(href(), "/dashboard/analytics?range=last30");
  for (const value of ["today", "last7", "alltime"]) {
    f.choose(value);
    assert.equal(href(), "/dashboard/analytics?range=" + value);
  }
});

test("Workshop labels the shorter listing history only while showing all-time totals", async (t) => {
  const f = workshop(t);
  const viewsLabel = () => nodes(f.render()).find(node => node.props?.label?.startsWith("Listing views"))?.props.label;
  f.choose("alltime");
  f.pending[1].resolve(response(stats(100, "alltime")));
  await flush();
  assert.match(viewsLabel(), /730 days/);
  f.choose();
  assert.match(viewsLabel(), /730 days/);
  f.pending[2].resolve(response(stats(10, "last7")));
  await flush();
  assert.equal(viewsLabel(), "Listing views");
});

test("analytics read errors still expose retry rather than invented zero totals", async (t) => {
  const f = workshop(t);
  f.pending[0].resolve(response({}, 500));
  await flush();
  assert.equal(amount(f.render()), undefined);
  assert.equal(nodes(f.render()).some((node) => node.props?.children === "Try again"), true);
});

test("a competing private-commission option points the buyer to the existing cart line", async (t) => {
  const paths = [];
  const notices = [];
  const f = fixture(t, "src/components/AddToCartButton.tsx", {
    listingId: "piece",
    listingTitle: "Custom table",
    viewerId: "buyer",
    selectedVariantOptionIds: ["ash"],
  }, async () => ({
    ok: false,
    status: 409,
    text: async () => JSON.stringify({ code: "CUSTOM_OPTION_IN_CART" }),
  }), {
    "next/navigation": { useRouter: () => ({ push: path => paths.push(path) }) },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => notices.push(args) }) },
    "@/lib/anonymousCart": {},
    "@/lib/checkoutRequest": { checkoutViewerHeaders: () => ({}) },
    "@/lib/cartEvents": {},
    "@/lib/publicPaths": { publicListingPath: () => "/listing/piece" },
    "@/lib/internalReturnUrl": {},
    "@/lib/flyToCart": {},
  });

  await f.render().props.onClick();
  assert.match(notices[0][0], /other option/i);
  assert.equal(notices[0][1], "info");
  notices[0][2].action.onClick();
  assert.deepEqual(paths, ["/cart"]);
  assert.equal(f.requests.length, 1);
});

// Respect native fieldset inheritance, not just a disabled submit button.
function enabledFields(tree, inherited = false) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap((node) => enabledFields(node, inherited));
  const disabled = inherited || tree.props?.disabled === true;
  return [
    ...(["input", "textarea", "select"].includes(tree.type) && !disabled ? [tree] : []),
    ...enabledFields(tree.props?.children, tree.type === "fieldset" ? disabled : inherited),
  ];
}

function broadcast(t, post) {
  const f = fixture(t, "src/components/BroadcastComposer.tsx", { followerCount: 3, viewerId: "maker" }, (request) => request.method === "POST"
    ? post(request) : Promise.resolve(response({ broadcasts: [], total: 0 })),
  { "@/lib/renderedAccountPrecondition": renderedAccount });
  f.render();
  nodes(f.render()).find((node) => node.type === "textarea").props.onChange({ target: { value: "Fixture workshop news" } });
  return { ...f, submit: () => nodes(f.render()).find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }) };
}

test("shop history, older pages and posting all use the account that rendered the draft", async t => {
  const f = fixture(t, "src/components/BroadcastComposer.tsx", { viewerId: "maker", followerCount: 3 },
    async ({ method }) => method === "POST" ? response({ error: "Reload" }, 409) :
      response({ broadcasts: [{ id: "1", message: "First", sentAt: "2026-05-03", recipientCount: 1 }], total: 2 }),
    { "@/lib/renderedAccountPrecondition": renderedAccount });
  f.render();
  await flush();
  await nodes(f.render()).find(node => node.props?.children === "Show older updates").props.onClick();
  nodes(f.render()).find(node => node.type === "textarea").props.onChange({ target: { value: "My draft" } });
  await nodes(f.render()).find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
  assert.equal(f.requests.length, 3);
  for (const request of f.requests) assert.equal(request.headers?.[renderedAccount.RENDERED_ACCOUNT_HEADER], "maker");
  assert.equal(nodes(f.render()).find(node => node.type === "textarea").props.value, "My draft");
});

const historyRow = id => ({ id, message: "News " + id, sentAt: "2026-06-01", recipientCount: 1 });
const firstHistory = () => response({ broadcasts: Array.from({ length: 10 }, (_, i) => historyRow(String(i))), total: 11 });
const finalHistory = () => response({ broadcasts: [historyRow("last")], total: 11 });
async function shopHistory(t, reply, disabledReason = null) {
  const f = fixture(t, "src/components/BroadcastComposer.tsx", {
    viewerId: "maker", followerCount: 3, disabledReason,
  }, reply, { "@/lib/renderedAccountPrecondition": renderedAccount });
  const tree = () => nodes(f.render());
  const form = tag => tree().find(node => node.type === tag)?.props;
  const click = async label => {
    const button = tree().find(node => node.props?.children === label);
    assert.ok(button, label);
    button.props.onClick();
    f.render();
    await flush();
  };
  f.render();
  await flush();
  return {
    ...f, form, click,
    alerts: () => tree().filter(node => node.props?.role === "alert").map(node => node.props.children),
    has: message => tree().some(node => node.props?.children === message),
  };
}

test("older shop updates can fail visibly and recover when posting is paused", async t => {
  const pages = [firstHistory(), response({}, 500), finalHistory()];
  const f = await shopHistory(t, async () => pages.shift(), "Paused");
  assert.equal(f.form("form"), undefined);
  await f.click("Show older updates");
  assert.match(f.alerts().join(" "), /Older updates could not be loaded/);
  await f.click("Show older updates");
  assert.deepEqual(f.alerts(), []);
  assert.ok(f.has("News last"));
  assert.equal(f.requests.filter(r => r.method === "POST").length, 0);
});

test("older shop updates cannot hide a weekly refusal or leave a stale warning after retry", async t => {
  const pages = [firstHistory(), response({}, 503), finalHistory()];
  const f = await shopHistory(t, async r => r.method === "POST"
    ? response({ error: "Weekly limit" }, 429) : pages.shift());
  f.form("textarea").onChange({ target: { value: "Preserved draft" } });
  await f.form("form").onSubmit({ preventDefault() {} });
  await f.click("Show older updates");
  assert.ok(f.alerts().includes("Weekly limit"));
  assert.match(f.alerts().join(" "), /Older updates could not be loaded/);
  await f.click("Show older updates");
  assert.deepEqual(f.alerts(), ["Weekly limit"]);
  assert.equal(f.form("textarea").value, "Preserved draft");
  assert.equal(f.requests.filter(r => r.method === "POST").length, 1);
});

test("unreadable older shop updates leave the same page available for retry", async t => {
  const pages = [firstHistory(), response({}), response({ broadcasts: [null] }), finalHistory()];
  const f = await shopHistory(t, async () => pages.shift());
  for (let i = 0; i < 3; i++) await f.click("Show older updates");
  assert.deepEqual(f.requests.slice(1).map(r => r.url), Array(3).fill("/api/seller/broadcast?page=2"));
  assert.deepEqual(f.alerts(), []);
  assert.ok(f.has("News last"));
});

test("shop history retry after an unreadable first page keeps a draft and only reloads history", async t => {
  const pages = [response({}), response({}, 500), response({ broadcasts: [], total: 0 })];
  const f = await shopHistory(t, async () => pages.shift());
  f.form("textarea").onChange({ target: { value: "Draft during outage" } });
  assert.equal(f.has("No updates sent yet."), false);
  await f.click("Retry history");
  await f.click("Retry history");
  assert.ok(f.has("No updates sent yet."));
  assert.equal(f.form("textarea").value, "Draft during outage");
  assert.equal(f.requests.length, 3);
  assert.ok(f.requests.every(r => r.method !== "POST" && r.headers[renderedAccount.RENDERED_ACCOUNT_HEADER] === "maker"));
});

test("a successful shop update supersedes an in-flight older page even if it later fails", async t => {
  const pending = deferred();
  const pages = [firstHistory(), pending.promise, response({ broadcasts: [historyRow("new")], total: 1 })];
  const f = await shopHistory(t, async r => r.method === "POST"
    ? response({ broadcastId: "new", recipientCount: 1 }) : pages.shift());
  await f.click("Show older updates");
  f.form("textarea").onChange({ target: { value: "New" } });
  await f.form("form").onSubmit({ preventDefault() {} });
  f.render();
  pending.resolve(response({}, 500));
  await flush();
  assert.deepEqual(f.alerts(), []);
  assert.ok(f.has("News new"));
  assert.ok(!f.has("Show older updates"));
});

function accountControl(t, follow, viewerId = "displayed") {
  const h = hooks();
  const calls = [], changes = [], errors = [], visits = [];
  const original = globalThis.fetch;
  const previousWindow = globalThis.window;
  const currentTarget = { isConnected: true };
  const path = viewerId === null ? "/seller/oak" : follow ? "/account/following?page=2" : "/account/settings#notifications";
  const location = new URL(path, "https://grainline.test");
  globalThis.window = { location: Object.assign(location, { assign: url => visits.push(url) }) };
  t.after(() => {
    globalThis.fetch = original;
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    h.unmount();
  });
  let reply;
  globalThis.fetch = async (_url, init) => { calls.push(init); return reply; };
  const file = follow ? "FollowButton" : "NotificationToggle";
  const control = loadWithStubs(source("src/components/" + file + ".tsx"), {
    react: { ...h.react, createContext: () => ({}), useContext: () => (...args) => changes.push(args) },
    "react/jsx-runtime": jsx,
    "@/lib/renderedAccountPrecondition": renderedAccount,
    "@/components/Toast": { useToast: () => ({ toast: message => errors.push(message) }) },
    "@/lib/signInHere": loadWithStubs(source("src/lib/signInHere.ts"), { "@/lib/internalReturnUrl": internalReturnUrl }),
    "next/navigation": { useRouter: () => ({ push: url => visits.push(url) }) },
  });
  const render = () => follow
    ? h.render(control.default, { viewerId, sellerProfileId: "shop", initialFollowing: viewerId !== null, initialCount: 3 })
    : h.render(control.NotificationToggle, { viewerId, type: "EMAIL_SELLER_BROADCAST", enabled: false, label: "Shop updates" });
  return { calls, changes, errors, visits, render, currentTarget, location,
    click(res) { reply = res; return render().props.onClick({ currentTarget }); } };
}

for (const follow of [false, true]) {
  for (const next of ["left", "remounted", "same page"]) {
    test(`a late ${follow ? "follow" : "notification setting"} 401 only redirects its original page (${next})`, async t => {
      const f = accountControl(t, follow);
      const pending = deferred();
      const click = f.click(pending.promise);
      if (next === "left") f.location.href = "https://grainline.test/support";
      if (next === "remounted") f.currentTarget.isConnected = false;
      pending.resolve(response({ error: "Unauthorized" }, 401));
      await click;
      const returnTo = follow ? "/account/following?page=2" : "/account/settings#notifications";
      assert.deepEqual(f.visits, next === "same page" ? [internalReturnUrl.signInPathForRedirect(returnTo)] : []);
      assert.equal(f.calls.length, 1);
      assert.deepEqual(f.changes, []);
      assert.equal(f.render().props[follow ? "aria-pressed" : "aria-checked"], follow);
    });
  }
}

test("the opt-in switch waits for an explicit confirmation and cannot double-submit", async t => {
  const f = accountControl(t, false);
  for (const invalid of [new Response("<html>Sign in</html>"), response({}), response({ ok: true, error: "Conflict" })]) {
    await f.click(invalid);
    assert.equal(f.render().props["aria-checked"], false);
  }
  assert.equal(f.errors.length, 3);
  const click = f.render().props.onClick;
  const ready = f.click(response({ ok: true }));
  await Promise.all([ready, click()]);
  assert.equal(f.calls.length, 4);
  assert.equal(f.calls.at(-1).headers[renderedAccount.RENDERED_ACCOUNT_HEADER], "displayed");
  assert.equal(f.render().props["aria-checked"], true);
});

test("unfollow cannot remove a maker until the reply confirms the action and count", async t => {
  const f = accountControl(t, true);
  for (const invalid of [{}, { following: true, followerCount: 1 }, { following: false, followerCount: -1 },
    { following: false, followerCount: 1.5 }, { following: false, followerCount: 3, error: "Conflict" }]) {
    await f.click(response(invalid));
    assert.equal(f.render().props["aria-pressed"], true);
    assert.deepEqual(f.changes, []);
  }
  await f.click(response({ following: false, followerCount: 2 }));
  assert.equal(f.calls.at(-1).headers[renderedAccount.RENDERED_ACCOUNT_HEADER], "displayed");
  assert.deepEqual(f.changes, [["shop", false]]);
  await f.click(response({ following: true, followerCount: 3 }));
  assert.equal(f.calls.at(-1).method, "POST");
  assert.equal(f.render().props["aria-pressed"], true);
});

test("a guest follow opens sign-in without writing for a newly signed-in account", async t => {
  const f = accountControl(t, true, null);
  await f.click(response({ following: true, followerCount: 4 }));
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.visits, [internalReturnUrl.signInPathForRedirect("/seller/oak")]);
});

test("shop update submission dispatches only once before the pending render", async (t) => {
  const pending = deferred();
  const f = broadcast(t, () => pending.promise);
  const submit = nodes(f.render()).find((node) => node.type === "form").props.onSubmit;
  const first = submit({ preventDefault() {} });
  const second = submit({ preventDefault() {} });
  const count = f.requests.filter((request) => request.method === "POST").length;
  pending.resolve(response({ broadcastId: "fixture-update", recipientCount: 3 }));
  await Promise.all([first, second]);
  assert.equal(count, 1);
});

test("shop update fields wait during sending and recover the same draft after refusal", async (t) => {
  const pending = deferred();
  const f = broadcast(t, () => pending.promise);
  const sending = f.submit();
  const activeFields = enabledFields(f.render()).length;
  pending.resolve(response({ error: "Fixture cooldown" }, 429));
  await sending;
  assert.equal(activeFields, 0, "the message/audience cannot acquire unsent edits that success would erase");
  assert.equal(nodes(f.render()).find((node) => node.type === "textarea").props.value, "Fixture workshop news");
  assert.equal(enabledFields(f.render()).length, 3);
});

test("an unconfirmed shop-update response preserves the draft and never announces posting", async (t) => {
  const f = broadcast(t, async () => response({ recipientCount: 3 }));
  await f.submit();
  const tree = f.render();
  assert.equal(nodes(tree).find((node) => node.type === "textarea").props.value, "Fixture workshop news");
  assert.equal(nodes(tree).find((node) => node.props?.role === "status").props.children, null);
  assert.match(nodes(tree).find((node) => node.props?.role === "alert").props.children, /confirm|check your shop/i);
});

for (const [scenario, reply] of [
  ["gateway failure", () => new Response("Gateway failed", { status: 502 })],
  ["unavailable after sending", () => response({ error: "Server error" }, 503)],
  ["unreadable refusal", () => response({ error: { reason: "Unavailable" } }, 400)],
  ["contradictory reply", () => response({ broadcastId: "fixture", error: "Unexpected" })],
]) {
  test(`shop update ${scenario} preserves the draft and advises checking before resending`, async t => {
    const f = broadcast(t, async () => reply());
    await f.submit();
    const tree = nodes(f.render());
    assert.equal(tree.find(node => node.type === "textarea").props.value, "Fixture workshop news");
    assert.equal(tree.find(node => node.props?.role === "status").props.children, null);
    assert.match(tree.find(node => node.props?.role === "alert").props.children, /check your shop page before sending again/i);
    assert.equal(f.requests.filter(r => r.method === "POST").length, 1);
  });
}

test("a confirmed zero-recipient shop update is posted without promising delivery", async (t) => {
  const f = broadcast(t, async () => response({ broadcastId: "fixture-update", recipientCount: 0 }));
  await f.submit();
  assert.equal(nodes(f.render()).find((node) => node.type === "textarea").props.value, "");
  assert.equal(nodes(f.render()).find((node) => node.props?.role === "status").props.children, "Update posted.");
});

test("the shop-update message has its visible label associated with the field", (t) => {
  const f = broadcast(t, async () => { throw new Error("Unexpected publish"); });
  const tree = f.render();
  const id = nodes(tree).find((node) => node.type === "textarea").props.id;
  assert.ok(id);
  assert.equal(nodes(tree).some((node) => node.type === "label" && node.props.htmlFor === id), true);
});

const address = { name: "Fixture person", line1: "Fixture address", line2: "", city: "Austin", state: "TX", postalCode: "78701", phone: "" };
function shipping(t, request, initialAddress = address) {
  const confirmations = [];
  let back = 0;
  const f = fixture(t, "src/components/ShippingAddressForm.tsx", {
    isSignedIn: true, initialAddress,
    onConfirm: (value) => confirmations.push(value), onBack: () => { back += 1; },
  }, request, { "@/lib/usStates": states, "@/lib/checkoutAddress": checkoutAddress, "@/lib/checkoutRequest": checkoutRequest });
  f.render();
  const saveBox = () => nodes(f.render()).find((node) => node.props?.type === "checkbox").props;
  return { ...f, confirmations, backCount: () => back,
    saveBox, optIn: () => saveBox().onChange({ target: { checked: true } }),
    submit: () => nodes(f.render()).find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }) };
}

test("a checkout address brought back for review does not replace the saved address", async (t) => {
  const f = shipping(t, async () => response({ ok: true }));
  const checked = f.saveBox().checked;
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
  assert.deepEqual(f.requests, []);
  assert.equal(checked, false);
});

for (const save of [false, true]) {
  test(`shipping address limits keep the draft for correction before ${save ? "saving" : "continuing"}`, async (t) => {
    const f = shipping(t, async () => response({ ok: true }));
    f.saveBox().onChange({ target: { checked: save } });
    const fields = () => nodes(f.render());
    const input = (key) => fields().find(node => node.props?.id === `sa-${key}`).props;
    const change = (key, value) => input(key).onChange({ target: { value } });
    const tooLong = "½" + "x".repeat(190) + " Apt 4B9";
    change("line2", tooLong);
    change("phone", "1".repeat(21));
    await f.submit();
    assert.deepEqual(f.requests, []);
    assert.deepEqual(f.confirmations, []);
    assert.equal(input("line2").value, tooLong);
    for (const key of ["line2", "phone"]) {
      const field = input(key);
      assert.equal(field["aria-invalid"], true);
      assert.equal(field["aria-describedby"], `sa-${key}-error`);
      const error = fields().find(node => node.props?.id === field["aria-describedby"]);
      assert.equal(error.props.role, "alert");
      assert.match(error.props.children, /shorten/i);
    }
    const fits = tooLong.replace("x", "");
    change("line2", ` ${fits} `);
    change("phone", "");
    await f.submit();
    assert.deepEqual(f.confirmations, [{ ...address, line2: fits }]);
    assert.equal(input("line2")["aria-invalid"], false);
    assert.equal(f.requests.length, save ? 1 : 0);
    if (save) assert.equal(JSON.parse(f.requests[0].body).line2, fits);
  });
}

test("an edited checkout address can still be saved by choice", async (t) => {
  const f = shipping(t, async () => response({ ok: true }));
  nodes(f.render()).find((node) => node.props?.id === "sa-line1").props.onChange({ target: { value: "New destination" } });
  assert.equal(f.saveBox().checked, false);
  f.optIn();
  await f.submit();
  const edited = { ...address, line1: "New destination" };
  assert.deepEqual(f.confirmations, [edited]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].method, "PUT");
  assert.deepEqual(JSON.parse(f.requests[0].body), edited);
});

for (const source of ["saved", "draft"]) {
  test(`a ${source} delivery phone with a non-US prefix survives an unchanged checkout`, async (t) => {
    const entered = { ...address, phone: "+45 01 23 45 67" };
    const f = shipping(t, async req => response(req.method === "PUT" ? { ok: true } : entered),
      source === "saved" ? null : entered);
    await flush();
    const displayed = nodes(f.render()).find(node => node.props?.id === "sa-phone").props.value;
    await f.submit();
    assert.equal(displayed, entered.phone);
    assert.deepEqual(f.confirmations, [entered]);
    if (source === "saved") {
      assert.deepEqual(f.requests.map(req => req.method ?? "GET"), ["GET", "PUT"]);
      assert.equal(JSON.parse(f.requests[1].body).phone, entered.phone);
    } else {
      assert.deepEqual(f.requests, []);
    }
  });
}

test("a fresh checkout keeps the usual save default and respects an opt-out", async (t) => {
  const f = shipping(t, async () => response(address), null);
  await flush();
  assert.equal(f.saveBox().checked, true);
  f.saveBox().onChange({ target: { checked: false } });
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
  assert.deepEqual(f.requests.map(r => r.method ?? "GET"), ["GET"]);
});

test("a failed saved-address read leaves saving off until a successful retry", async (t) => {
  let attempts = 0;
  const f = shipping(t, async req => req.method === "PUT"
    ? response({ ok: true }) : response(address, ++attempts === 1 ? 503 : 200), null);
  await flush();
  assert.equal(f.saveBox().checked, false);
  nodes(f.render()).find((node) => node.props?.children === "Try again").props.onClick();
  await flush();
  assert.equal(f.saveBox().checked, true);
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
  assert.deepEqual(f.requests.map(r => r.method ?? "GET"), ["GET", "GET", "PUT"]);
});

async function afterFailedAddressLoad(t, next) {
  let first = true;
  const f = shipping(t, async request => {
    if (!first) return next(request);
    first = false;
    return response({}, 503);
  }, null);
  await flush();
  const field = id => nodes(f.render()).find(node => node.props?.id === "sa-" + id).props;
  const fill = value => {
    for (const [key, text] of Object.entries(value)) {
      field(key === "postalCode" ? "zip" : key).onChange({ target: { value: text } });
    }
  };
  const retry = () => nodes(f.render()).find(node => node.props?.role === "status")
    ?.props.children.find(node => node.type === "button")?.props;
  return { ...f, field, fill, retry };
}

test("a saved address retry clears errors belonging to the replaced draft", async (t) => {
  const f = await afterFailedAddressLoad(t, () => response(address));
  await f.submit();
  assert.equal(f.field("name")["aria-invalid"], true);
  f.retry().onClick();
  await flush();
  assert.equal(f.field("name").value, address.name);
  assert.equal(f.field("name")["aria-invalid"], false);
  assert.equal(nodes(f.render()).some(node => node.props?.role === "alert"), false);
  assert.deepEqual(f.confirmations, []);
});

test("a saved address retry cannot replace a draft during a pending save", async (t) => {
  const pending = deferred();
  const f = await afterFailedAddressLoad(t, req => req.method === "PUT" ? pending.promise : response(address));
  f.fill({ ...address, line1: "New address", line2: "Apt 4B" });
  f.optIn();
  const staleRetry = f.retry();
  const saving = f.submit();
  const disabled = f.retry().disabled;
  staleRetry.onClick();
  pending.resolve(response({}, 503));
  await saving;
  await flush();
  assert.deepEqual(f.requests.map(req => req.method ?? "GET"), ["GET", "PUT"]);
  assert.equal(disabled, true);
  assert.equal(f.field("line1").value, "New address");
  assert.equal(f.field("line2").value, "Apt 4B");
  assert.equal(f.retry().children, "Replace with saved address");
  assert.equal(f.retry().disabled, false);
  f.retry().onClick();
  await flush();
  assert.equal(f.field("line1").value, address.line1);
  assert.equal(f.field("line2").value, "");
  assert.equal(nodes(f.render()).some(node => node.props?.role === "alert"), false);
  assert.deepEqual(f.confirmations, []);
});

test("a saved address retry with no saved address preserves the draft", async (t) => {
  const empty = Object.fromEntries(Object.keys(address).map(key => [key, null]));
  const f = await afterFailedAddressLoad(t, () => response(empty));
  f.fill({ line2: "Apt 4B" });
  await f.submit();
  f.retry().onClick();
  await flush();
  assert.equal(f.field("line2").value, "Apt 4B");
  assert.equal(f.field("name")["aria-invalid"], true);
  assert.deepEqual(f.confirmations, []);
});

test("address saving dispatches once for two immediate submits", async (t) => {
  const pending = deferred();
  const f = shipping(t, () => pending.promise);
  f.optIn();
  const submit = nodes(f.render()).find((node) => node.type === "form").props.onSubmit;
  const first = submit({ preventDefault() {} });
  const second = submit({ preventDefault() {} });
  const count = f.requests.length;
  pending.resolve(response({ ok: true }));
  await Promise.all([first, second]);
  assert.equal(count, 1);
  assert.equal(f.confirmations.length, 1);
});

test("pending address fields are locked but Back remains available", async (t) => {
  const pending = deferred();
  const f = shipping(t, () => pending.promise);
  f.optIn();
  const saving = f.submit();
  const tree = f.render();
  const activeFields = enabledFields(tree).length;
  const back = nodes(tree).find((node) => node.type === "button" && node.props.type === "button");
  back.props.onClick();
  f.unmount();
  pending.resolve(response({ ok: true }));
  await saving;
  assert.equal(activeFields, 0);
  assert.notEqual(back.props.disabled, true);
  assert.equal(f.backCount(), 1);
  assert.deepEqual(f.confirmations, [], "a late save cannot move checkout forward after leaving");
});

test("a refused address save keeps the address and permits a deliberate retry", async (t) => {
  let requests = 0;
  const f = shipping(t, async () => ++requests === 1 ? response({}, 500) : response({ ok: true }));
  f.optIn();
  await f.submit();
  assert.deepEqual(f.confirmations, []);
  assert.equal(nodes(f.render()).find((node) => node.props?.id === "sa-line1").props.value, address.line1);
  assert.ok(enabledFields(f.render()).length > 0);
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
});

for (const body of ['{"ok":false}', '{"ok":"true"}', '{}', '{"ok":']) {
  test(`an unconfirmed address save keeps the draft and permits opting out – ${body}`, async t => {
    const f = shipping(t, async () => new Response(body));
    f.optIn();
    await f.submit();
    assert.deepEqual(f.confirmations, []);
    const error = nodes(f.render()).find(n => n.props?.id === "sa-save-error");
    assert.equal(error.props.role, "alert");
    assert.match(error.props.children, /confirm/i);
    f.saveBox().onChange({ target: { checked: false } });
    await f.submit();
    assert.deepEqual(f.confirmations, [address]);
    assert.equal(f.requests.length, 1);
  });
}

test("an interrupted address save needs an explicit retry before advancing", async t => {
  t.mock.method(console, "error", () => {});
  let requests = 0;
  const f = shipping(t, async () => {
    if (++requests === 1) throw new DOMException("Timed out", "TimeoutError");
    return response({ ok: true });
  });
  f.optIn();
  await f.submit();
  assert.deepEqual(f.confirmations, []);
  assert.match(nodes(f.render()).find(n => n.props?.id === "sa-save-error").props.children, /confirm/i);
  assert.equal(requests, 1);
  await f.submit();
  assert.equal(requests, 2);
  assert.deepEqual(f.confirmations, [address]);
});

test("a late address reply cannot advance checkout after Back while reading confirmation", async t => {
  const pending = deferred();
  const f = shipping(t, async () => ({ ok: true, json: () => pending.promise }));
  f.optIn();
  const saving = f.submit();
  await flush();
  assert.deepEqual(f.confirmations, []);
  assert.equal(f.requests[0].redirect, "error");
  assert.ok(f.requests[0].signal instanceof AbortSignal);
  f.unmount();
  const writes = f.writes.length;
  pending.resolve({ ok: true });
  await saving;
  assert.deepEqual(f.confirmations, []);
  assert.equal(f.writes.length, writes);
});

test("invalid address input still refuses the save before any request", async (t) => {
  const f = shipping(t, async () => { throw new Error("Unexpected save"); });
  f.optIn();
  nodes(f.render()).find((node) => node.props?.id === "sa-name").props.onChange({ target: { value: "" } });
  await f.submit();
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.confirmations, []);
  assert.equal(nodes(f.render()).find((node) => node.props?.id === "sa-name-error").props.children, "Full name is required");
});

async function cartPayment(t, sellers = ["a", "b"], completedSessionIds = [], shippingRequest = null, cartRows = items => items, viewerId = "buyer", resumeResponse = null) {
  const previous = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = new EventTarget();
  globalThis.document = { querySelector: () => null };
  const h = hooks(), pending = deferred(), requests = [], paths = [];
  t.after(() => {
    h.unmount();
    if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument;
    if (previous === undefined) delete globalThis.window; else globalThis.window = previous;
  });
  const clientSecrets = sellers.map(sellerId => ({
    sellerId, sellerName: sellerId, sessionId: "cs_" + sellerId, secret: "cs_" + sellerId + "_secret_mock",
  }));
  const items = sellers.map(sellerId => ({
    id: sellerId, quantity: 1, priceCents: 100, listing: { id: sellerId, sellerId, title: "Tray", currency: "usd" },
  }));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "/api/cart") return response({ items: cartRows(items) });
    if (shippingRequest) {
      if (url === "/api/cart/checkout/resume?open=1") return response({ clientSecrets: [], processingSessions: [], completedSessionIds: [] });
      if (url !== "/api/cart/checkout/rollback") return shippingRequest(url, JSON.parse(init.body), init.headers);
    }
    if (url === "/api/cart/checkout/resume" && resumeResponse) return resumeResponse();
    if (url === "/api/cart/checkout/resume") return response({
      clientSecrets, completedSessionIds, processingSessions: [], shippingAddress: { city: "Austin" },
    });
    if (url === "/api/cart/checkout-seller") return response({ sessionId: "cs_new", clientSecret: "cs_new_secret_mock" });
    assert.equal(url, "/api/cart/checkout/rollback");
    requests.push(JSON.parse(init.body).sessionIds);
    return requests.length === 1 ? pending.promise
      : response({ results: requests.at(-1).map(sessionId => ({ sessionId, status: "restored" })) });
  });
  let query = shippingRequest ? "step=address" : "step=payment";
  const router = { replace: path => paths.push(path), push: path => paths.push(path) };
  const Wrapper = loadWithStubs(source("src/app/cart/page.tsx"), {
    react: { ...h.react, useLayoutEffect: h.react.useEffect, useReducer: () => [0, () => {}] },
    "react/jsx-runtime": jsx, "react-dom": { flushSync: fn => fn() },
    "next/dynamic": { default: () => "payment-panel" },
    "next/navigation": { useRouter: () => router, useSearchParams: () => new URLSearchParams(query) },
    "@clerk/nextjs": { useUser: () => ({ isLoaded: true, user: { id: viewerId } }) },
    "@/components/Toast": { useToast: () => ({}) },
    "@/components/ShippingRateSelector": { default: "rate-picker" },
    "@/components/ShippingAddressForm": { default: "address-form" },
    "@/lib/anonymousCart": { readAnonymousCartItems: () => [] },
    "@/lib/cartSessionStorage": await import("../src/lib/cartSessionStorage.ts"),
    "@/lib/useQuantitySteps": { useQuantitySteps: () => ({ drafts: new Map() }) },
    "@/lib/checkoutRequest": checkoutRequest, "@/lib/checkoutSessionHandle": handles,
    "@/lib/cartCheckoutHold": await import("../src/lib/cartCheckoutHold.ts"),
    "@/lib/cartGiftSelection": await import("../src/lib/cartGiftSelection.ts"),
    "@/lib/money": await import("../src/lib/money.ts"),
  });
  const view = () => nodes(h.render(() => {
    const cart = Wrapper.default().props.children;
    return cart.type(cart.props);
  }));
  const panel = () => view().find(node => node.type === "payment-panel")?.props;
  const button = label => view().find(node => node.type === "button" && String(node.props.children).includes(label))?.props;
  view();
  await flush();
  if (!shippingRequest && !resumeResponse) assert.equal(panel().sellerName, sellers[0]);
  paths.length = 0;
  return { view, button, panel, paths, requests, pending, writes: h.writes, changeStep: step => { query = "step=" + step; } };
}

test("cart Back retires the active form before a late completion can advance to a cancelling shop", async t => {
  const f = await cartPayment(t);
  const first = f.panel();
  const back = f.button("Back to shipping").onClick;
  const closing = back();
  void back();
  first.onComplete();
  assert.equal(f.panel(), undefined);
  assert.deepEqual(f.requests, [["cs_a", "cs_b"]]);
  f.pending.resolve(response({ results: [
    { sessionId: "cs_a", status: "failed", reason: "already_paid" },
    { sessionId: "cs_b", status: "restored" },
  ] }));
  await closing;
  assert.deepEqual(f.paths, ["/checkout/success?session_id=cs_a&session_ids=cs_a"]);
});

for (const outcome of ["restored", "processing", "retry"]) {
  test(`cart completion after ${outcome} cannot replace rollback recovery`, async t => {
    const f = await cartPayment(t, ["a"]);
    const old = f.panel();
    const closing = f.button("Back to shipping").onClick();
    f.pending.resolve(outcome === "retry" ? response({}, 503) : response({ results: [
      outcome === "restored" ? { sessionId: "cs_a", status: "restored" }
        : { sessionId: "cs_a", status: "failed", reason: "already_completed" },
    ] }));
    await closing;
    old.onComplete();
    assert.equal(f.panel(), undefined);
    assert.deepEqual(f.paths, [outcome === "restored" ? "/cart?step=shipping" : "/cart"]);
    if (outcome !== "restored") {
      assert.ok(f.button(outcome === "processing" ? "Check payment status" : "Cancel checkout"));
      if (outcome === "processing") assert.equal(f.button("Cancel checkout"), undefined);
      return;
    }
    f.view().find(n => n.type === "rate-picker").props.onSelect({ objectId: "pickup", amountCents: 0 });
    await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    const fresh = f.panel();
    assert.equal(fresh.clientSecret, "cs_new_secret_mock");
    old.onComplete();
    assert.equal(f.paths.at(-1), "/cart?step=payment");
    fresh.onComplete();
    assert.match(f.paths.at(-1), /success\?session_id=cs_new&/);
  });
}

test("cart cancellation retains the paid shop while retrying just the unresolved one", async t => {
  const f = await cartPayment(t);
  const old = f.panel();
  const closing = f.button("Back to shipping").onClick();
  f.pending.resolve(response({ results: [
    { sessionId: "cs_a", status: "failed", reason: "already_paid" },
    { sessionId: "cs_b", status: "failed", reason: "expire_failed" },
  ] }));
  await closing;
  assert.equal(f.panel(), undefined);
  const writes = f.writes.length;
  old.onComplete();
  assert.equal(f.writes.length, writes);
  f.button("Cancel checkout").onClick();
  await flush();
  assert.deepEqual(f.requests, [["cs_a", "cs_b"], ["cs_b"]]);
  assert.deepEqual(f.paths, ["/cart", "/checkout/success?session_id=cs_a&session_ids=cs_a"]);
});

test("cart completion first prevents an old Back action from cancelling the next shop", async t => {
  const f = await cartPayment(t);
  const back = f.button("Back to shipping").onClick;
  f.panel().onComplete();
  void back();
  assert.deepEqual(f.requests, []);
  assert.equal(f.panel().sellerName, "b");
});

test("a receipt in transit never offers a fresh checkout on the just-paid cart", async t => {
  const f = await cartPayment(t, ["b"], ["cs_a"]);
  // The first shop was paid before returning. The second is still processing.
  const resume = async completed => {
    const requests = [];
    globalThis.fetch.mock.mockImplementation(async (path, options) => {
      requests.push([path, options.headers]);
      return response({
        clientSecrets: [],
        completedSessionIds: completed ? ["cs_b", "cs_a"] : ["cs_a"],
        processingSessions: completed ? [] : [{ sellerId: "b", sessionId: "cs_b" }],
      });
    });
    f.button("Check payment status").onClick();
    await flush();
    assert.deepEqual(requests, [["/api/cart/checkout/resume", checkoutRequest.checkoutViewerHeaders("buyer")]]);
  };
  await resume(false);
  assert.equal(f.panel(), undefined);
  assert.equal(f.button("Cancel checkout"), undefined);
  assert.equal(f.button("Continue to address"), undefined);
  await resume(true);
  assert.deepEqual(f.paths, ["/cart", "/checkout/success?session_id=cs_a&session_ids=cs_b%2Ccs_a"]);
  // router.replace has returned, but the checkout route hasn't unmounted yet.
  const address = f.button("Continue to address");
  if (address && !address.disabled) address.onClick();
  assert.equal(f.paths.length, 2, "the address step overtook receipt navigation");
  assert.equal(address, undefined);
  assert.equal(f.panel(), undefined);
  assert.match(f.view().find(n => n.props?.role === "status").props.children, /before paying again/i);
  const retry = f.view().find(node => node.props?.href === f.paths[1]);
  assert.equal(retry?.props.replace, true);
  assert.equal(retry.props.prefetch, false);
  assert.ok(f.view().some(node => node.props?.href === "/account/orders" && node.props.prefetch === false));
});

test("a late shipping URL cannot overtake a completed cart receipt", async t => {
  const f = await cartPayment(t, ["a"]);
  f.panel().onComplete();
  const receipt = "/checkout/success?session_id=cs_a&session_ids=cs_a";
  f.changeStep("shipping");
  f.view();
  await flush();
  assert.deepEqual(f.paths, [receipt]);
  assert.deepEqual(f.requests, []);
  assert.equal(f.panel(), undefined);
  assert.ok(f.view().some(node => node.props?.href === receipt));
});

test("normal completion offers the receipt without a repeat-payment warning", async t => {
  const f = await cartPayment(t, ["a"]);
  f.panel().onComplete();
  const status = f.view().find(n => n.props?.role === "status");
  assert.equal(status.props.children, "Opening your receipt…");
});

test("a single completed shop stays off the payment form until the receipt opens", async t => {
  const f = await cartPayment(t, ["a"]);
  f.panel().onComplete();
  const receipt = "/checkout/success?session_id=cs_a&session_ids=cs_a";
  assert.deepEqual(f.paths, [receipt]);
  assert.ok(f.view().some(node => node.props?.href === receipt));
  assert.equal(f.panel(), undefined);
});

test("finishing the last cart form keeps the receipt reachable if navigation stalls", async t => {
  const f = await cartPayment(t, ["a", "b"], ["cs_paid"]);
  f.panel().onComplete();
  assert.equal(f.view().some(node => node.props?.href?.startsWith("/checkout/success")), false);
  const last = f.panel();
  last.onComplete();
  last.onComplete();
  assert.equal(f.paths.length, 1);
  const receipt = f.view().find(node => node.props?.href === f.paths[0]);
  assert.ok(receipt, "the completed cart needs a link to the same receipt");
  const query = new URL(receipt.props.href, "https://example.invalid").searchParams;
  assert.equal(query.get("session_id"), "cs_b");
  assert.equal(query.get("session_ids"), "cs_paid,cs_a,cs_b");
  assert.equal(receipt.props.replace, true);
  assert.equal(receipt.props.prefetch, false);
  assert.ok(f.view().some(node => node.props?.href === "/account/orders"));
  assert.equal(f.panel(), undefined);
  assert.equal(f.button("Back to shipping"), undefined);
});

test("the last cart payment clears the saved gift draft even when receipt navigation stalls", async t => {
  const f = await cartPayment(t);
  const { CART_GIFTS_KEY, saveCartGifts, restoreCartGifts } = await import("../src/lib/cartSessionStorage.ts");
  const store = new Map();
  window.sessionStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key),
  };
  const drafts = { b: { giftNote: "Happy birthday", giftWrapping: false } };
  saveCartGifts("buyer", drafts);
  f.panel().onComplete();
  assert.equal(f.panel().sellerName, "b");
  assert.deepEqual(restoreCartGifts("buyer"), drafts);
  f.panel().onComplete();
  assert.equal(f.paths.length, 1);
  assert.equal(store.has(CART_GIFTS_KEY), false);
  assert.deepEqual(restoreCartGifts("buyer"), {});
});

test("cart accepts each active form once and keeps earlier payments", async t => {
  const f = await cartPayment(t, ["a", "b"], ["cs_paid"]);
  assert.equal(f.button("Back to shipping"), undefined);
  const first = f.panel();
  first.onComplete();
  assert.equal(f.panel().sellerName, "b");
  first.onComplete();
  const second = f.panel();
  assert.equal(second?.sellerName, "b");
  second.onComplete();
  second.onComplete();
  assert.equal(f.paths.length, 1);
  const query = new URL(f.paths[0], "https://example.invalid").searchParams;
  assert.equal(query.get("session_id"), "cs_b");
  assert.deepEqual(new Set(query.get("session_ids").split(",")), new Set(["cs_paid", "cs_a", "cs_b"]));
});

// Couple the reservation failure to the actual checkout response consumed by the UI.
// The cart's second shop changed its description. Buy Now's listing left sale.
async function reservationReply(flow, body, headers) {
  const single = flow === "single";
  const firstShop = !single && body.sellerId === "a";
  const message = single ? "Single checkout listing is unavailable" : "Checkout source snapshot changed";
  const cause = single
    ? { kind: "postgres", originalCode: "23514", originalMessage: message }
    : { kind: "TransactionWriteConflict", originalCode: "40001", originalMessage: message };
  const route = single ? "src/app/api/cart/checkout/single/route.ts" : "src/app/api/cart/checkout-seller/route.ts";
  const { post, state } = checkoutRouteFixture(source(route), {
    createSession: () => ({ id: "cs_a", client_secret: "cs_a_secret_mock" }),
    // The second-shop reservation failure must follow the full-cart review.
    cartItems: single ? undefined : ["a", "b"].map(id => ({
      id, listingId: id, quantity: 1, priceCents: 5000, priceVersion: 1, selectedVariantOptionIds: [],
      listing: {
        id, sellerId: id, title: "Tray", status: "ACTIVE", isPrivate: false, reservedForUserId: null,
        listingType: "IN_STOCK", stockQuantity: 1, currency: "usd", priceCents: 5000, priceVersion: 1,
        variantGroups: [], photos: [],
        seller: { id, userId: "maker-" + id, displayName: id, chargesEnabled: true,
          stripeAccountSupported: true, offersGiftWrapping: false, allowLocalPickup: true },
      },
    })),
    reserveError: firstShop ? null : new Prisma.PrismaClientKnownRequestError("Raw query failed. Message: " + message, {
      code: "P2010", clientVersion: "test", meta: { driverAdapterError: { name: "DriverAdapterError", cause } },
    }),
    listingOverrides: single
      ? { id: "box", title: "Box", priceCents: 1900, stockQuantity: 2,
          seller: { offersGiftWrapping: true, giftWrappingPriceCents: 250, allowLocalPickup: true } }
      : undefined,
  });
  assert.equal(new Headers(headers).get("X-Checkout-Viewer"), "clerk");
  const reply = await post(body, headers);
  assert.equal(reply.status, firstShop ? 200 : 409);
  assert.deepEqual([state.lockAcquisitions, state.lockReleases, state.reservations, state.createCalls],
    firstShop ? [1, 0, 1, 1] : [1, 1, 0, 0]);
  return reply;
}

for (const [code, lookup, refusal] of [
  [undefined, "stock shortage", { status: 400, error: "Not enough stock available for this item." }],
  [undefined, "ordinary conflict", { status: 409, error: "A checkout session is already being prepared. Please try again in a moment." }],
  ["LISTING_CHANGED", "wrong status", { status: 400, error: "Not enough stock available for this item." }],
  ["PRICE_CHANGED", "clear"], ["PRICE_CHANGED", "held"],
  ["LISTING_CHANGED", "clear"], ["LISTING_CHANGED", "held"], ["LISTING_CHANGED", "unverified"],
  ["LISTING_CHANGED", "reservation"], ["LISTING_CHANGED", "retitled"],
]) {
  const title = refusal ? `Buy Now rejects listing review for ${lookup}`
    : `Buy Now review after ${code} with ${lookup} lookup`;
  test(title, async t => {
    const previous = globalThis.window;
    globalThis.window = new EventTarget();
    const props = {
      viewerId: "clerk", isOpen: true, isSignedIn: true, listingId: "box", priceCents: 1900, quantity: 2,
      offersGiftWrapping: true, giftWrappingPriceCents: 250, sellerName: "Shop", sellerId: "seller",
      listingTitle: "Box", onClose: () => { props.isOpen = false; },
    };
    const post = deferred();
    let lookups = 0, refreshes = 0, submitted;
    const router = { refresh() { refreshes++; } };
    const f = fixture(t, "src/components/BuyNowCheckoutModal.tsx", props, async ({ url, body }) => {
      if (url.startsWith("/api/cart/checkout/single/resume?")) {
        const held = ++lookups === 2 && lookup === "held";
        if (lookups === 2 && lookup === "unverified") return response({});
        return response({ sessionId: held ? "cs_held" : null, clientSecret: held ? "cs_held_secret_x" : null,
          completedSessionId: null, processingSessionId: null });
      }
      if (url === "/api/cart/checkout/rollback") return response({ results: [{ sessionId: "cs_held", status: "restored" }] });
      assert.equal(url, "/api/cart/checkout/single");
      submitted = JSON.parse(body);
      return post.promise;
    }, {
      "@/lib/checkoutRequest": checkoutRequest, "@/lib/checkoutSessionHandle": handles, "next/navigation": { useRouter: () => router },
      "next/dynamic": { default: () => "payment-panel" }, "@/lib/money": { formatCurrencyCents: String },
      "./ShippingAddressForm": { default: "address-form" }, "./ShippingRateSelector": { default: "rates" },
      "./GiftNoteSection": { default: "gift" },
    });
    t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
    const view = () => nodes(f.render());
    const get = type => view().find(n => n.type === type)?.props;
    view();
    await flush();
    get("address-form").onConfirm({ ...address, name: "Fixture" });
    get("rates").onSelect({
      objectId: "pickup", amountCents: 0, displayName: "Pickup", carrier: "pickup", currency: "usd",
      subjectHash: "subject", token: "token", estDays: null, expiresAt: Math.floor(Date.now() / 1000) + 1800,
    });
    get("gift").onChange("Enjoy", true);
    const preparing = view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    view();
    assert.deepEqual(submitted.reviewedAmounts, { itemsCents: 3800, wrapCents: 250 });
    const error = refusal?.error ?? (code === "PRICE_CHANGED"
      ? "Price changed" : "This listing changed while checkout was starting. Review it and try again.");
    const payload = code ? { code, error } : { error };
    if (lookup === "reservation") {
      const request = f.requests.find(entry => entry.url === "/api/cart/checkout/single");
      assert.equal(submitted.giftNote, "Enjoy");
      assert.deepEqual(submitted.shippingAddress, { ...address, name: "Fixture" });
      post.resolve(await reservationReply("single", submitted, request.headers));
    } else if (lookup === "retitled") {
      assert.ok(view().some(node => node.props.children === "Box"));
      const { post: single, state } = checkoutRouteFixture(source("src/app/api/cart/checkout/single/route.ts"), {
        listingOverrides: { id: "box", title: "Small box", priceCents: 1900, stockQuantity: 2,
          seller: { offersGiftWrapping: true, giftWrappingPriceCents: 250, allowLocalPickup: true } },
      });
      const request = f.requests.find(entry => entry.url === "/api/cart/checkout/single");
      const reply = await single(submitted, request.headers);
      assert.equal(reply.status, 409);
      assert.equal((await reply.clone().json()).code, "LISTING_CHANGED");
      assert.deepEqual([state.lockAcquisitions, state.reservations, state.createCalls], [0, 0, 0]);
      assert.equal(submitted.reviewedTitle, props.listingTitle);
      post.resolve(reply);
    } else post.resolve(response(payload, refusal?.status ?? 409));
    await preparing;
    view();
    await flush();
    assert.equal(lookups, 2);
    const review = view().find(n => n.props.children === "Review updated listing" || n.props.children === "Check listing");
    const posts = () => f.requests.filter(request => request.url === "/api/cart/checkout/single").length;
    assert.equal(posts(), 1);
    assert.equal(refreshes, 0);
    if (refusal) {
      assert.equal(review, undefined);
      assert.equal(get("payment-panel"), undefined);
      assert.ok(view().some(n => n.props.role === "alert" && n.props.children === refusal.error));
      assert.equal(view().some(n => n.props.children === "Price changed" || n.props.children === "Listing changed"), false);
      view().find(n => n.props["aria-label"] === "Close").props.onClick();
      view();
      await flush();
      assert.equal(props.isOpen, false);
      assert.equal(refreshes, 0);
      assert.equal(posts(), 1);
      return;
    }
    assert.equal(get("rates"), undefined);
    assert.equal(view().some(n => n.props.onClick?.name === "handleProceedToPayment"), false);
    if (lookup === "unverified") {
      assert.equal(review, undefined);
      assert.equal(get("payment-panel"), undefined);
      assert.ok(view().some(n => n.props.children === "Check checkout again"));
    } else if (lookup === "held") {
      assert.equal(review, undefined);
      assert.equal(get("payment-panel").clientSecret, "cs_held_secret_x");
      assert.equal(refreshes, 0);
    } else {
      assert.equal(get("payment-panel"), undefined);
      const price = code === "PRICE_CHANGED";
      assert.ok(view().some(n => n.props.children === (price ? "Price changed" : "Listing changed")));
      assert.ok(view().some(n => n.props.children === (price
        ? "The item or gift wrapping price changed. Review the updated listing before paying."
        : "This listing may no longer be available. Checking it or closing checkout may clear your gift note and any unsaved address.")));
      assert.equal(review.props.children, price ? "Review updated listing" : "Check listing");
      review.props.onClick();
      view();
      assert.equal(props.isOpen, false);
      assert.equal(refreshes, 1);
      props.isOpen = true;
      view();
      await flush();
      assert.equal(get("rates").selectedRate, null);
      assert.equal(get("rates").address.name, "Fixture");
      assert.equal(get("gift").giftNote, "Enjoy");
      assert.equal(get("gift").giftWrapping, false);
      assert.equal(posts(), 1);
    }
  });
}

// Exercise the actual Buy Now Back button, cleanup promise and subsequent
// effects together. An order webhook can clear the ready lock before resume.
async function buyNowBack(t, { closeDuringCreation = false, pageHide = false, laterResume = {} } = {}) {
  const previous = globalThis.window;
  globalThis.window = new EventTarget();
  const pending = deferred(), retry = deferred(), navigations = [], notices = [];
  const creation = deferred();
  const id = "cs_test_one";
  const props = {
    isOpen: true, isSignedIn: true, listingId: "listing_123", priceCents: 1900,
    quantity: 1, sellerName: "Shop", sellerId: "seller", listingTitle: "Box",
    onClose: () => { props.isOpen = false; },
  };
  const router = { replace: (url) => navigations.push(url) };
  let attempts = 0, lookups = 0;
  const f = fixture(t, "src/components/BuyNowCheckoutModal.tsx", props, async ({ url, body }) => {
    if (url.startsWith("/api/cart/checkout/single/resume?")) return response({ sessionId: null, clientSecret: null, completedSessionId: null, processingSessionId: null, ...(++lookups > 1 ? laterResume : {}) });
    if (url === "/api/cart/checkout/single") {
      if (closeDuringCreation) await creation.promise;
      return response({ sessionId: id, clientSecret: id + "_secret_abc", reused: closeDuringCreation });
    }
    assert.equal(url, "/api/cart/checkout/rollback");
    assert.deepEqual(JSON.parse(body), { sessionIds: [id] });
    return ++attempts === 1 ? pending.promise : retry.promise;
  }, {
    "@/lib/checkoutSessionHandle": handles,
    "next/navigation": { useRouter: () => router },
    "next/dynamic": { default: () => "payment-panel" },
    "@/components/Toast": { emitToast: (...args) => notices.push(args) },
    "@/lib/money": { formatCurrencyCents: String },
    "./ShippingAddressForm": { default: "address-form" },
    "./ShippingRateSelector": { default: "rates" },
  });
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const view = () => nodes(f.render());
  const get = (type) => view().find((n) => n.type === type)?.props;
  const back = () => view().find((n) => n.type === "button" && String(n.props.children).includes("Back to shipping"));
  view();
  await flush();
  get("address-form").onConfirm({ name: "Test" });
  get("rates").onSelect({ objectId: "rate", amountCents: 500 });
  const creating = view().find((n) => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
  let panel;
  if (closeDuringCreation) {
    props.onClose();
    view();
    props.isOpen = true;
    view();
    creation.resolve();
    await flush();
    assert.equal(f.requests.filter((r) => r.url.endsWith("/rollback")).length, 1);
  } else {
    await creating;
    await flush();
    panel = get("payment-panel");
    assert.equal(panel.clientSecret, id + "_secret_abc");
    if (pageHide) window.dispatchEvent(new Event("pagehide"));
    else back().props.onClick();
    assert.equal(get("rates"), undefined);
  }
  assert.equal(get("payment-panel"), undefined);
  return {
    id, navigations, notices, props, get, panel, view, requests: f.requests,
    async answer(result) {
      (attempts === 1 ? pending : retry).resolve(result instanceof Response ? result : response(result));
      await creating;
      await flush();
      view();
      await flush();
      view();
    },
  };
}

function mountRates(t, getProps) {
  const h = hooks();
  t.after(() => h.unmount());
  const Selector = loadWithStubs(source("src/components/ShippingRateSelector.tsx"), {
    react: h.react, "react/jsx-runtime": jsx,
    "@/lib/shippingQuoteState": { preferredAutomaticShippingRate },
    "@/lib/shippingRateBounds": shippingRateBounds,
    "@/lib/money": { formatCurrencyCents: String },
  }).default;
  const view = () => nodes(h.render(Selector, getProps()));
  view();
  return { view, unmount: h.unmount };
}

// A sibling such as the conditional order link can leave false next to
// the message. Compare the text React displays, not the raw children array.
function cartAlertText(child) {
  if (typeof child === "string" || typeof child === "number") return String(child);
  if (Array.isArray(child)) return child.map(cartAlertText).join("");
  return child?.props ? cartAlertText(child.props.children) : "";
}

for (const action of ["Change", "Back to address", "Cart", "different ZIP", "cancel", "fresh"]) {
  test(`cart shipping review after returning to the address via ${action}`, async t => {
    const posts = [];
    const quotes = { a: 0, b: 0 };
    const f = await cartPayment(t, ["a", "b"], [], (url, { sellerId, selectedRate }) => {
      if (url === "/api/shipping/quote") {
        const number = ++quotes[sellerId];
        const rate = (objectId, amountCents) => ({
          objectId, amountCents, label: objectId === "pickup" ? "Local pickup" : "Ground", carrier: "maker",
          token: sellerId + objectId + number, currency: "usd", subjectHash: sellerId, estDays: null,
          expiresAt: Math.floor(Date.now() / 1000) + 1800,
        });
        return response({ rates: posts.length && sellerId === "b"
          ? [rate("fallback", 1500)] : [rate("ground", 500), rate("pickup", 0)] });
      }
      assert.equal(url, "/api/cart/checkout-seller");
      posts.push(selectedRate.token);
      return posts.length === 2
        ? response({ code: "SHIPPING_CHANGED", error: "Choose again" }, 400)
        : response({ sessionId: "cs_" + sellerId, clientSecret: "cs_" + sellerId + "_secret_mock" });
    });
    const confirm = value => f.view().find(n => n.type === "address-form").props.onConfirm(value);
    const shop = id => f.view().find(n => n.type === "rate-picker" && n.props.sellerId === id).props;
    const proceed = () => f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props;
    const asked = () => f.view().some(n => n.props.role === "alert" && cartAlertText(n) === "Choose again");
    confirm(address);
    for (const id of ["a", "b"]) shop(id).onSelect({ objectId: "pickup", token: id + "-old", amountCents: 0 });
    if (action !== "fresh") {
      const payment = proceed().onClick();
      await flush();
      assert.deepEqual(f.requests, [["cs_a"]]);
      f.pending.resolve(response({ results: [action === "cancel"
        ? { sessionId: "cs_a", status: "failed", reason: "expire_failed" }
        : { sessionId: "cs_a", status: "restored" }] }));
      await payment;
      assert.deepEqual(posts, ["a-old", "b-old"]);
    }
    if (action === "cancel") {
      f.button("Cancel checkout").onClick();
      await flush();
      f.button("Continue to address").onClick();
    } else {
      if (action !== "fresh") {
        assert.equal(shop("a").selectedRate.token, "a-old");
        assert.equal(shop("b").selectedRate, null);
        assert.equal(proceed().disabled, true);
      }
      f.button(action === "Back to address" ? action : "Change").onClick();
    }
    if (action === "Cart") {
      f.view().find(n => n.type === "address-form").props.onBack();
      f.button("Continue to address").onClick();
    }
    confirm(action === "different ZIP" ? { ...address, postalCode: "78702" } : address);
    const a = mountRates(t, () => shop("a")), b = mountRates(t, () => shop("b"));
    await flush();
    if (!["Change", "Back to address", "Cart"].includes(action)) {
      assert.equal(shop("a").selectedRate.token, "aground1");
      assert.equal(shop("b").selectedRate.token, action === "fresh" ? "bground1" : "bfallback1");
      assert.equal(asked(), false);
      assert.equal(proceed().disabled, false);
      return;
    }
    assert.equal(asked(), true);
    assert.equal(proceed().disabled, true);
    assert.equal(shop("a").selectedRate, null);
    assert.equal(shop("b").selectedRate, null);
    b.view().find(n => n.props.type === "radio").props.onChange();
    assert.equal(proceed().disabled, true);
    assert.equal(asked(), true);
    a.view().filter(n => n.props.type === "radio")[1].props.onChange();
    assert.equal(asked(), false);
    assert.equal(proceed().disabled, false);
    await proceed().onClick();
    assert.deepEqual(posts, ["a-old", "b-old", "apickup1", "bfallback1"]);
  });
}

for (const scenario of ["first maker", "different ZIP", "second maker", "snapshot conflict", "paid before conflict", "no longer payable", "cancel", "commission limit", "price change"]) {
  const paid = scenario === "paid before conflict";
  const title = paid ? "cart retains the paid receipt when the second shop changes"
    : `cart pickup after review and return to shipping via ${scenario}`;
  test(title, async t => {
    const posts = [], reviewed = [], quotes = { a: 0, b: 0 };
    const snapshot = paid || scenario === "snapshot conflict";
    let reads = 0;
    const second = snapshot || ["second maker", "no longer payable", "cancel"].includes(scenario);
    const changed = second ? "b" : "a";
    const commission = scenario === "commission limit";
    const priceChange = scenario === "price change";
    let accepted = false;
    const message = snapshot ? "Your cart changed while checkout was starting. Review it and try again."
      : priceChange ? "Price changed since this item was added to your cart. Review your cart before checking out."
      : commission ? 'Keep only one option for "Tray" in your cart.'
      : "Your cart changed. Review your items and choose shipping again.";
    const f = await cartPayment(t, ["a", "b"], [], (url, request, headers) => {
      if (url === "/api/cart/update") {
        assert.equal(priceChange, true);
        assert.deepEqual(request, { cartItemId: "a", quantity: 1, acceptPrice: { cents: 125, version: 2 } });
        accepted = true;
        return response({ ok: true });
      }
      const { sellerId, selectedRate, reviewedCart, toPostal } = request;
      if (url === "/api/shipping/quote") {
        const number = ++quotes[sellerId];
        reviewed.push([reviewedCart[0].id, toPostal]);
        const shared = {
          currency: "usd", subjectHash: reviewedCart[0].id, estDays: null,
          expiresAt: Math.floor(Date.now() / 1000) + 1800,
        };
        return response({ rates: [
          { ...shared, objectId: "quote-only:seller-flat", amountCents: 795, carrier: "seller-flat",
            label: "Flat shipping", token: sellerId + "flat" + number },
          { ...shared, objectId: "pickup", amountCents: 0, carrier: "pickup",
            label: "Local Pickup (Free)", token: sellerId + "pickup" + number },
        ] });
      }
      assert.equal(url, "/api/cart/checkout-seller");
      if (snapshot) assert.deepEqual(request.reviewedTitles, [{ id: sellerId, title: "Tray" }]);
      posts.push(selectedRate.token);
      if (snapshot) return reservationReply("cart", request, headers);
      if (sellerId !== changed) return response({ sessionId: "cs_a", clientSecret: "cs_a_secret_mock" });
      if (priceChange) return response({ code: "PRICE_CHANGED", error: message }, 409);
      return response({ code: "CART_CHANGED", error: message }, commission ? 409 : 400);
    }, items => items.flatMap(item => {
      const row = { ...item, priceVersion: 1 };
      if (snapshot) {
        if (row.id === "a") reads++;
        return [{ ...row, priceCents: 5000 }];
      }
      if (!posts.length || item.id !== changed) return [row];
      if (priceChange) return [{
        ...row, priceChanged: !accepted, livePriceCents: 125, livePriceVersion: 2,
        priceCents: accepted ? 125 : 100, priceVersion: accepted ? 2 : 1,
      }];
      if (commission) return ["oak", "ash"].map(id => ({
        ...row, id, selectedVariantOptionIds: [id], stockExceeded: true,
        listing: { ...row.listing, listingType: "MADE_TO_ORDER", maxQuantity: 1 },
      }));
      return [{ ...row, id: "new-" + changed, listing: { ...row.listing, id: "cup", title: "Cup" } }];
    }), snapshot ? "clerk" : "buyer");
    const confirm = value => f.view().find(n => n.type === "address-form").props.onConfirm(value);
    const shop = id => f.view().find(n => n.type === "rate-picker" && n.props.sellerId === id).props;
    const proceed = () => f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props;
    const mount = () => ["a", "b"].map(id => mountRates(t, () => shop(id)));
    const choices = () => ["a", "b"].map(id => shop(id).selectedRate?.token ?? null);
    const pickup = picker => picker.view().filter(n => n.props.type === "radio")[1].props.onChange();
    confirm(address);
    const first = mount();
    await flush();
    if (snapshot) {
      const titles = f.view().filter(n => n.type === "li" && Array.isArray(n.props.children))
        .map(n => n.props.children.join("")).filter(text => text === "1 × Tray");
      assert.equal(titles.length, 2);
    }
    assert.deepEqual(choices(), ["aflat1", "bflat1"]);
    first.forEach(pickup);
    assert.deepEqual(choices(), ["apickup1", "bpickup1"]);
    assert.equal(proceed().disabled, false);
    const payment = proceed().onClick();
    await flush();
    if (snapshot) {
      assert.deepEqual(f.requests, [["cs_a"]]);
      assert.equal(reads, 1);
      assert.equal(proceed().disabled, true);
      const requests = globalThis.fetch.mock.calls.map(({ arguments: [url, init] }) => ({ url, ...init }));
      f.pending.resolve(await rollbackReply({ id: "cs_a", requests }, paid
        ? { status: "complete", payment_status: "paid" }
        : { status: "open", payment_status: "unpaid" }));
    } else if (second) {
      assert.deepEqual(f.requests, [["cs_a"]]);
      const reason = scenario === "cancel" ? "expire_failed" : "not_restorable";
      f.pending.resolve(response({ results: [scenario === "second maker"
        ? { sessionId: "cs_a", status: "restored" } : { sessionId: "cs_a", status: "failed", reason }] }));
    }
    await payment;
    await flush();
    first.forEach(picker => picker.unmount());
    const expected = second ? ["apickup1", "bpickup1"] : ["apickup1"];
    assert.deepEqual(posts, expected);
    if (paid) {
      const receipt = "/checkout/success?session_id=cs_a&session_ids=cs_a";
      // The address-to-shipping navigation arrives after the rollback found a payment.
      f.changeStep("shipping");
      f.view();
      await flush();
      assert.deepEqual(f.paths, ["/cart?step=shipping", receipt]);
      assert.equal(f.panel(), undefined);
      assert.equal(f.button("Continue to address"), undefined);
      assert.ok(f.view().some(n => n.props?.href === receipt && n.props.replace));
      assert.match(f.view().find(n => n.props?.role === "status").props.children, /before paying again/i);
      assert.deepEqual(f.requests, [["cs_a"]]);
      assert.equal(reads, 1);
      assert.deepEqual(posts, expected);
      return;
    }
    if (snapshot) {
      assert.equal(reads, 2);
      assert.deepEqual(f.requests, [["cs_a"]]);
      assert.equal(f.panel(), undefined);
      assert.equal(f.paths.at(-1), "/cart");
    }
    const alert = () => f.view().filter(n => n.props.role === "alert").map(cartAlertText)[0];
    assert.ok(alert().includes(message));
    if (commission) {
      assert.equal(f.button("Continue to address").disabled, true);
      assert.deepEqual(quotes, { a: 1, b: 1 });
      return;
    }
    if (priceChange) {
      assert.equal(f.button("Continue to address").disabled, true);
      await f.button("Accept updated prices").onClick();
      await flush();
      assert.equal(accepted, true);
    }
    if (scenario === "cancel") {
      assert.equal(f.button("Continue to address"), undefined);
      f.button("Cancel checkout").onClick();
      await flush();
    }
    assert.equal(f.button("Continue to address").disabled, false);
    f.button("Continue to address").onClick();
    const next = scenario === "different ZIP" ? { ...address, postalCode: "78702" } : address;
    confirm(next);
    const [a, b] = mount();
    await flush();
    assert.deepEqual(reviewed, [
      ["a", "78701"], ["b", "78701"],
      [second || priceChange ? "a" : "new-a", next.postalCode], [second && !snapshot ? "new-b" : "b", next.postalCode],
    ]);
    if (scenario === "different ZIP" || scenario === "cancel") {
      assert.deepEqual(choices(), ["aflat2", "bflat2"]);
    } else {
      assert.deepEqual(choices(), [null, null]);
      assert.equal(proceed().disabled, true);
      assert.match(alert(), /choose shipping again/i);
      pickup(b);
      assert.equal(proceed().disabled, true);
      pickup(a);
      assert.deepEqual(choices(), ["apickup2", "bpickup2"]);
    }
    assert.equal(proceed().disabled, false);
    assert.equal(alert(), undefined);
    assert.deepEqual(posts, expected);
  });
}

// Drive the actual modal and selector across the passive resume lookup, which
// unmounts the selector after a refused payment setup.
async function buyNowRateReview(t, pickup) {
  const previous = globalThis.window;
  globalThis.window = new EventTarget();
  const props = {
    isOpen: true, isSignedIn: true, listingId: "listing_123", priceCents: 1900, quantity: 1,
    sellerName: "Shop", sellerId: "seller", listingTitle: "Box", onClose: () => { props.isOpen = false; },
  };
  const router = {};
  const refused = deferred(), lookup = deferred();
  let posted = false, quotes = 0;
  const rate = (objectId, amountCents) => ({
    objectId, amountCents, label: objectId === "pickup" ? "Local pickup" : "Ground", carrier: "maker",
    token: objectId + quotes, currency: "usd", subjectHash: "box", estDays: null, expiresAt: Math.floor(Date.now() / 1000) + 1800,
  });
  const f = fixture(t, "src/components/BuyNowCheckoutModal.tsx", props, async ({ url }) => {
    if (url.startsWith("/api/cart/checkout/single/resume?")) {
      if (posted) await lookup.promise;
      return response({ sessionId: null, clientSecret: null, completedSessionId: null, processingSessionId: null });
    }
    if (url === "/api/shipping/quote") {
      ++quotes;
      const rates = [rate("ground", posted ? 1300 : 500)];
      if (!pickup || !posted) rates.push(rate("pickup", 0));
      return response({ rates });
    }
    assert.equal(url, "/api/cart/checkout/single");
    posted = true;
    return refused.promise;
  }, {
    "next/navigation": { useRouter: () => router },
    "@/lib/money": { formatCurrencyCents: String },
    "./ShippingAddressForm": { default: "address-form" },
    "./ShippingRateSelector": { default: "rates" },
  });
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const get = type => nodes(f.render()).find(node => node.type === type)?.props;
  const proceed = () => nodes(f.render()).find(n => n.props.onClick?.name === "handleProceedToPayment")?.props;
  const choose = () => mountRates(t, () => get("rates"));
  f.render();
  await flush();
  get("address-form").onConfirm(address);
  const initial = choose();
  await flush();
  const options = initial.view().filter(n => n.props.type === "radio");
  assert.equal(get("rates").selectedRate.amountCents, 500);
  if (pickup) options[1].props.onChange();
  assert.equal(get("rates").selectedRate.objectId, pickup ? "pickup" : "ground");
  const creating = proceed().onClick();
  initial.view();
  refused.resolve(response({ code: "SHIPPING_CHANGED", error: "Choose again" }, 400));
  await creating;
  initial.view();
  assert.equal(get("rates"), undefined);
  initial.unmount();
  lookup.resolve();
  await flush();
  assert.equal(f.requests.filter(r => r.url.includes("/resume?")).length, 2);
  assert.equal(f.requests.filter(r => r.url.endsWith("/single")).length, 1);
  return { choose, get, proceed, props, render: f.render };
}

for (const pickup of [true, false]) {
  test(`Buy Now requires an explicit replacement after ${pickup ? "pickup removal" : "a shipping price increase"}`, async t => {
    const f = await buyNowRateReview(t, pickup);
    const next = f.choose();
    await flush();
    assert.equal(f.get("rates").selectedRate, null);
    assert.equal(f.proceed().disabled, true);
    assert.ok(nodes(f.render()).some(n => n.props.role === "alert" && n.props.children === "Choose again"));
    assert.ok(next.view().some(n => n.props.role === "status" && /choose again/i.test(n.props.children)));
    next.view().filter(n => n.props.type === "radio")[pickup ? 0 : 1].props.onChange();
    assert.equal(f.get("rates").selectedRate.objectId, pickup ? "ground" : "pickup");
    assert.equal(f.get("rates").selectedRate.amountCents, pickup ? 1300 : 0);
    assert.equal(f.proceed().disabled, false);
  });
}

test("Buy Now retains the review for the same destination and starts fresh for another", async t => {
  const f = await buyNowRateReview(t, true);
  for (const postalCode of [address.postalCode, "78702"]) {
    nodes(f.render()).find(n => n.props.children === "Change").props.onClick();
    f.get("address-form").onConfirm({ ...address, postalCode });
    const next = f.choose();
    await flush();
    assert.equal(f.proceed().disabled, postalCode === address.postalCode);
    next.unmount();
  }
});

test("closing Buy Now after a shipping refusal releases the review and fetches fresh terms", async t => {
  const f = await buyNowRateReview(t, true);
  f.props.onClose();
  f.render();
  f.props.isOpen = true;
  f.render();
  await flush();
  f.choose();
  await flush();
  assert.equal(f.get("rates").selectedRate.amountCents, 1300);
  assert.equal(f.proceed().disabled, false);
});

// Use the real rollback route's response. Only account lookup, rate limit,
// inventory and provider calls are local substitutes.
async function rollbackReply(f, session, buyerId = "buyer") {
  const actions = [];
  const { POST } = loadWithStubs(source("src/app/api/cart/checkout/rollback/route.ts"), {
    "@/lib/concurrency": rollbackConcurrency,
    "@/lib/checkoutRequest": checkoutRequest,
    "@/lib/checkoutStockReservationRepairState": repair,
    zod: await import("zod"),
    "@/lib/checkoutSessionHandle": handles,
    "@/lib/privateResponse": await import("../src/lib/privateResponse.ts"),
    "@/lib/httpStatus": await import("../src/lib/httpStatus.ts"),
    "@/lib/requestBody": await import("../src/lib/requestBody.ts"),
    "@/lib/requestOriginGuard": await import("../src/lib/requestOriginGuard.ts"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: "signed-in" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/stripe": { stripe: { checkout: { sessions: {
      retrieve: async (id) => ({ id, mode: "payment", ui_mode: "embedded", livemode: false, ...session, metadata: { buyerId, checkoutReservationId: "reservation" } }),
      expire: async (id) => {
        actions.push(["expire", id]);
        return { id, mode: "payment", ui_mode: "embedded", livemode: false, metadata: { buyerId, checkoutReservationId: "reservation" }, status: "expired", payment_status: "unpaid" };
      },
    } } } },
    "@/lib/checkoutStockRestore": { restoreBuyerExpiredCheckoutStockOnce: async (input) => {
      actions.push(["restore", input.sessionId, input.buyerId]);
      return "restored";
    } },
  });
  const { body, method, headers } = f.requests.find((r) => r.url.endsWith("/rollback"));
  const res = await POST(new Request("https://example.invalid/api/cart/checkout/rollback", { body, method, headers }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.deepEqual(actions, session.status === "open" && buyerId === "buyer"
    ? [["expire", f.id], ["restore", f.id, "buyer"]] : []);
  return res;
}

test("closing and reopening during creation retains a paid result for a late reused session", async (t) => {
  const f = await buyNowBack(t, { closeDuringCreation: true });
  await f.answer(await rollbackReply(f, { status: "complete", payment_status: "paid" }));
  assert.deepEqual(f.navigations, ["/checkout/success?session_id=" + f.id]);
  assert.equal(f.requests.filter((r) => r.url.includes("/resume?")).length, 1);
});

test("closing during creation requires confirmation before replacing a late session", async (t) => {
  const f = await buyNowBack(t, { closeDuringCreation: true });
  await f.answer(new Response(null, { status: 503 }));
  assert.equal(f.get("rates"), undefined);
  assert.equal(f.get("payment-panel"), undefined);
  const retry = f.view().find((n) => n.props.children === "Retry cancellation");
  assert.ok(retry);
  retry.props.onClick();
  await f.answer(await rollbackReply(f, { status: "open", payment_status: "unpaid" }));
  assert.equal(f.get("rates").selectedRate, null);
  assert.deepEqual(f.navigations, []);
});

test("Buy Now Back respects a paid rollback result even after the order clears its lock", async (t) => {
  const f = await buyNowBack(t);
  await f.answer(await rollbackReply(f, { status: "complete", payment_status: "paid" }));
  assert.equal(f.get("rates"), undefined);
  assert.deepEqual(f.navigations, ["/checkout/success?session_id=" + f.id]);
  assert.equal(f.notices.length, 0);
  assert.equal(f.requests.filter((r) => r.url.includes("/resume?")).length, 1);
});

test("Buy Now Back keeps complete but unpaid sessions out of shipping and receipts", async (t) => {
  const f = await buyNowBack(t);
  await f.answer(await rollbackReply(f, { status: "complete", payment_status: "unpaid" }));
  assert.equal(f.get("rates"), undefined);
  assert.equal(f.get("payment-panel"), undefined);
  assert.ok(f.view().some((n) => String(n.props.children).includes("payment is still processing")));
  assert.equal(f.navigations.length, 0);
});

test("Buy Now Back returns to fresh shipping only after a confirmed restore", async (t) => {
  const f = await buyNowBack(t);
  await f.answer(await rollbackReply(f, { status: "open", payment_status: "unpaid" }));
  assert.equal(f.get("rates").selectedRate, null);
  assert.equal(f.navigations.length, 0);
  assert.equal(f.notices.length, 0);
});

test("Buy Now Back does not replace an uncertain payment or accept a different session's result", async (t) => {
  const f = await buyNowBack(t);
  f.panel.onComplete();
  assert.equal(f.navigations.length, 0, "a retired form can no longer navigate");
  await f.answer({ ok: false, results: [{ sessionId: "cs_test_other", status: "failed", reason: "already_paid" }] });
  assert.equal(f.navigations.length, 0);
  assert.equal(f.get("rates"), undefined);
  const retry = f.view().find((n) => n.props.children === "Retry cancellation");
  retry.props.onClick();
  retry.props.onClick();
  assert.equal(f.requests.filter((r) => r.url.endsWith("/rollback")).length, 2);
  await f.answer({ ok: true, results: [{ sessionId: f.id, status: "restored" }] });
  assert.equal(f.get("rates").selectedRate, null);
});

test("Buy Now Back remembers payment while closed and checks the receipt only after reopening", async (t) => {
  const f = await buyNowBack(t);
  f.props.onClose();
  f.view();
  await f.answer({ ok: false, results: [{ sessionId: f.id, status: "failed", reason: "already_paid" }] });
  assert.equal(f.navigations.length, 0);
  assert.equal(f.notices.length, 1);
  f.props.isOpen = true;
  f.view();
  await flush();
  f.view();
  assert.deepEqual(f.navigations, ["/checkout/success?session_id=" + f.id]);
});

test("Buy Now Back keeps an ambiguous expiry out of payment until a retry verifies the result", async (t) => {
  const f = await buyNowBack(t);
  await f.answer({ ok: false, results: [{ sessionId: f.id, status: "failed", reason: "expire_failed" }] });
  f.props.onClose();
  f.view();
  f.props.isOpen = true;
  f.view();
  await flush();
  assert.equal(f.get("rates"), undefined);
  assert.equal(f.get("payment-panel"), undefined);
  f.view().find((n) => n.props.children === "Retry cancellation").props.onClick();
  await f.answer({ ok: false, results: [{ sessionId: f.id, status: "failed", reason: "already_paid" }] });
  assert.deepEqual(f.navigations, ["/checkout/success?session_id=" + f.id]);
});

test("Buy Now Back cannot treat a different buyer's session as a paid order", async (t) => {
  const f = await buyNowBack(t);
  await f.answer(await rollbackReply(f, { status: "complete", payment_status: "paid" }, "other"));
  assert.equal(f.navigations.length, 0);
  assert.equal(f.get("rates"), undefined);
  assert.ok(f.view().some((n) => n.props.children === "Retry cancellation"));
});

test("a page hidden during payment retires the form before a stale completion callback", async t => {
  const f = await buyNowBack(t, { pageHide: true });
  f.panel.onComplete();
  assert.deepEqual(f.navigations, []);
  await f.answer(await rollbackReply(f, { status: "complete", payment_status: "paid" }));
  assert.deepEqual(f.navigations, ["/checkout/success?session_id=" + f.id]);
});

for (const [state, laterResume] of Object.entries({
  missing: {},
  processing: { processingSessionId: "cs_test_one" },
  different: { completedSessionId: "cs_test_other" },
  conflict: { completedSessionId: "cs_test_one", processingSessionId: "cs_test_one" },
  newForm: { sessionId: "cs_test_other", clientSecret: "cs_test_other_secret_form" },
  paid: { completedSessionId: "cs_test_one" },
})) {
  test(`processing payment recheck is read-only and tied to the same session: ${state}`, async t => {
    const f = await buyNowBack(t, { laterResume });
    await f.answer(await rollbackReply(f, { status: "complete", payment_status: "unpaid" }));
    f.props.onClose();
    f.view();
    f.props.isOpen = true;
    f.view();
    const check = f.view().find(n => n.props.children === "Check payment status");
    check.props.onClick();
    check.props.onClick();
    f.view();
    await flush();
    f.view();
    assert.equal(f.requests.filter(r => r.method === "POST").length, 2);
    assert.equal(f.requests.filter(r => r.url.includes("/resume?")).length, 2);
    assert.equal(f.get("rates"), undefined);
    assert.equal(f.get("payment-panel"), undefined);
    assert.deepEqual(f.navigations, state === "paid" ? ["/checkout/success?session_id=" + f.id] : []);
    if (state !== "paid") assert.ok(f.view().some(n => n.props.children === "Check payment status"));
  });
}

test("Buy Now preserves hydration but drops the dialog on sign-out, account or listing change", () => {
  let viewer = {};
  const Button = loadWithStubs(source("src/components/BuyNowButton.tsx"), {
    "@clerk/nextjs": { useUser: () => viewer },
    "next/dynamic": { default: () => () => null },
  }).default;
  const props = { signedIn: true, viewerId: "buyer", listingId: "piece" };
  const initial = Button(props);
  assert.equal(initial.props.signedIn, true);
  viewer = { isSignedIn: true, user: { id: "buyer" } };
  assert.equal(Button(props).key, initial.key);
  assert.notEqual(Button({ ...props, listingId: "another" }).key, initial.key);
  viewer = { isSignedIn: false, user: null };
  assert.equal(Button(props).props.signedIn, false);
  assert.notEqual(Button(props).key, initial.key);
  viewer = { isSignedIn: true, user: { id: "other" } };
  assert.equal(Button(props).type, "button");
  assert.match(Button(props).props.children, /Reload/);
  assert.equal(Button(props).props["data-purchase-action"], "buy");
});

test("mobile Buy now never invokes Add to cart if the buy action is missing or replaced", () => {
  const h = hooks();
  const Panel = loadWithStubs(source("src/components/ListingPurchasePanel.tsx"), {
    react: { ...h.react, useMemo: fn => fn() },
    "react/jsx-runtime": jsx,
    "next/navigation": { useSearchParams: () => new URLSearchParams() },
    "@/lib/publicPaths": { publicListingPath: () => "/listing/piece" },
    "@/lib/listingVariantSelection": { isListingVariantSelectionComplete: () => true },
  }).default;
  const view = nodes(h.render(Panel, {
    canBuy: true, newCheckoutEnabled: true, sellerAcceptingNewOrders: true,
    variantGroups: [], listingId: "piece", userId: "buyer", basePriceCents: 5000,
  }));
  const clicked = [];
  const actions = { cart: { click: () => clicked.push("cart") } };
  view.find(n => n.props.onClickCapture).props.ref({
    querySelectorAll: () => Object.values(actions),
    querySelector: selector => actions[selector.match(/data-purchase-action="(\w+)"/)?.[1]],
  });
  const mobile = label => view.find(n => n.type === "button" && n.props.children === label).props.onClick();
  mobile("Buy now");
  assert.deepEqual(clicked, []);
  actions.buy = { click: () => clicked.push("reload") };
  mobile("Buy now");
  mobile("Add to cart");
  assert.deepEqual(clicked, ["reload", "cart"]);
});

test("refresh keeps only current, available options in the controls and both purchase actions", () => {
  const panel = hooks(), selector = hooks();
  const group = (id, ids) => ({
    id, name: id, options: ids.map((label, i) => ({ id: label, label, inStock: true, priceAdjustCents: 100 + i })),
  });
  const Select = loadWithStubs(source("src/components/VariantSelector.tsx"), {
    react: { ...selector.react, useLayoutEffect() {} }, "react/jsx-runtime": jsx,
    "@/lib/money": money,
  }).default;
  const Panel = loadWithStubs(source("src/components/ListingPurchasePanel.tsx"), {
    react: { ...panel.react, useMemo: fn => fn() }, "react/jsx-runtime": jsx,
    "next/navigation": { useSearchParams: () => new URLSearchParams("variant_options=large,missing") },
    "@/lib/publicPaths": { publicListingPath: () => "/listing/piece" },
    "@/lib/listingVariantSelection": options,
    "@/lib/money": money,
    "./VariantSelector": { default: Select },
    "./BuyNowButton": { default: "buy" }, "./AddToCartButton": { default: "cart" },
  }).default;
  const size = group("size", ["large"]);
  const props = { listingId: "piece", userId: "buyer", canBuy: true, newCheckoutEnabled: true,
    sellerAcceptingNewOrders: true, basePriceCents: 5000, variantGroups: [size, group("finish", ["oak"])] };
  const render = () => {
    const tree = nodes(panel.render(Panel, props));
    const select = tree.find(n => n.type === Select);
    const buttons = select ? nodes(selector.render(Select, select.props)) : [];
    return {
      buy: tree.find(n => n.type === "buy").props, cart: tree.find(n => n.type === "cart").props,
      option: id => buttons.find(n => n.props["data-option-id"] === id).props,
    };
  };
  const check = (ids, price, complete) => {
    const { buy, cart } = render();
    for (const action of [buy, cart]) {
      assert.deepEqual(action.selectedVariantOptionIds, ids);
      assert.equal(action.variantSelectionComplete, complete);
      const result = resolveListingVariantSelection(props.variantGroups, action.selectedVariantOptionIds);
      assert.equal(result.ok, complete);
      if (complete) {
        assert.equal(price, props.basePriceCents + result.variantAdjustCents);
        assert.deepEqual(cart.anonymousSnapshot.variantLabels, result.selectedVariantsSnapshot.map(v => v.groupName + ": " + v.optionLabel));
      }
    }
    assert.equal(buy.priceCents, price);
    assert.equal(cart.anonymousSnapshot.priceCents, price);
  };
  render().option("oak").onClick();
  check(["large", "oak"], 5200, true);
  const wood = group("wood", ["rose", "birch"]);
  props.variantGroups = [size, wood];
  check(["large"], 5100, false);
  render().option("rose").onClick();
  check(["large", "rose"], 5200, true);
  render().option("birch").onClick();
  check(["large", "birch"], 5201, true);
  props.variantGroups = [size, { ...wood, options: wood.options.map(o => ({ ...o, inStock: o.id !== "birch" })) }];
  check(["large"], 5100, false);
  assert.equal(render().option("birch")["aria-checked"], false);
  assert.equal(render().option("rose").tabIndex, 0);
  props.variantGroups = [];
  check([], 5000, true);
});

async function inventoryControl(t, liveQuantity) {
  const stock = await import("../src/lib/inventoryStockAttempt.ts");
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const values = new Map();
  const store = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  Object.defineProperty(globalThis, "sessionStorage", { value: store, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else delete globalThis.sessionStorage;
  });
  const key = "grainline-stock:shop:piece";
  const f = fixture(t, "src/components/InventoryQuantityControl.tsx", {
    actorScope: "shop", listing: { id: "piece", stockQuantity: liveQuantity },
  }, async () => { throw new Error("response lost"); }, {
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    "@/lib/inventoryStockAttempt": stock,
    "@/lib/stockMutationState": await import("../src/lib/stockMutationState.ts"),
  });
  const control = () => nodes(f.render());
  return {
    ...f,
    peerSave: () => stock.prepareInventoryStockAttempt(store, key, 11, 13),
    pending: () => stock.readInventoryStockAttempt(store, key),
    button: () => control().find(node => ["Save stock", "Retry save"].includes(node.props.children)).props,
    input: () => control().find(node => node.type === "input").props,
  };
}

test("Save stock cannot silently adopt a different starting quantity from another view", async t => {
  const f = await inventoryControl(t, 10);
  f.render();
  f.input().onChange({ target: { value: "11" } });
  const peer = f.peerSave();
  assert.equal(f.button().children, "Save stock");
  await f.button().onClick();
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.pending(), peer);
  assert.match(nodes(f.render()).find(node => node.props.role === "alert").props.children, /Reload/);
  assert.equal(f.button().disabled, true);
});

test("reload recovers the exact pending stock request even if the live count changed", async t => {
  const f = await inventoryControl(t, 9);
  const peer = f.peerSave();
  f.render();
  assert.equal(f.button().children, "Retry save");
  await f.button().onClick();
  assert.deepEqual(f.requests.map(request => JSON.parse(request.body)), [peer]);
});

function newsletter(t, reply) {
  const f = fixture(t, "src/components/NewsletterSignup.tsx", {}, reply, {
    "@/lib/apiError": loadWithStubs("src/lib/apiError.ts"),
  });
  const input = () => nodes(f.render()).find(node => node.type === "input")?.props;
  const notice = role => nodes(f.render()).find(node => node.props?.role === role)?.props.children;
  input().onChange({ target: { value: "first@example.test" } });
  const submit = () => nodes(f.render()).find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
  return { ...f, input, notice, submit };
}

test("a newsletter reply only confirms the address that was submitted", async t => {
  const pending = deferred();
  const f = newsletter(t, () => pending.promise);
  const sending = f.submit();
  const field = f.input();
  if (!field.disabled) field.onChange({ target: { value: "second@example.test" } });
  const shown = f.input().value;
  pending.resolve(Response.json({ subscribed: true, confirmationRequired: true }));
  await sending;
  assert.deepEqual(JSON.parse(f.requests[0].body), { email: "first@example.test" });
  assert.equal(shown, "first@example.test");
  assert.match(f.notice("status"), /Check your email to confirm your subscription/);
  assert.equal(f.notice("alert"), undefined);
});

test("submitting a newsletter address twice before rerender starts only one request", async t => {
  const pending = deferred();
  const f = newsletter(t, () => pending.promise);
  const submit = nodes(f.render()).find(node => node.type === "form").props.onSubmit;
  const sends = [submit({ preventDefault() {} }), submit({ preventDefault() {} })];
  pending.resolve(Response.json({ subscribed: true, confirmationRequired: true }));
  await Promise.all(sends);
  assert.equal(f.requests.length, 1);
});

test("unconfirmed newsletter responses retain the address without implying a subscription", async t => {
  const replies = [
    () => new Response("<html>Unavailable</html>"),
    () => new Response(null, { status: 204 }),
    () => Response.json({ subscribed: true }),
    () => Response.json({ subscribed: false, confirmationRequired: true }),
    () => Response.json({ subscribed: true, confirmationRequired: "true" }),
    () => Response.json({ subscribed: true, confirmationRequired: true, error: "Conflict" }),
    () => Promise.reject(new Error("unreadable transport")),
  ];
  const f = newsletter(t, () => replies.shift()());
  while (replies.length) {
    await f.submit();
    assert.equal(f.notice("status"), undefined);
    assert.match(f.notice("alert"), /couldn.t confirm/i);
    assert.equal(f.input().value, "first@example.test");
    assert.ok(!f.input().disabled);
  }
  assert.equal(f.requests.length, 7);
});

test("newsletter refusal keeps retry guidance and an explicit resubmit can succeed", async t => {
  const replies = [
    Response.json({ error: "Too many newsletter signup attempts." }, { status: 429, headers: { "Retry-After": "120" } }),
    Response.json({ subscribed: true, confirmationRequired: true }),
  ];
  const f = newsletter(t, () => replies.shift());
  await f.submit();
  assert.match(f.notice("alert"), /Try again in 2 minutes/);
  assert.ok(!f.input().disabled);
  f.input().onChange({ target: { value: "second@example.test" } });
  await f.submit();
  assert.deepEqual(JSON.parse(f.requests[1].body), { email: "second@example.test" });
  assert.match(f.notice("status"), /Check your email to confirm your subscription/);
  assert.equal(f.notice("alert"), undefined);
});

test("an earlier receipt lets the buyer return to review without starting or cancelling a payment", async t => {
  let reads = 0;
  const f = await cartPayment(t, ["a"], [], null, undefined, "buyer", () => {
    reads++;
    return response({ clientSecrets: [], processingSessions: [], completedSessionIds: ["cs_old"], checkoutSource: "history" });
  });
  assert.ok(f.view().some(n => n.props?.href?.startsWith("/checkout/success?")));
  assert.equal(f.button("Continue to address"), undefined);
  f.button("Return to cart").onClick();
  await flush();
  assert.equal(reads, 2);
  assert.equal(f.button("Continue to address").disabled, false);
  assert.equal(f.panel(), undefined);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.paths, ["/cart"]);
});
