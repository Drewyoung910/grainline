import { checkoutRouteFixture } from "./helpers/checkout-route-fixture.mjs";
import * as checkoutRequest from "../src/lib/checkoutRequest.ts";
import * as checkoutForm from "../src/lib/checkoutForm.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { checkoutFormCurrent, isReadyCheckoutLock } from "../src/lib/checkoutStockReservationRepairState.ts";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const { resolveSingleCheckoutResume, singleCheckoutResumeSourceIsAvailable } =
  await import("../src/lib/singleCheckoutResume.ts");

function source(path) {
  return readFileSync(path, "utf8");
}

function singleResumeRouteFixture({
  allow = () => true,
  session: routeSession,
  retrieve = async () => routeSession,
  routeLock = lock,
  listing = sourceListing,
}) {
  const state = { listingReads: 0, privateReads: 0, blockReads: 0 };
  const path = "src/app/api/cart/checkout/single/resume/route.ts";
  const dependencies = {
    "@/lib/checkoutRequest": checkoutRequest,
    "@clerk/nextjs/server": {
      auth: async () => ({ userId: "clerk-buyer" }),
    },
    "@/lib/ensureUser": {
      ensureUserByClerkId: async () => ({ id: expected.buyerId }),
      isAccountAccessError: () => false,
    },
    "@/lib/ratelimit": {
      checkoutRatelimit: {},
      safeRateLimit: async (_, key) => ({ success: allow(key), reset: 0 }),
      rateLimitResponse: () => new Response(null, { status: 429 }),
    },
    "@/lib/checkoutSessionLock": {
      singleCheckoutLockKey: () => expected.checkoutLockKey,
      getCheckoutLock: async () => routeLock,
    },
    "@/lib/checkoutStockReservationRepairState": { checkoutFormCurrent, isReadyCheckoutLock },
    "@/lib/singleCheckoutResume": {
      resolveSingleCheckoutResume,
      singleCheckoutResumeSourceIsAvailable,
    },
    "@/lib/stripe": {
      stripe: {
        checkout: { sessions: { retrieve } },
      },
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/serverErrorLogger": { logServerError() {} },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/checkoutBlockState": {
      CHECKOUT_PAIR_UNAVAILABLE_MESSAGE: "Unavailable",
      checkoutPairIsBlocked: async () => {
        state.blockReads += 1;
        return false;
      },
    },
    "@/lib/sellerCheckoutPrivateAccess": {
      sellerCheckoutPrivateState: async () => {
        state.privateReads += 1;
        return { stripeAccountId: expected.sellerStripeAccountId };
      },
    },
    "@/lib/sellerTransactionAccess": {
      sellerSingleCheckoutResumeSource: async () => {
        state.listingReads += 1;
        return listing;
      },
    },
  };
  const javascript = ts.transpileModule(source(path), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
  const exports = {};
  vm.runInNewContext(
    javascript,
    {
      exports,
      Response,
      Request,
      URL,
      console,
      require: (name) => dependencies[name],
    },
    { filename: path },
  );
  return {
    state,
    get: headers =>
      exports.GET(
        new Request(
          `https://example.test/api/cart/checkout/single/resume?listingId=${expected.listingId}`, { headers },
        ),
      ),
  };
}

it("Buy Now recovery refuses an account change before inspecting an existing payment", async () => {
  const f = singleResumeRouteFixture({ session });
  const res = await f.get({ "X-Checkout-Viewer": "old" });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "ACCOUNT_CHANGED");
  assert.deepEqual(f.state, { listingReads: 0, privateReads: 0, blockReads: 0 });
});

const expected = {
  buyerId: "buyer-1",
  listingId: "listing-1",
  sellerId: "seller-1",
  sellerStripeAccountId: "acct_active",
  checkoutLockKey: "checkout:single:buyer-1:listing:listing-1",
};
const lock = {
  state: "ready",
  payloadHash: "a".repeat(32),
  sessionId: "cs_test_exact",
  clientSecret: "cs_test_exact_secret_value",
};
const session = {
  id: lock.sessionId,
  expires_at: Math.floor(Date.now() / 1000) + 1800,
  livemode: false,
  status: "open",
  payment_status: "unpaid",
  mode: "payment",
  ui_mode: "embedded",
  client_secret: lock.clientSecret,
  metadata: {
    buyerId: expected.buyerId,
    listingId: expected.listingId,
    sellerId: expected.sellerId,
    sellerStripeAccountId: expected.sellerStripeAccountId,
    checkoutLockKey: expected.checkoutLockKey,
    checkoutPayloadHash: lock.payloadHash,
  },
};
const sourceListing = {
  status: "ACTIVE",
  isPrivate: true,
  reservedForUserId: expected.buyerId,
  seller: {
    id: expected.sellerId,
    userId: "seller-user-1",
    stripeAccountSupported: true,
    chargesEnabled: true,
    vacationMode: false,
    acceptingNewOrders: true,
    user: { banned: false, deletedAt: null },
  },
};

describe("single-checkout last-stock recovery", () => {
  it("recovers the actual Buy Now item count from the created payment without counting gift wrapping", async () => {
    let published;
    let payment;
    const create = checkoutRouteFixture("src/app/api/cart/checkout/single/route.ts", {
      buyerId: expected.buyerId, sellerStripeAccountId: expected.sellerStripeAccountId,
      listingOverrides: { id: expected.listingId, sellerId: expected.sellerId, stockQuantity: 2,
        seller: { id: expected.sellerId, offersGiftWrapping: true, giftWrappingPriceCents: 450 } },
      payloadHash: () => lock.payloadHash,
      createSession: async created => { payment = created; return created; },
      markReady: async (key, payloadHash, owner, sessionId, clientSecret, reservationId, formHash) => {
        published = { state: "ready", payloadHash, sessionId, clientSecret, reservationId, formHash };
        return true;
      },
    });
    const reply = await create.post({ listingId: expected.listingId, quantity: 2,
      giftWrapping: true, giftNote: "Private note", reviewedAmounts: { itemsCents: 10000, wrapCents: 450 } });
    assert.equal(reply.status, 200, JSON.stringify(await reply.json()));
    assert.deepEqual(Array.from(create.state.lines, line => line.quantity), [2, 1]);
    const recovered = resolveSingleCheckoutResume(published, payment, { ...expected, checkoutLockKey: "lock" });
    assert.equal(recovered.quantity, 2);
    assert.equal(recovered.sessionId, payment.id);
    assert.doesNotMatch(JSON.stringify(recovered), /Private note|1 Main|quotedTo/);
    const altered = { ...payment, metadata: { ...payment.metadata, quantity: "1", reservedStock: expected.listingId + ":1" } };
    assert.equal(resolveSingleCheckoutResume(published, altered, { ...expected, checkoutLockKey: "lock" }), "cancel_only");
  });

  it("returns only the quantity bound to the open Buy Now reservation, never private delivery or gift fields", async () => {
    const metadata = { ...session.metadata, checkoutReservationId: "reservation",
      quantity: "2", reservedStock: expected.listingId + ":2", quotedToName: "Private buyer",
      quotedToLine1: "Private street", giftNote: "Private note", selectedRateObjectId: "pickup" };
    const form = { ...session, currency: "usd", metadata };
    const bound = fields => ({ ...lock, reservationId: "reservation",
      formHash: checkoutForm.checkoutFormHash(fields, form.expires_at, form.currency) });
    const routeLock = bound(metadata);
    const read = async (session, routeLock) => {
      const f = singleResumeRouteFixture({ session, routeLock });
      const response = await f.get();
      const data = await response.json();
      assert.doesNotMatch(JSON.stringify(data), /Private|quotedTo|giftNote|reservedStock/);
      return data;
    };
    const open = await read(form, routeLock);
    assert.equal(open.quantity, 2);
    assert.equal(open.pickup, true);
    assert.equal(open.clientSecret, lock.clientSecret);
    assert.equal((await read(form, lock)).quantity, undefined);
    for (const change of [{ quantity: "0" }, { quantity: "02" }, { quantity: "100" },
      { quantity: "1" }, { reservedStock: "other:2" }]) {
      const changed = { ...metadata, ...change };
      const rejected = await read({ ...form, metadata: changed }, bound(changed));
      assert.equal(rejected.code, "CANCEL_ONLY");
      assert.equal(rejected.quantity, undefined);
      assert.equal(rejected.clientSecret, undefined);
    }
    for (const payment_status of ["paid", "unpaid"]) {
      const complete = await read({ ...form, status: "complete", payment_status }, routeLock);
      assert.equal(complete.quantity, undefined);
      assert.equal(complete.clientSecret, null);
    }
  });

  it("keeps a verified Buy Now hold cancellation-only if terms change after publication", async () => {
    const form = { ...session, currency: "usd", metadata: { ...session.metadata, checkoutReservationId: "reservation",
      quotedShippingAmountCents: "500", giftWrapping: "false" } };
    const routeLock = { ...lock, reservationId: "reservation",
      formHash: checkoutForm.checkoutFormHash(form.metadata, form.expires_at, form.currency) };
    for (const [change, valid] of [
      [{}, true], [{ expires_at: form.expires_at + 1 }, false],
      [{ metadata: { ...form.metadata, giftWrapping: "true" } }, false],
      [{ metadata: { ...form.metadata, quotedShippingAmountCents: "0" } }, false],
    ]) {
      const f = singleResumeRouteFixture({ routeLock, session: { ...form, ...change } });
      const response = await f.get();
      const body = await response.json();
      assert.equal(response.status, valid ? 200 : 409);
      assert.equal(body.clientSecret, valid ? lock.clientSecret : undefined);
      if (!valid) {
        assert.equal(body.code, "CANCEL_ONLY");
        assert.equal(body.cancellationSessionId, lock.sessionId);
      }
    }
    const paid = singleResumeRouteFixture({ routeLock, session: { ...form, status: "complete",
      payment_status: "paid", expires_at: 1 } });
    assert.equal((await (await paid.get()).json()).completedSessionId, lock.sessionId);
  });

  it("returns only an exact buyer/listing-scoped open Session", () => {
    assert.deepEqual(resolveSingleCheckoutResume(lock, session, expected), {
      clientSecret: lock.clientSecret,
      sessionId: lock.sessionId,
      completedSessionId: null,
      processingSessionId: null,
    });

    for (const drift of [
      { lock: { ...lock, state: "preparing" }, session, expected },
      { lock, session: { ...session, metadata: { ...session.metadata, cartId: "cart" } }, expected },
      { lock, session: { ...session, metadata: { ...session.metadata, checkoutGroupId: "group" } }, expected },
      { lock: { ...lock, reservationId: "missing" }, session, expected },
      { lock: { ...lock, reservationId: " " }, session, expected },
      { lock: { ...lock, reservationId: "held" },
        session: { ...session, metadata: { ...session.metadata, checkoutReservationId: "another" } }, expected },
      { lock: { ...lock, payloadHash: "short" }, session, expected },
      { lock: { ...lock, payloadHash: "!".repeat(32) }, session, expected },
      {
        lock: { ...lock, sessionId: "not_checkout_session" },
        session,
        expected,
      },
      {
        lock: { ...lock, clientSecret: `${lock.sessionId}_secret_bad%2Gvalue` },
        session,
        expected,
      },
      { lock, session: { ...session, id: "cs_test_other" }, expected },
      { lock, session: { ...session, mode: "setup" }, expected },
      { lock, session: { ...session, expires_at: 1 }, expected },
      { lock, session: { ...session, expires_at: null }, expected },
      { lock, session: { ...session, ui_mode: "hosted" }, expected },
      {
        lock,
        session: { ...session, client_secret: "cs_test_exact_secret_other" },
        expected,
      },
      {
        lock,
        session: {
          ...session,
          client_secret: `${lock.sessionId}_secret_bad%2Gvalue`,
        },
        expected,
      },
      {
        lock,
        session: {
          ...session,
          metadata: { ...session.metadata, buyerId: "buyer-2" },
        },
        expected,
      },
      {
        lock,
        session: {
          ...session,
          metadata: { ...session.metadata, listingId: "listing-2" },
        },
        expected,
      },
      {
        lock,
        session: {
          ...session,
          metadata: { ...session.metadata, sellerId: "seller-2" },
        },
        expected,
      },
      {
        lock,
        session: {
          ...session,
          metadata: { ...session.metadata, checkoutLockKey: "other" },
        },
        expected,
      },
      {
        lock,
        session: {
          ...session,
          metadata: {
            ...session.metadata,
            checkoutPayloadHash: "b".repeat(32),
          },
        },
        expected,
      },
      { lock, session: { ...session, status: "expired", id: "cs_test_other" }, expected },
      {
        lock,
        session: { ...session, payment_status: "no_payment_required" },
        expected,
      },
    ]) {
      assert.equal(
        resolveSingleCheckoutResume(drift.lock, drift.session, drift.expected),
        null,
      );
    }
  });

  it("recognizes an exact completed Session without returning its client secret", () => {
    assert.deepEqual(
      resolveSingleCheckoutResume(
        lock,
        {
          ...session,
          status: "complete",
          payment_status: "paid",
          client_secret: null,
        },
        expected,
      ),
      {
        clientSecret: null,
        sessionId: null,
        completedSessionId: lock.sessionId,
        processingSessionId: null,
      },
    );
  });

  it("keeps a completed but unpaid Session in a distinct processing state", () => {
    assert.deepEqual(
      resolveSingleCheckoutResume(
        lock,
        {
          ...session,
          status: "complete",
          payment_status: "unpaid",
          client_secret: null,
        },
        expected,
      ),
      {
        clientSecret: null,
        sessionId: null,
        completedSessionId: null,
        processingSessionId: lock.sessionId,
      },
    );
  });

  it("uses immutable terminal bindings without pretending Stripe seller metadata is independent authority", () => {
    const terminalExpected = {
      buyerId: expected.buyerId,
      listingId: expected.listingId,
      checkoutLockKey: expected.checkoutLockKey,
    };
    assert.deepEqual(
      resolveSingleCheckoutResume(
        lock,
        {
          ...session,
          status: "complete",
          payment_status: "unpaid",
          client_secret: null,
        },
        terminalExpected,
      ),
      {
        clientSecret: null,
        sessionId: null,
        completedSessionId: null,
        processingSessionId: lock.sessionId,
      },
    );
    assert.equal(
      resolveSingleCheckoutResume(lock, session, terminalExpected),
      null,
      "an open Session still requires the current authoritative listing seller",
    );
    assert.equal(
      resolveSingleCheckoutResume(
        lock,
        {
          ...session,
          status: "complete",
          payment_status: "unpaid",
          client_secret: null,
          metadata: { ...session.metadata, sellerId: "" },
        },
        terminalExpected,
      ),
      null,
    );
  });

  it("Buy Now recovery rejects contradictory environment or completion evidence", () => {
    for (const changes of [
      { livemode: true }, { livemode: undefined }, { payment_status: "paid", status: "expired" },
      { payment_status: "paid", status: "open" }, { payment_status: "other", status: "complete" },
    ]) {
      assert.equal(resolveSingleCheckoutResume(lock, { ...session, ...changes }, expected), null);
    }
  });

  it("Buy Now recovery rejects uncertain sessions instead of reporting no checkout", async () => {
    for (const change of [
      { session: { ...session, id: "cs_test_other" } },
      { session: { ...session, client_secret: "cs_test_exact_secret_other" } },
      { session: { ...session, status: "expired", payment_status: "paid" } },
      { routeLock: { ...lock, clientSecret: "cs_test_other_secret_x" } },
    ]) {
      const response = await singleResumeRouteFixture({ session, ...change }).get();
      assert.equal(response.status, 503);
      assert.doesNotMatch(await response.text(), /cs_|secret|clientSecret/);
    }
    for (const change of [
      { routeLock: null }, { session: { ...session, status: "expired", client_secret: null } },
    ]) {
      const response = await singleResumeRouteFixture({ session, ...change }).get();
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        sessionId: null, clientSecret: null, completedSessionId: null, processingSessionId: null,
      });
    }
  });

  it("does not treat a Buy Now checkout being created in another tab as absent", async () => {
    let reads = 0;
    const fixture = singleResumeRouteFixture({
      routeLock: { state: "preparing", payloadHash: lock.payloadHash },
      retrieve: async () => { reads++; return session; },
    });
    const response = await fixture.get();
    assert.equal(response.status, 503);
    assert.equal(reads, 0);
    assert.doesNotMatch(await response.text(), /cs_|secret|clientSecret/);
  });

  it("Buy Now status reads are bounded and a provider outage leaves a retry", async () => {
    const requests = [];
    const fixture = singleResumeRouteFixture({
      retrieve: async (...args) => { requests.push(args); throw new Error("provider unavailable"); },
    });
    const response = await fixture.get();
    assert.equal(requests.length, 1);
    const [id, , options] = requests[0];
    assert.equal(id, lock.sessionId);
    assert.equal(options?.maxNetworkRetries, 0);
    assert.ok(options.timeout > 0 && options.timeout <= 5000);
    assert.equal(response.status, 503);
    assert.equal(fixture.state.listingReads, 0);
    assert.doesNotMatch(await response.text(), /cs_|secret|provider unavailable/i);
  });

  it("accepts the same exact binding in Stripe live mode", () => {
    const liveLock = {
      ...lock,
      sessionId: "cs_live_exact",
      clientSecret: "cs_live_exact_secret_encoded%2Fvalue",
    };
    const liveSession = {
      ...session,
      id: liveLock.sessionId,
      livemode: true,
      client_secret: liveLock.clientSecret,
      metadata: {
        ...session.metadata,
        checkoutPayloadHash: liveLock.payloadHash,
      },
    };
    assert.deepEqual(
      resolveSingleCheckoutResume(liveLock, liveSession, expected),
      {
        clientSecret: liveLock.clientSecret,
        sessionId: liveLock.sessionId,
        completedSessionId: null,
        processingSessionId: null,
      },
    );
  });

  it("withholds a stale payout form while preserving paid and processing Buy Now receipts", async () => {
    for (const sellerStripeAccountId of [undefined, "acct_old"]) {
      const changed = { ...session, metadata: { ...session.metadata, sellerStripeAccountId } };
      const res = await singleResumeRouteFixture({ session: changed }).get();
      assert.equal(res.status, 503);
      assert.doesNotMatch(await res.text(), /secret_|acct_/);
      assert.equal(resolveSingleCheckoutResume(lock, changed, expected), null);
      const held = { ...changed, metadata: { ...changed.metadata, checkoutReservationId: "hold_123" } };
      const conflict = await singleResumeRouteFixture({ session: held }).get();
      assert.equal(conflict.status, 409);
      assert.deepEqual(await conflict.json(), {
        error: "This checkout is no longer available.", code: "CANCEL_ONLY", cancellationSessionId: lock.sessionId,
      });
      for (const invalid of [
        { client_secret: null }, { payment_status: "paid" },
        ...["sellerId", "listingId", "buyerId", "checkoutLockKey", "checkoutPayloadHash"].map(key =>
          ({ metadata: { ...held.metadata, [key]: "other" } })),
      ]) {
        const denied = await singleResumeRouteFixture({ session: { ...held, ...invalid } }).get();
        assert.equal(denied.status, 503);
        assert.doesNotMatch(await denied.text(), /cs_|secret_|acct_/);
      }
      for (const payment_status of ["paid", "unpaid"]) {
        const subject = singleResumeRouteFixture({
          session: { ...changed, status: "complete", payment_status, client_secret: null },
          listing: null,
        });
        const data = await (await subject.get()).json();
        assert.equal(data[payment_status === "paid" ? "completedSessionId" : "processingSessionId"], session.id);
        assert.equal(data.clientSecret, null);
        assert.equal(subject.state.privateReads, 0);
      }
    }
  });

  it("returns terminal state before mutable listing gates but keeps every gate for open payment", async () => {
    const processing = singleResumeRouteFixture({
      session: {
        ...session,
        status: "complete",
        payment_status: "unpaid",
        client_secret: null,
      },
      listing: null,
    });
    const processingResponse = await processing.get();
    assert.equal(processingResponse.status, 200);
    assert.deepEqual(await processingResponse.json(), {
      clientSecret: null,
      sessionId: null,
      completedSessionId: null,
      processingSessionId: lock.sessionId,
    });
    assert.deepEqual(processing.state, {
      listingReads: 0,
      privateReads: 0,
      blockReads: 0,
    });

    const open = singleResumeRouteFixture({ session });
    const openResponse = await open.get();
    assert.equal(openResponse.status, 200);
    assert.deepEqual(await openResponse.json(), {
      clientSecret: lock.clientSecret,
      sessionId: lock.sessionId,
      completedSessionId: null,
      processingSessionId: null,
    });
    assert.deepEqual(open.state, {
      listingReads: 1,
      privateReads: 1,
      blockReads: 1,
    });

    const closed = singleResumeRouteFixture({ session, listing: null });
    const closedResponse = await closed.get();
    assert.equal(closedResponse.status, HTTP_STATUS.CONFLICT);
    assert.deepEqual(closed.state, {
      listingReads: 1,
      privateReads: 0,
      blockReads: 0,
    });
  });

  it("ignores only reservation-held stock while preserving mutable source authority", () => {
    assert.equal(
      singleCheckoutResumeSourceIsAvailable(sourceListing, expected.buyerId),
      true,
    );
    for (const candidate of [
      null,
      { ...sourceListing, isPrivate: undefined },
      { ...sourceListing, status: "HIDDEN" },
      { ...sourceListing, reservedForUserId: "buyer-2" },
      { ...sourceListing, seller: null },
      { ...sourceListing, seller: { ...sourceListing.seller, id: "" } },
      { ...sourceListing, seller: { ...sourceListing.seller, userId: "" } },
      {
        ...sourceListing,
        seller: { ...sourceListing.seller, userId: expected.buyerId },
      },
      {
        ...sourceListing,
        seller: { ...sourceListing.seller, stripeAccountSupported: false },
      },
      {
        ...sourceListing,
        seller: { ...sourceListing.seller, chargesEnabled: false },
      },
      {
        ...sourceListing,
        seller: { ...sourceListing.seller, vacationMode: true },
      },
      {
        ...sourceListing,
        seller: { ...sourceListing.seller, acceptingNewOrders: false },
      },
      {
        ...sourceListing,
        seller: {
          ...sourceListing.seller,
          user: { banned: true, deletedAt: null },
        },
      },
      {
        ...sourceListing,
        seller: {
          ...sourceListing.seller,
          user: { banned: false, deletedAt: new Date() },
        },
      },
    ]) {
      assert.equal(
        singleCheckoutResumeSourceIsAvailable(candidate, expected.buyerId),
        false,
      );
    }
    assert.equal(
      singleCheckoutResumeSourceIsAvailable(
        { ...sourceListing, stockQuantity: 0 },
        expected.buyerId,
      ),
      true,
    );
  });

  it("resumes with the owner snapshot and denies incomplete or contradictory activity", () => {
    const projected = {
      ...sourceListing,
      seller: {
        ...sourceListing.seller,
        user: undefined,
        ownerAccountActive: true,
      },
    };
    assert.equal(
      singleCheckoutResumeSourceIsAvailable(projected, expected.buyerId),
      true,
    );
    for (const ownerAccountActive of [false, null, undefined, "true", 1]) {
      assert.equal(
        singleCheckoutResumeSourceIsAvailable(
          { ...projected, seller: { ...projected.seller, ownerAccountActive } },
          expected.buyerId,
        ),
        false,
      );
    }
    assert.equal(
      singleCheckoutResumeSourceIsAvailable(
        {
          ...projected,
          seller: { ...projected.seller, ownerAccountActive: undefined },
        },
        expected.buyerId,
      ),
      false,
    );
    assert.equal(
      singleCheckoutResumeSourceIsAvailable(
        {
          ...projected,
          seller: {
            ...projected.seller,
            user: { banned: true, deletedAt: null },
          },
        },
        expected.buyerId,
      ),
      false,
    );
    assert.equal(
      singleCheckoutResumeSourceIsAvailable(
        {
          ...projected,
          seller: {
            ...projected.seller,
            user: { banned: false, deletedAt: new Date() },
          },
        },
        expected.buyerId,
      ),
      false,
    );
    const { ownerAccountActive: removed, ...missingSnapshot } =
      projected.seller;
    assert.equal(removed, true);
    assert.equal(
      singleCheckoutResumeSourceIsAvailable(
        { ...projected, seller: missingSnapshot },
        expected.buyerId,
      ),
      false,
    );
  });

  it("checks an exact ready lock before rejecting newly unavailable stock", () => {
    const route = source("src/app/api/cart/checkout/single/route.ts");
    const readyLock = route.indexOf(
      "const existingCheckoutLock = await getCheckoutLock(checkoutLockKeyValue)",
    );
    const stockCheck = route.indexOf('if (listing.listingType === "IN_STOCK")');
    const newLock = route.indexOf(
      "const checkoutLockOwnerTokenValue = await acquireCheckoutLock",
    );
    assert.ok(readyLock > 0);
    assert.ok(stockCheck > readyLock);
    assert.ok(newLock > stockCheck);
    assert.match(route.slice(readyLock, stockCheck), /retryCheckout\(existingCheckoutLock, retry\)/);
  });

  it("keeps the resume route buyer-, listing-, lock- and Stripe-bound", () => {
    const route = source("src/app/api/cart/checkout/single/resume/route.ts");
    assert.match(route, /const \{ userId \} = await auth\(\)/);
    assert.match(route, /ensureUserByClerkId\(userId\)/);
    assert.match(route, /singleCheckoutLockKey\(me\.id, listingId\)/);
    assert.match(
      route,
      /sellerSingleCheckoutResumeSource\(me\.id, listingId\)/,
    );
    assert.match(
      route,
      /singleCheckoutResumeSourceIsAvailable\(listing, me\.id\)/,
    );
    assert.match(route, /sellerCheckoutPrivateState\(\{/);
    assert.match(
      route,
      /stripe\.checkout\.sessions\.retrieve\(\s*lock\.sessionId,/,
    );
    assert.ok(
      route.indexOf("stripe.checkout.sessions.retrieve(") <
        route.indexOf("sellerSingleCheckoutResumeSource(me.id, listingId)"),
    );
    assert.match(
      route,
      /terminalResume\?\.completedSessionId\s*\|\|\s*terminalResume\?\.processingSessionId/,
    );
    assert.doesNotMatch(
      route,
      /sellerId:\s*session\.metadata\?\.sellerId/,
      "terminal resume must not validate Stripe seller metadata against itself",
    );
    assert.match(route, /resolveSingleCheckoutResume\(lock, session/);
    assert.match(route, /sellerId: listing\.seller\.id/);
    assert.match(route, /privateJson\(resumed\)/);
    assert.match(route, /if \(terminalResume === "expired"\) return privateJson\(EMPTY_RESUME\)/);
    assert.doesNotMatch(route, /stockQuantity/);
    assert.doesNotMatch(
      source("src/lib/singleCheckoutResume.ts"),
      /stockQuantity/,
    );
    assert.ok(
      route.indexOf("getCheckoutLock(checkoutLockKey)") <
        route.indexOf("sellerSingleCheckoutResumeSource(me.id, listingId)"),
    );
  });

  it("resumes a Buy Now payment before requesting a fresh shipping quote", () => {
    const modal = source("src/components/BuyNowCheckoutModal.tsx");
    assert.match(modal, /api\/cart\/checkout\/single\/resume\?listingId=/);
    assert.match(modal, /activeFormRef\.current = form/);
    assert.match(modal, /setPaymentForm\(form\)/);
    assert.match(modal, /setStep\("payment"\)/);
    assert.match(modal, /data\.processingSessionId/);
    assert.match(modal, /Your payment is still processing/);

    const operator = source(
      "scripts/order-payment-event-blocked-checkout-production-proof.mjs",
    );
    const activeBranch = operator.indexOf("if (beforeHistory.active) {");
    const freshBranch = operator.indexOf("} else {", activeBranch);
    assert.ok(activeBranch > 0 && freshBranch > activeBranch);
    assert.match(
      operator.slice(activeBranch, freshBranch),
      /resumeSingleCheckout/,
    );
    assert.doesNotMatch(
      operator.slice(activeBranch, freshBranch),
      /signedPickupRate/,
    );
    assert.match(
      operator.slice(
        freshBranch,
        operator.indexOf("const afterHistory", freshBranch),
      ),
      /signedPickupRate/,
    );
  });
});

it("Buy Now shares the cart recovery budget and refuses reads when exhausted", async () => {
  const subject = singleResumeRouteFixture({ session, allow: key => key === "resume:clerk-buyer" });
  assert.equal((await subject.get()).status, 200);
  let reads = 0;
  const denied = singleResumeRouteFixture({ allow: () => false, retrieve: async () => { reads++; return session; } });
  assert.equal((await denied.get()).status, 429);
  assert.equal(reads, 0);
  assert.equal(denied.state.listingReads, 0);
});

it("only the verified open Buy Now form can indicate pickup, without returning private delivery fields", async () => {
  const pickup = { ...session, metadata: {
    ...session.metadata, selectedRateObjectId: "pickup", quotedToLine1: "Private street", quotedToPhone: "5550000",
  } };
  const subject = singleResumeRouteFixture({ session: pickup });
  const body = await (await subject.get()).json();
  assert.equal(body.pickup, true);
  assert.doesNotMatch(JSON.stringify(body), /Private street|5550000|quotedTo|selectedRateObjectId/);
  for (const payment_status of ["paid", "unpaid"]) {
    const terminal = singleResumeRouteFixture({ session: { ...pickup, status: "complete", payment_status } });
    assert.doesNotMatch(JSON.stringify(await (await terminal.get()).json()), /pickup|secret_|Private street|5550000/);
  }
});
