import assert from "node:assert/strict";
import test from "node:test";
import { sellerOnboardingCanComplete } from "../src/lib/sellerOnboardingState.ts";

test("seller onboarding completion requires payouts, a listing, and delivery", () => {
  const ready = { stripeReady: true, listingCount: 1, deliveryReady: true };
  assert.equal(sellerOnboardingCanComplete(ready), true);
  assert.equal(sellerOnboardingCanComplete({ ...ready, stripeReady: false }), false);
  assert.equal(sellerOnboardingCanComplete({ ...ready, listingCount: 0 }), false);
  assert.equal(sellerOnboardingCanComplete({ ...ready, deliveryReady: false }), false);
});
