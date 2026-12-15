import * as Sentry from "@sentry/nextjs";
import { prisma } from "@/lib/db";
import { renderShopPausedEmail, sendRenderedEmail } from "@/lib/email";
import { userEmailDeliveryRecipient } from "@/lib/userEmailDeliveryAccess";
import { logSecurityEvent } from "@/lib/security";
import { expireOpenCheckoutSessionsForSeller } from "@/lib/checkoutSessionExpiry";
import { revalidatePublicSellerVisibilityCaches } from "@/lib/searchCache";
import { logSystemActionOrThrow } from "@/lib/systemAudit";
import {
  sellerStripeMirrorState,
  updateSellerStripeChargesEnabled,
} from "@/lib/sellerStripePrivateAccess";

type StripeAccountMirrorActorType = "cron" | "webhook" | "system";

export async function mirrorStripeChargesEnabled({
  accountId,
  account,
  expectedSellerId,
  route = "/api/stripe/webhook",
  actorType,
  actorId,
  deadline,
}: {
  accountId: string;
  account: { id: string; charges_enabled?: boolean | null; deleted?: unknown };
  expectedSellerId?: string;
  route?: string;
  actorType?: StripeAccountMirrorActorType;
  actorId?: string | null;
  deadline?: number;
}) {
  // An incomplete read must not disable checkout, expire sessions or notify
  // the maker. Terminal account closures have their own webhook handler.
  if (!accountId || account?.id !== accountId || (account.deleted !== undefined && account.deleted !== false) ||
      typeof account.charges_enabled !== "boolean") {
    throw new Error("Stripe account status could not be verified");
  }
  const chargesEnabled = account.charges_enabled;
  const seller = await sellerStripeMirrorState(accountId);

  if (expectedSellerId !== undefined && seller?.id !== expectedSellerId) {
    throw new Error("Stripe account link changed");
  }
  if (!seller) return { matched: false as const };

  const localAccountActive = seller.ownerAccountActive === true;
  const effectiveChargesEnabled = chargesEnabled && localAccountActive;
  const result = {
    matched: true as const,
    sellerId: seller.id,
    previousChargesEnabled: seller.chargesEnabled,
    chargesEnabled: effectiveChargesEnabled,
    changed: seller.chargesEnabled !== effectiveChargesEnabled,
    localAccountActive,
  };
  if (!localAccountActive && chargesEnabled) {
    logSecurityEvent("ownership_violation", {
      userId: seller.userId,
      route,
      reason: `Ignored Stripe charges_enabled=true for inactive local account: ${accountId}`,
    });
  }
  if (!result.changed) return result;

  const auditActorType =
    actorType ?? (route.startsWith("/api/cron/") ? "cron" : route.startsWith("/api/stripe/webhook") ? "webhook" : "system");
  await prisma.$transaction(async (tx) => {
    await updateSellerStripeChargesEnabled(
      tx,
      seller.id,
      accountId,
      effectiveChargesEnabled,
    );
    await logSystemActionOrThrow({
      client: tx,
      actorType: auditActorType,
      actorId: actorId ?? null,
      action: "STRIPE_ACCOUNT_CHARGES_UPDATED",
      targetType: "SELLER_PROFILE",
      targetId: seller.id,
      metadata: {
        route,
        stripeAccountId: accountId,
        stripeChargesEnabled: chargesEnabled,
        previousChargesEnabled: seller.chargesEnabled,
        chargesEnabled: effectiveChargesEnabled,
        localAccountActive,
      },
    });
  });
  revalidatePublicSellerVisibilityCaches();

  if (!effectiveChargesEnabled) {
    if (!chargesEnabled || localAccountActive) {
      logSecurityEvent("ownership_violation", {
        userId: seller.userId,
        route,
        reason: `Seller Stripe account disabled by Stripe: ${accountId}`,
      });
    }
    await expireOpenCheckoutSessionsForSeller({
      sellerId: seller.id,
      stripeAccountId: accountId,
      deadline,
      source: route === "/api/stripe/webhook/v2" ? "stripe_v2_charges_disabled" : "stripe_charges_disabled",
    });
    // Their shop just disappeared. A banned account is told through the ban instead.
    if (localAccountActive) {
      try {
        const recipient = await userEmailDeliveryRecipient(prisma, { userId: seller.userId });
        if (recipient) {
          // The change check is not locked, so two webhooks can both see it. Resend
          // drops the second send with the same key. A Resend outage still loses it.
          await sendRenderedEmail(
            renderShopPausedEmail({ to: recipient.email, name: recipient.name }),
            { idempotencyKey: `shop-paused:${seller.id}:${new Date().toISOString().slice(0, 10)}` },
          );
        }
      } catch (error) {
        Sentry.captureException(error, {
          level: "warning",
          tags: { source: "stripe_charges_disabled_email" },
          extra: { sellerId: seller.id },
        });
      }
    }
  }

  return result;
}
