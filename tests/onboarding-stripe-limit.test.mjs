import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function renderOnboarding({ allowed, localChargesEnabled = false, outage = false, matched = true, sellerId = "seller-1", version = "v2" }) {
  let stripeCalls = 0;
  const rateLimitKeys = [];
  const page = loadWithStubs("src/app/dashboard/onboarding/page.tsx", {
    "next/navigation": { redirect: (path) => { throw new Error(`redirect:${path}`); } },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ seller: { id: "seller-1", userId: "user-1" } }) },
    "@/lib/sellerOwnerPrivateAccess": {
      sellerOwnerOnboardingState: async () => ({
        onboardingComplete: false,
        stripeAccountId: "acct_1", stripeAccountVersion: version,
        chargesEnabled: localChargesEnabled,
        _count: { listings: 0 },
        listings: [],
      }),
    },
    "@/lib/stripeConnectV2State": await import("../src/lib/stripeConnectV2State.ts"),
    "@/lib/sellerDeliveryReadiness": {
      sellerOwnerDeliveryState: async () => ({ deliveryReady: true, hasListing: false, hasPublicStock: false }),
    },
    "@/lib/stripe": {
      stripe: { accounts: { retrieve: async () => { stripeCalls += 1; if (outage) throw new Error("unavailable"); return { charges_enabled: true }; } } },
    },
    "@/lib/stripeWebhookMirror": {
      mirrorStripeChargesEnabled: async ({ chargesEnabled }) => ({ matched, chargesEnabled, sellerId }),
    },
    "@/lib/ratelimit": {
      stripeConnectRatelimit: "stripe-connect",
      safeRateLimit: async (_limiter, key) => {
        rateLimitKeys.push(key);
        return { success: allowed };
      },
    },
  });
  const element = await page.default({ searchParams: Promise.resolve({}) });
  return { stripeCalls, rateLimitKeys, props: element.props };
}

test("onboarding asks Stripe when within the limit", async () => {
  const { stripeCalls, rateLimitKeys, props } = await renderOnboarding({ allowed: true });
  assert.equal(stripeCalls, 1);
  // The page passes the shared delivery check's answer to the wizard.
  assert.equal(props.deliveryReady, true);
  assert.deepEqual(rateLimitKeys, ["onboarding:user-1"]);
  assert.equal(props.chargesEnabled, true);
});

test("repeated onboarding loads over the limit use the saved status and do not call Stripe", async () => {
  const { stripeCalls, props } = await renderOnboarding({ allowed: false, localChargesEnabled: true });
  assert.equal(stripeCalls, 0);
  assert.equal(props.chargesEnabled, true);
  assert.equal(props.hasStripeAccount, true);
});

test("a temporary outage keeps the saved connection and a stale response cannot mark it ready", async () => {
  const failure = await renderOnboarding({ allowed: true, outage: true });
  assert.equal(failure.stripeCalls, 1);
  assert.equal(failure.props.hasStripeAccount, true);
  assert.equal(failure.props.chargesEnabled, false);
  const stale = await renderOnboarding({ allowed: true, matched: false });
  assert.equal(stale.props.chargesEnabled, false);
  const wrongShop = await renderOnboarding({ allowed: true, sellerId: "seller-2" });
  assert.equal(wrongShop.props.chargesEnabled, false);
  const unsupported = await renderOnboarding({ allowed: true, version: "unknown", localChargesEnabled: true });
  assert.equal(unsupported.stripeCalls, 0);
  assert.equal(unsupported.props.chargesEnabled, false);
});

test("Stripe status only confirms the signed-in seller's current connection", async () => {
  let currentSeller = "seller-1";
  const { GET } = loadWithStubs("src/app/api/stripe/connect/status/route.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-1" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "owner" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/stripeConnectV2": await import("../src/lib/stripeConnectV2State.ts"),
    "@/lib/privateResponse": await import("../src/lib/privateResponse.ts"),
    "@/lib/httpStatus": { HTTP_STATUS: { CONFLICT: 409, SERVICE_UNAVAILABLE: 503 } },
    "@/lib/sellerStripePrivateAccess": {
      sellerStripeOwnerState: async () => ({ id: "seller-1", stripeAccountId: "acct_1", stripeAccountVersion: "v2" }),
    },
    "@/lib/stripe": { stripe: { accounts: { retrieve: async () => ({ charges_enabled: true }) } } },
    "@/lib/stripeWebhookMirror": {
      mirrorStripeChargesEnabled: async () => currentSeller === null ? { matched: false }
        : { matched: true, chargesEnabled: true, sellerId: currentSeller },
    },
  });
  const ready = await GET();
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).chargesEnabled, true);
  for (currentSeller of [null, "seller-2"]) {
    const stale = await GET();
    assert.equal(stale.status, 409);
    assert.match(stale.headers.get("cache-control"), /no-store/);
    assert.equal((await stale.json()).chargesEnabled, false);
  }
});
