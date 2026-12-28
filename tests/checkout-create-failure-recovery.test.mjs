import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { checkoutRouteFixture as fixture } from "./helpers/checkout-route-fixture.mjs";
import { stripeRefusedCheckoutSessionCreate } from "../src/lib/checkoutLockState.ts";

const refused = (type, statusCode = 400, headers = {}) =>
  Object.assign(new Error("refused"), { type, statusCode, headers });

for (const [label, path, maxDurationMs] of [
  ["Buy Now", "src/app/api/cart/checkout/single/route.ts", 60_000],
  ["cart", "src/app/api/cart/checkout-seller/route.ts", 60_000],
]) {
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

  const reviewCode = label === "cart" ? "CART_CHANGED" : "LISTING_CHANGED";
  test(`${label}: snapshot changes use the review response before creating a payment`, async () => {
    const expected = label === "cart"
      ? "Your cart changed while checkout was starting. Review it and try again."
      : "This listing changed while checkout was starting. Review it and try again.";
    const conflict = { driverAdapterError: { name: "DriverAdapterError", cause: { originalCode: "40001" } } };
    for (const [message, meta, status] of [
      ["Checkout source snapshot changed", conflict, 409],
      ["Checkout source snapshot changed", { code: "40001" }, 409],
      ["Checkout source witness changed", conflict, 409],
      ["Checkout source snapshot changed", { code: "42501" }, 500],
      ["Checkout source snapshot persistence failed", conflict, 500],
    ]) {
      const reserveError = new Prisma.PrismaClientKnownRequestError(`Raw query failed. Message: ${message}`, {
        code: "P2010", clientVersion: "test", meta,
      });
      const { post, state } = fixture(path, { reserveError });
      const response = await post();
      assert.equal(response.status, status, message);
      assert.deepEqual(await response.json(), {
        ...(status === 409 ? { code: reviewCode } : {}),
        error: status === 409 ? expected : "Server error creating checkout session",
      });
      assert.deepEqual([state.reservations, state.createCalls, state.aborts], [0, 0, 0]);
      if (status === 409) assert.equal(state.lockReleases, 1);
    }
  });

  const unavailable = label === "cart"
    ? "Cart checkout contains an unavailable item"
    : "Single checkout listing is unavailable";
  const changed = label === "cart"
    ? "Your cart changed while checkout was starting. Review it and try again."
    : "This listing changed while checkout was starting. Review it and try again.";
  const adapter = (originalMessage, originalCode = "23514") => ({
    driverAdapterError: { name: "DriverAdapterError", cause: { kind: "postgres", originalCode, originalMessage } },
  });
  async function checkReservationFailure(meta, expectedStatus, publicMessage, text = unavailable, code = "P2010") {
    const reserveError = new Prisma.PrismaClientKnownRequestError(`Raw query failed. Message: ${text}`, {
      code, clientVersion: "test", meta,
    });
    const { post, state } = fixture(path, { reserveError });
    const response = await post();
    assert.equal(response.status, expectedStatus);
    assert.deepEqual(await response.json(), expectedStatus === 409
      ? { code: reviewCode, error: publicMessage }
      : { error: publicMessage });
    assert.deepEqual([state.reservations, state.createCalls, state.aborts], [0, 0, 0]);
    if (expectedStatus !== 500) assert.equal(state.lockReleases, 1);
  }

  test(`${label}: missing source before reservation also asks for a fresh review`, async () => {
    const { post, state } = fixture(path, { snapshotAvailable: false });
    const response = await post();
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { code: reviewCode, error: changed });
    assert.deepEqual([state.reservations, state.createCalls, state.aborts, state.lockReleases], [0, 0, 0, 1]);
  });

  test(`${label}: known reservation unavailability asks for review before payment`, async () => {
    await checkReservationFailure(adapter(unavailable), 409, changed);
    await checkReservationFailure({ code: "23514", message: unavailable }, 409, changed);
  });

  test(`${label}: unrelated and ambiguous refusals keep the generic error`, async () => {
    const other = label === "cart"
      ? "Single checkout listing is unavailable" : "Cart checkout contains an unavailable item";
    for (const [meta, text = unavailable, code] of [
      [adapter(other), other],
      [adapter("check constraint failed"), "Checkout source witness changed"],
      [{ driverAdapterError: { name: "DriverAdapterError", cause: { kind: "sqlite", originalCode: "23514", originalMessage: unavailable } } }],
      [adapter(undefined)],
      [adapter("Checkout source snapshot changed"), "Checkout source snapshot changed"],
      [adapter("Checkout source snapshot is invalid"), "Checkout source snapshot is invalid"],
      [adapter("Cart checkout has no items for seller"), "Cart checkout has no items for seller"],
      [adapter("Single checkout seller is unavailable"), "Single checkout seller is unavailable"],
      [adapter(unavailable + " during persistence"), unavailable + " during persistence"],
      [adapter("other constraint: " + unavailable)],
      [adapter(unavailable, "42501")],
      [{ code: "23514" }],
      [{ code: "23514", message: "check constraint failed" }],
      [{ ...adapter(unavailable, "42501"), code: "23514" }],
      [{ ...adapter(unavailable), code: "42501" }],
      [adapter(unavailable), unavailable, "P2002"],
    ]) {
      await checkReservationFailure(meta, 500, "Server error creating checkout session", text, code);
    }
  });

  test(`${label}: stock shortage still has its own response`, async () => {
    const shortage = "Checkout stock is unavailable";
    await checkReservationFailure(adapter(shortage), 400,
      label === "cart" ? "One or more items do not have enough stock." : "Not enough stock available for this item.",
      shortage);
  });

  test(`${label}: a hung Stripe call fails inside the route's time limit`, async () => {
    const subject = fixture(path);
    assert.equal((await subject.post()).status, 200);
    const { timeout, maxNetworkRetries, idempotencyKey } = subject.state.createOptions;
    assert.ok(timeout * (maxNetworkRetries + 1) < maxDurationMs);
    assert.ok(idempotencyKey);
  });

  test(`${label}: post-create cleanup bounds Stripe expiry inside the route deadline`, async () => {
    const subject = fixture(path, { bindSession: async () => false });
    const response = await subject.post();
    assert.equal(response.status, 409);
    assert.equal(subject.state.expireOptions.length, 1);
    const options = subject.state.expireOptions[0];
    assert.equal(options.maxNetworkRetries, 0);
    assert.ok(options.timeout >= 250 && options.timeout <= 5_000);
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

for (const [label, path] of [
  ["Buy Now", "src/app/api/cart/checkout/single/route.ts"],
  ["cart", "src/app/api/cart/checkout-seller/route.ts"],
]) {
  test(`${label}: two checkouts at once share one payment, never two`, async () => {
    const ready = { state: "ready", payloadHash: "hash", clientSecret: "secret", sessionId: "cs_other" };
    const same = fixture(path, { racedLock: ready });
    const reply = await same.post();
    assert.equal(reply.status, 200);
    const body = await reply.json();
    assert.deepEqual([body.sessionId, body.clientSecret, body.reused], ["cs_other", "secret", true]);
    assert.deepEqual([same.state.reservations, same.state.createCalls], [0, 0]);
    // Different details, unfinished, incomplete or already gone: never hand over that payment.
    for (const racedLock of [null, { ...ready, payloadHash: "other" }, { ...ready, state: "preparing" },
      { ...ready, clientSecret: null }, { ...ready, sessionId: null }]) {
      const other = fixture(path, { racedLock });
      const refusedReply = await other.post();
      assert.equal(refusedReply.status, 409);
      assert.equal((await refusedReply.json()).clientSecret, undefined);
      assert.deepEqual([other.state.reservations, other.state.createCalls, other.state.lockReleases], [0, 0, 0]);
    }
  });
}
