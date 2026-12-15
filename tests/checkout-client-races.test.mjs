import { validCheckoutDestination } from "../src/lib/checkoutAddress.ts";
import { checkoutSignal, checkoutViewerHeaders, checkoutAccountConflict } from "../src/lib/checkoutRequest.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { readApiErrorMessage } from "../src/lib/apiError.ts";
import * as rateBounds from "../src/lib/shippingRateBounds.ts";
import { isPickupRateObjectId, preferredAutomaticShippingRate } from "../src/lib/shippingQuoteState.ts";
import { addAnonymousCartItemWithStockFallback, mergeAnonymousCartItemsToAccount } from "../src/lib/anonymousCartMerge.ts";
import { anonymousCartLineKey } from "../src/lib/anonymousCart.ts";
import { checkoutRollbackOutcomes, clientSecretMatchesSession, isCheckoutFormReply, isCheckoutSessionId } from "../src/lib/checkoutStockReservationRepairState.ts";
import { remainingCheckoutHold, heldCheckoutFromResume } from "../src/lib/cartCheckoutHold.ts";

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
  scope = { checkoutSignal, checkoutViewerHeaders, viewerId: "clerk", accountChanged: false, validCheckoutDestination, isPickupRateObjectId, ...scope };
  const text = readFileSync(source(file), "utf8");
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let handler;
  let prelude = "";
  const dependencies = name === "setQuantity" ? ["invalidateCheckout", "updateCartLine", "releaseCartHold"]
    : name === "restoreRemovedItem" ? ["invalidateCheckout", "restoreAccountLine"]
    : name === "mergeAnonymousCartIntoAccount" ? ["restoreAccountLine"] : [];
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) handler = node.getText(tree);
    if (ts.isFunctionDeclaration(node) && dependencies.includes(node.name?.text)) prelude += node.getText(tree) + "\n";
    if (name === "handleProceedToPayment" && ts.isVariableDeclaration(node)
        && node.name.getText(tree) === "allRatesSelected") {
      prelude += "const " + node.getText(tree) + ";";
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.ok(handler);
  const compiled = ts.transpileModule(prelude + handler, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(scope), `${compiled}; return ${name};`)(...Object.values(scope));
}

function bindSourceCallback(file, name, scope) {
  scope = { checkoutSignal, checkoutViewerHeaders, viewerId: "clerk", accountChanged: false, validCheckoutDestination, isPickupRateObjectId, ...scope };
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
    shippingAddress: { line1: "Fixture address", city: "Austin", state: "TX", postalCode: "78701" },
    selectedRate: { objectId: "fixture-rate", token: "fixture-token" },
    priceCents: 12500, giftWrapAmountCents: 0,
    listingId: "fixture-piece", quantity: 1, giftNote: "", giftWrapping: false, selectedVariantOptionIds: [],
    creatingSessionRef: { current: false }, createSessionRequestRef: { current: 0 },
    rollbackSessionPromiseRef: { current: null }, rollbackNotice: null,
    reviewListing: false, resumingSession: false, resumeFailed: false, resumeOnlyRef: { current: false },
    mountedRef: { current: true }, isOpenRef: { current: true }, activeFormRef: { current: null },
    historySessionRef: { current: null }, missingReplyRef: { current: null },
    setCreatingSession: record("creating"), setError: next => {
      const previous = calls.findLast(([name]) => name === "error")?.[1];
      calls.push(["error", typeof next === "function" ? next(previous) : next]);
    }, setPaymentForm: record("secret"), setStep: record("step"),
    fetch: async (...args) => { calls.push(["fetch", ...args]); return response(); },
    rollbackCheckoutSessions: async (ids) => { calls.push(["rollback", ids]); return { ok: true, completedSessionIds: [], processingSessionIds: [] }; },
    rollbackEstablishedSession: async (id) => { calls.push(["rollback", [id]]); return "restored"; },
    isCheckoutSessionId,
    accountSignal: new AbortController().signal, routeActiveRef: { current: true },
    choosingMakers: false, hasBlockingCartChange: false,
    groups: [{ sellerId: "fixture-maker", sellerName: "Fixture maker", subtotalCents: 12500, items: [{ listing: {} }] }],
    selectedRates: { "fixture-maker": { objectId: "fixture-rate", token: "fixture-token" } }, viewerId: "clerk", giftBySeller: {},
    interruptedStep: { current: null }, checkoutAttemptRef: { current: 0 }, newCheckoutGroupId: () => "fixture-group",
    effectiveCartGiftSelection: () => ({ giftNote: null, giftWrapping: false }),
    clearCompletedCheckoutSessions: record("clearCompleted"), router: { replace: record("navigate") },
    setClientSecrets: record("secrets"), setHeldCheckout: record("hold"),
    load: async () => { calls.push(["load"]); }, clearCartSessionStorage: record("clearStorage"), setSelectedRates: record("rates"),
    applyFailedRollbackRecovery: () => { throw new Error("Unexpected rollback recovery"); },
    remainingCheckoutHold, isCheckoutFormReply, setResumeIssue: record("resumeIssue"),
    setResumingSession: record("checking"), setResumeAttempt: record("recheck"),
    findHeldCheckout: async () => {}, routeSignal: () => new AbortController().signal,
    ...ports,
  };
  const proceed = bindSourceFunction(file, "handleProceedToPayment", scope);
  return { calls, scope, proceed };
}

test("a cleared quote at the second maker cannot start the first maker's checkout", async () => {
  const f = creationFixture("cart", readySession, {
    groups: ["first", "second"].map(sellerId => ({ sellerId, sellerName: sellerId, items: [{ listing: {} }] })),
    selectedRates: { first: { objectId: "a", token: "first" } },
  });
  await f.proceed();
  assert.deepEqual(f.calls.filter(([name]) => ["fetch", "clearCompleted", "creating", "rollback"].includes(name)), []);
});

const readySession = () => ({ ok: true, json: async () => ({ clientSecret: "cs_fixture_secret_fixture", sessionId: "cs_fixture" }) });

for (const kind of ["cart", "single"]) {
  test(`${kind} sends the item and gift amounts shown at review separately`, async () => {
    const f = creationFixture(kind, readySession, {
      quantity: 2, priceCents: 6250, giftWrapping: true, giftWrapAmountCents: 425,
      groups: [{ sellerId: "fixture-maker", subtotalCents: 12500, items: [{
        listing: { offersGiftWrapping: true, giftWrappingPriceCents: 425 },
      }] }],
      effectiveCartGiftSelection: () => ({ giftNote: null, giftWrapping: true }),
    });
    await f.proceed();
    const [, , options] = f.calls.find(([name]) => name === "fetch");
    assert.deepEqual(JSON.parse(options.body).reviewedAmounts, { itemsCents: 12500, wrapCents: 425 });
  });
}

function cartLoadFixture(response, ports = {}) {
  const calls = [];
  const record = (name) => (...args) => calls.push([name, ...args]);
  const scope = {
    accountSignal: new AbortController().signal,
    loadRequestRef: { current: 0 }, routeActiveRef: { current: true },
    setLoading: record("loading"), setError: record("error"), setCartLoadFailed: record("failed"),
    setNeedsSignIn: record("signIn"), setNewCheckoutEnabled: record("enabled"),
    setCheckoutDisabledMessage: record("disabledMessage"), setItems: record("items"),
    setHasLoadedCart: record("loaded"), applyCheckoutAvailability: record("availability"),
    readAnonymousCartItems: () => [], cartItemsFromAnonymous: (items) => items,
    fetch: async (...args) => { calls.push(["fetch", ...args]); return response(); },
    mergeAnonymousCartIntoAccount: async () => { throw new Error("Unexpected saved-cart restore"); },
    notifyCartUpdated: record("notify"), ...ports,
  };
  return { calls, scope, load: bindSourceFunction("src/app/cart/page.tsx", "load", scope) };
}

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
  const beforeLateBody = f.calls.slice();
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
  const first = f.load();
  await flush();
  f.scope.loadRequestRef.current += 1;
  const beforeLateBody = f.calls.slice();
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
  const first = f.load();
  await flush();
  f.scope.loadRequestRef.current += 1;
  const beforeRestoreSettles = f.calls.length;
  restored.resolve({ mergedCount: 1, rejectedCount: 1, retryableFailure: true, errors: ["Old restore problem"] });
  await first;
  assert.deepEqual(f.calls.slice(beforeRestoreSettles), [["notify"]], "committed changes still notify counts without stale errors, refreshes or busy-state writes");
});

test("a cart response arriving after departure cannot write state or start a guest restore", async () => {
  const response = deferred();
  const f = cartLoadFixture(() => response.promise, { readAnonymousCartItems: () => [{ id: "saved-line" }] });
  const first = f.load();
  await flush();
  f.scope.routeActiveRef.current = false;
  const beforeDeparture = f.calls.slice();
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
    checkoutAttemptRef: { current: 0 }, resumeGenerationRef: { current: 0 }, heldActionRef: { current: null },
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
  const beforeLateResponse = f.calls.slice();
  response.resolve({ ok: true, json: async () => ({ items: [] }) });
  await first;
  assert.deepEqual(f.calls, beforeLateResponse);
  stop();
});

test("the current saved-cart restore still reports retryable errors and reads the confirmed account cart", async () => {
  let responses = 0;
  const restored = { items: [{ id: "restored-line" }], checkoutAvailability: { newCheckoutEnabled: true } };
  const f = cartLoadFixture(() => ({ ok: true, json: async () => ++responses === 1 ? { items: [] } : restored }), {
    readAnonymousCartItems: () => [{ id: "saved-line" }],
    mergeAnonymousCartIntoAccount: async () => ({ mergedCount: 1, rejectedCount: 0, retryableFailure: true, errors: ["Some pieces need another try"] }),
  });
  await f.load();
  assert.equal(f.calls.filter(([name]) => name === "fetch").length, 2);
  assert.deepEqual(f.calls.filter(([name]) => name === "items"), [["items", restored.items]]);
  assert.equal(f.calls.some(([name, message]) => name === "error" && message === "Some pieces need another try"), true);
  assert.deepEqual(f.calls.filter(([name]) => name === "failed").at(-1), ["failed", true]);
  assert.deepEqual(f.calls.slice(-2), [["loading", false], ["loaded", true]]);
});

for (const kind of ["single", "cart"]) {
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

test("unmounting Buy Now during creation cancels the late session without writing UI state", async () => {
  const pending = deferred();
  const f = creationFixture("single", () => pending.promise, {
    rollbackEstablishedSession: () => assert.fail("an unmounted dialog cannot show a rollback notice"),
  });
  const first = f.proceed();
  f.scope.mountedRef.current = false;
  const before = f.calls.length;
  pending.resolve(readySession());
  await first;
  assert.deepEqual(f.calls.slice(before), [["rollback", ["cs_fixture"]]]);
  assert.equal(f.scope.creatingSessionRef.current, false);
});

test("closing a mounted Buy Now dialog before a reused reply leaves the original tab alone", async () => {
  const pending = deferred();
  const f = creationFixture("single", () => pending.promise);
  const first = f.proceed();
  f.scope.isOpenRef.current = false;
  f.scope.createSessionRequestRef.current += 1;
  pending.resolve(Response.json({ ...await readySession().json(), reused: true }));
  await first;
  assert.deepEqual(f.scope.historySessionRef.current, {
    sessionId: "cs_fixture", pickup: false, quantity: 1, origin: "resumed",
  });
  assert.deepEqual(f.calls.filter(([action]) => ["secret", "rollback"].includes(action)), []);
  assert.equal(f.scope.creatingSessionRef.current, false);
});

test("a late reused result cannot expire another tab's session on Buy Now unmount", async () => {
  const pending = deferred();
  const f = creationFixture("single", () => pending.promise);
  const first = f.proceed();
  f.scope.mountedRef.current = false;
  const before = f.calls.length;
  pending.resolve({ ok: true, json: async () => ({ ...await readySession().json(), reused: true }) });
  await first;
  assert.deepEqual(f.calls.slice(before), []);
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
    lastUrlStepRef: { current: "shipping" },
    openingReceipt: false,
    urlStep: "address",
    step: "shipping",
    creatingSessionRef: { current: true },
    interruptedStep: { current: null },
    checkoutAttemptRef: { current: 4 },
    completedSessionIds: new Set(),
    router: { replace: (...args) => calls.push(["replace", ...args]) },
    handleReturnToShippingFromPayment() {},
    setStep: (value) => calls.push(["step", value]),
    setSelectedRates: value => calls.push(["rates", value]),
  };
  const compiled = ts.transpileModule(`const effect = ${effect};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function(...Object.keys(scope), `${compiled}; effect();`)(...Object.values(scope));

  assert.equal(scope.checkoutAttemptRef.current, 5);
  assert.deepEqual(calls, [["rates", {}], ["step", "address"]]);
});

for (const [reason, reply] of [
  ["lost response", () => { throw new Error("network failure"); }],
  ["bad JSON", () => ({ ok: true, json: async () => { throw new SyntaxError("unexpected end"); } })],
  ["request timeout", () => Response.json({}, { status: 408 })],
  ["server error", () => Response.json({ error: "Server error" }, { status: 500 })],
  ["mismatched payment", () => Response.json({ sessionId: "cs_second", clientSecret: "cs_other_secret_x" })],
  ["missing payment", () => Response.json({})],
  ["missing session handle", () => Response.json({ clientSecret: "cs_second_secret_fixture" })],
  ["invalid reuse flag", () => Response.json({ sessionId: "cs_second", clientSecret: "cs_second_secret_x", reused: "false" })],
  ["contradictory paid form", () => Response.json({ sessionId: "cs_second", clientSecret: "cs_second_secret_x", code: "CHECKOUT_PAID" })],
  ["secret-shaped handle", () => Response.json({ sessionId: "cs_second_secret_x", clientSecret: "cs_second_secret_x_secret_y" })],
]) {
  for (const prior of [false, true]) {
    test(`cart requires status verification after ${reason} (prior shop ${prior})`, async () => {
      const shops = prior ? ["first", "second", "third"] : ["second", "third"];
      let calls = 0;
      const f = creationFixture("cart", () => shops[calls++] === "first" ? readySession() : reply(), {
        groups: shops.map(sellerId => ({ sellerId, items: [{ listing: {} }] })),
        selectedRates: Object.fromEntries(shops.map(id => [id, { token: id }])),
      });
      await f.proceed();
      assert.equal(calls, prior ? 2 : 1);
      assert.deepEqual(f.calls.filter(([key]) => key === "rollback"), prior ? [["rollback", ["cs_fixture"]]] : []);
      assert.deepEqual(f.calls.filter(([key]) => key === "resumeIssue"), [["resumeIssue", "retry"]]);
      assert.equal(f.calls.some(([key]) => key === "secrets" || key === "navigate"), false);
    });
  }
}

for (const code of ["CHECKOUT_PAID", "CHECKOUT_PROCESSING"]) {
  test("a second maker retry retains " + code + " while the first payment is being checked", async () => {
    let attempts = 0;
    const f = creationFixture("cart", () => ++attempts === 1 ? readySession() :
      Response.json({ code, sessionId: "cs_second" }, { status: 409 }), {
      groups: ["first", "second", "third"].map(sellerId => ({ sellerId, items: [{ listing: {} }] })),
      selectedRates: { first: {}, second: {}, third: {} },
      rollbackCheckoutSessions: async ids => {
        assert.deepEqual(ids, ["cs_fixture"]);
        return { ok: false, completedSessionIds: [], retrySessionIds: [], processingSessionIds: ids };
      },
      setHeldCheckout: held => f.calls.push(["pending", held.processingSessionIds, held.sellerIds]),
      setCompletedSessionIds: paid => f.calls.push(["paid", [...paid]]),
      retirePaidGifts: shops => f.calls.push(["retired", shops]),
    });
    await f.proceed();
    assert.equal(attempts, 2);
    const paid = code === "CHECKOUT_PAID";
    assert.deepEqual(f.calls.filter(([key]) => key === "pending"), [
      ["pending", paid ? ["cs_fixture"] : ["cs_fixture", "cs_second"], paid ? ["first"] : ["first", "second"]],
    ]);
    assert.deepEqual(f.calls.filter(([key]) => key === "paid" || key === "retired"),
      paid ? [["retired", ["second"]], ["paid", ["cs_second"]]] : []);
    assert.deepEqual(f.calls.filter(([key]) => key === "resumeIssue"), [["resumeIssue", "retry"]]);
    assert.equal(f.calls.some(([key]) => key === "secrets"), false);
  });
}

test("a late cart response reusing an existing payment never cancels it on navigation", async () => {
  const result = deferred();
  const f = creationFixture("cart", () => result.promise);
  const pending = f.proceed();
  f.scope.checkoutAttemptRef.current++;
  result.resolve(Response.json({ ...await readySession().json(), reused: true }));
  await pending;
  assert.equal(f.calls.some(([key]) => ["rollback", "secrets", "navigate", "resumeIssue"].includes(key)), false);
});

test("a missing second response and incomplete first rollback require a full status check", async () => {
  let calls = 0;
  const f = creationFixture("cart", () => ++calls === 1 ? readySession() : Promise.reject(new Error("lost")), {
    groups: ["first", "second"].map(sellerId => ({ sellerId, items: [{ listing: {} }] })),
    selectedRates: { first: { token: "one" }, second: { token: "two" } },
    rollbackCheckoutSessions: async () => ({ ok: false, retrySessionIds: ["cs_fixture"], completedSessionIds: [], processingSessionIds: [] }),
  });
  await f.proceed();
  assert.deepEqual(f.calls.filter(([key]) => key === "resumeIssue"), [["resumeIssue", "retry"]]);
});

test("a reused payment survives a later shop refusal while the new payment is cleaned up", async () => {
  const responses = [
    Response.json({ ...await readySession().json(), reused: true }),
    Response.json({ sessionId: "cs_second", clientSecret: "cs_second_secret_x" }),
    Response.json({ error: "Unavailable" }, { status: 400 }),
  ];
  const f = creationFixture("cart", () => responses.shift(), {
    groups: ["first", "second", "third"].map(sellerId => ({ sellerId, items: [{ listing: {} }] })),
    selectedRates: { first: { token: "one" }, second: { token: "two" }, third: { token: "three" } },
  });
  await f.proceed();
  assert.deepEqual(f.calls.filter(([key]) => key === "rollback"), [["rollback", ["cs_second"]]]);
  assert.deepEqual(f.calls.filter(([key]) => key === "resumeIssue"), [["resumeIssue", "retry"]]);
});

for (const [reason, result] of [
  ["empty", () => Response.json({ clientSecrets: [] })],
  ["unavailable", () => Response.json({ error: "busy" }, { status: 503 })],
  ["lost", () => Promise.reject(new Error("lost"))],
]) {
  test(`a known checkout hold cannot be dismissed by a banner lookup (${reason})`, async () => {
    const issues = [];
    const find = bindSourceFunction("src/app/cart/page.tsx", "findHeldCheckout", {
      fetch: result, heldCheckoutFromResume, checkoutAttemptRef: { current: 0 }, routeActiveRef: { current: true },
      accountSignal: new AbortController().signal,
      setResumeIssue: issue => issues.push(issue), setCheckingHeldCheckout() {},
    });
    const signal = new AbortController().signal;
    await find(signal);
    assert.deepEqual(issues, [], "ordinary cart loads still tolerate a missed banner");
    await find(signal, true);
    assert.deepEqual(issues, ["retry"]);
  });
}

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

for (const code of ["PRICE_CHANGED", "CART_CHANGED", "SHIPPING_CHANGED"]) {
  for (const released of [true, false]) {
    test(`cart waits for the first shop's hold on ${code} at the second shop (released ${released})`, async () => {
      let attempt = 0;
      const rollback = deferred();
      const f = creationFixture("cart", () => ++attempt === 1 ? readySession() : {
        ok: false, json: async () => ({ code, error: "Please review." }),
      }, {
        groups: ["one", "two"].map(sellerId => ({ sellerId, subtotalCents: 2000, items: [{ listing: {} }] })),
        selectedRates: { one: { objectId: "a" }, two: { objectId: "b" } },
        setQuoteRevisions: update => f.calls.push(["refresh", update({ one: 2 })]),
        rollbackCheckoutSessions: async ids => { f.calls.push(["rollback", ids]); return rollback.promise; },
        applyFailedRollbackRecovery: (_, secrets) => { f.calls.push(["recover", secrets[0].sessionId]); return "retry"; },
      });
      const pending = f.proceed();
      await flush();
      const premature = f.calls.filter(([name]) => ["load", "step", "navigate", "rates", "refresh"].includes(name));
      rollback.resolve({ ok: released });
      await pending;
      assert.deepEqual(premature, [], "stock must return before refreshing availability");
      assert.deepEqual(f.calls.filter(([name]) => name === "rollback"), [["rollback", ["cs_fixture"]]]);
      const review = released && code !== "SHIPPING_CHANGED";
      assert.equal(f.calls.some(([name]) => name === "load"), review);
      assert.equal(f.calls.some(([name, value]) => name === "step" && value === "review"), review);
      const refresh = f.calls.find(([name]) => name === "refresh");
      if (released && !review) {
        assert.ok(refresh, "the second shop must request fresh shipping after rejection");
        assert.deepEqual(refresh[1], { one: 2, two: 1 });
        const clearRate = f.calls.find(([name]) => name === "rates")[1];
        assert.deepEqual(clearRate(f.scope.selectedRates), { one: { objectId: "a" } });
      } else assert.equal(refresh, undefined);
      assert.equal(f.calls.some(([name, id]) => name === "recover" && id === "cs_fixture"), !released);
      assert.equal(f.calls.some(([name]) => name === "clearStorage"), released);
      const lastError = f.calls.filter(([name]) => name === "error").at(-1)[1];
      if (refresh) assert.equal(lastError, null);
      else assert.match(lastError, /Please review/);
    });
  }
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
      applyFailedRollbackRecovery: () => { f.calls.push(["recovery"]); return "retry"; },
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

test("a held-checkout response parsed after leaving cannot navigate back to the cart", async () => {
  const body = deferred();
  const controller = new AbortController();
  const calls = [];
  const routeActiveRef = { current: true };
  const find = bindSourceFunction("src/app/cart/page.tsx", "findHeldCheckout", {
    fetch: async () => ({ ok: true, json: () => body.promise }), heldCheckoutFromResume, checkoutAttemptRef: { current: 0 }, routeActiveRef,
    setHeldCheckout: (held) => calls.push(["held", held]), setStep: (step) => calls.push(["step", step]),
    router: { replace: (href) => calls.push(["navigate", href]) }, setCheckingHeldCheckout() {},
  });
  const pending = find(controller.signal);
  await flush();
  controller.abort();
  routeActiveRef.current = false;
  body.resolve({ clientSecrets: [{ sellerId: "fixture-maker", sessionId: "cs_fixture" }] });
  await pending;
  assert.deepEqual(calls, []);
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
    checkoutSignal, checkoutViewerHeaders, viewerId: "clerk", accountChanged: false,
    accountSignal: new AbortController().signal,
    isOpen: true, isSignedIn: true, waitingForReturn: false, creatingSession: false, rollingBackSession: false, rollbackNotice: null,
    paymentForm: null,
    listingId: "fixture-piece", router: {}, resumeSessionRequestRef: { current: 0 },
    mountedRef: { current: true }, isOpenRef: { current: true }, activeFormRef: { current: null },
    historySessionRef: { current: null },
    rollbackSessionPromiseRef: { current: null }, resumeOnlyRef: { current: false },
    setError: (error) => errors.push(error), setPaymentForm() {},
    setRollbackNotice() {}, setResumeFailed() {}, setStep() {}, setResumingSession() {},
    clientSecretMatchesSession,
    isCheckoutSessionId,
    fetch: (url, options) => { requests.push({ url, ...options }); return response(); },
    ...overrides,
  };
  const compiled = ts.transpileModule(`const effect = ${effect};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const cleanup = new Function(...Object.keys(scope), `${compiled}; return effect();`)(...Object.values(scope));
  return { requests, cleanup, dependencies, errors };
}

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
    accountSignal: new AbortController().signal,
    rollbackSessionPromiseRef: { current: null },
    setRollingBackSession: (value) => states.push(value),
    rollbackCheckoutSessions: async (ids) => {
      rollbacks.push(ids);
      return pending.promise;
    },
    emitToast: (...args) => toasts.push(args),
    ROLLBACK_FAILED_MESSAGE: "rollback failed",
    setRollbackNotice: (notice) => assert.equal(notice, null), setStep() {},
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
  for (const overrides of [{ paymentForm: { clientSecret: "cs_fixture_secret_fixture" } }, { rollbackNotice: { id: "cs_processing", outcome: "processing" } }]) {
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

test("a confirmed resumed payment clears the earlier failure, while an absent session does not claim recovery", async () => {
  for (const data of [{ clientSecret: "cs_fixture_secret_fixture", sessionId: "cs_fixture" }, { processingSessionId: "cs_processing" }, {}]) {
    const f = resumeFixture({}, async () => ({ ok: true, json: async () => ({ clientSecret: null, sessionId: null, completedSessionId: null, processingSessionId: null, ...data }) }));
    await flush();
    assert.deepEqual(f.errors, Object.keys(data).length ? [null] : []);
    f.cleanup();
  }
});

function shippingFixture(t, oldResponse, { mode = "cart", refresh, previousChoice, unitCount, onReviewCart, onReturnToListing } = {}) {
  const original = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  t.after(() => Object.assign(globalThis, original));
  let timerId = 0;
  const timers = new Map();
  const delays = [];
  globalThis.setTimeout = (callback, delay) => { const id = ++timerId; timers.set(id, callback); delays.push(delay); return id; };
  globalThis.clearTimeout = (id) => timers.delete(id);
  const requests = [];
  const selections = [];
  const fresh = { currency: "usd", estDays: null, subjectHash: "basket", label: "New address shipping", objectId: "fresh-rate", token: "fresh-token", amountCents: 1234, carrier: "fixture", service: "ground", expiresAt: Math.floor(Date.now() / 1000) + 1800 };
  globalThis.fetch = async (_url, options) => {
    requests.push(options);
    return requests.length === 1 ? oldResponse : refresh ?? { ok: true, json: async () => ({ rates: [fresh] }) };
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
    "@/lib/money": { DEFAULT_CURRENCY: "usd", formatCurrencyCents: cents => "$" + (cents / 100).toFixed(2) },
    "@/lib/apiError": { readApiErrorMessage },
    "@/lib/shippingQuoteState": { preferredAutomaticShippingRate },
    "@/lib/shippingRateBounds": rateBounds,
    "@/lib/checkoutRequest": { checkoutSignal, checkoutViewerHeaders },
  }).default;
  const render = (postalCode, selectedRate = null, disabled = false) => {
    cursor = 0;
    effects = [];
    const tree = Selector({ viewerId: "clerk", disabled, onReviewCart, onReturnToListing, previousChoice, unitCount, sellerId: "fixture-maker", sellerDisplayName: "Fixture maker", address: { postalCode, city: "Austin", state: "TX" }, onSelect: (rate) => selections.push(rate), selectedRate,
      quoteBodyExtra: mode === "single"
        ? { mode, listingId: "fixture", quantity: unitCount ?? 1, selectedVariantOptionIds: ["oak"] }
        : { reviewedCart: [{ id: "line", quantity: unitCount ?? 1, priceVersion: 9 }] } });
    for (const effect of effects) effect();
    return tree;
  };
  return { render, requests, selections, timers, delays };
}

test("shipping distinguishes a changed account from an updated basket", async t => {
  const f = shippingFixture(t, Response.json({ code: "ACCOUNT_CHANGED", error: "Reload first" }, { status: 409 }),
    { onReviewCart: assert.fail });
  f.render("78701");
  await flush();
  const tree = f.render("78701");
  assert.equal(new Headers(f.requests[0].headers).get("X-Checkout-Viewer"), "clerk");
  assert.equal(tree.props.children[1].props.children.find(child => child.type === "button").props.children, "Reload page");
  assert.equal(f.selections.at(-1), null);
});

for (const status of [409, 429, 503]) {
  test(`shipping error ${status} only sends the buyer back for an outdated cart`, async t => {
    let reviews = 0;
    const f = shippingFixture(t, Response.json({ error: "Quote unavailable" }, { status }), {
      onReviewCart: () => reviews++,
    });
    f.render("78701");
    await flush();
    const tree = f.render("78701");
    const button = tree.props.children[1].props.children.find(child => child.type === "button");
    assert.equal(button.props.children, status === 409 ? "Review updated cart" : "Retry");
    button.props.onClick();
    f.render("78701");
    await flush();
    assert.equal(reviews, status === 409 ? 1 : 0);
    assert.equal(f.requests.length, status === 409 ? 1 : 2);
  });
}

function pickupQuote(token) {
  return { ok: true, json: async () => ({
    rates: [{ currency: "usd", estDays: null, subjectHash: "basket", label: "Local Pickup (Free)", objectId: "pickup", carrier: "pickup", amountCents: 0, token, expiresAt: Math.floor(Date.now() / 1000) + 1800 }],
    pickupOnly: true,
  }) };
}

function findRadio(node) {
  if (Array.isArray(node)) return node.map(findRadio).find(Boolean);
  if (!node?.props) return;
  if (node.type === "input" && node.props.type === "radio") return node;
  return findRadio(node.props.children);
}

for (const mode of ["cart", "single"]) {
  const original = { label: "Ground", objectId: "rate", carrier: "UPS", currency: "usd",
    estDays: 4, amountCents: 750, subjectHash: "basket", token: "first", expiresAt: 2_000_000_000 };
  const offer = rate => ({ ok: true, json: async () => ({ rates: [rate] }) });

  for (const [name, patch] of Object.entries({
    "duplicate ID": { amountCents: 1200 },
    "fractional cents": { objectId: "other", amountCents: 1.5 },
    "missing price": { objectId: "other", amountCents: null },
    "missing currency": { objectId: "other", currency: undefined },
    "another currency": { objectId: "other", currency: "cad" },
    "another basket": { objectId: "other", subjectHash: "other" },
    "missing signature": { objectId: "other", token: "" },
    "missing service name": { objectId: "other", label: "" },
    "paid pickup": { objectId: "pickup", carrier: "pickup", label: "Local Pickup" },
  })) {
    test(`${mode} clears a prior selection on an inconsistent quote refresh: ${name}`, async t => {
      const refresh = { ok: true, json: async () => ({ rates: [original, { ...original, ...patch }] }) };
      const f = shippingFixture(t, offer(original), { mode, refresh });
      f.render("78701");
      await flush();
      const selected = f.selections.at(-1);
      assert.equal(selected.token, "first");
      f.render("78701", selected);
      f.timers.values().next().value();
      f.render("78701", selected);
      await flush();
      assert.equal(f.selections.at(-1), null);
      const tree = f.render("78701");
      assert.equal(findRadio(tree), undefined);
      assert.match(JSON.stringify(tree), /Retry/);
    });
  }

  test(`${mode} shows the carrier estimate as transit after dispatch and preserves the signed name`, async t => {
    const rate = { ...original, label: "UPS Ground (4d)" };
    const f = shippingFixture(t, offer(rate), { mode });
    f.render("78701");
    await flush();
    const chosen = f.selections.at(-1);
    assert.equal(chosen.displayName, rate.label);
    const tree = JSON.stringify(f.render("78701", chosen));
    assert.match(tree, /UPS Ground/);
    assert.doesNotMatch(tree, /\(4d\)/);
    assert.match(tree, /4 business days after shipment/);
  });

  test(`${mode} package limit clears a prior rate and returns to the purchase without another quote`, async t => {
    let edits = 0;
    const edit = () => edits++;
    const f = shippingFixture(t, offer(original), {
      mode, unitCount: 2,
      onReviewCart: mode === "cart" ? edit : undefined,
      onReturnToListing: mode === "single" ? edit : undefined,
      refresh: Response.json({ rates: [], code: "EDIT_ORDER", error: "Try fewer items." }),
    });
    f.render("78701");
    await flush();
    const chosen = f.selections.at(-1);
    assert.equal(chosen.token, "first");
    f.render("78701", chosen);
    f.timers.values().next().value();
    f.render("78701", chosen);
    await flush();
    assert.equal(f.selections.at(-1), null);
    const action = disabled => f.render("78701", null, disabled).props.children[1].props.children[1].props;
    assert.equal(action(true).disabled, true);
    const button = action(false);
    assert.equal(button.children, mode === "cart" ? "Edit cart" : "Back to listing");
    button.onClick();
    f.render("78701");
    await flush();
    assert.equal(edits, 1);
    assert.equal(f.requests.length, 2);
  });

  test(`${mode} retry restores focus only if the buyer hasn't moved elsewhere`, async t => {
    const previous = globalThis.document;
    const body = {};
    globalThis.document = { body, activeElement: body };
    t.after(() => {
      if (previous === undefined) delete globalThis.document;
      else globalThis.document = previous;
    });
    const failure = { ok: true, json: async () => ({ rates: [] }) };
    const f = shippingFixture(t, failure, { mode, refresh: failure });
    f.render("78701");
    await flush();
    const retry = () => f.render("78701").props.children[1].props.children[1].props;
    const button = retry();
    let focused = 0;
    button.ref.current = { focus: () => focused++ };
    button.onClick();
    f.render("78701");
    await flush();
    const again = retry();
    assert.equal(focused, 1);
    again.onClick();
    f.render("78701");
    globalThis.document.activeElement = {};
    await flush();
    retry();
    assert.equal(focused, 1);
    assert.equal(f.requests.length, 3);
  });

  test(`${mode} shows the full two-package price only for delivery and keeps pickup explicit`, async t => {
    const shipping = { ...original, objectId: "quote-only:unit-v1:boxes", amountCents: 12200 };
    const pickup = (await pickupQuote("pickup").json()).rates[0];
    const f = shippingFixture(t, { ok: true, json: async () => ({ rates: [pickup, shipping] }) },
      { mode, unitCount: 2 });
    f.render("78701");
    await flush();
    assert.equal(f.selections.at(-1).amountCents, 12200);
    const tree = f.render("78701", f.selections.at(-1));
    assert.match(JSON.stringify(tree), /Each item ships separately/);
    assert.match(JSON.stringify(tree), /122[.]00/);
    findRadio(tree).props.onChange();
    assert.equal(f.selections.at(-1).objectId, "pickup");
    const collected = JSON.stringify(f.render("78701", f.selections.at(-1)));
    assert.doesNotMatch(collected, /ships separately|combined weight/);
    assert.match(collected, /Confirm the pickup location/);
  });

  test(`${mode} an interrupted current quote clears the old choice and offers retry`, async t => {
    const f = shippingFixture(t, offer(original), { mode, refresh: {
      ok: true, json: async () => { throw new DOMException("transport detail", "AbortError"); },
    } });
    f.render("78701");
    await flush();
    const chosen = f.selections.at(-1);
    f.render("78701", chosen);
    f.timers.values().next().value();
    f.render("78701", chosen);
    await flush();
    assert.equal(f.requests.at(-1).signal.aborted, false);
    assert.equal(f.selections.at(-1), null);
    const tree = JSON.stringify(f.render("78701"));
    assert.match(tree, /Retry/);
    assert.doesNotMatch(tree, /transport detail/);
  });

  for (const offset of [-7200, 0, 7200]) {
    test(`${mode} schedules a single renewal despite ${offset}s of device clock skew`, async t => {
      const expiresAt = Math.floor(Date.now() / 1000) + 1800;
      const f = shippingFixture(t, offer({ ...original, expiresAt }), { mode });
      const now = Date.now;
      t.after(() => { Date.now = now; });
      Date.now = () => now() + offset * 1000;
      f.render("78701");
      await flush();
      assert.equal(f.timers.size, 1);
      assert.ok(f.delays[0] > 28 * 60_000 && f.delays[0] <= 29 * 60_000, String(f.delays[0]));
    });
  }

  test(`${mode} returning to shipping after an edit shows the prior price and requires a fresh selection`, async t => {
    const previousChoice = { displayName: "UPS Ground (4d)", currency: "usd", amountCents: 6100, estDays: 4 };
    const replacement = { ...original, amountCents: 27000, label: "Express", subjectHash: "updated" };
    const f = shippingFixture(t, offer(replacement), { mode, previousChoice, unitCount: 2 });
    f.render("78701");
    await flush();
    assert.deepEqual(f.selections, [null]);
    const tree = f.render("78701");
    assert.equal(findRadio(tree).props.checked, false);
    assert.match(JSON.stringify(tree), /UPS Ground/);
    assert.doesNotMatch(JSON.stringify(tree), /\(4d\)/);
    assert.match(JSON.stringify(tree), /4 business days after shipment/);
    assert.match(JSON.stringify(tree), /61[.]00/);
    assert.match(JSON.stringify(tree), /270[.]00/);
    assert.match(JSON.stringify(tree), /2 items/);
    assert.match(JSON.stringify(tree), /combined weight/);
    assert.equal(f.requests.length, 1, "rendering the same lines should not request another quote");
    const body = JSON.parse(f.requests[0].body);
    assert.equal(body.mode, mode);
    if (mode === "single") {
      assert.equal(body.quantity, 2);
      assert.deepEqual(body.selectedVariantOptionIds, ["oak"]);
      assert.equal(body.reviewedCart, undefined);
    } else {
      assert.deepEqual(body.reviewedCart, [{ id: "line", quantity: 2, priceVersion: 9 }]);
      assert.equal(body.selectedVariantOptionIds, undefined);
    }
    assert.doesNotMatch(f.requests[0].body, /Ground|6100|previousChoice/);
    findRadio(tree).props.onChange();
    assert.equal(f.selections.at(-1).token, replacement.token);
    assert.doesNotMatch(JSON.stringify(f.render("78701", f.selections.at(-1))), /UPS Ground/);
  });

  for (const carrier of ["seller-free", "seller-flat", "fallback", "pickup"]) {
    test(`${mode} ${carrier} does not explain the rate as weight-based`, async t => {
      const f = shippingFixture(t, offer({ ...original, carrier, objectId: carrier, ...(carrier === "pickup" ? { label: "Local Pickup (Free)", amountCents: 0, estDays: null } : {}) }), { mode, unitCount: 2 });
      f.render("78701");
      await flush();
      const tree = f.render("78701");
      assert.ok(findRadio(tree));
      assert.doesNotMatch(JSON.stringify(tree), /combined weight/);
    });
  }

  for (const [reason, changes] of Object.entries({
    price: { amountCents: 1750 },
    service: { label: "Economy", objectId: "other" },
    carrier: { carrier: "FedEx" },
    delivery: { estDays: 8 },
    currency: { currency: "cad" },
    items: { subjectHash: "different" },
  })) {
    test(`${mode} requires a new choice after a change to ${reason} even after a second refresh`, async t => {
      const replacement = { ...original, ...changes, token: "new" };
      const f = shippingFixture(t, offer(original), { mode, refresh: offer(replacement) });
      f.render("78701");
      await flush();
      const chosen = f.selections.at(-1);
      assert.equal(chosen.token, "first");
      f.render("78701", chosen);
      for (const selection of [chosen, null]) {
        f.timers.values().next().value();
        f.render("78701", selection);
        await flush();
        assert.equal(f.selections.at(-1), null);
        const tree = f.render("78701");
        assert.equal(findRadio(tree).props.checked, false);
        assert.match(JSON.stringify(tree), /choose a delivery option again/i);
      }
      findRadio(f.render("78701")).props.onChange();
      const accepted = f.selections.at(-1);
      assert.equal(accepted.token, "new");
      const current = f.render("78701", accepted);
      assert.equal(findRadio(current).props.checked, true);
      assert.doesNotMatch(JSON.stringify(current), /choose a delivery option again/i);
    });
  }

  test(`${mode} keeps a late replacement out of the locked checkout and checks again on unlock`, async t => {
    const body = deferred();
    const changed = { ...original, amountCents: 1200, token: "changed" };
    const f = shippingFixture(t, offer(original), { mode, refresh: { ok: true, json: () => body.promise } });
    f.render("78701");
    await flush();
    const chosen = f.selections.at(-1);
    f.render("78701", chosen);
    f.timers.values().next().value();
    f.render("78701", chosen);
    await flush();
    f.render("78701", chosen, true);
    body.resolve({ rates: [changed] });
    await flush();
    assert.equal(f.selections.at(-1), chosen);
    assert.equal(findRadio(f.render("78701", chosen, true)), undefined);
    f.render("78701", chosen, false);
    f.render("78701", chosen, false);
    await flush();
    assert.equal(f.requests.length, 3);
    assert.equal(f.selections.at(-1), null);
  });

  test(`${mode} pickup requires a buyer choice and refresh preserves that choice`, async t => {
    const f = shippingFixture(t, pickupQuote("initial"), { mode, refresh: pickupQuote("renewed") });
    f.render("78701");
    await flush();
    assert.equal(JSON.parse(f.requests[0].body).mode, mode);
    assert.deepEqual(f.selections, [null]);
    const radio = findRadio(f.render("78701"));
    assert.equal(radio.props.checked, false);
    radio.props.onChange();
    const chosen = f.selections.at(-1);
    assert.equal(chosen.token, "initial");
    assert.equal(findRadio(f.render("78701", chosen)).props.checked, true);
    f.timers.values().next().value();
    f.render("78701", chosen);
    await flush();
    assert.equal(f.selections.at(-1)?.token, "renewed");
  });

  test(`${mode} pickup cannot replace shipping when the automatic refresh loses delivery`, async t => {
    const ground = { currency: "usd", estDays: null, subjectHash: "basket", label: "Ground", objectId: "ground", carrier: "fixture", amountCents: 750, token: "ship", expiresAt: Math.floor(Date.now() / 1000) + 1800 };
    const f = shippingFixture(t, { ok: true, json: async () => ({ rates: [ground] }) }, { mode, refresh: pickupQuote("pickup") });
    f.render("78701");
    await flush();
    const selected = f.selections.at(-1);
    assert.equal(selected.objectId, "ground");
    f.render("78701", selected);
    f.timers.values().next().value();
    f.render("78701", selected);
    await flush();
    assert.equal(f.requests.length, 2);
    assert.equal(f.selections.at(-1), null);
    assert.equal(findRadio(f.render("78701")).props.checked, false);
  });
}

test("a vanished pickup choice needs a new selection before charging shipping", async t => {
  const f = shippingFixture(t, pickupQuote("initial"));
  f.render("78701");
  await flush();
  findRadio(f.render("78701")).props.onChange();
  const chosen = f.selections.at(-1);
  f.render("78701", chosen);
  f.timers.values().next().value();
  f.render("78701", chosen);
  await flush();
  assert.equal(f.selections.at(-1), null);
  const shipping = findRadio(f.render("78701"));
  assert.equal(shipping.props.checked, false);
  shipping.props.onChange();
  assert.equal(f.selections.at(-1).objectId, "fresh-rate");
});

test("a refreshed carrier ID preserves the buyer's express choice over cheaper shipping", async t => {
  const ground = { currency: "usd", estDays: null, subjectHash: "basket", label: "Ground", objectId: "ground", carrier: "fixture", amountCents: 750, token: "ship", expiresAt: Math.floor(Date.now() / 1000) + 1800 };
  const express = { ...ground, label: "Express", objectId: "new", amountCents: 1300, token: "new" };
  const f = shippingFixture(t, { ok: true, json: async () => ({ rates: [ground, express] }) });
  f.render("78701", { ...express, objectId: "old", displayName: "Express", currency: "usd", subjectHash: "basket", token: "old" });
  await flush();
  assert.equal(f.selections.at(-1).token, "new");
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

const cartFile = "src/app/cart/page.tsx";
function accountCart(response) {
  const account = new AbortController();
  const f = creationFixture("cart", response, {
    heldCheckout: null, accountSignal: account.signal, resumeGenerationRef: { current: 0 }, heldActionRef: { current: null },
    routeAbortRef: { current: new AbortController() }, loadRequestRef: { current: 0 },
    activePaymentIdRef: { current: null },
    resetCart: () => f.calls.push(["reset"]), dismiss() {},
    setShippingAddress: value => f.calls.push(["address", value]),
    setResumingCheckout() {}, setResumeIssue() {}, setCompletedSessionIds() {}, setItems() {},
    setGiftBySeller() {}, setHeldCheckout() {}, window: { setTimeout() {} },
  });
  const clear = bindSourceFunction(cartFile, "handleLocalAccountStateCleared", f.scope);
  return { ...f, clear() { account.abort(); clear(); f.calls.length = 0; } };
}

test("account clear cannot restore another buyer's address or payment from a delayed cart body", async () => {
  const body = deferred();
  const f = accountCart(() => ({ ok: true, json: () => body.promise }));
  const resume = bindSourceFunction(cartFile, "resumeOpenCartCheckout", { ...f.scope, step: "review" });
  const pending = resume(f.scope.routeAbortRef.current.signal);
  await flush();
  f.clear();
  body.resolve({
    shippingAddress: f.scope.shippingAddress,
    clientSecrets: [{ sellerName: "Shop", sellerId: "shop", sessionId: "cs_first", secret: "cs_first_secret_x" }],
  });
  assert.equal(await pending, "aborted");
  assert.deepEqual(f.calls, []);
});

test("account clear during cart creation cannot open payment or send cancellation as the next buyer", async () => {
  const reply = deferred();
  const f = accountCart(() => reply.promise);
  const pending = f.proceed();
  f.clear();
  reply.resolve(readySession());
  await pending;
  assert.deepEqual(f.calls.filter(([name]) => name !== "creating"), []);
});

test("account clear prevents late return to shipping and delayed removal or Undo", async () => {
  const reply = deferred();
  const f = accountCart(readySession);
  const ports = {
    ...f.scope, rollingBackCheckout: false, completedSessionIds: new Set(),
    paymentView: 1, paymentViewRef: { current: 1 },
    activePaymentId: "cs_old", activePaymentIdRef: { current: "cs_old" }, paymentRollbackRef: { current: null },
    clientSecrets: [{ sessionId: "cs_old" }], setRollingBackCheckout() {},
    rollbackCheckoutSessions: () => reply.promise, needsSignIn: false,
    setPendingQuantities() {}, heldCheckout: null, notifyCartUpdated() {}, toast() {},
  };
  const pending = bindSourceFunction(cartFile, "handleReturnToShippingFromPayment", ports)();
  f.clear();
  reply.resolve({ ok: true });
  await pending;
  await bindSourceFunction(cartFile, "setQuantity", ports)("old-line", 0);
  await bindSourceFunction(cartFile, "restoreRemovedItem", ports)({ listing: { id: "old" }, quantity: 1 }, null);
  assert.deepEqual(f.calls, []);
});

test("account clear stops queued guest restores, reduced-stock retries and late browser writes", async () => {
  const account = new AbortController();
  const reply = deferred();
  const calls = [];
  const merge = bindSourceFunction(cartFile, "mergeAnonymousCartIntoAccount", {
    addAnonymousCartItemWithStockFallback, mergeAnonymousCartItemsToAccount,
    fetch: async () => { calls.push("add"); return reply.promise; },
    clearAnonymousCart: () => calls.push("clear"), writeAnonymousCartItems: () => calls.push("write"),
  });
  const pending = merge(Array.from({ length: 6 }, (_, i) => ({
    listingId: String(i), quantity: 3, snapshot: { title: "Fixture" },
  })), account.signal, "clerk");
  await flush();
  assert.equal(calls.length, 4);
  account.abort();
  reply.resolve({ ok: false, status: 400, json: async () => ({ addable: 1 }) });
  await pending;
  assert.deepEqual(calls, ["add", "add", "add", "add"]);
});

test("account clear stops later batches of an in-flight cancellation", async () => {
  const account = new AbortController();
  const batches = [];
  const rollback = bindSourceFunction(cartFile, "rollbackCheckoutSessions", {
    checkoutRollbackOutcomes,
    fetch: async (_url, options) => {
      batches.push(JSON.parse(options.body).sessionIds);
      account.abort();
      return { ok: false };
    },
  });
  const ids = Array.from({ length: 21 }, (_, i) => `cs_${i}`);
  const result = await rollback(ids, account.signal);
  assert.equal(result.ok, false);
  assert.deepEqual(batches, [ids.slice(0, 20)]);
  assert.deepEqual(result.retrySessionIds, ids);
});

test("guest restore retries a lost reply without sending an incremental Add or reviving cleared items", async () => {
  const item = { listingId: "piece", lineKey: "piece:oak", quantity: 3, addedAt: 123,
    selectedVariantOptionIds: ["oak"], snapshot: { title: "Fixture" } };
  const other = { ...item, listingId: "new", lineKey: "new:oak" };
  let saved = [item];
  const calls = [];
  const replies = [
    () => { throw new Error("response lost after commit"); },
    () => Response.json({ error: "Invalid input" }, { status: 400 }),
    () => Response.json({ ok: true, keptAccountQuantity: true }),
    () => Response.json({ error: "busy" }, { status: 503 }),
  ];
  const merge = bindSourceFunction(cartFile, "mergeAnonymousCartIntoAccount", {
    addAnonymousCartItemWithStockFallback, mergeAnonymousCartItemsToAccount,
    fetch: async (path, options) => {
      calls.push([path, JSON.parse(options.body)]);
      return replies.shift()();
    },
    readAnonymousCartItems: () => saved,
    clearAnonymousCart: () => { saved = []; },
    writeAnonymousCartItems: items => { saved = items; },
  });
  const { signal } = new AbortController();
  for (let i = 0; i < 2; i++) {
    assert.equal((await merge([item], signal, "clerk")).retryableFailure, true);
    assert.deepEqual(saved, [item]);
  }
  saved = [item, other];
  assert.equal((await merge([item], signal, "clerk")).keptAccountQuantity, true);
  assert.deepEqual(saved, [other]);
  await merge([item], signal, "clerk");
  assert.deepEqual(saved, [other]);
  assert.deepEqual(calls, Array(4).fill(["/api/cart/add", {
    restore: { listingId: "piece", quantity: 3, selectedVariantOptionIds: ["oak"] },
  }]));
});

test("partial guest restore keeps the restore contract for the reduced-stock retry", async () => {
  const item = { listingId: "piece", lineKey: "piece:", quantity: 3, addedAt: 123, snapshot: { title: "Fixture" } };
  const quantities = [];
  const merge = bindSourceFunction(cartFile, "mergeAnonymousCartIntoAccount", {
    addAnonymousCartItemWithStockFallback, mergeAnonymousCartItemsToAccount,
    fetch: async (_path, options) => {
      quantities.push(JSON.parse(options.body).restore.quantity);
      return quantities.length === 1 ? Response.json({ addable: 1 }, { status: 400 }) : Response.json({ ok: true });
    },
    readAnonymousCartItems: () => [item], clearAnonymousCart() {}, writeAnonymousCartItems() {},
  });
  const result = await merge([item], new AbortController().signal, "clerk");
  assert.deepEqual(quantities, [3, 1]);
  assert.equal(result.reducedForStock, true);
});

test("Remove clears only the matching guest retry before reloading the account cart", async () => {
  let saved = [{ lineKey: "piece:a,b" }, { lineKey: "piece:c" }];
  const events = [];
  const setQuantity = bindSourceFunction(cartFile, "setQuantity", {
    routeActiveRef: { current: true }, accountSignal: new AbortController().signal,
    needsSignIn: false, heldCheckout: null, setPendingQuantities() {}, setError() {},
    items: [{ id: "line", listing: { id: "piece" }, selectedVariantOptionIds: ["b", "a"] }],
    anonymousCartLineKey, readAnonymousCartItems: () => saved,
    updateAnonymousCartItem: (key, quantity) => {
      events.push([key, quantity]);
      saved = saved.filter(item => item.lineKey !== key);
      return { ok: true };
    },
    fetch: async () => { events.push("removed"); return Response.json({ ok: true }); },
    load: async () => { events.push(saved); return []; }, notifyCartUpdated() {}, clearCartSessionStorage() {},
    setSelectedRates() {}, setClientSecrets() {}, clearCompletedCheckoutSessions() {},
  });
  assert.equal(await setQuantity("line", 0), true);
  assert.deepEqual(events, ["removed", ["piece:a,b", 0], [{ lineKey: "piece:c" }]]);
});

test("a lost Remove reply reconciles once without merging or deleting guest retries", async () => {
  const events = [];
  const setQuantity = bindSourceFunction(cartFile, "setQuantity", {
    routeActiveRef: { current: true }, accountSignal: new AbortController().signal,
    needsSignIn: false, heldCheckout: null, setPendingQuantities() {}, setError() {},
    fetch: async () => { events.push("update"); throw new Error("lost reply"); },
    updateAnonymousCartItem: () => events.push("guest edit"),
    load: async mode => { events.push(mode); return []; },
    notifyCartUpdated() {}, clearCartSessionStorage() {}, toast() {},
    setSelectedRates() {}, setClientSecrets() {}, clearCompletedCheckoutSessions() {},
  });
  assert.equal(await setQuantity("line", 0), false);
  assert.deepEqual(events, ["update", "readOnly"]);
});

test("guest cart controls show only the units left across options and undo cannot overwrite a full cart", async () => {
  const cart = await import("../src/lib/anonymousCart.ts");
  const project = bindSourceFunction(cartFile, "cartItemsFromAnonymous", { ...cart, DEFAULT_CURRENCY: "usd" });
  const line = (name, quantity) => ({
    listingId: "piece", lineKey: "piece:" + name, quantity, selectedVariantOptionIds: [name],
    snapshot: { listingType: "IN_STOCK", maxQuantity: 3 },
  });
  const first = line("one", 2);
  const second = line("two", 1);
  const items = project([first, second]);
  assert.deepEqual(items.map(item => item.listing.maxQuantity), [2, 1]);
  assert.deepEqual(items[0].sharedStock, { available: 3, inCart: 3 });
  assert.equal(project([first])[0].listing.maxQuantity, 3);
  assert.equal(project([first, line("two", 2)])[0].stockExceeded, true);
  for (const saved of [[line("two", 2)], Array.from({ length: 100 }, (_, id) =>
    ({ ...second, listingId: String(id), lineKey: String(id) }))]) {
    const events = [];
    const restore = bindSourceFunction(cartFile, "restoreRemovedItem", {
      ...cart, routeActiveRef: { current: true }, setError() {},
      cartItemsFromAnonymous: project, setItems: items => assert.equal(items.length, saved.length),
      readAnonymousCartItems: () => saved, writeAnonymousCartItems: () => events.push("write"),
      toast: message => events.push(message),
    });
    await restore(items[0], { item: first, index: 0 });
    assert.equal(events.length, 1);
    assert.match(events[0], /cart|stock/);
  }
});

test("guest removal across tabs cannot offer Undo for a missing item and ordinary Undo keeps both options", async () => {
  const cart = await import("../src/lib/anonymousCart.ts");
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  const make = color => cart.addAnonymousCartItem({
    listingId: "piece", quantity: 1, selectedVariantOptionIds: [color],
    snapshot: { title: "Chair", sellerName: "Shop", sellerId: "maker", priceCents: 500,
      listingType: "IN_STOCK", maxQuantity: 2 },
  }, storage).item;
  const first = make("red");
  const second = make("blue");
  const project = bindSourceFunction(cartFile, "cartItemsFromAnonymous", { ...cart, DEFAULT_CURRENCY: "usd" });
  let shown;
  let error;
  const ports = {
    ...cart, routeActiveRef: { current: true }, needsSignIn: true, setError: value => { error = value; },
    readAnonymousCartItems: () => cart.readAnonymousCartItems(storage),
    updateAnonymousCartItem: (key, count) => cart.updateAnonymousCartItem(key, count, storage),
    writeAnonymousCartItems: items => cart.writeAnonymousCartItems(items, storage),
    cartItemsFromAnonymous: project, setItems: rows => { shown = rows; },
    notifyCartUpdated() {}, clearCartSessionStorage() {}, setSelectedRates() {}, setClientSecrets() {},
    clearCompletedCheckoutSessions() {}, toast: message => assert.fail(message),
  };
  const remove = bindSourceFunction(cartFile, "setQuantity", ports);
  assert.equal(await remove(first.lineKey, 0), true);
  assert.equal(await remove(first.lineKey, 0), false);
  assert.match(error, /cart changed/);
  assert.deepEqual(shown.map(row => row.id), [second.lineKey]);
  await bindSourceFunction(cartFile, "restoreRemovedItem", ports)({}, { item: first, index: 0 });
  assert.deepEqual(ports.readAnonymousCartItems(), [first, second]);
  assert.deepEqual(shown.map(row => row.listing.maxQuantity), [1, 1]);
});

for (const paid of [false, true]) {
  test("losing the next shop's reply preserves a " + (paid ? "paid" : "processing") + " first shop", async () => {
    let attempts = 0;
    const f = creationFixture("cart", () => ++attempts === 1 ? readySession() : Promise.reject(new Error("lost")), {
      groups: ["one", "two"].map(sellerId => ({ sellerId, items: [{ listing: {} }] })),
      selectedRates: { one: { token: "a" }, two: { token: "b" } },
      rollbackCheckoutSessions: async () => ({
        ok: false, completedSessionIds: paid ? ["cs_fixture"] : [],
        processingSessionIds: paid ? [] : ["cs_fixture"], retrySessionIds: [],
      }),
      retireRollbackGifts: (entries, result) => f.calls.push(["retire", entries.map(entry => entry.sellerId), result.completedSessionIds]),
      setCompletedSessionIds: ids => f.calls.push(["paid", [...ids]]),
      setHeldCheckout: held => f.calls.push(["processing", held.processingSessionIds, held.sellerIds]),
    });
    await f.proceed();
    assert.deepEqual(f.calls.filter(([key]) => key === "resumeIssue"), [["resumeIssue", "retry"]]);
    assert.deepEqual(f.calls.filter(([key]) => key === "retire"), paid ? [["retire", ["one"], ["cs_fixture"]]] : []);
    assert.deepEqual(f.calls.filter(([key]) => key === "processing" || key === "paid"),
      paid ? [["paid", ["cs_fixture"]]] : [["processing", ["cs_fixture"], ["one"]]]);
    assert.equal(f.calls.some(([key]) => key === "navigate" || key === "secrets"), false);
  });
}

test("header cart reads sum units under the authenticated owner's RLS context without loading listings", async () => {
  const calls = [];
  let userId = "clerk-a", allowed = true, quantity = 7;
  const access = loadWithStubs(source("src/lib/cartOwnerAccess.ts"), {
    "@/lib/dbUserContext": {
      withDbUserContext: (id, run) => run({
        cartItem: { aggregate: query => {
          calls.push([id, query]);
          return { _sum: { quantity } };
        } },
      }),
    },
  });
  const { GET } = loadWithStubs(source("src/app/api/cart/route.ts"), {
    "@/lib/checkoutRequest": { checkoutAccountConflict },
    "@clerk/nextjs/server": { auth: () => ({ userId }) },
    "@/lib/ensureUser": { ensureUserByClerkId: id => ({ id: id + "-local" }), isAccountAccessError: () => false },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: allowed }), rateLimitResponse: () => new Response(null, { status: 429 }) },
    "@/lib/privateResponse": loadWithStubs(source("src/lib/privateResponse.ts")),
    "@/lib/httpStatus": loadWithStubs(source("src/lib/httpStatus.ts")),
    "@/lib/cartOwnerAccess": { ...access, ownerCartForDisplay: () => { calls.push("display"); return null; } },
    "@/lib/stockMutationState": { cartQuantitiesByListing: () => new Map() },
    "@/lib/marketplaceTransactionGate": { marketplaceTransactionsEnabled: () => true },
  });
  const count = () => GET(new Request("https://example.invalid/api/cart?view=count&userId=someone-else"));
  const mismatch = await GET(new Request("https://example.invalid/api/cart", { headers: checkoutViewerHeaders("other") }));
  assert.equal(mismatch.status, 409);
  assert.deepEqual(calls, []);
  const result = await count();
  assert.match(result.headers.get("cache-control"), /private, no-store/);
  assert.deepEqual(await result.json(), { count: 7 });
  assert.deepEqual(calls, [["clerk-a-local", {
    where: { AND: [{ cart: { userId: "clerk-a-local" } }, {}] }, _sum: { quantity: true },
  }]]);
  quantity = null;
  assert.deepEqual(await (await count()).json(), { count: 0 });
  const full = await GET(new Request("https://example.invalid/api/cart"));
  assert.deepEqual((await full.json()).items, []);
  assert.equal(calls.at(-1), "display");
  allowed = false;
  assert.equal((await count()).status, 429);
  userId = null;
  assert.equal((await count()).status, 401);
  assert.equal(calls.length, 3);
});

test("cart badge distinguishes a failed read from an empty cart and ignores late replies", async () => {
  const updates = [], requests = [];
  const cartCountFailedRef = { current: false };
  const read = bindSourceCallback("src/components/Header.tsx", "loadCartCount", {
    cartCountFailedRef, cartCountAbortRef: { current: null }, cartCountRequestRef: { current: 0 },
    setCartCount: count => updates.push(count),
    fetch: url => {
      const request = deferred();
      requests.push({ url, ...request });
      return request.promise;
    },
  });
  const answer = async response => {
    const pending = read();
    requests.at(-1).resolve(response);
    await pending;
  };
  await answer(Response.json({ count: 5 }));
  assert.deepEqual(updates, [5]);
  assert.equal(requests[0].url, "/api/cart?view=count");
  for (const failure of [new Response(null, { status: 503 }), new Response(null, { status: 429 }),
    new Response("bad json"), Response.json({ count: -1 }), Response.json({ count: "2" }), Response.json({})]) {
    await answer(failure);
    assert.equal(cartCountFailedRef.current, true);
    assert.deepEqual(updates, [5]);
  }
  const late = read();
  const previous = requests.at(-1);
  await answer(Response.json({ count: 0 }));
  previous.reject(new Error("offline"));
  await late;
  assert.equal(cartCountFailedRef.current, false);
  assert.deepEqual(updates, [5, 0]);
  await answer(new Response(null, { status: 401 }));
  assert.deepEqual(updates, [5, 0, null]);
  assert.equal(cartCountFailedRef.current, false);
});

for (const kind of ["cart", "single"]) {
  test(kind + " checkout deadline during a response body requires a status check without replay", async t => {
    const timer = new AbortController();
    t.mock.method(AbortSignal, "timeout", ms => {
      assert.equal(ms, 75_000);
      return timer.signal;
    });
    const f = creationFixture(kind, () => ({
      ok: true,
      json: () => new Promise((_, reject) =>
        f.calls.find(([key]) => key === "fetch")[2].signal.addEventListener("abort", () => reject(timer.signal.reason))),
    }));
    const attempt = f.proceed();
    await flush();
    const init = f.calls.find(([key]) => key === "fetch")[2];
    assert.equal(init.redirect, "error");
    assert.equal(init.signal.aborted, false);
    timer.abort(new DOMException("provider detail", "TimeoutError"));
    assert.equal(init.signal.aborted, true);
    await attempt;
    assert.equal(f.scope.accountSignal.aborted, false);
    assert.equal(f.calls.filter(([key]) => key === "fetch").length, 1);
    assert.equal(f.calls.some(([key]) => ["rollback", "secrets", "secret", "navigate"].includes(key)), false);
    assert.ok(f.calls.some(([key, value]) => kind === "cart"
      ? key === "resumeIssue" && value === "retry"
      : key === "checking" && value === true));
    assert.doesNotMatch(JSON.stringify(f.calls), /provider detail/);
  });
}

test("quote deadline clears the chosen rate and a manual retry has a fresh signal", async t => {
  const timer = new AbortController();
  let attempts = 0;
  t.mock.method(AbortSignal, "timeout", ms => {
    assert.equal(ms, 45_000);
    return ++attempts === 1 ? timer.signal : new AbortController().signal;
  });
  const pending = deferred();
  const f = shippingFixture(t, pending.promise);
  f.render("78701");
  timer.abort(new DOMException("timed out", "TimeoutError"));
  assert.equal(f.requests[0].signal.aborted, true);
  pending.reject(timer.signal.reason);
  await flush();
  assert.equal(f.selections.at(-1), null);
  const retry = f.render("78701").props.children[1].props.children.find(n => n.type === "button");
  assert.equal(retry.props.children, "Retry");
  retry.props.onClick();
  f.render("78701");
  await flush();
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].signal.aborted, false);
  assert.equal(f.selections.at(-1)?.objectId, "fresh-rate");
});

test("guest restore stops the queue after an account change and keeps unresolved lines", async () => {
  let saved = Array.from({ length: 8 }, (_, i) => ({
    lineKey: String(i), listingId: String(i), quantity: 2, snapshot: { title: "Piece" },
  }));
  const headers = [];
  const merge = bindSourceFunction(cartFile, "mergeAnonymousCartIntoAccount", {
    addAnonymousCartItemWithStockFallback, mergeAnonymousCartItemsToAccount,
    fetch: async (_, init) => {
      headers.push(new Headers(init.headers).get("X-Checkout-Viewer"));
      if (headers.length === 1) return Response.json({ ok: true });
      return Response.json({ code: "ACCOUNT_CHANGED" }, { status: 409 });
    },
    readAnonymousCartItems: () => saved, writeAnonymousCartItems: items => { saved = items; },
    clearAnonymousCart: assert.fail,
  });
  const result = await merge(saved, new AbortController().signal, "original");
  assert.deepEqual(headers, Array(4).fill("original"));
  assert.equal(result.accountChanged, true);
  assert.equal(result.mergedCount, 1);
  assert.deepEqual(saved.map(item => item.lineKey), ["1","2","3","4","5","6","7"]);
});

test("a changed account stops later cancellation batches without reporting success", async () => {
  const seen = [];
  const rollback = bindSourceFunction(cartFile, "rollbackCheckoutSessions", {
    checkoutRollbackOutcomes,
    fetch: async (_, options) => {
      seen.push(new Headers(options.headers).get("X-Checkout-Viewer"));
      return Response.json({ code: "ACCOUNT_CHANGED" }, { status: 409 });
    },
  });
  const ids = Array.from({ length: 21 }, (_, i) => "cs_" + i);
  const result = await rollback(ids, new AbortController().signal, "original");
  assert.deepEqual(seen, ["original"]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.retrySessionIds, ids);
  assert.deepEqual(result.restoredSessionIds, []);
});
