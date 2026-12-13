import { redirect } from "next/navigation";
import { ensureSeller } from "@/lib/ensureSeller";
import { stripe } from "@/lib/stripe";
import OnboardingWizard from "./OnboardingWizard";
import { mirrorStripeChargesEnabled } from "@/lib/stripeWebhookMirror";
import { logServerError } from "@/lib/serverErrorLogger";
import { safeRateLimit, stripeConnectRatelimit } from "@/lib/ratelimit";
import type { Metadata } from "next";
import { isSupportedStripeConnectAccountVersion } from "@/lib/stripeConnectV2State";
import { sellerOwnerDeliveryState } from "@/lib/sellerDeliveryReadiness";
import { sellerOwnerOnboardingState } from "@/lib/sellerOwnerPrivateAccess";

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

  const [sp, delivery] = await Promise.all([
    sellerOwnerOnboardingState(seller.id, seller.userId),
    sellerOwnerDeliveryState(seller.id, seller.userId),
  ]);

  if (!sp || !delivery || sp.onboardingComplete) {
    redirect("/dashboard");
  }

  // Check actual Stripe account status (charges_enabled), not just whether an account ID exists
  const hasStripeAccount = !!sp.stripeAccountId?.trim() && isSupportedStripeConnectAccountVersion(sp.stripeAccountVersion);
  let chargesEnabled = hasStripeAccount && sp.chargesEnabled;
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
        chargesEnabled: account.charges_enabled ?? false,
        expectedSellerId: seller.id,
        route: "/dashboard/onboarding",
      });
      chargesEnabled = mirrorResult.matched && mirrorResult.sellerId === seller.id && mirrorResult.chargesEnabled;
    } catch (error) {
      logServerError(error, {
        source: "onboarding_stripe_connect_status_refresh",
        extra: { sellerId: seller.id, hasStripeAccountId: true },
      });
      // A failed refresh does not unlink an existing account. Keep the status retry available.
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
      listingCount={delivery.hasListing ? sp._count.listings : 0}
      latestListing={delivery.hasListing ? sp.listings[0] ?? null : null}
      deliveryReady={delivery.deliveryReady}
    />
  );
}
