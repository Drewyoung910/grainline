import * as rollbackConcurrency from "../src/lib/concurrency.ts";
import * as checkoutRequest from "../src/lib/checkoutRequest.ts";
import * as repair from "../src/lib/checkoutStockReservationRepairState.ts";
import * as handles from "../src/lib/checkoutSessionHandle.ts";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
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
const stats = (value) => ({ overview: { totalRevenueCents: value, totalOrders: value }, engagement: { totalViews: value, favoritesCount: value } });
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

test("an old analytics body cannot replace the newly selected range", async (t) => {
  const f = workshop(t);
  const body = deferred();
  f.pending[0].resolve({ ok: true, status: 200, json: () => body.promise });
  await flush();
  f.choose();
  f.pending[1].resolve(response(stats(700)));
  await flush();
  body.resolve(stats(3000));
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
  f.pending[0].resolve(response(stats(3000)));
  await flush();
  f.choose();
  const tree = f.render();
  assert.equal(nodes(tree).find((node) => node.props?.["aria-busy"] !== undefined).props["aria-busy"], true);
  assert.equal(amount(tree), 3000);
  f.pending[1].resolve(response(stats(700)));
  await flush();
  assert.equal(amount(f.render()), 700);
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
function shipping(t, put) {
  const confirmations = [];
  let back = 0;
  const f = fixture(t, "src/components/ShippingAddressForm.tsx", {
    isSignedIn: true, initialAddress: address,
    onConfirm: (value) => confirmations.push(value), onBack: () => { back += 1; },
  }, put, { "@/lib/usStates": states });
  f.render();
  return { ...f, confirmations, backCount: () => back,
    submit: () => nodes(f.render()).find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }) };
}

test("address saving dispatches once for two immediate submits", async (t) => {
  const pending = deferred();
  const f = shipping(t, () => pending.promise);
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
  const f = shipping(t, async () => response({}, ++requests === 1 ? 500 : 200));
  await f.submit();
  assert.deepEqual(f.confirmations, []);
  assert.equal(nodes(f.render()).find((node) => node.props?.id === "sa-line1").props.value, address.line1);
  assert.ok(enabledFields(f.render()).length > 0);
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
});

test("invalid address input still refuses the save before any request", async (t) => {
  const f = shipping(t, async () => { throw new Error("Unexpected save"); });
  nodes(f.render()).find((node) => node.props?.id === "sa-name").props.onChange({ target: { value: "" } });
  await f.submit();
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.confirmations, []);
  assert.equal(nodes(f.render()).find((node) => node.props?.id === "sa-name-error").props.children, "Full name is required");
});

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
