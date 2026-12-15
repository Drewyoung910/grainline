import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as repair from "../src/lib/checkoutStockReservationRepairState.ts";
import { checkoutRouteFixture as fixture } from "./helpers/checkout-route-fixture.mjs";
import { stripeRefusedCheckoutSessionCreate } from "../src/lib/checkoutLockState.ts";

const refused = (type, statusCode = 400, headers = {}) =>
  Object.assign(new Error("refused"), { type, statusCode, headers });

for (const [label, path, maxDurationMs] of [
  ["Buy Now", "src/app/api/cart/checkout/single/route.ts", 60_000],
  ["cart", "src/app/api/cart/checkout-seller/route.ts", 60_000],
]) {
  for (const timing of ["existingLock", "racedLock"]) {
    test(`${label}: ${timing} only reuses the secret for the exact session`, async () => {
      const payloadHash = () => "A".repeat(32);
      const ready = { state: "ready", payloadHash: payloadHash(), sessionId: "cs_test_saved" };
      for (const [clientSecret, ok] of [["cs_test_saved_secret_x", true], ["cs_test_other_secret_x", false],
        ["cs_test_saved_secret_%2G", false], [42, false]]) {
        const subject = fixture(path, { payloadHash, [timing]: { ...ready, clientSecret } });
        const response = await subject.post();
        assert.equal(response.status, ok ? 200 : 409);
        assert.equal((await response.json()).clientSecret, ok ? clientSecret : undefined);
        assert.equal(subject.state.lockReads, timing === "racedLock" ? 2 : 1);
        assert.deepEqual([subject.state.reservations, subject.state.createCalls, subject.state.released], [0, 0, []]);
      }
    });
  }

  if (label === "cart") {
    test("a made-to-order cart has no empty stock metadata to drop on creation or expiry", async () => {
      const f = fixture(path, { listingType: "MADE_TO_ORDER", markReady: async () => false });
      assert.equal((await f.post()).status, 409);
      assert.equal(Object.hasOwn(f.state.metadata, "reservedStock"), false);
      assert.deepEqual([f.state.binds, f.state.restores], [1, 1]);
    });

    for (const timing of ["existingLock", "racedLock"]) {
      test(`cart: ${timing} identifies a prior-build payment without returning its secret`, async () => {
        const subject = fixture(path, {
          [timing]: { state: "ready", payloadHash: "A".repeat(32), sessionId: "cs_test_old", clientSecret: "cs_test_old_secret_x" },
          payloadHash: () => "B".repeat(32),
        });
        const response = await subject.post();
        const data = await response.json();
        assert.equal(response.status, 409);
        assert.equal(data.code, "CHECKOUT_HELD");
        assert.equal(data.clientSecret, undefined);
        assert.deepEqual([subject.state.reservations, subject.state.createCalls, subject.state.released], [0, 0, []]);
      });
    }
  }

  test(`${label}: when Stripe refuses the session, the stock and lock come back at once`, async () => {
    const subject = fixture(path, {
      createSession: async () => {
        throw refused("StripeInvalidRequestError");
      },
    });
    const response = await subject.post();
    assert.equal(response.status, 500);
    assert.equal(subject.state.aborts, 1);
    assert.equal(subject.state.lockReleases, 1);
  });

  test(`${label}: when Stripe's answer is lost, a session may exist, so the hold stays`, async () => {
    const subject = fixture(path, {
      createSession: async () => {
        throw Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" });
      },
    });
    const response = await subject.post();
    assert.equal(response.status, 500);
    assert.equal(subject.state.aborts, 0);
    assert.equal(subject.state.lockReleases, 0);
  });

  test(`${label}: a mismatched creation reply cannot be bound, cancelled or sent to a buyer`, async () => {
    for (const createSession of [
      s => ({ ...s, status: "complete" }),
      s => ({ ...s, payment_status: "paid" }),
      s => ({ ...s, id: "invalid" }),
      s => ({ ...s, ui_mode: "hosted" }),
      ...["buyerId", "sellerId", "sellerStripeAccountId", "listingId", "cartId", "checkoutGroupId", "reservedStock"].map(
        key => s => ({ ...s, metadata: { ...s.metadata, [key]: "other" } }),
      ),
      s => ({ ...s, metadata: null }),
      s => ({ ...s, livemode: true }),
    ]) {
      const { post, state } = fixture(path, { createSession });
      const response = await post();
      assert.equal(response.status, 500);
      assert.equal("clientSecret" in await response.json(), false);
      assert.deepEqual([state.binds, state.ready, state.expired, state.aborts, state.restores, state.released],
        [0, 0, [], 0, 0, []]);
    }
  });

  test(`${label}: invalid embedded secret cancels only a verified checkout`, async () => {
    for (const secret of [null, "cs_test_other_secret_y"]) {
      const { post, state } = fixture(path, { createSession: s => ({ ...s, client_secret: secret }) });
      assert.equal((await post()).status, 500);
      assert.deepEqual(state.expired, ["cs_test_example"]);
      assert.deepEqual([state.binds, state.ready, state.aborts, state.restores], [0, 0, 1, 0]);
      assert.deepEqual(state.released, [["lock", "owner"]]);
    }
  });

  const lost = async () => { throw new Error("reply lost"); };
  for (const [failure, options, bound, status] of [
    ["payout changed before publication", { destinationCheck: async () => false }, true, 409],
    ["binding rejected", { bindSession: async () => false }, false, 409],
    ["binding reply lost", { bindSession: lost }, false, 500],
    ["ready rejected", { markReady: async () => false }, true, 409],
    ["ready reply lost", { markReady: lost }, true, 409],
  ]) {
    test(`${label}: ${failure} only releases the exact expired unpaid checkout`, async () => {
      const { state, post } = fixture(path, options);
      const response = await post();
      assert.equal(response.status, status);
      assert.equal("clientSecret" in await response.json(), false);
      assert.deepEqual(state.expired, ["cs_test_example"]);
      assert.ok(state.expireOptions.timeout > 0 && state.expireOptions.timeout <= 5000);
      assert.equal(state.expireOptions.maxNetworkRetries, 0);
      assert.equal(state.aborts, bound ? 0 : 1);
      assert.equal(state.restores, bound ? 1 : 0);
      assert.deepEqual(state.released, [
        ...(bound ? [["lock", "cs_test_example"]] : []),
        ["lock", "owner"],
      ]);
    });

    test(`${label}: ${failure} retains stock and both locks on ambiguous expiry`, async () => {
      for (const [name, expireSession] of [
        ["paid", s => ({ ...s, status: "expired", payment_status: "paid" })],
        ["processing", s => ({ ...s, status: "complete" })],
        ["open", s => s],
        ["unknown", s => ({ ...s, status: "expired", payment_status: null })],
        ["wrong session", s => ({ ...s, status: "expired", id: "cs_test_other" })],
        ["wrong mode", s => ({ ...s, status: "expired", mode: "setup" })],
        ["wrong environment", s => ({ ...s, status: "expired", livemode: true })],
        ["missing metadata", s => ({ ...s, status: "expired", metadata: null })],
        ...["buyerId", "sellerId", "sellerStripeAccountId", "checkoutPayloadHash", "checkoutReservationId",
          "checkoutLockKey", "listingId", "cartId", "checkoutGroupId", "reservedStock"].map(key =>
          [key, s => ({ ...s, status: "expired", metadata: { ...s.metadata, [key]: "other" } })]),
        ["missing reply", () => null],
        ["network error", lost],
      ]) {
        const { state, post } = fixture(path, { ...options, expireSession });
        const response = await post();
        assert.equal(response.status, status, name);
        assert.equal("clientSecret" in await response.json(), false, name);
        assert.deepEqual(state.expired, ["cs_test_example"], name);
        assert.deepEqual([state.aborts, state.restores, state.released], [0, 0, []], name);
      }
    });
  }

  test(`${label}: late creation failure leaves a verified session for recovery without another provider call`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
    const f = fixture(path, { markReady: async () => { t.mock.timers.tick(51_000); return false; } });
    assert.equal((await f.post()).status, 409);
    assert.deepEqual(f.state.expired, []);
    assert.deepEqual([f.state.aborts, f.state.restores, f.state.released], [0, 0, []]);
    assert.ok(f.state.warnings.some(([, c]) => c.tags.source === "checkout_outer_error_reservation_retained"));
  });

  test(`${label}: missing or retained database transitions never release the preparing lock`, async () => {
    for (const result of ["absent", "retained"]) {
      const unbound = fixture(path, { bindSession: lost, abort: async () => ({ result }) });
      assert.equal((await unbound.post()).status, 500);
      assert.equal(unbound.state.aborts, 1);
      assert.deepEqual(unbound.state.released, []);
      const bound = fixture(path, { markReady: lost, restore: async () => ({ result, checkoutLockKey: null }) });
      assert.equal((await bound.post()).status, 409);
      assert.equal(bound.state.restores, 1);
      assert.deepEqual(bound.state.released, []);
    }
  });

  test(`${label}: failed database restoration never repeats expiry or unlocks`, async () => {
    const { state, post } = fixture(path, { markReady: async () => false, restore: lost });
    assert.equal((await post()).status, 409);
    assert.deepEqual(state.expired, ["cs_test_example"]);
    assert.equal(state.restores, 1);
    assert.deepEqual(state.released, []);
  });

  test(`${label}: a listing edited while checkout waited releases the lock before payment`, async () => {
    const unavailable = label === "cart" ? "Cart checkout contains an unavailable item" : "Single checkout listing is unavailable";
    for (const [message, sqlState, expected] of [
      [unavailable, "23514", 409],
      ["Checkout source witness changed", "40001", 409],
      ["Checkout source snapshot changed", "40001", 409],
      ["Checkout source snapshot persistence failed", "40001", 500],
      ["Checkout stock is unavailable", "23514", 400],
      [unavailable, "42501", 500],
      ["Checkout source snapshot is invalid", "23514", 500],
    ]) {
      const reserveError = Object.assign(new Error(`Raw query failed. Message: ${message}`), {
        name: "PrismaClientKnownRequestError", clientVersion: "7", code: "P2010",
        meta: { driverAdapterError: { name: "DriverAdapterError", cause: { originalCode: sqlState } } },
      });
      const { post, state } = fixture(path, { reserveError });
      const response = await post();
      assert.equal(response.status, expected);
      const body = await response.json();
      if (expected === 409) assert.equal(body.code, label === "cart" ? "CART_CHANGED" : "LISTING_CHANGED");
      assert.equal(body.clientSecret, undefined);
      assert.equal(state.reservations + state.createCalls + state.binds + state.aborts, 0);
      assert.equal(state.lockReleases, 1);
    }
  });

  test(`${label}: a hung Stripe call fails inside the route's time limit`, async () => {
    const subject = fixture(path);
    assert.equal((await subject.post()).status, 200);
    const { timeout, maxNetworkRetries, idempotencyKey } = subject.state.createOptions;
    assert.ok(timeout * (maxNetworkRetries + 1) < maxDurationMs);
    assert.ok(idempotencyKey);
  });
}

for (const path of ["src/app/api/cart/checkout/single/route.ts", "src/app/api/cart/checkout-seller/route.ts"]) {
  test(`${path}: a lock with no session says the last checkout didn't start`, async () => {
    const subject = fixture(path, {
      existingLock: { state: "preparing", payloadHash: "other", ownerToken: "token", createdAt: 1 },
    });
    const response = await subject.post();
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "Your last checkout didn't start. Try again in a few minutes.");
  });

  test(`${path}: a reservation still active after its lock expired is a 409, not a 500`, async () => {
    const subject = fixture(path, { reserveError: Object.assign(new Error("duplicate"), { sqlState: "23505" }) });
    const response = await subject.post();
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "Your last checkout didn't start. Try again in a few minutes.");
  });
}

test("only a 400 or 404 rejection counts as creating nothing", () => {
  assert.equal(stripeRefusedCheckoutSessionCreate(refused("StripeInvalidRequestError", 400)), true);
  assert.equal(stripeRefusedCheckoutSessionCreate(refused("StripeInvalidRequestError", 404)), true);
  for (const error of [
    refused("StripeInvalidRequestError", 400, { "stripe-should-retry": "true" }),
    refused("StripeInvalidRequestError", 409),
    refused("StripeRateLimitError", 429),
    refused("StripeConnectionError", undefined),
    refused("StripeAPIError", 500),
    refused("StripeIdempotencyError", 400),
    new Error("no type"),
    null,
  ]) {
    assert.equal(stripeRefusedCheckoutSessionCreate(error), false);
  }
});

test("creation cleanup checks its own reservation before asking the provider to expire anything", async () => {
  const calls = [];
  const metadata = {
    buyerId: "buyer", checkoutReservationId: "reservation", checkoutPayloadHash: "hash", checkoutLockKey: "lock",
    sellerId: "shop", sellerStripeAccountId: "acct_shop", listingId: "piece",
  };
  const { recoverFailedCheckoutCreation } = loadWithStubs("src/lib/checkoutStockRestore.ts", {
    "@/lib/checkoutStockReservationRepairState": repair,
    "@/lib/stripe": { stripe: { checkout: { sessions: { expire: async id => { calls.push(id); } } } } },
  });
  const attempt = {
    buyerId: "buyer", reservationId: "reservation", payloadHash: "hash", lockKey: "lock",
    ownerToken: "owner", route: "cart_checkout_single", deadline: Date.now() + 5000, bound: true,
    createAttempted: true, created: { sessionId: "cs_test_a", livemode: false, metadata },
  };
  for (const key of ["buyerId", "reservationId", "payloadHash", "lockKey"]) {
    await recoverFailedCheckoutCreation({ ...attempt, [key]: "other" });
  }
  assert.deepEqual(calls, []);
  await recoverFailedCheckoutCreation(attempt);
  assert.deepEqual(calls, ["cs_test_a"]);
});
