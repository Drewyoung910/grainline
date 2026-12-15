import * as guestMerge from "../src/lib/anonymousCartMerge.ts";
import { checkoutSellers, delivery, resumeRoute } from "./helpers/cart-resume-route.mjs";
import { isPickupRateObjectId } from "../src/lib/shippingQuoteState.ts";
import * as checkoutRequest from "../src/lib/checkoutRequest.ts";
import * as checkoutAddress from "../src/lib/checkoutAddress.ts";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as repairPolicy from "../src/lib/checkoutStockReservationRepairState.ts";
import * as checkoutSuccess from "../src/lib/checkoutSuccessState.ts";
import { anonymousCartLineKey } from "../src/lib/anonymousCart.ts";
import * as cartHold from "../src/lib/cartCheckoutHold.ts";
import * as cartStorage from "../src/lib/cartSessionStorage.ts";
import * as cartGiftSelection from "../src/lib/cartGiftSelection.ts";
import * as accountState from "../src/lib/localAccountState.ts";
import * as recentlyViewed from "../src/lib/recentlyViewed.ts";
import * as states from "../src/lib/usStates.ts";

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
      useReducer(reducer, initial) {
        const [value, setValue] = this.useState(initial);
        return [value, () => setValue(reducer)];
      },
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
    unmount() { for (const slot of slots) slot?.cleanup?.(); slots.length = 0; },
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
  const Component = loadWithStubs(source(file), {
    react: h.react, "react/jsx-runtime": jsx,
    "@/lib/shippingQuoteState": { isPickupRateObjectId },
    "@/lib/checkoutAddress": checkoutAddress,
    "@/lib/checkoutRequest": checkoutRequest,
    "@/components/CheckoutAddressSummary": { default: "address-summary", PickupSummary: "pickup-summary" },
    ...modules,
  }).default;
  t.after(() => { h.unmount(); globalThis.fetch = originalFetch; });
  return { ...h, requests, renderChild: h.render, render: () => h.render(Component, props) };
}
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const stats = (value, range = "last7") => ({ range, overview: { totalRevenueCents: value, totalOrders: value }, engagement: { totalViews: value, favoritesCount: value } });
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
  return { ...f, pending, choose: () => {
    nodes(f.render()).find((node) => node.type === "segments").props.onChange("last7");
    return f.render();
  } };
}

function analytics(t, request) {
  return fixture(t, "src/app/dashboard/analytics/page.tsx", {}, request, {
    "@/lib/money": { DEFAULT_CURRENCY: "usd", formatCurrencyCents: String },
    "@/components/PillSelect": { default: "range-menu" },
    "@/lib/metricsState": { floorMetric: Math.floor },
  });
}

test("a failed range switch cannot display last month's figures under this week", async (t) => {
  const month = {
    range: "last30", startDate: "2026-11-01", endDate: "2026-11-30",
    overview: { totalOrders: 42 }, topListings: [], ratingOverTime: [], guildMasterFailures: [],
    guildMetrics: { reviewCount: 0, onTimeShippingRate: 1, responseRate: 1 },
    engagement: { totalViews: 0, totalClicks: 0, profileVisits: 0, cartAbandonment: 0,
      stockNotificationSubs: 0, favoritesCount: 0 },
  };
  const f = analytics(t, async ({ url }) => url.endsWith("last30") ? response(month) : response({}, 500));
  f.render();
  await flush();
  const hasMonth = tree => nodes(tree).some(node => node.props?.children === "42");
  assert.equal(hasMonth(f.render()), true);
  nodes(f.render()).find(node => node.type === "range-menu").props.onChange("last7");
  const firstFrame = f.render();
  await flush();
  assert.equal(hasMonth(f.render()), false);
  assert.equal(hasMonth(firstFrame), false);
  assert.ok(nodes(f.render()).some(node => node.props?.role === "alert"));
});

test("recent sales keeps failures distinct from a successful empty list and supports retry", async t => {
  const replies = [response({ sales: [] }, 500), response({}), response({ sales: [] })];
  const parent = analytics(t, async ({ url }) => url.endsWith("recent-sales") ? replies.shift() : response({}, 500));
  const child = nodes(parent.render()).find(node => node.type?.name === "RecentSales").type;
  parent.unmount();
  const render = () => parent.renderChild(child);
  render();
  for (let i = 0; i < 2; i++) {
    await flush();
    const retry = nodes(render()).find(node => node.props?.children === "Try again");
    assert.ok(retry);
    retry.props.onClick();
    render();
  }
  await flush();
  assert.ok(nodes(render()).some(node => node.props?.children === "No eligible paid orders yet."));
});

test("an old analytics body cannot replace the newly selected range", async (t) => {
  const f = workshop(t);
  const body = deferred();
  f.pending[0].resolve({ ok: true, status: 200, json: () => body.promise });
  await flush();
  f.choose();
  f.pending[1].resolve(response(stats(700)));
  await flush();
  body.resolve(stats(3000, "last30"));
  await flush();
  assert.equal(f.requests[0].signal.aborted, true);
  assert.equal(amount(f.render()), 700);
});

test("an obsolete setup response cannot hide the current analytics range", async (t) => {
  const f = workshop(t);
  f.choose();
  f.pending[1].resolve(response(stats(700)));
  await flush();
  f.pending[0].resolve(response({}, 409));
  await flush();
  assert.equal(amount(f.render()), 700);
});

test("range changes expose loading state while keeping the previous totals available", async (t) => {
  const f = workshop(t);
  assert.equal(f.requests[0].url, "/api/seller/analytics?range=last30&view=workshop");
  f.pending[0].resolve(response(stats(3000, "last30")));
  await flush();
  f.choose();
  const tree = f.render();
  assert.equal(nodes(tree).find((node) => node.props?.["aria-busy"] !== undefined).props["aria-busy"], true);
  assert.equal(amount(tree), 3000);
  assert.ok(nodes(tree).some(node => node.props?.role === "status" && node.props.children.includes("30 days")));
  f.pending[1].resolve(response(stats(700)));
  await flush();
  assert.equal(amount(f.render()), 700);
});

for (const [label, body] of [
  ["wrong range", stats(500, "last90")],
  ["fractional cents", stats(3.5, "last30")],
  ["negative amount", stats(-1, "last30")],
]) {
  test(`workshop rejects ${label} without showing a sales figure`, async t => {
    const f = workshop(t);
    f.pending[0].resolve(response(body));
    await flush();
    const tree = f.render();
    assert.equal(amount(tree), undefined);
    assert.ok(nodes(tree).some(node => node.props?.children === "Try again"));
  });
}

test("analytics read errors still expose retry rather than invented zero totals", async (t) => {
  const f = workshop(t);
  f.pending[0].resolve(response({}, 500));
  await flush();
  assert.equal(amount(f.render()), undefined);
  assert.equal(nodes(f.render()).some((node) => node.props?.children === "Try again"), true);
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
  const f = fixture(t, "src/components/BroadcastComposer.tsx", { followerCount: 3 }, (request) => request.method === "POST"
    ? post(request) : Promise.resolve(response({ broadcasts: [], total: 0 })));
  f.render();
  nodes(f.render()).find((node) => node.type === "textarea").props.onChange({ target: { value: "Fixture workshop news" } });
  return { ...f, submit: () => nodes(f.render()).find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }) };
}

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
function shipping(t, put, initialAddress = address) {
  const confirmations = [];
  let back = 0;
  const f = fixture(t, "src/components/ShippingAddressForm.tsx", {
    isSignedIn: true, viewerId: "clerk", initialAddress,
    onConfirm: (value) => confirmations.push(value), onBack: () => { back += 1; },
  }, put, {
    "@/lib/usStates": states,
    "@/lib/localAccountState": accountState,
    "@/lib/checkoutAddress": checkoutAddress,
  });
  f.render();
  return { ...f, confirmations, backCount: () => back,
    submit: () => nodes(f.render()).find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }) };
}

function chooseSave(f) {
  nodes(f.render()).find(n => n.props.type === "checkbox").props.onChange({ target: { checked: true } });
}

test("revisiting a delivery address does not silently overwrite the account address", async t => {
  const f = shipping(t, async () => { throw new Error("Unexpected save"); });
  assert.equal(nodes(f.render()).find(n => n.props.type === "checkbox").props.checked, false);
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
  assert.deepEqual(f.requests, []);
});

test("address saving dispatches once for two immediate submits", async (t) => {
  const pending = deferred();
  const f = shipping(t, () => pending.promise);
  chooseSave(f);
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
  chooseSave(f);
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
  chooseSave(f);
  await f.submit();
  assert.deepEqual(f.confirmations, []);
  assert.equal(nodes(f.render()).find((node) => node.props?.id === "sa-line1").props.value, address.line1);
  assert.ok(enabledFields(f.render()).length > 0);
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
});

test("invalid address input still refuses the save before any request", async (t) => {
  const f = shipping(t, async () => { throw new Error("Unexpected save"); });
  chooseSave(f);
  nodes(f.render()).find((node) => node.props?.id === "sa-name").props.onChange({ target: { value: "" } });
  await f.submit();
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.confirmations, []);
  assert.equal(nodes(f.render()).find((node) => node.props?.id === "sa-name-error").props.children, "Full name is required");
});

// Exercise the actual Buy Now Back button, cleanup promise and subsequent
// effects together. An order webhook can clear the ready lock before resume.
const emptyLookup = { sessionId: null, clientSecret: null, completedSessionId: null, processingSessionId: null };
function buyNowDialog(t, lookup = () => response(emptyLookup), { closeDuringCreation = false, resumeOnly = false, createReply } = {}) {
  const previous = globalThis.window;
  globalThis.window = new EventTarget();
  const pending = deferred(), retry = deferred(), navigations = [], notices = [];
  const creation = deferred();
  const id = "cs_test_one";
  const refreshes = [];
  const props = {
    isOpen: true, isSignedIn: true, viewerId: "clerk", resumeOnly, listingId: "listing_123", priceCents: 1900,
    quantity: 1, sellerName: "Shop", sellerId: "seller", listingTitle: "Box",
    onClose: () => { props.isOpen = false; },
  };
  const router = { replace: (url) => navigations.push(url), refresh: () => refreshes.push(true) };
  let attempts = 0;
  const f = fixture(t, "src/components/BuyNowCheckoutModal.tsx", props, async ({ url, body }) => {
    if (url.startsWith("/api/cart/checkout/single/resume?")) return lookup();
    if (url === "/api/cart/checkout/single") {
      if (closeDuringCreation) await creation.promise;
      if (createReply) return createReply();
      return response({ sessionId: id, clientSecret: id + "_secret_abc" });
    }
    assert.equal(url, "/api/cart/checkout/rollback");
    assert.deepEqual(JSON.parse(body), { sessionIds: [id] });
    return ++attempts === 1 ? pending.promise : retry.promise;
  }, {
    "next/navigation": { useRouter: () => router },
    "next/dynamic": { default: () => "payment-panel" },
    "@/lib/localAccountState": accountState,
    "@/components/Toast": { emitToast: (...args) => notices.push(args) },
    "@/lib/money": { formatCurrencyCents: String },
    "@/lib/checkoutStockReservationRepairState": repairPolicy,
    "./ShippingAddressForm": { default: "address-form" },
    "./ShippingRateSelector": { default: "rates" },
  });
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const view = () => nodes(f.render());
  const get = (type) => view().find((n) => n.type === type)?.props;
  return {
    id, navigations, notices, props, get, view, refreshes, creation, requests: f.requests, unmount: f.unmount,
    answerRollback(result) {
      (attempts === 1 ? pending : retry).resolve(result instanceof Response ? result : response(result));
    },
  };
}

for (const resumeOnly of [false, true]) {
  test(`Buy Now blocks new checkout after failed lookup and retries in place (resume only ${resumeOnly})`, async (t) => {
    let attempts = 0;
    const f = buyNowDialog(t, () => ++attempts === 1
      ? response({ error: "Try later" }, 503)
      : response(emptyLookup), { resumeOnly });
    const initial = f.view();
    await flush();
    assert.equal(f.get("address-form"), undefined);
    assert.equal(f.get("rates"), undefined);
    assert.equal(initial.some((n) => n.type === "address-form"), false);
    assert.equal(f.props.isOpen, true);
    f.view().find((n) => n.props.children === "Check again").props.onClick();
    f.view();
    await flush();
    f.view();
    assert.equal(attempts, 2);
    assert.equal(f.props.isOpen, !resumeOnly);
    assert.equal(f.refreshes.length, resumeOnly ? 1 : 0);
    assert.equal(!!f.get("address-form"), !resumeOnly);
    assert.equal(f.requests.every((r) => r.url.includes("/resume?")), true);
  });
}

test("Buy Now does not interpret a broken resume response as permission to start again", async (t) => {
  const f = buyNowDialog(t, () => response({}));
  f.view();
  await flush();
  assert.equal(f.get("address-form"), undefined);
  assert.ok(f.view().some((n) => n.props.children === "Check again"));
});

test("Buy Now ignores the first lookup if it arrives after the second opening", async (t) => {
  const old = deferred();
  let reads = 0;
  const f = buyNowDialog(t, () => ++reads === 1 ? old.promise : response({ error: "Wait" }, 503));
  f.view();
  f.props.onClose();
  f.view();
  f.props.isOpen = true;
  f.view();
  await flush();
  old.resolve(response({ ...emptyLookup, completedSessionId: "cs_test_stale" }));
  await flush();
  assert.deepEqual(f.navigations, []);
  assert.equal(f.get("address-form"), undefined);
  assert.ok(f.view().some((n) => n.props.children === "Check again"));
});

test("Buy Now keeps a processing payment visible across close and reopen when the lock disappears", async (t) => {
  let attempts = 0;
  const f = buyNowDialog(t, () => response(++attempts === 1
    ? { ...emptyLookup, processingSessionId: "cs_test_processing" } : emptyLookup));
  f.view();
  await flush();
  f.view();
  f.props.onClose();
  f.view();
  f.props.isOpen = true;
  f.view();
  await flush();
  assert.equal(f.get("address-form"), undefined);
  assert.equal(f.get("payment-panel"), undefined);
  assert.ok(f.view().some((n) => n.props.href === "/checkout/success?session_id=cs_test_processing"));
  assert.deepEqual(f.navigations, []);
});

const resumedForm = { ...emptyLookup, sessionId: "cs_test_one", clientSecret: "cs_test_one_secret_abc" };

async function checkBuyNowReceiptRecovery(f) {
  const path = "/checkout/success?session_id=" + f.id;
  const requests = f.requests.length;
  function assertRecovery() {
    const view = f.view();
    assert.equal(f.props.isOpen, true);
    assert.deepEqual(f.navigations, [path]);
    const check = view.find(n => n.props.href === path);
    assert.equal(check?.props.replace, true);
    assert.equal(check.props.prefetch, false);
    assert.equal(check.props.children, "Check payment");
    assert.ok(view.some(n => n.props.href === "/account/orders" && n.props.prefetch === false));
    assert.equal(view.some(n => ["address-form", "rates", "payment-panel"].includes(n.type)), false);
    assert.equal(f.requests.length, requests);
  }
  assertRecovery();
  f.props.onClose();
  f.view();
  window.dispatchEvent(new Event("pagehide"));
  window.dispatchEvent(new Event("pageshow"));
  f.props.priceCents = 4800;
  f.props.isOpen = true;
  f.view();
  await flush();
  assertRecovery();
  f.unmount();
  assert.equal(f.requests.length, requests);
}

for (const source of ["form", "lookup", "held listing"]) {
  test("Buy Now recovers interrupted receipt navigation from " + source, async (t) => {
    let reads = 0;
    const f = buyNowDialog(t, () => response(++reads > 1 ? emptyLookup : source === "form"
      ? resumedForm : { ...emptyLookup, completedSessionId: resumedForm.sessionId }),
      { resumeOnly: source === "held listing" });
    f.view();
    await flush();
    if (source === "form") {
      const panel = f.get("payment-panel");
      panel.onComplete();
      panel.onComplete();
      window.dispatchEvent(new Event("pagehide"));
    }
    await checkBuyNowReceiptRecovery(f);
    assert.equal(reads, 1);
  });
}

test("Buy Now displays the held quantity, hides the new price during lookup and refuses a changed count on retry", async t => {
  let reads = 0;
  const f = buyNowDialog(t, () => response({ ...resumedForm, quantity: ++reads === 1 ? 2 : 1 }));
  const header = () => f.view().find(n => n.type === "p" && n.props.className === "text-xs text-neutral-500").props.children;
  assert.equal(header(), "Checking for an open checkout…");
  await flush();
  assert.ok(f.get("payment-panel"));
  assert.equal(header(), "Your earlier checkout · Quantity 2");
  assert.ok(f.view().some(n => n.props.role === "status" && JSON.stringify(n.props.children).includes("different quantity")));
  assert.equal(f.get("address-summary"), undefined);
  f.view().find(n => n.props.children === "Check payment status").props.onClick();
  f.view();
  await flush();
  assert.equal(f.get("payment-panel"), undefined);
  assert.ok(f.view().some(n => n.props.children === "Check original payment"));
  assert.equal(f.requests.length, 2);
});

test("Buy Now last-unit recovery shows the original count without comparing against a placeholder", async t => {
  const f = buyNowDialog(t, () => response({ ...resumedForm, quantity: 2, pickup: true }), { resumeOnly: true });
  f.view();
  await flush();
  assert.ok(f.view().some(n => n.props.children === "Your earlier checkout · Quantity 2"));
  assert.equal(f.view().some(n => n.type === "strong" && /different quantity/.test(n.props.children)), false);
  assert.ok(f.get("pickup-summary"));
  assert.ok(f.get("payment-panel"));
});

test("Buy Now leaving a second tab cannot expire a resumed payment", async (t) => {
  const f = buyNowDialog(t, () => response(resumedForm));
  f.view();
  await flush();
  assert.ok(f.get("payment-panel"));
  window.dispatchEvent(new Event("pagehide"));
  f.unmount();
  assert.deepEqual(f.requests.map((r) => r.url), ["/api/cart/checkout/single/resume?listingId=listing_123"]);
});

test("Buy Now unmount of a resumed second tab does not send a cancellation", async (t) => {
  const f = buyNowDialog(t, () => response(resumedForm));
  f.view();
  await flush();
  assert.ok(f.get("payment-panel"));
  f.unmount();
  assert.equal(f.requests.length, 1);
});

for (const result of ["paid", "cleared", "replaced"]) {
  test(`Buy Now rechecks a shared payment on browser return when ${result}`, async (t) => {
    const next = result === "paid" ? { ...emptyLookup, completedSessionId: resumedForm.sessionId }
      : result === "cleared" ? emptyLookup
      : { ...emptyLookup, sessionId: "cs_test_new", clientSecret: "cs_test_new_secret_abc" };
    let reads = 0;
    const f = buyNowDialog(t, () => response(++reads === 1 ? resumedForm : next));
    f.view();
    await flush();
    const old = f.get("payment-panel");
    assert.ok(old);
    window.dispatchEvent(new Event("pagehide"));
    f.view();
    old.onComplete();
    await flush();
    assert.equal(reads, 1);
    assert.deepEqual(f.navigations, []);
    window.dispatchEvent(new Event("pageshow"));
    f.view();
    await flush();
    assert.equal(reads, 2);
    assert.equal(f.get("payment-panel"), undefined);
    assert.equal(f.get("address-form"), undefined);
    assert.deepEqual(f.navigations, result === "paid" ? ["/checkout/success?session_id=" + f.id] : []);
    assert.equal(f.requests.every((r) => r.url.includes("/resume?")), true);
    if (result !== "paid") assert.ok(f.view().some((n) => n.props.children === "Check again"));
  });
}

test("Buy Now ignores a detached panel after the same form is restored", async t => {
  const f = buyNowDialog(t, () => response(resumedForm));
  f.view();
  await flush();
  const old = f.get("payment-panel");
  assert.ok(old);
  window.dispatchEvent(new Event("pagehide"));
  f.view();
  window.dispatchEvent(new Event("pageshow"));
  f.view();
  await flush();
  const current = f.get("payment-panel");
  old.onComplete();
  assert.deepEqual(f.navigations, []);
  assert.equal(f.props.isOpen, true);
  assert.equal(current.clientSecret, old.clientSecret);
  current.onComplete();
  current.onComplete();
  f.view();
  assert.deepEqual(f.navigations, ["/checkout/success?session_id=" + f.id]);
  assert.equal(f.requests.some(r => r.url.endsWith("/rollback")), false);
});

test("Buy Now revalidates after a batched history transition without expiring the shared form", async (t) => {
  let reads = 0;
  const f = buyNowDialog(t, () => response(++reads === 1 ? resumedForm :
    { ...emptyLookup, processingSessionId: resumedForm.sessionId }));
  f.view();
  await flush();
  const previousPanel = f.get("payment-panel");
  window.dispatchEvent(new Event("pagehide"));
  window.dispatchEvent(new Event("pageshow"));
  previousPanel.onComplete();
  f.view();
  await flush();
  assert.equal(reads, 2);
  assert.equal(f.get("payment-panel"), undefined);
  assert.ok(f.view().some((n) => n.props.children === "Check payment status"));
  assert.deepEqual(f.navigations, []);
  assert.equal(f.requests.every((r) => r.url.includes("/resume?")), true);
});

test("Buy Now explicit close still requests cancellation of a resumed payment", async (t) => {
  const f = buyNowDialog(t, () => response(resumedForm));
  f.view();
  await flush();
  assert.ok(f.get("payment-panel"));
  f.props.onClose();
  f.view();
  assert.equal(f.requests.filter((r) => r.url.endsWith("/rollback")).length, 1);
});

test("Buy Now returns to the listing to adjust quantity without reserving stock or retaining a quote", async t => {
  const f = buyNowDialog(t);
  f.props.quantity = 3;
  f.view();
  await flush();
  f.get("address-form").onConfirm({ name: "Test" });
  assert.equal(f.get("rates").unitCount, 3);
  f.get("rates").onSelect(null);
  f.get("rates").onReturnToListing();
  assert.equal(f.props.isOpen, false);
  f.view();
  await flush();
  f.props.quantity = 1;
  f.props.isOpen = true;
  f.view();
  await flush();
  assert.equal(f.get("rates").unitCount, 1);
  assert.equal(f.get("rates").quoteBodyExtra.quantity, 1);
  assert.equal(f.get("rates").selectedRate, null);
  assert.ok(f.requests.every(r => r.url.startsWith("/api/cart/checkout/single/resume?")));
});

test("Buy Now retains only the previous shipping description and cost across an address edit", async t => {
  const f = buyNowDialog(t);
  f.view();
  await flush();
  f.get("address-form").onConfirm({ name: "Test" });
  const choice = { displayName: "Ground", amountCents: 6100, currency: "usd", estDays: 4 };
  f.get("rates").onSelect({ ...choice, objectId: "rate", token: "old", subjectHash: "old" });
  f.view().find(n => n.props?.children === "Change").props.onClick();
  f.get("address-form").onConfirm({ name: "Test again" });
  assert.equal(f.get("rates").selectedRate, null);
  assert.deepEqual(f.get("rates").previousChoice, choice);
});

for (const code of ["LISTING_CHANGED", "PRICE_CHANGED"]) {
  test(`Buy Now returns to the listing for review on ${code}`, async t => {
    const f = buyNowDialog(t, undefined, {
      createReply: () => response({ code, error: "Review this listing." }, 409),
    });
    f.view();
    await flush();
    f.get("address-form").onConfirm({ name: "Test" });
    f.get("rates").onSelect({ displayName: "Ground", amountCents: 6100, currency: "usd" });
    await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    f.view();
    await flush();
    assert.equal(f.get("rates"), undefined);
    assert.equal(f.get("payment-panel"), undefined);
    f.view().find(n => n.props.children === "Review updated listing").props.onClick();
    assert.equal(f.props.isOpen, false);
    assert.equal(f.refreshes.length, 1);
  });
}

for (const scenario of ["conflict", "lost response", "request timeout"]) {
  test(`Buy Now verifies a prior payment after ${scenario} even when state updates batch`, async t => {
    let reads = 0;
    const f = buyNowDialog(t, () => response(++reads === 1 ? emptyLookup : resumedForm), {
      createReply: () => {
        if (scenario === "lost response") throw new Error("connection lost");
        if (scenario === "request timeout") return response({}, 408);
        return response({ error: "Checkout already open" }, 409);
      },
    });
    f.view();
    await flush();
    f.get("address-form").onConfirm({ name: "Test" });
    f.get("rates").onSelect({ displayName: "Ground", amountCents: 6100, currency: "usd", token: "fresh" });
    await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    f.view();
    await flush();
    assert.equal(f.get("payment-panel").clientSecret, resumedForm.clientSecret);
    assert.ok(f.view().some(n => n.props.children === "Your earlier checkout"));
    assert.equal(f.requests.filter(r => r.url.endsWith("/single")).length, 1);
    assert.equal(f.requests.some(r => r.url.endsWith("/rollback")), false);
  });
}

for (const [reason, fields] of [
  ["missing handle", { sessionId: undefined }],
  ["blank handle", { sessionId: "" }],
  ["ambiguous reuse", { reused: "false" }],
  ["open and paid", { code: "CHECKOUT_PAID" }],
]) {
  test("Buy Now verifies ambiguous form replies before retrying: " + reason, async t => {
    let reads = 0;
    const f = buyNowDialog(t, () => response(++reads === 1 ? emptyLookup : { ...emptyLookup, processingSessionId: "cs_prior" }),
      { createReply: () => response({ sessionId: resumedForm.sessionId, clientSecret: resumedForm.clientSecret, ...fields }) });
    f.view();
    await flush();
    f.get("address-form").onConfirm({ name: "Test" });
    f.get("rates").onSelect({ objectId: "rate", amountCents: 500 });
    await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    f.view();
    await flush();
    assert.equal(f.get("payment-panel"), undefined);
    assert.equal(reads, 2);
    assert.ok(f.view().some(n => n.props.href === "/checkout/success?session_id=cs_prior"));
    assert.deepEqual(f.navigations, []);
    assert.equal(f.requests.some(r => r.url.endsWith("/rollback")), false);
  });
}

for (const field of ["processingSessionId", "completedSessionId"]) {
  test("Buy Now excludes a secret-shaped " + field + " from links and navigation", async t => {
    const f = buyNowDialog(t, () => response({ ...emptyLookup, [field]: resumedForm.clientSecret }));
    f.view();
    await flush();
    const view = f.view();
    assert.ok(view.some(n => n.props.children === "Check again"));
    assert.equal(view.some(n => n.props.href?.includes("_secret_")), false);
    assert.deepEqual(f.navigations, []);
  });
}

for (const [reason, conflict] of [
  ["error with an empty result", { ...emptyLookup, error: "Try later" }],
  ["payable and paid", { ...resumedForm, code: "CHECKOUT_PAID" }],
  ["pickup without a form", { ...emptyLookup, pickup: true }],
  ["quantity without a form", { ...emptyLookup, quantity: 2 }],
  ...[null, "2", 0, 1.5, 100].map(quantity => ["invalid quantity " + quantity, { ...resumedForm, quantity }]),
]) {
  test("Buy Now requires another lookup on conflicting recovery: " + reason, async t => {
    const f = buyNowDialog(t, () => response(conflict));
    f.view();
    await flush();
    const view = f.view();
    assert.equal(view.some(n => ["address-form", "rates", "payment-panel"].includes(n.type)), false);
    assert.ok(view.some(n => n.props.children === "Check again"));
    assert.deepEqual(f.navigations, []);
  });
}

test("clearing the account between Buy Now submission and receipt prevents a late navigation", async t => {
  const f = buyNowDialog(t, () => response(resumedForm));
  f.view();
  await flush();
  f.get("payment-panel").onComplete();
  accountState.clearSignedOutLocalAccountState();
  assert.equal(f.view().some(n => n.props.href?.includes("session_id=")), false);
  f.unmount();
  assert.deepEqual(f.navigations, []);
  assert.equal(f.requests.some(r => r.url.endsWith("/rollback")), false);
});

for (const badSecret of ["cs_other_secret_x", "cs_test_one_secret_%2G"]) {
  test(`Buy Now refuses inconsistent payment details during creation and recovery (${badSecret})`, async t => {
    let reads = 0;
    const invalid = { ...resumedForm, clientSecret: badSecret };
    const f = buyNowDialog(t, () => response(++reads === 1 ? emptyLookup : invalid),
      { createReply: () => response(invalid) });
    f.view();
    await flush();
    f.get("address-form").onConfirm({ name: "Test" });
    f.get("rates").onSelect({ displayName: "Ground", amountCents: 6100, currency: "usd", token: "fresh" });
    await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    f.view();
    await flush();
    assert.equal(f.get("payment-panel"), undefined);
    assert.equal(reads, 2);
    assert.ok(f.view().some(n => n.props.children === "Check again"));
    assert.equal(f.requests.some(r => r.url.endsWith("/rollback")), false);
  });
}

for (const action of ["read", "save"]) {
  test("address " + action + " stops checkout when the account changes", async t => {
    const f = shipping(t, async () => response({ code: "ACCOUNT_CHANGED" }, 409), action === "read" ? null : address);
    if (action === "save") {
      chooseSave(f);
      await f.submit();
    }
    await flush();
    const content = nodes(f.render());
    assert.equal(f.requests.length, 1);
    assert.equal(new Headers(f.requests[0].headers).get("X-Checkout-Viewer"), "clerk");
    assert.ok(content.some(n => n.props.children === "Reload page"));
    assert.equal(content.some(n => n.type === "form"), false);
    assert.deepEqual(f.confirmations, []);
  });
}

for (const action of ["resume", "create"]) {
  test("Buy Now stops after an account change during " + action, async t => {
    const conflict = () => response({ code: "ACCOUNT_CHANGED" }, 409);
    const f = buyNowDialog(t, action === "resume" ? conflict : undefined, { createReply: conflict });
    f.view();
    await flush();
    if (action === "create") {
      assert.equal(f.get("address-form").viewerId, "clerk");
      f.get("address-form").onConfirm({ name: "Test" });
      f.get("rates").onSelect({ displayName: "Ground", amountCents: 6100, currency: "usd", objectId: "first", token: "old" });
      await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    }
    f.view();
    await flush();
    const content = f.view();
    assert.ok(content.some(n => n.props.children === "Reload page"));
    assert.equal(content.some(n => ["address-form", "rates", "payment-panel"].includes(n.type)), false);
    assert.equal(f.requests.length, action === "resume" ? 1 : 2);
    for (const req of f.requests) assert.equal(new Headers(req.headers).get("X-Checkout-Viewer"), "clerk");
  });
}

test("Buy Now clears a server-rejected choice and keeps only the old price for comparison", async t => {
  const f = buyNowDialog(t, undefined, {
    createReply: () => response({ code: "SHIPPING_CHANGED", error: "Please choose again." }, 422),
  });
  f.view();
  await flush();
  f.get("address-form").onConfirm({ name: "Test" });
  const button = () => f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props;
  const choice = { displayName: "Ground", amountCents: 6100, currency: "usd", estDays: null };
  f.get("rates").onSelect({ ...choice, objectId: "first", token: "old" });
  await button().onClick();
  f.view();
  await flush();
  assert.equal(f.get("rates").selectedRate, null);
  assert.deepEqual(f.get("rates").previousChoice, choice);
  assert.equal(button().disabled, true);
  await button().onClick();
  assert.equal(f.requests.filter(r => r.url === "/api/cart/checkout/single").length, 1);
  f.get("rates").onSelect(null);
  assert.ok(f.view().some(n => n.props.role === "alert" && n.props.children === "Please choose again."));
  f.get("rates").onSelect({ ...choice, amountCents: 27000, displayName: "Air", token: "fresh" }, true);
  assert.equal(f.view().some(n => n.props.role === "alert"), false);
  assert.equal(button().disabled, false);
});

test("Buy Now stops payment until a replacement shipping rate is chosen", async t => {
  const f = buyNowDialog(t);
  f.view();
  await flush();
  f.get("address-form").onConfirm({ name: "Test" });
  const button = () => f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props;
  f.get("rates").onSelect({ objectId: "rate", amountCents: 750 });
  assert.equal(button().disabled, false);
  f.get("rates").onSelect(null);
  assert.equal(button().disabled, true);
  const before = f.requests.length;
  await button().onClick();
  assert.equal(f.requests.length, before);
  f.get("rates").onSelect({ objectId: "rate", amountCents: 1750 });
  assert.equal(button().disabled, false);
  assert.equal(f.get("rates").selectedRate.amountCents, 1750);
});

async function startBuyNowCreation(f, rate = "ground") {
  f.view();
  await flush();
  f.get("address-form").onConfirm({ name: "Test" });
  f.get("rates").onSelect({ objectId: rate, amountCents: rate === "pickup" ? 0 : 500 });
  return f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
}

for (const [when, result] of [
  ["before return", "paid"], ["after return", "processing"], ["batched", "open"],
  ["before return", "replaced"], ["after return", "missing"], ["before return", "changed delivery"],
]) {
  test("Buy Now interrupted creation verifies a delayed reply " + when + " when " + result, async t => {
    let reads = 0;
    const status = deferred();
    const f = buyNowDialog(t, () => ++reads === 1 ? response(emptyLookup) : status.promise, {
      closeDuringCreation: true,
      createReply: () => response({ ...resumedForm, reused: when === "after return" }),
    });
    const creating = startBuyNowCreation(f, result === "open" ? "pickup" : "ground");
    await flush();
    assert.equal(f.requests.filter(r => r.url.endsWith("/single")).length, 1);
    cartHistoryEvent("pagehide");
    if (when !== "before return") {
      cartHistoryEvent("pageshow");
      if (when !== "batched") f.view();
    }
    f.creation.resolve();
    await creating;
    assert.equal(f.get("payment-panel"), undefined);
    if (when === "before return") {
      assert.equal(reads, 1);
      cartHistoryEvent("pageshow");
    }
    f.view();
    await flush();
    assert.equal(reads, 2);
    assert.equal(f.get("rates"), undefined);
    assert.equal(f.get("payment-panel"), undefined);
    status.resolve(response({
      open: { ...resumedForm, pickup: true },
      paid: { ...emptyLookup, completedSessionId: f.id },
      processing: { ...emptyLookup, processingSessionId: f.id },
      replaced: { ...emptyLookup, sessionId: "cs_other", clientSecret: "cs_other_secret_x" },
      missing: emptyLookup,
      "changed delivery": { ...resumedForm, pickup: true },
    }[result]));
    await flush();
    const view = f.view();
    assert.equal(!!f.get("payment-panel"), result === "open");
    assert.equal(!!f.get("pickup-summary"), result === "open");
    assert.deepEqual(f.navigations, result === "paid" ? ["/checkout/success?session_id=" + f.id] : []);
    if (result === "processing") assert.ok(view.some(n => n.props.children === "Check payment status"));
    if (["missing", "replaced", "changed delivery"].includes(result)) {
      assert.ok(view.some(n => n.props.children === "Check again"));
      assert.ok(view.some(n => n.props.href === "/checkout/success?session_id=" + f.id));
    }
    assert.equal(f.requests.filter(r => r.url.endsWith("/single")).length, 1);
    assert.ok(!f.requests.some(r => r.url.endsWith("/rollback")));
  });
}

for (const result of ["open", "paid", "expired"]) {
  test("Buy Now cached local form verifies the same payment on return: " + result, async t => {
    let reads = 0;
    const f = buyNowDialog(t, () => response(++reads === 1 || result === "expired" ? emptyLookup :
      result === "open" ? resumedForm : { ...emptyLookup, completedSessionId: f.id }));
    await startBuyNowCreation(f);
    const old = f.get("payment-panel");
    const back = f.view().find(n => n.props.children === "← Back to shipping").props.onClick;
    cartHistoryEvent("pagehide");
    old.onComplete();
    back();
    assert.equal(f.get("payment-panel"), undefined);
    assert.equal(reads, 1);
    assert.ok(!f.requests.some(r => r.url.endsWith("/rollback")));
    cartHistoryEvent("pageshow");
    f.view();
    await flush();
    const panel = f.get("payment-panel");
    assert.equal(reads, 2);
    assert.equal(!!panel, result === "open");
    old.onComplete();
    back();
    assert.deepEqual(f.navigations, result === "paid" ? ["/checkout/success?session_id=" + f.id] : []);
    assert.ok(!f.requests.some(r => r.url.endsWith("/rollback")));
    if (result === "open") {
      assert.ok(f.get("address-summary"));
      assert.equal(panel.clientSecret, old.clientSecret);
      f.view().find(n => n.props.children === "← Back to shipping").props.onClick();
      assert.equal(f.requests.filter(r => r.url.endsWith("/rollback")).length, 1);
    }
    if (result === "expired") assert.ok(f.view().some(n => n.props.children === "Check original payment"));
  });
}

for (const path of ["manual", "history", "reopen", "late reuse"]) {
  test("Buy Now retains the original delivery method across " + path, async t => {
    let reads = 0;
    const late = path === "late reuse";
    const f = buyNowDialog(t, () => {
      reads++;
      if (late && reads === 1) return response(emptyLookup);
      return response(reads === 2 ? resumedForm : { ...resumedForm, pickup: true });
    }, { closeDuringCreation: late, createReply: () => response({ ...resumedForm, reused: true }) });
    if (late) {
      const request = startBuyNowCreation(f, "pickup");
      await flush();
      f.props.onClose();
      f.view();
      f.creation.resolve();
      await request;
      f.props.isOpen = true;
    } else {
      f.view();
      await flush();
      assert.ok(f.get("pickup-summary"));
      if (path === "history") {
        cartHistoryEvent("pagehide");
        cartHistoryEvent("pageshow");
      } else {
        f.view().find(n => n.props.children === "Check payment status").props.onClick();
        if (path === "reopen") {
          f.props.onClose();
          f.view();
          f.props.isOpen = true;
        }
      }
    }
    f.view();
    await flush();
    assert.equal(reads, 2);
    assert.equal(f.get("payment-panel"), undefined);
    f.view().find(n => n.props.children === "Check again").props.onClick();
    f.view();
    await flush();
    assert.ok(f.get("payment-panel"));
    assert.ok(f.get("pickup-summary"));
    assert.ok(!f.view().some(n => n.props.children === "← Back to shipping"));
    f.unmount();
    assert.equal(reads, 3);
    assert.equal(f.requests.some(r => r.url.endsWith("/rollback")), false);
  });
}

for (const phase of ["creating", "payable", "checking"]) {
  test("Buy Now verifies a persisted pageshow even without observing pagehide while " + phase, async t => {
    const delayed = deferred();
    let reads = 0;
    const f = buyNowDialog(t, () => {
      if (++reads === 1) return phase === "checking" ? delayed.promise : response(emptyLookup);
      return response({ ...emptyLookup, completedSessionId: f.id });
    }, { closeDuringCreation: phase === "creating" });
    let creating;
    if (phase === "checking") f.view();
    else creating = startBuyNowCreation(f);
    await flush();
    const old = f.get("payment-panel");
    assert.equal(!!old, phase === "payable");
    window.dispatchEvent(new Event("pageshow"));
    assert.equal(reads, 1);
    assert.equal(!!f.get("payment-panel"), phase === "payable");
    cartHistoryEvent("pageshow");
    old?.onComplete();
    f.view();
    if (phase === "creating") assert.equal(reads, 1);
    delayed.resolve(response(resumedForm));
    f.creation.resolve();
    await creating;
    f.view();
    await flush();
    assert.equal(f.get("payment-panel"), undefined);
    assert.equal(reads, 2);
    assert.deepEqual(f.navigations, ["/checkout/success?session_id=" + f.id]);
    assert.equal(f.requests.filter(r => r.url.endsWith("/single")).length, Number(phase !== "checking"));
    assert.ok(!f.requests.some(r => r.url.endsWith("/rollback")));
  });
}

for (const result of ["confirmed", "signed out", "closed"]) {
  test("Buy Now interrupted creation respects the buyer's return when " + result, async t => {
    const f = buyNowDialog(t, undefined, {
      closeDuringCreation: true,
      createReply: () => result === "confirmed"
        ? response({ code: "CHECKOUT_PAID", sessionId: f.id }, 409)
        : response(resumedForm),
    });
    const request = startBuyNowCreation(f);
    await flush();
    cartHistoryEvent("pagehide");
    f.view();
    if (result === "signed out") accountState.clearSignedOutLocalAccountState();
    if (result === "closed") {
      f.props.onClose();
      f.view();
    }
    f.creation.resolve();
    await flush();
    const cancellations = () => f.requests.filter(r => r.url.endsWith("/rollback")).length;
    assert.equal(cancellations(), Number(result === "closed"));
    if (result === "closed") f.answerRollback({ ok: true, results: [{ sessionId: f.id, status: "restored" }] });
    await request;
    f.view();
    await flush();
    assert.deepEqual(f.navigations, []);
    cartHistoryEvent("pageshow");
    f.view();
    await flush();
    assert.equal(f.get("payment-panel"), undefined);
    assert.deepEqual(f.navigations, result === "confirmed" ? ["/checkout/success?session_id=" + f.id] : []);
    assert.equal(f.requests.filter(r => r.url.includes("/resume?")).length, 1);
    assert.equal(cancellations(), Number(result === "closed"));
  });
}

test("Buy Now browser history restore cannot replay a form after pagehide cancellation", async (t) => {
  const f = buyNowDialog(t);
  f.view();
  await flush();
  f.get("address-form").onConfirm({ name: "Test" });
  f.get("rates").onSelect({ objectId: "rate", amountCents: 500 });
  await f.view().find((n) => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
  f.view();
  await flush();
  const previousPanel = f.get("payment-panel");
  assert.ok(previousPanel);
  window.dispatchEvent(new Event("pagehide"));
  f.view();
  window.dispatchEvent(new Event("pageshow"));
  assert.equal(f.get("payment-panel"), undefined);
  previousPanel.onComplete();
  assert.deepEqual(f.navigations, []);
  f.answerRollback({ ok: false, results: [{ sessionId: f.id, status: "failed", reason: "already_paid" }] });
  await flush();
  f.view();
  assert.deepEqual(f.navigations, ["/checkout/success?session_id=" + f.id]);
});

async function buyNowBack(t, { closeDuringCreation = false } = {}) {
  const f = buyNowDialog(t, undefined, { closeDuringCreation });
  const { get, view, props, id, creation } = f;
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
    back().props.onClick();
    assert.equal(get("rates"), undefined);
  }
  assert.equal(get("payment-panel"), undefined);
  return {
    ...f, panel,
    async answer(result) {
      f.answerRollback(result);
      await creating;
      await flush();
      view();
      await flush();
      view();
    },
  };
}

// Use the real rollback route's response. Only account lookup, rate limit,
// inventory and provider calls are local substitutes.
async function rollbackReply(f, session, buyerId = "buyer") {
  const actions = [];
  const bound = { mode: "payment", livemode: false, metadata: { buyerId, checkoutReservationId: "reserved" } };
  const { POST } = loadWithStubs(source("src/app/api/cart/checkout/rollback/route.ts"), {
    "@/lib/checkoutRequest": checkoutRequest,
    "@/lib/concurrency": await import("../src/lib/concurrency.ts"),
    "@/lib/checkoutStockReservationRepairState": await import("../src/lib/checkoutStockReservationRepairState.ts"),
    zod: await import("zod"),
    "@/lib/privateResponse": await import("../src/lib/privateResponse.ts"),
    "@/lib/httpStatus": await import("../src/lib/httpStatus.ts"),
    "@/lib/requestBody": await import("../src/lib/requestBody.ts"),
    "@/lib/requestOriginGuard": await import("../src/lib/requestOriginGuard.ts"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/stripe": { stripe: { checkout: { sessions: {
      retrieve: async (id) => ({ id, ...bound, ...session }),
      expire: async (id) => {
        actions.push(["expire", id]);
        return { id, ...bound, status: "expired", payment_status: "unpaid" };
      },
    } } } },
    "@/lib/checkoutStockRestore": { restoreBuyerExpiredCheckoutStockOnce: async (input) => {
      actions.push(["restore", input.sessionId, input.buyerId]);
      return "restored";
    } },
  });
  const { body, method, headers } = f.requests.find((r) => r.url.endsWith("/rollback"));
  assert.equal(new Headers(headers).get("X-Checkout-Viewer"), "clerk");
  const res = await POST(new Request("https://example.invalid/api/cart/checkout/rollback", { body, method, headers }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.deepEqual(actions, session.status === "open" && buyerId === "buyer"
    ? [["expire", f.id], ["restore", f.id, "buyer"]] : []);
  return res;
}

for (const result of ["paid", "processing", "open", "missing", "replaced"]) {
  test("a late shared Buy Now reply gets checked without cancellation on reopen: " + result, async t => {
    let reads = 0;
    const f = buyNowDialog(t, () => {
      if (++reads === 1 || result === "missing") return response(emptyLookup);
      if (result === "paid") return response({ ...emptyLookup, completedSessionId: f.id });
      if (result === "processing") return response({ ...emptyLookup, processingSessionId: f.id });
      if (result === "replaced") return response({ ...emptyLookup, sessionId: "cs_test_new", clientSecret: "cs_test_new_secret_x" });
      return response(resumedForm);
    }, { closeDuringCreation: true, createReply: () => response({ ...resumedForm, reused: true }) });
    f.view();
    await flush();
    f.get("address-form").onConfirm({ name: "Test" });
    f.get("rates").onSelect({ objectId: "rate", amountCents: 500 });
    const creating = f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    f.props.onClose();
    f.view();
    f.props.isOpen = true;
    f.view();
    f.creation.resolve();
    await creating;
    f.view();
    await flush();
    f.view();
    assert.equal(reads, 2);
    assert.equal(f.requests.some(r => r.url.endsWith("/rollback")), false);
    assert.equal(!!f.get("payment-panel"), result === "open");
    assert.equal(f.get("rates"), undefined);
    if (result === "processing") assert.ok(f.view().some(n => n.props.children === "Check payment status"));
    if (["missing", "replaced"].includes(result)) assert.ok(f.view().some(n => n.props.children === "Check again"));
    assert.deepEqual(f.navigations, result === "paid" ? ["/checkout/success?session_id=" + f.id] : []);
  });
}

for (const code of ["CHECKOUT_PAID", "CHECKOUT_PROCESSING"]) {
  test("a Buy Now retry retains " + code + " after the server has cleared its lock", async t => {
    const f = buyNowDialog(t, undefined, {
      createReply: () => response({ code, sessionId: f.id }, 409),
    });
    f.view();
    await flush();
    f.get("address-form").onConfirm({ name: "Test" });
    f.get("rates").onSelect({ objectId: "rate", amountCents: 500 });
    await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    f.view();
    await flush();
    assert.equal(f.get("rates"), undefined);
    assert.equal(f.get("payment-panel"), undefined);
    assert.equal(f.requests.length, 2);
    if (code === "CHECKOUT_PAID") await checkBuyNowReceiptRecovery(f);
    else assert.ok(f.view().some(n => n.props.children === "Check payment status"));
  });
}

test("closing and reopening during creation retains a paid result for a late new session", async (t) => {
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
  await checkBuyNowReceiptRecovery(f);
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

for (const next of [null, "second"]) {
  test(`account clear still runs when another tab already updated the marker to ${next}`, (t) => {
    const previous = globalThis.window;
    let marker = null;
    const events = [];
    globalThis.window = {
      localStorage: {
        getItem: () => marker,
        setItem: (_key, id) => { marker = id; },
        removeItem: () => { marker = null; },
      },
      location: { reload: () => events.push("reload") },
    };
    t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
    const h = hooks();
    let auth;
    const Boundary = loadWithStubs(source("src/components/RecentlyViewedAuthBoundary.tsx"), {
      react: h.react, "@clerk/nextjs": { useUser: () => auth },
      "@/lib/recentlyViewed": recentlyViewed,
      "@/lib/localAccountState": { ...accountState, clearSignedOutLocalAccountState: () => events.push("clear") },
    }).default;
    function render(id, isLoaded = true) {
      auth = { isLoaded, isSignedIn: !!id, user: id && { id } };
      h.render(Boundary);
    }
    render(null);
    render("first");
    render(null, false);
    assert.deepEqual(events, [], "preserve the guest cart and ignore Clerk loading");
    marker = next;
    render(next);
    assert.deepEqual(events, next ? ["clear", "reload"] : ["clear"]);
    if (!next) {
      render("second");
      assert.deepEqual(events, ["clear", "reload"]);
    }
  });
}

test("account clear retires Buy Now before a delayed receipt lookup can redirect", async (t) => {
  const reply = deferred();
  const f = buyNowDialog(t, () => reply.promise);
  f.view();
  accountState.clearSignedOutLocalAccountState();
  reply.resolve(response({ ...emptyLookup, completedSessionId: f.id }));
  await flush();
  assert.deepEqual(f.navigations, []);
});

test("account clear leaves a previous buyer's Buy Now payment alone and ignores a late completion", async (t) => {
  const f = buyNowDialog(t);
  f.view();
  await flush();
  f.get("address-form").onConfirm({ name: "Test" });
  f.get("rates").onSelect({ objectId: "rate", amountCents: 500 });
  await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
  const panel = f.get("payment-panel");
  assert.ok(panel);
  accountState.clearSignedOutLocalAccountState();
  panel.onComplete();
  f.unmount();
  assert.deepEqual(f.navigations, []);
  assert.equal(f.requests.some(r => r.url.endsWith("/rollback")), false);
});

for (const [reason, query, selected, complete] of [
  ["missing option", "variant_options=oak,raw", ["raw"], false],
  ["substituted option", "variant_options=oak,raw", ["pine", "raw"], true],
  ["removed group", "variant_options=oak,raw", ["oak"], true],
  ["duplicate choice", "variant_options=oak,oak", ["oak", "raw"], true],
  ["conflicting choices", "variant_options=oak&variant_options=pine", ["oak"], true],
  ["repeated intent", "variant_options=oak&buy_now=1", ["oak"], true],
]) {
  test("Buy Now requires another click after a changed return: " + reason, t => {
    const prior = globalThis.window;
    globalThis.window = Object.assign(new EventTarget(), {
      location: new URL("https://thegrainline.com/listing/oak?buy_now=1&" + query),
      history: { replaceState: (_, __, path) => { window.location = new URL(path); } },
    });
    t.after(() => { if (prior === undefined) delete globalThis.window; else globalThis.window = prior; });
    const props = { viewerId: "clerk", signedIn: true, autoOpen: true, selectedVariantOptionIds: selected, variantSelectionComplete: complete };
    const f = fixture(t, "src/components/BuyNowButton.tsx", props, assert.fail, {
      "@/lib/localAccountState": accountState,
      "next/dynamic": { default: () => "dialog" },
      "@clerk/nextjs": { useUser: () => ({ isSignedIn: true }) },
    });
    const get = type => nodes(f.render()).find(n => n.type === type)?.props;
    get("button");
    assert.equal(window.location.searchParams.has("buy_now"), false);
    props.variantSelectionComplete = true;
    props.selectedVariantOptionIds = ["pine", "raw"];
    assert.equal(get("dialog"), undefined);
    get("button").onClick();
    assert.deepEqual(get("dialog").selectedVariantOptionIds, ["pine", "raw"]);
  });
}

test("Buy Now consumes a sign-in return once, keeping choices and the listing anchor", t => {
  const prior = globalThis.window;
  const href = "https://thegrainline.com/listing/oak?buy_now=1&variant_options=oak%2Craw&from=home#purchase";
  const replaced = [];
  globalThis.window = Object.assign(new EventTarget(), {
    location: new URL(href),
    history: { replaceState: (_, __, path) => {
      replaced.push(String(path));
      window.location = new URL(path);
    } },
  });
  t.after(() => { if (prior === undefined) delete globalThis.window; else globalThis.window = prior; });
  const props = { viewerId: "clerk", signedIn: true, autoOpen: true, selectedVariantOptionIds: ["raw", "oak"] };
  const auth = { isSignedIn: false };
  const f = fixture(t, "src/components/BuyNowButton.tsx", props, assert.fail, {
    "@/lib/localAccountState": accountState,
    "next/dynamic": { default: () => "dialog" },
    "@clerk/nextjs": { useUser: () => auth },
  });
  const dialog = () => nodes(f.render()).find(n => n.type === "dialog")?.props;
  assert.equal(dialog(), undefined);
  assert.deepEqual(replaced, []);
  auth.isSignedIn = true;
  auth.user = { id: "other" };
  assert.equal(dialog(), undefined);
  assert.deepEqual(replaced, []);
  assert.ok(nodes(f.render()).some(n => n.props.children === "Reload to update account"));
  auth.user = { id: "clerk" };
  dialog();
  assert.equal(dialog().viewerId, "clerk");
  assert.equal(dialog().isOpen, true);
  props.autoOpen = false;
  assert.equal(dialog().isOpen, true);
  dialog().onClose();
  assert.equal(dialog().isOpen, false);
  assert.equal(replaced.length, 1);
  assert.equal(new URL(replaced[0], href).href, href.replace("buy_now=1&", ""));
});

test("account clear discards even a closed Buy Now draft and honors a loaded sign-out", (t) => {
  const prior = globalThis.window;
  globalThis.window = Object.assign(new EventTarget(), { location: { pathname: "/listing", search: "" } });
  t.after(() => { if (prior === undefined) delete globalThis.window; else globalThis.window = prior; });
  const auth = {};
  const f = fixture(t, "src/components/BuyNowButton.tsx", { viewerId: "clerk", signedIn: true }, assert.fail, {
    "@/lib/localAccountState": accountState,
    "next/dynamic": { default: () => "dialog" },
    "@clerk/nextjs": { useUser: () => auth },
    "@/lib/internalReturnUrl": { signUpPathForRedirect: () => "/sign-up" },
  });
  const get = type => nodes(f.render()).find(n => n.type === type)?.props;
  get("button").onClick();
  get("dialog").onClose();
  assert.equal(get("dialog").isOpen, false);
  auth.isSignedIn = false;
  accountState.clearSignedOutLocalAccountState();
  assert.equal(get("dialog"), undefined);
  get("button").onClick();
  assert.equal(window.location.href, "/sign-up");
});

function cartScreen(t, items, lookup, edits) {
  const originalDocument = globalThis.document;
  globalThis.document = { querySelector: () => null };
  t.after(() => { if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument; });
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  globalThis.window = Object.assign(new EventTarget(), { setTimeout() {} });
  const requests = [], navigation = [];
  const router = { replace: url => navigation.push(url), push: url => navigation.push(url) };
  globalThis.fetch = async (url, init) => {
    if (edits?.add && url === "/api/cart/add") return edits.add(JSON.parse(init.body), init.headers);
    if (edits?.create && url.endsWith("/checkout-seller")) return edits.create(JSON.parse(init.body), init.headers);
    if (edits?.rollback && url.endsWith("/rollback")) return edits.rollback(JSON.parse(init.body));
    if (edits && url === "/api/cart/update") return edits.update(JSON.parse(init.body), init.signal);
    if (edits && url === "/api/cart") return edits.read();
    requests.push(url);
    if (url === "/api/cart") return response({ items, checkoutAvailability: { newCheckoutEnabled: true } });
    if (url.endsWith("?open=1")) return response(edits?.banner ?? { clientSecrets: [] });
    assert.equal(url, "/api/cart/checkout/resume");
    return lookup(init);
  };
  let saved = edits?.stored ?? (edits?.gifts && { owner: "clerk", drafts: edits.gifts });
  globalThis.window.sessionStorage = {
    getItem: key => key === cartStorage.CART_GIFTS_KEY && saved ? JSON.stringify(saved) : null,
    setItem(key, value) {
      if (key !== cartStorage.CART_GIFTS_KEY) return;
      saved = JSON.parse(value);
      if (edits) edits.gifts = saved.drafts ?? saved;
    },
    removeItem(key) {
      if (key !== cartStorage.CART_GIFTS_KEY) return;
      saved = undefined;
      if (edits) edits.gifts = {};
    },
  };
  const page = hooks();
  const wrapper = hooks();
  // The wrapper owns the remount key, while each page has its own hooks.
  page.react.useLayoutEffect = page.react.useEffect;
  page.react.useReducer = wrapper.react.useReducer.bind(wrapper.react);
  const dismiss = () => {};
  const Wrapper = loadWithStubs(source("src/app/cart/page.tsx"), {
    "@/lib/shippingQuoteState": { isPickupRateObjectId },
    "@/lib/checkoutAddress": checkoutAddress,
    "@/lib/checkoutRequest": checkoutRequest,
    "@/components/CheckoutAddressSummary": { default: "address-summary", PickupSummary: "pickup-summary" },
    "@/lib/cartEvents": loadWithStubs(source("src/lib/cartEvents.ts")),
    react: page.react,
    "react-dom": { flushSync: fn => fn() },
    "react/jsx-runtime": jsx,
    "next/dynamic": { default: () => "panel" },
    "next/navigation": { useRouter: () => router, useSearchParams: () => new URLSearchParams(edits ? edits.query : "step=payment") },
    "@/lib/localAccountState": accountState,
    "@/lib/cartGiftSelection": cartGiftSelection,
    "@/lib/checkoutStockReservationRepairState": repairPolicy,
    "@/lib/useQuantitySteps": loadWithStubs(source("src/lib/useQuantitySteps.ts"), { react: page.react }),
    "@/lib/cartCheckoutHold": cartHold,
    "@/components/ShippingAddressForm": { default: "cart-address" },
    "@/components/ShippingRateSelector": { default: "cart-rates" },
    "@/components/GiftNoteSection": { default: "cart-gift" },
    "@/lib/checkoutSuccessState": checkoutSuccess,
    "@/components/Toast": { useToast: () => ({ dismiss, toast: edits?.toast ?? (() => {}) }) },
    "@/components/RollingAmount": { default: "rolling-amount" },
    "@/lib/anonymousCartMerge": guestMerge,
    "@/lib/anonymousCart": { anonymousCartLineKey, readAnonymousCartItems: () => edits?.guestItems ?? [] },
    "@/lib/money": { DEFAULT_CURRENCY: "usd", formatCurrencyCents: String },
    "@clerk/nextjs": { useUser: () => edits?.auth ?? { isLoaded: true, isSignedIn: true, user: { id: "clerk" } } },
    "@/lib/cartSessionStorage": cartStorage,
  }).default;
  const renderRoot = () => wrapper.render(Wrapper);
  const renderWrapper = () => renderRoot().props.children;
  const child = renderWrapper();
  const view = () => nodes(page.render(child.type, child.props));
  t.after(() => {
    page.unmount();
    if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  });
  return { view, navigation, requests, renderWrapper, renderRoot, page, stored: () => saved };
}

const line = { id: "line", quantity: 1, priceCents: 1500, listing: { sellerId: "maker", currency: "usd" } };
const continueButton = n => n.type === "button" && [n.props.children].flat().some(
  child => typeof child === "string" && child.trim() === "Continue to address",
);
for (const owner of ["other", "clerk", null, "legacy"]) {
  test("fresh cart document checks gift ownership before display and payment: " + owner, async t => {
    const drafts = { maker: { giftNote: "Birthday", giftWrapping: true } };
    const item = { ...line, listing: { ...line.listing, offersGiftWrapping: true, giftWrappingPriceCents: 400 } };
    const sent = [];
    const edits = {
      stored: owner === "legacy" ? drafts : { owner, drafts },
      query: "", read: () => response({ items: [item], checkoutAvailability: { newCheckoutEnabled: true } }),
      create: (body, headers) => {
        assert.equal(new Headers(headers).get("X-Checkout-Viewer"), "clerk");
        sent.push(body);
        return response({ sessionId: "cs_maker", clientSecret: "cs_maker_secret_fixture" });
      },
    };
    const f = cartScreen(t, [item], null, edits);
    f.view();
    await flush();
    const gift = f.view().find(n => n.type === "cart-gift").props;
    const keep = owner === "clerk" || owner === null;
    assert.equal(gift.giftNote, keep ? "Birthday" : "");
    assert.equal(gift.giftWrapping, keep);
    assert.deepEqual(f.stored(), keep ? { owner: "clerk", drafts } : undefined);
    await startCartPayments({ ...f, edits });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].expectedUserId, undefined);
    assert.equal(sent[0].giftNote, gift.giftNote);
    assert.equal(sent[0].reviewedAmounts.wrapCents, keep ? 400 : 0);
  });
}

test("a guest cannot inherit a signed-in note, even when the shared account marker is gone", async t => {
  const edits = {
    auth: { isLoaded: true, isSignedIn: false, user: null },
    stored: { owner: "old", drafts: { maker: { giftNote: "Private", giftWrapping: false } } },
    query: "", read: () => response({}, 401),
  };
  const f = cartScreen(t, [], null, edits);
  f.view();
  await flush();
  assert.equal(f.stored(), undefined);
  edits.auth = { isLoaded: false };
  assert.equal(f.renderWrapper(), undefined);
  edits.auth = { isLoaded: true, isSignedIn: true, user: { id: "second" } };
  assert.equal(f.renderWrapper().props.viewerId, "second");
});

test("unresolved sign-in never restores drafts or starts checkout and offers a bounded reload", t => {
  const f = cartScreen(t, [], null, { auth: { isLoaded: false } });
  const waiting = f.renderRoot();
  let timeout, cleared = false, reloads = 0;
  window.setTimeout = (run, ms) => { timeout = { run, ms }; return 7; };
  window.clearTimeout = id => { cleared = id === 7; };
  window.location = { reload() { reloads++; } };
  const h = f.page;
  h.render(waiting.type);
  assert.equal(timeout.ms, 15_000);
  timeout.run();
  const links = nodes(h.render(waiting.type));
  assert.ok(links.some(n => n.props.href === "/account/orders"));
  links.find(n => n.props.children === "Reload cart").props.onClick();
  assert.equal(reloads, 1);
  assert.deepEqual(f.requests, []);
  h.unmount();
  assert.equal(cleared, true);
});

test("cart saves edited drafts with their reviewer and drops them on sign-out", async t => {
  const edits = { query: "", read: () => response({ items: [line] }) };
  const f = cartScreen(t, [line], null, edits);
  f.view();
  await flush();
  f.view().find(n => n.type === "cart-gift").props.onChange("Gift", false);
  assert.deepEqual(f.stored(), { owner: "clerk", drafts: { maker: { giftNote: "Gift", giftWrapping: false } } });
  accountState.clearSignedOutLocalAccountState();
  assert.equal(f.stored(), undefined);
});

function quantityFixture(t, update, read) {
  const initial = { ...line, listing: { ...line.listing, id: "chair", title: "Chair", maxQuantity: 5 } };
  let reads = 0;
  const render = quantity =>
    response({ items: [{ ...initial, quantity }], checkoutAvailability: { newCheckoutEnabled: true } });
  const edits = { update, query: "", read: () => (++reads === 1 ? render(1) : read(render)) };
  const f = cartScreen(t, [initial], null, edits);
  const picker = () => f.view().find(n => n.props?.["aria-label"] === "Change quantity of Chair").props;
  return { ...f, edits, picker, choose: q => picker().onChange({ target: { value: String(q) } }) };
}

test("queued quantity edits compare against the last confirmed write, even before a rerender", async t => {
  const first = deferred();
  const writes = [];
  const f = quantityFixture(t, async body => {
    writes.push([body.expectedQuantity, body.quantity]);
    return writes.length === 1 ? first.promise : response({ ok: true });
  }, render => render(writes.at(-1)[1]));
  f.view();
  await flush();
  f.choose(2);
  f.choose(3);
  first.resolve(response({ ok: true }));
  await flush();
  assert.deepEqual(writes, [[1, 2], [2, 3]]);
  assert.equal(f.picker().value, 3);
});

test("a lost cart update response refreshes the committed quantity without a second write", async t => {
  let writes = 0;
  const f = quantityFixture(
    t,
    async () => {
      writes++;
      throw new Error("offline");
    },
    render => render(2),
  );
  f.view();
  await flush();
  f.choose(2);
  await flush();
  assert.equal(f.picker().value, 2);
  assert.equal(writes, 1);
});

test("a failed refresh stops queued quantity edits until the cart is readable again", async t => {
  const first = deferred(),
    writes = [];
  let fail = true;
  const f = quantityFixture(
    t,
    async body => {
      writes.push(body.quantity);
      return first.promise;
    },
    render => (fail ? response({ error: "offline" }, 503) : render(2)),
  );
  f.view();
  await flush();
  f.choose(2);
  f.choose(3);
  assert.equal(f.picker().value, 3);
  first.resolve(response({ ok: true }));
  await flush();
  assert.deepEqual(writes, [2]);
  assert.equal(f.view().find(continueButton).props.disabled, true);
  assert.equal(f.picker().disabled, true);
  fail = false;
  f.view()
    .find(n => n.props.children === "Retry loading cart")
    .props.onClick();
  await flush();
  assert.equal(f.picker().value, 2);
  assert.equal(f.picker().disabled, false);
});

for (const conflict of [false, true]) {
  test(
    conflict
      ? "a newer server quantity cancels the queued edit"
      : "rapid presses show the draft subtotal and save just the latest queued quantity",
    async t => {
      const first = deferred(),
        writes = [];
      const f = quantityFixture(
        t,
        async body => {
          writes.push(body.quantity);
          return writes.length === 1 ? first.promise : response({ ok: true });
        },
        render => render(conflict ? 5 : writes.at(-1)),
      );
      f.view();
      await flush();
      f.choose(2);
      f.choose(3);
      f.choose(4);
      const amounts = () =>
        f
          .view()
          .filter(n => n.type === "rolling-amount")
          .map(n => n.props.cents);
      assert.deepEqual(writes, [2]);
      assert.equal(f.picker().value, 4);
      assert.equal(f.view().find(continueButton).props["aria-busy"], true);
      assert.deepEqual(amounts(), [6000, 6000]);
      first.resolve(response({ ok: true }));
      await flush();
      assert.deepEqual(writes, conflict ? [2] : [2, 4]);
      assert.equal(f.picker().value, conflict ? 5 : 4);
      assert.deepEqual(amounts(), conflict ? [7500, 7500] : [6000, 6000]);
    },
  );
}

test("a lost update and malformed cart read leave checkout blocked until retry", async t => {
  let writes = 0,
    retry = false;
  const f = quantityFixture(
    t,
    async () => {
      writes++;
      throw new Error("offline");
    },
    render => (retry ? render(2) : response({})),
  );
  f.view();
  await flush();
  f.choose(2);
  await flush();
  assert.equal(f.picker().disabled, true);
  assert.equal(f.view().find(continueButton).props.disabled, true);
  retry = true;
  f.view()
    .find(n => n.props.children === "Retry loading cart")
    .props.onClick();
  await flush();
  assert.equal(f.picker().value, 2);
  assert.equal(writes, 1);
});

test("browser Forward cannot resume shipping during a quantity save", async t => {
  const pending = deferred();
  const f = quantityFixture(
    t,
    () => pending.promise,
    render => render(2),
  );
  f.view();
  await flush();
  f.choose(2);
  f.edits.query = "step=shipping";
  f.view();
  assert.equal(f.navigation.at(-1), "/cart");
  pending.resolve(response({ ok: true }));
  await flush();
  assert.equal(f.picker().value, 2);
});

test("a stock refusal keeps the server explanation and discards extra presses", async t => {
  const writes = [];
  const f = quantityFixture(
    t,
    async body => {
      writes.push(body.quantity);
      return response({ error: "Only one chair remains." }, 409);
    },
    render => render(1),
  );
  f.view();
  await flush();
  f.choose(2);
  f.choose(3);
  await flush();
  assert.deepEqual(writes, [2]);
  assert.equal(f.picker().value, 1);
  assert.ok(f.view().some(n => n.props.children === "Only one chair remains."));
});

const paidCart = { completedSessionIds: ["cs_paid"], clientSecrets: [], processingSessions: [], shippingAddress: null };
function recentReceipt(f) {
  const link = f.view().find(n => n.props.children === "View recent receipt");
  assert.deepEqual(f.navigation, []);
  assert.equal(link.props.prefetch, false);
  return link.props.href;
}

test("a fresh payment link cannot attribute an older purchase to the current cart or erase gift drafts", async t => {
  const edits = {
    query: "step=payment",
    read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
    gifts: { shop: { giftNote: "keep", giftWrapping: false } },
  };
  const f = cartScreen(t, [line], () => response(paidCart), edits);
  f.view();
  await flush();
  assert.equal(recentReceipt(f), "/checkout/success?session_id=cs_paid");
  assert.deepEqual(edits.gifts, { shop: { giftNote: "keep", giftWrapping: false } });
  const view = f.view();
  assert.ok(view.some(n => n.props.href === "/account/orders"));
  assert.equal(view.some(n => n.type === "panel" || continueButton(n)), false);
  view.find(n => n.props.children === "Review current cart").props.onClick();
  assert.equal(f.renderWrapper().props.afterClear, true);
  assert.deepEqual(f.navigation, []);
});

for (const items of [[], [line]]) {
  test(`cart payment recovery fails closed and retries the receipt with ${items.length} remaining lines`, async t => {
    const pending = deferred();
    let attempts = 0;
    const f = cartScreen(t, items, () => ++attempts === 1 ? pending.promise : response(paidCart));
    f.view();
    await flush();
    const before = f.view();
    pending.resolve(response({ error: "Temporary failure" }, 503));
    await flush();
    const failed = f.view();
    assert.equal(before.some(continueButton), false);
    assert.equal(failed.some(continueButton), false);
    const retry = failed.find(n => n.props.children === "Check payment status");
    assert.ok(retry, "the empty or populated cart must give a way to retry the failed order lookup");
    retry.props.onClick();
    await flush();
    assert.equal(recentReceipt(f), "/checkout/success?session_id=cs_paid");
    assert.equal(f.requests.some(url => url.includes("checkout-seller")), false);
  });
}

test("account clear resets a mounted payment link to cart review without restoring the old step", async t => {
  const pending = deferred();
  const f = cartScreen(t, [line], () => pending.promise);
  f.view();
  await flush();
  accountState.clearSignedOutLocalAccountState();
  pending.resolve(response(paidCart));
  await flush();
  assert.deepEqual(f.navigation, []);
  assert.equal(f.renderWrapper().props.afterClear, true);
});

const openCart = {
  clientSecrets: [{ sellerId: "shop", sellerName: "Maker", sessionId: "cs_open", secret: "cs_open_secret_example" }],
  shippingAddress: { name: "Buyer", line1: "123 Example", city: "Austin", state: "TX", postalCode: "78701", line2: null, phone: null },
  completedSessionIds: [],
  processingSessions: [],
};
for (const [scenario, payload] of Object.entries({
  "incomplete result": {},
  "unverified address state": { ...openCart, shippingAddress: { ...openCart.shippingAddress, state: "ZZ" } },
  "hold with delivery details": { ...openCart, holdOnly: true },
  "hold with a payment secret": { ...openCart, holdOnly: true, shippingAddress: null },
  "fractional quantity": { ...openCart, clientSecrets: [{ ...openCart.clientSecrets[0], unitCount: 1.5 }] },
  "zero quantity": { ...openCart, clientSecrets: [{ ...openCart.clientSecrets[0], unitCount: 0 }] },
  "invalid pickup marker": { ...openCart, clientSecrets: [{ ...openCart.clientSecrets[0], pickup: "false" }] },
  "partial lookup": { ...openCart, verificationRequired: true },
  "unrelated credential": { ...openCart, clientSecrets: [{ ...openCart.clientSecrets[0], secret: "cs_wrong_secret_example" }] },
  "contradictory status": { ...openCart, completedSessionIds: ["cs_open"] },
  "invalid address": { ...openCart, shippingAddress: { ...openCart.shippingAddress, line2: {} } },
})) {
  test(`cart payment recovery refuses ${scenario} without offering another payment`, async t => {
    const f = cartScreen(t, [line], () => response(payload));
    f.view();
    await flush();
    const view = f.view();
    assert.ok(view.some(n => n.props.children === "Check payment status"));
    assert.equal(view.some(n => n.type === "panel"), false);
    assert.deepEqual(f.navigation, []);
  });
}

for (const processing of [false, true]) {
  test(`browser Forward cannot leave a ${processing ? "processing" : "held"} cart for a new address`, async t => {
    const entry = { sellerId: "maker", sessionId: "cs_1" };
    const edits = {
      query: "",
      read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
      banner: processing ? { clientSecrets: [], processingSessions: [entry] } : { clientSecrets: [entry] },
    };
    const f = cartScreen(t, [line], null, edits);
    f.view();
    await flush();
    const action = processing ? "Check payment status" : "Continue to payment";
    assert.ok(f.view().some(n => n.props.children === action));
    const count = f.navigation.length;
    edits.query = "step=address";
    f.view();
    assert.deepEqual(f.navigation.slice(count), ["/cart"]);
    assert.ok(f.view().some(n => n.props.children === action));
  });
}

const separateHolds = {
  verificationRequired: true, clientSecrets: [], shippingAddress: null, completedSessionIds: [],
  processingSessions: [], separateCheckouts: [
    { sellerId: "maker", sessionId: "cs_one", processing: false }, { sellerId: "second", sessionId: "cs_two", processing: false },
  ],
};

for (const processing of [false, true]) {
  test(`separate checkout recovery requires deliberate action (processing ${processing})`, async t => {
    const f = cartScreen(t, [line], () => response({ ...separateHolds,
      separateCheckouts: separateHolds.separateCheckouts.map((entry, i) => ({ ...entry, processing: processing && i === 1 })),
    }));
    f.view();
    await flush();
    const view = f.view();
    assert.equal(view.some(n => n.type === "panel" || n.props.children === "Continue to payment"), false);
    assert.ok(view.some(n => n.props.children === "Check payment status"));
    assert.equal(view.some(n => n.props.children === "Cancel open checkouts"), !processing);
    assert.ok(view.some(n => String(n.props.children).includes("separate checkouts")));
    assert.equal(view.some(n => n.props.children === "Cancel checkout"), false);
  });
}

test("cart banner cancels separate holds only on an explicit click and sends both IDs", async t => {
  const sent = [];
  const f = cartScreen(t, [line], null, {
    query: "", banner: separateHolds,
    read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
    rollback: body => {
      sent.push(body.sessionIds);
      return response({ ok: true, results: body.sessionIds.map(sessionId => ({ sessionId, status: "restored" })) });
    },
  });
  f.view();
  await flush();
  const view = f.view();
  assert.deepEqual(sent, []);
  assert.equal(view.some(n => n.props.children === "Continue to payment"), false);
  await view.find(n => n.props.children === "Cancel open checkouts").props.onClick();
  await flush();
  assert.deepEqual(sent, [["cs_one", "cs_two"]]);
  assert.ok(f.view().some(continueButton));
});

for (const reason of ["already_paid", "already_completed", "expire_failed"]) {
  test('separate checkout cancellation accounts for a concurrent result — ' + reason, async t => {
    const f = cartScreen(t, [line], null, {
      query: "", banner: separateHolds,
      read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
      rollback: () => response({ ok: false, results: [
        { sessionId: "cs_one", status: "failed", reason: "already_paid" },
        { sessionId: "cs_two", status: "failed", reason },
      ] }),
    });
    f.view();
    await flush();
    f.view().find(n => n.props.children === "Cancel open checkouts").props.onClick();
    await flush();
    const view = f.view();
    assert.equal(view.some(continueButton), false);
    assert.equal(f.navigation.some(url => url.includes("session_id")), false);
    assert.equal(f.navigation.includes("/account/orders"), reason === "already_paid");
    if (reason === "already_completed") {
      assert.ok(view.some(n => n.props.children === "Check payment status"));
      assert.equal(view.some(n => n.props.children === "Cancel open checkouts"), false);
    }
    if (reason === "expire_failed") assert.ok(view.some(n => n.props.children === "Cancel open checkouts"));
  });
}

test("unverified shared delivery details allow cleanup without offering a payment form", async t => {
  const f = cartScreen(t, [line], () => response({ ...openCart, shippingAddress: null }));
  f.view();
  await flush();
  const view = f.view();
  assert.equal(view.some(n => n.type === "panel" || n.props.children === "Continue to payment"), false);
  assert.ok(view.some(n => n.props.children === "Cancel checkout"));
  assert.ok(view.some(n => String(n.props.children).includes("confirm the payment or delivery details")));
});

test("cart payment recovery retains the verified form, then ignores completion after account clear", async t => {
  const f = cartScreen(t, [line], () => response(openCart));
  f.view();
  await flush();
  const panel = f.view().find(n => n.type === "panel");
  assert.equal(panel.props.clientSecret, "cs_open_secret_example");
  assert.ok(f.view().some(n => n.props.role === "status" && /earlier checkout/.test(n.props.children)));
  accountState.clearSignedOutLocalAccountState();
  panel.props.onComplete();
  assert.deepEqual(f.navigation, ["/cart?step=payment"]);
});

test("cart payment recovery keeps processing status visible when no cart lines remain", async t => {
  const f = cartScreen(t, [], () => response({
    ...paidCart, completedSessionIds: [], processingSessions: [{ sellerId: "shop", sessionId: "cs_processing" }],
  }));
  f.view();
  await flush();
  const view = f.view();
  assert.ok(view.some(n => n.props.children === "Check payment status"));
  assert.equal(view.some(n => n.type === "panel"), false);
});

for (const items of [[], [line]]) {
  test("a fresh payment link without a match offers an explicit way back to review, lines=" + items.length, async t => {
    let lookup = { ...paidCart, completedSessionIds: [] };
    const f = cartScreen(t, items, () => response(lookup));
    f.view();
    await flush();
    const view = f.view();
    assert.ok(!view.some(n => continueButton(n) || n.type === "panel" || n.props.children === "View recent receipt"));
    assert.ok(view.some(n => n.props.href === "/account/orders"));
    assert.ok(view.some(n => n.props.href === "/support"));
    assert.deepEqual(f.navigation, []);
    const review = view.find(n => n.props.children === "Review current cart");
    assert.ok(review);
    if (items.length) {
      lookup = paidCart;
      await view.find(n => n.props.children === "Check payment status").props.onClick();
      await flush();
      assert.equal(recentReceipt(f), "/checkout/success?session_id=cs_paid");
    } else {
      review.props.onClick();
      assert.equal(f.renderWrapper().props.afterClear, true);
    }
  });
}

test("a lost payment lookup followed by an empty retry does not silently start over", async t => {
  let count = 0;
  const f = cartScreen(t, [line], () => ++count === 1 ? response({}, 503) : response({ ...paidCart, completedSessionIds: [] }));
  f.view();
  await flush();
  await f.view().find(n => n.props.children === "Check payment status").props.onClick();
  await flush();
  const view = f.view();
  assert.ok(!view.some(continueButton));
  assert.ok(view.some(n => n.props.children === "Review current cart"));
  assert.deepEqual(f.navigation, []);
});

const nextShop = { sellerId: "other", sellerName: "Other", sessionId: "cs_next", secret: "cs_next_secret_ok" };
const twoShopCart = { ...openCart, clientSecrets: [...openCart.clientSecrets, nextShop] };
const verifiedNext = { ...openCart, completedSessionIds: ["cs_open"], clientSecrets: [nextShop] };

// Exercise the actual route and cart together. Only the dependencies at
// the edges (account, storage, provider, rate limiter, React) are simulated.
test("maker handoff through the resume route checks each shop through the ten-maker limit", async t => {
  const sessionConfigs = checkoutSellers(cartHold.MAX_CHECKOUT_MAKERS);
  for (const entry of sessionConfigs) {
    entry.reservationId = "reservation_" + entry.sellerId;
    entry.metadata = { ...delivery, cartSellerCount: String(sessionConfigs.length), checkoutReservationId: entry.reservationId };
  }
  const checked = [];
  const route = resumeRoute({
    sessionConfigs,
    destinationCheck: async (buyer, shops) => {
      assert.equal(buyer, "buyer");
      checked.push(Array.from(shops, shop => shop.sellerId));
      return true;
    },
  });
  const requests = [];
  const f = cartScreen(t, [line], init => {
    requests.push({
      cache: init.cache, redirect: init.redirect,
      headers: Object.fromEntries(new Headers(init.headers)), cancellable: !!init.signal,
    });
    return route.get("", init.headers);
  });
  f.view();
  for (const [i, session] of sessionConfigs.entries()) {
    await flush();
    const current = f.view().find(node => node.type === "panel")?.props;
    assert.equal(current?.clientSecret, session.clientSecret);
    assert.deepEqual([current.currentIndex, current.totalCount], [i + 1, sessionConfigs.length]);
    assert.deepEqual(checked[i], sessionConfigs.slice(i).map(shop => shop.sellerId));
    Object.assign(session, { status: "complete", paymentStatus: "paid" });
    current.onComplete();
    current.onComplete();
  }
  await flush();
  const params = new URL(f.navigation.at(-1), "https://example.test").searchParams;
  assert.equal(params.get("session_id"), sessionConfigs.at(-1).sessionId);
  assert.deepEqual(params.get("session_ids").split(","), sessionConfigs.slice(0, -1).map(shop => shop.sessionId));
  assert.equal(params.has("partial"), false);
  assert.equal(route.state.limiters.length, sessionConfigs.length);
  // Restore all, then verify the submitted shop and every remaining shop.
  // No last-form request and no duplicate work on a repeated callback.
  const reads = sessionConfigs.map(s => route.state.retrieved.filter(id => id === s.sessionId).length);
  assert.deepEqual(reads, sessionConfigs.map((_, i) => Math.min(i + 2, sessionConfigs.length)));
  assert.deepEqual(requests, sessionConfigs.map((_, i) => ({
    cache: "no-store", redirect: "error", cancellable: true,
    headers: { "x-checkout-viewer": "clerk", ...(i ? { "x-checkout-handoff": "1" } : {}) },
  })));
  assert.equal(route.state.logged, 0);
});

for (const change of ["reconnected", "processing", "paid with lock removed", "expired"]) {
  test("maker handoff through the resume route after " + change, async t => {
    const sessionConfigs = checkoutSellers(2);
    for (const shop of sessionConfigs) shop.metadata = { ...delivery, cartSellerCount: "2" };
    const [first, second] = sessionConfigs;
    const completedRows = [];
    let connected = true;
    const route = resumeRoute({
      sessionConfigs, completedRows,
      destinationCheck: async () => connected,
      pastSession: id => ({
        mode: "payment", ui_mode: "embedded", livemode: false, id, status: "complete", payment_status: "paid",
        metadata: { ...first.metadata, cartId: "cart", sellerId: first.sellerId, buyerId: "buyer",
          checkoutGroupId: completedRows[0].checkoutGroupId },
      }),
    });
    const f = cartScreen(t, [line], () => route.get());
    f.view();
    await flush();
    const current = f.view().find(node => node.type === "panel").props;
    assert.equal(current.clientSecret, first.clientSecret);
    first.status = "complete";
    if (change !== "processing") first.paymentStatus = "paid";
    if (change === "reconnected") connected = false;
    if (change === "expired") second.status = "expired";
    if (change === "paid with lock removed") {
      sessionConfigs.shift();
      completedRows.push({ checkoutGroupId: route.group, stripeSessionId: first.sessionId });
    }
    current.onComplete();
    await flush();
    const view = f.view();
    if (change === "reconnected") {
      assert.ok(view.some(n => n.props.children === "Cancel checkout"));
      assert.ok(view.some(n => n.props.href === "/account/orders"));
      assert.equal(view.some(n => n.type === "panel"), false);
    } else if (change === "expired") {
      assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_0&partial=1");
      assert.equal(view.some(n => n.type === "panel"), false);
    } else {
      if (change === "processing") {
        assert.equal(view.some(n => n.type === "panel" || n.props.children === "Cancel checkout"), false);
        first.paymentStatus = "paid";
        view.find(n => n.props.children === "Check payment status").props.onClick();
        await flush();
      }
      const next = f.view().find(node => node.type === "panel").props;
      assert.equal(next.clientSecret, second.clientSecret);
      next.onComplete();
      assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_1&session_ids=cs_0");
    }
    assert.equal(route.state.logged, 0);
  });
}

test("a throttled payment check explains the wait and keeps a retry without exposing the next shop", async t => {
  let reads = 0;
  const hints = [];
  const f = cartScreen(t, [line], init => {
    hints.push(new Headers(init.headers).get("X-Checkout-Handoff"));
    reads++;
    if (reads === 1) return response(twoShopCart);
    if (reads === 2) return response({ code: "RATE_LIMITED", retryAfterSeconds: 40 }, 429);
    return response(verifiedNext);
  });
  f.view();
  await flush();
  f.view().find(n => n.type === "panel").props.onComplete();
  await flush();
  const paused = f.view();
  assert.equal(paused.some(n => n.type === "panel" || continueButton(n)), false);
  assert.ok(paused.some(n => n.props.description?.includes("Wait a minute")));
  assert.ok(paused.some(n => n.props.href === "/account/orders"));
  assert.equal(reads, 2);
  paused.find(n => n.props.children === "Check payment status").props.onClick();
  await flush();
  assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, nextShop.secret);
  assert.equal(reads, 3);
  assert.deepEqual(hints, [null, "1", null]);
});

function currentStepText(view) {
  const stepBar = view.find(n => n.props.steps);
  const StepBar = loadWithStubs(source("src/components/CheckoutSteps.tsx"), { "react/jsx-runtime": jsx }).default;
  const current = nodes(StepBar(stepBar.props)).find(n => n.props["aria-current"] === "step");
  assert.equal(current.props.tabIndex, -1);
  const text = value => typeof value === "string" ? value
    : Array.isArray(value) ? value.map(text).join("")
    : value?.props ? text(value.props.children) : "";
  return text(current);
}

function captureCheckoutFocus() {
  const events = [];
  window.matchMedia = () => ({ matches: true });
  document.querySelector = () => ({
    querySelector: selector => ({
      focus: options => {
        assert.equal(options.preventScroll, true);
        events.push(selector);
      },
    }),
    scrollIntoView: options => events.push(options.behavior),
  });
  return events;
}

test("maker handoff announces each verified payment once, including a slow initial cart read", async t => {
  const rows = deferred();
  const status = deferred();
  let reads = 0;
  const f = cartScreen(t, [line], () => ++reads === 1 ? response(twoShopCart) : status.promise,
    { query: "step=payment", read: () => rows.promise });
  const events = captureCheckoutFocus();
  const step = ['[aria-current="step"]', "auto"];
  f.view();
  await flush();
  f.view();
  f.view();
  assert.deepEqual(events, [], "the cart is still a loading skeleton");
  rows.resolve(response({ items: [line] }));
  await flush();
  const first = f.view();
  assert.deepEqual(events, step);
  assert.equal(currentStepText(first), "Payment 1 of 2 for Maker");
  first.find(n => n.type === "panel").props.onComplete();
  f.view();
  assert.deepEqual(events, step, "no premature focus while checking payment");
  status.resolve(response(verifiedNext));
  await flush();
  const second = f.view();
  assert.equal(currentStepText(second), "Payment 2 of 2 for Other");
  f.view();
  assert.deepEqual(events, [...step, ...step]);
});

test("a late payment restore respects focus the buyer moved outside checkout", async t => {
  const pending = deferred();
  const f = cartScreen(t, [line], () => pending.promise);
  const events = captureCheckoutFocus();
  f.view();
  await flush();
  const cart = document.querySelector();
  document.activeElement = { id: "search" };
  document.querySelector = () => ({ ...cart, contains: () => false });
  pending.resolve(response(openCart));
  await flush();
  f.view();
  const restored = f.view();
  assert.equal(currentStepText(restored), "Payment for Maker");
  assert.deepEqual(events, []);
});

test("payment status errors and a verified retry restore focus without guessing partial progress", async t => {
  let lookup = response(twoShopCart);
  const f = cartScreen(t, [line], () => lookup);
  const events = captureCheckoutFocus();
  f.view();
  await flush();
  f.view();
  const first = f.view().find(n => n.type === "panel");
  events.length = 0;
  lookup = response({}, 429);
  first.props.onComplete();
  f.view();
  await flush();
  const failed = f.view();
  assert.deepEqual(events, ["[data-cart-notice]", "auto"]);
  assert.equal(failed.some(n => n.type === "panel"), false);
  lookup = response({ ...verifiedNext, receiptMayBePartial: true });
  failed.find(n => n.props.children === "Check payment status").props.onClick();
  f.view();
  await flush();
  const ready = f.view();
  assert.equal(currentStepText(ready), "Payment for Other");
  assert.deepEqual(events, ["[data-cart-notice]", "auto", '[aria-current="step"]', "auto"]);
});

test("maker handoff waits for a fresh check before exposing another shop", async t => {
  const pending = deferred();
  let reads = 0;
  const f = cartScreen(t, [line], () => ++reads === 1 ? response(twoShopCart) : pending.promise);
  const panel = () => f.view().find(n => n.type === "panel")?.props;
  f.view();
  await flush();
  const first = panel();
  assert.equal(first.clientSecret, openCart.clientSecrets[0].secret);
  first.onComplete();
  assert.equal(panel(), undefined);
  first.onComplete();
  assert.equal(reads, 2);
  pending.resolve(response(verifiedNext));
  await flush();
  assert.equal(panel().clientSecret, nextShop.secret);
  assert.equal(panel().currentIndex, 2);
  assert.equal(panel().totalCount, 2);
  first.onComplete();
  assert.equal(reads, 2);
  panel().onComplete();
  assert.match(f.navigation.at(-1), /^\/checkout\/success\?session_id=cs_next&session_ids=cs_open$/);
  assert.equal(reads, 2);
});

for (const pickup of [false, true]) {
  test("cart remembers delivery through a processing handoff, pickup=" + pickup, async t => {
    const shops = checkoutSellers(2);
    for (const shop of shops) shop.metadata = { ...delivery, cartSellerCount: "2", selectedRateObjectId: "ground" };
    const [first, second] = shops;
    const original = pickup ? "pickup" : "ground";
    second.metadata.selectedRateObjectId = original;
    const route = resumeRoute({ sessionConfigs: shops });
    const f = cartScreen(t, [line], init => route.get("", init.headers));
    const check = async () => {
      f.view().find(n => n.props.children === "Check payment status").props.onClick();
      await flush();
    };
    const panel = () => f.view().find(n => n.type === "panel")?.props;
    f.view();
    await flush();
    first.status = "complete";
    panel().onComplete();
    await flush();
    assert.equal(panel(), undefined);
    await check();
    first.paymentStatus = "paid";
    second.metadata.selectedRateObjectId = pickup ? "ground" : "pickup";
    await check();
    assert.equal(panel(), undefined);
    assert.ok(f.view().some(n => n.props.description?.includes("Pickup or shipping")));
    assert.ok(f.view().some(n => n.props.href === "/account/orders"));
    assert.ok(!f.view().some(n => continueButton(n) || n.props.children === "Cancel checkout"));
    second.metadata.selectedRateObjectId = original;
    await check();
    assert.equal(panel().clientSecret, second.clientSecret);
    assert.equal(f.view().some(n => n.type === "pickup-summary"), pickup);
    assert.equal(f.view().some(n => n.type === "address-summary"), !pickup);
    assert.ok(!f.requests.some(url => url.endsWith("/rollback")));
  });
}

test("maker handoff keeps a processing shop non-payable and non-cancellable", async t => {
  let lookup = twoShopCart;
  const f = cartScreen(t, [line], () => response(lookup));
  f.view();
  await flush();
  lookup = { ...twoShopCart, holdOnly: true, shippingAddress: null,
    clientSecrets: [{ sellerId: "other", sessionId: "cs_next" }],
    processingSessions: [{ sellerId: "shop", sessionId: "cs_open" }] };
  f.view().find(n => n.type === "panel").props.onComplete();
  await flush();
  const waiting = f.view();
  assert.equal(waiting.some(n => n.type === "panel" || n.props.children === "Cancel checkout"), false);
  lookup = verifiedNext;
  waiting.find(n => n.props.children === "Check payment status").props.onClick();
  await flush();
  assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, nextShop.secret);
});

test("maker handoff skips the second payment when another tab already paid it", async t => {
  let lookup = twoShopCart;
  const f = cartScreen(t, [line], () => response(lookup));
  f.view();
  await flush();
  lookup = { ...paidCart, completedSessionIds: ["cs_open", "cs_next"] };
  f.view().find(n => n.type === "panel").props.onComplete();
  await flush();
  assert.equal(f.view().some(n => n.type === "panel"), false);
  assert.match(f.navigation.at(-1), /^\/checkout\/success\?session_id=cs_next&session_ids=cs_open$/);
});

for (const [name, candidate] of [
  ["unchanged form", twoShopCart],
  ["missing submitted payment", { ...verifiedNext, completedSessionIds: [] }],
  ["different shop", { ...verifiedNext, clientSecrets: [{ ...nextShop, sellerId: "replacement" }] }],
  ["different payment", { ...verifiedNext, clientSecrets: [{ ...nextShop, sessionId: "cs_new", secret: "cs_new_secret_x" }] }],
  ["different secret", { ...verifiedNext, clientSecrets: [{ ...nextShop, secret: "cs_next_secret_changed" }] }],
  ["changed delivery", { ...verifiedNext, clientSecrets: [{ ...nextShop, pickup: true }] }],
  ["processing for a different shop", { ...openCart, clientSecrets: [nextShop],
    processingSessions: [{ sellerId: "someone", sessionId: "cs_open" }] }],
  ["separate attempts", { ...separateHolds, separateCheckouts: [
    { sellerId: "shop", sessionId: "cs_open", processing: false },
    { sellerId: "other", sessionId: "cs_next", processing: false },
  ] }],
  ["multiple paid attempts", { code: "SEPARATE_PAID_CHECKOUTS" }],
  ["status unavailable", null],
]) {
  test("maker handoff refuses " + name + " and preserves a safe retry", async t => {
    let lookup = twoShopCart;
    const f = cartScreen(t, [line], () => lookup ? response(lookup, lookup.code ? 409 : 200) : response({}, 503));
    f.view();
    await flush();
    const first = f.view().find(n => n.type === "panel").props;
    lookup = candidate;
    first.onComplete();
    await flush();
    const verify = async state => {
      const view = f.view();
      assert.equal(view.some(n => n.type === "panel" || continueButton(n)), false);
      assert.ok(view.some(n => n.props.href === "/account/orders"));
      lookup = state;
      view.find(n => n.props.children === "Check payment status").props.onClick();
      await flush();
    };
    await verify(twoShopCart);
    await verify(verifiedNext);
    assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, nextShop.secret);
    assert.equal(f.requests.some(url => url.endsWith("/rollback")), false);
  });
}

test("a processing handoff cannot adopt a replacement payment when the original clears", async t => {
  let lookup = twoShopCart;
  const f = cartScreen(t, [line], () => response(lookup));
  f.view();
  await flush();
  lookup = { ...twoShopCart, holdOnly: true, shippingAddress: null,
    clientSecrets: [{ sellerId: "other", sessionId: "cs_next" }],
    processingSessions: [{ sellerId: "shop", sessionId: "cs_open" }] };
  f.view().find(n => n.type === "panel").props.onComplete();
  await flush();
  const check = async result => {
    lookup = result;
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
  };
  for (const entry of [
    { ...nextShop, sellerId: "someone" },
    { ...nextShop, sessionId: "cs_later", secret: "cs_later_secret_ok" },
  ]) {
    await check({ ...verifiedNext, clientSecrets: [entry] });
    assert.equal(f.view().some(n => n.type === "panel" || n.props.children === "Cancel checkout"), false);
  }
  await check(verifiedNext);
  assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, nextShop.secret);
});

test("maker handoff marks an incomplete receipt if the unsubmitted sibling expired", async t => {
  let lookup = twoShopCart;
  const f = cartScreen(t, [line], () => response(lookup));
  f.view();
  await flush();
  lookup = { ...paidCart, completedSessionIds: ["cs_open"] };
  f.view().find(n => n.type === "panel").props.onComplete();
  await flush();
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_open&partial=1");
  assert.equal(f.view().some(n => n.type === "panel"), false);
});

for (const [name, initial, path] of [
  ["one maker", openCart, "/checkout/success?session_id=cs_open"],
  ["multiple makers", verifiedNext, "/checkout/success?session_id=cs_next&session_ids=cs_open"],
  ["incomplete history", { ...verifiedNext, receiptMayBePartial: true },
    "/checkout/success?session_id=cs_next&session_ids=cs_open&partial=1"],
]) {
  test("an interrupted receipt navigation offers only the original status link and orders for " + name, async t => {
    const edits = { query: "step=payment", read: () => response({ items: [line] }) };
    let reads = 0;
    const f = cartScreen(t, [line], () => { reads++; return response(initial); }, edits);
    f.view();
    await flush();
    const pay = f.view().find(n => n.type === "panel").props.onComplete;
    f.navigation.length = 0;
    pay();
    f.view();
    // Simulate Back superseding the pending Next.js transition.
    for (const query of ["step=address", "", "step=payment"]) {
      edits.query = query;
      f.view();
      const view = f.view();
      const retry = view.find(n => n.props.href === path);
      assert.ok(retry);
      assert.equal(retry.props.replace, true);
      assert.equal(retry.props.prefetch, false);
      assert.ok(view.some(n => n.props.href === "/account/orders"));
      assert.equal(view.some(n => n.type === "panel" || n.type === "cart-address" || n.type === "cart-rates"), false);
      pay();
    }
    assert.deepEqual(f.navigation, [path]);
    assert.equal(reads, 1);
  });
}

test("browser Back during the maker handoff cannot roll back the payment or leave the wrong step in history", async t => {
  const pending = deferred();
  const rollbacks = [];
  const edits = {
    query: "step=payment", read: () => response({ items: [line] }),
    rollback: body => { rollbacks.push(body); return response({}); },
  };
  let reads = 0;
  const f = cartScreen(t, [line], () => ++reads === 1 ? response(twoShopCart) : pending.promise, edits);
  f.view();
  await flush();
  const first = f.view().find(n => n.type === "panel").props;
  first.onComplete();
  edits.query = "step=shipping";
  const before = f.navigation.length;
  f.view();
  await flush();
  pending.resolve(response(verifiedNext));
  await flush();
  assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, nextShop.secret);
  assert.deepEqual(rollbacks, []);
  assert.deepEqual(f.navigation.slice(before), ["/cart?step=payment"]);
});

test("sign-out while verifying a maker handoff discards the whole reply", async t => {
  const pending = deferred();
  let reads = 0;
  const f = cartScreen(t, [line], () => ++reads === 1 ? response(twoShopCart) : pending.promise);
  f.view();
  await flush();
  const first = f.view().find(n => n.type === "panel").props;
  first.onComplete();
  accountState.clearSignedOutLocalAccountState();
  pending.resolve(response(verifiedNext));
  await flush();
  first.onComplete();
  assert.deepEqual(f.navigation, ["/cart?step=payment"]);
  assert.equal(f.renderWrapper().props.afterClear, true);
  assert.equal(reads, 2);
});

test("cart payment recovery counts each maker once even when the previous form completes twice", async t => {
  let lookup = twoShopCart;
  const f = cartScreen(t, [line], () => response(lookup));
  const panel = () => f.view().find(n => n.type === "panel")?.props;
  f.view();
  await flush();
  const first = panel();
  lookup = verifiedNext;
  first.onComplete();
  first.onComplete();
  await flush();
  const next = panel();
  assert.equal(next?.clientSecret, nextShop.secret);
  first.onComplete();
  next.onComplete();
  next.onComplete();
  assert.deepEqual(f.navigation, [
    "/cart?step=payment",
    "/checkout/success?session_id=cs_next&session_ids=cs_open",
  ]);
});

test("a large resumed checkout bounds the receipt link and retains its last payment", async t => {
  const ids = Array.from({ length: 50 }, (_, i) => "cs_" + i + "_".repeat(249));
  const f = cartScreen(t, [], () => response({ ...paidCart, completedSessionIds: ids }));
  f.view();
  await flush();
  const params = new URL(recentReceipt(f), "https://example.test").searchParams;
  assert.equal(params.get("session_id"), ids.at(-1));
  assert.equal(params.get("partial"), "1");
  assert.ok(recentReceipt(f).length < 5500);
  assert.ok(params.get("session_ids").split(",").length <= 19);
});

for (const open of [false, true]) {
  test(`a possible gap in earlier payments survives recovery with ${open ? "one" : "no"} remaining form`, async t => {
    const f = cartScreen(t, [line], () => response({
      ...(open ? openCart : paidCart), completedSessionIds: ["cs_previous"], receiptMayBePartial: true,
    }));
    f.view();
    await flush();
    if (open) f.view().find(n => n.type === "panel").props.onComplete();
    const params = new URL(open ? f.navigation.at(-1) : recentReceipt(f), "https://example.test").searchParams;
    assert.equal(params.get("partial"), "1");
    assert.equal(params.get("session_id"), open ? "cs_open" : "cs_previous");
  });
}

for (const outcome of ["already_paid", "already_completed", "restored", "lost"]) {
  test(`cart Back and payment completion share a single decision when rollback is ${outcome}`, async t => {
    const result = deferred(), requests = [];
    const second = { sellerId: "other", sellerName: "Other", sessionId: "cs_second", secret: "cs_second_secret_example" };
    let lookup = { ...openCart, clientSecrets: [...openCart.clientSecrets, second] };
    const f = cartScreen(t, [line], () => response(lookup), {
      query: "step=payment",
      read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
      rollback: body => { requests.push(body); return result.promise; },
    });
    f.view();
    await flush();
    const view = f.view();
    const panel = view.find(n => n.type === "panel").props;
    const back = view.find(n => n.props.children === "← Back to shipping").props.onClick;
    const pending = back();
    const again = back();
    panel.onComplete();
    assert.equal(f.view().some(n => n.type === "panel" && n.props.clientSecret === second.secret), false);
    assert.deepEqual(requests, [{ sessionIds: ["cs_open", "cs_second"] }]);
    result.resolve(outcome === "lost" ? response({}, 503) : response({ ok: outcome === "restored", results: [
      { sessionId: "cs_open", ...(outcome === "restored" ? { status: "restored" } : { status: "failed", reason: outcome }) },
      { sessionId: "cs_second", status: "restored" },
    ] }));
    await Promise.all([pending, again]);
    await flush();
    f.view();
    panel.onComplete();
    assert.equal(f.navigation.length, 2);
    assert.equal(f.navigation[0], "/cart?step=payment");
    assert.ok(!f.navigation.includes("/cart?step=shipping"));
    if (outcome !== "already_paid") {
      const check = () => f.view().find(n => n.props.children === "Check payment status").props.onClick();
      lookup = { ...paidCart, completedSessionIds: [] };
      check();
      await flush();
      assert.ok(f.view().some(n => n.props.href === "/account/orders"));
      assert.equal(f.view().some(continueButton), false);
      lookup = { ...paidCart, completedSessionIds: ["cs_open"] };
      check();
      await flush();
    }
    assert.equal(f.view().some(n => n.type === "panel"), false);
    assert.match(f.navigation.at(-1), /^\/checkout\/success\?session_id=cs_open/);
    assert.equal(new URL(f.navigation.at(-1), "https://example.com").searchParams.get("partial"), "1");
  });
}

test("a different open session cannot replace a processing payment during recovery", async t => {
  let lookup = { ...paidCart, completedSessionIds: [], processingSessions: [{ sellerId: "shop", sessionId: "cs_pending" }] };
  const f = cartScreen(t, [line], () => response(lookup));
  f.view();
  await flush();
  const check = () => f.view().find(n => n.props.children === "Check payment status").props.onClick();
  lookup = openCart;
  check();
  await flush();
  assert.equal(f.view().some(n => n.type === "panel"), false);
  assert.ok(f.view().some(n => n.props.href === "/account/orders"));
  lookup = { ...paidCart, completedSessionIds: ["cs_pending"] };
  check();
  await flush();
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_pending");
});

for (const sameMaker of [true, false]) {
  test(`cart never adds different currencies into one subtotal (same maker: ${sameMaker})`, async t => {
    const items = [line, { ...line, id: "other", priceCents: 2700,
      listing: { ...line.listing, currency: "cad", sellerId: sameMaker ? line.listing.sellerId : "other" } }];
    const edits = {
      query: "", read: () => response({ items, checkoutAvailability: { newCheckoutEnabled: true } }),
    };
    const f = cartScreen(t, items, null, edits);
    f.view();
    await flush();
    const tree = f.view();
    assert.equal(tree.find(continueButton).props.disabled, true);
    const amounts = tree.filter(n => n.type === "rolling-amount").map(n => [n.props.currency, n.props.cents]);
    assert.ok(amounts.some(([currency, value]) => currency === "usd" && value === 1500));
    assert.ok(amounts.some(([currency, value]) => currency === "cad" && value === 2700));
    assert.ok(!amounts.some(([, value]) => value === 4200));
    edits.query = "step=address";
    f.view();
    assert.ok(f.view().some(n => n.props.children === "Review cart"));
    assert.equal(f.view().some(n => n.props.onConfirm), false);
  });
}

test("invalid shipping details focus the first error only on submission and recover field by field", async t => {
  const f = shipping(t, async () => response({ ok: true }));
  chooseSave(f);
  const form = nodes(f.render()).find(n => n.type === "form");
  const events = [];
  const input = id => nodes(f.render()).find(n => n.props.id === id).props;
  const type = (id, value) => input(id).onChange({ target: { value } });
  form.props.ref.current = {
    querySelector(selector) {
      assert.equal(selector, '[aria-invalid="true"]');
      return {
        focus: () => events.push("focus"),
        scrollIntoView: ({ block }) => events.push(block),
      };
    },
  };
  type("sa-name", "  ");
  type("sa-zip", "12");
  await f.submit();
  assert.equal(input("sa-name")["aria-invalid"], true);
  assert.equal(input("sa-zip")["aria-invalid"], true);
  type("sa-name", "Alex");
  assert.equal(input("sa-name")["aria-invalid"], false);
  assert.equal(input("sa-zip")["aria-invalid"], true);
  assert.deepEqual(events, ["focus", "center"]);
  await f.submit();
  f.render();
  assert.deepEqual(events, ["focus", "center", "focus", "center"]);
  assert.equal(f.requests.length, 0);
  type("sa-zip", "78701");
  assert.equal(input("sa-zip")["aria-invalid"], false);
  await f.submit();
  assert.equal(f.confirmations.length, 1);
  assert.equal(events.length, 4);
});

test("retrying a saved address never silently opts back into saving edits", async t => {
  let reads = 0;
  const f = shipping(t, async () => ++reads === 1 ? response({}, 503) : response(address), null);
  await flush();
  const checkbox = () => nodes(f.render()).find(n => n.props.type === "checkbox").props;
  assert.equal(checkbox().checked, false);
  checkbox().onChange({ target: { checked: true } });
  checkbox().onChange({ target: { checked: false } });
  nodes(f.render()).find(n => n.props.children === "Try again").props.onClick();
  f.render();
  await flush();
  assert.equal(checkbox().checked, false);
  nodes(f.render()).find(n => n.props.id === "sa-name").props.onChange({ target: { value: "Gift recipient" } });
  await f.submit();
  assert.equal(f.confirmations[0].name, "Gift recipient");
  assert.deepEqual(f.requests.map(r => r.method ?? "GET"), ["GET", "GET"]);
});

test("leaving the address step cancels an outstanding retry", async t => {
  const late = deferred();
  let reads = 0;
  const f = shipping(t, () => ++reads === 1 ? response({}, 503) : late.promise, null);
  await flush();
  nodes(f.render()).find(n => n.props.children === "Try again").props.onClick();
  f.render();
  f.unmount();
  assert.equal(f.requests[1].signal.aborted, true);
  const before = f.writes.length;
  late.resolve(response(address));
  await flush();
  assert.equal(f.writes.length, before);
});

test("Buy Now restores step focus after navigation without stealing focus on quote selection", async t => {
  const f = buyNowDialog(t);
  const events = [];
  const dialog = f.view().find(n => n.props.role === "dialog");
  dialog.props.ref.current = {
    querySelector(selector) {
      assert.equal(selector, '[aria-current="step"]');
      return {
        focus: () => events.push("focus"),
        scrollIntoView: ({ block }) => events.push(block),
      };
    },
  };
  await flush();
  f.get("address-form").onConfirm(address);
  f.get("rates").onSelect({ displayName: "Ground", amountCents: 12200, currency: "usd" });
  f.view();
  assert.deepEqual(events, ["focus", "nearest"]);
  f.view().find(n => n.props.children === "Change").props.onClick();
  assert.ok(f.get("address-form"));
  assert.deepEqual(events, ["focus", "nearest", "focus", "nearest"]);
});

for (const [name, next] of [
  ["only the other shop is open", openCart],
  ["only the other shop was paid", { ...paidCart, completedSessionIds: ["cs_open"] }],
  ["the pending session is reported as open", {
    ...openCart, clientSecrets: [{ ...openCart.clientSecrets[0], sessionId: "cs_wait", secret: "cs_wait_secret_example" }],
  }],
  ["other checkouts are offered for cancellation", separateHolds],
  ["one pending payment remains and another disappeared", {
    ...openCart, processingSessions: [{ sellerId: "second", sessionId: "cs_wait" }],
  }],
]) {
  test("cart keeps every processing payment on hold when " + name, async t => {
    let lookup = { ...openCart, processingSessions: [
      { sellerId: "second", sessionId: "cs_wait" },
      { sellerId: "third", sessionId: "cs_wait2" },
    ] };
    const f = cartScreen(t, [line], () => response(lookup));
    f.view();
    await flush();
    const check = async () => {
      f.view().find(n => n.props.children === "Check payment status").props.onClick();
      await flush();
    };
    lookup = next;
    await check();
    const blocked = f.view();
    assert.ok(blocked.some(n => n.props.children === "View orders"));
    assert.equal(blocked.some(n => n.type === "panel" || /^Cancel .*checkouts?$/.test(String(n.props.children))), false);
    assert.deepEqual(f.navigation, ["/cart"]);
    lookup = { ...openCart, completedSessionIds: ["cs_wait", "cs_wait2"] };
    await check();
    assert.ok(f.view().some(n => n.type === "panel" && n.props.clientSecret === "cs_open_secret_example"));
  });
}

test("a partial status refresh cannot forget a shop already paid or offer it for payment again", async t => {
  let lookup = { ...openCart, completedSessionIds: ["cs_previous"] };
  const f = cartScreen(t, [line], () => response(lookup));
  f.view();
  await flush();
  const check = async () => {
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
  };
  for (const partial of [openCart, { ...paidCart, completedSessionIds: ["cs_open"] },
    { ...openCart, clientSecrets: [{ ...openCart.clientSecrets[0], sessionId: "cs_previous", secret: "cs_previous_secret_again" }] }]) {
    lookup = partial;
    await check();
    assert.equal(f.view().some(n => n.type === "panel"), false);
    assert.deepEqual(f.navigation, ["/cart?step=payment"]);
  }
  lookup = { ...paidCart, completedSessionIds: ["cs_previous", "cs_open"] };
  await check();
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_open&session_ids=cs_previous");
});

test("restoring the cart payment page retires the cached form until the same session is verified", async t => {
  const pending = deferred();
  let reads = 0;
  const f = cartScreen(t, [line], () => ++reads === 1 ? response(openCart) : pending.promise);
  f.view();
  await flush();
  const panel = () => f.view().find(n => n.type === "panel")?.props;
  const cached = panel();
  assert.ok(cached);
  window.dispatchEvent(new Event("pageshow"));
  assert.equal(reads, 1);
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  cached.onComplete();
  assert.equal(panel(), undefined);
  assert.equal(reads, 2);
  pending.resolve(response(openCart));
  await flush();
  const fresh = panel();
  assert.equal(fresh.clientSecret, cached.clientSecret);
  cached.onComplete();
  assert.equal(f.navigation.some(url => url.includes("/checkout/success")), false);
  fresh.onComplete();
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_open");
});

test("a restored payment survives an outage without switching to an unrelated checkout or receipt", async t => {
  let lookup = response(openCart);
  const f = cartScreen(t, [line], () => lookup);
  f.view();
  await flush();
  const cached = f.view().find(n => n.type === "panel").props;
  lookup = response({}, 503);
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  await flush();
  const retry = async body => {
    lookup = response(body);
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
    cached.onComplete();
  };
  for (const other of [paidCart, separateHolds, {
    ...openCart, clientSecrets: [{ ...openCart.clientSecrets[0], sessionId: "cs_other", secret: "cs_other_secret_example" }],
  }]) {
    await retry(other);
    assert.deepEqual(f.navigation, ["/cart?step=payment"]);
    assert.equal(f.view().some(n => n.type === "panel"), false);
  }
  await retry({ ...paidCart, completedSessionIds: ["cs_open"] });
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_open");
});

const originalStatus = view => view.filter(n => n.props.href?.startsWith("/checkout/success?"));
for (const failure of ["lost", "older order", "service failure", "delivery", "handoff", "partial"]) {
  test("original cart payment remains checkable after " + failure, async t => {
    const handoff = failure === "handoff";
    const partial = failure === "partial";
    let lookup = response({
      ...(handoff ? twoShopCart : openCart),
      completedSessionIds: ["cs_earlier"],
      receiptMayBePartial: partial,
    });
    const f = cartScreen(t, [line], () => lookup);
    f.view();
    await flush();
    const before = f.view();
    const form = before.find(n => n.type === "panel").props;
    assert.equal(originalStatus(before).length, 0);
    lookup = failure === "delivery" ? response({ ...openCart, completedSessionIds: ["cs_earlier"],
      clientSecrets: [{ ...openCart.clientSecrets[0], pickup: true }] })
      : failure === "older order" ? response(paidCart)
      : failure === "lost" ? response({ ...paidCart, completedSessionIds: [] }) : response({}, 503);
    if (handoff) form.onComplete();
    else before.find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
    const retry = f.view();
    assert.deepEqual(originalStatus(retry).map(n => [n.props.href, n.props.prefetch]), [
      ["/checkout/success?session_id=cs_open&session_ids=cs_earlier" + (partial ? "&partial=1" : ""), false],
    ]);
    assert.ok(retry.some(n => n.props.href === "/account/orders"));
    assert.ok(!retry.some(n => n.type === "panel" || continueButton(n) || n.props.children === "Cancel checkout"));
    assert.deepEqual(f.navigation, ["/cart?step=payment"]);
    lookup = response({ ...paidCart, completedSessionIds: ["cs_earlier", "cs_open"] });
    retry.find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
    // When the remaining shop disappears on recheck, warn that the
    // checkout is incomplete even if both known payments are settled.
    assert.equal(f.navigation.at(-1), originalStatus(retry)[0].props.href + (handoff ? "&partial=1" : ""));
    assert.ok(!f.requests.some(url => url.endsWith("/rollback")));
  });
}

test("original cart payment uses only a single known processing session on lookup failure", async t => {
  const f = heldCartScreen(t, () => response({}, 503), null, {
    clientSecrets: [nextShop], processingSessions: [{ sellerId: "shop", sessionId: "cs_open" }],
  });
  f.view();
  await flush();
  const before = f.view();
  before.find(n => n.props.children === "Check payment status").props.onClick();
  await flush();
  assert.deepEqual(originalStatus(f.view()).map(n => n.props.href), ["/checkout/success?session_id=cs_open&partial=1"]);
});

for (const state of ["removed", "other paid", "two processing", "rate limited"]) {
  test("separate checkout after the original lock disappears, " + state, async t => {
    const shops = checkoutSellers(2);
    shops[1].metadata.checkoutGroupId = "other";
    shops[0].status = "complete";
    if (state === "two processing") shops[1].status = "complete";
    const banner = await (await resumeRoute({ sessionConfigs: shops }).get("?open=1")).json();
    shops.shift();
    if (state === "other paid") Object.assign(shops[0], { status: "complete", paymentStatus: "paid" });
    const f = heldCartScreen(t, init => state === "rate limited" ? response({}, 429)
      : resumeRoute({ sessionConfigs: shops }).get("", init.headers), null, banner);
    f.view();
    await flush();
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
    const retry = f.view();
    assert.deepEqual(originalStatus(retry).map(n => [n.props.href, n.props.prefetch]),
      state === "two processing" || state === "rate limited" ? [] :
        [["/checkout/success?session_id=cs_0&partial=1", false]]);
    assert.ok(retry.some(n => n.props.href === "/account/orders"));
    assert.ok(!retry.some(n => n.type === "panel" || /^(Cancel|Continue)/.test(String(n.props.children))));
    assert.deepEqual(f.navigation, ["/cart"]);
  });
}

test("original cart payment retains incomplete history when a form becomes a processing hold", async t => {
  let lookup = response({ ...openCart, completedSessionIds: ["cs_first"], receiptMayBePartial: true });
  const f = cartScreen(t, [line], () => lookup);
  f.view();
  await flush();
  const check = async () => {
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
  };
  lookup = response({ ...paidCart, completedSessionIds: ["cs_first"],
    processingSessions: [{ sellerId: "shop", sessionId: "cs_open" }] });
  await check();
  lookup = response({}, 503);
  await check();
  assert.deepEqual(originalStatus(f.view()).map(n => n.props.href),
    ["/checkout/success?session_id=cs_open&session_ids=cs_first&partial=1"]);
});

for (const state of ["first lookup", "multiple payments", "separate groups", "unsubmitted banner", "rate limit"]) {
  test("original cart payment cannot be guessed from " + state, async t => {
    const multiple = state === "multiple payments";
    const first = state === "first lookup";
    const limited = state === "rate limit";
    let count = 0;
    const lookup = () => response({}, limited ? 429 : 503);
    const f = first || limited
      ? cartScreen(t, [line], () => limited && ++count === 1 ? response(openCart) : lookup())
      : heldCartScreen(t, lookup, null, multiple
        ? { clientSecrets: [], processingSessions: [openCart.clientSecrets[0], nextShop] }
        : state === "separate groups" ? separateHolds : openCart);
    f.view();
    await flush();
    if (!first) {
      const action = state === "unsubmitted banner" ? "Continue to payment" : "Check payment status";
      f.view().find(n => n.props.children === action).props.onClick();
      await flush();
    }
    const retry = f.view();
    assert.ok(retry.some(n => n.props.href === "/account/orders"));
    assert.deepEqual(originalStatus(retry), []);
  });
}

test("a manual recheck retires the prior panel even when the same session remains open", async t => {
  const pending = deferred();
  const cart = { ...openCart, completedSessionIds: ["cs_first"] };
  let reads = 0;
  const f = cartScreen(t, [line], () => ++reads === 1 ? response(cart) : pending.promise);
  f.view();
  await flush();
  const view = f.view();
  const old = view.find(n => n.type === "panel").props;
  view.find(n => n.props.children === "Check payment status").props.onClick();
  assert.equal(f.view().some(n => n.type === "panel"), false);
  pending.resolve(response(cart));
  await flush();
  const current = f.view().find(n => n.type === "panel").props;
  old.onComplete();
  assert.equal(f.navigation.some(url => url.includes("/checkout/success")), false);
  current.onComplete();
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_open&session_ids=cs_first");
});

test("separate paid checkouts offer order history instead of guessing a receipt", async t => {
  const f = cartScreen(t, [], () => response({ code: "SEPARATE_PAID_CHECKOUTS" }, 409));
  f.view();
  await flush();
  const view = f.view();
  assert.ok(view.some(n => n.props.title === "You paid for separate checkouts"));
  assert.ok(view.some(n => n.props.href === "/account/orders"));
  assert.equal(view.some(n => n.type === "panel" || n.props.children === "Check payment status"), false);
  assert.deepEqual(f.navigation, []);
});

for (const [scenario, reply] of Object.entries({
  "unrecognized owner": { ok: false, results: [{ sessionId: "cs_open", status: "failed", reason: "not_found" }] },
  "contradictory restoration": { ok: true, results: [{ sessionId: "cs_open", status: "restored", reason: "already_paid" }] },
  "negative batch result": { ok: false, results: [{ sessionId: "cs_open", status: "restored" }] },
  "unrequested session": { ok: true, results: ["cs_open", "cs_other"].map(sessionId => ({ sessionId, status: "restored" })) },
  "contradictory payment": { ok: true, results: [{ sessionId: "cs_open", status: "failed", reason: "already_paid" }] },
})) {
  test("cart cancellation needs confirmed release before editing — " + scenario, async t => {
    let result = reply;
    const f = cartScreen(t, [line], null, {
      query: "", banner: openCart,
      read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
      rollback: () => response(result),
    });
    f.view();
    await flush();
    const cancel = () => f.view().find(n => n.props.children === "Cancel checkout").props.onClick();
    cancel();
    await flush();
    const view = f.view();
    assert.ok(view.some(n => n.props.children === "Cancel checkout"));
    assert.equal(view.some(n => n.type === "panel" || n.props.children === "Continue to payment" || continueButton(n)), false);
    assert.deepEqual(f.navigation, ["/cart"]);
    result = { ok: true, results: [{ sessionId: "cs_open", status: "restored" }] };
    cancel();
    await flush();
    assert.ok(f.view().some(continueButton));
  });
}

for (const action of ["Cancel checkout", "← Back to shipping"]) {
  for (const wait of [false, true]) {
    test(action + " cannot reopen a shop after mixed cancellation, intermediate wait=" + wait, async t => {
      const sent = [];
      let lookup = twoShopCart;
      const f = cartScreen(t, [line], () => response(lookup), {
        query: action === "Cancel checkout" ? "" : "step=payment",
        banner: twoShopCart,
        read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
        rollback: ({ sessionIds }) => {
          sent.push(sessionIds);
          return sent.length === 1 ? response({ ok: false, results: [
            { sessionId: "cs_next", status: "failed", reason: "expire_failed" },
            { sessionId: "cs_open", status: "failed", reason: "already_completed" },
          ] }) : response({ ok: true, results: [{ sessionId: "cs_next", status: "restored" }] });
        },
      });
      const click = async label => {
        await f.view().find(n => n.props.children === label).props.onClick();
        await flush();
      };
      f.view();
      await flush();
      const focus = captureCheckoutFocus();
      await click(action);
      f.view();
      assert.deepEqual(focus, ["[data-cart-hold]", "auto"]);
      if (wait) {
        lookup = { ...paidCart, completedSessionIds: [], holdOnly: true,
          clientSecrets: [{ sellerId: "other", sessionId: "cs_next" }],
          processingSessions: [{ sellerId: "shop", sessionId: "cs_open" }] };
        await click("Check payment status");
        assert.ok(!f.view().some(n => n.type === "panel" || n.props.children === "Cancel checkout"));
      }
      lookup = verifiedNext;
      await click("Check payment status");
      const settled = f.view();
      assert.deepEqual(focus, ["[data-cart-hold]", "auto", "[data-cart-hold]", "auto"]);
      assert.ok(settled.some(n => n.props["data-cart-hold"] && n.props.tabIndex === -1));
      assert.ok(!settled.some(n => n.type === "panel" || continueButton(n)));
      assert.ok(settled.some(n => n.props.href === "/account/orders"));
      assert.deepEqual(sent, [["cs_open", "cs_next"]]);
      await click("Cancel checkout");
      assert.deepEqual(sent, [["cs_open", "cs_next"], ["cs_next"]]);
      assert.match(f.navigation.at(-1), /^\/checkout\/success\?session_id=cs_open(&partial=1)?$/);
    });
  }
}

test("a failed cancellation cannot expand to another tab or turn into a payment when one hold expires", async t => {
  const sent = [];
  const [first, second] = separateHolds.separateCheckouts;
  let lookup = { ...separateHolds, separateCheckouts: [second, first,
    { sellerId: "new", sessionId: "cs_new", processing: false }] };
  const f = heldCartScreen(t, () => response(lookup), ({ sessionIds }) => {
    sent.push(sessionIds);
    return response({ ok: sent.length > 1, results: sessionIds.map(sessionId => sent.length === 1
      ? { sessionId, status: "failed", reason: "expire_failed" }
      : { sessionId, status: "restored" }) });
  }, separateHolds);
  const click = async label => {
    await f.view().find(n => n.props.children === label).props.onClick();
    await flush();
  };
  f.view();
  await flush();
  await click("Cancel open checkouts");
  await click("Check payment status");
  assert.ok(!f.view().some(n => n.props.children === "Cancel open checkouts" || n.type === "panel"));
  lookup = separateHolds;
  await click("Check payment status");
  lookup = { ...openCart, clientSecrets: [{ ...first, sellerName: "Maker", secret: "cs_one_secret_fixture" }] };
  await click("Check payment status");
  assert.ok(!f.view().some(n => n.type === "panel" || n.props.children === "Continue to payment"));
  await click("Cancel checkout");
  assert.deepEqual(sent, [["cs_one", "cs_two"], ["cs_one"]]);
  assert.ok(f.view().some(continueButton));
});

test("a repeated cancel sends only unresolved shops and preserves a paid shop", async t => {
  const sent = [];
  const edits = {
    gifts: { paid: { giftNote: "paid", giftWrapping: false }, done: { giftNote: "restored", giftWrapping: false }, unknown: { giftNote: "retry", giftWrapping: false } },
    query: "", banner: { clientSecrets: ["paid", "done", "unknown"].map(id => ({ sellerId: id, sessionId: "cs_" + id })) },
    read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
    rollback: ({ sessionIds }) => {
      sent.push(sessionIds);
      return sent.length === 1 ? response({ ok: false, results: [
        { sessionId: "cs_done", status: "restored" },
        { sessionId: "cs_unknown", status: "failed", reason: "expire_failed" },
        { sessionId: "cs_paid", status: "failed", reason: "already_paid" },
      ] }) : response({ ok: true, results: sessionIds.map(sessionId => ({ sessionId, status: "restored" })) });
    },
  };
  const f = cartScreen(t, [line], null, edits);
  f.view();
  await flush();
  const cancel = () => f.view().find(n => n.props.children === "Cancel checkout").props.onClick();
  cancel();
  await flush();
  assert.deepEqual(edits.gifts, { done: { giftNote: "restored", giftWrapping: false }, unknown: { giftNote: "retry", giftWrapping: false } });
  cancel();
  await flush();
  assert.deepEqual(sent, [["cs_paid", "cs_done", "cs_unknown"], ["cs_unknown"]]);
  assert.match(f.navigation.at(-1), /^\/checkout\/success\?session_id=cs_paid/);
});

test("a second cancellation click before the screen updates cannot submit the same hold twice", async t => {
  const pending = deferred();
  const requests = [];
  const f = cartScreen(t, [line], null, {
    query: "", banner: openCart,
    read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
    rollback: body => { requests.push(body); return pending.promise; },
  });
  f.view();
  await flush();
  const click = f.view().find(n => n.props.children === "Cancel checkout").props.onClick;
  click();
  click();
  pending.resolve(response({ ok: false, results: [{ sessionId: "cs_open", status: "failed", reason: "already_paid" }] }));
  await flush();
  assert.deepEqual(requests, [{ sessionIds: ["cs_open"] }]);
  assert.deepEqual(f.navigation, ["/cart", "/checkout/success?session_id=cs_open"]);
});

test("a paid maker loses its gift draft before the next form, even if checkout stops there", async t => {
  const keep = { giftNote: "second", giftWrapping: true };
  const edits = {
    query: "step=payment", read: () => response({ items: [line] }),
    gifts: { shop: { giftNote: "first", giftWrapping: true }, other: keep },
  };
  let lookup = twoShopCart;
  const f = cartScreen(t, [line], () => response(lookup), edits);
  f.view();
  await flush();
  const first = f.view().find(n => n.type === "panel").props;
  lookup = verifiedNext;
  first.onComplete();
  assert.equal(edits.gifts.shop.giftNote, "first");
  await flush();
  assert.deepEqual(edits.gifts, { other: keep });
  assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, nextShop.secret);
  assert.deepEqual(edits.gifts, { other: keep });
});

for (const processing of [true, false]) {
  test(`a status check retires only confirmed gift drafts while another payment is ${processing ? "processing" : "open"}`, async t => {
    const keep = { giftNote: "next", giftWrapping: false };
    const edits = {
      query: "step=payment", read: () => response({ items: [line] }),
      gifts: { earlier: { giftNote: "done", giftWrapping: false }, shop: keep },
    };
    const f = cartScreen(t, [line], () => response({
      ...openCart, completedSessionIds: ["cs_paid"], completedSellerIds: ["earlier"],
      ...(processing ? { shippingAddress: null, clientSecrets: [],
        processingSessions: [{ sellerId: "shop", sessionId: "cs_open" }] } : {}),
    }), edits);
    f.view();
    await flush();
    f.view();
    assert.deepEqual(edits.gifts, { shop: keep });
  });
}

test("resume group integrity blocks an older server's second form for a paid shop", async t => {
  const drafts = { shop: { giftNote: "open", giftWrapping: false }, other: { giftNote: "keep", giftWrapping: false } };
  const cancelled = [];
  const edits = {
    query: "step=payment", read: () => response({ items: [line] }), gifts: drafts,
    rollback: ({ sessionIds }) => {
      cancelled.push(sessionIds);
      return response({ ok: true, results: [{ sessionId: "cs_open", status: "restored" }] });
    },
  };
  const f = cartScreen(t, [line], () => response({
    ...openCart, completedSessionIds: ["cs_paid"], completedSellerIds: ["shop"],
  }), edits);
  f.view();
  await flush();
  const view = f.view();
  assert.ok(!view.some(n => n.type === "panel" || continueButton(n)));
  assert.ok(view.some(n => n.props.children === "View orders"));
  assert.deepEqual(edits.gifts, drafts);
  assert.deepEqual(cancelled, []);
  view.find(n => n.props.children === "Cancel checkout").props.onClick();
  await flush();
  assert.deepEqual(cancelled, [["cs_open"]]);
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_paid&partial=1");
});

test("an unrelated paid-only lookup never clears a draft even with a seller hint", async t => {
  const edits = {
    query: "step=payment", read: () => response({ items: [line] }),
    gifts: { earlier: { giftNote: "different order", giftWrapping: false } },
  };
  const f = cartScreen(t, [line], () => response({ ...paidCart, completedSellerIds: ["earlier"] }), edits);
  f.view();
  await flush();
  assert.ok(recentReceipt(f));
  assert.deepEqual(edits.gifts, { earlier: { giftNote: "different order", giftWrapping: false } });
});

test("resuming after one payment keeps shop numbering through the remaining forms", async t => {
  const last = { sellerId: "third", sellerName: "Other", sessionId: "cs_last", secret: "cs_last_secret_ok" };
  let lookup = { ...openCart, completedSessionIds: ["cs_paid"], clientSecrets: [...openCart.clientSecrets, last] };
  const f = cartScreen(t, [line], () => response(lookup));
  f.view();
  await flush();
  const panel = () => f.view().find(n => n.type === "panel").props;
  const second = panel();
  assert.deepEqual([second.currentIndex, second.totalCount], [2, 3]);
  lookup = { ...openCart, completedSessionIds: ["cs_paid", "cs_open"], clientSecrets: [last] };
  second.onComplete();
  await flush();
  const third = panel();
  assert.deepEqual([third.currentIndex, third.totalCount], [3, 3]);
  third.onComplete();
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_last&session_ids=cs_paid%2Ccs_open");
});

test("resuming with incomplete payment history avoids claiming an exact checkout total", async t => {
  const f = cartScreen(t, [line], () => response({
    ...openCart, completedSessionIds: ["cs_paid"], receiptMayBePartial: true,
  }));
  f.view();
  await flush();
  const view = f.view();
  assert.ok(view.some(n => n.props.href === "/account/orders"));
  assert.equal(view.find(n => n.type === "panel").props.totalCount, null);
});

test("multi-shop carts explain separate payments before the address step", async t => {
  const items = [line, { ...line, id: "second", listing: { ...line.listing, sellerId: "second" } }];
  const f = cartScreen(t, items, null, { query: "", read: () => response({ items }) });
  f.view();
  await flush();
  assert.ok(f.view().some(n => n.type === "p" && /pay each maker separately/i.test(String(n.props.children))));
});

test("an empty lookup after restoring an active payment cannot invite a second checkout", async t => {
  let lookup = openCart;
  const f = cartScreen(t, [line], () => response(lookup));
  f.view();
  await flush();
  const old = f.view().find(n => n.type === "panel").props;
  lookup = { ...paidCart, completedSessionIds: [] };
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  await flush();
  old.onComplete();
  const view = f.view();
  assert.ok(!view.some(n => n.type === "panel" || continueButton(n)));
  assert.ok(view.some(n => n.props.href === "/account/orders"));
  assert.deepEqual(f.navigation, ["/cart?step=payment"]);
  lookup = { ...paidCart, completedSessionIds: ["cs_open"] };
  view.find(n => n.props.children === "Check payment status").props.onClick();
  await flush();
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_open");
});

function cartHistoryEvent(name) {
  window.dispatchEvent(Object.assign(new Event(name), { persisted: true }));
}

for (const action of ["initial", "manual", "handoff", "banner"]) {
  test("cart history return discards the interrupted " + action + " read before showing a payment", async t => {
    const old = deferred(), fresh = deferred();
    const headers = [];
    const loaded = action === "manual" || action === "handoff";
    const lookup = init => {
      headers.push(init.headers);
      if (loaded && headers.length === 1) return response(action === "manual" ? { ...openCart, completedSessionIds: ["cs_first"] } : twoShopCart);
      return headers.length === (loaded ? 2 : 1) ? old.promise : fresh.promise;
    };
    const f = action === "banner" ? heldCartScreen(t, lookup) : cartScreen(t, [line], lookup);
    const panel = () => f.view().find(n => n.type === "panel")?.props;
    const button = text => f.view().find(n => n.props.children === text);
    f.view();
    await flush();
    const prior = panel();
    if (action === "manual") button("Check payment status").props.onClick();
    if (action === "banner") button("Continue to payment").props.onClick();
    if (action === "handoff") prior.onComplete();
    f.view();
    const before = [...f.navigation];
    const reads = headers.length;
    cartHistoryEvent("pagehide");
    old.resolve(response(action === "handoff" ? verifiedNext : action === "manual" ? { ...openCart, completedSessionIds: ["cs_first"] } : openCart));
    await flush();
    assert.equal(panel(), undefined);
    assert.deepEqual(f.navigation, before);
    assert.equal(headers.length, reads);
    cartHistoryEvent("pageshow");
    assert.equal(headers.length, reads + 1);
    assert.equal(headers.at(-1)?.["X-Checkout-Handoff"], undefined);
    if (action === "handoff") assert.equal(headers.at(-2)?.["X-Checkout-Handoff"], "1");
    assert.equal(panel(), undefined);
    const ids = action === "handoff" ? ["cs_open", "cs_next"] : action === "manual" ? ["cs_first", "cs_open"] : ["cs_open"];
    fresh.resolve(response({ ...paidCart, completedSessionIds: ids }));
    await flush();
    prior?.onComplete();
    if (action === "initial") {
      assert.ok(f.view().some(n => n.props.href === "/checkout/success?session_id=cs_open"));
      assert.deepEqual(f.navigation, before);
    } else {
      const receipt = action === "handoff" ? "cs_next&session_ids=cs_open" : action === "manual" ? "cs_open&session_ids=cs_first" : "cs_open";
      assert.deepEqual(f.navigation, [...before, "/checkout/success?session_id=" + receipt]);
    }
    assert.ok(!f.requests.some(url => url.endsWith("/rollback") || url.endsWith("/checkout-seller")));
  });
}

test("cart history return ignores stale payment callbacks before pageshow and verifies a fresh view", async t => {
  const fresh = deferred();
  let reads = 0;
  const f = cartScreen(t, [line], () => ++reads === 1 ? response(openCart) : fresh.promise);
  f.view();
  await flush();
  const panel = () => f.view().find(n => n.type === "panel")?.props;
  const cached = panel();
  const back = f.view().find(n => n.props.children === "← Back to shipping");
  const check = f.view().find(n => n.props.children === "Check payment status");
  cartHistoryEvent("pagehide");
  cached.onComplete();
  check?.props.onClick();
  assert.deepEqual(f.navigation, ["/cart?step=payment"]);
  assert.equal(panel(), undefined);
  assert.equal(reads, 1);
  cartHistoryEvent("pageshow");
  assert.equal(reads, 2);
  fresh.resolve(response(openCart));
  await flush();
  cached.onComplete();
  assert.equal(panel()?.clientSecret, cached.clientSecret);
  await back.props.onClick();
  assert.ok(!f.requests.some(url => url.endsWith("/rollback")));
  assert.ok(!f.navigation.some(url => url.includes("checkout/success")));
});

test("cart history return keeps fresh status pending when an older error arrives last", async t => {
  const old = deferred(), fresh = deferred();
  let reads = 0;
  const f = heldCartScreen(t, () => [old.promise, fresh.promise, response(openCart)][reads++]);
  f.view();
  await flush();
  const button = text => f.view().find(n => n.props.children === text);
  const resume = button("Continue to payment").props.onClick;
  const cancel = button("Cancel checkout").props.onClick;
  resume();
  // Simulate a restore before React commits the busy render.
  cartHistoryEvent("pagehide");
  cartHistoryEvent("pageshow");
  old.resolve(response({}, 503));
  await flush();
  assert.equal(reads, 2);
  assert.equal(button("Continue to payment"), undefined);
  resume();
  cancel();
  assert.equal(reads, 2);
  assert.ok(!f.requests.some(url => url.endsWith("/rollback")));
  fresh.resolve(response({}, 503));
  await flush();
  button("Check payment status").props.onClick();
  await flush();
  assert.equal(reads, 3);
  assert.ok(f.view().some(n => n.type === "panel"));
});

test("the first shop can recheck payment without cancelling or trusting an old callback", async t => {
  let lookup = openCart;
  const f = cartScreen(t, [line], () => response(lookup));
  f.view();
  await flush();
  const view = f.view();
  const old = view.find(n => n.type === "panel").props;
  assert.ok(view.some(n => n.props.children === "← Back to shipping"));
  lookup = { ...paidCart, processingSessions: [{ sellerId: "shop", sessionId: "cs_open" }], completedSessionIds: [] };
  const check = view.find(n => n.props.children === "Check payment status");
  assert.ok(check);
  check.props.onClick();
  old.onComplete();
  await flush();
  const pending = f.view();
  assert.ok(!pending.some(n => n.type === "panel" || continueButton(n)));
  assert.ok(pending.some(n => n.props.children === "Check payment status"));
  assert.deepEqual(f.navigation, ["/cart?step=payment", "/cart"]);
});

test("checking the first payment twice and going back cannot race cancellation", async t => {
  const pending = deferred();
  let checks = 0, cancellations = 0;
  const f = cartScreen(t, [line], () => ++checks === 1 ? response(openCart) : pending.promise, {
    query: "step=payment",
    read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
    rollback: () => { cancellations++; return response({}); },
  });
  f.view();
  await flush();
  const view = f.view();
  const check = view.find(n => n.props.children === "Check payment status").props.onClick;
  check();
  check();
  await view.find(n => n.props.children === "← Back to shipping").props.onClick();
  assert.equal(checks, 2);
  assert.equal(cancellations, 0);
  pending.resolve(response(openCart));
  await flush();
  assert.ok(f.view().some(n => n.type === "panel"));
  check();
  assert.equal(checks, 2);
});

function largeCart(t, count = 11, query = "", lookup = null) {
  const items = Array.from({ length: count }, (_, i) => ({
    ...line, id: "line" + i, priceCents: 100 + i, priceVersion: 1,
    listing: { ...line.listing, id: "piece" + i, title: "Piece " + i, sellerId: "m" + i, sellerName: "Maker " + i },
  }));
  const opened = [];
  const edits = {
    query, read: () => response({ items, checkoutAvailability: { newCheckoutEnabled: true } }),
    create: body => {
      opened.push(body);
      const sessionId = "cs_" + body.sellerId;
      return response({ sessionId, clientSecret: sessionId + "_secret_fixture" });
    },
    gifts: { m0: { giftNote: "keep", giftWrapping: false }, m1: { giftNote: "send", giftWrapping: false } },
  };
  const f = cartScreen(t, items, lookup, edits);
  const choices = () => f.view().filter(n => n.type === "input" && n.props.type === "checkbox");
  const choose = i => choices()[i].props.onChange({ currentTarget: { checked: !choices()[i].props.checked } });
  return { ...f, items, opened, edits, choices, choose };
}

test("large cart checks out only explicitly selected makers and keeps the other gift note", async t => {
  const f = largeCart(t, 11, "", () => response({
    ...openCart, completedSessionIds: ["cs_m1"],
    clientSecrets: [{ sellerId: "m10", sellerName: "Maker 10", sessionId: "cs_m10", secret: "cs_m10_secret_fixture" }],
  }));
  f.view();
  await flush();
  assert.equal(f.choices().length, 11);
  assert.equal(f.view().find(continueButton).props.disabled, true);
  f.choose(1);
  f.choose(10);
  const summary = f.view().find(n => n.props["aria-label"] === "Cart summary");
  assert.equal(amount(summary), 211);
  f.view().find(continueButton).props.onClick();
  f.view().find(n => n.type === "cart-address").props.onConfirm(openCart.shippingAddress);
  const pickers = f.view().filter(n => n.type === "cart-rates");
  assert.deepEqual(pickers.map(n => n.props.sellerId), ["m1", "m10"]);
  for (const picker of pickers) picker.props.onSelect({ objectId: "rate", amountCents: 50, currency: "usd" });
  const pay = f.view().find(n => n.type === "button" && JSON.stringify(n.props.children)?.includes("Continue to payment"));
  assert.equal(pay.props.disabled, false);
  await pay.props.onClick();
  assert.deepEqual(f.opened.map(b => b.sellerId), ["m1", "m10"]);
  for (const body of f.opened) assert.deepEqual(body.checkoutSellerIds, ["m1", "m10"]);
  assert.deepEqual(f.opened.map(b => b.reviewedAmounts.itemsCents), [101, 110]);
  assert.ok(f.opened.every(b => b.checkoutGroupId === f.opened[0].checkoutGroupId));
  assert.equal(f.opened[0].giftNote, "send");
  const first = f.view().find(n => n.type === "panel").props;
  first.onComplete();
  await flush();
  assert.deepEqual(f.edits.gifts, { m0: { giftNote: "keep", giftWrapping: false } });
  assert.equal(f.view().some(n => n.props.role === "status" && /earlier checkout/.test(n.props.children)), false);
  first.onComplete();
  f.view().find(n => n.type === "panel").props.onComplete();
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_m10&session_ids=cs_m1");
  assert.deepEqual(f.edits.gifts, { m0: { giftNote: "keep", giftWrapping: false } });
});

test("a full cart cannot select an eleventh maker or bypass selection through an address link", async t => {
  const f = largeCart(t, 50, "step=address");
  f.view();
  await flush();
  assert.ok(!f.view().some(n => n.type === "cart-address" || n.type === "cart-rates"));
  const back = f.view().find(n => n.props.children === "Review cart");
  assert.ok(back);
  back.props.onClick();
  await flush();
  for (let i = 0; i < 10; i++) f.choose(i);
  assert.equal(f.choices()[10].props.disabled, true);
  assert.equal(f.choices()[1].props.disabled, false);
  f.choose(1);
  assert.equal(f.choices()[10].props.disabled, false);
  f.choose(10);
  assert.equal(f.choices().filter(n => n.props.checked).length, 10);
});

test("ten makers still use ordinary checkout without a selection step", async t => {
  const f = largeCart(t, 10);
  f.view();
  await flush();
  assert.equal(f.choices().length, 0);
  assert.equal(f.view().find(continueButton).props.disabled, false);
  f.view().find(continueButton).props.onClick();
  f.view().find(n => n.type === "cart-address").props.onConfirm(openCart.shippingAddress);
  assert.equal(f.view().filter(n => n.type === "cart-rates").length, 10);
});

test("only selected makers can block checkout or have their changed prices accepted", async t => {
  const f = largeCart(t);
  const writes = [];
  f.edits.update = async body => { writes.push(body.cartItemId); return response({ ok: true }); };
  Object.assign(f.items[0], { priceChanged: true, livePriceVersion: 2, livePriceCents: 999 });
  Object.assign(f.items[1], { priceChanged: true, livePriceVersion: 2, livePriceCents: 999 });
  f.items[3].stockExceeded = true;
  f.view();
  await flush();
  f.choose(2);
  assert.equal(f.view().find(continueButton).props.disabled, false);
  f.choose(0);
  assert.equal(f.view().find(continueButton).props.disabled, true);
  f.view().find(n => n.props.children === "Accept updated prices").props.onClick();
  await flush();
  assert.deepEqual(writes, ["line0"]);
});

test("removing a maker does not automatically opt the rest into checkout", async t => {
  const f = largeCart(t);
  f.view();
  await flush();
  f.choose(1);
  f.view().find(continueButton).props.onClick();
  f.edits.read = () => response({ items: f.items.filter(item => item.id !== "line1") });
  f.view().find(n => n.type === "cart-address").props.onBack();
  await flush();
  assert.equal(f.choices().length, 10);
  assert.ok(f.choices().every(n => !n.props.checked));
  assert.equal(f.view().find(continueButton).props.disabled, true);
});

test("reloading a large cart cannot retain paid notes by guessing the former selection", async t => {
  const items = Array.from({ length: 11 }, (_, i) => ({
    ...line, id: "item" + i, listing: { ...line.listing, sellerId: i === 0 ? "shop" : "m" + i },
  }));
  const edits = {
    query: "step=payment",
    read: () => response({ items, checkoutAvailability: { newCheckoutEnabled: true } }),
    gifts: { shop: { giftNote: "private", giftWrapping: false } },
  };
  const f = cartScreen(t, items, () => response(openCart), edits);
  f.view();
  await flush();
  f.view().find(n => n.type === "panel").props.onComplete();
  assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_open");
  assert.deepEqual(edits.gifts, {});
});

test("two remote updates during the initial cart read cause one fresh review read", async t => {
  const pending = deferred();
  let reads = 0, channel;
  const f = cartScreen(t, [line], null, {
    query: "", read: () => ++reads === 1 ? pending.promise : response({ items: [] }),
  });
  window.BroadcastChannel = class {
    constructor() { channel = data => this.onmessage({ data }); }
    close() {}
  };
  f.view();
  assert.ok(channel);
  for (let i = 0; i < 2; i++) channel({ type: "cart:updated" });
  assert.equal(reads, 1);
  pending.resolve(response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }));
  await flush();
  f.view();
  await flush();
  assert.equal(reads, 2);
  assert.ok(!f.view().some(continueButton));
});

test("a remote cart update cannot replace a mounted payment", async t => {
  let channel, reads = 0;
  const f = cartScreen(t, [line], () => response(openCart), {
    query: "step=payment", read: () => { reads++; return response({ items: [line] }); },
  });
  window.BroadcastChannel = class {
    constructor() { channel = data => this.onmessage({ data }); }
    close() {}
  };
  f.view();
  await flush();
  const panel = f.view().find(n => n.type === "panel");
  assert.ok(panel);
  channel({ type: "cart:updated" });
  await flush();
  assert.equal(reads, 1);
  assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, panel.props.clientSecret);
});

test("a cart save in this tab does not trigger a second full review reload", async t => {
  let reads = 0;
  const f = quantityFixture(t, () => response({ ok: true }), render => {
    reads++;
    return render(2);
  });
  f.view();
  await flush();
  f.choose(2);
  await flush();
  assert.equal(f.picker().value, 2);
  await flush();
  f.view();
  assert.equal(reads, 1);
});

test("ordinary checkout keeps the reviewed makers when another tab adds a shop before payment", async t => {
  const f = largeCart(t, 2);
  f.view();
  await flush();
  f.view().find(continueButton).props.onClick();
  f.view().find(n => n.type === "cart-address").props.onConfirm(openCart.shippingAddress);
  for (const picker of f.view().filter(n => n.type === "cart-rates")) {
    picker.props.onSelect({ objectId: "rate", amountCents: 50, currency: "usd" });
  }
  const pay = f.view().find(n => n.type === "button" && JSON.stringify(n.props.children)?.includes("Continue to payment"));
  f.items.push({ ...line, id: "added", listing: { ...line.listing, sellerId: "added" } });
  await pay.props.onClick();
  assert.deepEqual(f.opened.map(body => body.checkoutSellerIds), [["m0", "m1"], ["m0", "m1"]]);
});

async function startCartPayments(f, pickup = false) {
  f.view();
  await flush();
  f.view().find(continueButton).props.onClick();
  f.edits.query = "step=address";
  f.view().find(n => n.type === "cart-address").props.onConfirm(openCart.shippingAddress);
  f.edits.query = "step=shipping";
  for (const picker of f.view().filter(n => n.type === "cart-rates")) {
    picker.props.onSelect({ objectId: pickup ? "pickup" : "rate", amountCents: pickup ? 0 : 50, currency: "usd" });
  }
  const pay = f.view().find(n => n.type === "button" && JSON.stringify(n.props.children)?.includes("Continue to payment"));
  return pay.props.onClick();
}

for (const action of ["read", "resume", "create"]) {
  test("cart stops on account change during " + action, async t => {
    const conflict = () => response({ code: "ACCOUNT_CHANGED" }, 409);
    const edits = {
      query: action === "resume" ? "step=payment" : "",
      read: action === "read" ? conflict : () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
      create: conflict,
    };
    const f = cartScreen(t, [line], conflict, edits);
    if (action === "create") await startCartPayments({ ...f, edits });
    else f.view();
    await flush();
    const content = f.view();
    assert.ok(content.some(n => n.props.title === "Your account changed"));
    assert.equal(content.some(n => ["panel", "cart-rates", "cart-address"].includes(n.type)), false);
  });
}

test("switching buyers between shops leaves the first hold with its buyer", async t => {
  const f = largeCart(t, 3);
  const dispatched = [], cancelled = [];
  const create = f.edits.create;
  f.edits.create = (body, headers) => {
    dispatched.push([body.sellerId, new Headers(headers).get("X-Checkout-Viewer")]);
    return body.sellerId === "m0" ? create(body) : response({ code: "ACCOUNT_CHANGED" }, 409);
  };
  f.edits.rollback = body => { cancelled.push(body); return response({}); };
  await startCartPayments(f);
  assert.deepEqual(dispatched, [["m0", "clerk"], ["m1", "clerk"]]);
  assert.deepEqual(cancelled, []);
  assert.ok(f.view().some(n => n.props.title === "Your account changed"));
  assert.ok(!f.view().some(n => n.type === "panel"));
});

test("cart persisted return rechecks an outstanding lookup even without a departure event", async t => {
  const pending = deferred();
  let reads = 0;
  const f = cartScreen(t, [line], () => ++reads === 1 ? pending.promise : response({ ...paidCart, completedSessionIds: ["cs_open"] }));
  f.view();
  window.dispatchEvent(new Event("pageshow"));
  assert.equal(reads, 1);
  cartHistoryEvent("pageshow");
  pending.resolve(response(openCart));
  await flush();
  assert.equal(reads, 2);
  assert.ok(!f.view().some(n => n.type === "panel"));
  assert.ok(f.view().some(n => n.props.href === "/checkout/success?session_id=cs_open"));
});

for (const timing of ["cached", "missed departure", "lost reply"]) {
  test("cart remembers delivery after " + timing, async t => {
    const pending = deferred();
    let status;
    const f = largeCart(t, timing === "missed departure" ? 2 : 1, "", () => response(status));
    const attempts = [];
    f.edits.create = body => {
      attempts.push(body.sellerId);
      return pending.promise;
    };
    const pay = startCartPayments(f, true);
    await flush();
    if (timing === "cached") cartHistoryEvent("pagehide");
    if (timing === "missed departure") cartHistoryEvent("pageshow");
    const form = { ...openCart.clientSecrets[0], sellerId: "m0" };
    pending.resolve(timing === "lost reply" ? response({}, 503) : response({ sessionId: form.sessionId, clientSecret: form.secret }));
    await pay;
    if (timing === "cached") cartHistoryEvent("pageshow");
    await flush();
    assert.deepEqual(attempts, ["m0"]);
    const check = async entry => {
      status = { ...openCart, checkoutGroupMatches: true, clientSecrets: [entry] };
      const button = f.view().find(n => n.props.children === "Check payment status");
      assert.ok(button, "a checkout with an unresolved reply needs a status check");
      button.props.onClick();
      await flush();
    };
    await check(form);
    assert.ok(!f.view().some(n => n.type === "panel"));
    await check({ ...form, pickup: true });
    assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, form.secret);
    assert.ok(f.view().some(n => n.type === "pickup-summary"));
  });
}

for (const timing of ["before next maker", "last maker", "reused before refusal"]) {
  test("cart history return checks the original sessions after interruption: " + timing, async t => {
    const refused = timing === "reused before refusal";
    const first = deferred();
    let status = openCart; // another checkout on the same account
    const f = largeCart(t, timing === "last maker" ? 1 : 2, "", () => response(status));
    const attempts = [];
    f.edits.create = body => {
      attempts.push(body.sellerId);
      return attempts.length === 1 ? first.promise : response({ error: "Unavailable" }, 409);
    };
    const paying = startCartPayments(f);
    await flush();
    assert.deepEqual(attempts, ["m0"]);
    if (!refused) cartHistoryEvent("pagehide");
    const secret = "cs_m0_secret_fixture";
    first.resolve(response({ sessionId: "cs_m0", clientSecret: secret, reused: refused }));
    await paying;
    if (!refused) cartHistoryEvent("pageshow");
    await flush();
    assert.deepEqual(attempts, refused ? ["m0", "m1"] : ["m0"]);
    const panel = () => f.view().find(n => n.type === "panel")?.props;
    const check = () => f.view().find(n => n.props.children === "Check payment status").props.onClick();
    assert.equal(panel(), undefined);
    assert.ok(!f.navigation.includes("/cart?step=payment"));
    await check();
    await flush();
    assert.equal(panel(), undefined);
    const original = { sellerId: "m0", sellerName: "Maker 0", sessionId: "cs_m0", secret };
    status = { ...openCart, clientSecrets: [{ ...original, sellerId: "different" }] };
    await check();
    await flush();
    assert.equal(panel(), undefined);
    status = { ...openCart, clientSecrets: [original] };
    await check();
    await flush();
    assert.equal(panel()?.clientSecret, secret);
    const interruptedGroup = timing === "before next maker";
    if (interruptedGroup) {
      assert.equal(panel().totalCount, null);
      assert.ok(f.view().some(n => n.props.href === "/account/orders"));
    }
    panel().onComplete();
    assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_m0" + (interruptedGroup ? "&partial=1" : ""));
    assert.ok(!f.requests.some(url => url.endsWith("/rollback")));
  });
}

for (const paid of [false, true]) {
  test("a lost first reply cannot adopt an older " + (paid ? "receipt" : "form") + " for the same maker", async t => {
    const shop = checkoutSellers(1)[0];
    shop.sellerId = "m0";
    if (paid) Object.assign(shop, { status: "complete", paymentStatus: "paid" });
    let group;
    const f = largeCart(t, 1, "", init => resumeRoute({ sessionConfigs: [shop] }).get("", init.headers));
    f.edits.create = body => {
      group = body.checkoutGroupId;
      return response({}, 503);
    };
    await startCartPayments(f);
    const check = async () => {
      f.view().find(n => n.props.children === "Check payment status").props.onClick();
      await flush();
      return f.view();
    };
    const stale = await check();
    assert.ok(!stale.some(n => n.type === "panel" || n.props.href?.startsWith("/checkout/success")));
    assert.ok(stale.some(n => n.props.href === "/account/orders"));
    shop.metadata.checkoutGroupId = group;
    const verified = await check();
    if (paid) assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_0");
    else assert.equal(verified.find(n => n.type === "panel")?.props.clientSecret, shop.clientSecret);
  });
}

test("separate checkouts cannot replace a lost cart reply or authorize cancellation", async t => {
  const original = { ...openCart.clientSecrets[0], sellerId: "m0", pickup: true };
  let status = separateHolds;
  const hints = [];
  const f = largeCart(t, 1, "", init => {
    hints.push(init.headers?.["X-Checkout-Group"]);
    return response(status);
  });
  f.edits.create = () => response({}, 503);
  await startCartPayments(f, true);
  for (status of [separateHolds, { ...openCart, clientSecrets: [original], checkoutGroupMatches: false },
    { ...openCart, clientSecrets: [original], checkoutGroupMatches: true }]) {
    const view = f.view();
    assert.ok(!view.some(n => n.type === "panel" || n.props.children === "Cancel open checkouts"));
    const check = view.find(n => n.props.children === "Check payment status");
    assert.ok(check, "the original attempt must remain available to verify");
    check.props.onClick();
    await flush();
  }
  assert.ok(hints[0]);
  assert.deepEqual(hints, Array(3).fill(hints[0]));
  assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, original.secret);
});

test("separate checkouts preserve an open cart's delivery until the other hold expires", async t => {
  const [original, other] = checkoutSellers(2);
  original.metadata.selectedRateObjectId = "pickup";
  other.metadata.checkoutGroupId = "another-attempt";
  const shops = [original];
  const f = cartScreen(t, [line], init => resumeRoute({ sessionConfigs: shops }).get("", init.headers));
  const check = async () => {
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
  };
  f.view();
  await flush();
  assert.ok(f.view().some(n => n.type === "pickup-summary"));
  shops.push(other);
  cartHistoryEvent("pageshow");
  await flush();
  assert.ok(f.view().some(n => n.props.children === "Cancel open checkouts"));
  await check();
  other.status = "expired";
  original.metadata.selectedRateObjectId = "ground";
  await check();
  assert.ok(!f.view().some(n => n.type === "panel"));
  original.metadata.selectedRateObjectId = "pickup";
  await check();
  assert.ok(f.view().some(n => n.type === "pickup-summary"));
  assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, original.clientSecret);
});

test("a missing checkout reply stays unresolved on legacy, unrelated and wrong-shop results", async t => {
  const f = largeCart(t, 1, "", () => response(status));
  f.edits.create = () => response({}, 503);
  const original = { ...openCart.clientSecrets[0], sellerId: "m0" };
  let status;
  await startCartPayments(f);
  for (status of [
    { ...openCart, clientSecrets: [original] },
    { ...openCart, clientSecrets: [original], checkoutGroupMatches: "true" },
    { ...openCart, checkoutGroupMatches: true },
    { ...paidCart, checkoutGroupMatches: false },
  ]) {
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
    assert.ok(!f.view().some(n => n.type === "panel" || n.props.href?.startsWith("/checkout/success")));
    assert.ok(!f.navigation.some(path => path.includes("session_id")));
  }
});

test("cart binds a lost pickup reply to the verified session before a processing wait", async t => {
  let group;
  const first = { sellerId: "m0", sessionId: "cs_m0" };
  const second = { sellerId: "m1", sessionId: "cs_m1" };
  let status = {
    holdOnly: true, shippingAddress: null, clientSecrets: [second],
    processingSessions: [first], completedSessionIds: [],
  };
  const headers = [];
  const f = largeCart(t, 2, "", init => {
    const hint = init.headers?.["X-Checkout-Group"];
    headers.push(hint);
    return response({ ...status, checkoutGroupMatches: hint === group });
  });
  f.edits.create = body => {
    group = body.checkoutGroupId;
    return body.sellerId === first.sellerId
      ? response({ sessionId: first.sessionId, clientSecret: "cs_m0_secret_fixture" }) : response({}, 503);
  };
  f.edits.rollback = () => response({ ok: false, results: [
    { sessionId: first.sessionId, status: "failed", reason: "already_completed" },
  ] });
  const check = async () => {
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
    return f.view().find(n => n.type === "panel")?.props;
  };
  await startCartPayments(f, true);
  assert.equal(await check(), undefined);
  assert.equal(await check(), undefined);
  assert.ok(group);
  assert.deepEqual(headers, [group, undefined]);
  const form = { ...second, sellerName: "Second maker", secret: "cs_m1_secret_fixture" };
  status = { ...openCart, completedSessionIds: [first.sessionId], clientSecrets: [form] };
  assert.equal(await check(), undefined);
  status.clientSecrets = [{ ...form, pickup: true }];
  assert.equal((await check()).clientSecret, form.secret);
  assert.ok(f.view().some(n => n.type === "pickup-summary"));
});

test("a lost second reply can still return alongside the original maker after uncertain cleanup", async t => {
  let group;
  const f = largeCart(t, 2, "", init => response({
    ...openCart, checkoutGroupMatches: init.headers?.["X-Checkout-Group"] === group,
    clientSecrets: ["m0", "m1"].map(id => ({
      sellerId: id, sellerName: id, sessionId: "cs_" + id, secret: "cs_" + id + "_secret_fixture",
    })),
  }));
  f.edits.create = body => {
    group = body.checkoutGroupId;
    return body.sellerId === "m0"
      ? response({ sessionId: "cs_m0", clientSecret: "cs_m0_secret_fixture" }) : response({}, 503);
  };
  f.edits.rollback = () => response({}, 503);
  await startCartPayments(f);
  f.view().find(n => n.props.children === "Check payment status").props.onClick();
  await flush();
  const payment = f.view().find(n => n.type === "panel")?.props;
  assert.equal(payment?.clientSecret, "cs_m0_secret_fixture");
  assert.equal(payment.totalCount, 2);
});

for (const outcome of ["restored", "unknown", "processing", "paid", "reused", "lost", "refused", "second refused", "second lost"]) {
  test(`browser Back during checkout creation waits for stock release or status: ${outcome}`, async t => {
    const second = outcome.startsWith("second");
    const f = largeCart(t, second ? 2 : 1, "", () => response({
      shippingAddress: null, clientSecrets: [], completedSessionIds: [], processingSessions: [],
    }));
    const creation = deferred(), cleanup = deferred();
    let notify;
    window.BroadcastChannel = class {
      constructor() { notify = () => this.onmessage({ data: { type: "cart:updated" } }); }
      close() {}
    };
    const events = [];
    f.edits.create = body => body.sellerId === "m0" ? creation.promise
      : response({ code: "CART_CHANGED" }, outcome === "second refused" ? 409 : 503);
    f.edits.rollback = ({ sessionIds }) => {
      events.push("release");
      assert.deepEqual(sessionIds, ["cs_m0"]);
      return cleanup.promise;
    };
    f.edits.read = () => {
      events.push("read");
      return response({ items: f.items, checkoutAvailability: { newCheckoutEnabled: true } });
    };
    const paying = startCartPayments(f);
    await flush();
    const session = response({ sessionId: "cs_m0", clientSecret: "cs_m0_secret_fixture", reused: outcome === "reused" });
    if (second) {
      creation.resolve(session);
      await flush();
      assert.deepEqual(events, ["read", "release"]);
      f.edits.query = "step=address";
      f.view();
    }
    if (second) notify();
    f.edits.query = "";
    f.view();
    await flush();
    assert.deepEqual(events, second ? ["read", "release"] : ["read"]);
    assert.ok(!f.view().some(continueButton));
    if (!second) creation.resolve(outcome === "lost" ? response({}, 503)
      : outcome === "refused" ? response({ code: "PRICE_CHANGED" }, 409) : session);
    await flush();
    const releases = !["lost", "reused", "refused"].includes(outcome);
    if (releases) {
      assert.deepEqual(events, ["read", "release"]);
      assert.ok(!f.view().some(continueButton));
      const restored = second || outcome === "restored";
      cleanup.resolve(response({ ok: restored, results: [{ sessionId: "cs_m0",
        status: restored ? "restored" : "failed",
        reason: { processing: "already_completed", paid: "already_paid" }[outcome] }] }));
    }
    await paying;
    await flush();
    const safe = ["restored", "refused", "second refused"].includes(outcome);
    f.view();
    await flush();
    assert.deepEqual(events, ["read", ...(releases ? ["release"] : []), ...(safe ? ["read"] : [])]);
    const view = f.view();
    assert.equal(view.some(continueButton), safe);
    assert.equal(view.some(n => n.props.children === "Check payment status"), !safe);
    assert.ok(!view.some(n => n.type === "panel"));
    assert.ok(!f.navigation.includes("/cart?step=payment"));
    if (!safe) {
      await view.find(n => n.props.children === "Check payment status").props.onClick();
      await flush();
      const verified = f.view();
      const unresolved = outcome === "paid" || outcome === "processing";
      assert.equal(verified.some(continueButton), !unresolved);
      assert.equal(verified.some(n => n.props.children === "Check payment status"), unresolved);
      assert.equal(events.filter(event => event === "read").length, unresolved ? 1 : 2);
    }
  });
}

test("quote conflict reloads quantities once and preserves the buyer address for a new quote", async t => {
  let reads = 0;
  const f = cartScreen(t, [line], null, {
    query: "",
    read: () => response({ items: [{ ...line, quantity: ++reads }], checkoutAvailability: { newCheckoutEnabled: true } }),
  });
  f.view();
  await flush();
  f.view().find(continueButton).props.onClick();
  f.view().find(n => n.type === "cart-address").props.onConfirm(openCart.shippingAddress);
  const first = f.view().find(n => n.type === "cart-rates").props;
  assert.equal(first.unitCount, 1);
  first.onSelect({ objectId: "old-rate", amountCents: 100, currency: "usd" });
  f.view().find(n => n.type === "cart-rates").props.onReviewCart();
  assert.ok(!f.view().some(continueButton));
  await flush();
  f.view().find(continueButton).props.onClick();
  const address = f.view().find(n => n.type === "cart-address").props;
  assert.deepEqual(address.initialAddress, openCart.shippingAddress);
  address.onConfirm(address.initialAddress);
  const next = f.view().find(n => n.type === "cart-rates").props;
  assert.equal(next.quoteBodyExtra.reviewedCart[0].quantity, 2);
  assert.equal(next.selectedRate, null);
  assert.equal(reads, 2);
});

test("history back to review waits for fresh cart data and fails closed until retry", async t => {
  let reads = 0;
  const edits = {
    query: "",
    read: () => ++reads === 2 ? response({ error: "Cart unavailable" }, 503)
      : response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
  };
  const f = cartScreen(t, [line], null, edits);
  f.view();
  await flush();
  f.view().find(continueButton).props.onClick();
  edits.query = "step=address";
  f.view().find(n => n.type === "cart-address").props.onConfirm(openCart.shippingAddress);
  edits.query = "step=shipping";
  f.view();
  edits.query = "";
  f.view();
  assert.ok(!f.view().some(continueButton));
  await flush();
  const failed = f.view();
  assert.equal(failed.find(continueButton)?.props.disabled, true);
  failed.find(n => n.props.children === "Retry loading cart").props.onClick();
  await flush();
  assert.equal(f.view().find(continueButton).props.disabled, false);
  assert.equal(reads, 3);
});

for (const outside of [false, true]) {
  test("cart status names the remaining shop and respects keyboard focus, outside=" + outside, async t => {
    const shops = checkoutSellers(2);
    shops[0].status = "complete";
    shops[1].metadata.checkoutGroupId = "second-attempt";
    const api = resumeRoute({ sessionConfigs: shops });
    const items = shops.map(({ sellerId, sellerName }, i) => ({
      ...line, id: "line" + i, listing: { ...line.listing, sellerId, sellerName },
    })).reverse();
    const lookup = deferred();
    const f = cartScreen(t, items, () => lookup.promise, {
      query: "", banner: await (await api.get("?open=1")).json(), read: () => response({ items }),
    });
    const focus = captureCheckoutFocus();
    f.view();
    await flush();
    const banner = f.view();
    assert.deepEqual(focus, [], "initial cart discovery should not take focus");
    banner.find(n => n.props.children === "Check payment status").props.onClick();
    f.view();
    if (outside) {
      const cart = document.querySelector();
      document.activeElement = { id: "search" };
      document.querySelector = () => ({ ...cart, contains: () => false });
    }
    shops[0].paymentStatus = "paid";
    lookup.resolve(await api.get("", { "X-Checkout-Separate": "1" }));
    await flush();
    const view = f.view();
    assert.deepEqual(focus, outside ? [] : ["[data-cart-hold]", "auto"]);
    const message = view.find(n => n.props["data-cart-hold"]).props.children;
    assert.match(message, /Shop 1/);
    assert.doesNotMatch(message, /Shop 0/);
    assert.ok(!view.some(n => n.props.children === "Item subtotal"));
  });
}

for (const other of ["open", "processing", "paid", "paid before continue"]) {
  test("separate status recheck after a processing shop pays alongside " + other, async t => {
    const shops = checkoutSellers(2);
    shops[0].status = "complete";
    shops[1].metadata.checkoutGroupId = "second-attempt";
    if (other === "processing" || other === "paid") shops[1].status = "complete";
    const api = resumeRoute({ sessionConfigs: shops });
    const banner = await (await api.get("?open=1")).json();
    assert.equal(banner.separateCheckouts.length, 2);
    const f = heldCartScreen(t, init => api.get("", init.headers), null, banner);
    const button = label => f.view().find(n => n.props.children === label);
    const click = async label => {
      button(label).props.onClick();
      await flush();
    };
    const panel = () => f.view().find(n => n.type === "panel")?.props;
    f.view();
    await flush();
    shops[0].paymentStatus = "paid";
    if (other === "paid") shops[1].paymentStatus = "paid";
    await click("Check payment status");
    assert.equal(panel(), undefined);
    assert.ok(button("View orders"));
    assert.deepEqual(f.navigation, ["/cart"]);
    if (other === "open" || other === "paid before continue") {
      assert.ok(button("Cancel checkout"));
      if (other === "paid before continue") {
        Object.assign(shops[1], { status: "complete", paymentStatus: "paid" });
        await click("Continue to payment");
        assert.equal(panel(), undefined);
        assert.ok(f.view().some(n => n.props.title === "You paid for separate checkouts"));
        assert.deepEqual(f.navigation, ["/cart"]);
        return;
      }
      await click("Continue to payment");
      assert.equal(panel().clientSecret, shops[1].clientSecret);
      assert.deepEqual([panel().currentIndex, panel().totalCount], [1, 1]);
      panel().onComplete();
      await flush();
      const receipt = new URL(f.navigation.at(-1), "https://example.test");
      assert.equal(receipt.searchParams.get("session_id"), "cs_1");
      assert.doesNotMatch(receipt.search, /cs_0/);
    } else {
      if (other === "processing") {
        assert.ok(!button("Continue to payment") && !button("Cancel checkout") && !button("Cancel open checkouts"));
        await click("Check payment status");
        assert.ok(f.view().some(n => n.props["data-cart-hold"] && String(n.props.children).includes("processing")));
        shops[1].paymentStatus = "paid";
        await click("Check payment status");
      }
      assert.ok(f.view().some(n => n.props.title === "You paid for separate checkouts"));
      assert.deepEqual(f.navigation, ["/cart"]);
    }
  });
}

test("cancellation across attempts retries only the failed shop after a pending shop settles", async t => {
  const shops = checkoutSellers(2);
  shops[1].metadata.checkoutGroupId = "second-attempt";
  const api = resumeRoute({ sessionConfigs: shops });
  const calls = [];
  const f = cartScreen(t, [line], init => api.get("", init.headers), {
    query: "step=payment", read: () => response({ items: [line] }),
    rollback: ({ sessionIds }) => {
      calls.push(sessionIds);
      return response(calls.length === 1 ? { ok: false, results: [
        { sessionId: "cs_0", status: "failed", reason: "already_completed" },
        { sessionId: "cs_1", status: "failed", reason: "expire_failed" },
      ] } : { ok: true, results: [{ sessionId: "cs_1", status: "restored" }] });
    },
  });
  const click = async label => {
    f.view().find(n => n.props.children === label).props.onClick();
    await flush();
  };
  f.view();
  await flush();
  await click("Cancel open checkouts");
  Object.assign(shops[0], { status: "complete", paymentStatus: "paid" });
  await click("Check payment status");
  assert.ok(!f.view().some(n => n.type === "panel" || n.props.children === "Continue to payment"));
  await click("Cancel open checkouts");
  assert.deepEqual(calls, [["cs_0", "cs_1"], ["cs_1"]]);
  assert.ok(f.view().some(n => n.props.children === "Refresh cart"));
});

function heldCartScreen(t, lookup, rollback, banner = openCart) {
  return cartScreen(t, [line], lookup, {
    query: "", banner, rollback,
    read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
  });
}

for (const kind of ["open", "processing", "separate", "retry"]) {
  test("a paid shop alongside " + kind + " holds never returns to an editable cart on cancellation", async t => {
    const processing = kind === "processing";
    const separate = kind === "separate";
    const banner = {
      ...(separate ? separateHolds : {
        clientSecrets: processing ? [] : [{ sellerId: "shop", sessionId: "cs_open" }],
        processingSessions: processing ? [{ sellerId: "shop", sessionId: "cs_open" }] : [],
      }), paymentSeen: true,
    };
    const calls = [];
    const f = heldCartScreen(t, null, ({ sessionIds }) => {
      calls.push(sessionIds);
      const retry = kind === "retry" && calls.length === 1;
      return response({ ok: !retry, results: sessionIds.map(sessionId => ({
        sessionId, status: retry ? "failed" : "restored",
      })) });
    }, banner);
    f.view();
    await flush();
    const view = f.view();
    assert.ok(view.some(n => n.props.href === "/account/orders"));
    assert.ok(view.find(n => n.props.children === "Remove").props.disabled);
    assert.ok(view.some(n => n.props.children === (processing || separate ? "Check payment status" : "Continue to payment")));
    const cancel = () => f.view().find(n => n.props.children === (separate ? "Cancel open checkouts" : "Cancel checkout"));
    if (processing) {
      assert.equal(cancel(), undefined);
      return;
    }
    cancel().props.onClick();
    await flush();
    if (kind === "retry") {
      assert.ok(f.view().some(n => n.props.href === "/account/orders"));
      cancel().props.onClick();
      await flush();
    }
    assert.deepEqual(calls, separate ? [["cs_one", "cs_two"]] : kind === "retry" ? [["cs_open"], ["cs_open"]] : [["cs_open"]]);
    const settled = f.view();
    assert.ok(settled.some(n => n.props.children === "Refresh cart"));
    assert.ok(!settled.some(n => continueButton(n) || n.type === "panel"));
    assert.ok(!f.navigation.some(url => url.includes("session_id")));
  });
}

for (const back of [false, true]) {
  test("an unrelated paid shop cannot join a resumed receipt or silently reopen shipping, back=" + back, async t => {
    let lookup = { ...openCart, paymentSeen: true };
    const sent = [];
    const f = cartScreen(t, [line], () => response(lookup), {
      query: "step=payment", read: () => response({ items: [line] }),
      rollback: ({ sessionIds }) => {
        sent.push(sessionIds);
        return response({ ok: true, results: sessionIds.map(sessionId => ({ sessionId, status: "restored" })) });
      },
    });
    f.view();
    await flush();
    lookup = openCart;
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
    const view = f.view();
    const panel = view.find(n => n.type === "panel").props;
    assert.deepEqual([panel.currentIndex, panel.totalCount], [1, 1]);
    assert.ok(view.some(n => n.props.href === "/account/orders"));
    if (back) {
      await view.find(n => n.props.children === "Cancel remaining checkout").props.onClick();
      assert.deepEqual(sent, [["cs_open"]]);
      assert.ok(f.view().some(n => n.props.children === "Refresh cart"));
      assert.equal(f.navigation.at(-1), "/cart");
    } else {
      panel.onComplete();
      assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_open");
      assert.deepEqual(sent, []);
    }
  });
}

for (const interrupted of [false, true]) {
  test("a known payment survives an empty status recheck, history return=" + interrupted, async t => {
    const stale = deferred();
    let reads = 0;
    const f = heldCartScreen(t, () => {
      if (++reads === 1 && interrupted) return stale.promise;
      return response({ ...paidCart, completedSessionIds: [] });
    }, null, { ...paidCart, completedSessionIds: [], verificationRequired: true, paymentSeen: true });
    f.view();
    await flush();
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    f.view();
    if (interrupted) {
      cartHistoryEvent("pagehide");
      cartHistoryEvent("pageshow");
      stale.resolve(response(openCart));
    }
    await flush();
    const view = f.view();
    assert.equal(reads, interrupted ? 2 : 1);
    assert.ok(view.some(n => n.props.children === "Refresh cart"));
    assert.ok(view.some(n => n.props.href === "/account/orders"));
    assert.ok(!view.some(n => n.type === "panel" || continueButton(n) || n.props.children === "Remove"));
    assert.ok(!f.navigation.some(url => url.includes("session_id")));
  });
}

for (const extra of [{}, openCart]) {
  test("older cart discovery with payment history requires rechecking before edits, open=" + !!extra.clientSecrets, async t => {
    const f = heldCartScreen(t, () => response({ ...openCart, completedSessionIds: ["cs_paid"] }), null,
      { ...paidCart, ...extra, completedSessionIds: ["cs_paid"] });
    f.view();
    await flush();
    const view = f.view();
    assert.ok(view.some(n => n.props.href === "/account/orders"));
    assert.ok(!view.some(n => n.type === "panel" || continueButton(n) || n.props.children === "Cancel checkout"));
    view.find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
    const panel = f.view().find(n => n.type === "panel").props;
    assert.equal(panel.currentIndex, 2);
    assert.equal(panel.clientSecret, openCart.clientSecrets[0].secret);
  });
}

test("paid banner still lets the buyer resume the verified remaining maker", async t => {
  const f = heldCartScreen(t, () => response({ ...openCart, completedSessionIds: ["cs_paid"] }), null,
    { paymentSeen: true, clientSecrets: [{ sellerId: "shop", sessionId: "cs_open" }] });
  f.view();
  await flush();
  f.view().find(n => n.props.children === "Continue to payment").props.onClick();
  await flush();
  const panel = f.view().find(n => n.type === "panel").props;
  assert.equal(panel.currentIndex, 2);
  assert.equal(panel.clientSecret, openCart.clientSecrets[0].secret);
});

test("direct cart entry with a paid lock offers orders and refresh without selecting a receipt", async t => {
  const f = heldCartScreen(t, () => assert.fail("unexpected recovery"), null, {
    clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
    verificationRequired: true, paidCheckout: true,
  });
  f.view();
  await flush();
  const view = f.view();
  assert.ok(view.some(n => n.props.href === "/account/orders"));
  assert.ok(view.some(n => n.props.href === "/support"));
  assert.ok(!view.some(n => n.type === "panel" || continueButton(n) ||
    n.props.children === "View recent receipt" || n.props.children === "Cancel checkout"));
  view.find(n => n.props.children === "Refresh cart").props.onClick();
  assert.equal(f.renderWrapper().props.afterClear, true);
  assert.deepEqual(f.navigation, []);
});

for (const [kind, other] of Object.entries({
  "older receipt": paidCart,
  "another open payment": { ...openCart, clientSecrets: [
    { ...openCart.clientSecrets[0], sessionId: "cs_else", secret: "cs_else_secret_x" },
  ] },
  "unrelated separate holds": separateHolds,
})) {
  test("Continue on a stale cart banner does not switch to " + kind, async t => {
    let lookup = other;
    const f = heldCartScreen(t, () => response(lookup));
    f.view();
    await flush();
    const before = [...f.navigation];
    f.view().find(n => n.props.children === "Continue to payment").props.onClick();
    await flush();
    const view = f.view();
    assert.deepEqual(f.navigation, before);
    assert.ok(!view.some(n => n.type === "panel" || n.props.children === "Cancel open checkouts"));
    lookup = { ...paidCart, completedSessionIds: ["cs_open"] };
    view.find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
    assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_open");
  });
}

for (const cancelFirst of [false, true]) {
  test("cart banner serializes Continue and Cancel before rerender, cancel first=" + cancelFirst, async t => {
    const pending = deferred();
    let reads = 0, cancels = 0;
    const f = heldCartScreen(t, () => { reads++; return pending.promise; },
      () => { cancels++; return pending.promise; });
    f.view();
    await flush();
    const view = f.view();
    const resume = view.find(n => n.props.children === "Continue to payment").props.onClick;
    const cancel = view.find(n => n.props.children === "Cancel checkout").props.onClick;
    if (cancelFirst) cancel();
    resume();
    resume();
    cancel();
    assert.deepEqual([reads, cancels], cancelFirst ? [0, 1] : [1, 0]);
    pending.resolve(response(cancelFirst ? {
      ok: true, results: [{ sessionId: "cs_open", status: "restored" }],
    } : openCart));
    await flush();
    assert.equal(f.view().some(n => n.type === "panel"), !cancelFirst);
  });
}

test("an obsolete open hold can return to a fresh cart review without cancelling anything", async t => {
  const f = heldCartScreen(t, () => response(paidCart), () => assert.fail("unexpected cancellation"));
  f.view();
  await flush();
  f.view().find(n => n.props.children === "Continue to payment").props.onClick();
  await flush();
  f.view().find(n => n.props.children === "Review current cart").props.onClick();
  assert.equal(f.renderWrapper().props.afterClear, true);
  assert.deepEqual(f.navigation, ["/cart"]);
});

test("a processing banner cannot reset to review or accept another purchase as its receipt", async t => {
  const f = heldCartScreen(t, () => response(paidCart), null, {
    clientSecrets: [], processingSessions: [{ sellerId: "shop", sessionId: "cs_open" }],
  });
  f.view();
  await flush();
  f.view().find(n => n.props.children === "Check payment status").props.onClick();
  await flush();
  const view = f.view();
  assert.ok(view.some(n => n.props.children === "Check payment status"));
  assert.ok(!view.some(n => n.props.children === "Review current cart" || continueButton(n)));
  assert.deepEqual(f.navigation, ["/cart"]);
});

for (const change of ["replaced shop", "additional shop", "swapped separate shop"]) {
  test("cart banner rechecks checkout membership after " + change, async t => {
    const original = openCart.clientSecrets[0];
    let lookup = change === "additional shop" ? twoShopCart : change === "replaced shop"
      ? { ...openCart, clientSecrets: [{ ...original, sellerId: "different" }] }
      : { ...separateHolds, separateCheckouts: [
        { sessionId: original.sessionId, sellerId: "different", processing: false },
        separateHolds.separateCheckouts[1],
      ] };
    const f = heldCartScreen(t, () => response(lookup));
    f.view();
    await flush();
    f.view().find(n => n.props.children === "Continue to payment").props.onClick();
    await flush();
    const waiting = f.view();
    assert.ok(!waiting.some(n => n.type === "panel" || n.props.children === "Cancel open checkouts"));
    assert.ok(waiting.some(n => n.props.children === "Review current cart"));
    lookup = openCart;
    waiting.find(n => n.props.children === "Check payment status").props.onClick();
    await flush();
    assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, original.secret);
  });
}

test("a known sibling can continue when the other open hold expires", async t => {
  const f = heldCartScreen(t, () => response(openCart), null, {
    clientSecrets: [{ sellerId: "expired", sessionId: "cs_expired" }, ...openCart.clientSecrets],
  });
  f.view();
  await flush();
  f.view().find(n => n.props.children === "Continue to payment").props.onClick();
  await flush();
  assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, openCart.clientSecrets[0].secret);
});

for (const mode of ["complete", "partial", "legacy", "overlap", "missing paid identity", "bad identity", "status check"]) {
  test("resumed draft cleanup — " + mode, async t => {
    const keep = { giftNote: "keep", giftWrapping: true };
    const items = ["earlier", "shop", "skipped"].map(id => ({
      ...line, id, listing: { ...line.listing, sellerId: id },
    }));
    const edits = {
      query: "step=payment", read: () => response({ items }),
      gifts: { earlier: { giftNote: "paid", giftWrapping: false }, shop: { giftNote: "current", giftWrapping: false }, skipped: keep, removed: keep },
    };
    let lookup = { ...openCart, completedSessionIds: ["cs_paid"],
      completedSellerIds: mode === "missing paid identity" ? undefined : mode === "bad identity" ? [null] : ["earlier"],
      receiptMayBePartial: mode === "partial",
      skippedGiftSellerIds: mode === "legacy" ? undefined : mode === "overlap" ? ["shop", "skipped"] : ["skipped", "removed"],
    };
    const f = cartScreen(t, items, () => response(lookup), edits);
    f.view();
    await flush();
    const view = f.view();
    if (mode === "status check") {
      lookup = { ...paidCart, completedSessionIds: ["cs_paid", "cs_open"], completedSellerIds: ["earlier", "shop"], skippedGiftSellerIds: ["skipped"] };
      view.find(n => n.props.children === "Check payment status").props.onClick();
      await flush();
    } else view.find(n => n.type === "panel").props.onComplete();
    assert.match(f.navigation.at(-1), /^\/checkout\/success\?session_id=cs_open/);
    assert.deepEqual(edits.gifts, ["complete", "status check"].includes(mode) ? { skipped: keep } : {});
  });
}

for (const initial of ["already_completed", "expire_failed"]) {
  test("separate cancellation keeps a paid order independent of the remaining " + initial + " session", async t => {
    const sent = [];
    const edits = {
      query: "", banner: separateHolds,
      gifts: { maker: { giftNote: "paid", giftWrapping: false }, second: { giftNote: "pending", giftWrapping: false }, other: { giftNote: "keep", giftWrapping: false } },
      read: () => response({ items: [line], checkoutAvailability: { newCheckoutEnabled: true } }),
      rollback: ({ sessionIds }) => {
        sent.push(sessionIds);
        return response({ ok: false, results: [
          { sessionId: "cs_one", status: "failed", reason: "already_paid" },
          { sessionId: "cs_two", status: "failed", reason: initial },
        ] });
      },
    };
    let lookup = paidCart;
    const f = cartScreen(t, [line], () => response(lookup), edits);
    f.view();
    await flush();
    f.view().find(n => n.props.children === "Cancel open checkouts").props.onClick();
    await flush();
    async function check(next) {
      lookup = next;
      f.view().find(n => n.props.children === "Check payment status").props.onClick();
      await flush();
      assert.ok(!f.view().some(n => n.type === "panel" || continueButton(n)));
      assert.ok(!f.navigation.some(url => url.includes("session_id")));
    }
    await check(paidCart);
    assert.ok(f.view().some(n => n.props.children === "View orders"));
    assert.deepEqual(originalStatus(f.view()).map(n => n.props.href), initial === "already_completed"
      ? ["/checkout/success?session_id=cs_two&partial=1"] : []);
    const remaining = { sellerId: "second", sessionId: "cs_two" };
    await check({ ...openCart, clientSecrets: [{ ...openCart.clientSecrets[0], ...remaining, secret: "cs_two_secret_x" }] });
    assert.equal(f.view().some(n => n.props.children === "Cancel open checkouts"), initial === "expire_failed");
    await check({ ...paidCart, completedSessionIds: [], processingSessions: [remaining] });
    assert.ok(f.view().some(n => String(n.props.children).includes("a payment is processing")));
    assert.ok(!f.view().some(n => n.props.children === "Cancel open checkouts"));
    assert.deepEqual(edits.gifts, { second: { giftNote: "pending", giftWrapping: false }, other: { giftNote: "keep", giftWrapping: false } });
    await check({ ...paidCart, completedSessionIds: ["cs_two"] });
    assert.ok(f.view().some(n => n.props.title === "You paid for separate checkouts"));
    assert.deepEqual(edits.gifts, { other: { giftNote: "keep", giftWrapping: false } });
    assert.deepEqual(sent, [["cs_one", "cs_two"]]);
  });
}

test("retrying partial cancellation sends only original unresolved holds, even after reordered results", async t => {
  const sent = [];
  const third = { sessionId: "cs_three", sellerId: "third", processing: false };
  const [first, second] = separateHolds.separateCheckouts;
  let lookup;
  const f = cartScreen(t, [line], () => lookup, {
    query: "", banner: { ...separateHolds, separateCheckouts: [first, second, third] },
    read: () => response({ items: [line] }),
    rollback: ({ sessionIds }) => {
      sent.push(sessionIds);
      return response({ ok: sent.length > 1, results: sessionIds.map(sessionId => sent.length > 1
        ? { sessionId, status: "restored" }
        : { sessionId, status: "failed", reason: sessionId === first.sessionId ? "already_paid" : "expire_failed" }) });
    },
  });
  const click = async label => {
    f.view().find(n => n.props.children === label).props.onClick();
    await flush();
  };
  f.view();
  await flush();
  await click("Cancel open checkouts");
  for (const result of [
    response({ code: "SEPARATE_PAID_CHECKOUTS" }, 409),
    response({ ...separateHolds, separateCheckouts: [second, first] }),
    response({ ...separateHolds, separateCheckouts: [second, { ...third, sellerId: "different" }] }),
    response({ ...paidCart, completedSessionIds: [second.sessionId] }),
  ]) {
    lookup = result;
    await click("Check payment status");
    assert.ok(f.view().some(n => n.props.children === "View orders"));
    assert.ok(!f.view().some(n => n.props.children === "Cancel open checkouts" || n.type === "panel"));
  }
  lookup = response({ ...separateHolds, separateCheckouts: [third, second] });
  await click("Check payment status");
  assert.ok(f.view().some(n => n.props.children === "View orders"));
  await click("Cancel open checkouts");
  assert.deepEqual(sent, [["cs_one", "cs_two", "cs_three"], ["cs_two", "cs_three"]]);
  assert.equal(f.navigation.at(-1), "/account/orders");
});

for (const action of ["Cancel checkout", "quantity", "Accept updated prices"]) {
  for (const retry of [false, true]) {
    test(action + " keeps only confirmed released shops' drafts after concurrent payment, retry=" + retry, async t => {
      const items = ["maker", "paid", "later", "unknown"].map(id => ({
        ...line, id, priceChanged: id === "maker", livePriceVersion: 2, livePriceCents: 2000,
        listing: { ...line.listing, id, title: id, sellerId: id, maxQuantity: 4 },
      }));
      const sent = [], writes = [];
      const shops = ["maker", "paid", "later", "gone"];
      const edits = {
        query: "", gifts: Object.fromEntries([...shops, "unknown"].map(id => [id, { giftNote: id, giftWrapping: true }])),
        banner: { clientSecrets: shops.map(sellerId => ({ sellerId, sessionId: "cs_" + sellerId })) },
        read: () => response({ items, checkoutAvailability: { newCheckoutEnabled: true } }),
        update: body => { writes.push(body); return response({ ok: true }); },
        rollback: ({ sessionIds }) => {
          sent.push(sessionIds);
          const results = sessionIds.map(sessionId => {
            if (sessionId === "cs_paid") return { sessionId, status: "failed", reason: "already_paid" };
            if (sessionId === "cs_later" && retry && sent.length === 1)
              return { sessionId, status: "failed", reason: "expire_failed" };
            return { sessionId, status: "restored" };
          });
          return response({ ok: results.every(row => row.status === "restored"), results: results.reverse() });
        },
      };
      const f = cartScreen(t, items, null, edits);
      f.view();
      await flush();
      const click = label => f.view().find(n => n.props.children === label).props.onClick();
      if (action === "quantity") {
        f.view().find(n => n.props["aria-label"] === "Change quantity of maker").props.onChange({ target: { value: "2" } });
      } else click(action);
      await flush();
      if (retry) {
        assert.equal(edits.gifts.paid, undefined);
        click("Cancel checkout");
        await flush();
      }
      assert.deepEqual(writes, []);
      assert.deepEqual(sent, [shops.map(id => "cs_" + id), ...(retry ? [["cs_later"]] : [])]);
      assert.equal(f.navigation.at(-1), "/checkout/success?session_id=cs_paid");
      assert.deepEqual(edits.gifts, {
        maker: { giftNote: "maker", giftWrapping: true }, later: { giftNote: "later", giftWrapping: true },
      });
    });
  }
}

for (const path of ["processing", "Back to shipping", "unrelated result"]) {
  test("released draft evidence survives " + path + " only for the original sessions", async t => {
    const items = ["shop", "released"].map(id => ({ ...line, id, listing: { ...line.listing, sellerId: id } }));
    const banner = { ...openCart, clientSecrets: [...openCart.clientSecrets,
      { sellerId: "released", sellerName: "Other", sessionId: "cs_other", secret: "cs_other_secret_example" }] };
    let lookup = banner;
    const back = path === "Back to shipping";
    const edits = {
      query: back ? "step=payment" : "", banner,
      read: () => response({ items }),
      gifts: { shop: { giftNote: "paid", giftWrapping: false }, released: { giftNote: "keep", giftWrapping: false } },
      rollback: () => response({ ok: false, results: [
        { sessionId: "cs_open", status: "failed", reason: back ? "already_paid" : "already_completed" },
        { sessionId: "cs_other", status: "restored" },
      ] }),
    };
    const f = cartScreen(t, items, () => response(lookup), edits);
    f.view();
    await flush();
    const click = async label => {
      f.view().find(n => n.props.children === label).props.onClick();
      await flush();
    };
    await click(back ? "← Back to shipping" : "Cancel checkout");
    if (!back) {
      lookup = { ...paidCart, completedSessionIds: [], processingSessions: [{ sellerId: "shop", sessionId: "cs_open" }] };
      await click("Check payment status");
      lookup = { ...paidCart, completedSessionIds: path === "unrelated result" ? ["cs_open", "cs_new"] : ["cs_open"] };
      await click("Check payment status");
    }
    assert.match(f.navigation.at(-1), /^\/checkout\/success\?session_id=/);
    assert.deepEqual(edits.gifts, path === "unrelated result" ? {} : { released: { giftNote: "keep", giftWrapping: false } });
  });
}

test("quantity, cancel and price acceptance cannot release the same hold concurrently", async t => {
  const pending = deferred(), sent = [], writes = [];
  const item = { ...line, priceChanged: true, livePriceVersion: 2, livePriceCents: 1800,
    listing: { ...line.listing, title: "Chair", maxQuantity: 5 } };
  const f = cartScreen(t, [item], null, {
    query: "", banner: { clientSecrets: [{ sellerId: "maker", sessionId: "cs_maker" }] },
    read: () => response({ items: [item] }),
    update: body => { writes.push(body); return response({ ok: true }); },
    rollback: body => { sent.push(body); return pending.promise; },
  });
  f.view();
  await flush();
  const view = f.view();
  view.find(n => n.props["aria-label"] === "Change quantity of Chair").props.onChange({ target: { value: "2" } });
  view.find(n => n.props.children === "Cancel checkout").props.onClick();
  view.find(n => n.props.children === "Accept updated prices").props.onClick();
  assert.deepEqual(sent, [{ sessionIds: ["cs_maker"] }]);
  pending.resolve(response({ ok: false, results: [{ sessionId: "cs_maker", status: "failed", reason: "already_completed" }] }));
  await flush();
  assert.deepEqual(writes, []);
  assert.ok(f.view().some(n => n.props.children === "Check payment status"));
});

for (const failure of ["lost", "malformed", "empty", "refused", "second lost", "read failed", "signed out"]) {
  test("price acceptance reconciles each submitted batch once — " + failure, async t => {
    const items = ["a", "b", "c"].map(id => ({
      ...line, id, priceChanged: true, livePriceCents: 1899, livePriceVersion: 3,
    }));
    const writes = [], notices = [];
    let reads = 0;
    const edits = {
      query: "",
      read: () => {
        reads++;
        if (reads === 2 && failure === "read failed") return response({ error: "Cart temporarily unavailable" }, 503);
        return response({ items: items.map(item => ({ ...item })), checkoutAvailability: { newCheckoutEnabled: true } });
      },
      update: async body => {
        writes.push(body.cartItemId);
        const item = items.find(entry => entry.id === body.cartItemId);
        if (failure === "refused") return response({ error: "Review the new price." }, 409);
        item.priceChanged = false;
        item.priceCents = item.livePriceCents;
        if (failure === "second lost" && writes.length === 1) return response({ ok: true });
        if (failure === "malformed") return response({ ok: "true" });
        if (failure === "empty") return { ok: true, json: async () => { throw new Error("No JSON"); } };
        if (failure === "signed out") {
          accountState.clearSignedOutLocalAccountState();
          return response({ ok: true });
        }
        throw new Error("private transport detail");
      },
    };
    const f = cartScreen(t, items, null, edits);
    window.addEventListener("cart:updated", () => notices.push(true));
    const accept = () => f.view().find(n => n.props.children === "Accept updated prices").props;
    f.view();
    await flush();
    accept().onClick();
    await flush();
    assert.deepEqual(writes, failure === "second lost" ? ["a", "b"] : ["a"]);
    if (failure === "signed out") {
      assert.equal(reads, 1);
      assert.deepEqual(notices, []);
      return;
    }
    assert.equal(reads, 2);
    const view = f.view();
    assert.equal(view.find(continueButton).props.disabled, true);
    assert.ok(!view.some(n => n.props.children === "private transport detail"));
    if (failure === "read failed") {
      assert.ok(accept().disabled);
      assert.ok(view.some(n => n.props.children === "Cart temporarily unavailable"));
      view.find(n => n.props.children === "Retry loading cart").props.onClick();
      await flush();
      assert.equal(reads, 3);
      assert.deepEqual(writes, ["a"]);
    } else {
      assert.equal(notices.length, 1);
      if (failure === "refused") assert.ok(view.some(n => n.props.children === "Review the new price."));
    }
    edits.update = async body => {
      writes.push(body.cartItemId);
      items.find(item => item.id === body.cartItemId).priceChanged = false;
      return response({ ok: true });
    };
    accept().onClick();
    await flush();
    assert.deepEqual(writes, failure === "refused" ? ["a", "a", "b", "c"] : ["a", "b", "c"]);
    assert.equal(f.view().find(continueButton).props.disabled, false);
  });
}

for (const invalid of [{ livePriceVersion: undefined }, { livePriceCents: 0 }, { livePriceVersion: 1.5 }]) {
  test("invalid second price keeps the checkout intact before any write: " + Object.keys(invalid)[0] + "=" + Object.values(invalid)[0], async t => {
    const first = { ...line, livePriceCents: 2000, livePriceVersion: 2, priceChanged: true };
    const items = [first, { ...first, id: "other", ...invalid }];
    const writes = [];
    const f = cartScreen(t, items, null, {
      query: "", banner: { clientSecrets: [{ sellerId: "maker", sessionId: "cs_maker" }] },
      read: () => response({ items }),
      rollback: body => writes.push(body), update: body => writes.push(body),
    });
    f.view();
    await flush();
    f.view().find(n => n.props.children === "Accept updated prices").props.onClick();
    await flush();
    assert.deepEqual(writes, []);
    assert.ok(f.view().some(n => n.props.children === "Retry loading cart"));
    assert.ok(f.view().find(n => n.props.children === "Accept updated prices").props.disabled);
  });
}

for (const outcome of ["newer quantity", "lost reply", "bad reply", "read failed", "signed out", "left cart"]) {
  test("account Undo restores a missing option without incrementing it — " + outcome, async t => {
    const removed = { ...line, quantity: 3, selectedVariantOptionIds: ["oak"],
      listing: { ...line.listing, title: "Chair", id: "piece", maxQuantity: 8 } };
    const other = { ...removed, id: "other", selectedVariantOptionIds: ["ash"],
      listing: { ...removed.listing, title: "Ash" } };
    let items = [removed, other], reads = 0, undo;
    const pending = deferred(), adds = [], messages = [];
    const f = cartScreen(t, items, null, {
      query: "",
      toast: (message, _, options) => {
        messages.push(message);
        if (options?.action) undo = options.action.onClick;
        return messages.length;
      },
      read: () => {
        if (++reads === 3 && outcome === "read failed") return response({ error: "Unavailable" }, 503);
        return response({ items, checkoutAvailability: { newCheckoutEnabled: true } });
      },
      update: () => { items = [other]; return response({ ok: true }); },
      add: body => { adds.push(body); return pending.promise; },
    });
    window.matchMedia = () => ({ matches: true });
    f.view();
    await flush();
    f.view().find(n => n.props.children === "Remove").props.onClick();
    await flush();
    const before = f.view();
    if (outcome === "left cart") {
      before.find(continueButton).props.onClick();
      f.view();
      undo();
      assert.deepEqual(adds, []);
      return;
    }
    undo();
    undo();
    const busy = f.view().find(continueButton);
    busy.props.onClick();
    assert.deepEqual(f.navigation, []);
    assert.deepEqual(adds, [{ restore: { listingId: "piece", quantity: 3, selectedVariantOptionIds: ["oak"] } }]);
    if (outcome === "signed out") accountState.clearSignedOutLocalAccountState();
    items = [{ ...removed, id: "new", quantity: outcome === "newer quantity" ? 1 : 3 }, other];
    if (outcome === "lost reply") pending.resolve(Promise.reject(new Error("lost reply")));
    else pending.resolve(response(outcome === "bad reply" ? {} : { ok: true, keptAccountQuantity: outcome === "newer quantity" }));
    await flush();
    assert.equal(adds.length, 1);
    if (outcome === "signed out") {
      assert.equal(reads, 2);
      assert.deepEqual(messages, ["Removed from your cart"]);
      return;
    }
    assert.equal(reads, 3);
    const view = f.view();
    if (outcome === "read failed") {
      assert.ok(view.find(continueButton).props.disabled);
      assert.ok(view.some(n => n.props.children === "Retry loading cart"));
      return;
    }
    assert.equal(view.find(n => n.props["aria-label"] === "Change quantity of Chair").props.value, items[0].quantity);
    assert.equal(view.find(n => n.props["aria-label"] === "Change quantity of Ash").props.value, 3);
    assert.match(messages.at(-1), outcome === "newer quantity" ? /kept/i : /check your cart/i);
  });
}

test("checkout requires a confirmed save and lets the buyer keep the draft without another write", async t => {
  for (const result of [response({}), response({ ok: "true" }), response({ ok: true }, 202),
    { ...response({ ok: true }), redirected: true }, new Response("<html>Sign in</html>")]) {
    const f = shipping(t, async () => result);
    chooseSave(f);
    await f.submit();
    assert.deepEqual(f.confirmations, []);
    assert.ok(nodes(f.render()).some(n => n.props.id === "sa-save-error"));
    nodes(f.render()).find(n => n.props.type === "checkbox").props.onChange({ target: { checked: false } });
    await f.submit();
    assert.deepEqual(f.confirmations, [address]);
    assert.equal(f.requests.length, 1);
    f.unmount();
  }
});

test("a failed address read is retryable and replacing the draft requires fresh save consent", async t => {
  for (const first of [
    () => response({ name: "Partial" }),
    () => response({ ...address, line2: false }),
    () => { throw new DOMException("Network aborted", "AbortError"); },
  ]) {
    let calls = 0;
    const f = shipping(t, async () => ++calls === 1 ? first() : response(address), null);
    await flush();
    const field = id => nodes(f.render()).find(n => n.props.id === id).props;
    assert.equal(field("sa-name").value, "");
    chooseSave(f);
    nodes(f.render()).find(n => n.props.children === "Try again").props.onClick();
    f.render();
    await flush();
    assert.equal(field("sa-name").value, address.name);
    assert.equal(nodes(f.render()).find(n => n.props.type === "checkbox").props.checked, false);
    await f.submit();
    assert.deepEqual(f.confirmations, [address]);
    assert.equal(f.requests.length, 2);
    f.unmount();
  }
});

test("late address saves cannot advance checkout across an account change", async t => {
  const pending = deferred();
  const f = shipping(t, () => pending.promise);
  chooseSave(f);
  const saving = f.submit();
  accountState.clearSignedOutLocalAccountState();
  pending.resolve(response({ ok: true }));
  await saving;
  await f.submit();
  assert.deepEqual(f.confirmations, []);
  assert.equal(f.requests.length, 1);
});

test("overlong address fields are editable and explained before payment or saving", async t => {
  const f = shipping(t, async () => response({ ok: true }));
  chooseSave(f);
  for (const [key, limit] of Object.entries({ name: 100, line1: 200, line2: 200, city: 100, phone: 20 })) {
    const field = () => nodes(f.render()).find(n => n.props.id === "sa-" + key).props;
    for (const value of ["a".repeat(limit + 1), "ﬃ".repeat(limit / 2)]) {
      field().onChange({ target: { value } });
      await f.submit();
      assert.equal(field()["aria-invalid"], true);
      assert.ok(nodes(f.render()).some(n => n.props.id === field()["aria-describedby"] && n.props.role === "alert"));
    }
    field().onChange({ target: { value: address[key] } });
  }
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.confirmations, []);
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
});

test("a stalled quantity update discards queued edits and verifies the saved quantity", async t => {
  const timers = new Map();
  // Identify the active write by its signal, independent of concurrent reads.
  t.mock.method(AbortSignal, "timeout", ms => {
    const timer = new AbortController();
    timers.set(timer, ms);
    return timer.signal;
  });
  const writes = [];
  const f = quantityFixture(t, (body, signal) => {
    writes.push(body.quantity);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  }, render => render(2));
  f.view();
  await flush();
  timers.clear();
  f.choose(2);
  f.choose(3);
  await flush();
  assert.equal(timers.size, 1);
  for (const [timer, ms] of timers) {
    assert.equal(ms, 45_000);
    timer.abort(new DOMException("timed out", "TimeoutError"));
  }
  await flush();
  assert.deepEqual(writes, [2]);
  assert.equal(f.picker().value, 2);
});

test("a stalled address save leaves the buyer a way forward with no second save", async t => {
  const timer = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => timer.signal);
  const f = shipping(t, ({ signal }) => new Promise((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason))));
  chooseSave(f);
  const saving = f.submit();
  timer.abort(new DOMException("timed out", "TimeoutError"));
  assert.equal(f.requests[0].signal.aborted, true);
  await saving;
  assert.deepEqual(f.confirmations, []);
  const tree = nodes(f.render());
  assert.ok(tree.find(n => n.props.id === "sa-save-error"));
  tree.find(n => n.props.type === "checkbox").props.onChange({ target: { checked: false } });
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
  assert.equal(f.requests.length, 1);
});

test("resumed cart shows the original units per maker and rejects a changed count on handoff", async t => {
  const other = { ...nextShop, unitCount: 1 };
  let lookup = { ...openCart, clientSecrets: [{ ...openCart.clientSecrets[0], unitCount: 3 }, other] };
  const f = cartScreen(t, [line], () => response(lookup));
  f.view();
  await flush();
  assert.ok(f.view().some(n => n.props.children === "3 items in this payment"));
  lookup = { ...verifiedNext, clientSecrets: [{ ...other, unitCount: 2 }] };
  f.view().find(n => n.type === "panel").props.onComplete();
  await flush();
  assert.equal(f.view().some(n => n.type === "panel"), false);
  lookup = { ...verifiedNext, clientSecrets: [other] };
  f.view().find(n => n.props.children === "Check payment status").props.onClick();
  await flush();
  assert.ok(f.view().some(n => n.props.children === "1 item in this payment"));
  assert.equal(f.view().find(n => n.type === "panel").props.clientSecret, nextShop.secret);
});

test("resumed cart switches the pickup notice to the actual delivery address for the next shop", async t => {
  let lookup = { ...openCart, clientSecrets: [{ ...openCart.clientSecrets[0], pickup: true }, nextShop] };
  const f = cartScreen(t, [line], () => response(lookup), { query: "step=payment", read: () => response({ items: [line] }) });
  f.view();
  await flush();
  assert.ok(f.view().some(n => n.type === "pickup-summary"));
  assert.equal(f.view().some(n => n.type === "address-summary"), false);
  lookup = verifiedNext;
  f.view().find(n => n.type === "panel").props.onComplete();
  await flush();
  assert.equal(f.view().some(n => n.type === "pickup-summary"), false);
  assert.equal(f.view().find(n => n.type === "address-summary").props.address.line1, "123 Example");
});

for (const resumed of [true, false]) {
  test("Buy Now pickup never describes the buyer's street as a delivery destination, resumed=" + resumed, async t => {
    const f = buyNowDialog(t, () => response(resumed ? { ...resumedForm, pickup: true } : emptyLookup));
    f.view();
    await flush();
    if (!resumed) {
      f.get("address-form").onConfirm(address);
      f.get("rates").onSelect({ objectId: "pickup", displayName: "Pickup", amountCents: 0, currency: "usd" });
      assert.equal(f.get("address-summary").label, "Checkout address");
      await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
    }
    assert.ok(f.get("payment-panel"));
    assert.ok(f.get("pickup-summary"));
    assert.equal(f.get("address-summary"), undefined);
  });
}

test("explicit address hold keeps cancellation available without any payment credentials", async t => {
  const body = { ...openCart, holdOnly: true, shippingAddress: null,
    clientSecrets: [{ sellerId: "shop", sessionId: "cs_open" }] };
  const f = cartScreen(t, [line], () => response(body));
  f.view();
  await flush();
  const view = f.view();
  assert.equal(view.some(n => n.type === "panel" || n.props.children === "Continue to payment"), false);
  assert.ok(view.some(n => n.props.children === "Cancel checkout"));
});

const staleCheckout = { code: "CANCEL_ONLY", cancellationSessionId: "cs_test_one" };

test("Buy Now closing a payout warning leaves the hold alone and checks again on reopen", async t => {
  let reads = 0;
  const f = buyNowDialog(t, () => ++reads === 1 ? response(staleCheckout, 409) : response(resumedForm));
  f.view();
  await flush();
  assert.ok(f.view().some(n => n.props.children === "Cancel checkout"));
  assert.equal(f.get("address-form"), undefined);
  assert.equal(f.get("payment-panel"), undefined);
  f.props.onClose();
  f.view();
  f.props.isOpen = true;
  f.view();
  await flush();
  assert.equal(f.get("payment-panel").clientSecret, resumedForm.clientSecret);
  assert.equal(reads, 2);
  assert.ok(f.requests.every(r => r.url.includes("/resume?")));
});

for (const status of ["restored", "already_paid", "already_completed", "expire_failed"]) {
  test("Buy Now payout change preserves the result of explicit cancellation: " + status, async t => {
    let reads = 0;
    const f = buyNowDialog(t, () => ++reads === 1 ? response(staleCheckout, 409) : response(emptyLookup));
    f.view();
    await flush();
    const cancel = f.view().find(n => n.props.children === "Cancel checkout").props.onClick;
    cancel();
    cancel();
    assert.equal(f.requests.filter(r => r.url.endsWith("/rollback")).length, 1);
    assert.equal(f.get("payment-panel"), undefined);
    assert.equal(f.get("address-form"), undefined);
    const restored = status === "restored";
    f.answerRollback({ ok: restored, results: [{
      sessionId: f.id, ...(restored ? { status } : { status: "failed", reason: status }),
    }] });
    await flush();
    f.view();
    await flush();
    const view = f.view();
    assert.equal(!!f.get("address-form"), restored);
    assert.equal(f.get("payment-panel"), undefined);
    assert.deepEqual(f.navigations, status === "already_paid" ? ["/checkout/success?session_id=" + f.id] : []);
    if (status === "already_completed") assert.ok(view.some(n => n.props.children === "Check payment status"));
    if (status === "expire_failed") assert.ok(view.some(n => n.props.children === "Retry cancellation"));
    assert.equal(reads, restored ? 2 : 1);
  });
}

test("Buy Now refuses conflicting payment and cancellation evidence", async t => {
  const f = buyNowDialog(t, () => response({ ...staleCheckout, completedSessionId: "cs_test_one" }, 409));
  f.view();
  await flush();
  const view = f.view();
  assert.equal(f.get("payment-panel"), undefined);
  assert.equal(f.get("address-form"), undefined);
  assert.ok(view.some(n => n.props.children === "Check again"));
  assert.ok(!view.some(n => n.props.children === "Cancel checkout"));
  assert.deepEqual(f.navigations, []);
});

test("Buy Now history cannot offer to cancel a different payment after a reconnect", async t => {
  let reads = 0;
  const f = buyNowDialog(t, () => ++reads === 1 ? response(resumedForm) :
    response({ ...staleCheckout, cancellationSessionId: "cs_test_different" }, 409));
  f.view();
  await flush();
  assert.ok(f.get("payment-panel"));
  window.dispatchEvent(new Event("pagehide"));
  window.dispatchEvent(new Event("pageshow"));
  f.view();
  await flush();
  assert.equal(f.get("payment-panel"), undefined);
  assert.ok(f.view().some(n => n.props.children === "Check again"));
  assert.ok(!f.view().some(n => n.props.children === "Cancel checkout"));
  assert.ok(f.requests.every(r => r.url.includes("/resume?")));
});


test("payment recovery retires the old Buy Now panel and verifies before reinstalling", async t => {
  const ready = deferred();
  let reads = 0;
  const f = buyNowDialog(t, () => ++reads === 1 ? response(emptyLookup) : ready.promise);
  f.view();
  await flush();
  f.get("address-form").onConfirm({ name: "Test" });
  f.get("rates").onSelect({ objectId: "rate", amountCents: 500 });
  await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
  const first = f.get("payment-panel");
  const back = f.view().find(n => n.props.children === "← Back to shipping");
  const check = f.view().find(n => n.props.children === "Check payment status");
  assert.ok(check);
  check.props.onClick();
  check.props.onClick();
  first.onComplete();
  back.props.onClick();
  assert.equal(f.get("payment-panel"), undefined);
  assert.equal(f.get("address-form"), undefined);
  ready.resolve(response(resumedForm));
  await flush();
  assert.equal(reads, 2);
  assert.equal(f.get("payment-panel").clientSecret, first.clientSecret);
  assert.ok(f.get("address-summary"));
  assert.ok(f.view().some(n => n.props.children === "← Back to shipping"));
  first.onComplete();
  assert.ok(f.get("payment-panel"));
  assert.deepEqual(f.navigations, []);
  assert.equal(f.requests.filter(r => r.url.endsWith("/single")).length, 1);
  assert.equal(f.requests.some(r => r.url.includes("rollback")), false);
});

for (const outcome of ["paid", "processing", "cleared", "changed", "unavailable"]) {
  test("payment recovery checks only the original Buy Now payment when " + outcome, async t => {
    let reads = 0;
    const f = buyNowDialog(t, () => {
      if (++reads === 1) return response(resumedForm);
      if (outcome === "unavailable") return response({}, 503);
      if (outcome === "changed") return response({ ...emptyLookup, sessionId: "cs_other", clientSecret: "cs_other_secret_abc" });
      if (outcome === "cleared") return response(emptyLookup);
      return response({ ...emptyLookup, [outcome === "paid" ? "completedSessionId" : "processingSessionId"]: resumedForm.sessionId });
    });
    f.view();
    await flush();
    const old = f.get("payment-panel");
    const check = f.view().find(n => n.props.children === "Check payment status");
    assert.ok(check);
    check.props.onClick();
    f.view();
    await flush();
    old.onComplete();
    const path = "/checkout/success?session_id=" + f.id;
    assert.equal(f.get("payment-panel"), undefined);
    assert.equal(f.get("address-form"), undefined);
    assert.deepEqual(f.navigations, outcome === "paid" ? [path] : []);
    if (outcome !== "paid") assert.ok(f.view().some(n => n.props.href === path && n.props.prefetch === false));
    if (["changed", "cleared", "unavailable"].includes(outcome)) {
      f.props.onClose();
      f.view();
      f.props.isOpen = true;
      f.view();
      await flush();
      assert.equal(f.get("payment-panel"), undefined);
      assert.equal(f.get("address-form"), undefined);
      assert.ok(f.view().some(n => n.props.href === path));
    }
    assert.ok(f.requests.every(r => r.url.includes("/resume?")));
  });
}

for (const interrupt of ["sign-out", "close", "history"]) {
  test("payment recovery ignores a late reply after " + interrupt, async t => {
    const pending = deferred();
    let reads = 0;
    const f = buyNowDialog(t, () => {
      if (++reads === 1) return response(resumedForm);
      return reads === 2 ? pending.promise : response(emptyLookup);
    });
    f.view();
    await flush();
    const stale = f.get("payment-panel");
    f.view().find(n => n.props.children === "Check payment status").props.onClick();
    f.view();
    assert.equal(reads, 2);
    if (interrupt === "sign-out") {
      accountState.clearSignedOutLocalAccountState();
    } else if (interrupt === "close") {
      f.props.onClose();
      f.view();
      f.props.isOpen = true;
    } else {
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new Event("pageshow"));
    }
    f.view();
    await flush();
    pending.resolve(response({ ...emptyLookup, completedSessionId: f.id }));
    stale.onComplete();
    await flush();
    assert.equal(f.get("address-form"), undefined);
    assert.equal(f.get("payment-panel"), undefined);
    assert.deepEqual(f.navigations, []);
    const links = f.view().filter(n => n.props.href === "/checkout/success?session_id=" + f.id);
    assert.equal(links.length, interrupt === "sign-out" ? 0 : 1);
    assert.ok(f.requests.every(r => r.url.includes("/resume?")));
  });
}

test("payment recovery refuses changed delivery and restores the exact local form on retry", async t => {
  let reads = 0;
  const f = buyNowDialog(t, () => response(++reads === 1 ? emptyLookup :
    reads === 2 ? { ...resumedForm, pickup: true } : resumedForm));
  f.view();
  await flush();
  f.get("address-form").onConfirm({ name: "Test" });
  f.get("rates").onSelect({ objectId: "rate", amountCents: 500 });
  await f.view().find(n => n.props.onClick?.name === "handleProceedToPayment").props.onClick();
  f.view().find(n => n.props.children === "Check payment status").props.onClick();
  f.view();
  await flush();
  assert.equal(f.get("payment-panel"), undefined);
  assert.equal(f.get("pickup-summary"), undefined);
  assert.equal(f.get("rates"), undefined);
  f.view().find(n => n.props.children === "Check again").props.onClick();
  f.view();
  await flush();
  assert.ok(f.get("address-summary"));
  assert.equal(f.get("payment-panel").clientSecret, resumedForm.clientSecret);
  assert.equal(f.requests.filter(r => r.url.endsWith("/single")).length, 1);
  assert.ok(!f.requests.some(r => r.url.endsWith("/rollback")));
});

test("payment recovery can retry a failed script without navigating or reloading", async t => {
  const original = globalThis.window;
  const key = "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY";
  const previous = process.env[key];
  process.env[key] = "pk_test_fixture";
  const timers = new Map();
  let reloads = 0, attempts = 0;
  globalThis.window = {
    location: { reload: () => reloads++ },
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; },
    clearTimeout(id) { timers.delete(id); },
  };
  const stripe = {};
  const delayed = deferred();
  const props = { ...resumedForm, onComplete: () => {} };
  const f = fixture(t, "src/components/EmbeddedCheckoutPanel.tsx", props, assert.fail, {
    "@stripe/stripe-js": { loadStripe: async () => {
      if (++attempts === 1) throw new Error("script unavailable");
      return delayed.promise;
    } },
    "@stripe/react-stripe-js": { EmbeddedCheckoutProvider: "provider", EmbeddedCheckout: "hosted" },
  });
  t.after(() => {
    if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
    if (original === undefined) delete globalThis.window; else globalThis.window = original;
  });
  const provider = () => nodes(f.render()).find(n => n.type === "provider")?.props;
  assert.equal(provider(), undefined);
  await flush();
  const alert = nodes(f.render()).find(n => n.props.role === "alert");
  assert.ok(alert);
  for (const button of nodes(alert).filter(n => n.type === "button")) button.props.onClick();
  assert.equal(reloads, 0);
  assert.match(JSON.stringify(alert.props.children), /Check payment status/);
  assert.equal(attempts, 1);
  f.unmount();
  assert.equal(provider(), undefined);
  timers.get(10000)();
  assert.ok(nodes(f.render()).some(n => n.props.role === "alert"));
  f.unmount();
  const writes = f.writes.length;
  delayed.resolve(stripe);
  await flush();
  assert.equal(f.writes.length, writes);
  assert.equal(provider(), undefined);
  await flush();
  assert.equal(provider().stripe, stripe);
  const initial = provider().options;
  props.onComplete = () => {};
  assert.equal(provider().options, initial);
  assert.equal(attempts, 2);
});

test("payment recovery ignores a pre-hide lookup even if it resolves before pageshow", async t => {
  const stale = deferred();
  let reads = 0;
  const f = buyNowDialog(t, () => {
    if (++reads === 1) return response(resumedForm);
    return reads === 2 ? stale.promise : response({ ...emptyLookup, completedSessionId: resumedForm.sessionId });
  });
  f.view();
  await flush();
  f.view().find(n => n.props.children === "Check payment status").props.onClick();
  f.view();
  window.dispatchEvent(new Event("pagehide"));
  stale.resolve(response(resumedForm));
  await flush();
  assert.equal(f.get("payment-panel"), undefined);
  assert.equal(reads, 2);
  window.dispatchEvent(new Event("pageshow"));
  f.view();
  await flush();
  assert.equal(f.get("payment-panel"), undefined);
  assert.equal(reads, 3);
  assert.deepEqual(f.navigations, ["/checkout/success?session_id=" + f.id]);
  assert.ok(f.requests.every(r => r.url.includes("/resume?")));
});

test("payment recovery defers even the first lookup across browser history", async t => {
  const stale = deferred();
  let reads = 0;
  const f = buyNowDialog(t, () => ++reads === 1 ? stale.promise :
    response({ ...emptyLookup, processingSessionId: resumedForm.sessionId }));
  f.view();
  window.dispatchEvent(new Event("pagehide"));
  stale.resolve(response(emptyLookup));
  await flush();
  assert.equal(f.get("address-form"), undefined);
  assert.equal(reads, 1);
  window.dispatchEvent(new Event("pageshow"));
  f.view();
  await flush();
  assert.equal(f.get("address-form"), undefined);
  assert.ok(f.view().some(n => n.props.href === "/checkout/success?session_id=" + f.id));
  assert.equal(reads, 2);
  assert.ok(f.requests.every(r => r.url.includes("/resume?")));
});

test("signed-in Add sends the page account and never confirms an account conflict", async t => {
  const events = [];
  const f = fixture(t, "src/components/AddToCartButton.tsx", {
    viewerId: "original", listingId: "piece", listingTitle: "Chair", loading: false,
    onLoadingChange: busy => events.push(busy),
  }, async () => Response.json({ code: "ACCOUNT_CHANGED", error: "Reload first" }, { status: 409 }), {
    "next/navigation": { useRouter: () => ({ push: assert.fail }) },
    "@/lib/publicPaths": { publicListingPath: () => "/listing/chair" },
    "@/components/Toast": { useToast: () => ({ toast: (message, kind) => events.push([message, kind]) }) },
    "@/lib/cartEvents": { notifyCartUpdated: assert.fail },
    "@/lib/flyToCart": { flyToCart: assert.fail },
  });
  await f.render().props.onClick();
  assert.equal(f.requests.length, 1);
  assert.equal(new Headers(f.requests[0].headers).get("X-Checkout-Viewer"), "original");
  assert.equal(f.requests[0].redirect, "error");
  assert.deepEqual(events, [true, ["Reload first", "error"], false]);
});

for (const conflictAt of ["read", "restore"]) {
  test("cart change during guest transfer stops at " + conflictAt, async t => {
    const seen = [];
    const mismatch = () => response({ code: "ACCOUNT_CHANGED" }, 409);
    const edits = {
      guestItems: [{ lineKey: "chair", listingId: "chair", quantity: 1, snapshot: { title: "Chair" } }],
      query: "",
      read() {
        seen.push("read");
        return conflictAt === "read" ? mismatch() : response({ items: [], checkoutAvailability: { newCheckoutEnabled: true } });
      },
      add(body, headers) {
        seen.push([body.restore.listingId, new Headers(headers).get("X-Checkout-Viewer")]);
        return mismatch();
      },
    };
    const f = cartScreen(t, [], assert.fail, edits);
    f.view();
    await flush();
    assert.ok(f.view().some(n => n.props.title === "Your account changed"));
    assert.deepEqual(seen, conflictAt === "read" ? ["read"] : ["read", ["chair", "clerk"]]);
  });
}
