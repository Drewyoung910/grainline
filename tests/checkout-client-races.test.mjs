import * as money from "../src/lib/money.ts";
import * as handles from "../src/lib/checkoutSessionHandle.ts";
import { cartItemExceedsLiveStock } from "../src/lib/stockMutationState.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { readApiErrorMessage } from "../src/lib/apiError.ts";
import { preferredAutomaticShippingRate, shippingQuoteLabel } from "../src/lib/shippingQuoteState.ts";
import * as shippingRateBounds from "../src/lib/shippingRateBounds.ts";
import { cartResumeGroup, heldCheckoutFromResume } from "../src/lib/cartCheckoutHold.ts";

const source = (file) => path.join(process.env.GRAINLINE_CHECKOUT_UI_BASELINE_ROOT || process.cwd(), file);
const flush = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};

// Execute the actual checkout handler with explicit local ports. No Stripe,
// database, storage or real network operation is reachable from this fixture.
function bindSourceFunction(file, name, scope) {
  const text = readFileSync(source(file), "utf8");
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let handler;
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) handler = node.getText(tree);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.ok(handler);
  const compiled = ts.transpileModule(handler, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const ports = { checkoutSignal, checkoutViewerHeaders, viewerId: "viewer", ...scope };
  return new Function(...Object.keys(ports), `${compiled}; return ${name};`)(...Object.values(ports));
}

function bindSourceCallback(file, name, scope) {
  const text = readFileSync(source(file), "utf8");
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(tree) === name &&
      ts.isCallExpression(node.initializer) &&
      node.initializer.arguments[0]
    ) callback = node.initializer.arguments[0].getText(tree);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.ok(callback);
  const compiled = ts.transpileModule(`const callback = ${callback};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function(...Object.keys(scope), `${compiled}; return callback;`)(...Object.values(scope));
}

function creationFixture(kind, response, ports = {}) {
  const file = kind === "single" ? "src/components/BuyNowCheckoutModal.tsx" : "src/app/cart/page.tsx";
  const calls = [];
  const record = (name) => (...args) => calls.push([name, ...args]);
  const scope = {
    checkoutViewerHeaders, viewerId: "viewer",
    setSelectedRate: record("rate"), setQuoteRevision: record("refresh"), setQuoteRevisions: record("refresh"),
    setRequiresRateChoice: record("requireChoice"),
    setRateReview: record("rateReview"),
    shippingAddress: { line1: "Fixture address", city: "Austin", state: "TX", postalCode: "78701" },
    selectedRate: { objectId: "fixture-rate", token: "fixture-token" },
    priceCents: 5000, giftWrapAmountCents: 0,
    listingId: "fixture-piece", listingTitle: "Bench", quantity: 1, giftNote: "", giftWrapping: false, selectedVariantOptionIds: [],
    creatingSessionRef: { current: false }, createSessionRequestRef: { current: 0 },
    ...handles, resumeFailed: false, resumingSession: false, rollbackNotice: null, rollbackSessionPromiseRef: { current: null },
    rollbackEstablishedSession: async id => { calls.push(["rollback", [id]]); return "restored"; },
    mountedRef: { current: true }, isOpenRef: { current: true }, sessionIdRef: { current: null },
    setCreatingSession: record("creating"), setError: record("error"), setClientSecret: record("secret"),
    setSessionId: record("session"), setStep: record("step"),
    fetch: async (...args) => { calls.push(["fetch", ...args]); return response(); },
    rollbackCheckoutSessions: async (ids) => { calls.push(["rollback", ids]); return { ok: true }; },
    heldCheckout: null, hasBlockingCartChange: false,
    groups: [{ sellerId: "fixture-maker", sellerName: "Fixture maker", subtotalCents: 5000, items: [{ listing: {} }] }],
    selectedRates: { "fixture-maker": { objectId: "fixture-rate", token: "fixture-token" } }, giftBySeller: {},
    checkoutAttemptRef: { current: 0 }, newCheckoutGroupId: () => "fixture-group",
    effectiveCartGiftSelection: () => ({ giftNote: null, giftWrapping: false }),
    clearCompletedCheckoutSessions: record("clearCompleted"), router: { replace: record("navigate") },
    setClientSecrets: record("secrets"), setCurrentPaymentIndex: record("index"),
    load: async () => { calls.push(["load"]); }, clearCartSessionStorage: record("clearStorage"), setSelectedRates: record("rates"),
    applyFailedRollbackRecovery: () => { throw new Error("Unexpected rollback recovery"); },
    findHeldCheckout: async () => {}, routeSignal: () => new AbortController().signal,
    ...ports,
  };
  const proceed = bindSourceFunction(file, "handleProceedToPayment", scope);
  return { calls, scope, proceed };
}

const readySession = () => ({ ok: true, json: async () => ({ clientSecret: "cs_fixture_secret_fixture", sessionId: "cs_fixture" }) });

test("cart reviews each maker separately and rolls back earlier forms on a price change", async () => {
  let requests = 0;
  const f = creationFixture("cart", () => ++requests === 1 ? readySession()
    : { ok: false, json: async () => ({ code: "PRICE_CHANGED", error: "Price changed" }) }, {
    groups: ["a", "b"].map((sellerId, i) => ({
      sellerId, sellerName: sellerId, subtotalCents: 3000 + i * 1000,
      items: [{ id: sellerId + "-line", quantity: 1, priceVersion: 2, listing: { offersGiftWrapping: true, giftWrappingPriceCents: 250 } }],
    })),
    selectedRates: { a: { objectId: "pickup" }, b: { objectId: "ground" } },
    giftBySeller: { a: { giftWrapping: true } },
    effectiveCartGiftSelection: gift => gift ?? { giftWrapping: false },
  });
  await f.proceed();
  const reviews = f.calls.filter(([action]) => action === "fetch")
    .map(([, , request]) => JSON.parse(request.body));
  assert.equal(reviews.length, 2);
  for (const request of reviews) {
    assert.deepEqual(request.reviewedCart, [
      { id: "a-line", quantity: 1, priceVersion: 2 },
      { id: "b-line", quantity: 1, priceVersion: 2 },
    ]);
  }
  assert.deepEqual(reviews.map(request => request.reviewedAmounts), [{ itemsCents: 3000, wrapCents: 250 }, { itemsCents: 4000, wrapCents: 0 }]);
  assert.ok(f.calls.some(([action]) => action === "load"));
  assert.deepEqual(f.calls.find(([action]) => action === "rollback"), ["rollback", ["cs_fixture"]]);
  assert.equal(f.calls.some(([action, step]) => action === "step" && step === "payment"), false);
});

for (const code of ["PRICE_CHANGED", "CART_CHANGED"]) {
  for (const restored of [true, false]) {
    test(`cart waits for the first maker's stock before reloading after ${code} (restored=${restored})`, async () => {
      let requests = 0;
      const cleanup = deferred();
      const stockReads = [];
      let stockQuantity = 0; // the first form holds the last unit
      const f = creationFixture("cart", () => ++requests === 1 ? readySession()
        : { ok: false, json: async () => ({ code, error: "Review the second piece" }) }, {
        groups: ["a", "b"].map(sellerId => ({
          sellerId, sellerName: sellerId, subtotalCents: 5000, items: [{ listing: {} }],
        })),
        selectedRates: { a: { objectId: "pickup" }, b: { objectId: "ground" } },
        load: async () => stockReads.push(cartItemExceedsLiveStock({
          listingType: "IN_STOCK", quantity: 1, stockQuantity,
        })),
        rollbackCheckoutSessions: async ids => {
          f.calls.push(["rollback", ids]);
          await cleanup.promise;
          if (restored) stockQuantity++;
          return { ok: restored };
        },
        applyFailedRollbackRecovery: () => { f.calls.push(["recovery"]); return "retry"; },
      });
      const pending = f.proceed();
      await flush();
      const premature = [...stockReads];
      cleanup.resolve();
      await pending;
      assert.deepEqual(f.calls.filter(([action]) => action === "rollback"), [["rollback", ["cs_fixture"]]]);
      assert.deepEqual(premature, [], "reading the held stock would mark the first piece unavailable");
      assert.deepEqual(stockReads, restored ? [false] : []);
      assert.equal(f.calls.some(([action]) => action === "recovery"), !restored);
      assert.equal(f.calls.some(([action]) => action === "clearStorage"), restored);
      assert.equal(f.calls.some(([action, step]) => action === "step" && step === "review"), restored);
    });
  }
}

for (const reason of ["not_restorable", "expire_failed", "already_completed", "already_paid"]) {
  test(`price review delegates the first shop's ${reason} to existing rollback recovery`, async () => {
    const file = "src/app/cart/page.tsx";
    let requests = 0;
    const events = [];
    const rollback = bindSourceFunction(file, "rollbackCheckoutSessions", {
      fetch: async () => ({ ok: true, json: async () => ({
        results: [{ sessionId: "cs_fixture", status: "failed", reason }],
      }) }),
    });
    const f = creationFixture("cart", () => ++requests === 1 ? readySession()
      : { ok: false, json: async () => ({ code: "PRICE_CHANGED", error: "Review the price" }) }, {
      groups: ["a", "b"].map(sellerId => ({ sellerId, items: [{ listing: {} }], subtotalCents: 5000 })),
      selectedRates: { a: { objectId: "pickup" }, b: { objectId: "ground" } },
      rollbackCheckoutSessions: rollback,
      applyFailedRollbackRecovery: (result, forms) => {
        const recover = bindSourceFunction(file, "applyFailedRollbackRecovery", {
          ...f.scope,
          setHeldCheckout: held => events.push(held),
          setCompletedSessionIds: () => {},
          replaceWithCompletedCheckout: ids => events.push(ids),
        });
        return recover(result, forms);
      },
    });
    await f.proceed();
    const cleared = reason === "not_restorable";
    assert.equal(f.calls.some(([action]) => action === "load"), cleared);
    assert.equal(f.calls.some(([action]) => action === "clearStorage"), cleared);
    if (cleared) assert.deepEqual(events, [null]);
    else if (reason === "already_paid") assert.deepEqual(events, [["cs_fixture"]]);
    else {
      assert.deepEqual(events[0].sessionIds, ["cs_fixture"]);
      assert.equal(events[0].cleanupOnly, true);
      assert.deepEqual(events[0].processing, reason === "already_completed" ? ["cs_fixture"] : undefined);
    }
  });
}

import { checkoutSignal, checkoutViewerHeaders } from "../src/lib/checkoutRequest.ts";
import { anonymousCartLineKey } from "../src/lib/anonymousCart.ts";

import * as guestMerge from "../src/lib/anonymousCartMerge.ts";
import * as guest from "../src/lib/anonymousCart.ts";
const { sameGuestChoice } = guestMerge;

function cartLoadFixture(response, ports = {}) {
  let failure = null;
  const calls = [];
  const record = (name) => (...args) => calls.push([name, ...args]);
  const scope = {
    checkoutViewerHeaders, anonymousCartLineKey, sameGuestChoice, viewerId: "viewer",
    loadRequestRef: { current: 0 }, routeActiveRef: { current: true },
    reviewingSavedItems: false, pendingRestoreRef: { current: null },
    setLoading: record("loading"), setError: record("error"),
    setCartReadFailure(next) {
      failure = typeof next === "function" ? next(failure) : next;
      record("failed")(failure);
    },
    setNeedsSignIn: record("signIn"), setNewCheckoutEnabled: record("enabled"),
    setCheckoutDisabledMessage: record("disabledMessage"), setItems: record("items"),
    setHasLoadedCart: record("loaded"), applyCheckoutAvailability: record("availability"),
    readAnonymousCartItems: () => [], cartItemsFromAnonymous: (items) => items,
    fetch: async (url, { signal, ...options }) => {
      // AbortSignal itself does not survive structuredClone of the call log.
      calls.push(["fetch", url, { ...options, timedRead: signal instanceof AbortSignal && !signal.aborted }]);
      return response();
    },
    mergeAnonymousCartIntoAccount: async () => { throw new Error("Unexpected saved-cart restore"); },
    cartChannelRef: { current: null }, peerRefreshPending: { current: false },
    notifyCartUpdated: record("notify"), ...ports,
  };
  return { calls, scope, load: bindSourceFunction("src/app/cart/page.tsx", "load", scope) };
}

test("an in-flight refresh retains the review until another tab's choice is known", async () => {
  const reply = deferred();
  const line = { lineKey: "oak:", listingId: "oak", selectedVariantOptionIds: [], quantity: 1, addedAt: 1, restorePending: true };
  const pendingRestoreRef = { current: { review: true, message: "Check saved items", retry: [line] } };
  let local = [line];
  const f = cartLoadFixture(() => reply.promise, {
    reviewingSavedItems: true, pendingRestoreRef, readAnonymousCartItems: () => local, tryReadAnonymousCartItems: () => local,
  });
  const refresh = f.load();
  const updates = () => f.calls.filter(([key]) => key === "error");
  assert.deepEqual(updates(), [], "no prompt reset before the read settles");
  local = []; // A second tab discarded the saved line while this tab was refreshing.
  reply.resolve({ ok: true, json: async () => ({ items: [] }) });
  await refresh;
  assert.equal(pendingRestoreRef.current, null);
  assert.deepEqual(updates(), [["error", null, "cart"]]);
});

test("an older cart body cannot replace checkout availability after the latest load wins", async () => {
  const body = deferred();
  let responses = 0;
  const current = { items: [{ id: "current-line" }], checkoutAvailability: { newCheckoutEnabled: true } };
  const old = { items: [{ id: "old-line" }], checkoutAvailability: { newCheckoutEnabled: false } };
  const f = cartLoadFixture(() => ++responses === 1
    ? { ok: true, json: () => body.promise }
    : { ok: true, json: async () => current });
  const first = f.load();
  await flush();
  await f.load();
  assert.deepEqual(f.calls.filter(([name]) => name === "fetch").map(([, , init]) => init.timedRead), [true, true]);
  const beforeLateBody = structuredClone(f.calls);
  body.resolve(old);
  await first;
  assert.deepEqual(f.calls, beforeLateBody, "the obsolete body must perform no UI writes");
  assert.deepEqual(f.calls.filter(([name]) => name === "availability"), [["availability", current]]);
});

test("an invalidated cart body cannot start restoring the guest snapshot it captured earlier", async () => {
  const body = deferred();
  const f = cartLoadFixture(() => ({ ok: true, json: () => body.promise }), {
    readAnonymousCartItems: () => [{ id: "saved-before-invalidation" }],
    mergeAnonymousCartIntoAccount: async () => { f.calls.push(["merge"]); return {}; },
  });
  const first = f.load("restore");
  await flush();
  f.scope.loadRequestRef.current += 1;
  const beforeLateBody = structuredClone(f.calls);
  body.resolve({ items: [], checkoutAvailability: { newCheckoutEnabled: true } });
  await first;
  assert.deepEqual(f.calls, beforeLateBody);
});

test("a saved-cart restore may settle and notify, but its obsolete result cannot overwrite the current page", async () => {
  const restored = deferred();
  const f = cartLoadFixture(() => ({ ok: true, json: async () => ({ items: [] }) }), {
    readAnonymousCartItems: () => [{ id: "saved-line" }],
    mergeAnonymousCartIntoAccount: () => restored.promise,
  });
  const first = f.load("restore");
  await flush();
  f.scope.loadRequestRef.current += 1;
  const beforeRestoreSettles = f.calls.length;
  restored.resolve({ mergedCount: 1, rejectedCount: 1, retryableFailure: true, errors: ["Old restore problem"] });
  await first;
  assert.deepEqual(f.calls.slice(beforeRestoreSettles), [["notify", null]], "committed changes still notify counts without stale errors, refreshes or busy-state writes");
});

test("a cart response arriving after departure cannot write state or start a guest restore", async () => {
  const response = deferred();
  const f = cartLoadFixture(() => response.promise, { readAnonymousCartItems: () => [{ id: "saved-line" }] });
  const first = f.load("restore");
  await flush();
  f.scope.routeActiveRef.current = false;
  const beforeDeparture = structuredClone(f.calls);
  response.resolve({ ok: true, json: async () => ({ items: [] }) });
  await first;
  assert.deepEqual(f.calls, beforeDeparture);
});

test("an unmounted cart ignores a queued reload altogether", async () => {
  const f = cartLoadFixture(() => { throw new Error("Unexpected request after departure"); });
  f.scope.routeActiveRef.current = false;
  await f.load();
  assert.deepEqual(f.calls, []);
});

test("cart lifetime cleanup invalidates an old load even if effects immediately set up again", async () => {
  const response = deferred();
  const f = cartLoadFixture(() => response.promise);
  const tree = ts.createSourceFile("cart.tsx", readFileSync(source("src/app/cart/page.tsx"), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let effect;
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === "React.useEffect"
      && node.arguments[0]?.getText(tree).includes("routeAbortRef.current = controller")) {
      effect = node.arguments[0].getText(tree);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.ok(effect);
  const scope = {
    routeAbortRef: { current: null }, routeActiveRef: f.scope.routeActiveRef,
    loadRequestRef: f.scope.loadRequestRef,
    checkoutAttemptRef: { current: 0 }, resumeGenerationRef: { current: 0 },
  };
  const compiled = ts.transpileModule(`const effect = ${effect};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const setup = new Function(...Object.keys(scope), `${compiled}; return effect;`)(...Object.values(scope));
  const cleanup = setup();
  const first = f.load();
  await flush();
  const oldController = scope.routeAbortRef.current;
  cleanup();
  const stop = setup();
  assert.equal(oldController.signal.aborted, true);
  assert.equal(f.scope.routeActiveRef.current, true);
  const beforeLateResponse = structuredClone(f.calls);
  response.resolve({ ok: true, json: async () => ({ items: [] }) });
  await first;
  assert.deepEqual(f.calls, beforeLateResponse);
  stop();
});

test("browser cleanup failure reports the error without retrying a confirmed restore", async () => {
  let responses = 0;
  const restored = { items: [{ id: "restored-line", listing: { id: "oak" } }], checkoutAvailability: { newCheckoutEnabled: true } };
  const f = cartLoadFixture(() => ({ ok: true, json: async () => ++responses === 1 ? { items: [] } : restored }), {
    readAnonymousCartItems: () => [{ id: "saved-line" }],
    mergeAnonymousCartIntoAccount: async () => ({ mergedCount: 1, rejectedCount: 0, retryableFailure: true, remainingItems: [], errors: ["Some pieces need another try"] }),
  });
  await f.load("restore");
  assert.equal(f.calls.filter(([name]) => name === "fetch").length, 2);
  assert.deepEqual(f.calls.filter(([name]) => name === "items"), [["items", restored.items]]);
  assert.equal(f.calls.some(([name, message]) => name === "error" && message === "Some pieces need another try"), true);
  assert.deepEqual(f.calls.slice(-2), [["loading", false], ["loaded", true]]);
});

test("explicit restore retry only sends unchanged missing options from the failed attempt", async () => {
  const line = (option) => ({
    lineKey: "oak:" + option, listingId: "oak", selectedVariantOptionIds: [option], quantity: 1, addedAt: 1,
  });
  const saved = ["a", "b", "c", "d", "e", "f"].map(line);
  const inCart = (option) => ({ listing: { id: "oak" }, selectedVariantOptionIds: [option] });
  let local = saved;
  const account = [inCart("a")];
  const attempts = [];
  const f = cartLoadFixture(() => ({ ok: true, json: async () => ({ items: account }) }), {
    readAnonymousCartItems: () => local,
    mergeAnonymousCartIntoAccount: async (_viewer, items) => {
      attempts.push(items);
      return attempts.length === 1
        ? { retryableFailure: true, errors: ["Restore unconfirmed"], remainingItems: saved }
        : { mergedCount: 1, errors: [], remainingItems: [] };
    },
  });
  await f.load("restore");
  const alert = f.calls.filter(([key]) => key === "error").at(-1)[1];
  assert.equal(alert.message, "Restore unconfirmed");
  assert.deepEqual(alert.retry, saved.slice(1));
  account.push(inCart("b"));
  local = [saved[0], saved[1], { ...saved[2], quantity: 2 }, { ...saved[3], addedAt: 2 }, saved[5], line("new")];
  await f.load("restore", alert.retry);
  assert.deepEqual(attempts, [saved, [saved[5]]]);
  assert.equal(f.calls.filter(([key]) => key === "error").at(-1)[1], null);
});

test("the read after a restore distinguishes lost access from a temporary failure", async () => {
  const line = { lineKey: "tray:", listingId: "tray", selectedVariantOptionIds: [], quantity: 1, addedAt: 1 };
  for (const status of [401, 403, 409, 429, 503]) {
    let reads = 0;
    const f = cartLoadFixture(() => ++reads === 1
      ? { ok: true, json: async () => ({ items: [] }) }
      : { ok: false, status, json: async () => ({ error: "Could not read" }) }, {
      readAnonymousCartItems: () => [line],
      mergeAnonymousCartIntoAccount: async () => ({ mergedCount: 1, remainingItems: [], errors: [] }),
    });
    await f.load("restore");
    assert.equal(reads, 2);
    const lostAccess = [401, 403, 409].includes(status);
    assert.deepEqual(f.calls.filter(([name]) => name === "failed"),
      [["failed", lostAccess ? "access" : "temporary"]]);
    assert.deepEqual(f.calls.filter(([name]) => name === "error").at(-1),
      ["error", "Could not read", lostAccess ? "access" : "cart"]);
  }
});

test("a passive refresh keeps only unresolved guest retries, including across a failed read", async () => {
  const line = (id) => ({
    lineKey: "oak:" + id, listingId: "oak", selectedVariantOptionIds: [id], quantity: 1, addedAt: 1,
  });
  const saved = ["a", "b", "c"].map(line);
  const writes = [];
  let local = saved;
  let items = [];
  let offline = false;
  const f = cartLoadFixture(() => {
    if (offline) throw new Error("Offline");
    return { ok: true, json: async () => ({ items }) };
  }, {
    readAnonymousCartItems: () => local,
    mergeAnonymousCartIntoAccount: async (_viewer, sent) => {
      writes.push(sent);
      return writes.length === 1
        ? { retryableFailure: true, remainingItems: saved, errors: ["Restore unconfirmed"] }
        : { mergedCount: 1, remainingItems: [], errors: [] };
    },
  });
  const lastError = () => f.calls.filter(([key]) => key === "error").at(-1)[1];
  await f.load("restore");
  assert.deepEqual(lastError().retry, saved);
  items = [{ listing: { id: "oak" }, selectedVariantOptionIds: ["b"] }];
  local = [saved[0], saved[1], { ...saved[2], quantity: 2 }, line("new")];
  await f.load();
  assert.deepEqual(lastError(), { message: "Restore unconfirmed", retry: [saved[0]] });
  offline = true;
  await f.load();
  assert.deepEqual(lastError(), { message: "Offline", retry: [saved[0]] });
  offline = false;
  items = [];
  local = saved;
  await f.load();
  assert.deepEqual(lastError().retry, [saved[0]], "a resolved line cannot reappear when removed");
  assert.deepEqual(writes, [saved]);
  await f.load("restore", lastError().retry);
  await f.load();
  assert.equal(lastError(), null);
  assert.deepEqual(writes, [saved, [saved[0]]]);
});

test("a lost verification read cannot offer unrelated guest items for restore", async () => {
  const a = { listingId: "oak", lineKey: "oak:", quantity: 1, addedAt: 1 };
  const b = { ...a, listingId: "pine", lineKey: "pine:" };
  let local = [a];
  let reads = 0;
  const writes = [];
  const f = cartLoadFixture(() => {
    if (++reads === 2) throw new Error("Offline");
    return { ok: true, json: async () => ({ items: [] }) };
  }, {
    readAnonymousCartItems: () => local,
    mergeAnonymousCartIntoAccount: async (_viewer, sent) => {
      writes.push(sent);
      local = [a, b];
      return { retryableFailure: true, remainingItems: [a], errors: ["Restore unconfirmed"] };
    },
  });
  await f.load("restore");
  const alert = f.calls.filter(([key]) => key === "error").at(-1)[1];
  assert.deepEqual(alert, { message: "Offline", retry: [a] });
  await f.load("restore", alert.retry);
  assert.deepEqual(writes, [[a], [a]]);
});

test("a failed retry read never broadens the next retry to all browser items", async () => {
  const retry = [{ lineKey: "oak:", listingId: "oak", quantity: 1, addedAt: 1 }];
  const f = cartLoadFixture(() => { throw new Error("Offline"); });
  await f.load("restore", retry);
  const alert = f.calls.filter(([key]) => key === "error").at(-1)[1];
  assert.deepEqual(alert, { message: "Offline", retry });
});

test("refreshing after removal or payment cannot recreate a guest line whose restore reply was lost", async () => {
  const saved = { id: "saved-line", listing: { id: "oak" }, lineKey: "oak:", quantity: 2 };
  let account = [];
  let attempts = 0;
  const f = cartLoadFixture(() => ({ ok: true, json: async () => ({ items: account }) }), {
    readAnonymousCartItems: () => [saved],
    mergeAnonymousCartIntoAccount: async () => {
      attempts++;
      account = [saved];
      return { mergedCount: 0, rejectedCount: 0, retryableFailure: true, remainingItems: [saved], errors: ["Restore unconfirmed"] };
    },
  });
  await f.load("restore");
  assert.deepEqual(account, [saved]);
  assert.equal(f.calls.filter(([key]) => key === "error").at(-1)[1], "Restore unconfirmed");
  account = [];
  await f.load();
  assert.equal(attempts, 1);
  assert.deepEqual(account, []);
  assert.deepEqual(f.calls.filter(([name]) => name === "items").at(-1), ["items", []]);
  assert.equal(f.calls.filter(([name]) => name === "fetch").length, 3);
});

for (const delay of [false, true]) {
  test("an observed guest restore stays removed on remount" + (delay ? " after a lost verification" : ""), async () => {
    const oak = { listingId: "oak", lineKey: "oak:", quantity: 2, addedAt: 42, snapshot: { title: "Oak" } };
    let local = [oak], account = [], reads = 0;
    const sends = [];
    const mount = () => cartLoadFixture(() => {
      if (++reads === 2 && delay) throw new Error("Offline");
      return { ok: true, json: async () => ({ items: account }) };
    }, {
      readAnonymousCartItems: () => local,
      clearAnonymousCart: () => { local = []; return true; },
      mergeAnonymousCartIntoAccount: async (_viewer, sent) => {
        sends.push(sent);
        account = [{ listing: { id: "oak" }, quantity: 2 }];
        return { retryableFailure: true, remainingItems: sent, errors: ["Reply lost"] };
      },
    });
    const first = mount();
    await first.load("restore");
    if (delay) {
      assert.deepEqual(local, [oak]);
      await first.load();
    }
    assert.equal(first.calls.filter(([k]) => k === "error").at(-1)[1], null, "verified items need no warning");
    account = [];
    await first.load();
    await mount().load("restore");
    assert.deepEqual(sends, [[oak]]);
    assert.deepEqual(local, []);
  });
}

function interruptedCart(fault) {
  const piece = (id) => ({
    lineKey: id + ":", listingId: id, quantity: 2, addedAt: 8, selectedVariantOptionIds: [],
    snapshot: { title: id, sellerId: "shop", sellerName: "Maker", priceCents: 800 },
  });
  let raw = JSON.stringify([piece("oak")]), blocked = false;
  const storage = {
    getItem: () => raw, setItem: (_, next) => { if (blocked) throw Error("Full"); raw = next; },
    removeItem: () => { raw = null; },
  };
  const ports = {
    storage,
    readAnonymousCartItems: () => guest.readAnonymousCartItems(storage),
    tryReadAnonymousCartItems: () => guest.tryReadAnonymousCartItems(storage),
    writeAnonymousCartItems: rows => guest.writeAnonymousCartItems(rows, storage),
    clearAnonymousCart: () => guest.clearAnonymousCart(storage),
  };
  const posts = [], account = new Map();
  const mount = (interrupt = false) => {
    let page;
    const fetch = async (url, init) => {
      if (url === "/api/cart/add") {
        const { listingId, quantity } = JSON.parse(init.body).restore;
        posts.push(listingId);
        if (listingId === "ash") return { ok: false, status: 400, json: async () => ({ error: "Ash is unavailable." }) };
        if (!interrupt || fault !== "unsent") account.set(listingId, quantity);
        if (interrupt && fault === "leave") page.scope.routeActiveRef.current = false;
        else if (interrupt) throw Error("Lost reply");
        return { ok: true, json: async () => ({ ok: true }) };
      }
      assert.equal(url, "/api/cart");
      if (interrupt && posts.length) throw Error("Lost verification");
      const items = [...account].map(([id, quantity]) => ({ listing: { id }, quantity }));
      return { ok: true, json: async () => ({ items }) };
    };
    const merge = bindSourceFunction("src/app/cart/page.tsx", "mergeAnonymousCartIntoAccount",
      { ...guestMerge, ...ports, checkoutViewerHeaders, fetch });
    page = cartLoadFixture(null, { ...ports, fetch, mergeAnonymousCartIntoAccount: merge });
    return { ...page, alert: () => page.calls.filter(([k]) => k === "error").at(-1)?.[1] };
  };
  return { mount, posts, account, piece, ...ports, block: () => { blocked = true; } };
}

for (const change of ["discard", "quantity", "replace", "sibling", "unchanged"]) {
  test("a delayed stock fallback respects another tab's cart choice: " + change, async () => {
    const cart = interruptedCart("unsent");
    const rowBefore = cart.piece("oak");
    cart.writeAnonymousCartItems([{ ...rowBefore, lineKey: "oak:red", selectedVariantOptionIds: ["red"],
      snapshot: { ...rowBefore.snapshot, listingType: "IN_STOCK", maxQuantity: 2 },
    }]);
    const reply = deferred(), started = deferred(), posts = [];
    const fetch = async (url, init) => {
      if (url === "/api/cart") {
        const items = [{ listing: { id: "oak" }, selectedVariantOptionIds: ["other"], quantity: 1 }];
        if (cart.account.has("oak")) items.push({ listing: { id: "oak" }, selectedVariantOptionIds: ["red"], quantity: cart.account.get("oak") });
        return Response.json({ items });
      }
      assert.equal(url, "/api/cart/add");
      const { listingId, quantity } = JSON.parse(init.body).restore;
      posts.push(quantity);
      if (posts.length === 1) {
        started.resolve();
        return reply.promise;
      }
      cart.account.set(listingId, quantity);
      return Response.json({ ok: true });
    };
    const merge = bindSourceFunction("src/app/cart/page.tsx", "mergeAnonymousCartIntoAccount",
      { ...guestMerge, ...cart, checkoutViewerHeaders, fetch });
    const mount = () => cartLoadFixture(null, { ...cart, fetch, mergeAnonymousCartIntoAccount: merge });
    const loading = mount().load("restore");
    await Promise.race([started.promise, loading]);
    const [row] = cart.readAnonymousCartItems();
    assert.equal(row.restorePending, true);
    if (change === "discard") {
      const b = mount();
      await b.load("restore");
      const choice = b.calls.filter(([name]) => name === "error").at(-1)[1];
      assert.ok(choice.review);
      await b.load("discard", choice.retry);
      assert.deepEqual(cart.readAnonymousCartItems(), []);
    } else if (change === "quantity") {
      cart.writeAnonymousCartItems([{ ...row, quantity: 1 }]);
    } else if (change === "replace") {
      cart.writeAnonymousCartItems([{ ...row, addedAt: row.addedAt + 1 }]);
    } else if (change === "sibling") {
      const sibling = { ...cart.piece("oak"), lineKey: "oak:other", selectedVariantOptionIds: ["other"], quantity: 1 };
      cart.writeAnonymousCartItems([{ ...row, snapshot: { ...row.snapshot, maxQuantity: 3 } }, sibling]);
    }
    const before = cart.readAnonymousCartItems();
    reply.resolve(Response.json({ addable: 1, inCart: 1, lineInCart: 0 }, { status: 400 }));
    await loading;
    const valid = change === "unchanged" || change === "sibling";
    assert.deepEqual(posts, valid ? [2, 1] : [2]);
    assert.equal(cart.account.get("oak"), valid ? 1 : undefined);
    assert.deepEqual(cart.readAnonymousCartItems(), valid ? before.slice(1) : before);
  });
}

for (const fault of ["lost", "leave", "unsent"]) {
  test("a remount asks before replaying an uncertain guest choice after " + fault, async () => {
    const cart = interruptedCart(fault);
    await cart.mount(true).load("restore");
    assert.equal(cart.account.get("oak"), fault === "unsent" ? undefined : 2);
    cart.account.delete("oak"); // Another signed-in browser removed it, or no write ever arrived.
    const next = cart.mount();
    await next.load("restore");
    assert.deepEqual(cart.posts, ["oak"]);
    assert.ok(next.alert().review);
    assert.equal(cart.readAnonymousCartItems()[0].quantity, 2);
    await next.load(fault === "unsent" ? "restore" : "discard", next.alert().retry);
    assert.equal(cart.account.get("oak"), fault === "unsent" ? 2 : undefined);
    assert.equal(cart.posts.length, fault === "unsent" ? 2 : 1);
    assert.deepEqual(cart.readAnonymousCartItems(), []);
    assert.equal(next.alert(), null);
  });
}

for (const action of ["mount", "refresh", "restore", "discard"]) {
  test("a failed second saved-cart read preserves review during " + action, async () => {
    const cart = interruptedCart("unsent");
    await cart.mount(true).load("restore");
    const next = cart.mount();
    if (action !== "mount") await next.load("restore");
    const before = cart.readAnonymousCartItems();
    const read = cart.storage.getItem;
    let reads = 0;
    cart.storage.getItem = () => {
      if (++reads === 2) throw Error("Storage unavailable");
      return read();
    };
    await next.load(action === "mount" ? "restore" : action,
      action === "restore" || action === "discard" ? next.alert().retry : undefined);
    cart.storage.getItem = read;
    const warning = next.alert();
    assert.ok(warning?.review);
    assert.deepEqual(warning.retry, before);
    assert.deepEqual(cart.readAnonymousCartItems(), before);
    assert.deepEqual(cart.posts, ["oak"]);
    assert.equal(cart.account.size, 0);
    if (action !== "discard") assert.deepEqual(next.calls.filter(([k]) => k === "failed").at(-1), ["failed", null]);
    await next.load(action === "discard" ? "discard" : "restore", warning.retry);
    assert.deepEqual(cart.posts, action === "discard" ? ["oak"] : ["oak", "oak"]);
    assert.equal(cart.account.get("oak"), action === "discard" ? undefined : 2);
    assert.deepEqual(cart.readAnonymousCartItems(), []);
    assert.equal(next.alert(), null);
  });
}

for (const choice of ["restore", "discard"]) {
  for (const peer of ["unchanged", "in account", "replaced", "pending"]) {
    test(`mixed saved cart after an unreadable review: ${choice}, ${peer}`, async () => {
      const cart = interruptedCart("unsent");
      await cart.mount(true).load("restore");
      const [oak] = cart.readAnonymousCartItems();
      const pine = cart.piece("pine");
      cart.writeAnonymousCartItems([oak, pine]);
      if (peer === "in account") cart.account.set("pine", 1);
      const page = cart.mount();
      const read = cart.storage.getItem;
      let reads = 0;
      cart.storage.getItem = () => {
        if (++reads === 2) throw Error("Storage unavailable");
        return read();
      };
      await page.load("restore");
      cart.storage.getItem = read;
      const warning = page.alert();
      assert.ok(warning?.review);
      assert.deepEqual(warning.retry, cart.readAnonymousCartItems());
      assert.deepEqual(warning.retry.map(row => row.listingId), ["oak", "pine"]);
      assert.deepEqual(cart.posts, ["oak"]);
      const replacement = peer === "replaced" ? { ...pine, addedAt: 10 }
        : peer === "pending" ? { ...pine, restorePending: true } : null;
      if (replacement) cart.writeAnonymousCartItems([oak, replacement]);
      const keep = replacement ? cart.readAnonymousCartItems().slice(1) : [];
      await page.load(choice, warning.retry);
      assert.deepEqual(cart.readAnonymousCartItems(), keep);
      const restorePine = choice === "restore" && peer === "unchanged";
      assert.deepEqual(cart.posts, choice === "discard" ? ["oak"] : restorePine ? ["oak", "oak", "pine"] : ["oak", "oak"]);
      assert.equal(cart.account.get("pine"), peer === "in account" ? 1 : restorePine ? 2 : undefined);
      if (peer === "in account" && choice === "restore") assert.match(page.alert(), /quantities changed/);
      if (!replacement) {
        await cart.mount().load("restore");
        assert.deepEqual(cart.readAnonymousCartItems(), []);
        assert.equal(cart.posts.filter(id => id === "pine").length, restorePine ? 1 : 0);
      }
    });
  }
}

test("discard keeps the review open if it cannot verify the saved cart", async () => {
  const cart = interruptedCart("unsent");
  await cart.mount(true).load("restore");
  const next = cart.mount();
  await next.load("restore");
  const before = next.alert();
  assert.ok(before.review);
  const read = cart.storage.getItem;
  cart.storage.getItem = () => { throw Error("Storage unavailable"); };
  await next.load("discard", before.retry);
  const warning = next.alert();
  assert.ok(warning?.review);
  assert.match(warning.message, /read your saved cart/);
  assert.deepEqual(warning.retry, before.retry);
  cart.storage.getItem = read;
  assert.deepEqual(cart.readAnonymousCartItems(), before.retry);
  await next.load("discard", warning.retry);
  assert.equal(next.alert(), null);
  assert.deepEqual(cart.readAnonymousCartItems(), []);
  assert.deepEqual(cart.posts, ["oak"]);
});

for (const method of ["removeItem", "setItem"]) {
  test("discard keeps retry available when storage refuses " + method, async () => {
    const cart = interruptedCart("unsent");
    await cart.mount(true).load("restore");
    const page = cart.mount();
    await page.load("restore");
    const requested = page.alert().retry;
    if (method === "setItem") cart.writeAnonymousCartItems([...requested, cart.piece("pine")]);
    const before = cart.readAnonymousCartItems();
    const original = cart.storage[method];
    cart.storage[method] = () => { throw Error("Write refused"); };
    await page.load("discard", requested);
    const warning = page.alert();
    assert.deepEqual(cart.readAnonymousCartItems(), before);
    assert.ok(warning?.review);
    assert.match(warning.message, /discard/i);
    assert.deepEqual(warning.retry, requested);
    cart.storage[method] = original;
    await page.load("discard", warning.retry);
    assert.equal(page.alert(), null);
    assert.deepEqual(cart.readAnonymousCartItems(), before.slice(1));
    assert.deepEqual(cart.posts, ["oak"]);
  });
}

test("an interrupted option cannot hide a rejection for another piece", async () => {
  const cart = interruptedCart("unsent");
  await cart.mount(true).load("restore");
  const [saved] = cart.readAnonymousCartItems();
  cart.writeAnonymousCartItems([saved, cart.piece("ash")]);
  const next = cart.mount();
  await next.load("restore");
  assert.deepEqual(cart.posts, ["oak", "ash"]);
  assert.match(next.alert().message, /Ash is unavailable/);
  assert.deepEqual(next.alert().retry.map(row => row.listingId), ["oak"]);
  cart.writeAnonymousCartItems([{ ...saved, quantity: 3 }, cart.piece("pine")]);
  await next.load("discard", next.alert().retry);
  assert.deepEqual(cart.readAnonymousCartItems().map(row => [row.listingId, row.quantity]), [["oak", 3], ["pine", 2]]);
});

test("a browser that cannot record a restore retains the only copy and offers a retry", async () => {
  const cart = interruptedCart("unsent");
  cart.block();
  const next = cart.mount();
  await next.load("restore");
  assert.deepEqual(cart.posts, []);
  assert.deepEqual(next.alert().retry, cart.readAnonymousCartItems());
  assert.equal(next.alert().retry[0].listingId, "oak");
});

test("a confirming read retains changed, unrequested and unconfirmed browser choices", async () => {
  const guest = (id) => ({
    listingId: id, lineKey: id + ":", quantity: 2, addedAt: 42, snapshot: { title: id },
  });
  const saved = ["confirmed", "replaced", "edited", "snapshot", "other", "missing"].map(guest);
  const expected = [
    { ...saved[1], addedAt: 44 }, { ...saved[2], quantity: 3 },
    { ...saved[3], snapshot: { title: "New" } }, saved[4], saved[5], guest("new"),
  ];
  let local = saved, items = [];
  const f = cartLoadFixture(() => ({ ok: true, json: async () => ({ items }) }), {
    readAnonymousCartItems: () => local,
    writeAnonymousCartItems: remaining => { local = remaining; return true; },
    mergeAnonymousCartIntoAccount: async () => {
      local = [saved[0], ...expected];
      items = local.filter(x => x.listingId !== "missing").map(x => ({
        listing: { id: x.listingId }, quantity: x.listingId === "other" ? 1 : 2,
      }));
      return { retryableFailure: true, remainingItems: saved, errors: ["Reply lost"] };
    },
  });
  await f.load("restore");
  assert.deepEqual(local, expected);
  assert.deepEqual(f.calls.filter(([k]) => k === "error").at(-1)[1].retry, [saved[5]]);
});

test("retry leaves a replaced guest snapshot alone even if the quantity returns to its old value", async () => {
  const initial = { listingId: "oak", lineKey: "oak:", quantity: 2, addedAt: 42, snapshot: { priceCents: 500 } };
  let local = [initial], attempts = 0;
  const f = cartLoadFixture(() => ({ ok: true, json: async () => ({ items: [] }) }), {
    readAnonymousCartItems: () => local,
    mergeAnonymousCartIntoAccount: async () => {
      attempts++;
      return { retryableFailure: true, remainingItems: [initial], errors: ["Reply lost"] };
    },
  });
  await f.load("restore");
  const retry = f.calls.filter(([k]) => k === "error").at(-1)[1].retry;
  local = [{ ...initial, snapshot: { priceCents: 550 } }];
  await f.load("restore", retry);
  assert.equal(attempts, 1);
  assert.equal(local[0].snapshot.priceCents, 550);
});

for (const confirmed of [true, false]) {
  test("adding a different option keeps the first option's " + (confirmed ? "confirmation" : "retry"), async () => {
    const { addAnonymousCartItem, readAnonymousCartItems, writeAnonymousCartItems } = await import("../src/lib/anonymousCart.ts");
    let raw = null;
    const storage = { getItem: () => raw, setItem: (_key, value) => { raw = value; } };
    const add = (option, maxQuantity) => addAnonymousCartItem({
      listingId: "piece", selectedVariantOptionIds: [option], quantity: 1,
      snapshot: { title: "Desk", sellerId: "maker", sellerName: "Shop", priceCents: 1000, maxQuantity },
    }, storage);
    assert.ok(add("oak", 5).ok);
    let items = [];
    const f = cartLoadFixture(() => ({ ok: true, json: async () => ({ items }) }), {
      readAnonymousCartItems: () => readAnonymousCartItems(storage),
      writeAnonymousCartItems: rows => writeAnonymousCartItems(rows, storage),
      mergeAnonymousCartIntoAccount: async (_viewer, sent) => {
        assert.ok(add("ash", 4).ok);
        if (confirmed) items = [{ listing: { id: "piece" }, selectedVariantOptionIds: ["oak"], quantity: 1 }];
        return { retryableFailure: true, remainingItems: sent, errors: ["Reply lost"] };
      },
    });
    await f.load("restore");
    const local = readAnonymousCartItems(storage);
    assert.deepEqual(local.map(item => item.lineKey), confirmed ? ["piece:ash"] : ["piece:oak", "piece:ash"]);
    assert.ok(local.every(item => item.snapshot.maxQuantity === 4));
    const alert = f.calls.filter(([k]) => k === "error").at(-1)[1];
    if (confirmed) assert.equal(alert, null);
    else assert.deepEqual(alert.retry?.map(x => x.lineKey), ["piece:oak"]);
  });
}

test("an unavailable browser store warns without proposing another confirmed add", async () => {
  const saved = [{ listingId: "oak", lineKey: "oak:", quantity: 2, addedAt: 42, snapshot: { title: "Oak" } }];
  let items = [];
  const f = cartLoadFixture(() => ({ ok: true, json: async () => ({ items }) }), {
    readAnonymousCartItems: () => saved,
    clearAnonymousCart: () => false,
    mergeAnonymousCartIntoAccount: async () => {
      items = [{ listing: { id: "oak" }, quantity: 2 }];
      return { retryableFailure: true, remainingItems: saved, errors: ["Reply lost"] };
    },
  });
  await f.load("restore");
  assert.match(f.calls.filter(([k]) => k === "error").at(-1)[1], /couldn't clear restored items/);
  assert.deepEqual(f.calls.filter(([k]) => k === "items").at(-1)[1], items);
});

test("signed-out refresh still displays the saved browser cart", async () => {
  const saved = [{ id: "saved-line" }];
  const f = cartLoadFixture(() => ({ status: 401 }), { readAnonymousCartItems: () => saved });
  await f.load();
  assert.deepEqual(f.calls.filter(([name]) => name === "items"), [["items", saved]]);
});

for (const kind of ["single", "cart"]) {
  test(`${kind} requires a new shipping choice after rejection without reopening payment`, async () => {
    const f = creationFixture(kind, () => ({ ok: false, json: async () => ({ code: "SHIPPING_CHANGED", error: "Choose again" }) }));
    await f.proceed();
    const refresh = f.calls.find(([action]) => action === "refresh")[1];
    const reset = f.calls.find(([action]) => action === (kind === "cart" ? "rates" : "rate"))[1];
    if (kind === "cart") {
      assert.deepEqual(refresh({ other: 2 }), { other: 2, "fixture-maker": 1 });
      assert.deepEqual(reset({ other: chosen, ...f.scope.selectedRates }), { other: chosen });
      assert.deepEqual(f.calls.find(([action]) => action === "rateReview"),
        ["rateReview", { sellerIds: ["fixture-maker"], message: "Choose again" }]);
    } else {
      assert.equal(refresh(5), 6);
      assert.equal(reset, null);
      assert.deepEqual(f.calls.find(([action]) => action === "requireChoice"), ["requireChoice", true]);
    }
    assert.equal(f.calls.some(([action]) => action === "step"), false);
    assert.equal(f.calls.find(([action]) => action === "fetch")[2].headers["X-Checkout-Viewer"], "viewer");
  });

  test(`${kind} checkout creation dispatches once for two immediate clicks`, async () => {
    const pending = deferred();
    const f = creationFixture(kind, () => pending.promise);
    const first = f.proceed();
    const second = f.proceed();
    pending.resolve(readySession());
    await Promise.all([first, second]);
    assert.equal(f.calls.filter(([name]) => name === "fetch").length, 1);
    assert.equal(f.calls.some(([name]) => name === "rollback"), false, "a duplicate click must not void its own payable session");
    assert.equal(f.calls.some(([name, step]) => name === "step" && step === "payment"), true);
    assert.equal(f.scope.creatingSessionRef.current, false);
  });

  test(`${kind} checkout creation unlocks after a failure and permits a deliberate retry`, async () => {
    let attempts = 0;
    const f = creationFixture(kind, () => ++attempts === 1
      ? { ok: false, json: async () => ({ error: "Fixture temporarily unavailable" }) }
      : readySession());
    await f.proceed();
    assert.equal(f.scope.creatingSessionRef.current, false);
    await f.proceed();
    assert.equal(attempts, 2);
    assert.equal(f.calls.some(([name, step]) => name === "step" && step === "payment"), true);
    assert.equal(f.calls.some(([name]) => name === "rollback"), false);
  });
}

test("closing Buy Now during creation still rolls back the late session and releases its request lock", async () => {
  const pending = deferred();
  const f = creationFixture("single", () => pending.promise);
  const first = f.proceed();
  f.scope.isOpenRef.current = false;
  f.scope.createSessionRequestRef.current += 1;
  pending.resolve(readySession());
  await first;
  assert.deepEqual(f.calls.filter(([name]) => name === "rollback"), [["rollback", ["cs_fixture"]]]);
  assert.equal(f.calls.some(([name]) => name === "secret"), false);
  assert.equal(f.scope.creatingSessionRef.current, false);
});

test("browser history invalidates cart creation before it shows the previous step", () => {
  const file = "src/app/cart/page.tsx";
  const tree = ts.createSourceFile(file, readFileSync(source(file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let effect;
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === "React.useEffect"
      && node.arguments[0]?.getText(tree).includes("lastUrlStepRef.current === urlStep")) {
      effect = node.arguments[0].getText(tree);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.ok(effect);

  const calls = [];
  const scope = {
    heldCheckout: null, receipt: null, lastUrlStepRef: { current: "shipping" },
    undoRequests: { current: new Set() },
    urlStep: "address",
    step: "shipping",
    creatingSessionRef: { current: true },
    checkoutAttemptRef: { current: 4 },
    completedSessionIds: new Set(),
    router: { replace: (...args) => calls.push(["replace", ...args]) },
    handleReturnToShippingFromPayment() {},
    setStep: (value) => calls.push(["step", value]),
  };
  const compiled = ts.transpileModule(`const effect = ${effect};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function(...Object.keys(scope), `${compiled}; effect();`)(...Object.values(scope));

  assert.equal(scope.checkoutAttemptRef.current, 5);
  assert.deepEqual(calls, [["step", "address"]]);
});

test("an invalidated cart creation keeps its lock until late-session rollback settles", async () => {
  const response = deferred();
  const rollback = deferred();
  const f = creationFixture("cart", () => response.promise, {
    rollbackCheckoutSessions: async (ids) => {
      f.calls.push(["rollback", ids]);
      return rollback.promise;
    },
  });
  let finished = false;
  const pending = f.proceed().then(() => { finished = true; });
  f.scope.checkoutAttemptRef.current += 1;
  response.resolve(readySession());
  await flush();
  await flush();

  assert.deepEqual(f.calls.filter(([name]) => name === "rollback"), [["rollback", ["cs_fixture"]]]);
  assert.equal(finished, false);
  assert.equal(f.scope.creatingSessionRef.current, true);

  rollback.resolve({ ok: true });
  await pending;
  assert.equal(finished, true);
  assert.equal(f.scope.creatingSessionRef.current, false);
  assert.equal(f.calls.some(([name, step]) => name === "step" && step === "payment"), false);
});

test("Buy Now cannot create a replacement session while established-session rollback is pending", async () => {
  const f = creationFixture("single", readySession, {
    rollbackSessionPromiseRef: { current: Promise.resolve(true) },
  });
  await f.proceed();
  assert.equal(f.calls.some(([name]) => name === "fetch"), false);
});

for (const failure of ["price-change", "broken-response"]) {
  test(`an invalidated cart creation cannot apply a late ${failure} to the next page`, async () => {
    const pending = deferred();
    const f = creationFixture("cart", () => pending.promise);
    const first = f.proceed();
    f.scope.checkoutAttemptRef.current += 1;
    pending.resolve(failure === "price-change"
      ? { ok: false, json: async () => ({ code: "PRICE_CHANGED", error: "Old price changed" }) }
      : { ok: false, json: async () => { throw new Error("Old response did not parse"); } });
    await first;
    assert.equal(f.calls.some(([name]) => ["load", "navigate", "clearStorage", "step", "rates"].includes(name)), false);
    assert.deepEqual(f.calls.filter(([name]) => name === "error"), [["error", null]]);
  });
}

test("leaving during the price-refresh await does not clear drafts or navigate back to the cart", async () => {
  const pending = deferred();
  const f = creationFixture("cart", () => ({ ok: false, json: async () => ({ code: "PRICE_CHANGED", error: "Price changed" }) }), {
    load: async () => { f.calls.push(["load"]); return pending.promise; },
  });
  const first = f.proceed();
  await flush();
  assert.equal(f.calls.some(([name]) => name === "load"), true);
  f.scope.checkoutAttemptRef.current += 1;
  pending.resolve();
  await first;
  assert.equal(f.calls.some(([name]) => ["navigate", "clearStorage", "rates", "step"].includes(name)), false);
  assert.deepEqual(f.calls.filter(([name]) => name === "error"), [["error", null]]);
});

for (const ok of [true, false]) {
  test(`leaving during partial-creation rollback keeps cleanup but suppresses stale ${ok ? "success" : "failure"} recovery`, async () => {
    const pending = deferred();
    let responses = 0;
    const f = creationFixture("cart", () => ++responses === 1 ? readySession() : { ok: false, json: async () => ({ error: "Second maker unavailable" }) }, {
      groups: ["first", "second"].map((sellerId) => ({ sellerId, sellerName: sellerId, items: [{ listing: {} }] })),
      selectedRates: { first: { token: "first" }, second: { token: "second" } },
      rollbackCheckoutSessions: async (ids) => { f.calls.push(["rollback", ids]); return pending.promise; },
      applyFailedRollbackRecovery: () => { f.calls.push(["recovery"]); return "payment"; },
    });
    const first = f.proceed();
    await flush();
    assert.deepEqual(f.calls.filter(([name]) => name === "rollback"), [["rollback", ["cs_fixture"]]]);
    f.scope.checkoutAttemptRef.current += 1;
    pending.resolve({ ok });
    await first;
    assert.equal(f.calls.some(([name]) => ["recovery", "navigate", "clearStorage", "secrets", "step"].includes(name)), false);
    assert.deepEqual(f.calls.filter(([name]) => name === "error"), [["error", null]]);
  });
}

// Resolve only the request deadline. The cart remains mounted and can retry.
function stalledCartCheck(t, { readingBody = false, processing = false } = {}) {
  const lifetime = new AbortController();
  const deadline = new AbortController();
  const events = [];
  const delays = [];
  t.after(() => lifetime.abort());
  t.mock.method(AbortSignal, "timeout", ms => { delays.push(ms); return deadline.signal; });
  const capture = key => value => events.push([key, value]);
  const scope = {
    routeActiveRef: { current: true }, resumeGenerationRef: { current: 0 },
    heldCheckout: processing ? { processing: ["cs_processing"] } : null,
    setCheckingHeldCheckout: capture("checking"), setResumingCheckout: capture("resuming"),
    setHeldCheckout: capture("held"), setClientSecrets: capture("forms"),
    setCurrentPaymentIndex: capture("index"), setStep: capture("step"),
    setError: capture("error"), router: { replace: capture("navigate") },
    fetch: async (_url, { signal }) => {
      const wait = () => new Promise((_, reject) => signal.addEventListener("abort", () => {
        // A body read can report AbortError even if the deadline fired.
        reject(readingBody ? new DOMException("Body stopped", "AbortError") : signal.reason);
      }, { once: true }));
      return readingBody ? { status: 200, ok: true, json: wait } : wait();
    },
  };
  return {
    events, delays,
    run: (name, options) => bindSourceFunction("src/app/cart/page.tsx", name, scope)(lifetime.signal, options),
    async expire() {
      await flush();
      deadline.abort(new DOMException("Deadline", "TimeoutError"));
      await flush();
      assert.equal(lifetime.signal.aborted, false);
    },
  };
}

for (const requireVerification of [false, true]) {
  test(`a stalled cart hold lookup releases loading and preserves required verification (${requireVerification})`, async t => {
    const f = stalledCartCheck(t);
    const result = f.run("findHeldCheckout", { requireVerification });
    await f.expire();
    assert.deepEqual(f.events, requireVerification ? [
      ["held", { sellerIds: [], sessionIds: [], unverified: true }],
      ["step", "review"], ["navigate", "/cart"], ["checking", false],
    ] : [["checking", false]]);
    assert.deepEqual(f.delays, [45_000]);
    await result;
  });
}

for (const processing of [false, true]) {
  test(`a stalled cart resume body leaves payment unconfirmed and retry available (processing=${processing})`, async t => {
    const f = stalledCartCheck(t, { readingBody: true, processing });
    const result = f.run("resumeOpenCartCheckout");
    await f.expire();
    assert.deepEqual(f.events.at(-1), ["resuming", false]);
    assert.deepEqual(f.delays, [45_000]);
    assert.equal(await result, "failed");
    assert.match(f.events.at(-2)[1], /timed out/i);
    assert.deepEqual(f.events.slice(2, -2), processing ? [] : [
      ["forms", []], ["index", 0], ["held", { sellerIds: [], sessionIds: [], unverified: true }],
      ["step", "review"], ["navigate", "/cart"],
    ]);
  });
}

test("a held-checkout response parsed after leaving cannot navigate back to the cart", async () => {
  const body = deferred();
  const controller = new AbortController();
  const calls = [];
  const routeActiveRef = { current: true };
  const find = bindSourceFunction("src/app/cart/page.tsx", "findHeldCheckout", {
    fetch: async () => ({ ok: true, json: () => body.promise }), cartResumeGroup, heldCheckoutFromResume, routeActiveRef,
    setHeldCheckout: (held) => calls.push(["held", held]), setStep: (step) => calls.push(["step", step]),
    router: { replace: (href) => calls.push(["navigate", href]) }, setCheckingHeldCheckout() {},
  });
  const pending = find(controller.signal);
  await flush();
  controller.abort();
  routeActiveRef.current = false;
  body.resolve({ clientSecrets: [{ sellerId: "fixture-maker", sellerName: "Maker",
    sessionId: "cs_fixture", secret: "cs_fixture_secret_x" }], completedSessionIds: [], processingSessions: [] });
  await pending;
  assert.deepEqual(calls, []);
});

for (const [label, failure] of [
  ["503", async () => ({ ok: false, status: 503 })],
  ["network error", async () => { throw new TypeError("signal dropped"); }],
  ["429", async () => ({ ok: false, status: 429 })],
]) {
  test(`a passive cart hold lookup ${label} does not disable a fresh checkout`, async () => {
    const calls = [];
    const find = bindSourceFunction("src/app/cart/page.tsx", "findHeldCheckout", {
      fetch: failure,
      cartResumeGroup,
      heldCheckoutFromResume,
      routeActiveRef: { current: true },
      setHeldCheckout: (held) => calls.push(["held", held]),
      setStep: (step) => calls.push(["step", step]),
      router: { replace: (href) => calls.push(["navigate", href]) },
      setCheckingHeldCheckout: (checking) => calls.push(["checking", checking]),
    });
    await find(new AbortController().signal);
    assert.deepEqual(calls, [["checking", false]]);
  });
}

test("a successful but contradictory cart hold reply still fails closed", async () => {
  const calls = [];
  const find = bindSourceFunction("src/app/cart/page.tsx", "findHeldCheckout", {
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ error: "contradictory" }) }),
    cartResumeGroup,
    heldCheckoutFromResume,
    routeActiveRef: { current: true },
    setHeldCheckout: (held) => calls.push(["held", held]),
    setStep: (step) => calls.push(["step", step]),
    router: { replace: (href) => calls.push(["navigate", href]) },
    setCheckingHeldCheckout: (checking) => calls.push(["checking", checking]),
  });
  await find(new AbortController().signal);
  assert.deepEqual(calls, [
    ["held", { sellerIds: [], sessionIds: [], unverified: true }],
    ["step", "review"],
    ["navigate", "/cart"],
    ["checking", false],
  ]);
});

test("a lookup failure after checkout creation reports the server-confirmed hold", async () => {
  const calls = [];
  const find = bindSourceFunction("src/app/cart/page.tsx", "findHeldCheckout", {
    fetch: async () => { throw new TypeError("signal dropped"); },
    cartResumeGroup,
    heldCheckoutFromResume,
    routeActiveRef: { current: true },
    setHeldCheckout: (held) => calls.push(["held", held]),
    setStep: (step) => calls.push(["step", step]),
    router: { replace: (href) => calls.push(["navigate", href]) },
    setCheckingHeldCheckout: (checking) => calls.push(["checking", checking]),
  });
  await find(new AbortController().signal, { requireVerification: true });
  assert.deepEqual(calls, [
    ["held", { sellerIds: [], sessionIds: [], unverified: true }],
    ["step", "review"],
    ["navigate", "/cart"],
    ["checking", false],
  ]);
});

function resumeFixture(overrides, response = () => new Promise(() => {})) {
  const file = "src/components/BuyNowCheckoutModal.tsx";
  const tree = ts.createSourceFile(file, readFileSync(source(file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let effect;
  let dependencies;
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === "useEffect"
      && node.arguments[0]?.getText(tree).includes("/api/cart/checkout/single/resume")) {
      effect = node.arguments[0].getText(tree);
      dependencies = node.arguments[1].getText(tree);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.ok(effect);
  const requests = [];
  const errors = [];
  const scope = {
    checkoutViewerHeaders, viewerId: "viewer",
    setResumeFailed() {}, isOpen: true, isSignedIn: true, creatingSession: false, rollingBackSession: false,
    clientSecret: null, processingId: null, checkingPayment: false, setCheckingPayment() {}, setRollbackNotice() {},
    listingId: "fixture-piece", router: {}, resumeSessionRequestRef: { current: 0 },
    mountedRef: { current: true }, isOpenRef: { current: true }, sessionIdRef: { current: null },
    ...handles, resumeFailed: false, resumingSession: false, rollbackNotice: null, rollbackSessionPromiseRef: { current: null }, resumeOnlyRef: { current: false },
    setError: (error) => errors.push(error), setClientSecret() {}, setSessionId() {}, setResumedEarlierSession() {},
    setProcessingSessionId() {}, setStep() {}, setResumingSession() {},
    fetch: (url, options) => { requests.push({ url, ...options }); return response(); },
    ...overrides,
  };
  const compiled = ts.transpileModule(`const effect = ${effect};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const cleanup = new Function(...Object.keys(scope), `${compiled}; return effect();`)(...Object.values(scope));
  return { requests, cleanup, dependencies, errors };
}

for (const handler of ["findHeldCheckout", "resumeOpenCartCheckout"]) {
  test(`cart resume requests include the viewer expected by ${handler}`, async () => {
    const calls = [];
    const read = bindSourceFunction("src/app/cart/page.tsx", handler, {
      viewerId: "expected", heldCheckout: { processing: ["cs_processing"] },
      routeActiveRef: { current: true }, resumeGenerationRef: { current: 0 },
      setCheckingHeldCheckout() {}, setResumingCheckout() {}, setError() {},
      fetch: async (_url, options) => {
        calls.push(new Headers(options.headers).get("X-Checkout-Viewer"));
        return Response.json({ error: "Try again" }, { status: 503 });
      },
    });
    await read(new AbortController().signal);
    assert.deepEqual(calls, ["expected"]);
  });
}

test("Buy Now resume requests include the viewer of the listing", () => {
  const f = resumeFixture({ viewerId: "expected" });
  f.cleanup?.();
  assert.equal(f.requests.length, 1);
  assert.equal(new Headers(f.requests[0].headers).get("X-Checkout-Viewer"), "expected");
});

test("Buy Now cannot resume a session while its invalidated creation still owns cleanup", () => {
  const f = resumeFixture({ creatingSession: true });
  f.cleanup?.();
  assert.equal(f.requests.length, 0);
  assert.match(f.dependencies, /creatingSession/, "a reopened modal rechecks after creation cleanup settles");
});

test("Buy Now cannot reinstall an established session while close rollback is pending", () => {
  const f = resumeFixture({ rollingBackSession: true });
  f.cleanup?.();
  assert.equal(f.requests.length, 0);
  assert.match(f.dependencies, /rollingBackSession/, "reopening rechecks after established-session rollback settles");
});

test("Buy Now tracks and coalesces established-session rollback until it settles", async () => {
  const pending = deferred();
  const states = [];
  const rollbacks = [];
  const toasts = [];
  const scope = {
    rollbackSessionPromiseRef: { current: null },
    setRollingBackSession: (value) => states.push(value),
    setRollbackNotice: notice => assert.equal(notice, null), setStep() {},
    rollbackCheckoutSessions: async (ids) => {
      rollbacks.push(ids);
      return pending.promise;
    },
    emitToast: (...args) => toasts.push(args),
    ROLLBACK_FAILED_MESSAGE: "rollback failed",
    mountedRef: { current: true },
  };
  const rollback = bindSourceCallback(
    "src/components/BuyNowCheckoutModal.tsx",
    "rollbackEstablishedSession",
    scope,
  );

  const first = rollback("cs_first");
  const second = rollback("cs_second");
  assert.equal(first, second);
  assert.deepEqual(rollbacks, [["cs_first"]]);
  assert.deepEqual(states, [true]);

  pending.resolve("restored");
  await first;
  await flush();
  assert.deepEqual(states, [true, false]);
  assert.equal(scope.rollbackSessionPromiseRef.current, null);
  assert.deepEqual(toasts, []);
});

test("a current payable or processing session does not trigger another resume lookup", () => {
  for (const overrides of [{ clientSecret: "cs_fixture_secret_fixture" }, { processingId: "cs_processing", rollbackNotice: { id: "cs_processing", outcome: "processing" } }]) {
    const f = resumeFixture(overrides);
    f.cleanup?.();
    assert.equal(f.requests.length, 0);
  }
});

test("Buy Now still resumes an earlier checkout when no creation or payment is active", () => {
  const f = resumeFixture({});
  assert.equal(f.requests.length, 1);
  f.cleanup();
  assert.equal(f.requests[0].signal.aborted, true);
});

for (const [label, response] of [
  ["network error", async () => { throw new TypeError("signal dropped"); }],
  ["503", async () => ({ ok: false, status: 503, json: async () => ({ error: "unavailable" }) })],
  ["429", async () => ({ ok: false, status: 429, json: async () => ({ error: "limited" }) })],
]) {
  test(`a passive Buy Now lookup ${label} does not disable a fresh checkout`, async () => {
    const failures = [];
    const f = resumeFixture({
      setResumeFailed: (failed) => failures.push(failed),
    }, response);
    await flush();
    assert.deepEqual(failures, [false]);
    f.cleanup();
  });
}

test("a passive Buy Now lookup timeout does not disable a fresh checkout", () => {
  const failures = [];
  let expire;
  const f = resumeFixture({
    setResumeFailed: (failed) => failures.push(failed),
    setTimeout: (callback) => { expire = callback; return 1; },
    clearTimeout() {},
  });
  expire();
  assert.deepEqual(failures, [false]);
  f.cleanup();
});

test("a failed Buy Now lookup still blocks a server-known held checkout", async () => {
  const failures = [];
  const f = resumeFixture({
    resumeOnlyRef: { current: true },
    setResumeFailed: (failed) => failures.push(failed),
  }, async () => { throw new TypeError("signal dropped"); });
  await flush();
  assert.deepEqual(failures, [false, true]);
  f.cleanup();
});

test("a confirmed resumed payment clears the earlier failure, while an absent session does not claim recovery", async () => {
  for (const data of [{ clientSecret: "cs_fixture_secret_fixture", sessionId: "cs_fixture" }, { processingSessionId: "cs_processing" }, {}]) {
    const f = resumeFixture({}, async () => ({ ok: true, json: async () => ({ sessionId: null, clientSecret: null, completedSessionId: null, processingSessionId: null, ...data }) }));
    await flush();
    assert.deepEqual(f.errors, Object.keys(data).length ? [null] : []);
    f.cleanup();
  }
});

function shippingFixture(t, oldResponse, nextRates) {
  const original = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  t.after(() => Object.assign(globalThis, original));
  let timerId = 0;
  const timers = new Map();
  globalThis.setTimeout = (callback) => { const id = ++timerId; timers.set(id, callback); return id; };
  globalThis.clearTimeout = (id) => timers.delete(id);
  const requests = [];
  const selections = [];
  const fresh = { label: "New address shipping", objectId: "fresh-rate", token: "fresh-token", amountCents: 1234, carrier: "fixture", service: "ground", expiresAt: Math.floor(Date.now() / 1000) + 1800 };
  globalThis.fetch = async (_url, options) => {
    requests.push(options);
    return requests.length === 1 ? oldResponse : { ok: true, json: async () => ({ rates: nextRates ?? [fresh] }) };
  };
  const slots = [];
  let cursor = 0;
  let effects = [];
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useEffect(action, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (previous && deps.every((value, i) => value === previous.deps[i])) return;
      effects.push(() => {
        previous?.cleanup?.();
        slots[index] = { deps, cleanup: action() };
      });
    },
  };
  t.after(() => { for (const slot of slots) slot?.cleanup?.(); });
  const Selector = loadWithStubs(source("src/components/ShippingRateSelector.tsx"), {
    react,
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    "@/lib/money": money,
    "@/lib/apiError": { readApiErrorMessage },
    "@/lib/shippingQuoteState": { preferredAutomaticShippingRate },
    "@/lib/shippingRateBounds": shippingRateBounds,
    "@/lib/checkoutRequest": { checkoutViewerHeaders },
  }).default;
  const render = (postalCode, selectedRate = null, disabled = false) => {
    cursor = 0;
    effects = [];
    const tree = Selector({ viewerId: "viewer", sellerId: "fixture-maker", sellerDisplayName: "Fixture maker", address: { postalCode, city: "Austin", state: "TX" }, onSelect: (rate) => selections.push(rate), selectedRate, disabled });
    for (const effect of effects) effect();
    return tree;
  };
  return { render, requests, selections, timers };
}

test("shipping choices keep service names distinct and show a separate transit estimate only once", async t => {
  const rates = [["Express (2d)", null], ["Express (3d)", null], ["Express (2d)", 4]]
    .map(([service, estDays], i) => ({
      objectId: "quote-only:rate-" + i, carrier: "UPS", service, estDays,
      label: shippingQuoteLabel("UPS " + service, estDays), amountCents: 1234, currency: "usd",
      token: "fixture-" + i, expiresAt: Math.floor(Date.now() / 1000) + 1800,
    }));
  const f = shippingFixture(t, { ok: true, json: async () => ({ rates }) });
  f.render("78701");
  await flush();

  function textParts(node) {
    if (Array.isArray(node)) return node.flatMap(textParts);
    if (typeof node === "string" || typeof node === "number") return [node];
    return node?.props ? textParts(node.props.children) : [];
  }
  const tree = f.render("78701", f.selections.at(-1));
  const labels = tree.props.children.flat().filter(node => node?.type === "label");
  assert.deepEqual(labels.map(node => textParts(node).join(" ").replace(/\s+/gu, " ").trim()), [
    "UPS Express (2d) $12.34",
    "UPS Express (3d) $12.34",
    "UPS Express (2d) In transit after shipping · 4 business days $12.34",
  ]);
});

test("a late old-address quote cannot replace the newer shipping selection", async (t) => {
  const body = deferred();
  const f = shippingFixture(t, { ok: true, json: () => body.promise });
  f.render("78701");
  await flush();
  f.render("78702");
  await flush();
  assert.equal(f.requests[0].signal.aborted, true);
  assert.equal(f.selections.at(-1)?.objectId, "fresh-rate");
  body.resolve({ rates: [{ label: "Stale address shipping", objectId: "stale-rate", token: "stale-token", amountCents: 1, carrier: "fixture", expiresAt: 1 }] });
  await flush();
  assert.deepEqual(f.selections.map((rate) => rate?.objectId), ["fresh-rate"]);
  assert.equal(f.timers.size, 1, "only the current quote owns a refresh timer");
});

test("an aborted old-address error body cannot clear the new quote or show its stale error", async (t) => {
  const body = deferred();
  const f = shippingFixture(t, { ok: false, status: 503, text: () => body.promise, headers: new Headers({ "content-type": "application/json" }) });
  f.render("78701");
  await flush();
  f.render("78702");
  await flush();
  body.reject(new DOMException("The old response was aborted", "AbortError"));
  await flush();
  assert.deepEqual(f.selections.map((rate) => rate?.objectId), ["fresh-rate"]);
  assert.equal(f.render("78702").type, "fieldset", "the current rates remain usable, not a stale error state");
});

function shippingReviewText(tree) {
  const status = tree.props.children.flat().find(node => node?.props?.role === "status");
  return [status?.props.children].flat().join("");
}

const chosen = {
  objectId: "original", label: "Ground", amountCents: 6100, carrier: "Carrier", currency: "usd",
  estDays: 4, subjectHash: "subject", expiresAt: Math.floor(Date.now() / 1000) + 1800, token: "old",
};
for (const [change, patch] of Object.entries({
  price: { amountCents: 27000 }, currency: { currency: "cad" }, transit: { estDays: 8 },
  pickup: { objectId: "pickup", amountCents: 0 }, service: { label: "Express" },
  carrier: { carrier: "Different" }, package: { subjectHash: "another" },
})) {
  test(`refresh requires a new choice after a change of ${change}, even if the rate ID stays the same`, async t => {
    const f = shippingFixture(t, { ok: true, json: async () => ({ rates: [chosen] }) },
      [{ ...chosen, token: "new", ...patch }]);
    f.render("78701");
    await flush();
    const original = f.selections.at(-1);
    f.render("78701", original);
    [...f.timers.values()][0]();
    f.render("78701", original);
    assert.equal(f.selections.at(-1), null, "remove the old token while refreshing");
    await flush();
    assert.equal(f.selections.at(-1), null);
    const tree = f.render("78701");
    assert.equal(shippingReviewText(tree),
      "We refreshed your shipping options. You had Ground · $61.00 · 4 business days in transit. Choose again before paying.");
    const changed = JSON.stringify(tree);
    if (change === "price") assert.match(changed, /\$270\.00/);
    if (change === "transit") assert.match(changed, /4 business days in transit.*8 business days/);
    [...f.timers.values()][0]();
    f.render("78701");
    await flush();
    assert.equal(f.selections.at(-1), null, "do not auto-select on the next refresh either");
  });
}

test("refresh retains an identical service with a new ID and token, even alongside a cheaper option", async t => {
  const f = shippingFixture(t, { ok: true, json: async () => ({ rates: [chosen] }) }, [
    { ...chosen, objectId: "cheap", label: "Economy", amountCents: 3000 },
    { ...chosen, objectId: "replacement", token: "new" },
  ]);
  f.render("78701");
  await flush();
  const original = f.selections.at(-1);
  f.render("78701", original);
  [...f.timers.values()][0]();
  f.render("78701", original);
  await flush();
  assert.equal(f.selections.at(-1).objectId, "replacement");
  assert.equal(f.selections.at(-1).token, "new");
  assert.equal(shippingReviewText(f.render("78701", f.selections.at(-1))), "");
});

test("a removed pickup is shown as the previous option without carrying it to a different destination", async t => {
  const pickup = {
    ...chosen, objectId: "pickup", amountCents: 0, label: "Local pickup", estDays: null,
    token: "synthetic-pickup-token", subjectHash: "synthetic-subject",
  };
  const f = shippingFixture(t, { ok: true, json: async () => ({ rates: [pickup, chosen] }) }, [chosen]);
  f.render("78701");
  await flush();
  const original = f.selections.at(-1);
  const tree = f.render("78701", original);
  const first = tree.props.children.flat().find(node => node?.type === "label");
  first.props.children[0].props.children[0].props.onChange();
  const picked = f.selections.at(-1);
  assert.equal(picked.objectId, "pickup");
  assert.equal(picked.token, "synthetic-pickup-token");
  f.render("78701", picked);
  [...f.timers.values()][0]();
  f.render("78701", picked);
  await flush();
  assert.equal(f.selections.at(-1), null);
  const options = f.render("78701");
  assert.equal(shippingReviewText(options),
    "We refreshed your shipping options. You had Local pickup · Free. Choose again before paying.");
  const changed = JSON.stringify(options);
  assert.doesNotMatch(changed, /Local pickup · Free ·|synthetic-pickup-token|synthetic-subject/);
  f.render("78702");
  await flush();
  assert.doesNotMatch(JSON.stringify(f.render("78702")), /You had|Local pickup/);
  assert.equal(f.selections.at(-1), null);
});

test("an overdue quote body cannot overwrite Retry with stale options", async t => {
  const body = deferred();
  const f = shippingFixture(t, { ok: true, json: () => body.promise });
  f.render("78701");
  await flush();
  [...f.timers.values()][0]();
  assert.equal(f.requests[0].signal.aborted, true);
  assert.equal(f.selections.at(-1), null);
  body.resolve({ rates: [chosen] });
  await flush();
  assert.equal(f.selections.at(-1), null);
  assert.match(JSON.stringify(f.render("78701")), /Retry/);
});

function sleepingCheckoutTab(t) {
  const original = {
    window: globalThis.window,
    document: globalThis.document,
    now: Date.now,
  };
  let now = Date.now();
  Date.now = () => now;
  const document = Object.assign(new EventTarget(), { hidden: false });
  const window = new EventTarget();
  globalThis.document = document;
  globalThis.window = window;
  t.after(() => {
    Date.now = original.now;
    for (const key of ["window", "document"]) {
      if (original[key] === undefined) delete globalThis[key];
      else globalThis[key] = original[key];
    }
  });
  return {
    sleep(ms) {
      document.hidden = true;
      now += ms;
    },
    wake() {
      document.hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
    },
  };
}

test("a quote already inside its renewal window never enables checkout", async t => {
  const epoch = Math.floor(Date.now() / 1000);
  const f = shippingFixture(t, Response.json({
    rates: [{ ...chosen, expiresAt: epoch + 60 }],
  }, { headers: { Date: new Date(epoch * 1000).toUTCString() } }));

  f.render("78701");
  await flush();

  assert.equal(f.selections.at(-1), null);
  assert.equal(f.timers.size, 0);
  assert.match(JSON.stringify(f.render("78701")), /expire soon/i);
});

test("a sleeping checkout tab refreshes an expired quote once it becomes visible", async t => {
  const tab = sleepingCheckoutTab(t);
  const epoch = Math.floor(Date.now() / 1000);
  const f = shippingFixture(t, Response.json({
    rates: [{ ...chosen, expiresAt: epoch + 1800 }],
  }, { headers: { Date: new Date(epoch * 1000).toUTCString() } }));

  f.render("78701");
  await flush();
  const selected = f.selections.at(-1);
  f.render("78701", selected);
  tab.sleep(1_741_000);
  [...f.timers.values()][0]();
  f.render("78701", selected);
  assert.equal(f.requests.length, 1, "a hidden tab must not spend its refresh request");

  tab.wake();
  f.render("78701", selected);
  await flush();
  assert.equal(f.requests.length, 2);
  assert.equal(f.selections.at(-1), null);
});

test("a quote body delivered after a suspended request deadline cannot enable checkout", async t => {
  const tab = sleepingCheckoutTab(t);
  const body = deferred();
  const f = shippingFixture(t, {
    ok: true,
    headers: new Headers({ Date: new Date(Date.now()).toUTCString() }),
    json: () => body.promise,
  });

  f.render("78701");
  await flush();
  tab.sleep(36_000);
  body.resolve({ rates: [chosen] });
  await flush();

  assert.equal(f.selections.at(-1), null);
  assert.match(JSON.stringify(f.render("78701")), /too long/i);
});

test("a quote received during payment preparation never swaps a maker's selection", async t => {
  const body = deferred();
  const f = shippingFixture(t, { ok: true, json: () => body.promise });
  f.render("78701");
  await flush();
  f.render("78701", null, true);
  body.resolve({ rates: [chosen] });
  await flush();
  assert.deepEqual(f.selections, []);
  f.render("78701");
  f.render("78701");
  await flush();
  assert.equal(f.selections.at(-1).objectId, "fresh-rate");
});

for (const rates of [[chosen, chosen], [{ ...chosen, amountCents: -1 }],
  [chosen, { ...chosen, objectId: "foreign", currency: "cad" }],
  [chosen, { ...chosen, objectId: "pickup" }], [chosen, { ...chosen, objectId: "missing", token: "" }]]) {
  test("invalid shipping set requires Retry instead of a partial selection: " + (rates.at(-1).objectId + rates.length), async t => {
    const f = shippingFixture(t, { ok: true, json: async () => ({ rates }) });
    f.render("78701");
    await flush();
    assert.equal(f.selections.at(-1), null);
    assert.match(JSON.stringify(f.render("78701")), /Retry/);
  });
}

test("each cart payment keeps its own maker's delivery method", async () => {
  let i = 0;
  const f = creationFixture("cart", () => {
    const sessionId = "cs_shop" + i++;
    return { ok: true, json: async () => ({ sessionId, clientSecret: sessionId + "_secret_fixture" }) };
  }, {
    groups: ["pickupShop", "shipShop"].map(sellerId => ({ sellerId, sellerName: sellerId, items: [{ listing: {} }] })),
    selectedRates: { pickupShop: { objectId: "pickup" }, shipShop: { objectId: "free-shipping" } },
  });
  await f.proceed();
  const entries = f.calls.find(([name]) => name === "secrets")[1];
  assert.deepEqual(entries.map(entry => [entry.sellerId, entry.pickup]), [["pickupShop", true], ["shipShop", false]]);
});

const form = { sessionId: "cs_one", clientSecret: "cs_one_secret_fixture" };
const invalidForms = [
  { clientSecret: form.clientSecret },
  { ...form, sessionId: "cs_two" },
  { ...form, clientSecret: "cs_one_secret_" },
  { ...form, completedSessionId: "cs_one" },
  { ...form, processingSessionId: "cs_one" },
  { ...form, cancellationSessionId: "cs_one" },
];
for (const kind of ["single", "cart"]) {
  test(`${kind} refuses to pay or cancel with ambiguous creation handles`, async () => {
    for (const data of invalidForms) {
      const f = creationFixture(kind, () => ({ ok: true, json: async () => data }));
      await f.proceed();
      assert.ok(f.calls.some(([name, value]) => name === "error" && value));
      assert.ok(!f.calls.some(([name, value]) => name === "rollback" || name === "navigate" ||
        (name === "step" && value === "payment") || (name === "secret" && value) ||
        (name === "secrets" && value.length)));
    }
  });
}

test("conflicting resume replies leave Buy Now in recovery without showing a form or receipt", async () => {
  for (const reply of [...invalidForms, { completedSessionId: form.clientSecret },
    { processingSessionId: "cs_one", completedSessionId: "cs_two" }]) {
    const events = [];
    const f = resumeFixture({
      setResumeFailed: (failed) => { if (failed) events.push("failed"); },
      setClientSecret: () => events.push("secret"),
      onCloseRef: { current: () => events.push("close") },
      router: { replace: () => events.push("receipt") },
    }, async () => ({ ok: true, json: async () => ({
      sessionId: null, clientSecret: null, completedSessionId: null, processingSessionId: null, ...reply,
    }) }));
    await flush();
    f.cleanup();
    assert.deepEqual(events, ["failed"]);
  }
});

test("account clearing creates a new cart tree and detaches the reset listener on unmount", (t) => {
  const original = globalThis.window;
  globalThis.window = new EventTarget();
  t.after(() => { if (original === undefined) delete globalThis.window; else globalThis.window = original; });
  let revision = 0;
  let cleanup;
  let user = { id: "first" };
  const Wrapper = loadWithStubs(source("src/app/cart/page.tsx"), {
    "@clerk/nextjs": { useUser: () => ({ isLoaded: true, user }) },
    "next/dynamic": { default: () => () => null },
    "@/lib/localAccountState": { LOCAL_ACCOUNT_STATE_CLEARED_EVENT: "clear" },
    react: {
      Suspense: "suspense",
      useReducer: (reduce) => [revision, () => { revision = reduce(revision); }],
      useEffect: (effect) => { cleanup ??= effect(); },
    },
  }).default;
  const first = Wrapper().props.children;
  window.dispatchEvent(new Event("clear"));
  const second = Wrapper().props.children;
  assert.equal(second.type, first.type);
  assert.notEqual(second.key, first.key);
  user = { id: "second" };
  assert.notEqual(Wrapper().props.children.key, second.key);
  cleanup();
  window.dispatchEvent(new Event("clear"));
  assert.equal(revision, 1);
});

test("a stale resume failure cannot stop the new cart's status check or display its error", async () => {
  const generation = { current: 0 };
  const pending = deferred();
  const events = [];
  const resume = bindSourceFunction("src/app/cart/page.tsx", "resumeOpenCartCheckout", {
    resumeGenerationRef: generation, fetch: () => pending.promise,
    setError: value => events.push(value), setResumingCheckout: value => events.push(value),
  });
  const result = resume(new AbortController().signal);
  generation.current++;
  pending.reject(new Error("old account"));
  assert.equal(await result, "aborted");
  assert.deepEqual(events, [true, null]);
});

test("a temporarily unavailable passive lookup does not invent a held checkout", async () => {
  const held = [];
  const find = bindSourceFunction("src/app/cart/page.tsx", "findHeldCheckout", {
    fetch: async () => ({ ok: false, status: 503 }),
    cartResumeGroup, routeActiveRef: { current: true }, setHeldCheckout: value => held.push(value),
    setStep() {}, router: { replace() {} }, setCheckingHeldCheckout() {},
  });
  await find(new AbortController().signal);
  assert.deepEqual(held, []);
  const f = creationFixture("cart", readySession, { heldCheckout: null });
  await f.proceed();
  assert.equal(f.calls.some(([key]) => key === "fetch"), true);
});
