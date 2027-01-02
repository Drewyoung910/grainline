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
    // Replay mount effects without replacing refs, as Strict Mode does in development.
    replayEffects() { for (const slot of slots) if (slot && "cleanup" in slot) slot.deps = undefined; },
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

test("shop history offers a fresh first page after removal without losing the draft or audience", async t => {
  const remaining = [...Array.from({ length: 9 }, (_, i) => historyRow(String(i + 1))), historyRow("last")];
  const pages = [firstHistory(), response({ broadcasts: [], total: 10 }), response({ broadcasts: remaining, total: 10 })];
  const f = await shopHistory(t, async () => pages.shift());
  const makers = () => nodes(f.render()).filter(node => node.props?.name === "audience")[1].props;
  f.form("textarea").onChange({ target: { value: "Unsent draft" } });
  makers().onChange();
  assert.ok(f.has("News 0"));
  await f.click("Show older updates");
  assert.equal(f.has("News 0"), false);
  assert.match(f.alerts().join(" "), /past updates may have changed/i);
  assert.equal(f.requests.length, 2);
  await f.click("Retry history");
  assert.deepEqual(f.alerts(), []);
  assert.ok(!f.has("News 0") && f.has("News last") && !f.has("Show older updates"));
  assert.equal(f.form("textarea").value, "Unsent draft");
  assert.equal(makers().checked, true);
  assert.deepEqual(f.requests.map(r => r.url), ["/api/seller/broadcast", "/api/seller/broadcast?page=2", "/api/seller/broadcast"]);
  assert.ok(f.requests.every(r => (r.method ?? "GET") === "GET" && r.headers[renderedAccount.RENDERED_ACCOUNT_HEADER] === "maker"));
});

test("shop history can become empty after removal without claiming an update was never sent", async t => {
  const pages = [firstHistory(), response({ broadcasts: [], total: 0 }), response({ broadcasts: [], total: 0 })];
  const f = await shopHistory(t, async () => pages.shift(), "Paused");
  await f.click("Show older updates");
  await f.click("Retry history");
  assert.equal(f.form("form"), undefined);
  assert.ok(f.has("No past updates to show."));
  assert.ok(!f.has("No updates sent yet.") && !f.has("News 0"));
  assert.equal(f.requests.length, 3);
});

test("shop history rejects a removed row racing the first page count", async t => {
  const pages = [response({ broadcasts: [historyRow("old")], total: 0 }), response({ broadcasts: [], total: 0 })];
  const f = await shopHistory(t, async () => pages.shift());
  assert.equal(f.has("News old"), false);
  await f.click("Retry history");
  assert.ok(f.has("No past updates to show."));
});

test("shop history does not attach shifted rows when a new update moves the page boundary", async t => {
  const shifted = response({ broadcasts: [historyRow("9"), historyRow("last")], total: 12 });
  const pages = [firstHistory(), shifted, response({}, 503), firstHistory(), finalHistory()];
  const f = await shopHistory(t, async () => pages.shift());
  await f.click("Show older updates");
  assert.equal(f.has("News last"), false);
  await f.click("Retry history");
  assert.deepEqual(f.alerts(), ["Past updates could not be loaded."]);
  await f.click("Retry history");
  await f.click("Show older updates");
  assert.ok(f.has("News last") && !f.has("Show older updates"));
  assert.deepEqual(f.alerts(), []);
});

test("shop history restarts on an empty older page even if its count has not caught up", async t => {
  const pages = [firstHistory(), response({ broadcasts: [], total: 11 }), firstHistory()];
  const f = await shopHistory(t, async () => pages.shift());
  await f.click("Show older updates");
  assert.ok(!f.has("Show older updates") && f.has("Retry history"));
  await f.click("Retry history");
  assert.ok(f.has("Show older updates"));
  assert.equal(f.requests.at(-1).url, "/api/seller/broadcast");
});

test("shop history retry after an unreadable first page keeps a draft and only reloads history", async t => {
  const pages = [response({}), response({}, 500), response({ broadcasts: [], total: 0 })];
  const f = await shopHistory(t, async () => pages.shift());
  f.form("textarea").onChange({ target: { value: "Draft during outage" } });
  assert.equal(f.has("No past updates to show."), false);
  await f.click("Retry history");
  await f.click("Retry history");
  assert.ok(f.has("No past updates to show."));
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
    viewerId: "buyer", isSignedIn: true, initialAddress,
    onConfirm: (value) => confirmations.push(value), onBack: () => { back += 1; },
  }, request, { "@/lib/renderedAccountPrecondition": renderedAccount, "@/lib/usStates": states, "@/lib/checkoutAddress": checkoutAddress, "@/lib/checkoutRequest": checkoutRequest });
  f.render();
  const saveBox = () => nodes(f.render()).find((node) => node.props?.type === "checkbox").props;
  return { ...f, confirmations, backCount: () => back,
    saveBox, optIn: () => saveBox().onChange({ target: { checked: true } }),
    submit: () => nodes(f.render()).find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }) };
}

const addressAction = (f, label) => nodes(f.render()).find(node => node.type === "button" && node.props.children === label)?.props;
const addressField = (f, key) => nodes(f.render()).find(node => node.props?.id === "sa-" + key)?.props;

test("repeating the address choice in the same spot cannot undo the one-time choice", async t => {
  const f = shipping(t, async () => response({ ...address, accountConfirmed: true }), null);
  await flush();
  const clear = "Clear fields for a one-time address";
  const replace = "Replace with saved address";
  const buttons = () => nodes(f.render()).filter(n => n.type === "button");
  assert.equal(addressAction(f, clear)?.disabled, false);
  assert.equal(addressAction(f, replace)?.disabled, true);
  const slot = buttons().findIndex(n => n.props.children === clear);
  assert.ok(slot >= 0);
  const press = async () => {
    const button = buttons()[slot];
    if (button && !button.props.disabled) await button.props.onClick();
    await flush();
  };
  await press();
  assert.equal(addressAction(f, clear)?.disabled, true);
  assert.equal(addressAction(f, replace)?.disabled, false);
  await press();
  assert.equal(f.requests.length, 1);
  assert.equal(addressField(f, "line1").value, "");
  assert.equal(f.saveBox().checked, false);
  const restore = addressAction(f, replace);
  assert.ok(restore && !restore.disabled);
  await restore.onClick();
  assert.equal(f.requests.length, 2);
  assert.equal(addressAction(f, clear)?.disabled, false);
  assert.equal(addressAction(f, replace)?.disabled, true);
  assert.equal(addressField(f, "line1").value, address.line1);
  assert.equal(f.saveBox().checked, false);
  assert.deepEqual(f.confirmations, []);
});

test("one-time address clears all saved fields and never writes by default", async t => {
  const f = shipping(t, async () => response({ ...address, accountConfirmed: true, line2: "Unit 2", phone: "5125550199" }), null);
  await flush();
  assert.equal(f.saveBox().checked, true);
  const clear = addressAction(f, "Clear fields for a one-time address");
  assert.equal(clear?.type, "button");
  clear.onClick();
  assert.equal(f.saveBox().checked, false);
  const once = { ...address, name: "Another recipient", line1: "One-time street" };
  for (const [key, value] of Object.entries(once)) {
    const input = addressField(f, key === "postalCode" ? "zip" : key);
    assert.equal(input.value, "");
    input.onChange({ target: { value } });
  }
  await f.submit();
  assert.deepEqual(f.confirmations, [once]);
  assert.deepEqual(f.requests.map(r => r.method ?? "GET"), ["GET"]);
});

test("Change replaces a draft with a verified saved address only on explicit selection and review", async t => {
  const pending = deferred();
  const f = shipping(t, () => pending.promise, { ...address, line2: "Draft unit", phone: "5125550199" });
  const select = addressAction(f, "Replace with saved address");
  assert.equal(f.requests.length, 0);
  assert.equal(select?.type, "button");
  const submit = nodes(f.render()).find(node => node.type === "form").props.onSubmit;
  select.onClick();
  select.onClick();
  await submit({ preventDefault() {} });
  assert.deepEqual(f.confirmations, []);
  assert.equal(f.requests.length, 1);
  const req = f.requests[0];
  assert.equal(new Headers(req.headers).get(renderedAccount.RENDERED_ACCOUNT_HEADER), "buyer");
  assert.equal(req.url, "/api/account/shipping-address");
  assert.equal(req.cache, "no-store");
  assert.equal(req.redirect, "error");
  assert.equal(req.body, undefined);
  const saved = { ...address, line1: "Recently saved street", line2: null, phone: null };
  pending.resolve(response({ ...saved, accountConfirmed: true }));
  await flush();
  assert.equal(f.saveBox().checked, false);
  assert.deepEqual(f.confirmations, []);
  await f.submit();
  assert.deepEqual(f.confirmations, [{ ...address, line1: saved.line1 }]);
  assert.deepEqual(f.requests.map(r => r.method ?? "GET"), ["GET"]);
});

test("Change discards a late saved address when the original checkout unmounts", async t => {
  const pending = deferred();
  const f = shipping(t, () => pending.promise);
  const select = addressAction(f, "Replace with saved address");
  assert.ok(select);
  const active = select.onClick();
  f.unmount();
  const writesBefore = f.writes.length;
  assert.equal(f.requests[0].signal.aborted, true);
  pending.resolve(response({ ...address, accountConfirmed: true, line1: "Previous account" }));
  await active;
  assert.equal(f.writes.length, writesBefore);
  assert.deepEqual(f.confirmations, []);
});

test("Change conceals the draft when a saved address comes from a switched or unconfirmed account", async t => {
  const replies = [response({}, 409), response({ accountConfirmed: true }), response({ ...address, line1: "Legacy" })];
  const f = shipping(t, () => replies.shift());
  for (let i = 0; i < 2; i++) {
    const select = addressAction(f, "Replace with saved address");
    assert.ok(select);
    select.onClick();
    await flush();
    assert.equal(addressField(f, "name"), undefined);
    assert.deepEqual(f.confirmations, []);
    if (i === 0) {
      await addressAction(f, "Check account again").onClick();
      assert.equal(addressField(f, "line1").value, address.line1);
    }
  }
});

for (const outcome of ["empty", "incomplete", "failed"]) {
  test("Change keeps one-time entries when the saved address is " + outcome, async t => {
    const empty = Object.fromEntries(Object.keys(address).map(key => [key, null]));
    const result = outcome === "empty" ? empty : { ...address, line1: "Stale", city: null };
    const f = shipping(t, async () => response({ ...result, accountConfirmed: true }, outcome === "failed" ? 503 : 200));
    const select = addressAction(f, "Replace with saved address");
    assert.ok(select);
    select.onClick();
    await flush();
    assert.equal(f.saveBox().checked, false);
    assert.ok(nodes(f.render()).some(n => n.props?.role === "status"));
    await f.submit();
    assert.deepEqual(f.confirmations, [address]);
    assert.deepEqual(f.requests.map(r => r.method ?? "GET"), ["GET"]);
  });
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

for (const status of [401, 403, 409]) {
  for (const phase of ["load", "retry", "save"]) {
    test("address " + phase + " pauses after an account response of " + status, async t => {
      let calls = 0;
      const f = shipping(t, async () => {
        calls++;
        return response({}, phase === "retry" && calls === 1 ? 503 : status);
      }, phase === "save" ? address : null);
      await flush();
      if (phase === "retry") {
        nodes(f.render()).find(n => n.props?.children === "Try again").props.onClick();
        await flush();
      }
      if (phase === "save") { f.optIn(); await f.submit(); }
      const view = nodes(f.render());
      const message = view.find(n => n.props?.role === "alert")?.props.children;
      assert.match(message, status === 401 ? /sign in/i : /reload/i);
      assert.equal(view.some(n => n.type === "input" || n.props?.type === "submit"), false);
      view.find(n => n.props?.onClick && String(n.props.children).includes("Back")).props.onClick();
      assert.equal(f.backCount(), 1);
      assert.equal(calls, phase === "retry" ? 2 : 1);
      assert.deepEqual(f.confirmations, []);
    });
  }
}

for (const status of [401, 403, 409]) {
  test("account recheck keeps checkout edits private until the original viewer returns after " + status, async t => {
    const pending = deferred();
    const replies = [response({}, status), response({}, 409), response({}, 503),
      response({ ...address }), pending.promise, response({ ok: true })];
    const f = shipping(t, async () => replies.shift());
    const view = () => nodes(f.render());
    const field = key => view().find(n => n.props?.id === "sa-" + key)?.props;
    const retry = () => view().find(n => n.props?.children === "Check account again")?.props;
    const draft = "A different street";
    field("line1").onChange({ target: { value: draft } });
    f.optIn();
    await f.submit();
    assert.equal(field("line1"), undefined);
    const signIn = view().find(n => n.props?.href === "/sign-in");
    if (status === 401) {
      assert.equal(signIn?.props.target, "_blank");
      assert.match(signIn.props.rel, /noopener/);
    } else assert.equal(signIn, undefined);
    assert.ok(retry(), "account refusal must not force the buyer to discard a draft");
    for (let i = 0; i < 3; i++) {
      await retry().onClick();
      await flush();
      assert.equal(field("line1"), undefined);
      assert.equal(f.confirmations.length, 0);
    }
    const button = retry();
    const checking = button.onClick();
    await button.onClick();
    assert.equal(f.requests.length, 5);
    assert.equal(field("line1"), undefined);
    pending.resolve(response({ ...address, accountConfirmed: true }));
    await checking;
    await flush();
    assert.equal(field("line1").value, draft);
    assert.equal(f.confirmations.length, 0);
    assert.equal(f.saveBox().checked, false, "never resume a failed save automatically");
    for (const req of f.requests.slice(1)) {
      assert.equal(req.url, "/api/account/shipping-address");
      assert.equal(new Headers(req.headers).get(renderedAccount.RENDERED_ACCOUNT_HEADER), "buyer");
      assert.equal(req.method ?? "GET", "GET");
      assert.equal(req.body, undefined);
      assert.equal(req.cache, "no-store");
      assert.equal(req.redirect, "error");
    }
    f.optIn();
    await f.submit();
    assert.equal(f.requests.length, 6);
    assert.equal(f.confirmations[0].line1, draft);
    assert.equal(JSON.parse(f.requests.at(-1).body).line1, draft);
  });
}

test("a buyer who lost sign-in before editing gets a sign-in link without a draft recovery action", async t => {
  const f = shipping(t, async () => response({}, 401), null);
  await flush();
  const view = nodes(f.render());
  assert.ok(view.some(n => n.props?.href === "/sign-in"));
  assert.ok(!view.some(n => n.props?.children === "Check account again"));
  assert.equal(f.requests.length, 1);
});

test("an unmounted form cannot advance after checking an edited address", async t => {
  const pending = deferred();
  const f = shipping(t, async req => req.method === "PUT" ? response({}, 409) : pending.promise);
  f.optIn();
  await f.submit();
  const button = nodes(f.render()).find(n => n.props?.children === "Check account again");
  assert.ok(button);
  const checking = button.props.onClick();
  f.unmount();
  pending.resolve(response({ ...address, accountConfirmed: true }));
  await checking;
  assert.deepEqual(f.confirmations, []);
  assert.equal(f.requests.length, 2);
});

test("a failed saved-address read leaves saving off until a successful retry", async (t) => {
  let attempts = 0;
  const f = shipping(t, async req => req.method === "PUT"
    ? response({ ok: true }) : response({ ...address, accountConfirmed: true }, ++attempts === 1 ? 503 : 200), null);
  await flush();
  assert.equal(f.saveBox().checked, false);
  nodes(f.render()).find((node) => node.props?.children === "Try again").props.onClick();
  await flush();
  assert.equal(f.saveBox().checked, true);
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
  assert.deepEqual(f.requests.map(r => r.method ?? "GET"), ["GET", "GET", "PUT"]);
  for (const req of f.requests) {
    assert.equal(new Headers(req.headers).get(renderedAccount.RENDERED_ACCOUNT_HEADER), "buyer");
    assert.equal(req.url, "/api/account/shipping-address");
    assert.equal(req.redirect, "error");
  }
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
  const f = await afterFailedAddressLoad(t, () => response({ ...address, accountConfirmed: true }));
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
  const f = await afterFailedAddressLoad(t, req => req.method === "PUT" ? pending.promise : response({ ...address, accountConfirmed: true }));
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
  const f = await afterFailedAddressLoad(t, () => response({ ...empty, accountConfirmed: true }));
  f.fill({ line2: "Apt 4B" });
  await f.submit();
  f.retry().onClick();
  await flush();
  assert.equal(f.field("line2").value, "Apt 4B");
  assert.equal(f.saveBox().checked, false);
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

async function cartPayment(t, sellers = ["a", "b"], completedSessionIds = [], shippingRequest = null, cartRows = items => items, viewerId = "buyer", resumeResponse = null, channel = null, saved = null) {
  const previous = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = new EventTarget();
  globalThis.document = { querySelector: () => null };
  if (channel) {
    globalThis.window.BroadcastChannel = t.mock.method(globalThis, "BroadcastChannel", function () {
      return channel.connect?.() ?? channel;
    });
  }
  let h = hooks();
  const pending = deferred(), requests = [], paths = [], toasts = [];
  const recounts = [];
  const notices = { toast: (...args) => toasts.push(args), dismiss() {} };
  const guest = viewerId === null;
  const browserCart = await import("../src/lib/anonymousCart.ts");
  if (saved) globalThis.window.localStorage = {
    getItem: key => key === browserCart.ANONYMOUS_CART_KEY ? saved.raw : null,
    setItem: (_, value) => { saved.raw = value; },
    removeItem: () => { saved.raw = null; },
  };
  if (guest && !saved) globalThis.window.localStorage = {
    getItem: key => key === browserCart.ANONYMOUS_CART_KEY ? JSON.stringify(cartRows([])) : null,
  };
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
  const fetchMock = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (guest) {
      requests.push([init.method ?? "GET", url]);
      return response({}, 401);
    }
    if (url === "/api/cart") {
      if (saved?.wait) await saved.wait;
      return response({ items: cartRows(items) });
    }
    if (shippingRequest) {
      if (url === "/api/cart/checkout/resume?open=1") return resumeResponse?.() ?? response({ clientSecrets: [], processingSessions: [], completedSessionIds: [] });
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
  let query = guest ? "" : shippingRequest ? "step=address" : "step=payment";
  const router = { replace: path => paths.push(path), push: path => paths.push(path) };
  const cartHooks = { ...h.react, useLayoutEffect: h.react.useEffect, useReducer: () => [0, () => {}] };
  const Wrapper = loadWithStubs(source("src/app/cart/page.tsx"), {
    react: cartHooks,
    "react/jsx-runtime": jsx, "react-dom": { flushSync: fn => fn() },
    "next/dynamic": { default: () => "payment-panel" },
    "next/navigation": { useRouter: () => router, useSearchParams: () => new URLSearchParams(query) },
    "@clerk/nextjs": { useUser: () => ({ isLoaded: true, user: guest ? null : { id: viewerId } }) },
    "@/components/Toast": { useToast: () => notices },
    "@/lib/cartEvents": channel?.events ?? { notifyCartUpdated: () => recounts.push(true) },
    "@/components/ShippingRateSelector": { default: "rate-picker" },
    "@/components/ShippingAddressForm": { default: "address-form" },
    "@/lib/anonymousCart": guest || saved ? browserCart : { readAnonymousCartItems: () => [] },
    "@/lib/anonymousCartMerge": await import("../src/lib/anonymousCartMerge.ts"),
    "@/lib/internalReturnUrl": internalReturnUrl,
    "@/lib/cartSessionStorage": await import("../src/lib/cartSessionStorage.ts"),
    "@/lib/useQuantitySteps": guest
      ? loadWithStubs(source("src/lib/useQuantitySteps.ts"), { react: h.react })
      : { useQuantitySteps: () => ({ drafts: new Map() }) },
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
  if (!guest && !shippingRequest && !resumeResponse) assert.equal(panel().sellerName, sellers[0]);
  paths.length = 0;
  const remount = (step = "", nextViewer = viewerId, replay = false) => {
    h = hooks();
    viewerId = nextViewer;
    Object.assign(cartHooks, h.react, { useLayoutEffect: h.react.useEffect });
    query = step ? "step=" + step : "";
    view();
    if (replay) { h.replayEffects(); view(); }
  };
  return { view, button, panel, paths, requests, pending, fetchMock, toasts, recounts, remount, writes: h.writes, unmount: () => h.unmount(), changeStep: step => { query = step ? "step=" + step : ""; } };
}

for (const held of [false, true]) {
  test("single item stock copy follows availability, held = " + held, async t => {
    const cases = [
      { name: "empty", stockExceeded: true, listing: { maxQuantity: 0 } },
      { name: "last", listing: { processingLabel: "Ready within 1 day" } },
      { name: "gone", listing: { status: "SOLD_OUT" } },
      { name: "paused", listing: { sellerVacationMode: true } },
      { name: "unavailable", listing: { sellerUnavailable: true } },
      { name: "finish", variantUnavailable: true },
      { name: "custom", listing: { listingType: "MADE_TO_ORDER" } },
      { name: "shared", sharedStock: { available: 2, inCart: 2 } },
    ];
    const f = await cartPayment(t, ["a"], [], () => assert.fail("no quote expected"),
      ([item]) => cases.map(({ name, listing, ...flags }) => ({
        ...item, ...flags, id: name,
        listing: { ...item.listing, id: name, title: name, maxQuantity: 1, listingType: "IN_STOCK", status: "ACTIVE", ...listing },
      })), "buyer", held ? () => response({
        clientSecrets: [{ sellerId: "a", sessionId: "cs_a", sellerName: "a", secret: "cs_a_secret_mock" }],
        processingSessions: [], completedSessionIds: [],
      }) : null);
    f.view().find(n => n.type === "address-form")?.props.onBack();
    const rows = f.view().filter(n => n.type === "li" && n.props.className?.includes("cart-row")).map(cartAlertText);
    assert.equal(rows.length, cases.length);
    assert.ok(rows[0].includes(held ? "Held for you in your checkout" : "None available right now"));
    assert.equal(rows[1].includes("Ready within 1 day"), !held);
    assert.doesNotMatch(rows[1], /Maker preparation/);
    assert.match(rows[6], /Made to order/);
    rows.forEach((row, i) => {
      assert.equal(row.includes("only one available"), !held && cases[i].name === "last", row);
    });
  });
}

test("a failed cross-tab refresh keeps cart rows without stale stock or preparation details", async t => {
  const channel = { close() {} };
  let days = 2;
  const f = await cartPayment(t, ["a"], [], () => assert.fail("no checkout expected"),
    ([line]) => [
      { ...line, listing: { ...line.listing, status: "ACTIVE", listingType: "IN_STOCK", maxQuantity: 1,
        processingLabel: `Ready within ${days} days` } },
      { ...line, id: "other", stockExceeded: true, listing: { ...line.listing, id: "other",
        status: "ACTIVE", listingType: "IN_STOCK", maxQuantity: 0 } },
    ], "buyer", null, channel);
  f.view().find(n => n.type === "address-form").props.onBack();
  const text = () => f.view().map(cartAlertText).join(" ");
  const refresh = async () => {
    channel.onmessage({ data: { type: "cart:updated" } });
    f.view();
    await flush();
    return text();
  };
  assert.match(text(), /Ready within 2 days.*only one available/);
  f.fetchMock.mock.mockImplementationOnce(async url => {
    assert.equal(url, "/api/cart");
    return response({ error: "Cart refresh failed" }, 503);
  });
  const failed = await refresh();
  assert.match(failed, /Cart refresh failed/);
  assert.match(failed, /Tray/);
  assert.doesNotMatch(failed, /Maker preparation|Ready (?:within|in) |only one available|None available right now|exceed current stock/);

  assert.equal(f.button("Continue to address").disabled, true);
  assert.equal(f.button("Try again")?.disabled, false);
  days = 4;
  f.button("Try again").onClick();
  await flush();
  const fresh = text();
  assert.doesNotMatch(fresh, /Cart refresh failed|Ready within 2 days/);
  assert.match(fresh, /Ready within 4 days.*only one available/);
  assert.match(fresh, /None available right now/);
  assert.equal(f.panel(), undefined);
});

test("a routine cart refresh keeps the last confirmed details until the reply", async t => {
  const channel = { close() {} };
  const gate = deferred();
  const f = await cartPayment(t, ["a"], [], () => assert.fail("no checkout expected"),
    ([row]) => [{ ...row, stockExceeded: true, listing: { ...row.listing,
      status: "ACTIVE", listingType: "IN_STOCK", maxQuantity: 0, processingLabel: "Ready within 3 days" } }],
    "buyer", null, channel);
  f.view().find(n => n.type === "address-form").props.onBack();
  const text = () => cartAlertText(f.view()[0]);
  const before = text();
  assert.match(before, /Ready within 3 days/);
  assert.match(before, /exceed current stock/);
  f.fetchMock.mock.mockImplementationOnce(() => gate.promise);
  channel.onmessage({ data: { type: "cart:updated" } });
  await flush();
  assert.equal(text(), before);
  assert.equal(f.button("Continue to address").disabled, true);
  gate.resolve(response({ error: "Try later" }, 503));
  await flush();
  assert.match(text(), /Stock not confirmed/);
  assert.doesNotMatch(text(), /Ready within|exceed current stock/);
});

test("signed-out cart shows saved quantities without claiming current stock", async t => {
  const line = (listingId, maxQuantity, quantity = 1, extra = {}, option) => ({
    listingId, quantity, selectedVariantOptionIds: option ? [option] : [],
    snapshot: { sellerId: "maker", sellerName: "Turner", title: listingId, priceCents: 1800,
      listingType: "IN_STOCK", maxQuantity, ...extra },
  });
  const saved = [
    line("Bowl", 1), line("Spoon", 1, 1, { listingType: "MADE_TO_ORDER" }),
    line("Vase", 3, 2), line("Tray", 0), line("Plate", 1, 2),
    line("Desk", 1, 1, {}, "oak"), line("Desk", 1, 1, {}, "maple"),
  ];
  const f = await cartPayment(t, [], [], null, () => saved, null);
  const view = f.view();
  const rows = view.filter(n => n.type === "li" && n.props.className?.includes("cart-row")).map(cartAlertText);
  assert.equal(rows.length, saved.length);
  assert.match(rows[0], /Qty 1/);
  assert.match(rows[1], /Qty 1 · Made to order/);
  const picker = title => view.find(n => n.props?.["aria-label"] === "Change quantity of " + title);
  assert.equal(picker("Bowl"), undefined);
  assert.equal(picker("Vase").props.value, 2);
  assert.deepEqual(nodes(picker("Vase")).filter(n => n.type === "option").map(n => n.props.value), [1, 2, 3]);
  assert.equal(picker("Plate").props.value, 2);
  assert.equal(view.find(n => n.props?.children === "Sign in to check out")?.props.href, "/sign-in?redirect_url=%2Fcart");
  assert.deepEqual(f.requests.sort(), [["GET", "/api/cart"], ["GET", "/api/cart/checkout/resume?open=1"]]);
  assert.equal(f.panel(), undefined);
  const text = cartAlertText(view[0]);
  assert.doesNotMatch(text, /only one available|currently available|available right now|available across|over stock|exceed current stock/i);
  assert.doesNotMatch(text, /saved (quantity )?limit|over saved|limits saved on this device|you can order up to|Change to 0/i);
  assert.match(rows[3], /may be out of stock/);
  assert.match(rows[4], /fewer than 2 available.*Change to 1/);
  for (const row of rows.slice(5)) assert.match(row, /Try 1 across all options .*2 in your cart/);
  assert.match(text, /Sign in to check availability/);
});

test("a guest can lower one line to the suggested quantity without changing the rest of the cart", async t => {
  const title = "Walnut Cutting Board";
  const board = {
    listingId: "board", quantity: 3, addedAt: 1, selectedVariantOptionIds: ["oak"],
    snapshot: { sellerId: "maker", sellerName: "Turner", title, priceCents: 1800, maxQuantity: 2 },
  };
  const other = { ...board, listingId: "spoon", quantity: 1, snapshot: { ...board.snapshot, title: "Spoon" } };
  const saved = { raw: JSON.stringify([board, other]) };
  const before = saved.raw;
  const f = await cartPayment(t, [], [], null, undefined, null, null, null, saved);
  const picker = () => f.view().find(n => n.props?.["aria-label"] === "Change quantity of " + title);
  const action = () => f.view().find(n => n.type === "button" && cartAlertText(n) === "Change to 2");
  assert.equal(picker().props.value, 3);
  assert.match(cartAlertText(f.view()[0]), /Sign in to check availability for Walnut Cutting Board/);
  const opts = nodes(picker()).filter(n => n.type === "option");
  assert.deepEqual(opts.filter(n => !n.props.disabled).map(n => n.props.value), [1, 2]);
  assert.ok(opts.some(n => n.props.value === 3 && n.props.hidden && n.props.disabled));
  assert.equal(saved.raw, before);
  const button = action().props;
  assert.equal(button.type, "button");
  assert.match(button["aria-label"], /Change to 2.*Walnut Cutting Board/);
  const focus = [];
  button.onClick({ detail: 0, currentTarget: { closest: selector => {
    assert.equal(selector, "li");
    return { focus: opts => focus.push(opts) };
  } } });
  assert.deepEqual(focus, [{ preventScroll: true }]);
  await flush();
  assert.equal(picker().props.value, 2);
  assert.equal(action(), undefined);
  assert.deepEqual(JSON.parse(saved.raw).map(i => [i.listingId, i.quantity, i.selectedVariantOptionIds]), [
    ["board", 2, ["oak"]], ["spoon", 1, ["oak"]],
  ]);
  assert.deepEqual(f.requests.map(([method]) => method), ["GET", "GET"]);
});

test("a stale guest suggestion cannot overwrite another tab's quantity", async t => {
  const line = { listingId: "bowl", quantity: 5, selectedVariantOptionIds: [],
    snapshot: { sellerId: "maker", sellerName: "Turner", title: "Bowl", priceCents: 1800, maxQuantity: 2 } };
  const saved = { raw: JSON.stringify([line]) };
  const f = await cartPayment(t, [], [], null, undefined, null, null, null, saved);
  const button = f.view().find(n => n.type === "button" && cartAlertText(n) === "Change to 2");
  assert.ok(button);
  const newer = JSON.stringify([{ ...line, quantity: 1 }]);
  saved.raw = newer;
  button.props.onClick({ detail: 1 });
  await flush();
  assert.equal(saved.raw, newer);
  assert.match(cartAlertText(f.view()[0]), /Your cart changed.*try again/);
  assert.deepEqual(f.requests.map(([method]) => method), ["GET", "GET"]);
});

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

test("returning to shipping rereads the cart after this buyer's hold is released", async t => {
  // The cart was first read while the buyer's own checkout held the last piece.
  let held = true;
  const f = await cartPayment(t, ["a"], [], null, rows => rows.map(row => ({ ...row, stockExceeded: held })));
  const closing = f.button("Back to shipping").onClick();
  held = false;
  f.pending.resolve(response({ results: [{ sessionId: "cs_a", status: "restored" }] }));
  await closing;
  await flush();
  f.view().find(n => n.type === "rate-picker").props.onSelect({ objectId: "pickup", token: "pickup", amountCents: 0 });
  const proceed = f.view().find(n => n.props.onClick?.name === "handleProceedToPayment");
  assert.ok(!proceed.props.disabled);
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

for (const sellers of [[], ["a"], ["a", "b"]]) {
  test("an unavailable payment link offers order history, cart lines left = " + sellers.length, async t => {
    const f = await cartPayment(t, sellers, [], null, undefined, "buyer", () => response({
      clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
    }));
    const alert = f.view().find(n => n.props?.role === "alert");
    assert.ok(alert);
    assert.ok(alert.props.children.some(child => typeof child === "string" &&
      child.includes("Check your orders before paying again.")));
    const links = nodes(alert).filter(n => n.props?.href);
    assert.deepEqual(links.map(n => [n.props.href, n.props.prefetch, n.props.children]),
      [["/account/orders", false, "View orders"]]);
    assert.equal(f.panel(), undefined);
    assert.equal(f.button("Continue to address").disabled, sellers.length === 0);
    assert.deepEqual(f.requests, []);
    assert.deepEqual(globalThis.fetch.mock.calls.map(call => call.arguments[0]).sort(),
      ["/api/cart", "/api/cart/checkout/resume"]);
  });
}

test("an unavailable payment reminder survives another tab adding a piece until a new checkout", async t => {
  const channel = { close() {} };
  let added = false;
  const f = await cartPayment(t, ["a"], [], null, ([line]) => added
    ? [line, { ...line, id: "b", listing: { ...line.listing, id: "b", title: "Bowl" } }]
    : [line], "buyer", () => response({
      clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
    }), channel);
  f.changeStep("");
  const reminder = () => f.view().find(n => n.props?.role === "alert" &&
    cartAlertText(n).includes("Check your orders before paying again."));
  assert.ok(reminder());
  added = true;
  channel.onmessage({ data: { type: "cart:updated" } });
  await flush();
  assert.equal(f.view().filter(n => n.type === "li" && n.props.className?.includes("cart-row")).length, 2);
  const alert = reminder();
  assert.ok(alert, "a cart refresh cannot resolve a prior payment");
  assert.deepEqual(nodes(alert).filter(n => n.props?.href).map(n => [n.props.href, n.props.prefetch, n.props.children]),
    [["/account/orders", false, "View orders"]]);
  assert.deepEqual(f.fetchMock.mock.calls.map(({ arguments: [url, init] }) => [init?.method ?? "GET", url]).sort(),
    [["GET", "/api/cart"], ["GET", "/api/cart"], ["GET", "/api/cart/checkout/resume"]]);
  assert.equal(f.panel(), undefined);
  assert.deepEqual(f.paths, []);

  f.button("Continue to address").onClick();
  f.view().find(n => n.type === "address-form").props.onConfirm(address);
  f.view().find(n => n.type === "rate-picker").props.onSelect({ objectId: "pickup", token: "pickup", amountCents: 0 });
  await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
  assert.ok(f.panel());
  assert.equal(reminder(), undefined);
  assert.deepEqual(f.fetchMock.mock.calls.slice(3).map(call => call.arguments[0]), ["/api/cart/checkout-seller"]);
});

for (const cartFirst of [true, false]) {
  test("saved-item choices and the order reminder coexist, cart first = " + cartFirst, async t => {
    const gate = deferred();
    const channel = { close() {} };
    const saved = {
      wait: cartFirst ? null : gate.promise,
      raw: JSON.stringify([{ listingId: "oak", quantity: 2, selectedVariantOptionIds: [], addedAt: 8, restorePending: true,
        snapshot: { title: "Oak", sellerId: "shop", sellerName: "Maker", priceCents: 800 } }]),
    };
    const absent = response({ clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null });
    let stock = 1;
    const f = await cartPayment(t, ["a"], [], null,
      ([line]) => [{ ...line, stockExceeded: !stock, listing: { ...line.listing, maxQuantity: stock, status: "ACTIVE", listingType: "IN_STOCK" } }],
      "buyer", () => cartFirst ? gate.promise : absent, channel, saved);
    gate.resolve(absent);
    await flush();
    f.changeStep("");
    const orders = () => f.view().filter(n => n.props?.href === "/account/orders")
      .map(n => [n.props.children, n.props.prefetch]);
    const both = () => {
      assert.deepEqual(orders(), [["View orders", false]], "order history remains available");
      assert.match(cartAlertText(f.view()[0]), /Check your orders before paying again/);
      assert.equal(f.button("Restore saved items")?.disabled, false, "restore remains available");
      assert.equal(f.button("Discard saved items")?.disabled, false);
    };
    both();
    stock = 0;
    const refresh = deferred();
    saved.wait = refresh.promise;
    channel.onmessage({ data: { type: "cart:updated" } });
    await flush();
    const original = saved.raw;
    for (const label of ["Restore saved items", "Discard saved items"]) {
      const control = f.button(label);
      assert.ok(control, label + " remains mounted during a passive refresh");
      assert.equal(control.disabled, false, "the focused control stays focusable");
      assert.equal(control["aria-disabled"], true);
      control.onClick();
    }
    assert.equal(saved.raw, original);
    assert.equal(f.fetchMock.mock.calls.length, 3, "only the passive read starts");
    refresh.resolve();
    await flush();
    both();
    assert.equal(f.button("Discard saved items")["aria-disabled"], undefined);
    assert.equal(f.button("Continue to address").disabled, true);
    assert.doesNotMatch(cartAlertText(f.view()[0]), /only one available/);
    assert.ok(f.fetchMock.mock.calls.every(call => (call.arguments[1]?.method ?? "GET") === "GET"));

    const posts = [];
    f.fetchMock.mock.mockImplementation(async (url, init) => {
      if (url === "/api/cart/add") {
        posts.push(JSON.parse(init.body).restore);
        return response({ ok: true });
      }
      assert.equal(url, "/api/cart");
      return response({ items: posts.map(row => ({ ...row, id: "oak", priceCents: 800,
        listing: { id: "oak", title: "Oak", sellerId: "shop", currency: "usd" } })) });
    });
    f.button(cartFirst ? "Restore saved items" : "Discard saved items").onClick();
    await flush();
    assert.deepEqual(posts, cartFirst ? [{ listingId: "oak", quantity: 2, selectedVariantOptionIds: [] }] : []);
    assert.equal(saved.raw, null);
    assert.equal(f.button("Restore saved items"), undefined);
    assert.equal(f.button("Discard saved items"), undefined);
    assert.deepEqual(orders(), [["View orders", false]]);
    assert.equal(f.panel(), undefined);
  });
}

for (const status of [401, 403, 409]) {
  test("a cross-tab account refusal hides the payment reminder until access returns on " + status, async t => {
    const channel = { close() {} };
    const f = await cartPayment(t, ["a"], [], null, undefined, "buyer", () => response({
      clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
    }), channel);
    f.changeStep("");
    const text = () => cartAlertText(f.view()[0]);
    assert.match(text(), /Check your orders before paying again/);
    const refresh = async () => {
      channel.onmessage({ data: { type: "cart:updated" } });
      await flush();
      return text();
    };
    const message = status === 409 ? "Your account changed" : "Account unavailable";
    f.fetchMock.mock.mockImplementationOnce(async () => response({ error: message }, status));
    const failed = await refresh();
    assert.ok(failed.includes(status === 401 ? "Sign in" : message));
    assert.doesNotMatch(failed, /Check your orders|View orders/);
    const recovered = await refresh();
    assert.match(recovered, /Continue to address/);
    assert.doesNotMatch(recovered, /Your account changed|Account unavailable/);
    assert.match(recovered, /Check your orders before paying again/);
    assert.equal(f.view().filter(n => n.props?.href === "/account/orders" && n.props.prefetch === false).length, 1);
    assert.equal(f.panel(), undefined);
  });
}

for (const status of [403, 409]) {
  test("cart access refusal blocks a new address until a successful read on " + status, async t => {
    const channel = { close() {} };
    const f = await cartPayment(t, ["a"], [], null, undefined, "buyer", () => response({
      clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
    }), channel);
    f.changeStep("");
    assert.equal(f.button("Continue to address").disabled, false);
    f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Account unavailable" }, status));
    channel.onmessage({ data: { type: "cart:updated" } });
    await flush();
    const start = f.button("Continue to address");
    if (start && !start.disabled) start.onClick();
    assert.equal(f.view().some(node => node.type === "address-form"), false);
    const retry = deferred();
    f.fetchMock.mock.mockImplementationOnce(() => retry.promise);
    f.button("Check cart again").onClick();
    const waiting = f.button("Check cart again");
    assert.equal(waiting.disabled, false, "keep the focused retry button in the tab order");
    assert.equal(waiting["aria-disabled"], true);
    assert.equal(waiting["aria-busy"], true);
    const reads = f.fetchMock.mock.calls.length;
    waiting.onClick();
    assert.equal(f.fetchMock.mock.calls.length, reads);
    retry.resolve(response({ error: "Offline" }, 503));
    await flush();
    assert.equal(f.button("Continue to address"), undefined);
    const again = f.button("Check cart again");
    assert.equal(again["aria-disabled"], undefined);
    assert.equal(again["aria-busy"], undefined);
    again.onClick();
    await flush();
    assert.deepEqual(f.fetchMock.mock.calls.slice(2).map(({ arguments: [url, init] }) =>
      [url, init.method ?? "GET", init.headers["X-Checkout-Viewer"]]), Array(3).fill(["/api/cart", "GET", "buyer"]));
    f.button("Continue to address").onClick();
    assert.equal(f.view().find(node => node.type === "address-form")?.props.isSignedIn, true);
    assert.equal(f.view().find(node => node.type === "address-form").props.viewerId, "buyer");
    assert.equal(f.panel(), undefined);
  });

  test("cart access refusal keeps history navigation out of address and shipping on " + status, async t => {
    const channel = { close() {} };
    const f = await cartPayment(t, ["a"], [], null, undefined, "buyer", () => response({
      clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
    }), channel);
    f.changeStep("");
    f.view();
    f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Account unavailable" }, status));
    channel.onmessage({ data: { type: "cart:updated" } });
    await flush();
    for (const step of ["address", "shipping"]) {
      f.changeStep(step);
      for (let render = 0; render < 3; render++) {
        assert.equal(f.view().some(node => node.type === "address-form" || node.type === "rate-picker"), false);
      }
      assert.equal(f.paths.at(-1), "/cart");
      assert.ok(f.button("Check cart again"));
      f.changeStep("");
      f.view();
    }
  });
}

for (const failure of [503, 429, "offline"]) {
  test("a failed cart read cannot settle the earlier payment, failure = " + failure, async t => {
    const channel = { close() {} };
    const pending = deferred();
    const absent = response({ clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null });
    const f = await cartPayment(t, ["a"], [], null, undefined, "buyer",
      () => failure === 503 ? pending.promise : absent, channel);
    const text = () => cartAlertText(f.view()[0]);
    text();
    f.fetchMock.mock.mockImplementationOnce(async url => {
      assert.equal(url, "/api/cart");
      if (failure === "offline") throw new TypeError("Cart read failed");
      return response({ error: "Cart read failed" }, failure);
    });
    channel.onmessage({ data: { type: "cart:updated" } });
    await flush();
    pending.resolve(absent);
    await flush();
    f.changeStep("");
    const checkReminder = () => {
      assert.match(text(), /Check your orders before paying again/);
      assert.deepEqual(f.view().filter(n => n.props?.href === "/account/orders")
        .map(n => [n.props.children, n.props.prefetch]), [["View orders", false]]);
      assert.equal(f.panel(), undefined);
    };
    const readError = failure === "offline" ? /Check your connection and try again/ : /Cart read failed/;
    assert.match(text(), readError);
    checkReminder();
    f.button("Try again").onClick();
    await flush();
    assert.doesNotMatch(text(), readError);
    checkReminder();
    assert.deepEqual(f.fetchMock.mock.calls.map(({ arguments: [url, init] }) => [init?.method ?? "GET", url]).sort(),
      [["GET", "/api/cart"], ["GET", "/api/cart"], ["GET", "/api/cart"], ["GET", "/api/cart/checkout/resume"]]);
  });
}

const savedTray = () => JSON.stringify([{ listingId: "tray", quantity: 1, selectedVariantOptionIds: [],
  addedAt: 42, snapshot: { title: "Tray", sellerId: "shop", sellerName: "Maker", priceCents: 700 } }]);

test("a failed background read cannot sign a guest into the checkout UI", async t => {
  const channel = { close() {} };
  const saved = { raw: savedTray() };
  const f = await cartPayment(t, [], [], null, undefined, null, null, channel, saved);
  const text = () => cartAlertText(f.view()[0]);
  assert.match(text(), /Sign in to check out/);
  f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Offline" }, 503));
  channel.onmessage({ data: { type: "cart:updated" } });
  await flush();
  assert.match(text(), /Sign in to check out/);
  assert.equal(f.button("Continue to address"), undefined);
  assert.equal(saved.raw, savedTray());
});

for (const denied of [401, 403, 409]) {
  for (const order of ["during refusal", "after retry", "after offline retry"]) {
    test("the original buyer recovers a payment reminder resolved " + order + " on " + denied, async t => {
      const channel = { close() {} };
      const gate = deferred();
      const saved = { raw: null };
      const f = await cartPayment(t, ["a"], [], null, undefined, "buyer", () => gate.promise, channel, saved);
      f.view();
      saved.raw = savedTray();
      const refresh = async status => {
        if (status !== 200) {
          f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Cart unavailable" }, status));
        }
        channel.onmessage({ data: { type: "cart:updated" } });
        await flush();
        f.view();
      };
      const hidden = () => {
        assert.doesNotMatch(cartAlertText(f.view()[0]), /Check your orders before paying again|View orders/);
        assert.equal(f.button("Continue to address"), undefined);
        assert.equal(f.panel(), undefined);
      };
      await refresh(denied);
      hidden();
      if (order === "after retry") await refresh(200);
      if (order === "after offline retry") await refresh(503);
      gate.resolve(response({ clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null }));
      await flush();
      f.changeStep("");
      if (order !== "after retry") {
        hidden();
        await refresh(200);
      }
      const view = f.view();
      assert.match(cartAlertText(view[0]), /Check your orders before paying again/);
      assert.deepEqual(view.filter(n => n.props?.href === "/account/orders")
        .map(n => [n.props.children, n.props.prefetch]), [["View orders", false]]);
      assert.equal(f.button("Continue to address").disabled, false);
      assert.equal(f.panel(), undefined);
      assert.equal(saved.raw, savedTray());
      assert.deepEqual(f.fetchMock.mock.calls.map(({ arguments: [url, init] }) =>
        [url, init.method ?? "GET", init.headers["X-Checkout-Viewer"]]).sort(), [
        ...Array(order === "after offline retry" ? 4 : 3).fill(["/api/cart", "GET", "buyer"]),
        ["/api/cart/checkout/resume", "GET", "buyer"],
      ]);
    });
  }
}

for (const open of [true, false]) {
  test("an empty cart keeps order help after a payment response, open = " + open, async t => {
    const channel = { close() {} };
    const resume = deferred();
    const f = await cartPayment(t, open ? ["b"] : [], [], null, undefined, "buyer", () => resume.promise, channel);
    const refresh = async reply => {
      f.view();
      f.fetchMock.mock.mockImplementationOnce(async () => reply);
      channel.onmessage({ data: { type: "cart:updated" } });
      await flush();
    };
    if (open) await refresh(response({ items: [] }));
    resume.resolve(response({
      clientSecrets: open ? [{ sellerId: "b", sellerName: "Shop B", sessionId: "cs_b", secret: "cs_b_secret_mock" }] : [],
      completedSessionIds: ["cs_a"], processingSessions: [],
      checkoutSource: open ? "active" : "history", shippingAddress: open ? { city: "Austin" } : null,
    }));
    await flush();
    if (!open) {
      f.changeStep("");
      assert.ok(f.button("Check payment status"));
      await refresh(response({ error: "Cart unavailable" }, 503));
      assert.ok(f.button("Try again"));
      assert.equal(f.view()[0].props.description, "We couldn’t confirm what’s in your cart. Try again.");
    }
    const view = f.view();
    assert.equal(f.panel(), undefined);
    assert.equal(view.some(n => n.props?.href?.startsWith("/checkout/success")), false);
    assert.match(cartAlertText(view[0]), /Check your orders before paying again/);
    assert.deepEqual(view.filter(n => n.props?.href === "/account/orders")
      .map(n => [n.props.target, n.props.rel, n.props.prefetch]), [["_blank", "noopener noreferrer", false]]);
    assert.deepEqual(f.paths, [open ? "/cart?step=payment" : "/cart"]);
    assert.deepEqual(f.fetchMock.mock.calls.map(({ arguments: [url, init] }) => [init.method ?? "GET", url]).sort(),
      [["GET", "/api/cart"], ["GET", "/api/cart"], ["GET", "/api/cart/checkout/resume"]]);
  });
}

test("checking a recent receipt leaves the unverified cart available for status checks", async t => {
  const f = await cartPayment(t, [], [], null, undefined, "buyer", () => response({
    clientSecrets: [], completedSessionIds: ["cs_prior"], processingSessions: [],
    checkoutSource: "history", shippingAddress: null,
  }));
  f.changeStep("");
  const recent = () => f.view().find(n => n.props?.href ===
    "/checkout/success?session_id=cs_prior&session_ids=cs_prior")?.props;
  assert.equal(recent().target, "_blank");
  assert.equal(recent().rel, "noopener noreferrer");
  assert.equal(recent().replace, undefined);
  assert.equal(recent().prefetch, false);
  assert.match(recent().children, /opens in a new tab/);
  assert.ok(f.button("Return to cart"));
  assert.equal(f.panel(), undefined);
  f.button("Check payment status").onClick();
  await flush();
  assert.ok(recent());
  assert.deepEqual(f.paths, ["/cart"]);
  assert.equal(f.panel(), undefined);
  assert.deepEqual(f.fetchMock.mock.calls.map(({ arguments: [url, init] }) => [init.method ?? "GET", url]).sort(),
    [["GET", "/api/cart"], ["GET", "/api/cart/checkout/resume"], ["GET", "/api/cart/checkout/resume"]]);
});

for (const paid of [true, false]) {
  test("a late status lookup keeps its own recovery after restored cart access, paid = " + paid, async t => {
    const channel = { close() {} };
    const gate = deferred();
    const f = await cartPayment(t, ["a"], [], null, undefined, "buyer", () => gate.promise, channel);
    f.view();
    f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Account changed" }, 409));
    for (let read = 0; read < 2; read++) {
      channel.onmessage({ data: { type: "cart:updated" } });
      await flush();
      f.view();
    }
    gate.resolve(paid ? response({ clientSecrets: [], completedSessionIds: ["cs_a"], processingSessions: [],
      shippingAddress: null, checkoutSource: "history" }) : response({ error: "Cannot verify payment" }, 503));
    await flush();
    f.changeStep("");
    const view = f.view();
    assert.doesNotMatch(cartAlertText(view[0]), /That checkout is no longer available/);
    assert.match(cartAlertText(view[0]), paid ? /View recent receipt/ : /Cannot verify payment/);
    assert.equal(view.some(n => n.props?.href?.startsWith("/checkout/success")), paid);
    assert.ok(f.button("Check payment status"));
    assert.equal(f.button("Continue to address"), undefined);
    assert.equal(f.panel(), undefined);
    assert.deepEqual(f.paths, ["/cart"]);
  });
}

for (const outcome of ["absent", "paid", "refused"]) {
  test("a late payment lookup cannot write after the buyer cart unmounts: " + outcome, async t => {
    const gate = deferred();
    const f = await cartPayment(t, ["a"], [], null, undefined, "buyer", () => gate.promise);
    f.unmount();
    const writes = f.writes.length;
    gate.resolve(outcome === "refused" ? response({ error: "Account changed" }, 409) : response({
      clientSecrets: [], completedSessionIds: outcome === "paid" ? ["cs_a"] : [], processingSessions: [], shippingAddress: null,
    }));
    await flush();
    assert.equal(f.writes.length, writes);
    assert.deepEqual(f.paths, []);
  });
}

test("an empty cart load failure still offers order history for an unavailable payment", async t => {
  const channel = { close() {} };
  const f = await cartPayment(t, [], [], null, undefined, "buyer", () => response({
    clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
  }), channel);
  f.changeStep("");
  f.view();
  f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Try later" }, 503));
  channel.onmessage({ data: { type: "cart:updated" } });
  await flush();
  assert.match(cartAlertText(f.view()[0]), /Check your orders before paying again/);
  assert.ok(f.button("Try again"));
  assert.equal(f.view().filter(n => n.props?.href === "/account/orders").length, 1);
  assert.equal(f.panel(), undefined);
});

test("a failed restore read keeps both the retry choice and order history", async t => {
  const saved = { raw: JSON.stringify([{ listingId: "oak", quantity: 1, selectedVariantOptionIds: [],
    addedAt: 42, restorePending: true, snapshot: { title: "Oak", sellerId: "shop", sellerName: "Maker", priceCents: 700 } }]) };
  const f = await cartPayment(t, ["a"], [], null, undefined, "buyer", () => response({
    clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
  }), null, saved);
  f.changeStep("");
  const original = saved.raw;
  f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Read interrupted" }, 503));
  f.button("Restore saved items").onClick();
  await flush();
  const failed = cartAlertText(f.view()[0]);
  assert.match(failed, /Read interrupted/);
  assert.match(failed, /Check your orders before paying again/);
  assert.ok(f.button("Restore saved items"));
  assert.ok(f.button("Discard saved items"));
  assert.equal(saved.raw, original);
  assert.equal(f.panel(), undefined);
  assert.ok(f.fetchMock.mock.calls.every(call => (call.arguments[1]?.method ?? "GET") === "GET"));
});

for (const failure of ["unavailable", "earlier shop only"]) {
  test("a failed status recheck cannot promise a current stock hold: " + failure, async t => {
    const channel = { close() {} };
    const f = await cartPayment(t, ["b"], ["cs_a"], null, undefined, "buyer", null, channel);
    const check = async reply => {
      f.fetchMock.mock.mockImplementationOnce(async () => reply);
      f.button("Check payment status").onClick();
      await flush();
    };
    await check(response({ clientSecrets: [], completedSessionIds: ["cs_a"], checkoutSource: "active",
      processingSessions: [{ sellerId: "b", sessionId: "cs_b" }] }));
    f.changeStep("");
    assert.match(cartAlertText(f.view()[0]), /processing/);
    await check(failure === "unavailable"
      ? response({ error: "We couldn’t verify every payment. Check your orders and try again." }, 503)
      : response({ clientSecrets: [], completedSessionIds: ["cs_a"], checkoutSource: "history", processingSessions: [] }));
    const text = cartAlertText(f.view()[0]);
    assert.match(text, /We couldn’t (verify every payment|confirm the earlier payment)/);
    assert.doesNotMatch(text, /pieces remain held|payment is (still )?processing/i);
    assert.match(text, /Check payment status before changing gift options/);
    assert.ok(f.view().some(node => node.props?.href === "/dashboard/orders"));
    channel.onmessage({ data: { type: "cart:updated" } });
    await flush();
    const refreshed = cartAlertText(f.view()[0]);
    assert.match(refreshed, /A payment was processing/);
    assert.doesNotMatch(refreshed, /pieces remain held|payment is (still )?processing/i);
    assert.equal(f.panel(), undefined);
    assert.equal(f.button("Cancel checkout"), undefined);
    assert.deepEqual(f.paths, ["/cart"]);
    await check(response({ clientSecrets: [], completedSessionIds: ["cs_a", "cs_b"],
      checkoutSource: "history", processingSessions: [] }));
    assert.deepEqual(f.paths, ["/cart", "/checkout/success?session_id=cs_b&session_ids=cs_a%2Ccs_b"]);
    assert.ok(f.fetchMock.mock.calls.every(({ arguments: [, init] }) => (init.method ?? "GET") === "GET"));
  });
}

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

for (const restored of [false, true]) {
  test("cart offers order history beside a later shop without replacing checkout, restored = " + restored, async t => {
    const f = restored ? await cartPayment(t, ["b"], ["cs_a"]) : await cartPayment(t, ["a", "b"]);
    const orders = () => f.view().filter(n => n.props?.href === "/account/orders");
    const reads = f.fetchMock.mock.calls.length;
    if (!restored) {
      assert.equal(orders().length, 0);
      f.panel().onComplete();
    }
    assert.equal(f.panel().sellerName, "b");
    assert.ok(f.button("Check payment status"));
    assert.deepEqual(orders().map(({ props: p }) => [p.children, p.target, p.rel, p.prefetch]), [
      ["View orders (opens in a new tab)", "_blank", "noopener noreferrer", false],
    ]);
    assert.equal(f.paths.length, 0);
    assert.equal(f.fetchMock.mock.calls.length, reads);
    f.panel().onComplete();
    assert.deepEqual(f.paths, ["/checkout/success?session_id=cs_b&session_ids=cs_a%2Ccs_b"]);
    assert.deepEqual(orders().map(n => n.props.children), ["View orders"]);
  });
}

for (const [status, denial] of [
  [403, { code: "ACCOUNT_SUSPENDED", error: "Your account has been suspended. Contact support@thegrainline.com" }],
  [409, { code: "ACCOUNT_CHANGED", error: "Your account changed. Reload this page before continuing." }],
]) {
  for (const readFirst of [true, false]) {
    test("cart refusal shields resumed payment on " + status + ", refusal first = " + readFirst, async t => {
      const channel = { close() {} };
      const resume = deferred(), read = deferred();
      const f = await cartPayment(t, ["a", "b"], [], null, undefined, "buyer", () => resume.promise, channel);
      f.view();
      f.fetchMock.mock.mockImplementationOnce(() => read.promise);
      channel.onmessage({ data: { type: "cart:updated" } });
      const refuse = () => read.resolve(response(denial, status));
      const open = () => resume.resolve(response({
        clientSecrets: [{ sellerId: "b", sellerName: "Shop B", sessionId: "cs_b", secret: "cs_b_secret_mock" }],
        completedSessionIds: ["cs_a"], processingSessions: [],
        shippingAddress: { name: "Sample", line1: "Test lane", city: "Austin", state: "TX", postalCode: "78701" },
      }));
      const summary = () => f.view().some(n => n.props?.address?.line1 === "Test lane");
      const hidden = () => {
        assert.equal(summary(), false);
        assert.equal(f.panel(), undefined);
        assert.equal(f.button("Check payment status"), undefined);
      };
      (readFirst ? refuse : open)();
      await flush();
      hidden();
      (readFirst ? open : refuse)();
      await flush();
      hidden();
      assert.ok(cartAlertText(f.view()[0]).includes(denial.error));
      const retry = deferred();
      f.fetchMock.mock.mockImplementationOnce(() => retry.promise);
      f.button("Check cart again").onClick();
      hidden();
      retry.resolve(response({ error: "Unavailable" }, 503));
      await flush();
      hidden();
      f.button("Check cart again").onClick();
      await flush();
      assert.equal(summary(), true);
      assert.equal(f.panel().clientSecret, "cs_b_secret_mock");
      assert.ok(f.button("Check payment status"));
      assert.deepEqual(f.fetchMock.mock.calls.map(({ arguments: [url, init] }) =>
        [url, init.method ?? "GET", init.headers["X-Checkout-Viewer"]]).sort(), [
        ...Array(4).fill(["/api/cart", "GET", "buyer"]),
        ["/api/cart/checkout/resume", "GET", "buyer"],
      ]);
      assert.deepEqual(f.paths, ["/cart?step=payment"]);
      f.panel().onComplete();
      assert.equal(f.paths.at(-1), "/checkout/success?session_id=cs_b&session_ids=cs_a%2Ccs_b");
    });
  }
}

for (const initial of [true, false]) {
  test("a stalled Cart read offers only separate order history while payment waits, initial = " + initial, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const read = deferred(), resume = deferred(), channel = { close() {} };
    const f = await cartPayment(t, ["a", "b"], [], null, undefined, "buyer", () => resume.promise, channel,
      initial ? { raw: null, wait: read.promise } : null);
    f.view();
    if (!initial) {
      f.fetchMock.mock.mockImplementationOnce(() => read.promise);
      channel.onmessage({ data: { type: "cart:updated" } });
    }
    resume.resolve(response({
      clientSecrets: [{ sellerId: "b", sellerName: "Shop B", sessionId: "cs_b", secret: "cs_b_secret_mock" }],
      completedSessionIds: ["cs_a"], processingSessions: [], checkoutSource: "active",
      shippingAddress: { name: "Sample", line1: "Test lane", city: "Austin", state: "TX", postalCode: "78701" },
    }));
    await flush();
    const links = () => f.view().filter(n => n.props?.href).map(n => n.props);
    const hidden = () => {
      assert.equal(f.panel(), undefined);
      assert.equal(f.view().some(n => n.props?.address), false);
      assert.equal(f.button("Check payment status"), undefined);
    };
    hidden();
    t.mock.timers.tick(4_999);
    assert.deepEqual(links(), []);
    t.mock.timers.tick(1);
    assert.deepEqual(links().map(p => [p.href, p.children, p.target, p.rel, p.prefetch, p.onClick]), [
      ["/account/orders", "View orders (opens in a new tab)", "_blank", "noopener noreferrer", false, undefined],
    ]);
    hidden();
    assert.equal(f.view().some(n => n.type === "button"), false);
    assert.deepEqual(f.paths, ["/cart?step=payment"]);
    assert.equal(f.fetchMock.mock.calls.length, initial ? 2 : 3);
    read.resolve(initial ? undefined : response({ code: "ACCOUNT_CHANGED", error: "Your account changed." }, 409));
    await flush();
    if (!initial) {
      hidden();
      assert.deepEqual(links(), []);
      const retry = deferred();
      f.fetchMock.mock.mockImplementationOnce(() => retry.promise);
      f.button("Check cart again").onClick();
      hidden();
      t.mock.timers.tick(10_000);
      assert.deepEqual(links(), []);
      assert.equal(f.button("Check cart again").disabled, true);
      retry.resolve(response({ items: [{ id: "b", quantity: 1, priceCents: 100,
        listing: { id: "b", sellerId: "b", title: "Tray", currency: "usd" } }] }));
      await flush();
    }
    assert.equal(f.panel().sellerName, "Shop B");
    assert.equal(links().filter(p => p.href === "/account/orders").length, 1);
    assert.equal(f.fetchMock.mock.calls.length, initial ? 2 : 4);
    assert.ok(f.fetchMock.mock.calls.every(({ arguments: [, init] }) => (init.method ?? "GET") === "GET"));
    f.panel().onComplete();
    assert.equal(f.paths.at(-1), "/checkout/success?session_id=cs_b&session_ids=cs_a%2Ccs_b");
  });
}

test("a paid first shop and a missing second hold offer a status check for both shops without restarting payment", async t => {
  const f = await cartPayment(t);
  f.panel().onComplete();
  assert.equal(f.panel().sellerName, "b");
  const link = () => f.view().find(n => n.props?.href === "/checkout/success?session_id=cs_b&session_ids=cs_a");
  for (let i = 0; i < 2; i++) {
    f.fetchMock.mock.mockImplementationOnce(async url => {
      assert.equal(url, "/api/cart/checkout/resume");
      return response({ clientSecrets: [], processingSessions: [], completedSessionIds: ["cs_a"],
        checkoutSource: "history", shippingAddress: null });
    });
    f.button("Check payment status").onClick();
    await flush();
    f.changeStep("");
    assert.equal(f.panel(), undefined);
    assert.equal(f.button("Return to cart"), undefined);
    assert.equal(f.button("Cancel checkout"), undefined);
    assert.equal(f.button("Continue to payment"), undefined);
    const status = link();
    assert.ok(status, "the earlier receipt alone cannot check the second shop");
    assert.doesNotMatch(cartAlertText(f.view()[0]), /Order summary|Subtotal|Remove/);
    assert.match(cartAlertText(f.view()[0]), /confirmed one payment/i);
    assert.match(status.props.children, /both shops/);
    assert.equal(status.props.prefetch, false);
    assert.equal(status.props.target, "_blank");
    assert.equal(status.props.rel, "noopener noreferrer");
    assert.ok(f.paths.every(path => path === "/cart"));
    assert.deepEqual(f.requests, []);
  }
  f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Status unavailable" }, 503));
  f.button("Check payment status").onClick();
  await flush();
  assert.doesNotMatch(cartAlertText(f.view()[0]), /Order summary|Subtotal|Remove|confirmed one payment/i);
  assert.ok(f.button("Check payment status"));
  assert.equal(f.panel(), undefined);
  f.fetchMock.mock.mockImplementationOnce(async () => response({
    clientSecrets: [], processingSessions: [], completedSessionIds: ["cs_a"],
    checkoutSource: "history", shippingAddress: null, expiredSessionIds: ["cs_b"],
  }));
  f.button("Check payment status").onClick();
  await flush();
  assert.equal(f.paths.at(-1), "/checkout/success?session_id=cs_a&session_ids=cs_a");
  assert.equal(f.panel(), undefined);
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
    assert.equal(get("address-form").viewerId, props.viewerId);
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
      const reason = () => view().some(n => n.props.role === "alert" && n.props.children === refusal.error);
      assert.ok(reason());
      // The rate list reloads by itself after a refusal. That must not hide why
      // checkout failed; trying again or changing the address does.
      get("rates").onSelect(null);
      assert.ok(reason(), "an automatic rate reload keeps the reason on screen");
      get("rates").onSelect({ objectId: "pickup", amountCents: 0 });
      assert.ok(reason(), "a replacement rate keeps the reason on screen");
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

for (const mode of ["Cart", "Buy Now"]) for (const recover of [false, true]) {
  test(mode + " one-time destination replaces old quotes before " + (recover ? "payment recovery" : "rate retry"), async t => {
    const previous = { fetch: globalThis.fetch, window: globalThis.window };
    const posts = [], quotes = [], profile = [], resumes = [];
    const refused = deferred();
    function checkout(url, body, headers) {
      posts.push({ url, body, headers });
      return posts.length === 1 ? refused.promise
        : response({ sessionId: "cs_new", clientSecret: "cs_new_secret_mock" });
    }
    let view;
    if (mode === "Cart") {
      const f = await cartPayment(t, ["a"], [], checkout);
      view = f.view;
    } else {
      globalThis.window = new EventTarget();
      const router = {};
      const f = fixture(t, "src/components/BuyNowCheckoutModal.tsx", {
        isOpen: true, isSignedIn: true, viewerId: "buyer", listingId: "listing_123",
        priceCents: 1900, quantity: 1, sellerId: "a", sellerName: "Shop", listingTitle: "Tray",
      }, async ({ url, body, headers }) => url.includes("/resume?")
        ? response({ sessionId: null, clientSecret: null, completedSessionId: null, processingSessionId: null })
        : checkout(url, JSON.parse(body), headers), {
        "next/navigation": { useRouter: () => router },
        "next/dynamic": { default: () => "payment-panel" },
        "@/lib/money": money, "@/lib/checkoutRequest": checkoutRequest, "@/lib/checkoutSessionHandle": handles,
        "./ShippingAddressForm": { default: "address-form" }, "./ShippingRateSelector": { default: "rate-picker" },
      });
      view = () => nodes(f.render());
      view();
      await flush();
    }

    const transport = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = previous.fetch;
      if (previous.window === undefined) delete globalThis.window;
      else globalThis.window = previous.window;
    });
    globalThis.fetch = async (url, init) => {
      if (url === "/api/account/shipping-address") {
        profile.push(init);
        return response({ ...address, line2: "Saved unit", phone: "5125550199", accountConfirmed: true });
      }
      if (recover && posts.length && url.includes("/resume")) {
        resumes.push({ url, init });
        return response(mode === "Cart" ? {
          clientSecrets: [{ sellerId: "a", sellerName: "A", sessionId: "cs_open", secret: "cs_open_secret_mock" }],
          completedSessionIds: [], processingSessions: [], shippingAddress: last,
        } : {
          sessionId: "cs_open", clientSecret: "cs_open_secret_mock", completedSessionId: null, processingSessionId: null,
        });
      }
      if (url !== "/api/shipping/quote") return transport(url, init);
      const pending = deferred();
      quotes.push({ body: JSON.parse(init.body), pending, signal: init.signal });
      return pending.promise;
    };
    const get = type => view().find(n => n.type === type)?.props;
    const pay = () => view().find(n => n.props.onClick?.name === "handleProceedToPayment")?.props;
    const rates = () => get("rate-picker");
    const change = () => view().find(n => n.type === "button" && cartAlertText(n) === "Change").props.onClick();
    async function enter(destination, prior) {
      const props = get("address-form");
      assert.equal(props.viewerId, "buyer");
      assert.equal(props.isSignedIn, true);
      assert.deepEqual(props.initialAddress ?? null, prior);
      const h = hooks();
      const Form = loadWithStubs(source("src/components/ShippingAddressForm.tsx"), {
        react: h.react, "react/jsx-runtime": jsx, "@/lib/usStates": states,
        "@/lib/checkoutAddress": checkoutAddress, "@/lib/checkoutRequest": checkoutRequest,
        "@/lib/renderedAccountPrecondition": renderedAccount,
      }).default;
      const editor = { render: () => h.render(Form, props) };
      editor.render();
      await flush();
      if (!prior) addressAction(editor, "Clear fields for a one-time address").onClick();
      assert.equal(nodes(editor.render()).find(n => n.props?.type === "checkbox").props.checked, false);
      for (const [key, value] of Object.entries(destination)) {
        const field = addressField(editor, key === "postalCode" ? "zip" : key);
        assert.equal(field.value, prior?.[key] ?? "");
        field.onChange({ target: { value } });
      }
      await editor.render().props.onSubmit({ preventDefault() {} });
      h.unmount();
      assert.deepEqual(rates().address, destination);
      assert.equal(rates().selectedRate, null);
      assert.equal(pay().disabled, true);
      return mountRates(t, rates);
    }
    async function reply(token) {
      quotes.at(-1).pending.resolve(response({ rates: [{
        objectId: "ground", token, currency: "usd", subjectHash: "tray",
        label: "Ground", carrier: "maker", amountCents: 575, estDays: 2,
        expiresAt: Math.floor(Date.now() / 1000) + 900,
      }] }));
      await flush();
    }

    const first = { ...address, line1: "First one-time street" };
    const second = { ...first, line1: "Second street, same ZIP" };
    const last = { ...second, postalCode: "78702" };
    const initial = await enter(first, null);
    await reply("old");
    assert.equal(rates().selectedRate.token, "old");
    initial.unmount();
    change();
    const obsolete = await enter(second, first);
    const stale = quotes.at(-1);
    obsolete.unmount();
    change();
    const fresh = await enter(last, second);
    assert.equal(stale.signal.aborted, true);
    assert.equal(posts.length, 0);
    await reply("current");
    stale.pending.resolve(response({ rates: [] }));
    await flush();
    assert.equal(rates().selectedRate.token, "current");
    assert.equal(pay().disabled, false);
    const creating = pay().onClick();
    view();
    refused.resolve(recover
      ? response({ code: "CHECKOUT_HELD", error: "Previous checkout" }, 409)
      : response({ code: "SHIPPING_CHANGED", error: "Choose again" }, 400));
    await creating;
    fresh.unmount();
    view();
    await flush();
    assert.equal(posts.length, 1);
    if (recover) {
      if (mode === "Cart") {
        view().find(n => n.props.children === "Continue to payment").props.onClick();
        await flush();
      }
      assert.equal(get("payment-panel").clientSecret, "cs_open_secret_mock");
      assert.deepEqual(posts.map(p => p.body.selectedRate.token), ["current"]);
      assert.deepEqual(resumes.map(r => r.url), mode === "Cart"
        ? ["/api/cart/checkout/resume?open=1", "/api/cart/checkout/resume"]
        : ["/api/cart/checkout/single/resume?listingId=listing_123"]);
      for (const { init } of resumes) {
        assert.equal(init.method ?? "GET", "GET");
        assert.equal(new Headers(init.headers).get("X-Checkout-Viewer"), "buyer");
      }
    } else {
      const retry = mountRates(t, rates);
      await reply("reviewed");
      assert.equal(rates().selectedRate, null);
      assert.equal(pay().disabled, true);
      retry.view().find(n => n.props.type === "radio").props.onChange();
      assert.equal(pay().disabled, false);
      await pay().onClick();
      assert.equal(get("payment-panel").clientSecret, "cs_new_secret_mock");
      assert.deepEqual(posts.map(p => p.body.selectedRate.token), ["current", "reviewed"]);
    }
    for (const { url, body, headers } of posts) {
      assert.equal(url, mode === "Cart" ? "/api/cart/checkout-seller" : "/api/cart/checkout/single");
      assert.equal(new Headers(headers).get("X-Checkout-Viewer"), "buyer");
      assert.deepEqual(body.shippingAddress, last);
    }
    assert.deepEqual(quotes.map(q => q.body.toPostal), recover
      ? ["78701", "78701", "78702"] : ["78701", "78701", "78702", "78702"]);
    assert.ok(quotes.every(q => !("addressSelection" in q.body) && !("line1" in q.body)));
    assert.deepEqual(profile.map(req => req.method ?? "GET"), ["GET"]);
    assert.equal(new Headers(profile[0].headers).get(renderedAccount.RENDERED_ACCOUNT_HEADER), "buyer");
  });
}

for (const mode of ["Cart", "Buy Now"]) for (const phase of ["fresh", "blank", "confirmed", "retry", "late", "switched"]) {
  test(mode + " one-time reentry and profile choice: " + phase, async t => {
    const before = { fetch: globalThis.fetch, window: globalThis.window };
    let view, reopen;
    if (mode === "Cart") {
      const cart = await cartPayment(t, ["a"], [], () => assert.fail("unexpected checkout"));
      view = cart.view;
      reopen = () => {
        // Browser Back also works during the saved-address refresh.
        if (phase === "late") { cart.changeStep(""); view(); view(); }
        else view().find(n => n.type === "address-form").props.onBack();
        cart.button("Continue to address").onClick();
      };
    } else {
      globalThis.window = new EventTarget();
      const props = {
        isOpen: true, isSignedIn: true, viewerId: "buyer", listingId: "listing_123",
        priceCents: 1900, quantity: 1, sellerId: "a", sellerName: "Maker", listingTitle: "Tray",
        onClose: () => { props.isOpen = false; },
      };
      const router = {};
      const modal = fixture(t, "src/components/BuyNowCheckoutModal.tsx", props, async ({ url }) => {
        assert.ok(url.includes("/resume?"));
        return response({ sessionId: null, clientSecret: null, completedSessionId: null, processingSessionId: null });
      }, {
        "next/navigation": { useRouter: () => router }, "@/lib/money": money,
        "@/lib/checkoutRequest": checkoutRequest, "@/lib/checkoutSessionHandle": handles,
        "./ShippingAddressForm": { default: "address-form" }, "./ShippingRateSelector": { default: "rate-picker" },
      });
      view = () => nodes(modal.render());
      reopen = () => {
        view().find(n => n.props["aria-label"] === "Close").props.onClick();
        assert.equal(modal.render(), null);
        props.isOpen = true;
        view();
      };
      view();
      await flush();
    }
    const requests = [], slow = deferred();
    const fetchOther = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = before.fetch;
      if (before.window === undefined) delete globalThis.window;
      else globalThis.window = before.window;
    });
    const saved = { ...address, line2: "Profile only", accountConfirmed: true };
    globalThis.fetch = (url, init) => {
      if (url !== "/api/account/shipping-address") return fetchOther(url, init);
      requests.push(init);
      if (phase === "switched" && requests.length === 2) return Promise.resolve(response({}, 409));
      if (phase === "retry" || phase === "late") {
        if (requests.length === 2) return Promise.resolve(response({}, 503));
        if (requests.length === 3) return slow.promise;
      }
      return Promise.resolve(response(saved));
    };
    async function open() {
      const props = view().find(n => n.type === "address-form").props;
      const h = hooks();
      const Form = loadWithStubs(source("src/components/ShippingAddressForm.tsx"), {
        react: h.react, "react/jsx-runtime": jsx, "@/lib/usStates": states,
        "@/lib/checkoutAddress": checkoutAddress, "@/lib/checkoutRequest": checkoutRequest,
        "@/lib/renderedAccountPrecondition": renderedAccount,
      }).default;
      const f = { render: () => h.render(Form, props), close: h.unmount };
      t.after(h.unmount);
      f.render();
      await flush();
      return f;
    }
    const save = f => nodes(f.render()).find(n => n.props?.type === "checkbox").props.checked;
    const once = { ...address, line1: "One order only" };
    const submit = f => f.render().props.onSubmit({ preventDefault() {} });
    let editor = await open();
    assert.equal(save(editor), true);
    if (phase !== "fresh") {
      addressAction(editor, "Clear fields for a one-time address").onClick();
      assert.equal(save(editor), false);
      for (const [key, value] of Object.entries(once)) {
        addressField(editor, key === "postalCode" ? "zip" : key).onChange({ target: { value } });
      }
    }
    if (phase === "confirmed") {
      await submit(editor);
      view().find(n => n.type === "button" && cartAlertText(n) === "Change").props.onClick();
    }
    if (phase === "retry" || phase === "late") {
      await addressAction(editor, "Replace with saved address").onClick();
      assert.equal(save(editor), false);
      addressAction(editor, "Replace with saved address").onClick();
    }
    if (phase !== "retry") {
      editor.close();
      reopen();
      await flush();
      editor = await open();
    }
    if (phase === "retry" || phase === "late") {
      slow.resolve(response(saved));
      await flush();
      assert.equal(requests[2].signal.aborted, phase === "late");
    }
    if (phase === "switched") {
      assert.equal(addressField(editor, "line1"), undefined);
      assert.ok(nodes(editor.render()).some(n => n.props.role === "alert"));
      assert.deepEqual(requests.map(r => r.method ?? "GET"), ["GET", "GET"]);
      return;
    }
    assert.equal(save(editor), phase === "fresh");
    const expected = phase === "fresh" || phase === "retry" ? saved : phase === "confirmed" ? once : null;
    for (const key of Object.keys(address)) {
      assert.equal(addressField(editor, key === "postalCode" ? "zip" : key).value, expected?.[key] ?? "");
    }
    if (phase === "retry" || phase === "confirmed") await submit(editor);
    const count = { fresh: 2, blank: 2, confirmed: 1, retry: 3, late: 4 }[phase];
    assert.deepEqual(requests.map(r => r.method ?? "GET"), Array(count).fill("GET"));
    for (const req of requests) assert.equal(new Headers(req.headers).get(renderedAccount.RENDERED_ACCOUNT_HEADER), "buyer");
  });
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
    assert.ok(next.view().some(n => n.props.role === "status" &&
      cartAlertText(n) === "We refreshed your shipping options. Choose again before paying."));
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
async function rollbackReply(f, session, buyerId = "buyer", expectedStatus = 200) {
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
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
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
  assert.equal(res.status, expectedStatus);
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.deepEqual(actions, session.status === "open" && buyerId === "buyer"
    ? [["expire", f.id], ["restore", f.id, "buyer"]] : []);
  return res;
}

for (const changed of [true, false]) {
  test("Cart Back confirms the displayed buyer before clearing a hold, account changed = " + changed, async t => {
    const displayed = changed ? "previous-buyer" : "clerk";
    const f = await cartPayment(t, ["a"], [], null, undefined, displayed);
    const closing = f.button("Back to shipping").onClick();
    const [url, init] = f.fetchMock.mock.calls.find(c => c.arguments[0].endsWith("/rollback")).arguments;
    const request = { id: "cs_a", requests: [{ url, ...init }] };
    const result = await rollbackReply(request, { status: "open", payment_status: "unpaid" },
      changed ? "previous-owner" : "buyer", changed ? 409 : 200);
    f.pending.resolve(result);
    await closing;
    assert.equal(f.panel(), undefined);
    if (changed) {
      assert.ok(f.button("Cancel checkout"), "a refused cancellation still needs recovery");
      assert.doesNotMatch(cartAlertText(f.view()[0]), /no longer payable/i);
      assert.deepEqual(f.paths, ["/cart"]);
      f.button("Cancel checkout").onClick();
      await flush();
    } else {
      assert.deepEqual(f.paths, ["/cart?step=shipping"]);
    }
    const sent = f.fetchMock.mock.calls.map(c => c.arguments).filter(([path]) => path.endsWith("/rollback"));
    assert.equal(sent.length, changed ? 2 : 1);
    for (const [, call] of sent) {
      assert.equal(new Headers(call.headers).get("X-Checkout-Viewer"), displayed);
      assert.deepEqual(JSON.parse(call.body), { sessionIds: ["cs_a"] });
    }
  });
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
    const details = () => f.view().find(n => n.props.children === "View payment details");
    assert.equal(details(), undefined);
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
    if (state !== "missing") return assert.equal(details(), undefined);

    // A webhook can retire the lock. Only the original receipt can tell us
    // whether that particular payment succeeded. Never start a new checkout.
    const action = details();
    assert.equal(action?.type, "button");
    assert.equal(action.props.href, undefined);
    const requests = f.requests.length;
    action.props.onClick();
    action.props.onClick();
    assert.equal(f.props.isOpen, false);
    assert.deepEqual(f.navigations, ["/checkout/success?session_id=" + f.id]);
    assert.equal(f.requests.length, requests);
  });
}

test("Buy Now discards stale payment details actions on retry or dismissal", async t => {
  const f = await buyNowBack(t);
  await f.answer(await rollbackReply(f, { status: "complete", payment_status: "unpaid" }));
  const click = label => f.view().find(n => n.props.children === label)?.props.onClick;
  const recheck = async () => {
    click("Check payment status")();
    f.view();
    await flush();
    return click("View payment details");
  };
  const first = await recheck();
  assert.equal(typeof first, "function");
  const second = await recheck();
  assert.equal(typeof second, "function");
  first();
  assert.equal(f.props.isOpen, true);
  f.props.onClose();
  f.view();
  f.props.isOpen = true;
  assert.equal(click("View payment details"), undefined);
  second();
  assert.deepEqual(f.navigations, []);
  assert.equal(f.get("payment-panel"), undefined);
  assert.equal(f.requests.filter(r => r.method === "POST").length, 2);
});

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

test("cart preparation stays with its own row in a mixed cart", async t => {
  const labels = ["Ready within 2 days", "Ready in 5–9 days", null, undefined];
  const f = await cartPayment(t, ["a", "b", "c", "d"], [], () => assert.fail("no quote expected"),
    rows => rows.map((item, i) => ({ ...item, listing: { ...item.listing, status: "ACTIVE",
      sellerId: i < 2 ? "a" : "b", title: "Piece " + i, processingLabel: labels[i] } })));
  f.view().find(n => n.type === "address-form").props.onBack();
  const lines = f.view().filter(n => n.type === "li" && n.props.className?.includes("cart-row"));
  assert.equal(lines.length, labels.length);
  lines.forEach((row, i) => {
    const text = cartAlertText(row);
    assert.ok(text.includes("Piece " + i));
    assert.doesNotMatch(text, /Maker preparation/);
    assert.deepEqual(text.match(/Ready (?:in|within) [0-9–]+ days/g) ?? [], labels[i] ? [labels[i]] : []);
    assert.doesNotMatch(text, /arrival|arrives|dispatch by|ships by|business days/i);
  });
});

function assertPaymentAdvice(view) {
  assert.match(cartAlertText(view[0]), /Check your orders before paying again/);
  assert.deepEqual(view.filter(n => n.props?.href === "/account/orders")
    .map(n => [n.props.children, n.props.prefetch]), [["View orders", false]]);
}

for (const action of ["Remove", "Accept updated prices"]) {
  test("a refused cart edit keeps payment advice after " + action, async t => {
    const f = await cartPayment(t, ["a"], [], null, ([line]) => [{
      ...line, priceChanged: action !== "Remove", livePriceCents: 125, livePriceVersion: 2,
    }], "buyer", () => response({ clientSecrets: [], completedSessionIds: [], processingSessions: [] }));
    f.changeStep("");
    assertPaymentAdvice(f.view());
    window.matchMedia = () => ({ matches: true });
    f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Edit refused" }, 409));
    const button = f.button(action);
    assert.equal(button.disabled, false);
    button.onClick();
    await flush();
    assert.match(cartAlertText(f.view()[0]), /Edit refused/);
    assert.deepEqual(f.fetchMock.mock.calls.slice(2).map(({ arguments: [url, init] }) =>
      [url, init.method ?? "GET", init.headers["X-Checkout-Viewer"]]),
      [["/api/cart/update", "POST", "buyer"], ["/api/cart", "GET", "buyer"]]);
    assertPaymentAdvice(f.view());
  });
}

test("guest cart edits hide prior payment advice until the same buyer regains access", async t => {
  const channel = { close() {} };
  const saved = { raw: null };
  const f = await cartPayment(t, ["a"], [], null, undefined, "buyer", () => response({
    clientSecrets: [], completedSessionIds: [], processingSessions: [],
  }), channel, saved);
  f.changeStep("");
  assertPaymentAdvice(f.view());
  saved.raw = savedTray();

  async function refresh(status) {
    if (status) f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Access unavailable" }, status));
    channel.onmessage({ data: { type: "cart:updated" } });
    await flush();
    f.view();
  }
  function assertHidden() {
    assert.doesNotMatch(cartAlertText(f.view()[0]), /Check your orders|View orders/);
    assert.equal(f.button("Continue to address"), undefined);
    assert.equal(f.panel(), undefined);
  }

  await refresh(401);
  assertHidden();
  window.matchMedia = () => ({ matches: true });
  f.button("Remove").onClick();
  await flush();
  assertHidden();
  assert.equal(JSON.parse(saved.raw ?? "[]").length, 0);
  const undo = f.toasts[0]?.[2]?.action;
  assert.equal(undo.label, "Undo");
  undo.onClick();
  await flush();
  assertHidden();
  assert.equal(JSON.parse(saved.raw)[0].listingId, "tray");

  await refresh(503);
  assertHidden();
  await refresh();
  assertPaymentAdvice(f.view());
  assert.equal(JSON.parse(saved.raw)[0].listingId, "tray");
  assert.deepEqual(f.fetchMock.mock.calls.map(({ arguments: [url, init] }) =>
    [url, init.method ?? "GET", init.headers["X-Checkout-Viewer"]]).sort(), [
    ...Array(4).fill(["/api/cart", "GET", "buyer"]),
    ["/api/cart/checkout/resume", "GET", "buyer"],
  ]);
});

for (const path of ["Return to cart", "refused Undo"]) {
  test("cart recovery keeps Try again after " + path + " clears a stale stock error", async t => {
    const channel = { close() {} };
    const undo = path === "refused Undo";
    let valid = false;
    const f = await cartPayment(t, ["a", "b"], [], null, ([line, other]) => [
      { ...line, stockExceeded: !valid, listing: { ...line.listing, status: "ACTIVE",
        listingType: "IN_STOCK", maxQuantity: valid ? 1 : 0 } }, ...(valid && undo ? [] : [other]),
    ], "buyer", () => response({ clientSecrets: [], completedSessionIds: undo ? [] : ["cs_old"],
      processingSessions: [], checkoutSource: undo ? undefined : "history" }), channel);
    f.changeStep("");
    f.view();
    if (undo) assertPaymentAdvice(f.view());
    const fail = async () => response({ error: "Cart read failed" }, 503);
    if (undo) {
      window.matchMedia = () => ({ matches: true });
      f.fetchMock.mock.mockImplementationOnce(async () => response({ ok: true }));
      f.fetchMock.mock.mockImplementationOnce(fail, f.fetchMock.mock.calls.length + 1);
      const remove = f.view().filter(n => n.props?.children === "Remove").at(-1);
      assert.equal(remove.props.disabled, false);
      remove.props.onClick();
      await flush();
      const action = f.toasts[0]?.[2]?.action;
      assert.equal(action?.label, "Undo");
      f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Unavailable" }, 409));
      action.onClick();
      await flush();
      assert.equal(f.toasts.at(-1)[0], "Unavailable");
      assert.deepEqual(f.fetchMock.mock.calls.slice(2).map(c => c.arguments[0]),
        ["/api/cart/update", "/api/cart", "/api/cart/add"]);
    } else {
      f.fetchMock.mock.mockImplementationOnce(fail);
      channel.onmessage({ data: { type: "cart:updated" } });
      await flush();
      assert.equal(f.button("Try again"), undefined);
      f.button("Return to cart").onClick();
      await flush();
    }
    assert.match(cartAlertText(f.view()[0]), /Stock not confirmed/);
    assert.equal(f.button("Continue to address").disabled, true);
    assert.equal(f.button("Reload page"), undefined);
    if (undo) assertPaymentAdvice(f.view());
    const retry = f.button("Try again");
    assert.ok(retry, "lost stock retry");
    assert.equal(retry.disabled, false);
    const reads = f.fetchMock.mock.calls.length;
    valid = true;
    retry.onClick();
    await flush();
    assert.deepEqual(f.fetchMock.mock.calls.slice(reads).map(({ arguments: [url, init] }) =>
      [url, init.method ?? "GET", init.headers["X-Checkout-Viewer"]]), [["/api/cart", "GET", "buyer"]]);
    assert.equal(f.button("Try again"), undefined);
    assert.doesNotMatch(cartAlertText(f.view()[0]), /Stock not confirmed/);
    assert.equal(f.button("Continue to address").disabled, false);
    if (undo) assertPaymentAdvice(f.view());
    assert.equal(f.panel(), undefined);
  });
}

for (const sellers of [[], ["a"]]) {
  test("cart recovery offers explicit reload after repeated 409, rows = " + sellers.length, async t => {
    const channel = { close() {} };
    const f = await cartPayment(t, sellers, [], null, undefined, "buyer", () => response({
      clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
    }), channel);
    let agree = false, reloads = 0;
    window.location = { reload: () => { reloads++; } };
    window.confirm = message => { assert.match(message, /unsaved/i); return agree; };
    f.changeStep("");
    f.view();
    const refuse = async () => response({ code: "ACCOUNT_CHANGED", error: "Reload this page" }, 409);
    f.fetchMock.mock.mockImplementationOnce(refuse);
    channel.onmessage({ data: { type: "cart:updated" } });
    await flush();
    const check = sellers.length ? "Check cart again" : "Try again";
    f.fetchMock.mock.mockImplementationOnce(refuse);
    f.button(check).onClick();
    await flush();
    assert.equal(f.button("Continue to address"), undefined);
    assert.equal(reloads, 0);
    const reload = f.button("Reload page");
    assert.ok(reload, "missing explicit reload");
    reload.onClick();
    assert.equal(reloads, 0);
    agree = true;
    reload.onClick();
    assert.equal(reloads, 1);
    assert.equal(f.fetchMock.mock.calls.length, 4);
    assert.equal(f.panel(), undefined);
  });
}

test("peer edits arriving during a cart read trigger a single follow-up when review is idle", async t => {
  const channel = { close() {} };
  const f = await cartPayment(t, ["a", "b"], [], null, undefined, "buyer",
    () => response({ clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null }), channel);
  f.changeStep("");
  f.view();
  const reads = () => f.fetchMock.mock.calls.filter(call => call.arguments[0] === "/api/cart").length;
  const initial = reads();
  const pending = deferred();
  f.fetchMock.mock.mockImplementationOnce(() => pending.promise);
  const notify = () => channel.onmessage({ data: { type: "cart:updated" } });
  notify();
  f.view();
  notify();
  notify();
  assert.equal(reads(), initial + 1);
  f.fetchMock.mock.mockImplementationOnce(async () => response({ items: [] }));
  pending.resolve(response({ items: [{ id: "stale", quantity: 1, priceCents: 100,
    listing: { id: "stale", sellerId: "a", title: "Old tray", currency: "usd" } }] }));
  await flush();
  f.view();
  await flush();
  f.view();
  assert.equal(reads(), initial + 2);
  assert.doesNotMatch(f.view().map(cartAlertText).join(" "), /Old tray/);
  assert.notEqual(f.button("Continue to address")?.disabled, false);
  assert.equal(f.panel(), undefined);
});

function resumedShop() {
  return response({
    clientSecrets: [{ sellerId: "a", sellerName: "A", sessionId: "cs_a", secret: "cs_a_secret_mock" }],
    completedSessionIds: [], processingSessions: [], shippingAddress: address,
  });
}

for (const status of [503, 429]) {
  for (const refreshFirst of [false, true]) {
    test("a confirmed payment survives a background cart error " + status + ", refresh first = " + refreshFirst, async t => {
      const channel = { close() {} };
      const f = await cartPayment(t, ["a"], [], () => assert.fail("no new checkout"), undefined, "buyer", resumedShop, channel);
      f.changeStep("");
      f.view();
      await flush();
      f.view();
      const read = deferred(), resume = deferred();
      f.fetchMock.mock.mockImplementationOnce(() => read.promise);
      channel.onmessage({ data: { type: "cart:updated" } });
      await flush();
      f.fetchMock.mock.mockImplementationOnce(() => resume.promise);
      f.button("Continue to payment").onClick();
      const unavailable = () => read.resolve(response({ error: "Cart not available" }, status));
      const confirm = () => resume.resolve(resumedShop());
      (refreshFirst ? unavailable : confirm)();
      await flush();
      assert.equal(f.panel(), undefined);
      (refreshFirst ? confirm : unavailable)();
      await flush();
      f.changeStep("payment");
      assert.equal(f.panel()?.clientSecret, "cs_a_secret_mock");
      assert.equal(f.button("Check cart again"), undefined);
      assert.deepEqual(f.fetchMock.mock.calls.slice(-2).map(({ arguments: [path, init] }) =>
        [path, init.method ?? "GET", init.headers["X-Checkout-Viewer"]]), [
        ["/api/cart", "GET", "buyer"],
        ["/api/cart/checkout/resume", "GET", "buyer"],
      ]);
      assert.equal(f.fetchMock.mock.calls.length, 4);
      const form = f.panel();
      form.onComplete();
      form.onComplete();
      assert.deepEqual(f.paths, ["/cart?step=payment", "/checkout/success?session_id=cs_a&session_ids=cs_a"]);
    });
  }
}

for (const exit of ["retry", "back"]) {
  test("cart recovery: an overdue cross-tab read offers a safe " + exit, async t => {
    const timeouts = [];
    t.mock.method(AbortSignal, "timeout", ms => {
      const c = new AbortController();
      timeouts.push({ c, ms });
      return c.signal;
    });
    const channel = { close() {} };
    const f = await cartPayment(t, ["a"], [], () => {}, undefined, "buyer", resumedShop, channel);
    f.changeStep("");
    f.view();
    await flush();
    f.view();
    let read;
    f.fetchMock.mock.mockImplementationOnce((url, init) => new Promise((_, reject) => {
      read = { url, init, deadline: timeouts.at(-1) };
      init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    }));
    channel.onmessage({ data: { type: "cart:updated" } });
    await flush();
    f.fetchMock.mock.mockImplementationOnce(resumedShop);
    f.button("Continue to payment").onClick();
    await flush();
    f.changeStep("payment");
    assert.equal(f.panel(), undefined);
    assert.equal(read.url, "/api/cart");
    assert.equal(read.init.headers["X-Checkout-Viewer"], "buyer");
    assert.ok(read.init.signal instanceof AbortSignal);
    assert.equal(read.deadline.ms, 45_000);
    read.deadline.c.abort(new DOMException("read expired", "TimeoutError"));
    assert.equal(read.init.signal.aborted, true);
    await flush();
    assert.equal(f.panel(), undefined);
    assert.equal(f.view().some(n => n.props?.address), false);
    assert.ok(f.view().some(n => n.props?.href === "/account/orders"));
    assert.ok(f.button("Back to cart"));
    if (exit === "retry") {
      f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Access changed" }, 409));
      f.button("Check cart again").onClick();
      await flush();
      assert.equal(f.panel(), undefined);
      assert.equal(f.button("Back to cart"), undefined);
      f.button("Check cart again").onClick();
      await flush();
      assert.equal(f.panel().clientSecret, "cs_a_secret_mock");
    } else {
      f.button("Back to cart").onClick();
      f.changeStep("");
      assert.equal(f.panel(), undefined);
      assert.equal(f.button("Continue to address"), undefined);
      assert.ok(f.button("Check payment status"));
      assert.equal(f.paths.at(-1), "/cart");
    }
    assert.ok(f.fetchMock.mock.calls.every(({ arguments: [, init] }) => (init.method ?? "GET") === "GET"));
  });
}

for (const [status, code] of [[429], [500], [409, "PRICE_CHANGED"], [409, "SHIPPING_CHANGED"]]) {
  test("cart recovery: an unsuccessful new checkout retains the unpaid reminder " + (code ?? status), async t => {
    const f = await cartPayment(t, ["a"], [], null, undefined, "buyer",
      () => response({ clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null }));
    f.changeStep("");
    const reminder = () => assert.match(cartAlertText(f.view()[0]), /Check your orders before paying again/);
    reminder();
    f.button("Continue to address").onClick();
    f.view().find(n => n.type === "address-form").props.onConfirm(address);
    f.view().find(n => n.type === "rate-picker").props.onSelect({ objectId: "pickup", token: "pickup", amountCents: 0 });
    const refused = deferred();
    f.fetchMock.mock.mockImplementationOnce(() => refused.promise);
    const submit = () => f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    const creating = submit();
    refused.resolve(response({ error: "Cannot start checkout", code }, status));
    await creating;
    await flush();
    assert.equal(f.panel(), undefined);
    reminder();
    assert.ok(f.view().some(n => n.props?.href === "/account/orders"));
    if (status === 429) {
      await submit();
      await flush();
      assert.equal(f.panel().clientSecret, "cs_new_secret_mock");
      assert.doesNotMatch(cartAlertText(f.view()[0]), /Check your orders before paying again/);
    }
  });
}

test("cart recovery: the same buyer recovers an unresolved status check after sign-in", async t => {
  const channel = { close() {} };
  const f = await cartPayment(t, ["a"], [], null, undefined, "buyer",
    () => response({ error: "Status unavailable" }, 503), channel);
  f.changeStep("");
  const text = () => cartAlertText(f.view()[0]);
  assert.match(text(), /before paying again/);
  f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Sign in" }, 401));
  f.button("Check payment status").onClick();
  await flush();
  assert.doesNotMatch(text(), /before paying again/);
  assert.equal(f.button("Check payment status"), undefined);
  channel.onmessage({ data: { type: "cart:updated" } });
  await flush();
  assert.match(text(), /before paying again/);
  assert.ok(f.button("Check payment status"));
  assert.equal(f.button("Continue to address"), undefined);
});

for (const processing of [true, false]) {
  test("cart recovery: empty failed read keeps the unresolved warning, processing = " + processing, async t => {
    const channel = { close() {} };
    const f = await cartPayment(t, [], [], null, undefined, "buyer", () => processing
      ? response({ clientSecrets: [], completedSessionIds: [], checkoutSource: "active",
        processingSessions: [{ sellerId: "a", sessionId: "cs_a" }], shippingAddress: null })
      : response({ error: "Status unavailable" }, 503), channel);
    f.changeStep("");
    assert.ok(f.button("Check payment status"));
    f.fetchMock.mock.mockImplementationOnce(async () => response({ error: "Cart unavailable" }, 503));
    channel.onmessage({ data: { type: "cart:updated" } });
    await flush();
    const view = f.view();
    assert.ok(f.button("Try again"));
    assert.match(cartAlertText(view[0]), /Check your orders before paying again/);
    assert.equal(view.filter(n => n.props?.href === "/account/orders").length, 1);
    assert.equal(f.panel(), undefined);
  });
}

async function delayedUndo(t, channel = { close() {} }) {
  const f = await cartPayment(t, ["a","b","c"], [], () => assert.fail("unexpected checkout"), undefined,
    "buyer", () => response({ clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null }), channel);
  f.changeStep("");
  f.view().find(n => n.type === "address-form")?.props.onBack();
  f.view();
  window.matchMedia = () => ({ matches: true });
  const remove = async (index = 0) => {
    f.fetchMock.mock.mockImplementationOnce(async () => response({ ok: true }));
    f.view().filter(n => n.type === "button" && n.props.children === "Remove")[index].props.onClick();
    await flush();
    f.view();
    const action = f.toasts.at(-1)[2].action;
    assert.equal(action.label, "Undo");
    return action;
  };
  const undo = await remove();
  const add = deferred();
  const start = (action = undo, gate = add) => {
    f.fetchMock.mock.mockImplementationOnce(() => gate.promise);
    action.onClick();
  };
  const calls = url => f.fetchMock.mock.calls.filter(c => c.arguments[0] === url);
  return { ...f, remove, undo, start, add, calls, channel };
}

test("pending Undo blocks a stale Continue and waits for the confirmed cart read", async t => {
  const f = await delayedUndo(t);
  const stale = f.button("Continue to address");
  f.paths.length = 0;
  f.start();
  stale.onClick();
  await flush();
  assert.deepEqual(f.paths, []);
  assert.equal(f.button("Continue to address")["aria-busy"], true);
  const get = deferred();
  f.fetchMock.mock.mockImplementationOnce(() => get.promise);
  f.add.resolve(response({ ok:true }));
  await flush();
  assert.equal(f.button("Continue to address")["aria-busy"], true);
  assert.equal(f.calls("/api/cart/add")[0].arguments[1].headers["X-Checkout-Viewer"], "buyer");
  get.resolve(response({ items:[{ id:"a", quantity:1, priceCents:100, listing:{ id:"a", sellerId:"a", title:"Tray", currency:"usd" } }] }));
  await flush();
  f.button("Continue to address").onClick();
  assert.deepEqual(f.paths, ["/cart?step=address"]);
  assert.equal(f.calls("/api/cart/checkout-seller").length, 0);
});

test("pending Undo stops Forward to shipping and a passive refresh until the restore finishes", async t => {
  const f = await delayedUndo(t);
  f.start();
  await flush();
  f.view();
  const reads = f.calls("/api/cart").length;
  f.channel.onmessage({ data: { type: "cart:updated" } });
  await flush();
  assert.equal(f.calls("/api/cart").length, reads);
  f.changeStep("shipping");
  f.view();
  assert.equal(f.paths.at(-1), "/cart");
  assert.ok(f.button("Continue to address"));
  f.add.resolve(response({ ok:true }));
  await flush();
  assert.equal(f.calls("/api/cart").length, reads+1);
  assert.equal(f.button("Continue to address")["aria-busy"], undefined);
});

test("pending Undo on a second line cannot unlock the first restore or replay a line", async t => {
  const f = await delayedUndo(t);
  const other = await f.remove(1);
  const second = deferred();
  f.start();
  f.start(other, second);
  f.undo.onClick();
  await flush();
  assert.equal(f.calls("/api/cart/add").length, 2);
  second.resolve(response({ error:"Unchanged" }, 409));
  await flush();
  assert.equal(f.toasts.at(-1)[0], "Unchanged");
  assert.equal(f.button("Continue to address")["aria-busy"], true);
  f.add.resolve(response({ok:true}));
  await flush();
  assert.equal(f.button("Continue to address")["aria-busy"], undefined);
});

test("pending Undo never clears checkout state after an account remount", async t => {
  const f = await delayedUndo(t);
  f.start();
  await flush();
  f.unmount();
  const writes = f.writes.length;
  const calls = f.fetchMock.mock.calls.length;
  f.add.resolve(response({ok:true}));
  await flush();
  assert.equal(f.writes.length, writes);
  assert.equal(f.fetchMock.mock.calls.length, calls);
  assert.deepEqual(f.requests, []);
});

test("pending Undo timeout reads the cart once without submitting a second restore", async t => {
  const f = await delayedUndo(t);
  const before = f.calls("/api/cart").length;
  f.fetchMock.mock.mockImplementationOnce(async () => { throw new DOMException("Timed out", "TimeoutError"); });
  f.undo.onClick();
  await flush();
  assert.match(f.toasts.at(-1)[0], /confirm the restore/);
  assert.equal(f.calls("/api/cart").length, before + 1);
  assert.equal(f.calls("/api/cart/add").length, 1);
  assert.equal(f.button("Continue to address")["aria-busy"], undefined);
});

test("pending Undo from a dismissed toast cannot mutate a later checkout step", async t => {
  const f = await delayedUndo(t);
  f.button("Continue to address").onClick();
  f.changeStep("address");
  f.view();
  f.undo.onClick();
  await flush();
  assert.equal(f.calls("/api/cart/add").length, 0);
  assert.ok(f.view().some(n => n.type === "address-form"));
});

test("pending Undo retries only the read after access to the restored cart was refused", async t => {
  const f = await delayedUndo(t);
  const reads = f.calls("/api/cart").length;
  const retry = deferred();
  f.start();
  f.fetchMock.mock.mockImplementationOnce(async () => response({ code: "ACCOUNT_CHANGED" }, 409));
  f.add.resolve(response({ ok: true }));
  await flush();
  assert.equal(f.button("Continue to address"), undefined);
  f.fetchMock.mock.mockImplementationOnce(() => retry.promise);
  f.button("Check cart again").onClick();
  await flush();
  assert.equal(f.button("Continue to address"), undefined);
  retry.resolve(response({ items: [
    { id: "a", quantity: 1, priceCents: 100, listing: { id: "a", sellerId: "a", title: "Tray", currency: "usd" } },
  ] }));
  await flush();
  assert.equal(f.button("Continue to address")["aria-busy"], undefined);
  assert.equal(f.calls("/api/cart").length, reads + 2);
  assert.equal(f.calls("/api/cart/add").length, 1);
  assert.equal(f.calls("/api/cart/checkout-seller").length, 0);
});

test("pending Undo ignores a late confirmation read after the buyer cart unmounts", async t => {
  const f = await delayedUndo(t);
  const reads = f.calls("/api/cart").length;
  const read = deferred();
  f.start();
  f.fetchMock.mock.mockImplementationOnce(() => read.promise);
  f.add.resolve(response({ ok: true }));
  await flush();
  assert.equal(f.calls("/api/cart").length, reads + 1);
  assert.equal(f.calls("/api/cart").at(-1).arguments[1].headers["X-Checkout-Viewer"], "buyer");
  f.unmount();
  const counts = () => [f.fetchMock.mock.callCount(), f.writes.length, f.paths.length, f.toasts.length];
  const before = counts();
  read.resolve(response({ items: [] }));
  await flush();
  assert.deepEqual(counts(), before);
  f.undo.onClick();
  await flush();
  assert.deepEqual(counts(), before);
});

async function paymentAfterUndo(t) {
  const f = await delayedUndo(t);
  f.start();
  await flush();
  f.add.resolve(response({ ok:true }));
  await flush();
  f.button("Continue to address").onClick();
  f.changeStep("address");
  f.view().find(n => n.type === "address-form").props.onConfirm(address);
  f.changeStep("shipping");
  const pickers = f.view().filter(n => n.type === "rate-picker");
  assert.equal(pickers.length, 3);
  for (const p of pickers) p.props.onSelect({ objectId:"pickup", token:"pickup", amountCents:0 });
  const call = f.fetchMock.mock.callCount();
  for (let i=0; i < pickers.length; i++) {
    f.fetchMock.mock.mockImplementationOnce(async () =>
      response({ sessionId:"cs_n"+i, clientSecret:"cs_n"+i+"_secret_mock" }), call+i);
  }
  await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
  f.changeStep("payment");
  f.view();
  await flush();
  return f;
}

test("pending Undo can finish before a fresh checkout and cannot clear its payment form", async t => {
  const f = await paymentAfterUndo(t);
  assert.ok(f.panel());
  f.fetchMock.mock.mockImplementationOnce(async () => response({ok:true}));
  f.undo.onClick();
  await flush();
  f.view();
  await flush();
  assert.ok(f.panel());
  assert.equal(f.calls("/api/cart/add").length, 1);
  assert.deepEqual(f.requests, []);
  assert.equal(f.paths.at(-1), "/cart?step=payment");
});

test("pending Undo cannot replay after a shop completes or replace the final receipt", async t => {
  const f = await paymentAfterUndo(t);
  for (let shop = 1; shop <= 3; shop++) {
    const form = f.panel();
    assert.equal(form.currentIndex, shop);
    form.onComplete();
    form.onComplete();
    f.view();
    f.undo.onClick();
    await flush();
    assert.equal(f.calls("/api/cart/add").length, 1, "completed shop must retire the old Undo");
  }
  assert.equal(f.panel(), undefined);
  assert.equal(f.calls("/api/cart/checkout-seller").length, 3);
  assert.deepEqual(f.requests, []);
  const receipts = f.paths.filter(path => path.startsWith("/checkout/success"));
  assert.equal(receipts.length, 1);
  const ids = new URL(receipts[0], "https://example.test").searchParams.get("session_ids");
  assert.equal(ids, "cs_n0,cs_n1,cs_n2");
  assert.ok(f.view().some(n => n.props.href === receipts[0]));
});

test("pending Undo timeout while reading its reply cannot repeat the write", async t => {
  const f = await delayedUndo(t);
  const before = f.calls("/api/cart").length;
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  f.fetchMock.mock.mockImplementationOnce(async () => ({
    ok:true, json:async () => {
      deadline.abort(new DOMException("Too late", "TimeoutError"));
      throw deadline.signal.reason;
    },
  }));
  f.undo.onClick();
  await flush();
  assert.match(f.toasts.at(-1)[0], /confirm the restore/);
  assert.equal(f.calls("/api/cart").length, before + 1);
  assert.equal(f.calls("/api/cart/add").length, 1);
  assert.equal(f.button("Continue to address")["aria-busy"], undefined);
});

for (const late of [false, true]) {
  test("pending Undo after leaving Cart restores the same buyer's item, late removal = " + late, async t => {
    const f = await delayedUndo(t);
    const removed = deferred();
    if (late) {
      f.fetchMock.mock.mockImplementationOnce(() => removed.promise);
      f.view().filter(n => n.type === "button" && n.props.children === "Remove")[1].props.onClick();
    }
    f.unmount();
    if (late) {
      removed.resolve(response({ ok: true }));
      await flush();
    }
    assert.equal(f.toasts.length, late ? 2 : 1);
    const writes = f.writes.length;
    const reads = f.calls("/api/cart").length;
    const before = f.recounts.length;
    const action = f.toasts.at(-1)[2].action;
    f.start(action);
    const request = f.calls("/api/cart/add")[0]?.arguments[1];
    assert.ok(request);
    assert.equal(request.headers["X-Checkout-Viewer"], "buyer");
    assert.equal(JSON.parse(request.body).restore.listingId, late ? "b" : "a");
    f.add.resolve(response({ ok: true }));
    await flush();
    action.onClick();
    assert.equal(f.calls("/api/cart/add").length, 1);
    assert.equal(f.recounts.length, before + 1);
    assert.equal(f.calls("/api/cart").length, reads);
    assert.equal(f.writes.length, writes);
  });
}

test("pending Undo refreshes only the badge after leaving Cart during a restore", async t => {
  const f = await delayedUndo(t);
  const before = f.recounts.length;
  f.start();
  const signal = f.calls("/api/cart/add")[0].arguments[1].signal;
  f.unmount();
  const count = f.fetchMock.mock.callCount();
  f.add.resolve(response({ ok: true }));
  await flush();
  assert.equal(signal.aborted, false);
  assert.equal(f.recounts.length, before + 1);
  assert.equal(f.fetchMock.mock.callCount(), count);
  assert.deepEqual(f.requests, []);
});

test("pending Undo checks the account cart after a lost reply without resubmitting", async t => {
  const f = await delayedUndo(t);
  const before = f.calls("/api/cart").length;
  const count = f.recounts.length;
  f.fetchMock.mock.mockImplementationOnce(async () => { throw new TypeError("Failed to fetch"); });
  f.undo.onClick();
  await flush();
  assert.match(f.toasts.at(-1)[0], /confirm the restore/);
  assert.equal(f.calls("/api/cart").length, before + 1);
  assert.equal(f.calls("/api/cart/add").length, 1);
  assert.equal(f.recounts.length, count + 1);
  assert.equal(f.button("Continue to address")["aria-busy"], undefined);
});

test("pending Undo still has a deadline without AbortSignal.any and explains the wait", async t => {
  const f = await delayedUndo(t);
  const original = AbortSignal.any;
  t.after(() => { AbortSignal.any = original; });
  AbortSignal.any = undefined;
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", ms => {
    assert.equal(ms, 45000);
    return deadline.signal;
  });
  f.start();
  assert.equal(f.calls("/api/cart/add")[0].arguments[1].signal, deadline.signal);
  const status = () => f.view().some(n => n.props?.role === "status" && n.props.children === "Putting it back…");
  assert.ok(status());
  deadline.abort(new DOMException("Timed out", "TimeoutError"));
  f.add.resolve(response({ ok: true }));
  await flush();
  assert.match(f.toasts.at(-1)[0], /confirm the restore/);
  assert.equal(status(), false);
});

test("pending Undo started on Browse holds a returning Cart until the fresh read", async t => {
  const f = await delayedUndo(t);
  const reads = f.calls("/api/cart").length;
  f.unmount();
  f.start();
  f.remount("address", "buyer", true);
  await flush();
  assert.equal(f.calls("/api/cart").length, reads);
  assert.ok(f.view().some(n => n.props?.role === "status" && n.props.children === "Putting it back…"));
  assert.equal(f.view().some(n => n.type === "address-form"), false);
  f.add.resolve(response({ ok: true }));
  await flush();
  assert.equal(f.calls("/api/cart").length, reads + 1);
  assert.equal(f.button("Continue to address")["aria-busy"], undefined);
  f.button("Continue to address").onClick();
  assert.equal(f.paths.at(-1), "/cart?step=address");
  assert.equal(f.calls("/api/cart/add").length, 1);
});

test("pending Undo after returning to review holds the current Cart, not the old one", async t => {
  const f = await delayedUndo(t);
  f.unmount();
  f.remount();
  await flush();
  f.view();
  f.start();
  assert.equal(f.button("Continue to address")["aria-busy"], true);
  f.add.resolve(response({ ok: true }));
  await flush();
  assert.equal(f.button("Continue to address")["aria-busy"], undefined);
  assert.equal(f.calls("/api/cart/add").length, 1);
});

for (const [step, buyer] of [["address", "buyer"], ["", "other"]]) {
  test("pending Undo cannot change a remounted checkout or a different buyer " + step, async t => {
    const f = await delayedUndo(t);
    f.unmount();
    f.remount(step, buyer);
    await flush();
    f.view();
    f.undo.onClick();
    await flush();
    assert.equal(f.calls("/api/cart/add").length, 0);
    assert.match(f.toasts.at(-1)[0], step ? /Checkout has started/ : /account changed/);
  });
}

for (const signedIn of [false, true]) {
  test("pending Undo on Browse respects the current guest cart, signed in = " + signedIn, async t => {
    const rows = ["x","y"].map(id => ({ lineKey: id + ":", listingId: id, quantity: 1,
      selectedVariantOptionIds: [], addedAt: 5,
      snapshot: { sellerId: "maker", sellerName: "Shop", title: id, priceCents: 1800 } }));
    const saved = { raw: JSON.stringify(rows) };
    const f = await cartPayment(t, [], [], null, undefined, null, null, null, saved);
    window.matchMedia = () => ({ matches: true });
    f.button("Remove").onClick();
    await flush();
    f.unmount();
    const before = f.recounts.length;
    window.Clerk = { loaded: true, user: signedIn ? { id: "other" } : null };
    f.toasts.at(-1)[2].action.onClick();
    await flush();
    assert.deepEqual(JSON.parse(saved.raw).map(r => r.listingId), signedIn ? ["y"] : ["x","y"]);
    assert.equal(f.recounts.length, before + Number(!signedIn));
    assert.equal(f.fetchMock.mock.calls.some(c => c.arguments[0] === "/api/cart/add"), false);
  });
}

test("pending Undo reconciles a change in another tab even if the restore is refused", async t => {
  const f = await delayedUndo(t);
  const reads = f.calls("/api/cart").length;
  f.start();
  f.view();
  f.channel.onmessage({ data: { type: "cart:updated" } });
  assert.equal(f.calls("/api/cart").length, reads);
  f.add.resolve(response({ error: "Unavailable" }, 400));
  await flush();
  assert.equal(f.calls("/api/cart").length, reads + 1);
  assert.equal(f.calls("/api/cart/add").length, 1);
  assert.equal(f.button("Continue to address")["aria-busy"], undefined);
});

test("pending Undo never repeats a lost write from the old button", async t => {
  const f = await delayedUndo(t);
  f.fetchMock.mock.mockImplementationOnce(async () => { throw new TypeError("Offline"); });
  f.undo.onClick();
  await flush();
  f.undo.onClick();
  await flush();
  assert.equal(f.calls("/api/cart/add").length, 1);
});

test("pending Undo offered before Browse cannot write after a different Cart starts checkout and leaves", async t => {
  const f = await delayedUndo(t);
  f.unmount();
  f.remount("address");
  await flush();
  assert.ok(f.view().some(n => n.type === "address-form"));
  f.unmount();
  f.undo.onClick();
  await flush();
  assert.equal(f.calls("/api/cart/add").length, 0);
  assert.match(f.toasts.at(-1)[0], /Checkout has started/);
  assert.doesNotMatch(f.toasts.at(-1)[0], /Return to Cart/);
});

test("cart delivery refreshes once per local edit and still receives other tabs", async t => {
  const events = await import("../src/lib/cartEvents.ts");
  const peers = new Set(), deliveries = [];
  // Real delivery is a later task, after the local edit has stopped being busy.
  function connect() {
    const sender = {
      close() { peers.delete(sender); },
      postMessage(data) {
        for (const peer of peers) {
          if (peer !== sender) deliveries.push(() => peer.onmessage?.({ data }));
        }
      },
    };
    peers.add(sender);
    return sender;
  }
  const f = await delayedUndo(t, { events, connect });
  const deliver = async () => {
    f.view();
    for (const send of deliveries.splice(0)) send();
    await flush();
    f.view();
  };
  const reads = () => f.calls("/api/cart").length;
  const afterRemove = reads();
  await deliver();
  assert.equal(reads(), afterRemove, "no echo after removal");

  let counts = 0;
  const unsubscribe = events.subscribeCartUpdated(() => counts++);
  f.start();
  f.add.resolve(response({ ok: true }));
  await flush();
  await deliver();
  assert.equal(reads(), afterRemove + 1, "one confirmed Undo read");
  assert.equal(counts, 1, "header still learns of the change");
  const otherTab = connect();
  otherTab.postMessage({ type: "cart:updated" });
  await deliver();
  assert.equal(reads(), afterRemove + 2);
  assert.equal(counts, 2);
  otherTab.close();
  unsubscribe();
});

for (const status of [400, 409, 503]) {
  test("off-route restore distinguishes refusal from uncertainty " + status, async t => {
    const f = await delayedUndo(t);
    f.unmount();
    f.start();
    f.add.resolve(response(status === 400
      ? { error: "Only 1 available.", addable: 1, lineInCart: 0, inCart: 0 }
      : { error: "detail for a previous viewer" }, status));
    await flush();
    const message = f.toasts.at(-1)[0];
    assert.match(message, status === 400 ? /stock|quantity/i : status === 409 ? /couldn.t put|wasn.t restored/i : /confirm the restore/);
    assert.doesNotMatch(message, /previous viewer/);
    f.undo.onClick();
    assert.equal(f.calls("/api/cart/add").length, 1);
  });
}

test("cart edit offline gives recovery guidance instead of raw fetch text", async t => {
  const f = await delayedUndo(t);
  f.fetchMock.mock.mockImplementationOnce(async () => { throw new TypeError("Failed to fetch"); });
  f.view().find(n => n.type === "button" && n.props.children === "Remove").props.onClick();
  await flush();
  const alert = f.view().find(n => n.props?.role === "alert");
  assert.doesNotMatch(String(alert?.props.children), /Failed to fetch/);
  assert.match(String(alert?.props.children), /check your (cart|connection)/i);
});

test("a saved removal with a failed cart read cannot carry the old total to the address", async t => {
  let removed = false;
  const f = await cartPayment(t, ["a", "b", "c"], [], () => assert.fail("unexpected checkout"),
    items => removed ? items.slice(1) : items, "buyer",
    () => response({ clientSecrets: [], processingSessions: [], completedSessionIds: [], shippingAddress: null }));
  f.changeStep("");
  f.view().find(n => n.type === "address-form")?.props.onBack();
  f.view();
  window.matchMedia = () => ({ matches: true });
  f.paths.length = 0;
  const calls = url => f.fetchMock.mock.calls.filter(c => c.arguments[0] === url).length;
  const lines = () => f.view().filter(n => n.type === "button" && n.props.children === "Remove");
  assert.equal(lines().length, 3);
  const write = deferred();
  f.fetchMock.mock.mockImplementationOnce(() => write.promise);
  lines()[0].props.onClick();
  await flush();
  assert.equal(calls("/api/cart/update"), 1);
  const before = calls("/api/cart");
  f.fetchMock.mock.mockImplementationOnce(async () => { throw new TypeError("Failed to fetch"); });
  removed = true;
  write.resolve(response({ ok: true }));
  await flush();
  assert.equal(calls("/api/cart"), before + 1);
  assert.match(cartAlertText(f.view()[0]), /Check your connection/);
  const next = f.button("Continue to address");
  if (next && !next.disabled && !next["aria-disabled"]) next.onClick();
  await flush();
  const address = () => f.view().some(n => n.type === "address-form");
  if (!address()) {
    const retry = f.button("Try again") ?? f.button("Check cart again");
    if (retry) {
      retry.onClick();
      await flush();
    }
    assert.equal(lines().length, 2);
    const current = f.button("Continue to address");
    assert.ok(current && !current.disabled && !current["aria-disabled"]);
    current.onClick();
    await flush();
  }
  assert.ok(address());
  const text = cartAlertText(f.view()[0]);
  assert.doesNotMatch(text, /3 items|\$3\.00/);
  assert.match(text, /2 items/);
  assert.match(text, /\$2\.00/);
  assert.equal(calls("/api/cart/update"), 1);
  assert.equal(calls("/api/cart/checkout-seller"), 0);
});

for (const peerEdit of [false, true]) {
  test("returning during Undo reads once unless a peer changes the snapshot, edit = " + peerEdit, async t => {
    const events = await import("../src/lib/cartEvents.ts");
    const deliveries = [];
    const peers = new Set();
    const connect = () => {
      const sender = {
        close() { peers.delete(sender); },
        postMessage(data) {
          for (const peer of peers) {
            if (peer !== sender) deliveries.push(() => peer.onmessage?.({ data }));
          }
        },
      };
      peers.add(sender);
      return sender;
    };
    const f = await delayedUndo(t, { events, connect });
    f.unmount();
    f.start();
    f.remount();
    f.view();
    deliveries.length = 0;
    const held = deferred();
    f.fetchMock.mock.mockImplementationOnce(() => held.promise);
    const before = f.calls("/api/cart").length;
    f.add.resolve(response({ ok: true }));
    await flush();
    f.view();
    assert.equal(f.calls("/api/cart").length, before + 1);
    if (peerEdit) connect().postMessage({ type: "cart:updated" });
    for (const send of deliveries.splice(0)) send();
    held.resolve(response({ items: [] }));
    await flush();
    f.view();
    await flush();
    f.view();
    assert.equal(f.calls("/api/cart").length, before + (peerEdit ? 2 : 1));
    assert.equal(f.calls("/api/cart/add").length, 1);
    assert.equal(f.panel(), undefined);
  });
}

for (const [count, accepted, unresolved] of [[11, 10, false], [6, 4, false], [11, 10, true], [2, 0, false], [1, 0, false]]) {
  test(`a checkout limit after ${accepted} of ${count} shops preserves rollback guidance (pending=${unresolved})`, async t => {
    const shops = Array.from({ length: count }, (_, i) => "seller" + i);
    const attempts = [];
    const f = await cartPayment(t, shops, [], (url, { sellerId }) => {
      if (url === "/api/shipping/quote") return response({ rates: [] });
      assert.equal(url, "/api/cart/checkout-seller");
      attempts.push(sellerId);
      return attempts.length > accepted
        ? response({ code: "RATE_LIMITED", error: "Too many checkout attempts. Try again in 36 seconds." }, 429)
        : response({ sessionId: "cs_" + sellerId, clientSecret: "cs_" + sellerId + "_secret_mock" });
    });
    f.view().find(n => n.type === "address-form").props.onConfirm(address);
    for (const id of shops) {
      const picker = f.view().find(n => n.type === "rate-picker" && n.props.sellerId === id);
      picker.props.onSelect({ objectId: "pickup", token: id + "-pickup", amountCents: 0 });
    }
    const payment = f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    await flush();
    assert.deepEqual(attempts, shops.slice(0, accepted + 1));
    const opened = shops.slice(0, accepted).map(id => "cs_" + id);
    assert.deepEqual(f.requests, accepted ? [opened] : []);
    f.pending.resolve(response({ results: opened.map((sessionId, index) =>
      unresolved && index === 0 ? { sessionId, status: "failed", reason: "expire_failed" } : { sessionId, status: "restored" }) }));
    await payment;
    const alert = f.view().filter(n => n.props.role === "alert").map(cartAlertText).join(" ");
    assert.match(alert, /Try again in 36 seconds/);
    if (unresolved) {
      assert.match(alert, /still open|Cancel checkout/);
    }
    if (unresolved || !accepted) {
      assert.doesNotMatch(alert, /fewer shops/);
    } else {
      assert.match(alert, /fewer shops/);
    }
    assert.equal(attempts.length, accepted + 1);
  });
}
