import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function renderOnboarding({ allowed, localChargesEnabled = false }) {
  let stripeCalls = 0;
  const rateLimitKeys = [];
  const page = loadWithStubs("src/app/dashboard/onboarding/page.tsx", {
    "next/navigation": { redirect: (path) => { throw new Error(`redirect:${path}`); } },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ seller: { id: "seller-1", userId: "user-1" } }) },
    "@/lib/sellerOwnerPrivateAccess": {
      sellerOwnerOnboardingState: async () => ({
        onboardingComplete: false,
        stripeAccountId: "acct_1",
        chargesEnabled: localChargesEnabled,
        _count: { listings: 0 },
        listings: [],
      }),
      sellerOwnerShopSettingsState: async () => ({
        shippingFlatRateCents: null,
        allowLocalPickup: true,
      }),
    },
    "@/lib/sellerDeliveryReadiness": {
      sellerDeliveryReady: (settings) => settings.allowLocalPickup === true,
    },
    "@/lib/stripe": {
      stripe: { accounts: { retrieve: async () => { stripeCalls += 1; return { id: "acct_1", charges_enabled: true }; } } },
    },
    "@/lib/stripeWebhookMirror": {
      mirrorStripeChargesEnabled: async ({ account }) => ({ matched: true, chargesEnabled: account.charges_enabled, sellerId: "seller-1" }),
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
