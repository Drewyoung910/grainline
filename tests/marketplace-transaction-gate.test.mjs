import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { checkoutRouteFixture } from "./helpers/checkout-route-fixture.mjs";

const {
  MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE,
  MARKETPLACE_TRANSACTIONS_RETRY_AFTER_SECONDS,
  marketplaceTransactionsEnabled,
} = await import("../src/lib/marketplaceTransactionGate.ts");

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("marketplace transaction launch gate", () => {
  it("fails closed unless the server-only flag is exactly true", () => {
    for (const value of [undefined, "", "false", "TRUE", " true", "true ", "1"]) {
      assert.equal(
        marketplaceTransactionsEnabled({ MARKETPLACE_TRANSACTIONS_ENABLED: value }),
        false,
      );
    }
    assert.equal(
      marketplaceTransactionsEnabled({ MARKETPLACE_TRANSACTIONS_ENABLED: "true" }),
      true,
    );
  });

  it("stops both Checkout Session creation routes before rate limits or state writes", async () => {
    for (const path of [
      "src/app/api/cart/checkout/single/route.ts",
      "src/app/api/cart/checkout-seller/route.ts",
    ]) {
      const route = source(path);
      const gate = route.indexOf("if (!marketplaceTransactionsEnabled())");
      const rateLimit = route.indexOf("safeRateLimit(checkoutRatelimit");
      const sessionCreate = route.indexOf("stripe.checkout.sessions.create");

      assert.ok(gate > route.indexOf("await auth()"), `${path} must authenticate first`);
      assert.ok(gate < rateLimit, `${path} must not spend rate-limit capacity while disabled`);
      assert.ok(gate < sessionCreate, `${path} must block before Stripe Session creation`);
      assert.match(route, /HTTP_STATUS\.SERVICE_UNAVAILABLE/);
      assert.match(route, /"Retry-After"/);
      assert.match(route, /MARKETPLACE_TRANSACTIONS_DISABLED/);

      const subject = checkoutRouteFixture(path, { transactionsEnabled: false });
      const response = await subject.post();
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("retry-after"), "3600");
      assert.deepEqual(await response.json(), {
        error: "Checkout disabled",
        code: "MARKETPLACE_TRANSACTIONS_DISABLED",
      });
      assert.equal(subject.state.reservations, 0);
      assert.equal(subject.state.createCalls, 0);
    }
  });

  it("uses stable, actionable retry metadata without claiming launch is complete", () => {
    assert.match(MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE, /not open yet/i);
    assert.equal(MARKETPLACE_TRANSACTIONS_RETRY_AFTER_SECONDS, 3600);
  });

  it("warns before new checkout work while preserving already-open sessions", () => {
    const listingPage = source("src/app/listing/[id]/page.tsx");
    const purchasePanel = source("src/components/ListingPurchasePanel.tsx");
    const cartRoute = source("src/app/api/cart/route.ts");
    const cartPage = source("src/app/cart/page.tsx");

    assert.match(listingPage, /const newCheckoutEnabled = marketplaceTransactionsEnabled\(\);/);
    assert.match(listingPage, /newCheckoutEnabled=\{newCheckoutEnabled\}/);
    assert.match(listingPage, /checkoutDisabledMessage=\{MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE\}/);
    assert.match(purchasePanel, /!newCheckoutEnabled && !checkoutHeld/);
    assert.match(purchasePanel, /newCheckoutEnabled \|\| checkoutHeld/);
    assert.match(purchasePanel, /You can still save this piece in your cart\./);

    assert.match(cartRoute, /newCheckoutEnabled: marketplaceTransactionsEnabled\(\)/);
    assert.match(cartRoute, /disabledMessage: MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE/);
    assert.match(cartPage, /newCheckoutEnabled === false/);
    assert.match(cartPage, /Existing sessions remain resumable and payable\./);
    assert.match(cartPage, /Checkout opens soon/);
  });

  it("documents the flag as disabled by default and launch-gated", () => {
    const envExample = source(".env.example");
    const launchChecklist = source("docs/launch-checklist.md");
    const launchReadiness = source("docs/launch-readiness-20261202.md");
    const runbook = source("docs/runbook.md");

    assert.match(envExample, /^MARKETPLACE_TRANSACTIONS_ENABLED=false$/m);
    assert.match(launchChecklist, /`MARKETPLACE_TRANSACTIONS_ENABLED` must remain `false`/);
    assert.match(launchChecklist, /Set it to `true` only on the authorized environment/);
    assert.match(launchReadiness, /prevents an accidental source release from opening live/);
    assert.match(runbook, /does not revoke a client secret already issued/);
  });
});
