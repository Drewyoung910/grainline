import * as cartStorage from "../src/lib/cartSessionStorage.ts";
import * as rollbackConcurrency from "../src/lib/concurrency.ts";
import * as checkoutRequest from "../src/lib/checkoutRequest.ts";
import * as repair from "../src/lib/checkoutStockReservationRepairState.ts";
import { z } from "zod";
import * as handles from "../src/lib/checkoutSessionHandle.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";
import { cartResumeGroup, heldCheckoutFromResume } from "../src/lib/cartCheckoutHold.ts";

// The cart page's checkout functions also read the route-lifetime and
// status-check refs; give each extracted function current defaults.
function withCheckoutRefs(scope) {
  scope.isCheckoutSessionId = handles.isCheckoutSessionId;
  scope.checkoutViewerHeaders = checkoutRequest.checkoutViewerHeaders;
  scope.cartChannelRef ??= { current: null };
  scope.checkoutSignal = checkoutRequest.checkoutSignal;
  scope.viewerId = "viewer";
  scope.cartResumeGroup ??= cartResumeGroup;
  scope.heldCheckout ??= null;
  scope.completedSessionIds ??= new Set();
  scope.heldCheckoutFromResume ??= heldCheckoutFromResume;
  scope.resumeGenerationRef ??= { current: 0 };
  scope.routeActiveRef ??= { current: true };
  scope.acceptingPricesRef ??= { current: false };
  scope.setAcceptingPrices ??= () => {};
  scope.creatingSessionRef ??= { current: false };
  return scope;
}

const openEntry = {
  sellerId: "seller",
  sellerName: "Maker",
  secret: "cs_1_secret_x",
  sessionId: "cs_1",
};

test("an open session is a hold; a finished one is not", () => {
  assert.deepEqual(
    heldCheckoutFromResume({
      clientSecrets: [openEntry],
      completedSessionIds: [],
      processingSessions: [],
    }),
    {
      sellerIds: ["seller"],
      sessionIds: ["cs_1"],
    },
  );
  assert.equal(
    heldCheckoutFromResume({
      clientSecrets: [],
      completedSessionIds: ["cs_old"],
      processingSessions: [],
    }),
    null,
  );
  assert.deepEqual(
    heldCheckoutFromResume({
      clientSecrets: [],
      completedSessionIds: [],
      processingSessions: [{ sellerId: "seller", sessionId: "cs_processing" }],
    }),
    {
      sellerIds: ["seller"],
      sessionIds: ["cs_processing"],
      cleanupOnly: true,
      processing: ["cs_processing"],
    },
  );
  assert.equal(heldCheckoutFromResume({ error: "nope" }), null);
  assert.equal(heldCheckoutFromResume(null), null);
  const cartPage = readFileSync("src/app/cart/page.tsx", "utf8");
  assert.match(cartPage, /heldCheckout\.processing \? \(/);
  assert.match(cartPage, /!heldCheckout\.processing && \(/);
  assert.match(
    cartPage,
    /Checkout cleanup needs another try before you can change this cart/,
  );
  assert.match(cartPage, /disabled=\{heldCheckout !== null\}/);
  assert.match(cartPage, /Cancel this checkout before changing gift options\./);
  assert.match(
    cartPage,
    /heldCheckout\.unverified \|\| heldCheckout\.processing\s*\? "Check payment status before changing gift options\."/,
  );
  const giftNote = readFileSync("src/components/GiftNoteSection.tsx", "utf8");
  assert.equal(giftNote.match(/disabled=\{disabled\}/g)?.length, 3);
});

function compile(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
}

function resumeRoute({
  retrieveFails = false,
  sessionOverrides = {},
  sessionConfigs,
  reservations = [],
  blocked = [],
} = {}) {
  const path = "src/app/api/cart/checkout/resume/route.ts";
  const configs = sessionConfigs ?? [
    {
      sellerId: "seller",
      sellerName: "Maker",
      sellerUserId: "maker",
      sessionId: "cs_1",
      clientSecret: "cs_1_secret_x",
      status: "open",
      paymentStatus: "unpaid",
    },
  ];
  const state = {
    limiters: [],
    completedLookups: 0,
    retrieved: [],
    retrieveOptions: null,
    logged: 0,
  };
  const checkoutLimiter = { name: "checkout" };
  const readLimiter = { name: "read" };
  const stub = () =>
    new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    "@/lib/checkoutRequest": checkoutRequest,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": {
      ensureUserByClerkId: async () => ({ id: "buyer" }),
      isAccountAccessError: () => false,
    },
    "@/lib/checkoutSessionHandle": handles,
    "@/lib/checkoutSessionLock": {
      cartCheckoutLockKey: (_cartId, sellerId) => `lock:${sellerId}`,
      getCheckoutLock: async (checkoutLockKey) => {
        const config = configs.find(
          (candidate) => `lock:${candidate.sellerId}` === checkoutLockKey,
        );
        return config
          ? {
              state: config.lockState ?? "ready",
              payloadHash: "a".repeat(32),
              sessionId: config.sessionId,
              clientSecret: config.clientSecret,
            }
          : null;
      },
    },
    "@/lib/stripe": {
      stripe: {
        checkout: {
          sessions: {
            retrieve: async (id, _params, options) => {
              state.retrieved.push(id);
              state.retrieveOptions = options;
              if (retrieveFails) throw new Error("Stripe timed out");
              const config = configs.find(
                (candidate) => candidate.sessionId === id,
              );
              if (!config || config.unavailable) throw new Error("Unknown Session");
              return {
                id,
                mode: "payment", ui_mode: "embedded",
                status: config.status,
                payment_status: config.paymentStatus,
                client_secret: config.clientSecret,
                metadata: {
                  buyerId: "buyer",
                  cartId: "cart",
                  sellerId: config.sellerId,
                  checkoutLockKey: `lock:${config.sellerId}`,
                  checkoutGroupId: config.group ?? "group",
                  checkoutPayloadHash: "a".repeat(32),
                  ...config.metadata,
                },
                ...sessionOverrides,
              };
            },
          },
        },
      },
    },
    "@/lib/ratelimit": {
      checkoutRatelimit: checkoutLimiter,
      cartReadRatelimit: readLimiter,
      safeRateLimit: async (limiter) => {
        state.limiters.push(limiter.name);
        return { success: true, reset: 0 };
      },
      rateLimitResponse: () => Response.json({}, { status: 429 }),
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/cartOwnerAccess": {
      ownerCartForCheckoutResume: async () => ({
        id: "cart",
        items: configs.filter(config => !config.removed).map((config) => ({
          listing: {
            sellerId: config.sellerId,
            seller: {
              displayName: config.sellerName,
              userId: config.sellerUserId,
            },
          },
        })),
      }),
    },
    "@/lib/checkoutStockReservationAuthority": {
      resumeCheckoutStockReservations: async () => {
        state.completedLookups += 1;
        return reservations;
      },
    },
    "@/lib/blocks": { getBlockedUserIdsFor: async () => new Set(blocked) },
    "@/lib/serverErrorLogger": {
      logServerError: () => {
        state.logged += 1;
      },
    },
  };
  const exports = {};
  vm.runInNewContext(
    compile(readFileSync(path, "utf8")),
    {
      exports,
      Response,
      URL,
      Map,
      Set,
      Array,
      console,
      require: (name) => dependencies[name] ?? stub(),
    },
    { filename: path },
  );
  return {
    state,
    get: (query = "", headers) =>
      exports.GET(
        new Request(`https://example.test/api/cart/checkout/resume${query}`, { headers }),
      ),
  };
}

function rollbackRoute(sessions, expiry = {}) {
  const path = "src/app/api/cart/checkout/rollback/route.ts";
  const state = { expired: [], restored: [] };
  const retrieveCounts = new Map();
  const stub = () =>
    new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/concurrency": rollbackConcurrency,
    "@/lib/checkoutRequest": checkoutRequest,
    "@/lib/checkoutStockReservationRepairState": repair,
    "@sentry/nextjs": { captureException() {} },
    zod: { z },
    "@/lib/checkoutSessionHandle": handles,
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
    "@/lib/ratelimit": {
      cartMutationRatelimit: {},
      safeRateLimit: async () => ({ success: true }),
      rateLimitResponse: () => Response.json({}, { status: 429 }),
    },
    "@/lib/stripe": {
      stripe: {
        checkout: {
          sessions: {
            retrieve: async (id) => {
              const reads = (retrieveCounts.get(id) ?? 0) + 1;
              retrieveCounts.set(id, reads);
              const observed = reads > 1 && expiry.after ? expiry.after : sessions[id];
              return { id, mode: "payment", ui_mode: "embedded", livemode: false, ...observed };
            },
            expire: async (id) => {
              state.expired.push(id);
              if (expiry.throw) throw new Error("lost provider response");
              return { id, mode: "payment", ui_mode: "embedded", livemode: false, metadata: sessions[id].metadata, status: "expired", payment_status: "unpaid", ...expiry };
            },
          },
        },
      },
    },
    "@/lib/checkoutStockRestore": {
      restoreBuyerExpiredCheckoutStockOnce: async ({ sessionId }) => { state.restored.push(sessionId); return "restored"; },
    },
    "@/lib/requestBody": {
      readBoundedJson: async () => ({ sessionIds: Object.keys(sessions) }),
      isRequestBodyTooLargeError: () => false,
      isInvalidJsonBodyError: () => false,
    },
    "@/lib/requestOriginGuard": {
      getExplicitCrossOriginPostRejection: () => null,
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/httpStatus": { HTTP_STATUS },
  };
  const exports = {};
  vm.runInNewContext(
    compile(readFileSync(path, "utf8")),
    {
      exports,
      Response,
      Request,
      Set,
      Array,
      console,
      require: (name) => dependencies[name] ?? stub(),
    },
    { filename: path },
  );
  return {
    state,
    post: () =>
      exports.POST(
        new Request("https://example.test/api/cart/checkout/rollback", {
          method: "POST",
        }),
      ),
  };
}

for (const query of ["", "?open=1"]) {
  test(`cart resume rejects a different viewer before returning any payment details (${query})`, async () => {
    const subject = resumeRoute();
    const stale = await subject.get(query, checkoutRequest.checkoutViewerHeaders("previous"));
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "ACCOUNT_CHANGED");
    assert.deepEqual(subject.state.limiters, []);
    assert.deepEqual(subject.state.retrieved, []);
    assert.equal(subject.state.completedLookups, 0);
    const current = await subject.get(query, checkoutRequest.checkoutViewerHeaders("clerk"));
    assert.equal(current.status, 200);
    assert.equal((await current.json()).clientSecrets[0].sessionId, "cs_1");
  });
}

test("the cart's question on load spends no checkout attempts and looks up no finished sessions", async () => {
  const subject = resumeRoute();
  const response = await subject.get("?open=1");
  assert.equal(response.status, 200);
  assert.deepEqual(subject.state.limiters, ["read"]);
  assert.equal(subject.state.completedLookups, 0);
  assert.deepEqual(heldCheckoutFromResume(await response.json()), {
    sellerIds: ["seller"],
    sessionIds: ["cs_1"],
  });
});

test("a failed open lookup reports unavailability without offering a partial group", async () => {
  const subject = resumeRoute({ retrieveFails: true });
  const response = await subject.get("?open=1");
  assert.equal(response.status, 503);
  assert.equal(heldCheckoutFromResume(await response.json()), null);
  assert.equal(subject.state.logged, 1);
  assert.ok(subject.state.retrieveOptions.timeout <= 5_000);
  assert.equal(subject.state.retrieveOptions.maxNetworkRetries, 0);
});

test("resuming on the payment step keeps its checkout limit and the finished-session lookup", async () => {
  const subject = resumeRoute();
  const response = await subject.get();
  assert.equal(response.status, 200);
  assert.deepEqual(subject.state.limiters, ["checkout"]);
  assert.equal(subject.state.completedLookups, 1);
});

test("cart resume keeps complete-but-unpaid sessions processing instead of sending them to a receipt", async () => {
  const subject = resumeRoute({
    sessionOverrides: {
      status: "complete",
      payment_status: "unpaid",
      client_secret: null,
    },
  });
  const response = await subject.get("?open=1");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    clientSecrets: [],
    completedSessionIds: [],
    processingSessions: [{ sellerId: "seller", sessionId: "cs_1" }],
    shippingAddress: null,
  });
});

test("mixed cart resume preserves open, processing, and paid sessions without exposing payment secrets", async () => {
  const subject = resumeRoute({
    sessionConfigs: [
      {
        sellerId: "seller-open",
        sellerName: "Open maker",
        sellerUserId: "maker-open",
        sessionId: "cs_open",
        clientSecret: "cs_open_secret_x",
        status: "open",
        paymentStatus: "unpaid",
      },
      {
        sellerId: "seller-processing",
        sellerName: "Processing maker",
        sellerUserId: "maker-processing",
        sessionId: "cs_processing",
        clientSecret: "cs_processing_secret_x",
        status: "complete",
        paymentStatus: "unpaid",
      },
      {
        sellerId: "seller-paid",
        sellerName: "Paid maker",
        sellerUserId: "maker-paid",
        sessionId: "cs_paid",
        clientSecret: "cs_paid_secret_x",
        status: "complete",
        paymentStatus: "paid",
      },
    ],
  });
  const response = await subject.get("?open=1");
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload, {
    clientSecrets: [
      {
        sellerId: "seller-open",
        sellerName: "Open maker",
        secret: "cs_open_secret_x",
        sessionId: "cs_open",
      },
    ],
    completedSessionIds: ["cs_paid"],
    processingSessions: [
      { sellerId: "seller-processing", sessionId: "cs_processing" },
    ],
    shippingAddress: null,
  });

  const calls = [];
  const scope = {
    setResumingCheckout() {},
    setError() {},
    setNeedsSignIn() {},
    setShippingAddress() {},
    setClientSecrets: (value) => calls.push(["secrets", value]),
    setCurrentPaymentIndex() {},
    setCompletedSessionIds: (value) => calls.push(["completed", [...value]]),
    clearCompletedCheckoutSessions() {},
    setStep: (value) => calls.push(["step", value]),
    setHeldCheckout: (value) => calls.push(["held", value]),
    replaceWithCompletedCheckout: (value) => calls.push(["receipt", value]),
    router: { replace: (url) => calls.push(["replace", url]) },
    fetch: async () => ({ status: 200, ok: true, json: async () => payload }),
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const resume = new Function(
    ...names,
    `${compile(cartPageFunction("resumeOpenCartCheckout"))}; return resumeOpenCartCheckout;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await resume(new AbortController().signal), "processing");
  assert.deepEqual(
    calls.find(([kind]) => kind === "held"),
    [
      "held",
      {
        sellerIds: ["seller-open", "seller-processing"],
        sessionIds: ["cs_open", "cs_processing"],
        cleanupOnly: true,
        processing: ["cs_processing"],
      },
    ],
  );
  assert.deepEqual(
    calls.find(([kind]) => kind === "secrets"),
    ["secrets", []],
  );
  assert.deepEqual(
    calls.find(([kind]) => kind === "completed"),
    ["completed", ["cs_paid"]],
  );
  assert.equal(
    calls.some(([kind]) => kind === "receipt"),
    false,
  );
});

test("rollback refuses paid, completed, and otherwise non-restorable sessions with precise reasons", async () => {
  const subject = rollbackRoute({
    cs_paid: {
      status: "open",
      payment_status: "paid",
      metadata: { buyerId: "buyer" },
    },
    cs_completed: {
      status: "complete",
      payment_status: "unpaid",
      metadata: { buyerId: "buyer" },
    },
    cs_unknown: {
      status: null,
      payment_status: "unpaid",
      metadata: { buyerId: "buyer" },
    },
  });
  const response = await subject.post();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: false,
    results: [
      { sessionId: "cs_paid", status: "failed", reason: "already_paid" },
      {
        sessionId: "cs_completed",
        status: "failed",
        reason: "already_completed",
      },
      { sessionId: "cs_unknown", status: "failed", reason: "retrieve_failed" },
    ],
  });
  assert.deepEqual(subject.state.expired, []);
  assert.deepEqual(subject.state.restored, []);
});

function cartPageFunction(name) {
  const path = "src/app/cart/page.tsx";
  const text = readFileSync(path, "utf8");
  const sf = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let found = null;
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name)
      found = node.getText(sf);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  assert.ok(found, `${name} is absent`);
  return found;
}

test("a stale checkout resume clears its held controls and explains how to restart", async () => {
  const calls = [];
  const scope = {
    setResumingCheckout() {},
    setError: (value) => calls.push(["error", value]),
    setNeedsSignIn() {},
    clearCartSessionStorage() {},
    clearCartGiftNotes() {},
    clearCompletedCheckoutSessions: () => calls.push(["clearCompleted"]),
    setShippingAddress() {},
    setClientSecrets: (value) => calls.push(["secrets", value]),
    setCurrentPaymentIndex: (value) => calls.push(["index", value]),
    setCompletedSessionIds() {},
    setStep: (value) => calls.push(["step", value]),
    setHeldCheckout: (value) => calls.push(["setHeld", value]),
    replaceWithCompletedCheckout() {},
    router: { replace: (url) => calls.push(["replace", url]) },
    fetch: async () => ({
      status: 200,
      ok: true,
      json: async () => ({
        shippingAddress: null,
        clientSecrets: [],
        completedSessionIds: [],
        processingSessions: [],
      }),
    }),
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const resume = new Function(
    ...names,
    `${compile(cartPageFunction("resumeOpenCartCheckout"))}; return resumeOpenCartCheckout;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await resume(new AbortController().signal), "absent");
  assert.deepEqual(
    calls.filter(([kind]) =>
      [
        "setHeld",
        "secrets",
        "index",
        "clearCompleted",
        "step",
        "replace",
      ].includes(kind),
    ),
    [
      ["setHeld", null],
      ["secrets", []],
      ["index", 0],
      ["clearCompleted"],
      ["step", "review"],
      ["replace", "/cart"],
    ],
  );
  const notice = calls.filter(([kind]) => kind === "error").at(-1)[1];
  assert.match(notice.message, /no longer available/i);
  assert.equal(notice.viewOrders, true);
});

test("an open checkout without delivery details becomes cleanup-only", async () => {
  const calls = [];
  const scope = {
    setResumingCheckout() {},
    setError: (value) => calls.push(["error", value]),
    setNeedsSignIn() {},
    setShippingAddress() {},
    setClientSecrets: (value) => calls.push(["secrets", value]),
    setCurrentPaymentIndex: (value) => calls.push(["index", value]),
    setCompletedSessionIds: (value) => calls.push(["completed", [...value]]),
    clearCompletedCheckoutSessions() {},
    setStep: (value) => calls.push(["step", value]),
    setHeldCheckout: (value) => calls.push(["held", value]),
    replaceWithCompletedCheckout() {},
    router: { replace: (url) => calls.push(["replace", url]) },
    fetch: async () => ({
      status: 200,
      ok: true,
      json: async () => ({
        shippingAddress: null,
        clientSecrets: [
          {
            sellerId: "seller",
            sessionId: "cs_open",
            secret: "cs_open_secret_x",
            sellerName: "Maker",
          },
        ],
        completedSessionIds: [],
        processingSessions: [],
      }),
    }),
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const resume = new Function(
    ...names,
    `${compile(cartPageFunction("resumeOpenCartCheckout"))}; return resumeOpenCartCheckout;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await resume(new AbortController().signal), "cleanup");
  assert.deepEqual(
    calls.find(([kind]) => kind === "held"),
    [
      "held",
      {
        sellerIds: ["seller"],
        sessionIds: ["cs_open"],
        cleanupOnly: true,
      },
    ],
  );
  assert.deepEqual(
    calls.find(([kind]) => kind === "secrets"),
    ["secrets", []],
  );
  assert.deepEqual(
    calls.find(([kind]) => kind === "step"),
    ["step", "review"],
  );
  assert.match(
    calls.filter(([kind]) => kind === "error").at(-1)[1],
    /cancel it/i,
  );
});

test("a complete-but-unpaid checkout becomes a non-cancellable processing hold", async () => {
  const calls = [];
  const scope = {
    setResumingCheckout() {},
    setError: (value) => calls.push(["error", value]),
    setNeedsSignIn() {},
    setShippingAddress() {},
    setClientSecrets: (value) => calls.push(["secrets", value]),
    setCurrentPaymentIndex: (value) => calls.push(["index", value]),
    setCompletedSessionIds: (value) => calls.push(["completed", [...value]]),
    clearCompletedCheckoutSessions() {},
    setStep: (value) => calls.push(["step", value]),
    setHeldCheckout: (value) => calls.push(["held", value]),
    replaceWithCompletedCheckout: (value) => calls.push(["receipt", value]),
    router: { replace: (url) => calls.push(["replace", url]) },
    fetch: async () => ({
      status: 200,
      ok: true,
      json: async () => ({
        shippingAddress: null,
        clientSecrets: [],
        completedSessionIds: [],
        checkoutSource: "active",
        processingSessions: [
          { sellerId: "seller", sessionId: "cs_processing" },
        ],
      }),
    }),
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const resume = new Function(
    ...names,
    `${compile(cartPageFunction("resumeOpenCartCheckout"))}; return resumeOpenCartCheckout;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await resume(new AbortController().signal), "processing");
  assert.deepEqual(
    calls.find(([kind]) => kind === "held"),
    [
      "held",
      {
        sellerIds: ["seller"],
        sessionIds: ["cs_processing"],
        cleanupOnly: true,
        processing: ["cs_processing"],
      },
    ],
  );
  assert.deepEqual(
    calls.find(([kind]) => kind === "secrets"),
    ["secrets", []],
  );
  assert.equal(
    calls.some(([kind]) => kind === "receipt"),
    false,
  );
});

test("malformed resume entries never reach the payment panel", async () => {
  const calls = [];
  const scope = {
    setResumingCheckout() {},
    setError: (value) => calls.push(["error", value]),
    setNeedsSignIn() {},
    setShippingAddress() {},
    setClientSecrets: (value) => calls.push(["secrets", value]),
    setCurrentPaymentIndex: (value) => calls.push(["index", value]),
    setCompletedSessionIds() {},
    clearCompletedCheckoutSessions: () => calls.push(["clearCompleted"]),
    setStep: (value) => calls.push(["step", value]),
    setHeldCheckout: (value) => calls.push(["held", value]),
    replaceWithCompletedCheckout() {},
    router: { replace: (url) => calls.push(["replace", url]) },
    fetch: async () => ({
      status: 200,
      ok: true,
      json: async () => ({
        shippingAddress: { line1: "1 Main" },
        clientSecrets: [{ sellerId: "seller" }, null],
        completedSessionIds: [null, ""],
      }),
    }),
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const resume = new Function(
    ...names,
    `${compile(cartPageFunction("resumeOpenCartCheckout"))}; return resumeOpenCartCheckout;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await resume(new AbortController().signal), "failed");
  assert.deepEqual(calls.map(([kind]) => kind), ["error", "secrets", "index", "held", "step", "replace", "error"]);
  assert.deepEqual(calls[1][1], []);
  assert.deepEqual(calls[3][1], { sellerIds: [], sessionIds: [], unverified: true });
  assert.match(calls.at(-1)[1], /verify every payment/);
});

test("cart recovery refuses partial groups before presenting payment or cancellation", () => {
  const group = { clientSecrets: [openEntry], processingSessions: [], completedSessionIds: ["cs_old"] };
  assert.deepEqual(cartResumeGroup(group), group);
  for (const invalid of [
    { clientSecrets: [openEntry, null] },
    { clientSecrets: [{ ...openEntry, secret: "cs_wrong_secret_x" }] },
    { completedSessionIds: ["cs_1"] },
    { completedSessionIds: [openEntry.secret] },
    { processingSessions: undefined },
    { processingSessions: [{ sellerId: "seller", sessionId: "cs_other" }] },
    { processingSessions: [{ sellerId: "another", sessionId: "cs_old" }] },
    { processingSessions: [{ sellerId: "another", sessionId: "" }] },
  ]) {
    assert.equal(cartResumeGroup({ ...group, ...invalid }), null);
    assert.equal(heldCheckoutFromResume({ ...group, ...invalid }), null);
  }
});

test("rollback result parsing separates payable, retryable, completed, and terminal sessions", async () => {
  const scope = {
    fetch: async () => ({
      ok: true,
      json: async () => ({
        ok: false,
        results: [
          { sessionId: "cs_expired", status: "restored" },
          { sessionId: "cs_live", status: "failed", reason: "expire_failed" },
          {
            sessionId: "cs_retrieve",
            status: "failed",
            reason: "retrieve_failed",
          },
          {
            sessionId: "cs_restore",
            status: "failed",
            reason: "restore_failed",
          },
          { sessionId: "cs_paid", status: "failed", reason: "already_paid" },
          {
            sessionId: "cs_completed",
            status: "failed",
            reason: "already_completed",
          },
          {
            sessionId: "cs_terminal",
            status: "failed",
            reason: "not_restorable",
          },
          { sessionId: "cs_hidden", status: "failed", reason: "not_found" },
          {
            sessionId: "cs_unknown",
            status: "failed",
            reason: "future_reason",
          },
        ],
      }),
    }),
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const rollback = new Function(
    ...names,
    `${compile(cartPageFunction("rollbackCheckoutSessions"))}; return rollbackCheckoutSessions;`,
  )(...names.map((name) => scope[name]));
  assert.deepEqual(
    await rollback([
      "cs_expired",
      "cs_live",
      "cs_retrieve",
      "cs_restore",
      "cs_paid",
      "cs_completed",
      "cs_terminal",
      "cs_hidden",
      "cs_unknown",
      "cs_missing",
    ]),
    {
      ok: false,
      openSessionIds: [],
      retrySessionIds: [
        "cs_live",
        "cs_retrieve",
        "cs_restore",
        "cs_unknown",
        "cs_missing",
      ],
      completedSessionIds: ["cs_paid"],
      processingSessionIds: ["cs_completed"],
    },
  );
});

test("rollback chunks carts with more sessions than the bounded server request", async () => {
  const batches = [];
  const scope = {
    fetch: async (_url, init) => {
      const { sessionIds } = JSON.parse(init.body);
      batches.push(sessionIds);
      return {
        ok: true,
        json: async () => ({
          results: sessionIds.map((sessionId) => ({
            sessionId,
            status: "restored",
          })),
        }),
      };
    },
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const rollback = new Function(
    ...names,
    `${compile(cartPageFunction("rollbackCheckoutSessions"))}; return rollbackCheckoutSessions;`,
  )(...names.map((name) => scope[name]));
  const sessionIds = Array.from({ length: 45 }, (_, index) => `cs_${index}`);
  assert.deepEqual(await rollback(sessionIds), {
    ok: true,
    openSessionIds: [],
    retrySessionIds: [],
    completedSessionIds: [],
    processingSessionIds: [],
  });
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [20, 20, 5],
  );
  assert.deepEqual(batches.flat(), sessionIds);
});

test("rollback chunk aggregation preserves mixed outcomes when another batch is malformed", async () => {
  const sessionIds = Array.from({ length: 25 }, (_, index) => `cs_${index}`);
  let requestIndex = 0;
  const scope = {
    fetch: async () => {
      requestIndex += 1;
      if (requestIndex === 1) {
        return { ok: true, json: async () => ({ results: "malformed" }) };
      }
      return {
        ok: true,
        json: async () => ({
          results: [
            { sessionId: "cs_20", status: "restored" },
            { sessionId: "cs_21", status: "failed", reason: "already_paid" },
            {
              sessionId: "cs_22",
              status: "failed",
              reason: "already_completed",
            },
            {
              sessionId: "cs_23",
              status: "failed",
              reason: "retrieve_failed",
            },
          ],
        }),
      };
    },
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const rollback = new Function(
    ...names,
    `${compile(cartPageFunction("rollbackCheckoutSessions"))}; return rollbackCheckoutSessions;`,
  )(...names.map((name) => scope[name]));
  assert.deepEqual(await rollback(sessionIds), {
    ok: false,
    openSessionIds: [],
    retrySessionIds: [...sessionIds.slice(0, 20), "cs_23", "cs_24"],
    completedSessionIds: ["cs_21"],
    processingSessionIds: ["cs_22"],
  });
});

function runFailedRollbackRecovery(rollback, attemptedSecrets) {
  const calls = [];
  let completed = new Set();
  const scope = {
    setError: (...args) => calls.push(["error", ...args]),
    setCompletedSessionIds: (update) => {
      completed = typeof update === "function" ? update(completed) : update;
      calls.push(["completed", [...completed]]);
    },
    setHeldCheckout: (value) => calls.push(["held", value]),
    setClientSecrets: (value) => calls.push(["secrets", value]),
    setCurrentPaymentIndex: (value) => calls.push(["index", value]),
    setStep: (value) => calls.push(["step", value]),
    router: { replace: (url) => calls.push(["replace", url]) },
    replaceWithCompletedCheckout: (ids) => calls.push(["receipt", ids]),
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const recover = new Function(
    ...names,
    `${compile(cartPageFunction("applyFailedRollbackRecovery"))}; return applyFailedRollbackRecovery;`,
  )(...names.map((name) => scope[name]));
  return { result: recover(rollback, attemptedSecrets), calls };
}

test("rollback recovery never renders retry-only sessions as payable or loses mixed state", () => {
  const secrets = [
    {
      sellerId: "open-seller",
      sessionId: "cs_open",
      secret: "open",
      sellerName: "Open",
    },
    {
      sellerId: "retry-seller",
      sessionId: "cs_retry",
      secret: "retry",
      sellerName: "Retry",
    },
  ];
  const mixed = runFailedRollbackRecovery(
    {
      ok: false,
      openSessionIds: ["cs_open"],
      retrySessionIds: ["cs_open", "cs_retry"],
      completedSessionIds: ["cs_paid"],
      processingSessionIds: [],
    },
    secrets,
  );
  assert.equal(mixed.result, "retry");
  assert.deepEqual(
    mixed.calls.find(([kind]) => kind === "completed"),
    ["completed", ["cs_paid"]],
  );
  assert.deepEqual(
    mixed.calls.find(([kind]) => kind === "held"),
    [
      "held",
      {
        sellerIds: ["open-seller", "retry-seller"],
        sessionIds: ["cs_open", "cs_retry"],
        cleanupOnly: true,
      },
    ],
  );
  assert.deepEqual(
    mixed.calls.find(([kind]) => kind === "secrets"),
    ["secrets", []],
  );
  assert.equal(
    mixed.calls.some(([kind]) => kind === "receipt"),
    false,
  );

  const processing = runFailedRollbackRecovery(
    {
      ok: false,
      openSessionIds: ["cs_open"],
      retrySessionIds: ["cs_retry"],
      completedSessionIds: ["cs_paid"],
      processingSessionIds: ["cs_processing"],
    },
    [
      ...secrets,
      {
        sellerId: "processing-seller",
        sessionId: "cs_processing",
        secret: "stale-processing-secret",
        sellerName: "Processing",
      },
    ],
  );
  assert.equal(processing.result, "processing");
  assert.deepEqual(
    processing.calls.find(([kind]) => kind === "held"),
    [
      "held",
      {
        sellerIds: ["open-seller", "retry-seller", "processing-seller"],
        sessionIds: ["cs_open", "cs_retry", "cs_processing"],
        cleanupOnly: true,
        processing: ["cs_processing"],
      },
    ],
  );
  assert.deepEqual(
    processing.calls.find(([kind]) => kind === "secrets"),
    ["secrets", []],
  );
  assert.equal(
    processing.calls.some(([kind]) => kind === "receipt"),
    false,
  );

  const open = runFailedRollbackRecovery(
    {
      ok: false,
      openSessionIds: ["cs_open"],
      retrySessionIds: ["cs_open"],
      completedSessionIds: [],
      processingSessionIds: [],
    },
    secrets.slice(0, 1),
  );
  assert.equal(open.result, "payment");
  assert.deepEqual(open.calls.filter(([kind]) => kind === "error"), [["error", null, "opened"]]);
  assert.equal(processing.calls.some(([kind]) => kind === "error"), false);
  assert.deepEqual(
    open.calls.find(([kind]) => kind === "secrets"),
    ["secrets", secrets.slice(0, 1)],
  );
  assert.deepEqual(
    open.calls.find(([kind]) => kind === "step"),
    ["step", "payment"],
  );

  const completed = runFailedRollbackRecovery(
    {
      ok: false,
      openSessionIds: [],
      retrySessionIds: [],
      completedSessionIds: ["cs_paid"],
      processingSessionIds: [],
    },
    [],
  );
  assert.equal(completed.result, "completed");
  assert.deepEqual(
    completed.calls.find(([kind]) => kind === "receipt"),
    ["receipt", ["cs_paid"]],
  );

  const terminal = runFailedRollbackRecovery(
    {
      ok: false,
      openSessionIds: [],
      retrySessionIds: [],
      completedSessionIds: [],
      processingSessionIds: [],
    },
    [],
  );
  assert.equal(terminal.result, "cleared");
  assert.deepEqual(
    terminal.calls.find(([kind]) => kind === "held"),
    ["held", null],
  );
  assert.deepEqual(
    terminal.calls.find(([kind]) => kind === "step"),
    ["step", "review"],
  );
});

test("a mixed rollback after partial checkout creation preserves only live payment recovery", async () => {
  const calls = [];
  const responses = [
    {
      ok: true,
      json: async () => ({
        clientSecret: "cs_first_secret_x",
        sessionId: "cs_first",
      }),
    },
    {
      ok: true,
      json: async () => ({
        clientSecret: "cs_second_secret_x",
        sessionId: "cs_second",
      }),
    },
    {
      ok: false,
      json: async () => ({ error: "Third seller is unavailable" }),
    },
  ];
  const scope = {
    shippingAddress: { line1: "1 Main" },
    hasBlockingCartChange: false,
    groups: [
      {
        sellerId: "first",
        sellerName: "First maker",
        items: [{ listing: {} }],
      },
      {
        sellerId: "second",
        sellerName: "Second maker",
        items: [{ listing: {} }],
      },
      {
        sellerId: "third",
        sellerName: "Third maker",
        items: [{ listing: {} }],
      },
    ],
    selectedRates: {
      first: { id: "rate_1" },
      second: { id: "rate_2" },
      third: { id: "rate_3" },
    },
    giftBySeller: {},
    setError: (value) => calls.push(["error", value]),
    setStep: (value) => calls.push(["step", value]),
    router: { replace: (url) => calls.push(["replace", url]) },
    setCreatingSession() {},
    checkoutAttemptRef: { current: 0 },
    clearCompletedCheckoutSessions: () => calls.push(["clearCompleted"]),
    newCheckoutGroupId: () => "group",
    effectiveCartGiftSelection: () => ({ giftNote: null, giftWrapping: false }),
    fetch: async () => responses.shift(),
    isCheckoutFormReply: handles.isCheckoutFormReply,
    load: async () => {},
    clearCartSessionStorage: () => calls.push(["clearStorage"]),
    setSelectedRates() {},
    setClientSecrets: (value) => calls.push(["secrets", value]),
    setCurrentPaymentIndex: (value) => calls.push(["index", value]),
    rollbackCheckoutSessions: async (ids) => {
      calls.push(["rollback", ids]);
      return {
        ok: false,
        openSessionIds: ["cs_second"],
        retrySessionIds: ["cs_second"],
        completedSessionIds: [],
        processingSessionIds: [],
      };
    },
    applyFailedRollbackRecovery: (rollback, attemptedSecrets) => {
      calls.push(["recovery", rollback, attemptedSecrets]);
      return "payment";
    },
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const proceed = new Function(
    ...names,
    `${compile(cartPageFunction("handleProceedToPayment"))}; return handleProceedToPayment;`,
  )(...names.map((name) => scope[name]));
  await proceed();
  assert.deepEqual(
    calls.find(([kind]) => kind === "rollback"),
    ["rollback", ["cs_first", "cs_second"]],
  );
  assert.equal(
    calls.some(([kind]) => kind === "clearStorage"),
    false,
  );
  assert.deepEqual(
    calls
      .find(([kind]) => kind === "recovery")?.[2]
      .map((entry) => entry.sessionId),
    ["cs_first", "cs_second"],
  );
  assert.match(
    calls.filter(([kind]) => kind === "error").at(-1)[1],
    /still open/i,
  );
});

test("Back from payment removes released sessions and keeps the failed live checkout visible", async () => {
  const calls = [];
  const originalSecrets = [
    { sessionId: "cs_expired" },
    { sessionId: "cs_open" },
  ];
  const scope = {
    rollingBackCheckout: false,
    completedSessionIds: new Set(),
    clientSecrets: originalSecrets,
    clientSecretsRef: { current: originalSecrets },
    currentPaymentIndex: 0,
    setError: (value) => calls.push(["error", value]),
    setRollingBackCheckout: (value) => calls.push(["rolling", value]),
    rollbackCheckoutSessions: async (ids) => {
      calls.push(["rollback", ids]);
      return {
        ok: false,
        openSessionIds: ["cs_open"],
        retrySessionIds: ["cs_open"],
        completedSessionIds: [],
        processingSessionIds: [],
      };
    },
    applyFailedRollbackRecovery: (rollback, attemptedSecrets) => {
      calls.push(["recovery", rollback, attemptedSecrets]);
      return "payment";
    },
    clearCartSessionStorage: () => calls.push(["clearStorage"]),
    setClientSecrets: (update) =>
      calls.push(["secrets", update(originalSecrets)]),
    setCurrentPaymentIndex: (value) => calls.push(["index", value]),
    clearCompletedCheckoutSessions() {},
    setStep: (value) => calls.push(["step", value]),
    router: { replace: (url) => calls.push(["replace", url]) },
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const back = new Function(
    ...names,
    `${compile(cartPageFunction("handleReturnToShippingFromPayment"))}; return handleReturnToShippingFromPayment;`,
  )(...names.map((name) => scope[name]));
  await back();
  assert.deepEqual(
    calls.filter(([kind]) => kind === "rolling"),
    [
      ["rolling", true],
      ["rolling", false],
    ],
  );
  assert.deepEqual(
    calls.find(([kind]) => kind === "rollback"),
    ["rollback", ["cs_expired", "cs_open"]],
  );
  assert.deepEqual(
    calls.find(([kind]) => kind === "recovery")?.[2],
    originalSecrets,
  );
  assert.match(
    calls.filter(([kind]) => kind === "error").at(-1)[1],
    /still open/i,
  );
  assert.equal(
    calls.some(([kind]) => kind === "clearStorage"),
    false,
  );
  assert.equal(
    calls.some(([kind]) => kind === "step"),
    false,
  );
  assert.equal(
    calls.some(([kind]) => kind === "replace"),
    false,
  );
});

test("cleanup completion preserves every previously completed session on the receipt", async () => {
  const calls = [];
  const scope = {
    heldCheckout: {
      sellerIds: ["seller"],
      sessionIds: ["cs_retry"],
      cleanupOnly: true,
    },
    cancellingHeldCheckout: false,
    completedSessionIds: new Set(["cs_paid"]),
    setCancellingHeldCheckout: (value) => calls.push(["cancelling", value]),
    setError() {},
    rollbackCheckoutSessions: async () => ({
      ok: false,
      openSessionIds: [],
      retrySessionIds: [],
      completedSessionIds: ["cs_new"],
      processingSessionIds: [],
    }),
    setCompletedSessionIds: (value) => calls.push(["completed", [...value]]),
    replaceWithCompletedCheckout: (ids) => calls.push(["receipt", ids]),
    setHeldCheckout: (value) => calls.push(["held", value]),
    load: async () => calls.push(["load"]),
    notifyCartUpdated: () => calls.push(["notify"]),
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const cancel = new Function(
    ...names,
    `${compile(cartPageFunction("cancelHeldCheckout"))}; return cancelHeldCheckout;`,
  )(...names.map((name) => scope[name]));
  await cancel();
  assert.deepEqual(
    calls.find(([kind]) => kind === "receipt"),
    ["receipt", ["cs_paid", "cs_new"]],
  );
  assert.equal(
    calls.some(([kind]) => kind === "load"),
    false,
  );
  assert.deepEqual(
    calls.filter(([kind]) => kind === "cancelling"),
    [
      ["cancelling", true],
      ["cancelling", false],
    ],
  );
});

test("a Cancel race keeps complete-but-unpaid checkout processing and non-cancellable", async () => {
  const calls = [];
  const heldCheckout = {
    sellerIds: ["seller"],
    sessionIds: ["cs_processing"],
  };
  const scope = {
    heldCheckout,
    cancellingHeldCheckout: false,
    completedSessionIds: new Set(),
    setCancellingHeldCheckout: (value) => calls.push(["cancelling", value]),
    setError: (value) => calls.push(["error", value]),
    rollbackCheckoutSessions: async () => ({
      ok: false,
      openSessionIds: [],
      retrySessionIds: [],
      completedSessionIds: [],
      processingSessionIds: ["cs_processing"],
    }),
    setCompletedSessionIds: (value) => calls.push(["completed", [...value]]),
    replaceWithCompletedCheckout: (ids) => calls.push(["receipt", ids]),
    setHeldCheckout: (value) => calls.push(["held", value]),
    load: async () => calls.push(["load"]),
    notifyCartUpdated: () => calls.push(["notify"]),
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const cancel = new Function(
    ...names,
    `${compile(cartPageFunction("cancelHeldCheckout"))}; return cancelHeldCheckout;`,
  )(...names.map((name) => scope[name]));
  await cancel();
  assert.deepEqual(
    calls.find(([kind]) => kind === "held"),
    ["held", { ...heldCheckout, cleanupOnly: true, processing: ["cs_processing"] }],
  );
  assert.match(
    calls.filter(([kind]) => kind === "error").at(-1)[1],
    /still processing/i,
  );
  assert.equal(
    calls.some(([kind]) => ["receipt", "load", "notify"].includes(kind)),
    false,
  );
});

test("changing a held line releases the hold before the server judges the change", async () => {
  const calls = [];
  const scope = {
    needsSignIn: false,
    heldCheckout: { sellerIds: ["seller"], sessionIds: ["cs_1"] },
    completedSessionIds: new Set(),
    setError() {},
    setPendingQuantities() {},
    setHeldCheckout: (value) => calls.push(["setHeld", value]),
    rollbackCheckoutSessions: async (ids) => {
      calls.push(["rollback", ids]);
      return {
        ok: true,
        openSessionIds: [],
        retrySessionIds: [],
        completedSessionIds: [],
        processingSessionIds: [],
      };
    },
    replaceWithCompletedCheckout() {},
    fetch: async (url) => {
      calls.push(["update", url]);
      return { ok: true, json: async () => ({ ok: true }) };
    },
    load: async () => {},
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
    setCurrentPaymentIndex() {},
    clearCompletedCheckoutSessions() {},
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const setQuantity = new Function(
    ...names,
    `${compile(cartPageFunction("setQuantity"))}; return setQuantity;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await setQuantity("line", 0), true);
  assert.deepEqual(calls[0], ["rollback", ["cs_1"]]);
  assert.deepEqual(calls[1], ["setHeld", null]);
  assert.deepEqual(calls[2], ["update", "/api/cart/update"]);
});

test("a quantity-change race cannot mutate a cart while payment is processing", async () => {
  const calls = [];
  const heldCheckout = {
    sellerIds: ["seller"],
    sessionIds: ["cs_processing"],
  };
  const scope = {
    needsSignIn: false,
    heldCheckout,
    completedSessionIds: new Set(),
    setError: (value) => calls.push(["error", value]),
    setPendingQuantities() {},
    setHeldCheckout: (value) => calls.push(["held", value]),
    rollbackCheckoutSessions: async () => ({
      ok: false,
      openSessionIds: [],
      retrySessionIds: [],
      completedSessionIds: [],
      processingSessionIds: ["cs_processing"],
    }),
    replaceWithCompletedCheckout() {},
    fetch: async (url) => {
      calls.push(["update", url]);
      return { ok: true, json: async () => ({ ok: true }) };
    },
    load() {},
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
    setCurrentPaymentIndex() {},
    clearCompletedCheckoutSessions() {},
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const setQuantity = new Function(
    ...names,
    `${compile(cartPageFunction("setQuantity"))}; return setQuantity;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await setQuantity("line", 2), false);
  assert.deepEqual(
    calls.find(([kind]) => kind === "held"),
    ["held", { ...heldCheckout, cleanupOnly: true, processing: ["cs_processing"] }],
  );
  assert.equal(
    calls.some(([kind]) => kind === "update"),
    false,
  );
  assert.match(
    calls.filter(([kind]) => kind === "error").at(-1)[1],
    /still processing/i,
  );
});

test("a finished checkout replaces the payment step, so Back can leave the receipt", async () => {
  const navigation = [];
  const scope = {
    setResumingCheckout() {},
    setError() {},
    setNeedsSignIn() {},
    clearCartSessionStorage() {},
    setShippingAddress() {},
    setClientSecrets() {},
    setCurrentPaymentIndex() {},
    clearCartGiftNotes() {},
    setCompletedSessionIds() {},
    setStep() {},
    setHeldCheckout() {},
    clearCompletedCheckoutSessions() {},
    heldCheckout: { sessionIds: ["cs_done"], sellerIds: ["seller"] },
    replaceWithCompletedCheckout: (ids) => navigation.push(["receipt", ids]),
    router: {
      push: (url) => navigation.push(["push", url]),
      replace: (url) => navigation.push(["replace", url]),
    },
    fetch: async () => ({
      status: 200,
      ok: true,
      json: async () => ({
        shippingAddress: null,
        clientSecrets: [],
        completedSessionIds: ["cs_done"],
        processingSessions: [],
      }),
    }),
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const resume = new Function(
    ...names,
    `${compile(cartPageFunction("resumeOpenCartCheckout"))}; return resumeOpenCartCheckout;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await resume(new AbortController().signal), "resumed");
  assert.deepEqual(navigation, [["receipt", ["cs_done"]]]);
});

test("accepting new prices ends a checkout built on the old ones, before the update", async () => {
  const calls = [];
  const scope = {
    items: [
      {
        id: "line",
        quantity: 1,
        priceChanged: true,
        variantUnavailable: false,
      },
    ],
    heldCheckout: { sellerIds: ["seller"], sessionIds: ["cs_1"] },
    completedSessionIds: new Set(),
    setError() {},
    setHeldCheckout: (value) => calls.push(["setHeld", value]),
    rollbackCheckoutSessions: async (ids) => {
      calls.push(["rollback", ids]);
      return {
        ok: true,
        openSessionIds: [],
        retrySessionIds: [],
        completedSessionIds: [],
        processingSessionIds: [],
      };
    },
    replaceWithCompletedCheckout() {},
    fetch: async (url) => {
      calls.push(["update", url]);
      return { ok: true, json: async () => ({ ok: true }) };
    },
    load: async () => {},
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
    setCurrentPaymentIndex() {},
    clearCompletedCheckoutSessions() {},
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const refresh = new Function(
    ...names,
    `${compile(cartPageFunction("refreshChangedPrices"))}; return refreshChangedPrices;`,
  )(...names.map((name) => scope[name]));
  await refresh();
  assert.deepEqual(calls[0], ["rollback", ["cs_1"]]);
  assert.deepEqual(calls[2], ["update", "/api/cart/update"]);
});

test("a price-refresh race cannot mutate a cart while payment is processing", async () => {
  const calls = [];
  const heldCheckout = {
    sellerIds: ["seller"],
    sessionIds: ["cs_processing"],
  };
  const scope = {
    items: [
      {
        id: "line",
        quantity: 1,
        priceChanged: true,
        variantUnavailable: false,
      },
    ],
    heldCheckout,
    completedSessionIds: new Set(),
    setError: (value) => calls.push(["error", value]),
    setHeldCheckout: (value) => calls.push(["held", value]),
    rollbackCheckoutSessions: async () => ({
      ok: false,
      openSessionIds: [],
      retrySessionIds: [],
      completedSessionIds: [],
      processingSessionIds: ["cs_processing"],
    }),
    replaceWithCompletedCheckout() {},
    fetch: async (url) => {
      calls.push(["update", url]);
      return { ok: true, json: async () => ({ ok: true }) };
    },
    load() {},
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
    setCurrentPaymentIndex() {},
    clearCompletedCheckoutSessions() {},
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const refresh = new Function(
    ...names,
    `${compile(cartPageFunction("refreshChangedPrices"))}; return refreshChangedPrices;`,
  )(...names.map((name) => scope[name]));
  await refresh();
  assert.deepEqual(
    calls.find(([kind]) => kind === "held"),
    ["held", { ...heldCheckout, cleanupOnly: true, processing: ["cs_processing"] }],
  );
  assert.equal(
    calls.some(([kind]) => kind === "update"),
    false,
  );
  assert.match(
    calls.filter(([kind]) => kind === "error").at(-1)[1],
    /still processing/i,
  );
});

test("a failed hold release keeps the hold visible and does not mutate the cart", async () => {
  const calls = [];
  const scope = {
    needsSignIn: false,
    heldCheckout: { sellerIds: ["seller"], sessionIds: ["cs_1"] },
    setError: (message) => calls.push(["error", message]),
    setPendingQuantities() {},
    setHeldCheckout: (value) => calls.push(["setHeld", value]),
    rollbackCheckoutSessions: async (ids) => {
      calls.push(["rollback", ids]);
      return {
        ok: false,
        openSessionIds: ids,
        retrySessionIds: ids,
        completedSessionIds: [],
        processingSessionIds: [],
      };
    },
    fetch: async (url) => {
      calls.push(["update", url]);
      return { ok: true, json: async () => ({ ok: true }) };
    },
    load: async () => {},
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
    setCurrentPaymentIndex() {},
    clearCompletedCheckoutSessions() {},
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const setQuantity = new Function(
    ...names,
    `${compile(cartPageFunction("setQuantity"))}; return setQuantity;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await setQuantity("line", 2), false);
  assert.deepEqual(calls[1], ["rollback", ["cs_1"]]);
  assert.match(calls[2][1], /checkout may still be open/i);
  assert.equal(
    calls.some(([kind]) => kind === "update"),
    false,
  );
  assert.equal(
    calls.some(([kind]) => kind === "setHeld"),
    false,
  );
});

test("a payment finished during a status check makes that check's answer stale", async () => {
  const calls = [];
  const scope = {
    setResumingCheckout() {},
    setError() {},
    setNeedsSignIn() {},
    setShippingAddress() {},
    setClientSecrets: (value) => calls.push(["secrets", value]),
    setCurrentPaymentIndex: (value) => calls.push(["index", value]),
    setCompletedSessionIds: (value) => calls.push(["completed", [...value]]),
    clearCompletedCheckoutSessions() {},
    setStep: (value) => calls.push(["step", value]),
    setHeldCheckout: (value) => calls.push(["held", value]),
    replaceWithCompletedCheckout: (value) => calls.push(["receipt", value]),
    router: { replace: (url) => calls.push(["replace", url]) },
    resumeGenerationRef: { current: 0 },
  };
  scope.fetch = async () => {
    // Session 2 completes in the page while the request is out.
    scope.resumeGenerationRef.current += 1;
    return {
      status: 200,
      ok: true,
      json: async () => ({
        clientSecrets: [
          { sellerId: "s2", sellerName: "Two", secret: "cs_2_secret_x", sessionId: "cs_2" },
          { sellerId: "s3", sellerName: "Three", secret: "cs_3_secret_x", sessionId: "cs_3" },
        ],
        completedSessionIds: ["cs_1"],
        processingSessions: [],
        shippingAddress: { name: "A" },
      }),
    };
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const resume = new Function(
    ...names,
    `${compile(cartPageFunction("resumeOpenCartCheckout"))}; return resumeOpenCartCheckout;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await resume(new AbortController().signal), "aborted");
  assert.deepEqual(calls, []);
});

test("accepting updated prices runs once at a time and reloads after a partial failure", async () => {
  const calls = [];
  let releaseFirst;
  const firstUpdate = new Promise((resolve) => { releaseFirst = resolve; });
  let updates = 0;
  const scope = {
    items: [
      { id: "a", quantity: 1, priceChanged: true, variantUnavailable: false },
      { id: "b", quantity: 1, priceChanged: true, variantUnavailable: false },
    ],
    heldCheckout: null,
    completedSessionIds: new Set(),
    setError: (value) => calls.push(["error", value]),
    setHeldCheckout() {},
    rollbackCheckoutSessions: async () => ({ ok: true, openSessionIds: [], retrySessionIds: [], completedSessionIds: [], processingSessionIds: [] }),
    replaceWithCompletedCheckout() {},
    fetch: async () => {
      updates += 1;
      if (updates === 1) {
        await firstUpdate;
        return { ok: true, json: async () => ({ ok: true }) };
      }
      return { ok: false, json: async () => ({ error: "That item's price changed again." }) };
    },
    // Like the real load, a reload clears any shown error first.
    load: async () => { calls.push(["load"]); calls.push(["error", null]); },
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
    setCurrentPaymentIndex() {},
    clearCompletedCheckoutSessions() {},
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const refresh = new Function(
    ...names,
    `${compile(cartPageFunction("refreshChangedPrices"))}; return refreshChangedPrices;`,
  )(...names.map((name) => scope[name]));
  const first = refresh();
  await refresh();
  releaseFirst();
  await first;
  assert.equal(updates, 2, "a second click while accepting does not start another pass");
  assert.deepEqual(calls.filter(([kind]) => kind !== "error"), [["load"]], "line a was accepted, so the cart reloads");
  const errors = calls.filter(([kind]) => kind === "error").map(([, value]) => value);
  assert.equal(errors.at(-1), "That item's price changed again.", "the refusal survives the reload");
  assert.equal(scope.acceptingPricesRef.current, false);
});

const active = {
  sellerId: "seller", sellerName: "Shop", sellerUserId: "maker",
  sessionId: "cs_open", clientSecret: "cs_open_secret_x", status: "open", paymentStatus: "unpaid",
};
const sibling = {
  ...active, sellerId: "second", sellerUserId: "other", sessionId: "cs_paid",
  clientSecret: "cs_paid_secret_x", status: "complete", paymentStatus: "paid",
};
const reservation = { stripeSessionId: "cs_paid", checkoutGroupId: "group" };

test("a completed seller removed from the cart stays on the same checkout", async () => {
  const subject = resumeRoute({ sessionConfigs: [active, { ...sibling, removed: true }], reservations: [reservation] });
  const result = await (await subject.get()).json();
  assert.deepEqual(result.completedSessionIds, ["cs_paid"]);
  assert.equal(result.clientSecrets[0].sessionId, "cs_open");
  assert.ok(subject.state.retrieveOptions?.timeout <= 5000);
});

test("a missing or inconsistent completed payment cannot silently drop out of a payable group", async () => {
  for (const change of [{ unavailable: true }, { group: "another" }, { metadata: { buyerId: "another" } },
    { metadata: { cartId: "another" } }, { status: "open", paymentStatus: "unpaid" }]) {
    const subject = resumeRoute({ sessionConfigs: [active, { ...sibling, removed: true, ...change }], reservations: [reservation] });
    const response = await subject.get();
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /cs_open|cs_paid|secret/);
  }
});

test("a ready lock must match its Stripe form and purchase before checkout resumes", async () => {
  for (const sessionOverrides of [{ id: "cs_wrong" }, { client_secret: null }, { client_secret: "cs_1_secret_changed" },
    { ui_mode: "hosted" }, { mode: "subscription" }]) {
    const response = await resumeRoute({ sessionOverrides }).get();
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /cs_1|secret/);
  }
  for (const change of [{ group: "different" }, { metadata: { checkoutPayloadHash: "b".repeat(32) } },
    { metadata: { sellerId: "wrong" } }, { lockState: "preparing" }]) {
    const response = await resumeRoute({ sessionConfigs: [active, { ...sibling, ...change }] }).get();
    assert.equal(response.status, 503);
  }
});

test("a block hides a payable form without hiding a finished purchase", async () => {
  const subject = resumeRoute({ sessionConfigs: [active, sibling], blocked: ["maker", "other"] });
  const result = await (await subject.get()).json();
  assert.deepEqual(result.completedSessionIds, ["cs_paid"]);
  assert.deepEqual(result.clientSecrets, []);
});

test("a processing cart cannot cancel even indirectly through quantity or price changes", async () => {
  for (const name of ["setQuantity", "refreshChangedPrices", "cancelHeldCheckout"]) {
    const scope = withCheckoutRefs({
      heldCheckout: { sessionIds: ["cs_open", "cs_wait"], processing: ["cs_wait"] },
      items: [{ priceChanged: true }], needsSignIn: false, cancellingHeldCheckout: false,
      setPendingQuantities() {}, setCancellingHeldCheckout() {}, setError() {},
    });
    let calls = 0;
    scope.rollbackCheckoutSessions = async () => { calls++; throw new Error("unexpected rollback"); };
    const run = new Function(...Object.keys(scope), compile(cartPageFunction(name)) + "; return " + name)(...Object.values(scope));
    await run("line", 2);
    assert.equal(calls, 0, name);
  }
});

test("status checks keep the original processing hold across missing or unrelated replies", async () => {
  for (const change of [{}, { completedSessionIds: ["cs_other"] },
    { processingSessions: [{ sellerId: "seller", sessionId: "cs_other" }] },
    { clientSecrets: [openEntry] }, { completedSessionIds: ["cs_wait"] }]) {
    const calls = [];
    const scope = withCheckoutRefs({
      heldCheckout: { sessionIds: ["cs_wait"], processing: ["cs_wait"] },
      setResumingCheckout() {}, setError: value => { if (value) calls.push(value); },
      replaceWithCompletedCheckout: ids => calls.push(ids),
      fetch: async () => ({ status: 200, ok: true, json: async () => ({
        clientSecrets: [], processingSessions: [], completedSessionIds: [], ...change,
      }) }),
    });
    const resume = new Function(...Object.keys(scope),
      compile(cartPageFunction("resumeOpenCartCheckout")) + "; return resumeOpenCartCheckout")(...Object.values(scope));
    const result = await resume(new AbortController().signal);
    if (change.completedSessionIds?.includes("cs_wait")) {
      assert.equal(result, "resumed");
      assert.deepEqual(calls, [["cs_wait"]]);
    } else {
      assert.equal(result, "failed");
      assert.match(calls[0], /earlier payment/);
    }
  }
});

test("rollback requires the buyer's exact unpaid session and confirmed expiry before restoring stock", async () => {
  const open = { status: "open", payment_status: "unpaid", metadata: { buyerId: "buyer", checkoutReservationId: "reservation" } };
  for (const change of [{ id: "cs_other" }, { mode: "setup" }, { ui_mode: "hosted" },
    { payment_status: null }, { metadata: { buyerId: "other" } }]) {
    const subject = rollbackRoute({ cs_one: { ...open, ...change } });
    assert.equal((await (await subject.post()).json()).ok, false);
    assert.deepEqual(subject.state, { expired: [], restored: [] });
  }
  for (const expiry of [{ id: "cs_other" }, { status: "open" }, { payment_status: "paid" }]) {
    const subject = rollbackRoute({ cs_one: open }, expiry);
    const reply = await (await subject.post()).json();
    assert.equal(reply.results[0].reason, expiry.payment_status === "paid" ? "already_paid" : "expire_failed");
    assert.deepEqual(subject.state, { expired: ["cs_one"], restored: [] });
  }
  const subject = rollbackRoute({ cs_one: open, cs_two: { ...open, status: "expired" } });
  const restored = await (await subject.post()).json();
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.results.map(row => row.sessionId), ["cs_one", "cs_two"]);
  assert.deepEqual(subject.state.expired, ["cs_one"]);
  assert.deepEqual([...subject.state.restored].sort(), ["cs_one", "cs_two"]);
});

test("rollback resolves a lost expiry response from fresh provider state", async () => {
  const open = { status: "open", payment_status: "unpaid", metadata: { buyerId: "buyer", checkoutReservationId: "reservation" } };
  for (const [after, reason, restored] of [
    [{ ...open, status: "expired" }, null, true],
    [{ ...open, payment_status: "paid" }, "already_paid", false],
    [open, "expire_failed", false],
  ]) {
    const subject = rollbackRoute({ cs_one: open }, { throw: true, after });
    const reply = await (await subject.post()).json();
    assert.equal(reply.results[0].reason ?? null, reason);
    assert.deepEqual(subject.state.restored, restored ? ["cs_one"] : []);
    assert.deepEqual(subject.state.expired, ["cs_one"]);
  }
});

test("rollback rejects secret-shaped handles before touching the provider", async () => {
  const subject = rollbackRoute({ cs_1_secret_private: {} });
  const response = await subject.post();
  assert.equal(response.status, 400);
  assert.doesNotMatch(await response.text(), /cs_1_secret_private/);
  assert.deepEqual(subject.state, { expired: [], restored: [] });
});

test("a failed status check retires an old form and keeps earlier payments for retry", async () => {
  for (const missing of [true, false]) {
    const held = [];
    const secrets = [];
    const scope = withCheckoutRefs({
      completedSessionIds: new Set(["cs_paid"]), setResumingCheckout() {}, setError() {},
      setClientSecrets: entries => secrets.push(entries), setCurrentPaymentIndex() {},
      setHeldCheckout: entry => held.push(entry), setStep() {}, router: { replace() {} },
      fetch: async () => ({ ok: missing, status: missing ? 200 : 503, json: async () => ({
        completedSessionIds: [], processingSessions: [], clientSecrets: [openEntry],
      }) }),
    });
    const resume = new Function(...Object.keys(scope),
      compile(cartPageFunction("resumeOpenCartCheckout")) + "; return resumeOpenCartCheckout")(...Object.values(scope));
    assert.equal(await resume(new AbortController().signal), "failed");
    assert.deepEqual(secrets, [[]]);
    assert.deepEqual(held, [{ sellerIds: [], sessionIds: [], unverified: true }]);
    assert.deepEqual([...scope.completedSessionIds], ["cs_paid"]);
  }
});

// Mount the payment-link effect or retry the held checkout against the actual
// resume handler, with the same fake session reads and identity used above.
const paidHistory = {
  sellerId: "prior", sellerUserId: "other", sellerName: "Prior",
  sessionId: "cs_prior", paymentStatus: "paid", status: "complete", removed: true,
};
const ordinary = {
  sellerId: "seller", sellerUserId: "maker", sellerName: "Shop", sessionId: "cs_open",
  paymentStatus: "unpaid", status: "open", clientSecret: "cs_open_secret_x",
  metadata: { quotedToName: "Test", quotedToLine1: "1 Test", quotedToCity: "Test",
    quotedToState: "TX", quotedToPostalCode: "00000" },
};
const heldOpen = { sellerIds: ["seller"], sessionIds: ["cs_open"] };

async function recoverCart({ held = null, completed = [], visible = [], sessions = [paidHistory],
  history = [paidHistory], failed = false, mount = false, returnToCart = false, legacy = false } = {}) {
  const subject = resumeRoute({
    sessionConfigs: sessions, retrieveFails: failed,
    reservations: history.map(item => ({ stripeSessionId: item.sessionId, checkoutGroupId: "group" })),
  });
  const data = new Map();
  const storage = { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
  cartStorage.saveCartGifts("clerk", { seller: { giftNote: "For you", giftWrapping: false } }, storage);
  const state = { held, paths: [], forms: [] };
  const scope = withCheckoutRefs({
    heldCheckout: held, completedSessionIds: new Set(completed),
    setResumingCheckout() {}, setCurrentPaymentIndex() {}, setShippingAddress() {},
    setCompletedSessionIds: value => state.done = [...value], setStep: value => state.step = value,
    setHeldCheckout: value => state.held = value, setClientSecrets: value => state.forms = value,
    clearCompletedCheckoutSessions() {}, setError: value => state.error = value,
    clearCartSessionStorage: options => cartStorage.clearCartSessionStorage({ ...options, storage }),
    clearCartGiftNotes: () => cartStorage.clearCartGiftNotes(storage),
    setReceipt: value => state.receipt = value.path, router: { replace: path => state.paths.push(path) },
    fetch: async (url, options) => {
      assert.equal(url, "/api/cart/checkout/resume");
      const reply = await subject.get("", options.headers);
      if (!legacy || !reply.ok) return reply;
      // Model the four fields returned by the previous resume endpoint.
      const { clientSecrets, completedSessionIds, processingSessions, shippingAddress } = await reply.json();
      return Response.json({ clientSecrets, completedSessionIds, processingSessions, shippingAddress });
    },
  });
  scope.viewerId = "clerk";
  const helpers = ["resumeOpenCartCheckout", "replaceWithCompletedCheckout"]
    .map(name => compile(cartPageFunction(name))).join("\n");
  const resume = new Function(...Object.keys(scope), helpers + "\nreturn resumeOpenCartCheckout;")(...Object.values(scope));
  if (mount) {
    const effect = readFileSync("src/app/cart/page.tsx", "utf8").split("// Mount-time URL restoration")[1]
      .split("React.useEffect(() => {")[1].split("return () => controller.abort();")[0];
    let response;
    new Function("resumeOpenCartCheckout", "searchParams", "clearCartSessionStorage", effect)(
      (...args) => response = resume(...args), new URLSearchParams("step=payment"), scope.clearCartSessionStorage);
    state.result = await response;
  } else {
    state.result = await resume(new AbortController().signal, visible, returnToCart);
  }
  state.note = cartStorage.restoreCartGifts("clerk", storage).seller?.giftNote;
  return state;
}

test("receipt binding: the bare payment link offers history without claiming payment or clearing a note", async () => {
  for (const removed of [true, false]) {
    const result = await recoverCart({ mount: true, sessions: [{ ...paidHistory, removed }] });
    assert.equal(result.note, "For you");
    assert.equal(result.receipt, undefined);
    assert.deepEqual(result.paths, ["/cart"]);
    assert.equal(result.held.unverified, true);
    assert.equal(result.held.recentReceipt, "/checkout/success?session_id=cs_prior&session_ids=cs_prior");
    assert.deepEqual(result.held.sessionIds, []);
  }
});

test("receipt binding: failed checks retain matching evidence without reviving cancellation", async () => {
  const failure = await recoverCart({ held: heldOpen, failed: true });
  assert.equal(failure.result, "failed");
  const wrong = await recoverCart({ held: failure.held });
  assert.equal(wrong.note, "For you");
  assert.equal(wrong.receipt, undefined);
  assert.deepEqual(wrong.held.sessionIds, []);
  const exact = { ...ordinary, status: "complete", paymentStatus: "paid", removed: true };
  const right = await recoverCart({ held: wrong.held, sessions: [exact], history: [exact] });
  assert.equal(right.note, undefined);
  assert.equal(right.receipt, "/checkout/success?session_id=cs_open&session_ids=cs_open");
});

test("receipt binding: a verified expired attempt returns to review despite older history", async () => {
  const expired = { ...ordinary, status: "expired" };
  const result = await recoverCart({ held: heldOpen, sessions: [expired, paidHistory] });
  assert.equal(result.result, "absent");
  assert.deepEqual(result.paths, ["/cart"]);
  assert.equal(result.held, null);
  assert.equal(result.note, "For you");
  assert.equal(result.receipt, undefined);
  const wrong = await recoverCart({ held: heldOpen, sessions: [{ ...expired, sessionId: "cs_other" }, paidHistory] });
  assert.equal(wrong.held.unverified, true);
  assert.equal(wrong.note, "For you");
});

test("receipt binding: a paid sibling does not settle a missing second form", async () => {
  const known = { completed: ["cs_prior"], visible: [ordinary] };
  const hidden = await recoverCart(known);
  assert.equal(hidden.note, "For you");
  assert.equal(hidden.receipt, undefined);
  const done = await recoverCart({ ...known, sessions: [{ ...ordinary, status: "expired" }, paidHistory] });
  assert.equal(done.receipt, "/checkout/success?session_id=cs_prior&session_ids=cs_prior");
  const active = await recoverCart({ mount: true, sessions: [ordinary, paidHistory] });
  assert.equal(active.step, "payment");
  assert.deepEqual(active.done, ["cs_prior"]);
  assert.deepEqual(active.forms.map(entry => entry.sessionId), ["cs_open"]);
  assert.equal(active.note, "For you");
});

test("receipt binding: history can point to a missing sibling for verification but cannot clear it", async () => {
  const known = { completed: ["cs_prior"], visible: [ordinary] };
  const missing = await recoverCart(known);
  assert.equal(missing.held.unverified, true);
  assert.equal(missing.held.canReturnToCart, undefined);
  assert.equal(missing.held.shopStatus, "/checkout/success?session_id=cs_open&session_ids=cs_prior");
  const retry = await recoverCart({ completed: known.completed, held: missing.held, returnToCart: true });
  assert.equal(retry.held.shopStatus, missing.held.shopStatus);
  assert.equal(retry.receipt, undefined);
  assert.deepEqual(retry.forms, []);
  assert.equal(retry.note, "For you");
  for (const input of [
    { visible: [ordinary] },
    { ...known, legacy: true },
    { ...known, completed: ["cs_different"] },
    { ...known, visible: [ordinary, { ...ordinary, sessionId: "cs_third" }] },
    { ...known, visible: [{ ...ordinary, sessionId: "cs_open_secret_x" }] },
    { ...known, held: { ...missing.held, recentProcessing: true } },
  ]) {
    const result = await recoverCart(input);
    assert.equal(result.held?.shopStatus, undefined);
    assert.equal(result.receipt, undefined);
    assert.equal(result.note, "For you");
  }
});

test("receipt binding: no history does not fabricate success and contradictory expiry is invalid", async () => {
  const empty = await recoverCart({ mount: true, sessions: [], history: [] });
  assert.equal(empty.result, "absent");
  assert.equal(empty.note, "For you");
  for (const checkoutSource of [true, false, "yes"]) {
    assert.equal(cartResumeGroup({ clientSecrets: [], completedSessionIds: ["cs_done"],
      processingSessions: [], checkoutSource }), null);
  }
  for (const expiredSessionIds of [null, [1], ["bad"], ["cs_1", "cs_1"], ["cs_1_secret_abc"], ["cs_done"]]) {
    assert.equal(cartResumeGroup({ clientSecrets: [], completedSessionIds: ["cs_done"],
      processingSessions: [], expiredSessionIds }), null);
  }
});

test("receipt binding: unbound processing history must not become its own proof on retry", async () => {
  const pending = { ...paidHistory, paymentStatus: "unpaid" };
  const initial = await recoverCart({ mount: true, sessions: [pending] });
  assert.deepEqual(initial.held.processing, ["cs_prior"]);
  const missing = await recoverCart({ held: initial.held, sessions: [], history: [] });
  assert.equal(missing.result, "failed");
  assert.deepEqual(missing.held.processing, ["cs_prior"]);
  const paid = await recoverCart({ held: missing.held });
  assert.equal(paid.receipt, undefined);
  assert.equal(paid.note, "For you");
  const current = await recoverCart({ held: { sellerIds: ["prior"], sessionIds: ["cs_prior"] }, sessions: [pending] });
  assert.deepEqual(current.held.processing, ["cs_prior"]);
  const known = await recoverCart({ held: current.held });
  assert.equal(known.receipt, "/checkout/success?session_id=cs_prior&session_ids=cs_prior");
});

test("receipt binding: a processing transition cannot drop another unpaid shop", async () => {
  const pending = { ...paidHistory, paymentStatus: "unpaid" };
  const previous = { sellerIds: ["prior", "seller"], sessionIds: ["cs_prior", "cs_open"] };
  const first = await recoverCart({ held: previous, sessions: [pending] });
  assert.deepEqual(first.held.processing, ["cs_prior"]);
  const unknown = await recoverCart({ held: first.held });
  assert.equal(unknown.receipt, undefined);
  assert.equal(unknown.note, "For you");
  const expired = { ...ordinary, status: "expired" };
  const done = await recoverCart({ held: unknown.held, sessions: [paidHistory, expired] });
  assert.equal(done.receipt, "/checkout/success?session_id=cs_prior&session_ids=cs_prior");
});

test("only an explicit return after rechecking the same historical receipt restores the cart", async () => {
  const { held } = await recoverCart({ mount: true });
  assert.equal(held.canReturnToCart, true);
  const check = await recoverCart({ held });
  assert.equal(check.held.unverified, true);
  const result = await recoverCart({ held, returnToCart: true });
  assert.equal(result.held, null);
  assert.equal(result.receipt, undefined);
  assert.equal(result.note, "For you");
  assert.deepEqual(result.forms, []);
  assert.deepEqual(result.paths, ["/cart"]);
  const active = await recoverCart({ held, returnToCart: true, sessions: [{ ...paidHistory, removed: false }] });
  assert.equal(active.held.unverified, true);
  assert.ok(!active.held.canReturnToCart);
  const newer = { ...paidHistory, sessionId: "cs_newreceipt" };
  const changed = await recoverCart({ held, returnToCart: true, sessions: [newer], history: [newer] });
  assert.equal(changed.held.unverified, true);
  assert.match(changed.held.recentReceipt, /cs_newreceipt/);
  const outage = await recoverCart({ held, returnToCart: true, failed: true });
  assert.equal(outage.held.unverified, true);
  assert.equal(outage.note, "For you");
});

test("a recent receipt cannot dismiss a known missing form or a processing payment", async () => {
  for (const previous of [heldOpen, { ...heldOpen, processing: ["cs_open"] }]) {
    const result = await recoverCart({ held: previous, returnToCart: true });
    if (previous.processing) assert.deepEqual(result.held.processing, previous.processing);
    else assert.equal(result.held.unverified, true);
    assert.ok(!result.held.canReturnToCart);
    assert.equal(result.receipt, undefined);
  }
  const { held } = await recoverCart({ mount: true });
  const pending = { ...paidHistory, paymentStatus: "unpaid" };
  const processing = await recoverCart({ held, returnToCart: true, sessions: [pending], history: [pending] });
  assert.equal(processing.held.recentProcessing, true);
  assert.ok(!processing.held.canReturnToCart);
  assert.equal(processing.note, "For you");
});

test("returning to the cart never opens another tab’s new payment form", async () => {
  const { held } = await recoverCart({ mount: true });
  const found = await recoverCart({ held, returnToCart: true, sessions: [ordinary], history: [] });
  assert.equal(found.step, "review");
  assert.deepEqual(found.held.sessionIds, ["cs_open"]);
  assert.deepEqual(found.forms, []);
  assert.equal(found.note, "For you");
  assert.equal(found.receipt, undefined);
});

test("completed history has no active form and requires payment evidence", () => {
  const base = { clientSecrets: [], completedSessionIds: ["cs_paid"], processingSessions: [], checkoutSource: "history" };
  for (const extra of [{ checkoutSource: "true" }, { checkoutSource: false }, { completedSessionIds: [] },
    { clientSecrets: [openEntry] }]) {
    assert.equal(cartResumeGroup({ ...base, ...extra }), null);
  }
  assert.equal(cartResumeGroup(base).checkoutSource, "history");
});

test("a previous resume handler cannot bind an unknown processing payment on status retry", async () => {
  const pending = { ...paidHistory, sessionId: "cs_later", paymentStatus: "unpaid" };
  const paid = { ...pending, paymentStatus: "paid" };
  const earlier = await recoverCart({ mount: true });
  assert.equal(earlier.held.canReturnToCart, true);
  for (const start of [{ mount: true }, { held: earlier.held, returnToCart: true }]) {
    const wait = await recoverCart({ ...start, legacy: true, sessions: [pending], history: [pending] });
    for (const legacy of [true, false]) {
      const retry = await recoverCart({ held: wait.held, legacy, sessions: [paid], history: [paid] });
      assert.equal(retry.receipt, undefined);
      assert.equal(retry.note, "For you");
      assert.equal(retry.held.unverified, true);
      assert.ok(!retry.held.canReturnToCart);
      assert.deepEqual(retry.forms, []);
    }
  }
});

test("an active lock or a known form still binds processing across a handler change", async () => {
  const pending = { ...ordinary, status: "complete" };
  const paid = { ...pending, paymentStatus: "paid", removed: true };
  for (const start of [{ mount: true }, { held: heldOpen, legacy: true }]) {
    const wait = await recoverCart({ ...start, sessions: [pending], history: [] });
    const retry = await recoverCart({ held: wait.held, sessions: [paid], history: [paid] });
    assert.equal(retry.receipt, "/checkout/success?session_id=cs_open&session_ids=cs_open");
    assert.equal(retry.note, undefined);
  }
});

test("checkout source must match the verified forms and payments", () => {
  const base = { completedSessionIds: [], clientSecrets: [], checkoutSource: "active",
    processingSessions: [{ sellerId: "shop", sessionId: "cs_wait" }] };
  for (const extra of [{ checkoutSource: "open" }, { checkoutSource: true }, { checkoutSource: false },
    { processingSessions: [] }, { checkoutSource: "history", clientSecrets: [openEntry] },
    { checkoutSource: null }]) {
    assert.equal(cartResumeGroup({ ...base, ...extra }), null);
  }
  assert.equal(cartResumeGroup(base).checkoutSource, "active");
  assert.equal(cartResumeGroup({ ...base, checkoutSource: "history" }).checkoutSource, "history");
});

test("a verified matching lock can resolve an earlier handler's ambiguous processing result", async () => {
  const pending = { ...ordinary, status: "complete" };
  const paid = { ...pending, paymentStatus: "paid" };
  const earlier = await recoverCart({ mount: true, legacy: true, sessions: [pending], history: [] });
  assert.equal(earlier.held.unverified, true);
  const live = await recoverCart({ held: earlier.held, sessions: [pending], history: [] });
  const after = await recoverCart({ held: live.held, sessions: [{ ...paid, removed: true }], history: [paid] });
  const direct = await recoverCart({ held: earlier.held, sessions: [paid], history: [] });
  for (const result of [after, direct]) {
    assert.equal(result.receipt, "/checkout/success?session_id=cs_open&session_ids=cs_open");
    assert.equal(result.note, undefined);
  }
});

test("a new checkout or another shop cannot settle the old ambiguous payment", async () => {
  const pending = { ...ordinary, status: "complete" };
  const earlier = await recoverCart({ mount: true, legacy: true, sessions: [pending], history: [] });
  const other = { ...pending, sessionId: "cs_other" };
  for (const paymentStatus of ["paid", "unpaid"]) {
    const result = await recoverCart({ held: earlier.held, sessions: [{ ...other, paymentStatus }], history: [] });
    assert.equal(result.receipt, undefined);
    assert.equal(result.note, "For you");
    assert.deepEqual(result.forms, []);
    assert.ok(result.held.unverified);
  }
});
