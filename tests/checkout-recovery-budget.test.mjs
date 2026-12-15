import test from "node:test";
import Stripe from "stripe";
import assert from "node:assert/strict";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as policy from "../src/lib/checkoutStockReservationRepairState.ts";
import * as concurrency from "../src/lib/concurrency.ts";
import { cronRunPartialIssueSummary } from "../src/lib/cronRunPartialIssues.ts";

const ids = Array.from({ length: 50 }, (_, i) => "cs_test_box" + i);
const snapshot = id => ({
  id, mode: "payment", livemode: false, status: "open", payment_status: "unpaid",
  metadata: { checkoutReservationId: "hold-" + id, buyerId: "buyer", sellerId: "shop-" + id },
});
const turn = () => new Promise(resolve => setImmediate(resolve));

const common = {
  "@/lib/checkoutRequest": await import("../src/lib/checkoutRequest.ts"),
  zod: await import("zod"),
  "@/lib/concurrency": concurrency,
  "@/lib/checkoutStockReservationRepairState": policy,
  "@/lib/privateResponse": await import("../src/lib/privateResponse.ts"),
  "@/lib/httpStatus": await import("../src/lib/httpStatus.ts"),
  "@/lib/requestBody": await import("../src/lib/requestBody.ts"),
  "@/lib/requestOriginGuard": await import("../src/lib/requestOriginGuard.ts"),
  "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
  "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
  "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
};

function fixture({ read = snapshot, expire = id => ({ ...snapshot(id), status: "expired" }),
  count = 50, alertFailure = false, client } = {}) {
  const calls = [], released = [], finalized = [], alerts = [];
  const claims = ids.slice(0, count).map(id => ({
    reservationId: "hold-" + id, repairGeneration: 2n, stripeSessionId: id,
  }));
  let active = 0, peak = 0;
  const watch = (name, act) => async (id, _params, options) => {
    calls.push({ name, id, options });
    peak = Math.max(peak, ++active);
    try {
      await turn();
      return await act(id);
    } finally { active--; }
  };
  const modules = {
    ...common,
    "@sentry/nextjs": {
      captureException(error, context) {
        alerts.push([error.message, context]);
        if (alertFailure) throw new Error("transport stopped");
      },
      captureMessage(message, context) {
        alerts.push([message, context]);
        if (alertFailure) throw new Error("transport stopped");
      },
    },
    "@/lib/stripe": { stripe: client ?? { checkout: { sessions: {
      retrieve: watch("read", read), expire: watch("expire", expire),
    } } } },
    "@/lib/checkoutStockReservationAuthority": {
      async claimStaleCheckoutStockReservations() { return claims; },
      async finalizeCheckoutStockReservationRepair(input) {
        finalized.push(input);
        return { result: input.outcome === "SESSION_EXPIRED_RESTORE" ? "restored" : "deferred" };
      },
    },
    "@/lib/checkoutStockRestore": {
      async restoreBuyerExpiredCheckoutStockOnce({ sessionId }) {
        released.push(sessionId);
        return "restored";
      },
    },
  };
  const { POST } = loadWithStubs("src/app/api/cart/checkout/rollback/route.ts", modules);
  const service = loadWithStubs("src/lib/checkoutStockRestore.ts", modules);
  return {
    calls, released, finalized, alerts, claims, peak: () => peak,
    repair: source => source === "cron" ? service.restoreStaleCheckoutStockReservations()
      : service.repairClaimedCheckoutStockReservations(claims, source),
    async cancel(sessionIds = ids.slice(0, 20), signal, headers) {
      const res = await POST(new Request("https://example.invalid/api/cart/checkout/rollback", {
        method: "POST", body: JSON.stringify({ sessionIds }), signal, headers,
      }));
      return { status: res.status, body: await res.json() };
    },
  };
}

function bounded(f) {
  assert.ok(f.peak() > 1 && f.peak() <= 4, "provider concurrency " + f.peak());
  for (const { options } of f.calls) {
    assert.ok(options?.timeout > 0 && options.timeout <= 5000);
    assert.equal(options.maxNetworkRetries, 0);
  }
}

test("twenty cancellations finish in request order even when the first shop is slow", async () => {
  const f = fixture({ read: async id => {
    if (id === ids[0]) for (let n = 0; n < 5; n++) await turn();
    return snapshot(id);
  } });
  const { status, body } = await f.cancel();
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.results.map(r => r.sessionId), ids.slice(0, 20));
  assert.equal(f.calls.length, 40);
  assert.equal(new Set(f.released).size, 20);
  bounded(f);
});

test("a lost cancellation and a broken error reporter cannot swallow other shops' outcomes", async () => {
  const f = fixture({ alertFailure: true, expire: id => {
    if (id === ids[0]) throw new Error("private-provider-body");
    if (id === ids[1]) return { ...snapshot(id), payment_status: "paid", status: "complete" };
    if (id === ids[2]) return { ...snapshot(id), status: "complete" };
    return { ...snapshot(id), status: "expired" };
  } });
  const { status, body } = await f.cancel(ids.slice(0, 4));
  assert.equal(status, 200);
  assert.deepEqual([...policy.checkoutRollbackOutcomes(ids.slice(0, 4), body).values()],
    ["unknown", "paid", "processing", "restored"]);
  assert.deepEqual(f.released, [ids[3]]);
  assert.doesNotMatch(JSON.stringify([body, f.alerts]), /private-provider-body/);
});

test("installed SDK uses the remaining time and does not retry a 503 on expiry", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const requests = [];
  const httpClient = Stripe.createFetchHttpClient(async (_url, { method }) => {
    if (method === "GET") {
      t.mock.timers.tick(44_600);
      return Response.json(snapshot(ids[0]));
    }
    return Response.json({ error: { message: "unavailable" } }, { status: 503 });
  });
  const send = httpClient.makeRequest.bind(httpClient);
  httpClient.makeRequest = (...args) => {
    const [, , path, method, , body, , timeout] = args;
    requests.push({ path, method, body, timeout });
    return send(...args);
  };
  const f = fixture({ client: new Stripe("local_fixture", { httpClient }) });
  const { body } = await f.cancel([ids[0]]);
  const path = "/v1/checkout/sessions/" + ids[0];
  assert.deepEqual(requests, [
    { path, method: "GET", body: "", timeout: 5000 },
    { path: path + "/expire", method: "POST", body: "", timeout: 400 },
  ]);
  assert.equal(body.results[0].reason, "expire_failed");
  assert.deepEqual(f.released, []);
});

test("rollback validates identifiers before making provider calls", async () => {
  for (const invalid of ["bad session", "cs_" + "a".repeat(253), "cs_", "cs_test_box_secret_token"]) {
    const f = fixture();
    assert.equal((await f.cancel([ids[1], invalid])).status, 400);
    assert.deepEqual(f.calls, []);
  }
});

test("the cancellation deadline never erases a payment or starts an expiry after the cutoff", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const f = fixture({ read: id => {
    if (id === ids[0]) {
      t.mock.timers.tick(60_000);
      return { ...snapshot(id), status: "complete", payment_status: "paid" };
    }
    return snapshot(id);
  } });
  const { body } = await f.cancel();
  assert.equal(body.ok, false);
  assert.equal(body.results.length, 20);
  assert.equal(body.results[0].reason, "already_paid");
  assert.ok(f.calls.length <= 4);
  assert.ok(f.calls.every(c => c.name === "read"));
  assert.deepEqual(f.released, []);
  assert.deepEqual([...policy.checkoutRollbackOutcomes(ids.slice(0, 20), body).values()],
    ["paid", ...Array(19).fill("unknown")]);
});

test("closing the request prevents new expirations but a confirmed expiry still settles", async () => {
  const abort = new AbortController();
  const f = fixture({ expire: id => {
    abort.abort();
    return { ...snapshot(id), status: "expired" };
  } });
  const { body } = await f.cancel(ids.slice(0, 12), abort.signal);
  assert.equal(body.ok, false);
  assert.ok(f.released.length > 0 && f.released.length <= 4);
  assert.deepEqual(f.released, f.calls.filter(c => c.name === "expire").map(c => c.id));
  assert.equal(body.results.length, 12);
});

test("changed maker or lock metadata cannot release stock on any expiry path", async () => {
  for (const key of ["sellerId", "buyerId", "checkoutLockKey", "checkoutPayloadHash", "cartId", "listingId",
    "checkoutGroupId", "sellerStripeAccountId", "checkoutReservationId"]) {
    const f = fixture({ count: 1, expire: id => ({
      ...snapshot(id), status: "expired", metadata: { ...snapshot(id).metadata, [key]: "different" },
    }) });
    assert.equal((await f.cancel([ids[0]])).body.ok, false, key);
    assert.deepEqual(f.released, []);
    for (const source of ["cron", "account"]) {
      const result = await f.repair(source);
      assert.equal(result.restored, 0);
      assert.equal(result.unknownState, 1);
    }
  }
});

for (const source of ["cron", "account"]) {
  test(source + " repair bounds provider requests across a full 50-claim batch", async () => {
    const f = fixture();
    const result = await f.repair(source);
    assert.equal(result.restored, 50);
    assert.equal(f.calls.length, 100);
    assert.equal(new Set(f.finalized.map(c => c.reservationId)).size, 50);
    assert.ok(f.finalized.every(c => c.repairGeneration === 2n));
    bounded(f);
  });

  test(source + " deadline leaves uninspected claims for retry without inventing a provider failure", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: 1000 });
    const f = fixture({ read: id => {
      if (id === ids[0]) {
        t.mock.timers.tick(60_000);
        return { ...snapshot(id), status: "complete", payment_status: "paid" };
      }
      return snapshot(id);
    } });
    const result = await f.repair(source);
    assert.ok(f.calls.length <= 4);
    assert.ok(f.calls.every(c => c.name === "read"));
    assert.deepEqual(f.finalized, [{ reservationId: "hold-" + ids[0], repairGeneration: 2n, outcome: "PAID_OR_COMPLETE" }]);
    assert.equal(result.paidWithoutOrder, 1);
    assert.equal(result.failed, 49);
    assert.equal(result.budgetSkipped, 49);
    assert.equal(result.expireFailed + result.retrieveFailed, 0);
    assert.equal(cronRunPartialIssueSummary(result).count, 50);
  });
}

test("a different account cannot start cancellation or trigger a provider lookup", async () => {
  const f = fixture();
  const reply = await f.cancel([ids[0]], undefined, { "X-Checkout-Viewer": "previous" });
  assert.equal(reply.status, 409);
  assert.equal(reply.body.code, "ACCOUNT_CHANGED");
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.released, []);
});
