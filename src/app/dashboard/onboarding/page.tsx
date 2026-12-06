import { redirect } from "next/navigation";
import { ensureSeller } from "@/lib/ensureSeller";
import { stripe } from "@/lib/stripe";
import OnboardingWizard from "./OnboardingWizard";
import { mirrorStripeChargesEnabled } from "@/lib/stripeWebhookMirror";
import { logServerError } from "@/lib/serverErrorLogger";
import { safeRateLimit, stripeConnectRatelimit } from "@/lib/ratelimit";
import type { Metadata } from "next";
import { sellerOwnerOnboardingState, sellerOwnerShopSettingsState } from "@/lib/sellerOwnerPrivateAccess";

export const metadata: Metadata = {
  title: "Set Up Your Shop",
  robots: { index: false, follow: false },
};

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ stripe_return?: string | string[] }>;
}) {
  const { seller } = await ensureSeller();
  const params = await searchParams;

  const [sp, shopSettings] = await Promise.all([
    sellerOwnerOnboardingState(seller.id, seller.userId),
    sellerOwnerShopSettingsState(seller.id, seller.userId),
  ]);
  // Mirrors the shipping quote: a flat rate or pickup always gives buyers an
  // option; calculated rates need a full ship-from address and a default
  // package. Listings may carry their own package size, but a missing shop
  // default is the common way a new shop ends up with no option at checkout.
  const deliveryReady = Boolean(
    shopSettings && (
      shopSettings.shippingFlatRateCents != null
      || shopSettings.allowLocalPickup
      || (
        shopSettings.shipFromLine1 && shopSettings.shipFromCity && shopSettings.shipFromState
        && shopSettings.shipFromPostal && shopSettings.shipFromCountry
        && shopSettings.defaultPkgWeightGrams && shopSettings.defaultPkgLengthCm
        && shopSettings.defaultPkgWidthCm && shopSettings.defaultPkgHeightCm
      )
    ),
  );

  if (!sp || sp.onboardingComplete) {
    redirect("/dashboard");
  }

  // Check actual Stripe account status (charges_enabled), not just whether an account ID exists
  let chargesEnabled = !!sp.stripeAccountId && sp.chargesEnabled;
  let hasStripeAccount = !!sp.stripeAccountId;
  // Over the limit, show the saved status rather than calling Stripe on every load.
  const mayAskStripe = !!sp.stripeAccountId
    // Keep passive page refreshes from consuming the account-creation/status
    // endpoint's allowance for the same user.
    && (await safeRateLimit(stripeConnectRatelimit, `onboarding:${seller.userId}`)).success;
  if (sp.stripeAccountId && mayAskStripe) {
    try {
      const account = await stripe.accounts.retrieve(sp.stripeAccountId);
      const mirrorResult = await mirrorStripeChargesEnabled({
        accountId: sp.stripeAccountId,
        chargesEnabled: account.charges_enabled ?? false,
        route: "/dashboard/onboarding",
      });
      chargesEnabled = mirrorResult.matched
        ? mirrorResult.chargesEnabled
        : (account.charges_enabled ?? false);
    } catch (error) {
      logServerError(error, {
        source: "onboarding_stripe_connect_status_refresh",
        extra: { sellerId: seller.id, hasStripeAccountId: true },
      });
      // Stripe account may be invalid; treat as not connected
      hasStripeAccount = false;
      chargesEnabled = false;
    }
  }

  return (
    <OnboardingWizard
      sellerId={seller.id}
      initialStep={sp.onboardingStep}
      displayName={sp.displayName}
      bio={sp.bio}
      tagline={sp.tagline}
      avatarImageUrl={sp.avatarImageUrl}
      yearsInBusiness={sp.yearsInBusiness}
      city={sp.city}
      state={sp.state}
      returnPolicy={sp.returnPolicy}
      shippingPolicy={sp.shippingPolicy}
      acceptsCustomOrders={sp.acceptsCustomOrders}
      hasStripeAccount={hasStripeAccount}
      chargesEnabled={chargesEnabled}
      stripeReturn={params.stripe_return != null}
      listingCount={sp._count.listings}
      latestListing={sp.listings[0] ?? null}
      deliveryReady={deliveryReady}
    />
  );
}
