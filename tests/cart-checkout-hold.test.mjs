import { checkoutFormHash } from "../src/lib/checkoutForm.ts";
import { checkoutSellers, compile, delivery, resumeRoute } from "./helpers/cart-resume-route.mjs";
import { z as rollbackZod } from "zod";
import { validCheckoutDestination } from "../src/lib/checkoutAddress.ts";
import { isPickupRateObjectId } from "../src/lib/shippingQuoteState.ts";
import { checkoutSignal, checkoutViewerHeaders, checkoutAccountConflict } from "../src/lib/checkoutRequest.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { mapWithConcurrency } from "../src/lib/concurrency.ts";
import * as repairPolicy from "../src/lib/checkoutStockReservationRepairState.ts";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";
import { cartQuantityLimit, heldCheckoutFromResume, remainingCheckoutHold, separatePaymentStatus } from "../src/lib/cartCheckoutHold.ts";

// The cart page's checkout functions also read the route-lifetime and
// status-check refs; give each extracted function current defaults.
function withCheckoutRefs(scope) {
  scope.checkoutSignal ??= checkoutSignal;
  scope.checkoutViewerHeaders ??= checkoutViewerHeaders;
  scope.viewerId ??= "clerk";
  scope.validCheckoutDestination ??= validCheckoutDestination;
  scope.isPickupRateObjectId ??= isPickupRateObjectId;
  scope.clientSecretMatchesSession ??= repairPolicy.clientSecretMatchesSession;
  scope.isCheckoutFormReply ??= repairPolicy.isCheckoutFormReply;
  scope.isCheckoutSessionId ??= repairPolicy.isCheckoutSessionId;
  scope.checkoutRollbackOutcomes ??= repairPolicy.checkoutRollbackOutcomes;
  scope.remainingCheckoutHold ??= remainingCheckoutHold;
  scope.heldActionRef ??= { current: null };
  scope.missingReplyRef ??= { current: null };
  scope.paidBanner ??= false;
  scope.step ??= "review";
  scope.enteredAtPayment ??= false;
  scope.heldCheckout ??= null;
  scope.completedSessionIds ??= new Set();
  scope.retireRollbackGifts ??= () => {};
  scope.retirePaidGifts ??= () => {};
  scope.setResumeIssue ??= () => {};
  scope.accountSignal ??= new AbortController().signal;
  scope.receiptMayBePartialRef ??= { current: false };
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

test("a checkout holding stock still lets a buyer go from three to two without guessing extra stock", () => {
  for (const available of [0, 1, 2]) {
    const limit = cartQuantityLimit(3, available, true);
    assert.equal(limit, 3);
    assert.equal(Math.min(3 - 1, limit), 2);
  }
  assert.equal(cartQuantityLimit(3, 1, false), 1);
  assert.equal(cartQuantityLimit(3, 4, true), 4);
  assert.equal(cartQuantityLimit(1, 105, false), 99);
});

test("a cart hold never offers partial cancellation from inconsistent session handles", () => {
  for (const extra of [
    { processingSessions: [null] },
    { processingSessions: [{ sellerId: "other", sessionId: "cs_2_secret_fixture" }] },
    { processingSessions: {} },
    { processingSessions: [{ sellerId: "other", sessionId: "cs_1" }] },
    { clientSecrets: [openEntry, { sellerId: "other", sessionId: "" }] },
    { clientSecrets: [openEntry, { sellerId: "", sessionId: "cs_2" }] },
    { verificationRequired: true },
  ]) {
    assert.equal(heldCheckoutFromResume({ clientSecrets: [openEntry], ...extra }), null);
  }
});

test("separate checkouts cannot authorize partial or contradictory cleanup", () => {
  const one = { sellerId: "one", sessionId: "cs_one", processing: false };
  const two = { sellerId: "two", sessionId: "cs_two", processing: false };
  const payload = {
    clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
    verificationRequired: true, separateCheckouts: [one, two],
  };
  for (const invalid of [
    { clientSecrets: [one] }, { completedSessionIds: ["cs_paid"] }, { processingSessions: [one] },
    { shippingAddress: delivery }, { verificationRequired: false }, { separateCheckouts: [one] },
    { processingSessions: undefined }, { completedSessionIds: undefined },
    { separateCheckouts: [one, { ...two, processing: undefined }] },
    { separateCheckouts: [one, { ...two, processing: "false" }] },
    { separateCheckouts: [one, { ...two, sellerId: "one" }] },
    { separateCheckouts: [one, { ...two, sessionId: "cs_one" }] },
  ]) assert.equal(heldCheckoutFromResume({ ...payload, ...invalid }), null);
});

test("separate status is opt-in, buyer-bound and never publishes a form, delivery or combined receipt", async () => {
  const shops = checkoutSellers(2);
  Object.assign(shops[0], { status: "complete", paymentStatus: "paid" });
  shops[1].metadata.checkoutGroupId = "other";
  const api = resumeRoute({ sessionConfigs: shops });
  const headers = { "X-Checkout-Separate": "1" };
  const data = await (await api.get("", headers)).json();
  assert.deepEqual(data, {
    verificationRequired: true, clientSecrets: [], shippingAddress: null, completedSessionIds: [], processingSessions: [],
    separateStatus: [
      { sellerId: "seller1", sessionId: "cs_1", status: "open" },
      { sellerId: "seller0", sessionId: "cs_0", status: "paid" },
    ],
  });
  assert.deepEqual(api.state.retrieved.sort(), ["cs_0", "cs_1"]);
  for (const res of [await api.get("?open=1", headers), await api.get()]) {
    const normal = await res.json();
    assert.equal(normal.separateStatus, undefined);
    assert.equal(normal.paymentSeen, true);
    assert.deepEqual(normal.completedSessionIds, []);
  }
  shops[0].metadata.buyerId = "someone-else";
  assert.equal((await api.get("", headers)).status, 503);
});

test("a separate recheck cannot swap, omit, reopen or silently cancel a processing payment", () => {
  const held = {
    multipleCheckouts: true, cleanupOnly: true, sellerIds: ["one", "two"], sessionIds: ["cs_one", "cs_two"],
    processingSessionIds: ["cs_one"], pickupBySession: new Map([["cs_two", true]]),
  };
  const paid = { sellerId: "one", sessionId: "cs_one", status: "paid" };
  const open = { sellerId: "two", sessionId: "cs_two", status: "open" };
  const data = {
    verificationRequired: true, clientSecrets: [], completedSessionIds: [], processingSessions: [],
    shippingAddress: null, separateStatus: [paid, open],
  };
  for (const rows of [null, [null], [paid], [open], [paid, open, paid], [paid, { ...open, status: "unknown" }],
    [paid, { ...open, sellerId: "one" }], [paid, { ...open, sessionId: "cs_new" }],
    [{ ...paid, status: "open" }, { ...open, status: "paid" }]]) {
    assert.equal(separatePaymentStatus(held, { ...data, separateStatus: rows }), null);
  }
  assert.equal(separatePaymentStatus(held, { ...data, completedSessionIds: ["cs_extra"] }), null);
  const next = separatePaymentStatus({ ...held, cancellationPending: true }, data);
  assert.deepEqual(next.paid, ["one"]);
  assert.deepEqual(next.remaining.sessionIds, ["cs_two"]);
  assert.equal(next.remaining.pickupBySession.get("cs_two"), true);
  assert.ok(next.remaining.cleanupOnly && next.remaining.cancellationPending);
});

test("an open session is a hold; a finished one is not", () => {
  assert.deepEqual(
    heldCheckoutFromResume({
      clientSecrets: [openEntry],
      completedSessionIds: [],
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
      processingSessionIds: ["cs_processing"],
    },
  );
  assert.equal(heldCheckoutFromResume({ error: "nope" }), null);
  assert.equal(heldCheckoutFromResume(null), null);
  const cartPage = readFileSync("src/app/cart/page.tsx", "utf8");
  assert.match(cartPage, /heldCheckout\.processingSessionIds \|\| heldCheckout\.multipleCheckouts \? \(/);
  assert.match(cartPage, /!heldCheckout\.processingSessionIds && \(/);
  assert.match(
    cartPage,
    /Checkout cleanup needs another try before you can change this cart/,
  );
  assert.match(cartPage, /disabled=\{heldCheckout !== null\}/);
  assert.match(cartPage, /Cancel this checkout before changing gift options\./);
  assert.match(
    cartPage,
    /Gift options can't be changed while payment is processing\. Check payment status first\./,
  );
  const giftNote = readFileSync("src/components/GiftNoteSection.tsx", "utf8");
  assert.equal(giftNote.match(/disabled=\{disabled\}/g)?.length, 3);
});

test("an open payment that expires during the last cart check cannot be returned", async () => {
  let clock = 1_800_000_000_000;
  const f = resumeRoute({
    now: () => clock,
    metadataOverrides: delivery,
    sessionOverrides: { expires_at: clock / 1000 + 1 },
    destinationCheck: async () => { clock += 1000; return true; },
  });
  const response = await f.get();
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /secret|cs_1/);
});

test("cart resume cannot return a session tagged as both cart and Buy Now", async () => {
  const f = resumeRoute({ metadataOverrides: { ...delivery, listingId: "listing" } });
  const reply = await f.get();
  assert.equal(reply.status, 503);
  assert.doesNotMatch(await reply.text(), /secret|cs_1/);
});

test("cart recovery requires the published reservation even for a completed or expired form", async () => {
  for (const [status, paymentStatus] of [["open", "unpaid"], ["complete", "paid"], ["expired", "unpaid"]]) {
    for (const [reservationId, code] of [["reservation", 200], ["different", 503], [false, 503]]) {
      const f = resumeRoute({ sessionConfigs: [{
        sellerId: "seller", sellerName: "Shop", sellerUserId: "maker",
        sessionId: "cs_1", clientSecret: "cs_1_secret_x", status, paymentStatus, reservationId,
      }] });
      const reply = await f.get();
      assert.equal(reply.status, code);
      if (code !== 200) assert.doesNotMatch(await reply.text(), /cs_1|secret|different/);
    }
  }
});

function rollbackRoute(sessions) {
  const path = "src/app/api/cart/checkout/rollback/route.ts";
  const state = { expired: [], restored: [] };
  const stub = () =>
    new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    "@/lib/checkoutRequest": { checkoutAccountConflict },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@sentry/nextjs": { captureException() {} },
    zod: { z: rollbackZod },
    "@/lib/concurrency": { mapWithConcurrency },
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
            retrieve: async (id) => ({
              id, mode: "payment", livemode: false, ...sessions[id],
              metadata: { ...sessions[id].metadata, checkoutReservationId: "reserved" },
            }),
            expire: async (id) => state.expired.push(id),
          },
        },
      },
    },
    "@/lib/checkoutStockReservationRepairState": repairPolicy,
    "@/lib/checkoutStockRestore": {
      restoreBuyerExpiredCheckoutStockOnce: async ({ sessionId }) =>
        state.restored.push(sessionId),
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

test("the lost-reply hint compares the verified group without choosing a payment or changing banner reads", async () => {
  const f = resumeRoute({ metadataOverrides: delivery });
  const normal = await (await f.get()).json();
  assert.equal(normal.checkoutGroupMatches, undefined);
  for (const [hint, matches] of [[f.group, true], ["another-group", false]]) {
    const headers = { "X-Checkout-Group": hint };
    const { checkoutGroupMatches, ...rest } = await (await f.get("", headers)).json();
    assert.equal(checkoutGroupMatches, matches);
    assert.deepEqual(rest, normal);
    assert.doesNotMatch(JSON.stringify(rest), /checkoutGroupId|another-group/);
    const banner = await (await f.get("?open=1", headers)).json();
    assert.equal(banner.checkoutGroupMatches, undefined);
  }
});

test("cart reload keeps the cancellation handle but withholds changed order terms", async () => {
  const expires_at = Math.floor(Date.now() / 1000) + 1800;
  const metadata = {
    ...delivery, buyerId: "buyer", cartId: "cart", sellerId: "seller", sellerStripeAccountId: "acct_active",
    checkoutLockKey: "lock:seller", checkoutPayloadHash: "A".repeat(32), checkoutReservationId: "reservation",
    checkoutGroupId: resumeRoute().group, selectedRateObjectId: "ground", cartUnitCount: "3",
  };
  const formHash = checkoutFormHash(metadata, expires_at, "usd");
  const config = { sellerId: "seller", sellerName: "Maker", sellerUserId: "maker", sessionId: "cs_1",
    clientSecret: "cs_1_secret_x", status: "open", paymentStatus: "unpaid", reservationId: "reservation", formHash };
  for (const raw of ["0", "03", "1.5", "9007199254740992", ""]) {
    const fields = { ...metadata, cartUnitCount: raw };
    const f = resumeRoute({
      sessionConfigs: [{ ...config, formHash: checkoutFormHash(fields, expires_at, "usd") }],
      sessionOverrides: { metadata: fields, currency: "usd", expires_at },
    });
    const body = await (await f.get()).json();
    assert.equal(body.holdOnly, true);
    assert.deepEqual(body.clientSecrets, [{ sellerId: "seller", sessionId: config.sessionId }]);
  }
  const legacy = resumeRoute({ sessionConfigs: [{ ...config, formHash: undefined }],
    sessionOverrides: { metadata, currency: "usd", expires_at } });
  const original = (await (await legacy.get()).json()).clientSecrets[0];
  assert.equal(original.secret, config.clientSecret);
  assert.equal(original.unitCount, undefined);
  for (const [changed, valid] of [
    [{}, true], [{ expires_at: expires_at + 1 }, false],
    [{ metadata: { ...metadata, cartUnitCount: "2" } }, false],
    [{ metadata: { ...metadata, quotedToLine1: "Other" } }, false],
    [{ metadata: { ...metadata, selectedRateObjectId: "pickup" } }, false],
  ]) {
    const f = resumeRoute({ sessionConfigs: [config], sessionOverrides: { metadata, currency: "usd", expires_at, ...changed } });
    const response = await f.get();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.clientSecrets[0].sessionId, config.sessionId);
    assert.equal(body.clientSecrets[0].secret, valid ? config.clientSecret : undefined);
    assert.equal(body.clientSecrets[0].unitCount, valid ? 3 : undefined);
    assert.doesNotMatch(await (await f.get("?open=1")).text(), /unitCount/);
    if (!valid) {
      assert.equal(body.holdOnly, true);
      assert.equal(body.shippingAddress, null);
    }
  }
});

test("cart hold discovery returns only handles, never a payment secret or delivery details", async () => {
  const subject = resumeRoute({ metadataOverrides: delivery });
  const hold = await (await subject.get("?open=1")).json();
  assert.deepEqual(hold, {
    clientSecrets: [{ sellerId: "seller", sessionId: "cs_1" }],
    completedSessionIds: [], processingSessions: [], shippingAddress: null,
  });
  const full = await (await subject.get()).json();
  assert.equal(full.clientSecrets[0].secret, "cs_1_secret_x");
  assert.equal(full.shippingAddress.line2, "Unit 3");
  const paid = resumeRoute({ metadataOverrides: delivery, sessionOverrides: { status: "complete", payment_status: "paid" } });
  assert.deepEqual(await (await paid.get("?open=1")).json(), {
    verificationRequired: true, paidCheckout: true,
    clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
  });
});

test("cart resume requires matching provider and lock evidence before returning payment or shipping data", async () => {
  for (const sessionOverrides of [
    { id: "cs_other" }, { mode: "setup" }, { ui_mode: "hosted" }, { livemode: undefined },
    { client_secret: null }, { client_secret: "cs_1_secret_other" }, { client_secret: "cs_other_secret_x" },
    { status: "complete", payment_status: "unknown" }, { status: "open", payment_status: "paid" },
    { status: "complete", payment_status: "paid", id: "cs_other" },
  ]) {
    const subject = resumeRoute({ sessionOverrides, metadataOverrides: delivery });
    const res = await subject.get();
    assert.equal(res.status, 503, JSON.stringify(sessionOverrides));
    assert.doesNotMatch(await res.text(), /secret|Sample|cs_|5550100/);
    assert.equal(heldCheckoutFromResume(await (await subject.get("?open=1")).json()), null);
  }
  for (const invalid of [{ checkoutPayloadHash: "B".repeat(32) }, { checkoutPayloadHash: undefined },
    { checkoutGroupId: "" }, { buyerId: "other" }, { sellerId: "other" }, { cartId: "other" },
    { checkoutLockKey: "other" }]) {
    const subject = resumeRoute({ metadataOverrides: { ...delivery, ...invalid } });
    assert.equal((await subject.get()).status, 503);
    assert.equal(subject.state.completedLookups, 0);
  }
});

for (const [status, paymentStatus] of [["expired", "unpaid"], ["complete", "paid"]]) {
  test(`cart resume skips ${status} locks before selecting the active payment group`, async () => {
    const subject = resumeRoute({ sessionConfigs: [
      { sellerId: "old", sellerName: "Old", sellerUserId: "old-owner", sessionId: "cs_old",
        clientSecret: "cs_old_secret_x", status, paymentStatus,
        metadata: { checkoutGroupId: "6f1d6a5e-6d7b-4c58-9d55-2f1e7f6f0a22" } },
      { sellerId: "new", sellerName: "New", sellerUserId: "new-owner", sessionId: "cs_new",
        clientSecret: "cs_new_secret_x", status: "open", paymentStatus: "unpaid" },
    ] });
    assert.deepEqual(heldCheckoutFromResume(await (await subject.get("?open=1")).json()), {
      sellerIds: ["new"], sessionIds: ["cs_new"], ...(paymentStatus === "paid" ? { paymentSeen: true } : {}),
    });
    const result = await (await subject.get()).json();
    assert.deepEqual(result.completedSessionIds, []);
    assert.equal(result.clientSecrets[0].sessionId, "cs_new");
  });
}

test("cart resume checks the completed database session and preserves paid orders after a block", async () => {
  const checkoutGroupId = "6f1d6a5e-6d7b-4c58-9d55-2f1e7f6f0a11";
  const past = { id: "cs_past", mode: "payment", ui_mode: "embedded", livemode: false,
    status: "complete", payment_status: "paid", metadata: {
      ...delivery, buyerId: "buyer", cartId: "cart", sellerId: "seller", checkoutGroupId,
    } };
  for (const [override, accepted] of [[{}, true], [{ id: "cs_wrong" }, false],
    [{ mode: "setup" }, false], [{ status: "expired" }, false], [{ livemode: undefined }, false]]) {
    const subject = resumeRoute({ sessionConfigs: [], completedRows: [{ stripeSessionId: past.id, checkoutGroupId }],
      pastSession: { ...past, ...override } });
    const response = await subject.get();
    const body = await response.json();
    if (!accepted) {
      assert.equal(response.status, 503);
      assert.doesNotMatch(JSON.stringify(body), /cs_|secret|Sample/);
    } else {
      assert.equal(response.status, 200);
      assert.deepEqual(body.completedSessionIds, [past.id]);
      assert.equal(body.shippingAddress, null);
    }
  }
  const blocked = resumeRoute({ blocked: true, sessionOverrides: { status: "complete", payment_status: "paid" } });
  assert.deepEqual((await (await blocked.get()).json()).completedSessionIds, ["cs_1"]);
  assert.deepEqual((await (await resumeRoute({ blocked: true }).get()).json()).clientSecrets, []);
});

test("a failed lookup of the only recorded order cannot say checkout is absent", async () => {
  const subject = resumeRoute({ sessionConfigs: [], retrieveFails: true,
    completedRows: [{ stripeSessionId: "cs_prior", checkoutGroupId: "prior" }] });
  const response = await subject.get();
  assert.equal(response.status, 503);
  assert.equal(subject.state.logged, 1);
  assert.doesNotMatch(await response.text(), /cs_prior|timed out/);
});

test("a provider timeout offers verification without an actionable payment handle", async () => {
  const subject = resumeRoute({ retrieveFails: true });
  const response = await subject.get("?open=1");
  assert.equal(response.status, 200);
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
  const response = await subject.get();
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload, {
    holdOnly: true,
    clientSecrets: [
      {
        sellerId: "seller-open",
        sessionId: "cs_open",
      },
    ],
    completedSessionIds: ["cs_paid"],
    completedSellerIds: ["seller-paid"],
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
        processingSessionIds: ["cs_processing"],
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
  if (name === "cancelHeldCheckout") return cartPageFunction("releaseCartHold") + "\n" + found;
  if (name === "setQuantity" || name === "refreshChangedPrices") {
    return ["releaseCartHold", "invalidateCheckout", "updateCartLine"].map(cartPageFunction).join("\n") + "\n" + found;
  }
  return found;
}

test("a stale checkout resume clears its held controls and explains how to restart", async () => {
  const calls = [];
  const scope = {
    refreshCartReview: keep => calls.push(["refresh", keep]),
    setResumingCheckout() {},
    setError: (value) => calls.push(["error", value]),
    setNeedsSignIn() {},
    clearCartSessionStorage() {},
    clearCartGiftNotes() {},
    clearCompletedCheckoutSessions: () => calls.push(["clearCompleted"]),
    setShippingAddress() {},
    setClientSecrets: (value) => calls.push(["secrets", value]),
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
  assert.deepEqual(calls.at(-1), ["refresh", true]);
  assert.deepEqual(
    calls.filter(([kind]) =>
      [
        "setHeld",
        "secrets",
        "clearCompleted",
        "step",
        "replace",
      ].includes(kind),
    ),
    [
      ["setHeld", null],
      ["secrets", []],
      ["clearCompleted"],
      ["step", "review"],
      ["replace", "/cart"],
    ],
  );
  assert.match(
    calls.filter(([kind]) => kind === "error").at(-1)[1],
    /no longer available/i,
  );
});

test("an open checkout without delivery details becomes cleanup-only", async () => {
  const calls = [];
  const scope = {
    setResumingCheckout() {},
    setError: (value) => calls.push(["error", value]),
    setNeedsSignIn() {},
    setShippingAddress() {},
    setClientSecrets: (value) => calls.push(["secrets", value]),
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
            secret: "cs_open_secret_fixture",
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
        pickupBySession: new Map([["cs_open", false]]),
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
        processingSessionIds: ["cs_processing"],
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
  assert.equal(calls.some(([kind]) => ["secrets", "step", "replace"].includes(kind)), false);
});

test("rollback keeps unconfirmed expiry retryable, including responses from older servers", async () => {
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
    ], scope.accountSignal),
    {
      ok: false,
      retrySessionIds: [
        "cs_live",
        "cs_retrieve",
        "cs_restore",
        "cs_terminal",
        "cs_hidden",
        "cs_unknown",
        "cs_missing",
      ],
      completedSessionIds: ["cs_paid"],
      processingSessionIds: ["cs_completed"],
      restoredSessionIds: ["cs_expired"],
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
          ok: true,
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
  assert.deepEqual(await rollback(sessionIds, scope.accountSignal), {
    ok: true,
    restoredSessionIds: sessionIds,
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
          ok: false,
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
  assert.deepEqual(await rollback(sessionIds, scope.accountSignal), {
    ok: false,
    retrySessionIds: [...sessionIds.slice(0, 20), "cs_23", "cs_24"],
    completedSessionIds: ["cs_21"],
    restoredSessionIds: ["cs_20"],
    processingSessionIds: ["cs_22"],
  });
});

function runFailedRollbackRecovery(rollback, attemptedSecrets) {
  const calls = [];
  let completed = new Set();
  const scope = {
    setCompletedSessionIds: (update) => {
      completed = typeof update === "function" ? update(completed) : update;
      calls.push(["completed", [...completed]]);
    },
    setHeldCheckout: (value) => calls.push(["held", value]),
    setClientSecrets: (value) => calls.push(["secrets", value]),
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
      pickup: true,
    },
  ];
  const mixed = runFailedRollbackRecovery(
    {
      ok: false,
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
        cancellationPending: true,
        pickupBySession: new Map([["cs_open", false], ["cs_retry", true]]),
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
      retrySessionIds: ["cs_open", "cs_retry"],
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
        cancellationPending: true,
        pickupBySession: new Map([["cs_open", false], ["cs_retry", true]]),
        processingSessionIds: ["cs_processing"],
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
      retrySessionIds: ["cs_open"],
      completedSessionIds: [],
      processingSessionIds: [],
    },
    secrets.slice(0, 1),
  );
  assert.equal(open.result, "retry");
  assert.deepEqual(
    open.calls.find(([kind]) => kind === "secrets"),
    ["secrets", []],
  );
  assert.deepEqual(
    open.calls.find(([kind]) => kind === "step"),
    ["step", "review"],
  );

  const completed = runFailedRollbackRecovery(
    {
      ok: false,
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

test("a mixed rollback after partial checkout creation requires cancellation before another payment", async () => {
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
    allRatesSelected: true,
    choosingMakers: false,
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
    viewerId: "clerk", giftBySeller: {},
    setError: (value) => calls.push(["error", value]),
    setStep: (value) => calls.push(["step", value]),
    router: { replace: (url) => calls.push(["replace", url]) },
    setCreatingSession() {},
    checkoutAttemptRef: { current: 0 },
    clearCompletedCheckoutSessions: () => calls.push(["clearCompleted"]),
    newCheckoutGroupId: () => "group",
    effectiveCartGiftSelection: () => ({ giftNote: null, giftWrapping: false }),
    fetch: async () => responses.shift(),
    load: async () => {},
    clearCartSessionStorage: () => calls.push(["clearStorage"]),
    setSelectedRates() {},
    setClientSecrets: (value) => calls.push(["secrets", value]),
    rollbackCheckoutSessions: async (ids) => {
      calls.push(["rollback", ids]);
      return {
        ok: false,
        retrySessionIds: ["cs_second"],
        completedSessionIds: [],
        processingSessionIds: [],
      };
    },
    applyFailedRollbackRecovery: (rollback, attemptedSecrets) => {
      calls.push(["recovery", rollback, attemptedSecrets]);
      return "retry";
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
    /cleanup needs another try/i,
  );
});

test("Back from payment removes released sessions and keeps failed cancellation visible", async () => {
  const calls = [];
  const originalSecrets = [
    { sessionId: "cs_expired" },
    { sessionId: "cs_open" },
  ];
  const scope = {
    rollingBackCheckout: false,
    completedSessionIds: new Set(),
    paymentView: 1, paymentViewRef: { current: 1 },
    activePaymentId: "cs_expired", activePaymentIdRef: { current: "cs_expired" }, paymentRollbackRef: { current: null },
    clientSecrets: originalSecrets,
    setError: (value) => calls.push(["error", value]),
    setRollingBackCheckout: (value) => calls.push(["rolling", value]),
    rollbackCheckoutSessions: async (ids) => {
      calls.push(["rollback", ids]);
      return {
        ok: false,
        retrySessionIds: ["cs_open"],
        completedSessionIds: [],
        processingSessionIds: [],
      };
    },
    applyFailedRollbackRecovery: (rollback, attemptedSecrets) => {
      calls.push(["recovery", rollback, attemptedSecrets]);
      return "retry";
    },
    clearCartSessionStorage: () => calls.push(["clearStorage"]),
    setClientSecrets: (update) =>
      calls.push(["secrets", update(originalSecrets)]),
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
    /cleanup needs another try/i,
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
    ["held", { sellerIds: ["seller"], sessionIds: ["cs_processing"], cleanupOnly: true, processingSessionIds: ["cs_processing"] }],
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
    items: [],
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
    load: async () => [],
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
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
    sellerIds: ["seller", "other"],
    sessionIds: ["cs_processing", "cs_paid"],
  };
  const scope = {
    needsSignIn: false,
    heldCheckout,
    completedSessionIds: new Set(),
    markCheckoutSessionCompleted: id => calls.push(["paid", id]),
    setError: (value) => calls.push(["error", value]),
    setPendingQuantities() {},
    setHeldCheckout: (value) => calls.push(["held", value]),
    rollbackCheckoutSessions: async () => ({
      ok: false,
      retrySessionIds: [],
      completedSessionIds: ["cs_paid"],
      processingSessionIds: ["cs_processing"],
    }),
    replaceWithCompletedCheckout() {},
    fetch: async (url) => {
      calls.push(["update", url]);
      return { ok: true, json: async () => ({}) };
    },
    load() {},
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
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
    ["held", { sellerIds: ["seller"], sessionIds: ["cs_processing"], cleanupOnly: true, processingSessionIds: ["cs_processing"] }],
  );
  assert.equal(
    calls.some(([kind]) => kind === "update"),
    false,
  );
  assert.match(
    calls.filter(([kind]) => kind === "error").at(-1)[1],
    /still processing/i,
  );
  assert.deepEqual(calls.filter(([kind]) => kind === "paid"), [["paid", "cs_paid"]]);
});

test("a finished checkout replaces the payment step, so Back can leave the receipt", async () => {
  const navigation = [];
  const scope = {
    heldCheckout: { sellerIds: ["shop"], sessionIds: ["cs_done"] },
    setResumingCheckout() {},
    setError() {},
    setNeedsSignIn() {},
    clearCartSessionStorage() {},
    setShippingAddress() {},
    setClientSecrets() {},
    clearCartGiftNotes() {},
    setCompletedSessionIds() {},
    setStep() {},
    setHeldCheckout() {},
    clearCompletedCheckoutSessions() {},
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
        livePriceCents: 3250,
        livePriceVersion: 3,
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
        retrySessionIds: [],
        completedSessionIds: [],
        processingSessionIds: [],
      };
    },
    replaceWithCompletedCheckout() {},
    fetch: async (url, options) => {
      assert.deepEqual(JSON.parse(options.body), {
        cartItemId: "line", quantity: 1, acceptPrice: { cents: 3250, version: 3 },
      });
      calls.push(["update", url]);
      return { ok: true, json: async () => ({ ok: true }) };
    },
    load: async () => [],
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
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
    sellerIds: ["seller", "other"],
    sessionIds: ["cs_processing", "cs_paid"],
  };
  const scope = {
    items: [
      {
        id: "line",
        quantity: 1,
        livePriceCents: 1900, livePriceVersion: 2, priceChanged: true,
        variantUnavailable: false,
      },
    ],
    heldCheckout,
    completedSessionIds: new Set(),
    markCheckoutSessionCompleted: id => calls.push(["paid", id]),
    setError: (value) => calls.push(["error", value]),
    setHeldCheckout: (value) => calls.push(["held", value]),
    rollbackCheckoutSessions: async () => ({
      ok: false,
      retrySessionIds: [],
      completedSessionIds: ["cs_paid"],
      processingSessionIds: ["cs_processing"],
    }),
    replaceWithCompletedCheckout() {},
    fetch: async (url) => {
      calls.push(["update", url]);
      return { ok: true, json: async () => ({}) };
    },
    load() {},
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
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
    ["held", { sellerIds: ["seller"], sessionIds: ["cs_processing"], cleanupOnly: true, processingSessionIds: ["cs_processing"] }],
  );
  assert.equal(
    calls.some(([kind]) => kind === "update"),
    false,
  );
  assert.match(
    calls.filter(([kind]) => kind === "error").at(-1)[1],
    /still processing/i,
  );
  assert.deepEqual(calls.filter(([kind]) => kind === "paid"), [["paid", "cs_paid"]]);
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
        retrySessionIds: ids,
        completedSessionIds: [],
        processingSessionIds: [],
      };
    },
    fetch: async (url) => {
      calls.push(["update", url]);
      return { ok: true, json: async () => ({}) };
    },
    load: async () => {},
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
    clearCompletedCheckoutSessions() {},
  };
  const names = Object.keys(withCheckoutRefs(scope));
  const setQuantity = new Function(
    ...names,
    `${compile(cartPageFunction("setQuantity"))}; return setQuantity;`,
  )(...names.map((name) => scope[name]));
  assert.equal(await setQuantity("line", 2), false);
  assert.deepEqual(calls[1], ["rollback", ["cs_1"]]);
  assert.match(calls.findLast(([kind]) => kind === "error")[1], /checkout may still be open/i);
  assert.equal(
    calls.some(([kind]) => kind === "update"),
    false,
  );
  assert.equal(
    calls.some(([kind, held]) => kind === "setHeld" && held?.cleanupOnly && held.sessionIds[0] === "cs_1"),
    true,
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
      { id: "a", quantity: 1, livePriceCents: 1900, livePriceVersion: 2, priceChanged: true, variantUnavailable: false },
      { id: "b", quantity: 1, livePriceCents: 1900, livePriceVersion: 2, priceChanged: true, variantUnavailable: false },
    ],
    heldCheckout: null,
    completedSessionIds: new Set(),
    setError: (value) => calls.push(["error", value]),
    setHeldCheckout() {},
    replaceWithCompletedCheckout() {},
    fetch: async () => {
      updates += 1;
      if (updates === 1) {
        await firstUpdate;
        return { ok: true, json: async () => ({ ok: true }) };
      }
      return { ok: false, json: async () => ({ error: "That item's price changed again." }) };
    },
    load: async mode => { calls.push(["load", mode]); return []; },
    notifyCartUpdated() {},
    clearCartSessionStorage() {},
    setSelectedRates() {},
    setClientSecrets() {},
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
  assert.deepEqual(calls.filter(([kind]) => kind !== "error"), [["load", "readOnly"]], "line a was accepted, so the cart reloads");
  const errors = calls.filter(([kind]) => kind === "error").map(([, value]) => value);
  assert.equal(errors.at(-1), "That item's price changed again.", "the refusal survives the reload");
  assert.equal(scope.acceptingPricesRef.current, false);
});

for (const processing of [false, true]) {
  for (const reverse of [false, true]) {
    test(`separate live checkout groups return only combined holds (processing ${processing}, reversed ${reverse})`, async () => {
      const sessionConfigs = checkoutSellers(4);
      sessionConfigs[1].metadata.checkoutGroupId = "second";
      if (processing) sessionConfigs[1].status = "complete";
      Object.assign(sessionConfigs[3], { status: "complete", paymentStatus: "paid" });
      if (reverse) sessionConfigs.reverse();
      const subject = resumeRoute({ sessionConfigs });
      for (const query of ["?open=1", ""]) {
        const res = await subject.get(query);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.verificationRequired, true);
        assert.deepEqual(body.clientSecrets, []);
        assert.deepEqual(body.completedSessionIds, []);
        assert.doesNotMatch(JSON.stringify(body), /secret_|Address |cs_3|5550100|checkoutGroupId/);
        const hold = heldCheckoutFromResume(body);
        assert.deepEqual([...hold.sessionIds].sort(), ["cs_0", "cs_1", "cs_2"]);
        assert.equal(hold.multipleCheckouts, true);
        assert.equal(hold.paymentSeen, true);
        assert.equal(hold.cleanupOnly, true);
        assert.deepEqual(hold.processingSessionIds, processing ? ["cs_1"] : undefined);
      }
      assert.equal(subject.state.completedLookups, 0);
    });
  }
}

test("paid lock discovery preserves another shop's active checkout without consulting history", async () => {
  const sessionConfigs = checkoutSellers(2);
  Object.assign(sessionConfigs[0], { status: "complete", paymentStatus: "paid" });
  const subject = resumeRoute({ sessionConfigs });
  for (const status of ["open", "complete"]) {
    sessionConfigs[1].status = status;
    const banner = await (await subject.get("?open=1")).json();
    assert.equal(banner.paidCheckout, undefined);
    assert.equal(heldCheckoutFromResume(banner).paymentSeen, true);
    assert.deepEqual(heldCheckoutFromResume(banner).sessionIds, ["cs_1"]);
    assert.doesNotMatch(JSON.stringify(banner), /cs_0|secret|Address 0/);
  }
  assert.equal(subject.state.completedLookups, 0);
});

test("a failed third lookup prevents even separate groups from offering cancellation", async () => {
  const sessionConfigs = checkoutSellers(3);
  sessionConfigs[1].metadata.checkoutGroupId = "second";
  sessionConfigs[2].lockState = "preparing";
  const subject = resumeRoute({ sessionConfigs });
  const banner = await (await subject.get("?open=1")).json();
  assert.equal(banner.verificationRequired, true);
  assert.equal(heldCheckoutFromResume(banner), null);
  assert.equal((await subject.get()).status, 503);
});

test("after the other checkout expires, only the remaining group resumes", async () => {
  const sessionConfigs = checkoutSellers(2);
  sessionConfigs[1].metadata.checkoutGroupId = "second";
  const subject = resumeRoute({ sessionConfigs });
  assert.equal((await (await subject.get()).json()).verificationRequired, true);
  sessionConfigs[0].status = "expired";
  const result = await (await subject.get()).json();
  assert.equal(result.shippingAddress.line1, "Address 1");
  assert.deepEqual(result.clientSecrets.map(entry => entry.sessionId), ["cs_1"]);
});

function slowReads() {
  let active = 0, peak = 0;
  const finished = [];
  return {
    async read(id, options) {
      assert.ok(options.timeout <= 5000 && options.timeout > 0);
      assert.equal(options.maxNetworkRetries, 0);
      peak = Math.max(++active, peak);
      // Make the first item finish last in its wave.
      if (id === "cs_0") await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      active--;
      finished.push(id);
    },
    check() {
      assert.ok(peak > 1 && peak <= 4, `unexpected simultaneous reads: ${peak}`);
      assert.notEqual(finished[0], "cs_0");
    },
  };
}

for (const [label, changes] of Object.entries({
  "different street": { quotedToLine1: "2 Sample" },
  "different unit": { quotedToLine2: "Unit 4" },
  "missing recipient": { quotedToName: "" },
  "blank city": { quotedToCity: "  " },
  "different postal code": { quotedToPostalCode: "78702" },
  "unexpected country": { quotedToCountry: "CA" },
  "different phone": { quotedToPhone: "5550101" },
})) {
  test(`cart recovery cannot borrow another shop's address — ${label}`, async () => {
    for (const index of [0, 1, 2]) {
      const sessionConfigs = checkoutSellers(3);
      for (const shop of sessionConfigs) shop.metadata = { ...delivery };
      Object.assign(sessionConfigs[index].metadata, changes);
      const subject = resumeRoute({ sessionConfigs });
      const data = await (await subject.get()).json();
      assert.equal(data.shippingAddress, null);
      assert.equal(data.holdOnly, true);
      assert.doesNotMatch(JSON.stringify(data), /secret_|Sample|555010/);
      assert.deepEqual(data.clientSecrets.map(shop => shop.sessionId), ["cs_0", "cs_1", "cs_2"]);
      const banner = await (await subject.get("?open=1")).json();
      assert.deepEqual(heldCheckoutFromResume(banner).sessionIds, ["cs_0", "cs_1", "cs_2"]);
      assert.doesNotMatch(JSON.stringify(banner), /secret_|Sample|555010/);
    }
  });
}

test("bounded recovery keeps all 50 sellers in cart order with a shared delivery address", async () => {
  const sessionConfigs = checkoutSellers(50);
  for (const shop of sessionConfigs) shop.metadata = { ...delivery };
  sessionConfigs[0].metadata.quotedToCountry = "US";
  const slow = slowReads();
  const subject = resumeRoute({ sessionConfigs, beforeRetrieve: slow.read });
  const res = await subject.get();
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.clientSecrets.map(entry => entry.sessionId), sessionConfigs.map(entry => entry.sessionId));
  assert.equal(data.shippingAddress.line1, delivery.quotedToLine1);
  slow.check();
});

test("a verified receipt with an unreadable sibling retains a partial warning", async () => {
  const subject = resumeRoute({
    sessionConfigs: [],
    completedRows: ["cs_prior", "cs_missing"].map(stripeSessionId => ({ stripeSessionId, checkoutGroupId: "prior" })),
    pastSession: id => {
      if (id === "cs_missing") throw new Error("offline");
      return { id, mode: "payment", ui_mode: "embedded", livemode: false, status: "complete", payment_status: "paid",
        metadata: { cartId: "cart", buyerId: "buyer", checkoutGroupId: "prior" } };
    },
  });
  const result = await (await subject.get()).json();
  assert.deepEqual(result.completedSessionIds, ["cs_prior"]);
  assert.equal(result.receiptMayBePartial, true);
  assert.doesNotMatch(JSON.stringify(result), /cs_missing|offline/);
});

test("bounded recovery of 20 historical payments preserves receipt order and filters unrelated groups", async () => {
  const slow = slowReads();
  const rows = checkoutSellers(20).map(({ sessionId }) => ({ stripeSessionId: sessionId, checkoutGroupId: "prior" }));
  const subject = resumeRoute({
    sessionConfigs: [], beforeRetrieve: slow.read,
    completedRows: [...rows, rows[0], { stripeSessionId: "cs_other", checkoutGroupId: "other" }],
    pastSession: id => ({ id, mode: "payment", ui_mode: "embedded", livemode: false,
      status: "complete", payment_status: "paid",
      metadata: { cartId: "cart", buyerId: "buyer", checkoutGroupId: "prior" } }),
  });
  const res = await subject.get();
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.receiptMayBePartial, true);
  assert.deepEqual(body.completedSessionIds, rows.map(row => row.stripeSessionId));
  assert.equal(subject.state.retrieved.length, 20);
  slow.check();
});

for (const openOnly of [true, false]) {
  test(`bounded recovery stops new calls on deadline during ${openOnly ? "cart load" : "payment"}`, async () => {
    let clock = 0, locks = 0;
    const subject = resumeRoute({
      sessionConfigs: checkoutSellers(50), now: () => clock,
      beforeLock: () => { locks++; },
      beforeRetrieve: async () => {
        await new Promise(resolve => setImmediate(resolve));
        clock = openOnly ? 6000 : 25000;
        throw new Error("Delayed provider response");
      },
    });
    const res = await subject.get(openOnly ? "?open=1" : "");
    assert.equal(res.status, openOnly ? 200 : 503);
    assert.ok(locks > 0 && locks <= 4);
    assert.ok(subject.state.retrieved.length > 0 && subject.state.retrieved.length <= 4);
    assert.equal(subject.state.completedLookups, 0);
    assert.doesNotMatch(await res.text(), /cs_|Address 0|Delayed provider response/);
  });
}

test("bounded recovery rechecks the time budget between Redis and Stripe", async () => {
  let clock = 0;
  const subject = resumeRoute({ now: () => clock, beforeLock: () => { clock = 25000; } });
  assert.equal((await subject.get()).status, 503);
  assert.deepEqual(subject.state.retrieved, []);
});

test("bounded recovery refuses to infer absence when a lock read fails", async () => {
  const subject = resumeRoute({ sessionConfigs: checkoutSellers(3), beforeLock: key => {
    if (key === "lock:seller1") throw new Error("Redis unavailable");
  } });
  const response = await subject.get();
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /cs_|Address 0|Redis/);
  assert.equal(subject.state.completedLookups, 0);
});

for (const query of ["", "?open=1"]) {
  test(`bounded recovery limits a fast provider outage to a single wave and one warning (${query || "payment"})`, async () => {
    const subject = resumeRoute({ sessionConfigs: checkoutSellers(50), retrieveFails: true });
    const res = await subject.get(query);
    assert.equal(res.status, query ? 200 : 503);
    assert.ok(subject.state.retrieved.length > 0 && subject.state.retrieved.length <= 4);
    assert.equal(subject.state.logged, 1);
    assert.equal(subject.state.completedLookups, 0);
    assert.doesNotMatch(await res.text(), /cs_|Address 0|secret_|Stripe timed out/);
  });
}

test("bounded recovery keeps verified sellers usable when history exceeds the remaining budget", async () => {
  const group = "6f1d6a5e-6d7b-4c58-9d55-2f1e7f6f0a11";
  let clock = 0;
  const subject = resumeRoute({
    now: () => clock, sessionConfigs: checkoutSellers(1),
    completedRows: Array.from({ length: 20 }, (_, i) => ({ stripeSessionId: `cs_past${i}`, checkoutGroupId: group })),
    beforeRetrieve: (id, options) => {
      if (id === "cs_0") { clock = 23750; return; }
      assert.equal(options.timeout, 250);
      clock = 24000;
      throw new Error("Timeout");
    },
  });
  const res = await subject.get();
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.deepEqual(payload.clientSecrets.map(entry => entry.sessionId), ["cs_0"]);
  assert.deepEqual(payload.completedSessionIds, []);
  assert.deepEqual(subject.state.retrieved, ["cs_0", "cs_past0"]);
});

test("bounded recovery treats a checkout still preparing as uncertain on the payment page", async () => {
  for (const lockState of ["preparing", "invalid"]) {
    const subject = resumeRoute({ sessionConfigs: [{ ...checkoutSellers(1)[0], lockState }] });
    const response = await subject.get();
    assert.equal(response.status, 503);
    assert.deepEqual(subject.state.retrieved, []);
    assert.equal(subject.state.completedLookups, 0);
  }
});

async function bannerActions(payload) {
  const calls = [];
  const scope = {
    checkoutSignal, checkoutViewerHeaders, viewerId: "clerk", fetch: async () => Response.json(payload), heldCheckoutFromResume, checkoutAttemptRef: { current: 0 },
    routeActiveRef: { current: true }, accountSignal: new AbortController().signal,
    setResumeIssue: issue => calls.push(issue), setCheckingHeldCheckout: value => calls.push(value),
    setHeldCheckout: () => calls.push("unexpected hold"),
  };
  const find = new Function(...Object.keys(scope),
    `${compile(cartPageFunction("findHeldCheckout"))}; return findHeldCheckout;`)(...Object.values(scope));
  await find(new AbortController().signal);
  return calls;
}

test("older or malformed discovery history never identifies a receipt or a cancellable hold", async () => {
  for (const completedSessionIds of [null, "cs_paid", ["cs_paid"], ["cs_1_secret_x"], ["cs_1", "cs_1"]]) {
    for (const clientSecrets of [[], [openEntry]]) {
      assert.deepEqual(await bannerActions({ completedSessionIds, clientSecrets }), ["retry", false]);
    }
  }
});

for (const paid of [false, true]) {
  test("an uncertain last shop needs a payment check, paid sibling=" + paid, async () => {
    for (const failure of ["provider", "preparing", "identity", "invalid", "expired clock"]) {
      const shops = checkoutSellers(2).slice(paid ? 0 : 1);
      if (paid) Object.assign(shops[0], { status: "complete", paymentStatus: "paid" });
      const last = shops.at(-1);
      if (failure === "identity") last.metadata.buyerId = "another";
      if (failure === "preparing") last.lockState = "preparing";
      if (failure === "invalid") last.paymentStatus = "unknown";
      const subject = resumeRoute({
        sessionConfigs: shops,
        sessionOverrides: failure === "expired clock" ? { expires_at: 1 } : {},
        beforeRetrieve: id => {
          if (failure === "provider" && id === last.sessionId) throw Error("Timeout");
        },
      });
      const payload = await (await subject.get("?open=1")).json();
      assert.deepEqual(await bannerActions(payload), [paid ? "incomplete-paid" : "retry", false], failure);
      assert.deepEqual(payload, {
        verificationRequired: true, ...(paid ? { paymentSeen: true } : {}),
        clientSecrets: [], completedSessionIds: [], processingSessions: [], shippingAddress: null,
      });
      assert.equal(subject.state.completedLookups, 0);
      assert.equal((await subject.get()).status, 503);
    }
  });
}

test("a payment recheck retries the unknown shop and only offers its verified form", async () => {
  const shops = checkoutSellers(2);
  Object.assign(shops[0], { status: "complete", paymentStatus: "paid" });
  let unavailable = true;
  const subject = resumeRoute({ sessionConfigs: shops, beforeRetrieve: id => {
    if (unavailable && id === shops[1].sessionId) throw Error("Timeout");
  } });
  assert.deepEqual(await bannerActions(await (await subject.get("?open=1")).json()), ["incomplete-paid", false]);
  const issues = [], forms = [], payments = [];
  const scope = withCheckoutRefs({
    paidBanner: true,
    fetch: () => issues.length === 1 ? new Response(null, { status: 429 }) : subject.get(),
    setError() {}, setResumingCheckout() {}, setHeldCheckout() {},
    setShippingAddress() {}, setStep() {}, router: { replace() {} },
    setResumeIssue: value => issues.push(value),
    setClientSecrets: value => forms.push(...value.map(form => form.sessionId)),
    setCompletedSessionIds: value => payments.push(...value),
  });
  const resume = new Function(...Object.keys(scope),
    `${compile(cartPageFunction("resumeOpenCartCheckout"))}; return resumeOpenCartCheckout;`)(...Object.values(scope));
  const check = () => resume(new AbortController().signal);
  assert.equal(await check(), "failed");
  assert.deepEqual(issues, ["incomplete-paid"]);
  assert.equal(await check(), "failed");
  assert.deepEqual(issues, ["incomplete-paid", "limited-paid"]);
  assert.deepEqual(forms, []);
  assert.deepEqual(payments, []);
  unavailable = false;
  assert.equal(await check(), "resumed");
  assert.deepEqual(issues, ["incomplete-paid", "limited-paid", null]);
  assert.deepEqual(forms, ["cs_1"]);
  assert.deepEqual(payments, ["cs_0"]);
});

test("absent and expired holds still allow normal cart review", async () => {
  for (const subject of [
    resumeRoute({ sessionConfigs: [], unheldSellers: ["seller"] }),
    resumeRoute({ beforeLock: () => { throw Error("Unavailable"); } }),
    resumeRoute({ sessionOverrides: { status: "expired" } }),
  ]) assert.deepEqual(await bannerActions(await (await subject.get("?open=1")).json()), [false]);
});

test("bounded recovery never offers cancellation of only the known part of a checkout", async () => {
  for (const failure of ["lock", "provider", "mismatch", "preparing"]) {
    const sessionConfigs = checkoutSellers(2);
    if (failure === "mismatch") sessionConfigs[1].metadata.buyerId = "another";
    if (failure === "preparing") sessionConfigs[1].lockState = "preparing";
    const subject = resumeRoute({
      sessionConfigs,
      beforeLock: key => {
        if (failure === "lock" && key === "lock:seller1") throw new Error("Lock read failed");
      },
      beforeRetrieve: id => {
        if (failure === "provider" && id === "cs_1") throw new Error("Timeout");
      },
    });
    const response = await subject.get("?open=1");
    const payload = await response.json();
    assert.equal(payload.verificationRequired, true, failure);
    assert.equal(heldCheckoutFromResume(payload), null);
    assert.doesNotMatch(JSON.stringify(payload), /cs_|Address 0|another|Lock read failed/);
    assert.deepEqual(await bannerActions(payload), ["retry", false]);
    assert.equal((await subject.get()).status, 503);
  }
});

for (const reverse of [false, true]) {
  test("separately paid checkouts cannot pick a receipt by cart order, reversed=" + reverse, async () => {
    const shops = checkoutSellers(2);
    for (const shop of shops) {
      shop.status = "complete";
      shop.paymentStatus = "paid";
      shop.metadata.checkoutGroupId = "group-" + shop.sellerId;
    }
    const subject = resumeRoute({ sessionConfigs: reverse ? shops.reverse() : shops });
    const banner = await (await subject.get("?open=1")).json();
    assert.equal(heldCheckoutFromResume(banner), null);
    const result = await subject.get();
    assert.equal(result.status, 409);
    const body = await result.json();
    assert.equal(body.code, "SEPARATE_PAID_CHECKOUTS");
    assert.doesNotMatch(JSON.stringify(body), /cs_|secret|Address|group-/);
    assert.equal(subject.state.completedLookups, 0);
    for (const shop of shops) shop.metadata.checkoutGroupId = "shared";
    const same = await (await subject.get()).json();
    assert.deepEqual(same.completedSessionIds, shops.map(shop => shop.sessionId));
  });
}

test("a payment completed between reading its lock and order history cannot remain payable", async () => {
  const shops = checkoutSellers(2);
  for (const shop of shops) shop.metadata.checkoutGroupId = "group";
  const subject = resumeRoute({ sessionConfigs: shops,
    completedRows: [{ stripeSessionId: "cs_0", checkoutGroupId: "group" }] });
  const result = await subject.get();
  assert.equal(result.status, 503);
  assert.doesNotMatch(await result.text(), /cs_|secret|Address/);
  assert.deepEqual(subject.state.retrieved, ["cs_0", "cs_1"]);
  shops[0].status = "complete";
  shops[0].paymentStatus = "paid";
  const next = await (await subject.get()).json();
  assert.deepEqual(next.completedSessionIds, ["cs_0"]);
  assert.deepEqual(next.clientSecrets.map(row => row.sessionId), ["cs_1"]);
});

test("cart recovery has a buyer-specific read budget even after exhausting creation attempts", async () => {
  const subject = resumeRoute({ allow: key => key === "resume:clerk" });
  assert.equal((await subject.get()).status, 200);
  const denied = resumeRoute({ allow: () => false });
  assert.equal((await denied.get()).status, 429);
  assert.deepEqual(denied.state.retrieved, []);
  assert.equal(denied.state.completedLookups, 0);
  const banner = resumeRoute({ allow: key => key === "clerk" });
  assert.equal((await banner.get("?open=1")).status, 200);
  assert.deepEqual(banner.state.limiters, ["read"]);
});

test("a resumed form with a missing maker cannot be presented as the entire checkout", async () => {
  for (const count of ["1", "2", "invalid"]) {
    const subject = resumeRoute({ metadataOverrides: { ...delivery, cartSellerCount: count } });
    const body = await (await subject.get()).json();
    assert.equal(body.receiptMayBePartial, count === "1" ? undefined : true);
    assert.equal(body.holdOnly, count === "invalid" ? true : undefined);
    assert.deepEqual(body.completedSessionIds, []);
    assert.deepEqual(body.clientSecrets.map(entry => entry.sessionId), ["cs_1"]);
    assert.deepEqual(subject.state.retrieved, ["cs_1"]);
  }
});

test("draft cleanup includes verified history only for an active group, never a banner or unrelated cart", async () => {
  const checkoutGroupId = "6f1d6a5e-6d7b-4c58-9d55-2f1e7f6f0a11";
  for (const cartId of ["cart", "other"]) {
    const subject = resumeRoute({
      sessionConfigs: checkoutSellers(1),
      completedRows: [{ stripeSessionId: "cs_prior", checkoutGroupId }],
      pastSession: { id: "cs_prior", mode: "payment", ui_mode: "embedded", livemode: false,
        status: "complete", payment_status: "paid",
        metadata: { buyerId: "buyer", cartId, checkoutGroupId, sellerId: "prior" } },
    });
    assert.equal((await (await subject.get("?open=1")).json()).completedSellerIds, undefined);
    const body = await (await subject.get()).json();
    assert.deepEqual(body.completedSellerIds, cartId === "cart" ? ["prior"] : undefined);
  }
});

test("verified paid shops count toward the resumed group while unrelated paid attempts do not", async () => {
  for (const otherGroup of [true, false]) {
    const sessionConfigs = checkoutSellers(2);
    sessionConfigs[0].metadata.cartSellerCount = "2";
    Object.assign(sessionConfigs[1], { status: "complete", paymentStatus: "paid" });
    if (otherGroup) sessionConfigs[1].metadata.checkoutGroupId = "elsewhere";
    const subject = resumeRoute({ sessionConfigs });
    const body = await (await subject.get()).json();
    assert.equal(body.receiptMayBePartial, otherGroup ? true : undefined);
    assert.equal(body.paymentSeen, otherGroup ? true : undefined);
    assert.deepEqual(body.completedSessionIds, otherGroup ? [] : ["cs_1"]);
    assert.deepEqual(body.completedSellerIds, otherGroup ? undefined : ["seller1"]);
  }
});

test("only verified evidence from this checkout can flag a missing maker after payment", async () => {
  for (const source of ["paid", "processing", "history", "unrelated"]) {
    const sessionConfigs = checkoutSellers(source === "history" ? 0 : source === "unrelated" ? 2 : 1);
    const other = source === "unrelated";
    if (sessionConfigs.length) {
      const session = sessionConfigs.at(-1);
      session.status = "complete";
      session.paymentStatus = source === "processing" ? "unpaid" : "paid";
      session.metadata.cartSellerCount = "2";
      if (other) session.metadata.checkoutGroupId = "another";
    }
    const subject = resumeRoute({
      sessionConfigs,
      completedRows: source === "history" ? [{ stripeSessionId: "cs_old", checkoutGroupId: "prior" }] : [],
      pastSession: { id: "cs_old", mode: "payment", ui_mode: "embedded", livemode: false,
        status: "complete", payment_status: "paid",
        metadata: { buyerId: "buyer", cartId: "cart", checkoutGroupId: "prior", cartSellerCount: "2" } },
    });
    const result = await (await subject.get()).json();
    assert.equal(result.receiptMayBePartial, other ? undefined : true, source);
    assert.equal(result.completedSessionIds.length, other || source === "processing" ? 0 : 1);
  }
});

test("only complete, consistent payment groups can identify skipped cart drafts", async () => {
  const group = "6f1d6a5e-6d7b-4c58-9d55-2f1e7f6f0a11";
  for (const scenario of ["verified", "different count", "missing maker", "no flag", "legacy", "duplicate",
    "missing seller", "unreadable", "processing", "no remaining cart"]) {
    const metadata = { ...delivery, cartSellerCount: "2", otherMakersInCart: "true" };
    if (scenario === "no flag") delete metadata.otherMakersInCart;
    if (scenario === "legacy") delete metadata.cartSellerCount;
    if (scenario === "missing maker") metadata.cartSellerCount = "3";
    const subject = resumeRoute({
      metadataOverrides: metadata,
      unheldSellers: scenario === "no remaining cart" ? [] : ["skipped", "earlier"],
      completedRows: [{ stripeSessionId: "cs_old", checkoutGroupId: group }],
      pastSession: () => {
        if (scenario === "unreadable") throw Error("offline");
        return { id: "cs_old", mode: "payment", ui_mode: "embedded", livemode: false,
          status: "complete", payment_status: scenario === "processing" ? "unpaid" : "paid",
          metadata: { ...metadata, cartId: "cart", buyerId: "buyer", checkoutGroupId: group,
            cartSellerCount: scenario === "different count" ? "1" : metadata.cartSellerCount,
            sellerId: scenario === "duplicate" ? "seller" : scenario === "missing seller" ? undefined : "earlier" } };
      },
    });
    assert.equal((await (await subject.get("?open=1")).json()).skippedGiftSellerIds, undefined);
    const body = await (await subject.get()).json();
    assert.deepEqual(body.skippedGiftSellerIds, scenario === "verified" ? ["skipped"] : undefined, scenario);
    assert.deepEqual(body.clientSecrets.map(row => row.sessionId), ["cs_1"]);
    assert.deepEqual(subject.state.retrieved, ["cs_1", "cs_1", "cs_old"]);
  }
});

test("another group's paid maker and expired holds never count as skipped drafts", async () => {
  const sessionConfigs = checkoutSellers(3);
  sessionConfigs[0].metadata = { ...delivery, cartSellerCount: "1", otherMakersInCart: "true" };
  Object.assign(sessionConfigs[1], { status: "complete", paymentStatus: "paid", metadata: { checkoutGroupId: "elsewhere" } });
  sessionConfigs[2].status = "expired";
  const subject = resumeRoute({ sessionConfigs, unheldSellers: ["skipped"] });
  const body = await (await subject.get()).json();
  assert.deepEqual(body.skippedGiftSellerIds, ["skipped"]);
  assert.deepEqual(body.completedSessionIds, []);
});

test("a confirmed payment status can preserve drafts without treating the paid shop as skipped", async () => {
  const subject = resumeRoute({
    sessionOverrides: { status: "complete", payment_status: "paid" },
    metadataOverrides: { cartSellerCount: "1", otherMakersInCart: "true" },
    unheldSellers: ["skipped"],
  });
  const body = await (await subject.get()).json();
  assert.deepEqual(body.completedSellerIds, ["seller"]);
  assert.deepEqual(body.skippedGiftSellerIds, ["skipped"]);
  assert.deepEqual(body.clientSecrets, []);
  assert.equal(body.shippingAddress, null);
});

test("an ambiguous expiry never preserves a gift draft as released", () => {
  const next = remainingCheckoutHold({
    sellerIds: ["processing", "duplicate", "duplicate", "unknown", "clear"],
    sessionIds: ["cs_wait", "cs_first", "cs_second", "cs_unknown", "cs_clear"],
  }, {
    restoredSessionIds: ["cs_wait", "cs_first", "cs_second", "cs_unknown", "cs_clear"],
    processingSessionIds: ["cs_wait"], retrySessionIds: ["cs_unknown"],
  });
  assert.deepEqual(next.releasedGiftSellerIds, ["clear"]);
  assert.deepEqual(next.sessionIds, ["cs_wait", "cs_unknown"]);
});

test("cart recovery identifies pickup per payment without returning the rate or expanding the cart banner", async () => {
  const sessionConfigs = checkoutSellers(2);
  for (const [i, shop] of sessionConfigs.entries()) {
    shop.metadata = { ...delivery, selectedRateObjectId: i ? "private-carrier-rate" : "pickup" };
  }
  const subject = resumeRoute({ sessionConfigs });
  const body = await (await subject.get()).json();
  assert.deepEqual(body.clientSecrets.map(entry => entry.pickup), [true, undefined]);
  assert.doesNotMatch(JSON.stringify(body), /private-carrier-rate/);
  assert.doesNotMatch(JSON.stringify(await (await subject.get("?open=1")).json()), /pickup|secret_|Sample|555010/);
});

for (const [field, value] of Object.entries({
  quotedToState: "ZZ", quotedToPostalCode: "0000", quotedToLine2: "a".repeat(201),
  quotedToCity: "Austin\nTexas", quotedToPhone: 3, quotedToLine1: "x".repeat(201),
})) {
  test("cart recovery returns only a hold for a malformed " + field, async () => {
    const subject = resumeRoute({ metadataOverrides: { ...delivery, [field]: value } });
    const result = await (await subject.get()).json();
    assert.equal(result.holdOnly, true);
    assert.deepEqual(result.clientSecrets, [{ sellerId: "seller", sessionId: "cs_1" }]);
    assert.equal(result.shippingAddress, null);
    assert.doesNotMatch(JSON.stringify(result), /secret_|Sample|555010/);
  });
}

test("a processing shop with a valid sibling address suppresses secrets until the next payment check", async () => {
  const shops = checkoutSellers(2);
  for (const shop of shops) shop.metadata = { ...delivery };
  shops[1].status = "complete";
  const subject = resumeRoute({ sessionConfigs: shops });
  const result = await (await subject.get()).json();
  assert.equal(result.holdOnly, true);
  assert.equal(result.shippingAddress, null);
  assert.deepEqual(result.clientSecrets, [{ sellerId: "seller0", sessionId: "cs_0" }]);
  assert.deepEqual(result.processingSessions, [{ sellerId: "seller1", sessionId: "cs_1" }]);
  assert.doesNotMatch(JSON.stringify(result), /secret_|Sample|555010/);
  shops[1].paymentStatus = "paid";
  const next = await (await subject.get()).json();
  assert.equal(next.holdOnly, undefined);
  assert.equal(next.shippingAddress.line1, delivery.quotedToLine1);
  assert.equal(next.clientSecrets[0].secret, shops[0].clientSecret);
  assert.deepEqual(next.completedSessionIds, ["cs_1"]);
});

test("one stale payout blocks every open form but preserves cancellation and completed payments", async () => {
  for (const sellerStripeAccountId of ["acct_old", undefined]) {
    const shops = checkoutSellers(3);
    for (const shop of shops) shop.metadata = { ...delivery };
    shops[1].metadata.sellerStripeAccountId = sellerStripeAccountId;
    shops[2].status = "complete";
    shops[2].paymentStatus = "paid";
    const subject = resumeRoute({ sessionConfigs: shops });
    const result = await (await subject.get()).json();
    assert.equal(result.clientSecrets.some(entry => entry.secret), false);
    assert.equal(result.holdOnly, true);
    assert.deepEqual(result.completedSessionIds, ["cs_2"]);
    assert.deepEqual(result.clientSecrets, [
      { sellerId: "seller0", sessionId: "cs_0" }, { sellerId: "seller1", sessionId: "cs_1" },
    ]);
    assert.equal(result.shippingAddress, null);
    assert.doesNotMatch(JSON.stringify(result), /secret_|acct_|piece_/);
  }
});

test("payout verification batches only open payments and skips the discovery banner", async () => {
  const shops = checkoutSellers(3);
  for (const shop of shops) shop.metadata = { ...delivery };
  shops[1].status = "complete";
  shops[1].paymentStatus = "paid";
  shops[1].metadata.sellerStripeAccountId = "acct_old";
  const calls = [];
  const subject = resumeRoute({ sessionConfigs: shops, destinationCheck: async (...args) => {
    calls.push(JSON.parse(JSON.stringify(args)));
    return true;
  } });
  assert.equal((await subject.get("?open=1")).status, 200);
  assert.equal(calls.length, 0);
  const result = await (await subject.get()).json();
  assert.deepEqual(calls, [["buyer", [0, 2].map(i => ({
    sellerId: "seller" + i, listingIds: ["piece_seller" + i], sellerStripeAccountId: "acct_active",
  }))]]);
  assert.equal(result.clientSecrets.length, 2);
  assert.deepEqual(result.completedSessionIds, ["cs_1"]);
  assert.doesNotMatch(JSON.stringify(result), /acct_|piece_/);
});

test("a slow or failed payout lookup cannot publish a form or imply the hold ended", async () => {
  for (const slow of [true, false]) {
    let clock = 0;
    const subject = resumeRoute({ metadataOverrides: delivery, now: () => clock,
      destinationCheck: async () => {
        if (!slow) throw new Error("private lookup unavailable");
        clock = 30000;
        return true;
      },
    });
    const response = await subject.get();
    assert.equal(response.status, slow ? 503 : 500);
    assert.doesNotMatch(await response.text(), /secret_|acct_|piece_|private lookup|clientSecrets/);
  }
});

const handoffHeaders = { "X-Checkout-Handoff": "1" };
function handoffShops() {
  const shops = checkoutSellers(3);
  for (const shop of shops) {
    shop.reservationId = "reserved-" + shop.sellerId;
    shop.metadata = { ...delivery, checkoutReservationId: shop.reservationId, cartSellerCount: "3", otherMakersInCart: "true" };
  }
  Object.assign(shops[0], { status: "complete", paymentStatus: "paid" });
  return shops;
}

test("warm handoff verifies every unresolved shop and expires earlier payments without sliding", async () => {
  let clock = 1000;
  const sessionConfigs = handoffShops();
  const subject = resumeRoute({ sessionConfigs, now: () => clock, unheldSellers: ["extra"] });
  const check = async () => {
    subject.state.retrieved.length = 0;
    return (await subject.get("", handoffHeaders)).json();
  };
  const first = await check();
  assert.deepEqual(subject.state.retrieved, ["cs_0", "cs_1", "cs_2"]);
  assert.deepEqual(first.skippedGiftSellerIds, ["extra"]);
  clock += 119_999;
  assert.deepEqual(await check(), first);
  assert.deepEqual(subject.state.retrieved, ["cs_1", "cs_2"]);
  clock++;
  assert.deepEqual(await check(), first);
  assert.deepEqual(subject.state.retrieved, ["cs_0", "cs_1", "cs_2"]);
  sessionConfigs[1].status = "complete";
  const processing = await check();
  assert.deepEqual(subject.state.retrieved, ["cs_1", "cs_2"]);
  assert.deepEqual(processing.processingSessions, [{ sellerId: "seller1", sessionId: "cs_1" }]);
  assert.doesNotMatch(JSON.stringify(processing), /secret|Sample/);
  sessionConfigs[1].paymentStatus = "paid";
  sessionConfigs[2].metadata.sellerStripeAccountId = "acct_reconnected";
  const hold = await check();
  assert.deepEqual(subject.state.retrieved, ["cs_1", "cs_2"]);
  assert.deepEqual(hold.completedSessionIds, ["cs_0", "cs_1"]);
  assert.equal(hold.holdOnly, true);
  assert.doesNotMatch(JSON.stringify(hold), /secret|Sample/);
  assert.equal(subject.state.completedLookups, 5);
});

test("warm handoff follows verified payments to history only in the same group and cart", async () => {
  const sessionConfigs = handoffShops();
  const completedRows = [];
  const actor = { buyerId: "buyer", cartId: "cart" };
  const subject = resumeRoute({ sessionConfigs, completedRows, actor, unheldSellers: ["extra"] });
  const check = async () => (await subject.get("", handoffHeaders)).json();
  const first = await check();
  sessionConfigs.shift();
  completedRows.push({ stripeSessionId: "cs_0", checkoutGroupId: subject.group });
  subject.state.retrieved.length = 0;
  assert.deepEqual(await check(), first);
  assert.deepEqual(subject.state.retrieved, ["cs_1", "cs_2"]);
  sessionConfigs.length = 0;
  for (const mutation of [() => { actor.buyerId = "other"; },
    () => { actor.cartId = "other"; }, () => { completedRows[0].checkoutGroupId = "other"; }]) {
    actor.buyerId = "buyer";
    actor.cartId = "cart";
    completedRows[0].checkoutGroupId = subject.group;
    mutation();
    const res = await subject.get("", handoffHeaders);
    assert.equal(res.status, 503);
    assert.doesNotMatch(await res.text(), /cs_|secret|Sample/);
  }
  assert.equal(subject.state.logged, 3);
});

test("warm handoff retains the exact buyer, cart and ready lock boundary", async () => {
  for (const field of ["buyerId", "cartId", "sellerId", "payloadHash", "reservationId", "clientSecret", "sessionId"]) {
    const actor = { buyerId: "buyer", cartId: "cart" };
    const shops = handoffShops();
    let denyFirst = false;
    const subject = resumeRoute({ sessionConfigs: shops, actor, beforeRetrieve: id => {
      if (denyFirst && id === shops[0].sessionId) throw new Error("Unavailable");
    } });
    const check = () => subject.get("", handoffHeaders);
    assert.equal((await check()).status, 200);
    denyFirst = true;
    assert.equal((await check()).status, 200, field);
    if (field in actor) actor[field] = "other";
    else if (field === "sessionId") Object.assign(shops[0], { sessionId: "cs_replaced", clientSecret: "cs_replaced_secret_x" });
    else shops[0][field] = field === "payloadHash" ? "B".repeat(32) : field === "clientSecret" ? "cs_0_secret_y" : "other";
    const changed = await check();
    assert.equal(changed.status, 503, field);
    assert.equal(subject.state.logged, 1, field);
    assert.doesNotMatch(await changed.text(), /cs_|secret|Sample/);
  }
});

test("warm handoff never replaces a banner, normal recovery, or a new worker's verification", async () => {
  const sessionConfigs = handoffShops();
  const subject = resumeRoute({ sessionConfigs });
  await subject.get("", handoffHeaders);
  for (const [query, headers] of [["?open=1", handoffHeaders], ["", undefined], ["", { "X-Checkout-Handoff": "yes" }]]) {
    subject.state.retrieved.length = 0;
    await subject.get(query, headers);
    assert.deepEqual(subject.state.retrieved, ["cs_0", "cs_1", "cs_2"]);
  }
  const cold = resumeRoute({ sessionConfigs });
  await cold.get("", handoffHeaders);
  assert.deepEqual(cold.state.retrieved, ["cs_0", "cs_1", "cs_2"]);
});

test("warm handoff leaves legacy and malformed payments on the fresh path", async () => {
  for (const invalid of ["legacy", "bad-count", "single", "expired", "processing"]) {
    const shops = handoffShops();
    const first = shops[0];
    if (invalid === "legacy") delete first.reservationId;
    if (invalid === "bad-count") first.metadata.cartSellerCount = "wrong";
    if (invalid === "single") first.metadata.cartSellerCount = "1";
    if (invalid === "expired") Object.assign(first, { status: "expired", paymentStatus: "unpaid" });
    if (invalid === "processing") first.paymentStatus = "unpaid";
    const subject = resumeRoute({ sessionConfigs: shops });
    for (let i = 0; i < 2; i++) {
      subject.state.retrieved.length = 0;
      assert.equal((await subject.get("", handoffHeaders)).status, 200);
      assert.deepEqual(subject.state.retrieved, ["cs_0", "cs_1", "cs_2"], invalid);
    }
  }
});

test("a newer provider observation overrides a prior payment on the same worker", async () => {
  for (const history of [true, false]) {
    const sessionConfigs = handoffShops();
    const first = history ? sessionConfigs.shift() : sessionConfigs[0];
    const completedRows = [];
    const subject = resumeRoute({ sessionConfigs, completedRows,
      pastSession: id => ({
        id, mode: "payment", ui_mode: "embedded", livemode: false, status: first.status,
        payment_status: first.paymentStatus,
        metadata: { ...first.metadata, buyerId: "buyer", cartId: "cart", sellerId: first.sellerId, checkoutGroupId: subject.group },
      }),
    });
    if (history) completedRows.push({ stripeSessionId: first.sessionId, checkoutGroupId: subject.group });
    const check = async headers => (await subject.get("", headers)).json();
    assert.deepEqual((await check(handoffHeaders)).completedSessionIds, [first.sessionId]);
    subject.state.retrieved.length = 0;
    assert.deepEqual((await check(handoffHeaders)).completedSessionIds, [first.sessionId]);
    assert.deepEqual(subject.state.retrieved, ["cs_1", "cs_2"]);
    first.paymentStatus = "unpaid";
    assert.equal((await check()).holdOnly, true);
    const after = await check(handoffHeaders);
    assert.deepEqual(after.completedSessionIds, []);
    assert.equal(after.holdOnly, true);
    assert.doesNotMatch(JSON.stringify(after), /secret|Sample/);
  }
});

test("a cart cannot count a single-listing payment with mixed history metadata", async () => {
  const pastSession = { id: "cs_past", mode: "payment", ui_mode: "embedded", livemode: false,
    status: "complete", payment_status: "paid", metadata: {
      ...delivery, buyerId: "buyer", cartId: "cart", sellerId: "seller", checkoutGroupId: "group",
      listingId: "single", cartSellerCount: "3",
    } };
  const subject = resumeRoute({ sessionConfigs: [], completedRows: [{ stripeSessionId: "cs_past", checkoutGroupId: "group" }], pastSession });
  const res = await subject.get("", handoffHeaders);
  assert.equal(res.status, 503);
  assert.doesNotMatch(await res.text(), /cs_past|Sample/);
});

test("a historical payment cannot substitute for verification of a ready lock", async () => {
  const sessionConfigs = handoffShops();
  const first = sessionConfigs.shift();
  const completedRows = [];
  const subject = resumeRoute({ sessionConfigs, completedRows, pastSession: id => ({
    id, mode: "payment", ui_mode: "embedded", livemode: false, status: "complete", payment_status: "paid",
    metadata: { ...first.metadata, buyerId: "buyer", cartId: "cart", sellerId: first.sellerId, checkoutGroupId: subject.group },
  }) });
  completedRows.push({ stripeSessionId: first.sessionId, checkoutGroupId: subject.group });
  const check = async () => subject.get("", handoffHeaders);
  assert.deepEqual((await (await check()).json()).completedSessionIds, [first.sessionId]);
  sessionConfigs.push(first);
  first.metadata.checkoutPayloadHash = "other";
  subject.state.retrieved.length = 0;
  assert.equal((await check()).status, 503);
  assert.ok(subject.state.retrieved.includes(first.sessionId));
});

test("warm handoff evicts the oldest entry under sustained traffic", async () => {
  const sessionConfigs = handoffShops();
  const subject = resumeRoute({ sessionConfigs, now: () => 100 });
  const check = async index => {
    const sessionId = "cs_paid" + index;
    Object.assign(sessionConfigs[0], { sessionId, clientSecret: sessionId + "_secret_x" });
    subject.state.retrieved.length = 0;
    const result = await (await subject.get("", handoffHeaders)).json();
    assert.deepEqual(result.completedSessionIds, [sessionId]);
    return subject.state.retrieved.includes(sessionId);
  };
  for (let i = 0; i <= 256; i++) assert.equal(await check(i), true);
  assert.equal(await check(256), false);
  assert.equal(await check(0), true);
});

test("a slow paid reply cannot seed the next handoff after a newer check disagrees", async () => {
  const shops = handoffShops();
  let delayed = true;
  const started = Promise.withResolvers();
  const wait = Promise.withResolvers();
  const subject = resumeRoute({
    sessionConfigs: shops,
    beforeRetrieve: async id => {
      if (delayed && id === "cs_0") {
        delayed = false;
        started.resolve();
        await wait.promise;
      }
    },
  });
  const slow = subject.get("", handoffHeaders);
  await started.promise;
  shops[0].paymentStatus = "unpaid";
  const fresh = await (await subject.get()).json();
  assert.equal(fresh.holdOnly, true);
  shops[0].paymentStatus = "paid";
  wait.resolve();
  assert.equal((await slow).status, 503);
  shops[0].paymentStatus = "unpaid";
  subject.state.retrieved.length = 0;
  const next = await (await subject.get("", handoffHeaders)).json();
  assert.deepEqual(subject.state.retrieved, ["cs_0", "cs_1", "cs_2"]);
  assert.equal(next.holdOnly, true);
  assert.doesNotMatch(JSON.stringify(next), /secret|Sample/);
});

test("a fresh read during payout verification retires a warm handoff before it releases a form", async () => {
  const sessionConfigs = handoffShops();
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let pause = false;
  const subject = resumeRoute({ sessionConfigs, destinationCheck: async () => {
    if (pause) {
      started.resolve();
      await finish.promise;
    }
    return true;
  } });
  await subject.get("", handoffHeaders);
  pause = true;
  const old = subject.get("", handoffHeaders);
  await started.promise;
  pause = false;
  sessionConfigs[0].paymentStatus = "unpaid";
  const current = await (await subject.get()).json();
  assert.equal(current.holdOnly, true);
  finish.resolve();
  const retired = await old;
  assert.equal(retired.status, 503);
  assert.doesNotMatch(await retired.text(), /cs_|secret|Sample/);
});

test("warm handoff rechecks a completed row when the active group changes or disappears", async () => {
  for (const changed of [false, true]) {
    const shops = handoffShops();
    const rows = [];
    const subject = resumeRoute({ sessionConfigs: shops, completedRows: rows });
    const check = () => subject.get("", handoffHeaders);
    assert.equal((await check()).status, 200);
    shops.shift();
    if (changed) {
      for (const shop of shops) shop.metadata.checkoutGroupId = "replacement";
    } else {
      shops.length = 0;
    }
    rows.push({ stripeSessionId: "cs_0", checkoutGroupId: changed ? "replacement" : subject.group });
    subject.state.retrieved.length = 0;
    const res = await check();
    assert.ok(subject.state.retrieved.includes("cs_0"));
    if (changed) {
      const result = await res.json();
      assert.deepEqual(result.completedSessionIds, []);
      assert.equal(result.receiptMayBePartial, true);
    } else {
      assert.equal(res.status, 503);
      assert.doesNotMatch(await res.text(), /cs_|secret|Sample/);
    }
  }
});

test("ten maker handoffs give identical receipts with prompt webhook cleanup and on cold workers", async () => {
  for (const warm of [true, false]) {
    const remaining = checkoutSellers(10);
    for (const shop of remaining) shop.metadata = { ...delivery, cartSellerCount: "10" };
    const completedRows = [];
    const reads = [];
    const worker = () => resumeRoute({
      sessionConfigs: remaining,
      completedRows,
      beforeRetrieve: id => { reads.push(id); },
      pastSession: id => ({
        id, mode: "payment", ui_mode: "embedded", livemode: false, status: "complete", payment_status: "paid",
        metadata: { cartId: "cart", buyerId: "buyer", sellerId: id.replace("cs_", "seller"),
          checkoutGroupId: completedRows[0].checkoutGroupId, cartSellerCount: "10" },
      }),
    });
    const same = worker();
    while (remaining.length > 1) {
      const paid = remaining.shift();
      completedRows.push({ stripeSessionId: paid.sessionId, checkoutGroupId: same.group });
      const route = warm ? same : worker();
      const result = await (await route.get("", handoffHeaders)).json();
      assert.deepEqual(result.completedSessionIds, completedRows.map(row => row.stripeSessionId));
      assert.deepEqual(result.clientSecrets.map(entry => entry.sessionId), remaining.map(shop => shop.sessionId));
      assert.equal(result.receiptMayBePartial, undefined);
      assert.equal(route.state.logged, 0);
    }
    assert.equal(reads.length, warm ? 54 : 90);
  }
});

// A checkout group has one payment session per participating shop.
for (const [description, sellerId, openCount, paidCount, conflict] of [
  ["a paid shop with another open form", "seller", "2", "2", true],
  ["disagreeing shop counts", "other", "2", "3", true],
  ["more payments than shops", "other", "1", "1", true],
  ["a malformed explicit shop count", "other", "invalid", "2", true],
  ["a different paid shop", "other", "2", "2", false],
  ["an expired third form", "other", "3", "3", false],
  ["older sessions without counts", "other", undefined, undefined, false],
]) {
  test("resume group integrity with " + description, async () => {
    let checks = 0;
    const common = { checkoutGroupId: "group", otherMakersInCart: "true" };
    const subject = resumeRoute({
      metadataOverrides: { ...delivery, ...common, cartSellerCount: openCount },
      completedRows: [{ stripeSessionId: "cs_paid", checkoutGroupId: "group" }],
      pastSession: {
        id: "cs_paid", mode: "payment", ui_mode: "embedded", livemode: false,
        status: "complete", payment_status: "paid",
        metadata: { buyerId: "buyer", cartId: "cart", sellerId, ...common, cartSellerCount: paidCount },
      },
      unheldSellers: ["skipped"],
      destinationCheck: async () => { checks++; return true; },
    });
    for (let i = 0; i < 2; i++) {
      const response = await subject.get("", { "X-Checkout-Handoff": "1" });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body.completedSessionIds, ["cs_paid"]);
      if (conflict) {
        assert.deepEqual(body.clientSecrets, [{ sellerId: "seller", sessionId: "cs_1" }]);
        assert.equal(body.shippingAddress, null);
        assert.equal(body.holdOnly, true);
        assert.equal(body.receiptMayBePartial, true);
        assert.equal(body.skippedGiftSellerIds, undefined);
        assert.doesNotMatch(JSON.stringify(body), /secret_|Test Buyer|Sample|555010/);
      } else {
        assert.equal(body.clientSecrets[0].secret, "cs_1_secret_x");
        assert.equal(body.shippingAddress.line1, "1 Sample");
        assert.equal(!!body.receiptMayBePartial, openCount === "3");
      }
    }
    assert.equal(checks, conflict ? 0 : 2);
    assert.equal(subject.state.completedLookups, 2);
    if (paidCount === "2" || paidCount === "3") {
      assert.deepEqual(subject.state.retrieved, ["cs_1", "cs_paid", "cs_1"]);
    }
  });
}

for (const [reason, change] of [
  ["repeated reservation", { metadata: { checkoutReservationId: "reservation" } }],
  ["creation window exceeded", { created: 99999 - 1860 }],
  ["different provider mode", { livemode: true }],
  ["contradictory multi-shop flag", { metadata: { multiSellerCheckout: "false" } }],
  ["missing paid seller", { metadata: { sellerId: undefined } }],
  ["missing modern reservation", { metadata: { checkoutReservationId: undefined } }],
  ["missing modern count", { metadata: { cartSellerCount: undefined, multiSellerCheckout: "false" } }],
  ["missing modern creation time", { created: undefined }],
  ["mixed current and legacy forms", { metadata: { multiSellerCheckout: undefined } }],
  ["untrimmed paid seller", { metadata: { sellerId: " seller " } }],
  ["exact window boundary", { created: 100000 - 1860 }],
]) {
  test("resume group integrity " + reason + " survives a warm handoff", async () => {
    const group = { checkoutGroupId: "group", cartSellerCount: "2", multiSellerCheckout: "true" };
    const subject = resumeRoute({
      metadataOverrides: { ...delivery, ...group }, sessionOverrides: { created: 100000 },
      completedRows: [{ stripeSessionId: "cs_paid", checkoutGroupId: "group" }],
      pastSession: {
        id: "cs_paid", mode: "payment", ui_mode: "embedded", livemode: false,
        created: 99999, status: "complete", payment_status: "paid", ...change,
        metadata: { ...group, buyerId: "buyer", cartId: "cart", sellerId: "prior",
          checkoutReservationId: "prior-reservation", ...change.metadata },
      },
    });
    for (let i = 0; i < 2; i++) {
      const response = await subject.get("", { "X-Checkout-Handoff": "1" });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.deepEqual(result.completedSessionIds, ["cs_paid"]);
      if (reason === "exact window boundary") {
        assert.equal(result.clientSecrets[0].secret, "cs_1_secret_x");
        assert.equal(result.receiptMayBePartial, undefined);
      } else {
        assert.deepEqual(result.clientSecrets, [{ sellerId: "seller", sessionId: "cs_1" }]);
        assert.equal(result.holdOnly, true);
        assert.equal(result.receiptMayBePartial, true);
        assert.doesNotMatch(JSON.stringify(result), /secret|Sample|reservation|555010/);
      }
    }
  });
}
