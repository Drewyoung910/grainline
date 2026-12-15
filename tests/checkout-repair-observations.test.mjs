import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as policy from "../src/lib/checkoutStockReservationRepairState.ts";
import { cronRunPartialIssueSummary } from "../src/lib/cronRunPartialIssues.ts";

const claim = { reservationId: "reservation-private", repairGeneration: 3n, stripeSessionId: "cs_test_private" };
const session = {
  id: claim.stripeSessionId, mode: "payment", ui_mode: "embedded", livemode: false, status: "open", payment_status: "unpaid",
  metadata: { checkoutReservationId: claim.reservationId, buyerId: "buyer" },
};
const expired = { ...session, status: "expired" };
const paid = { ...session, status: "complete", payment_status: "paid" };
const fault = () => { throw Object.assign(new Error("sensitive detail"), { code: "private-value" }); };

async function repair({ retrieved = session, expiry = expired, result = "deferred", account = false, alertFails = false, lockFails = false, repeat = 1 } = {}) {
  const actions = [], alerts = [], releases = [], cache = [];
  const claims = Array.from({ length: repeat }, () => claim);
  const restore = loadWithStubs("src/lib/checkoutStockRestore.ts", {
    "@/lib/concurrency": await import("../src/lib/concurrency.ts"),
    "@/lib/checkoutStockReservationRepairState": policy,
    "@/lib/checkoutStockReservationAuthority": {
      claimStaleCheckoutStockReservations: async () => claims,
      finalizeCheckoutStockReservationRepair: async input => {
        actions.push(input.outcome);
        assert.equal(input.repairGeneration, claim.repairGeneration);
        assert.equal(input.reservationId, claim.reservationId);
        if (result === "failure") fault();
        return { result, stripeSessionId: session.id, checkoutLockKey: "lock", stockVisibilityChanged: +(result === "restored") };
      },
    },
    "@/lib/stripe": { stripe: { checkout: { sessions: {
      retrieve: async () => typeof retrieved === "function" ? retrieved() : retrieved,
      expire: async id => {
        actions.push("expire:" + id);
        return typeof expiry === "function" ? expiry() : expiry;
      },
    } } } },
    "@/lib/checkoutSessionLock": { releaseCheckoutLock: (...args) => lockFails ? fault() : releases.push(args) },
    "@/lib/searchCache": loadWithStubs("src/lib/searchCache.ts", {
      "next/cache": { revalidateTag(tag) { cache.push(tag); fault(); } },
      "@/lib/serverErrorLogger": { logServerError: fault },
    }),
    "@sentry/nextjs": {
      captureMessage: (msg, ctx) => alertFails ? fault() : alerts.push([msg, ctx]),
      captureException: () => {},
    },
  });
  const summary = account ? await restore.repairClaimedCheckoutStockReservations(claims, "account")
    : await restore.restoreStaleCheckoutStockReservations();
  return { summary, actions, alerts, cache, releases, issues: cronRunPartialIssueSummary(summary).count };
}

test("a late order or stale repair generation cannot trigger a paid missing-order alert", async () => {
  for (const result of ["completed", "superseded", "terminal", "absent"]) {
    const r = await repair({ retrieved: paid, result });
    assert.deepEqual(r.actions, ["PAID_OR_COMPLETE"]);
    assert.deepEqual(r.alerts, []);
    assert.equal(r.issues, 0);
    assert.equal(r.releases.length, ["completed", "terminal"].includes(result) ? 1 : 0);
  }
});

test("only a deferred paid session counts as a payment without an order at inspection", async () => {
  const r = await repair({ retrieved: paid });
  assert.equal(r.alerts[0][1].tags.source, "checkout_stock_reservation_paid_missing_order");
  assert.equal(r.summary.paidWithoutOrder, 1);
  assert.equal(r.issues, 1);
  assert.deepEqual(r.releases, []);
  assert.doesNotMatch(JSON.stringify([r.summary, r.alerts]), /private|buyer/);
});

test("complete without payment retains stock without labeling it paid", async () => {
  const r = await repair({ retrieved: { ...session, status: "complete" } });
  assert.deepEqual(r.actions, ["UNRECOGNIZED"]);
  assert.equal(r.summary.completedUnpaid, 1);
  assert.equal(r.summary.paidWithoutOrder, 0);
  assert.equal(r.issues, 0);
  assert.deepEqual(r.releases, []);
  assert.deepEqual(r.alerts, []);
});

test("unexpected payment states and wrong identities never authorize stock release or expiry", async () => {
  for (const override of [
    { payment_status: undefined }, { payment_status: "other" }, { payment_status: "no_payment_required" },
    { status: "open", payment_status: null }, { status: "expired", payment_status: 1 },
    { id: "cs_test_different" }, { mode: "setup" }, { livemode: true },
    { metadata: { checkoutReservationId: "other" } }, { metadata: null },
  ]) {
    const r = await repair({ retrieved: { ...expired, ...override } });
    assert.deepEqual(r.actions, ["UNRECOGNIZED"]);
    assert.equal(r.issues, 1);
    assert.equal(r.summary.paidWithoutOrder, 0);
    assert.deepEqual(r.releases, []);
  }
});

test("expiry replies must confirm the same expired unpaid session for both repair jobs", async () => {
  for (const account of [false, true]) {
    for (const expiry of [null, session, { ...expired, id: "cs_test_else" }, { ...expired, payment_status: null },
      { ...expired, metadata: {} }, paid, { ...session, status: "complete" }]) {
      const r = await repair({ expiry, account });
      assert.deepEqual(r.actions, ["expire:" + session.id, expiry === paid ? "PAID_OR_COMPLETE" : "UNRECOGNIZED"]);
      assert.deepEqual(r.releases, []);
      assert.equal(r.summary.expired, 0);
    }
    const ok = await repair({ result: "restored", account });
    assert.deepEqual(ok.actions, ["expire:" + session.id, "SESSION_EXPIRED_RESTORE"]);
    assert.equal(ok.summary.expired, 1);
    assert.deepEqual(ok.releases, [["lock", session.id]]);
    assert.deepEqual(ok.cache, ["popular-listing-tags", "home-featured-maker"]);
  }
});

test("provider exceptions count once and leave no identifiers or raw error codes in cron summaries", async () => {
  for (const [input, outcome] of [[{ retrieved: fault }, "RETRIEVE_FAILED"], [{ expiry: fault }, "EXPIRE_FAILED"]]) {
    const r = await repair(input);
    assert.equal(r.actions.at(-1), outcome);
    assert.equal(r.issues, 1);
    assert.doesNotMatch(JSON.stringify(r.summary), /private|sensitive/);
  }
});

async function cancel({ retrieved = session, expiry = expired, result = "restored" } = {}) {
  const actions = [];
  const stock = loadWithStubs("src/lib/checkoutStockRestore.ts", {
    "@/lib/checkoutStockReservationAuthority": {
      async restoreBuyerExpiredCheckoutStockReservation({ buyerId, sessionId }) {
        actions.push(["restore", buyerId, sessionId]);
        return { result, checkoutLockKey: null, stockVisibilityChanged: 0 };
      },
    },
  });
  const { POST } = loadWithStubs("src/app/api/cart/checkout/rollback/route.ts", {
    "@/lib/checkoutRequest": await import("../src/lib/checkoutRequest.ts"),
    zod: await import("zod"),
    "@/lib/concurrency": await import("../src/lib/concurrency.ts"),
    "@/lib/checkoutStockReservationRepairState": policy,
    "@/lib/checkoutStockRestore": stock,
    "@/lib/privateResponse": await import("../src/lib/privateResponse.ts"),
    "@/lib/requestBody": await import("../src/lib/requestBody.ts"),
    "@/lib/requestOriginGuard": await import("../src/lib/requestOriginGuard.ts"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/stripe": { stripe: { checkout: { sessions: {
      retrieve: async () => retrieved,
      expire: async id => {
        actions.push(["expire", id]);
        return typeof expiry === "function" ? expiry() : expiry;
      },
    } } } },
  });
  const response = await POST(new Request("https://example.invalid/api/cart/checkout/rollback", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionIds: [session.id, session.id] }),
  }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const body = await response.json();
  assert.equal(body.results.length, 1);
  assert.equal(body.results[0].sessionId, session.id);
  return { actions, ...body.results[0], ok: body.ok };
}

test("buyer cancellation respects a concurrent order and never promises an absent or retained restore", async () => {
  for (const result of ["completed", "absent", "retained", "restored", "terminal"]) {
    const r = await cancel({ result });
    const done = result === "restored" || result === "terminal";
    assert.equal(r.ok, done);
    assert.equal(r.status, done ? "restored" : "failed");
    assert.equal(r.reason, done ? undefined : result === "completed" ? "already_completed" : "restore_failed");
    assert.deepEqual(r.actions, [["expire", session.id], ["restore", "buyer", session.id]]);
  }
});

test("buyer cancellation verifies both replies, and reports payment races without restoring", async () => {
  for (const [input, reason] of [
    [{ expiry: { ...expired, ui_mode: "hosted" } }, "expire_failed"],
    [{ expiry: paid }, "already_paid"],
    [{ expiry: { ...session, status: "complete" } }, "already_completed"],
    [{ expiry: session }, "expire_failed"],
    [{ expiry: fault }, "expire_failed"],
    [{ expiry: { ...expired, metadata: { ...session.metadata, buyerId: "other" } } }, "expire_failed"],
    [{ expiry: { ...expired, id: "cs_test_wrong" } }, "expire_failed"],
    [{ retrieved: { ...expired, payment_status: null } }, "retrieve_failed"],
    [{ retrieved: { ...session, metadata: { buyerId: "buyer" } } }, "retrieve_failed"],
    [{ retrieved: { ...paid, metadata: { buyerId: "buyer" } } }, "already_paid"],
    [{ retrieved: { ...session, metadata: { buyerId: "other" } } }, "not_found"],
    [{ retrieved: { ...session, id: "cs_test_wrong" } }, "retrieve_failed"],
  ]) {
    const r = await cancel(input);
    assert.equal(r.ok, false);
    assert.equal(r.reason, reason);
    assert.deepEqual(r.actions, input.expiry ? [["expire", session.id]] : []);
  }
});

test("database errors remain actionable without declaring a payment unmatched", async () => {
  const r = await repair({ retrieved: paid, result: "failure" });
  assert.equal(r.summary.repairFailed, 1);
  assert.equal(r.issues, 1);
  assert.equal(r.summary.paidWithoutOrder, 0);
  assert.deepEqual(r.releases, []);
  assert.doesNotMatch(JSON.stringify([r.alerts, r.summary]), /private|sensitive|paid_missing_order/);
});

test("a paid session with a failed order check warns once per batch and stays within technical failures", async () => {
  for (const account of [false, true]) {
    for (const input of [{ retrieved: paid }, { expiry: paid }]) {
      const r = await repair({ ...input, account, repeat: 2, result: "failure" });
      assert.equal(r.summary.paidCheckFailed, 2);
      assert.equal(r.summary.paidWithoutOrder, 0);
      assert.equal(r.summary.manualReview, 0);
      assert.equal(r.summary.failed, 2);
      assert.equal(r.issues, 2);
      assert.equal(r.alerts[0][1].tags.source, "checkout_stock_reservation_paid_check_failed");
      assert.equal(r.alerts[0][1].tags.repair, account ? "account" : "cron");
      assert.equal(r.alerts.filter(([, ctx]) => ctx.tags.source === "checkout_stock_reservation_paid_check_failed").length, 1);
      assert.doesNotMatch(JSON.stringify([r.alerts, r.summary]), /sensitive|private|buyer/);
      assert.deepEqual(r.releases, []);
    }
  }
});

test("provider uncertainty and errors after order confirmation are not failed paid order checks", async () => {
  for (const input of [{ retrieved: fault, result: "failure" }, { retrieved: expired, result: "failure" },
    { retrieved: { ...paid, id: "cs_test_unrelated" }, result: "failure" },
    { retrieved: paid, result: "completed", lockFails: true }]) {
    const r = await repair(input);
    assert.equal(r.summary.paidCheckFailed, 0);
    assert.equal(r.summary.failed, 1);
    assert.equal(r.summary.paidWithoutOrder, 0);
    assert.equal(r.issues, 1);
  }
});

test("alert transport errors do not change reservation outcomes or stop the next claim", async () => {
  for (const result of ["deferred", "failure"]) {
    const r = await repair({ retrieved: paid, alertFails: true, repeat: 2, result });
    assert.deepEqual(r.actions, ["PAID_OR_COMPLETE", "PAID_OR_COMPLETE"]);
    assert.equal(r.summary.paidWithoutOrder, result === "deferred" ? 2 : 0);
    assert.equal(r.summary.paidCheckFailed, result === "failure" ? 2 : 0);
    assert.equal(r.summary.failed, result === "failure" ? 2 : 0);
    assert.equal(r.issues, 2);
  }
});

test("account deletion passes only the claimed batch to repair before the scrub transaction", async () => {
  const calls = [];
  const claims = [claim];
  const deletion = loadWithStubs("src/lib/accountDeletion.ts", {
    "@/lib/ratelimit": { redis: { createScript: () => ({ eval: async () => 1 }) } },
    "@/lib/userAccountDeletionAccess": {
      getUserAccountDeletionPreflight: async () => ({ userId: "buyer", clerkId: "clerk" }),
    },
    "@/lib/accountDeletionAdminGuard": { assertAccountDeletionUserNotAdmin: () => calls.push("guard") },
    "@/lib/checkoutStockReservationAuthority": {
      claimAccountCheckoutStockReservations: async (_, userId, limit) => {
        calls.push(["claim", userId, limit]);
        return claims;
      },
    },
    "@/lib/checkoutStockRestore": {
      repairClaimedCheckoutStockReservations: async (batch, source) => {
        calls.push(["repair", batch === claims, source]);
        return { failed: 0, manualReview: 1 };
      },
    },
    "@/lib/dbUserContext": { withDbUserContext: async () => {
      calls.push("transaction");
      throw new Error("stop before scrub");
    } },
  });
  await assert.rejects(deletion.anonymizeUserAccount("buyer", {
    lock: { userId: "buyer", key: "key", ownerToken: "owner" },
    sideEffectId: "local", claimGeneration: 1n, claimToken: "token",
  }), /stop before scrub/);
  assert.deepEqual(calls, ["guard", "guard", ["claim", "buyer", 50], ["repair", true, "account"], "transaction"]);
});
