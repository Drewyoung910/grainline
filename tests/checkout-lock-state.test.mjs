import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const {
  checkoutLockCanMarkReady,
  checkoutLockCanRelease,
  checkoutLockCanReleasePreparing,
  checkoutSessionCreateIdempotencyKey,
} = await import("../src/lib/checkoutLockState.ts");

function source(path) {
  return readFileSync(path, "utf8");
}

describe("checkout lock state guards", () => {
  it("only marks preparing locks owned by the same acquisition as ready", () => {
    assert.equal(
      checkoutLockCanMarkReady(
        { state: "preparing", payloadHash: "hash-a", ownerToken: "owner-a", createdAt: 1 },
        "hash-a",
        "owner-a",
      ),
      true,
    );
    assert.equal(
      checkoutLockCanMarkReady(
        { state: "preparing", payloadHash: "hash-a", ownerToken: "owner-a", createdAt: 1 },
        "hash-b",
        "owner-a",
      ),
      false,
    );
    assert.equal(
      checkoutLockCanMarkReady(
        { state: "preparing", payloadHash: "hash-a", ownerToken: "owner-a", createdAt: 1 },
        "hash-a",
        "owner-b",
      ),
      false,
    );
    assert.equal(
      checkoutLockCanMarkReady(
        { state: "preparing", payloadHash: "hash-a", createdAt: 1 },
        "hash-a",
        "owner-a",
      ),
      false,
    );
    assert.equal(
      checkoutLockCanMarkReady(
        { state: "ready", payloadHash: "hash-a", ownerToken: "owner-a", createdAt: 1, sessionId: "cs_1" },
        "hash-a",
        "owner-a",
      ),
      false,
    );
    assert.equal(checkoutLockCanMarkReady(null, "hash-a", "owner-a"), false);
  });

  it("only releases session-bound locks for the matching Stripe session", () => {
    const readyLock = {
      state: "ready",
      payloadHash: "hash-a",
      createdAt: 1,
      sessionId: "cs_expected",
      clientSecret: "secret",
    };

    assert.equal(checkoutLockCanRelease(readyLock, "cs_expected"), true);
    assert.equal(checkoutLockCanRelease(readyLock, "cs_other"), false);
    assert.equal(checkoutLockCanRelease({ state: "preparing", payloadHash: "hash-b", createdAt: 1 }, "cs_expected"), false);
  });

  it("releases preparing locks only for the exact acquisition owner", () => {
    const preparingLock = {
      state: "preparing",
      payloadHash: "hash-a",
      ownerToken: "owner-a",
      createdAt: 1,
    };
    assert.equal(checkoutLockCanReleasePreparing(preparingLock, "owner-a"), true);
    assert.equal(checkoutLockCanReleasePreparing(preparingLock, "owner-b"), false);
    assert.equal(
      checkoutLockCanReleasePreparing({ state: "preparing", payloadHash: "hash-a", createdAt: 1 }, "owner-a"),
      false,
    );
    assert.equal(
      checkoutLockCanReleasePreparing(
        { ...preparingLock, state: "ready", sessionId: "cs_expected" },
        "owner-a",
      ),
      false,
    );
    assert.equal(checkoutLockCanReleasePreparing(null, "owner-a"), false);
  });

  it("derives a stable, bounded Stripe idempotency key from one lock acquisition", () => {
    const ownerToken = "123e4567-e89b-42d3-a456-426614174000";
    const key = checkoutSessionCreateIdempotencyKey(ownerToken);
    assert.equal(key, `grainline-checkout-session-v1:${ownerToken}`);
    assert.ok(key.length < 255);
    assert.throws(
      () => checkoutSessionCreateIdempotencyKey("not-an-owner-token"),
      /owner token is invalid/,
    );
  });

  it("hashes checkout lock keys before Sentry telemetry", () => {
    for (const path of [
      "src/app/api/cart/checkout/single/route.ts",
      "src/app/api/cart/checkout-seller/route.ts",
    ]) {
      const route = source(path);
      assert.match(route, /releasePreparingCheckoutLock/);
      assert.doesNotMatch(route, /releaseCheckoutLock\(checkoutLockKeyValue\s*\)/);
      assert.match(route, /await publishCheckout\(retry,/);
      assert.doesNotMatch(route, /markCheckoutLockReady\(/);
    }
    const publisher = source("src/lib/checkoutRetry.ts");
    const captureBlock = publisher.slice(publisher.indexOf("const lockContext ="), publisher.indexOf("const ready ="));
    assert.match(publisher, /import \{ hashIdentifierForTelemetry \} from "@\/lib\/privacyTelemetry"/);
    assert.match(captureBlock, /checkoutLockKeyHash: hashIdentifierForTelemetry\(request\.lockKey\)/);
    assert.doesNotMatch(captureBlock, /checkoutLockKey:|clientSecret|metadata/);
  });

  it("does not return live Stripe sessions after ready-transition errors", () => {
    const stockRestore = source("src/lib/checkoutStockRestore.ts");
    const publisher = source("src/lib/checkoutRetry.ts");
    assert.match(publisher, /if \(ready === null\) return heldCheckoutResponse\(\);/);
    assert.match(publisher, /if \(!ready\) \{[\s\S]*?return null;\s*\}\s*\} catch \{[\s\S]*?return heldCheckoutResponse\(\);/);
    assert.match(publisher, /if \(tooLate\(request, form\.expiresAt\)\) return heldCheckoutResponse\(\);\s*return privateJson\(\{ clientSecret: form\.clientSecret/);
    for (const path of [
      "src/app/api/cart/checkout/single/route.ts",
      "src/app/api/cart/checkout-seller/route.ts",
    ]) {
      const route = source(path);
      const failure = route.slice(route.indexOf("if (response) return response;"));
      assert.match(failure, /checkoutConflict = true;[\s\S]*await recoverFailedCheckoutCreation\(\{[\s\S]*status: HTTP_STATUS\.CONFLICT/);
      assert.doesNotMatch(failure, /clientSecret:/);
    }
    assert.match(stockRestore, /if \(transition\.checkoutLockKey\) \{\s*await releaseCheckoutLock\(transition\.checkoutLockKey, sessionId\);/s);
  });
});

it("only a missing checkout lock is absence and malformed Redis data never reaches logs", async () => {
  const { loadWithStubs } = await import("./helpers/load-with-stubs.mjs");
  let raw = null;
  const { getCheckoutLock } = loadWithStubs("src/lib/checkoutSessionLock.ts", {
    "@/lib/ratelimit": { redis: { createScript() {}, get: async () => raw } },
  });
  assert.equal(await getCheckoutLock("fixture"), null);
  const lock = { state: "preparing", payloadHash: "a".repeat(32), createdAt: 1 };
  for (raw of [lock, JSON.stringify(lock)]) assert.deepEqual(await getCheckoutLock("fixture"), lock);
  for (raw of ["cs_private_secret_truncated", "", "null", false, 0, [], "[]", {}, { state: "unknown" }]) {
    await assert.rejects(getCheckoutLock("fixture"), { message: "Invalid checkout lock" });
  }
});
