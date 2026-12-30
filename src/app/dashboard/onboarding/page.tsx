import { hasSupportedStripeLink } from "@/lib/stripeConnectV2State";
import { redirect } from "next/navigation";
import { ensureSeller } from "@/lib/ensureSeller";
import { stripe } from "@/lib/stripe";
import OnboardingWizard from "./OnboardingWizard";
import { mirrorStripeChargesEnabled } from "@/lib/stripeWebhookMirror";
import { logServerError } from "@/lib/serverErrorLogger";
import { safeRateLimit, stripeConnectRatelimit } from "@/lib/ratelimit";
import type { Metadata } from "next";
import { checkoutShippingOrigin } from "@/lib/shippingQuoteState";
import { reviewListingPackages, sellerDeliveryReady } from "@/lib/sellerDeliveryReadiness";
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
  const deliveryReady = shopSettings ? sellerDeliveryReady(shopSettings) : false;

  if (!sp || sp.onboardingComplete) {
    redirect("/dashboard");
  }

  // Check actual Stripe account status (charges_enabled), not just whether an account ID exists
  const hasStripeAccount = hasSupportedStripeLink(sp);
  let chargesEnabled = hasStripeAccount && sp.chargesEnabled;
  let refreshUnavailable = false;
  // Over the limit, show the saved status rather than calling Stripe on every load.
  const mayAskStripe = hasStripeAccount
    // Keep passive page refreshes from consuming the account-creation/status
    // endpoint's allowance for the same user.
    && (await safeRateLimit(stripeConnectRatelimit, `onboarding:${seller.userId}`)).success;
  if (sp.stripeAccountId && mayAskStripe) {
    try {
      const account = await stripe.accounts.retrieve(sp.stripeAccountId);
      const mirrorResult = await mirrorStripeChargesEnabled({
        accountId: sp.stripeAccountId,
        account,
        expectedSellerId: seller.id,
        route: "/dashboard/onboarding",
      });
      if (!mirrorResult.matched || mirrorResult.sellerId !== seller.id) throw new Error("Stripe account link changed");
      chargesEnabled = mirrorResult.chargesEnabled;
    } catch (error) {
      logServerError(error, {
        source: "onboarding_stripe_connect_status_refresh",
        extra: { sellerId: seller.id, hasStripeAccountId: true },
      });
      refreshUnavailable = true;
      chargesEnabled = false;
    }
  }

  const reviewPackages = reviewListingPackages(shopSettings);
  return (
    <OnboardingWizard
      key={seller.id}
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
      refreshUnavailable={refreshUnavailable}
      chargesEnabled={chargesEnabled}
      stripeReturn={params.stripe_return != null}
      listingCount={sp._count.listings}
      latestListing={sp.listings[0] ?? null}
      deliveryReady={deliveryReady}
      reviewPackages={reviewPackages}
      needsLiveRateOrigin={deliveryReady && reviewPackages && !!shopSettings && !checkoutShippingOrigin(shopSettings)}
    />
  );
}
