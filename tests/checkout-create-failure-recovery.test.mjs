import assert from "node:assert/strict";
import test from "node:test";
import Stripe from "stripe";
import { Redis } from "@upstash/redis";
import * as lockState from "../src/lib/checkoutLockState.ts";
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
  for (const [reason, change] of [
    ["wrong currency", s => ({ ...s, currency: "eur" })],
    ["wrong items amount", s => ({ ...s, amount_subtotal: 4999 })],
    ["wrong shipping amount", s => ({ ...s, shipping_cost: { amount_subtotal: 499 } })],
    ["missing expiry", s => ({ ...s, expires_at: undefined })],
    ["expired", s => ({ ...s, expires_at: 1 })],
    ["extended expiry", s => ({ ...s, expires_at: s.expires_at + 600 })],
    ...Object.entries({
      selectedRateObjectId: "local_pickup", quotedShippingAmountCents: "0",
      quotedToLine2: "Other", quotedToPostalCode: "12345", quotedShipToState: "IL",
      giftWrappingPriceCents: "900", giftWrapping: "true", itemsSubtotalCents: "1",
      otherMakersInCart: "true",
    }).map(([field, value]) => [field, s => ({ ...s, metadata: { ...s.metadata, [field]: value } })]),
  ]) {
    test(label + " withholds a new form with changed terms: " + reason, async () => {
      const { post, state } = fixture(path, { createSession: change });
      const response = await post();
      assert.equal("clientSecret" in await response.json(), false);
      assert.equal(response.status, 500);
      assert.deepEqual([state.binds, state.ready, state.expired, state.aborts, state.restores],
        [0, 0, ["cs_test_example"], 1, 0]);
      assert.deepEqual(state.released, [["lock", "owner"]]);
    });
  }

  test(label + " accepts reordered metadata with empty optional fields omitted", async () => {
    const { post } = fixture(path, { createSession: s => ({ ...s,
      metadata: Object.fromEntries(Object.entries(s.metadata).reverse().filter(([, value]) => value !== "")),
    }) });
    const response = await post();
    assert.equal(response.status, 200);
    assert.ok((await response.json()).clientSecret);
  });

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

  test(label + " matches wrap once and allows separately calculated tax", async () => {
    const opts = { listingOverrides: { seller: { offersGiftWrapping: true, giftWrappingPriceCents: 700 } } };
    for (const subtotal of [5700, 5000, 6400]) {
      const { state, post } = fixture(path, { ...opts, createSession: s => ({
        ...s, amount_subtotal: subtotal, amount_total: subtotal + 500 + 400,
        shipping_cost: { amount_subtotal: 500, amount_total: 540 },
      }) });
      const response = await post({ giftWrapping: true });
      assert.equal(state.metadata.giftWrappingPriceCents, "700");
      assert.equal(response.status, subtotal === 5700 ? 200 : 500);
      assert.equal(state.ready, subtotal === 5700 ? 1 : 0);
    }
  });

  test(label + " validates the installed Stripe client's encoded form, including gift text", async () => {
    const requests = [];
    const httpClient = Stripe.createFetchHttpClient(async (_url, { method, body }) => {
      requests.push(method);
      const values = new URLSearchParams(body);
      const metadata = {};
      for (const [key, value] of values) {
        const match = /^metadata\[([^\]]+)\]$/.exec(key);
        if (match && value !== "") metadata[match[1]] = value;
      }
      return Response.json({
        id: "cs_test_local", object: "checkout.session", client_secret: "cs_test_local_secret_xyz",
        mode: values.get("mode"), ui_mode: values.get("ui_mode"), livemode: false, status: "open",
        payment_status: "unpaid", expires_at: Number(values.get("expires_at")), metadata,
        currency: values.get("line_items[0][price_data][currency]"), amount_subtotal: null, shipping_cost: null,
      });
    });
    const stripe = new Stripe("local_fixture", { httpClient });
    const { post, state } = fixture(path, {
      createSession: (_session, params, options) => stripe.checkout.sessions.create(params, options),
    });
    const giftNote = "Mamá + Dad & Co. 🎁";
    const response = await post({ giftNote });
    assert.deepEqual(requests, ["POST"]);
    assert.equal(response.status, 200);
    assert.equal(state.metadata.giftNote, giftNote);
    assert.equal((await response.json()).sessionId, "cs_test_local");
    assert.match(state.formHash, /^[A-Za-z0-9_-]{43}$/);
  });

  test(label + " distinguishes a disconnect before publication from a lost ready response", async () => {
    for (const boundary of ["destinationCheck", "markReady"]) {
      const controller = new AbortController();
      const published = boundary === "markReady";
      const { post, state } = fixture(path, {
        signal: controller.signal,
        [boundary]: async () => { controller.abort(); return true; },
      });
      const response = await post();
      assert.equal(response.status, 409);
      assert.equal((await response.json()).clientSecret, undefined);
      assert.deepEqual([state.binds, state.ready, state.expired, state.restores],
        published ? [1, 1, [], 0] : [1, 0, ["cs_test_example"], 1]);
    }
  });

  test(label + " leaves an uncertain expiry for repair even when the form was rejected", async () => {
    for (const expireSession of [
      s => ({ ...s, status: "complete", payment_status: "paid" }),
      s => ({ ...s, status: "expired", id: "cs_test_other" }),
      () => { throw new Error("timeout"); },
    ]) {
      const { post, state } = fixture(path, { createSession: s => ({ ...s, expires_at: undefined }), expireSession });
      assert.equal((await post()).status, 500);
      assert.deepEqual([state.expired, state.binds, state.ready, state.aborts, state.restores, state.released],
        [["cs_test_example"], 0, 0, 0, 0, []]);
    }
  });

  for (const boundary of ["destinationCheck", "markReady"]) {
    test(label + " never returns a new form after a slow " + boundary, async t => {
      t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
      const { post, state } = fixture(path, {
        [boundary]: async () => { t.mock.timers.tick(51_000); return true; },
      });
      const response = await post();
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, "CHECKOUT_HELD");
      assert.deepEqual([state.binds, state.ready, state.expired, state.aborts, state.restores, state.released],
        [1, boundary === "markReady" ? 1 : 0, [], 0, 0, []]);
    });
  }

  for (const timing of ["existingLock", "racedLock"]) {
    test(label + " " + timing + " checks the provider before releasing a cached payment", async () => {
      const payloadHash = () => "A".repeat(32);
      const lock = { state: "ready", sessionId: "cs_test_saved", clientSecret: "cs_test_saved_secret_x",
        payloadHash: payloadHash(), reservationId: "reservation" };
      for (const [state, change, code] of [
        ["open", s => s, "open"],
        ["expired", s => ({ ...s, status: "expired" })],
        ["stale clock", s => ({ ...s, expires_at: 1 })],
        ["missing reservation", s => ({ ...s, metadata: { ...s.metadata, checkoutReservationId: undefined } })],
        ["missing deadline", s => ({ ...s, expires_at: undefined })],
        ["paid", s => ({ ...s, status: "complete", payment_status: "paid", client_secret: null }), "CHECKOUT_PAID"],
        ["processing", s => ({ ...s, status: "complete", client_secret: null }), "CHECKOUT_PROCESSING"],
        ["lost", () => { throw new Error("provider failure"); }],
        ["wrong id", s => ({ ...s, id: "cs_test_other" })],
        ["wrong secret", s => ({ ...s, client_secret: "cs_test_saved_secret_other" })],
        ["live", s => ({ ...s, livemode: true })],
        ["wrong mode", s => ({ ...s, mode: "setup" })],
        ["hosted", s => ({ ...s, ui_mode: "hosted" })],
        ["inconsistent", s => ({ ...s, payment_status: "paid" })],
        ...["buyerId", "checkoutReservationId", "checkoutPayloadHash", "checkoutLockKey",
          "sellerStripeAccountId", "sellerId", "listingId", "cartId", "checkoutGroupId"].map(key =>
          [key, s => ({ ...s, metadata: { ...s.metadata, [key]: "other" } })]),
      ]) {
        const f = fixture(path, { [timing]: lock, payloadHash, retrieveSession: change });
        const result = await f.post();
        const data = await result.json();
        assert.equal(result.status, code === "open" ? 200 : 409, state);
        if (code === "open") assert.deepEqual(data, { clientSecret: lock.clientSecret, sessionId: lock.sessionId, reused: true });
        else {
          assert.doesNotMatch(JSON.stringify(data), /secret|provider failure|reservation|acct_/i, state);
          if (code) assert.equal(data.code, code, state);
          assert.equal(data.sessionId, code ? lock.sessionId : undefined, state);
        }
        assert.equal(f.state.lookups.length, 1, state);
        const [lookup] = f.state.lookups;
        assert.equal(lookup.id, lock.sessionId);
        assert.equal(lookup.maxNetworkRetries, 0);
        assert.ok(lookup.timeout > 0 && lookup.timeout <= 5000);
        assert.deepEqual([f.state.reservations, f.state.createCalls, f.state.expired, f.state.released], [0, 0, [], []]);
      }
    });
  }

  test(label + " publishes the reservation and verifies it on the next attempt", async () => {
    let lock;
    const { markCheckoutLockReady } = loadWithStubs("src/lib/checkoutSessionLock.ts", {
      "@/lib/ratelimit": { redis: { createScript: () => ({
        eval: async (_keys, args) => { lock = JSON.parse(args[2]); return 1; },
      }) } },
      "@/lib/checkoutLockState": { CHECKOUT_LOCK_TTL_SECONDS: 1920 },
    });
    const payloadHash = () => "a".repeat(32);
    let form;
    const first = fixture(path, { payloadHash, markReady: markCheckoutLockReady, createSession: s => (form = s) });
    assert.equal((await first.post()).status, 200);
    assert.equal(lock.reservationId, "reservation");
    assert.equal(lock.reservationId, first.state.metadata.checkoutReservationId);
    assert.equal(first.state.lookups.length, 0);
    const retry = fixture(path, {
      payloadHash, existingLock: lock,
      retrieveSession: () => ({ ...form,
        metadata: Object.fromEntries(Object.entries(form.metadata).reverse().filter(([, value]) => value !== "")),
      }),
    });
    const reply = await retry.post();
    assert.equal(reply.status, 200);
    assert.equal((await reply.json()).reused, true);
    assert.equal(retry.state.createCalls, 0);
    assert.equal(retry.state.lookups.length, 1);
    assert.match(lock.formHash, /^[A-Za-z0-9_-]{43}$/);
    assert.doesNotMatch(JSON.stringify(lock), /Main|Austin|78701|quotedTo|giftNote/);
    for (const [modifications, code] of [
      [{ metadata: { ...form.metadata, selectedRateObjectId: "local_pickup" } }, "CHECKOUT_HELD"],
      [{ metadata: { ...form.metadata, quotedShippingAmountCents: "0" } }, "CHECKOUT_HELD"],
      [{ currency: "eur" }, "CHECKOUT_HELD"],
      [{ amount_subtotal: 2500 }, "CHECKOUT_HELD"],
      [{ shipping_cost: { amount_subtotal: 27 } }, "CHECKOUT_HELD"],
      [{ expires_at: form.expires_at + 1 }, "CHECKOUT_HELD"],
      [{ expires_at: 1, status: "complete", payment_status: "paid" }, "CHECKOUT_PAID"],
      [{ expires_at: 1, status: "complete", payment_status: "unpaid" }, "CHECKOUT_PROCESSING"],
    ]) {
      for (const timing of ["existingLock", "racedLock"]) {
        const f = fixture(path, { [timing]: lock, payloadHash, retrieveSession: () => ({ ...form, ...modifications }) });
        const result = await f.post();
        assert.equal(result.status, 409);
        const body = await result.json();
        assert.equal(body.code, code);
        assert.equal(body.clientSecret, undefined);
        assert.deepEqual([f.state.expired, f.state.createCalls, f.state.aborts, f.state.released], [[], 0, 0, []]);
      }
    }
  });

  test(label + " does not send a reused payment after the last database check exceeds the deadline", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
    const payloadHash = () => "a".repeat(32);
    const f = fixture(path, {
      existingLock: { state: "ready", payloadHash: payloadHash(), sessionId: "cs_test_saved",
        clientSecret: "cs_test_saved_secret_x", reservationId: "reservation" },
      payloadHash,
      destinationCheck: async () => { t.mock.timers.tick(61_000); return true; },
    });
    const reply = await f.post();
    assert.equal(reply.status, 409);
    assert.equal((await reply.json()).code, "CHECKOUT_HELD");
    assert.equal(f.state.lookups.length, 1);
    assert.equal(f.state.createCalls, 0);
    assert.deepEqual(f.state.expired, []);
  });

  if (label === "cart") {
    test("the buyer's existing hold is recoverable when it took the last units", async () => {
      for (const stockQuantity of [0, 1]) {
        const f = fixture(path, { listingOverrides: { stockQuantity }, itemOverrides: { quantity: 2 },
          existingLock: { state: "ready", payloadHash: "A".repeat(32),
            sessionId: "cs_test_held", clientSecret: "cs_test_held_secret_x" } });
        const result = await f.post();
        assert.equal(result.status, 409);
        assert.equal((await result.json()).code, "CHECKOUT_HELD");
        assert.deepEqual([f.state.reservations, f.state.createCalls, f.state.lookups, f.state.released], [0, 0, [], []]);
      }
    });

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

  for (const outcome of ["replayed", "reply lost", "malformed reply"]) {
    test(label + " preserves a possibly published form after Redis " + outcome, async t => {
      let form;
      const payloadHash = () => "a".repeat(32);
      const redis = new Redis({ url: "https://checkout.invalid", token: "local", retry: { retries: 1, backoff: () => 0 } });
      // Run the installed client. Lose the first HTTP response after the
      // simulated write and verify that its retry uses the same Lua arguments.
      const writes = [];
      t.mock.method(globalThis, "fetch", async (_url, init) => {
        writes.push(JSON.parse(init.body));
        if (writes.length === 1 || outcome === "reply lost") throw new Error("Connection lost " + init.body);
        return Response.json([{ result: outcome === "replayed" ? 2 : null }]);
      });
      const { markCheckoutLockReady } = loadWithStubs("src/lib/checkoutSessionLock.ts", {
        "@/lib/ratelimit": { redis },
        "@/lib/checkoutLockState": lockState,
      });
      const { state, post } = fixture(path, {
        payloadHash, markReady: markCheckoutLockReady, createSession: s => (form = s),
      });
      const result = await post();
      assert.equal(result.status, 409);
      assert.equal(writes.length, 2);
      assert.deepEqual(writes[0], writes[1]);
      const [command] = writes[0];
      assert.equal(command[1], lockState.MARK_CHECKOUT_LOCK_READY_SCRIPT);
      const lock = JSON.parse(command[6]);
      assert.deepEqual([state.expired, state.released, state.aborts, state.restores], [[], [], 0, 0]);
      assert.doesNotMatch(JSON.stringify(state.warnings), /cs_test|clientSecret|ownerToken|formHash/);
      const body = await result.json();
      assert.equal(body.code, "CHECKOUT_HELD");
      assert.equal(body.clientSecret, undefined);

      const next = fixture(path, { existingLock: lock, payloadHash, retrieveSession: () => form });
      const recovered = await next.post();
      assert.equal(recovered.status, 200);
      assert.deepEqual(await recovered.json(), { sessionId: lock.sessionId, clientSecret: lock.clientSecret, reused: true });
      assert.deepEqual([next.state.createCalls, next.state.lookups.length], [0, 1]);
    });
  }

  const lost = async () => { throw new Error("reply lost"); };
  for (const [failure, options, bound, status] of [
    ["payout changed before publication", { destinationCheck: async () => false }, true, 409],
    ["binding rejected", { bindSession: async () => false }, false, 409],
    ["binding reply lost", { bindSession: lost }, false, 500],
    ["ready rejected", { markReady: async () => false }, true, 409],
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
      const bound = fixture(path, { markReady: async () => false, restore: async () => ({ result, checkoutLockKey: null }) });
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
  test(`${path}: a preparing lock cannot rule out a payment`, async () => {
    const subject = fixture(path, {
      existingLock: { state: "preparing", payloadHash: "other", ownerToken: "token", createdAt: 1 },
    });
    const response = await subject.post();
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "CHECKOUT_HELD");
    assert.equal(subject.state.lookups.length, 0);
  });

  test(`${path}: a reservation still active after its lock expired is a 409, not a 500`, async () => {
    const subject = fixture(path, { reserveError: Object.assign(new Error("duplicate"), { sqlState: "23505" }) });
    const response = await subject.post();
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "CHECKOUT_HELD");
    assert.equal(subject.state.lookups.length, 0);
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
