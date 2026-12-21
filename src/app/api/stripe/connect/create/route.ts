import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { safeInternalReturnUrl } from "@/lib/internalReturnUrl";
import { stripeConnectRatelimit, safeRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import {
  createStripeConnectV2Account,
  STRIPE_CONNECT_ACCOUNT_VERSION,
  STRIPE_CONNECT_COUNTRY,
  STRIPE_CONNECT_CONTROLLER_SUMMARY,
  isSupportedStripeConnectAccountVersion,
} from "@/lib/stripeConnectV2";
import { mirrorStripeChargesEnabled } from "@/lib/stripeWebhookMirror";
import { isRequestBodyTooLargeError, readOptionalBoundedJson } from "@/lib/requestBody";
import { z } from "zod";
import { revalidatePublicSellerVisibilityCaches } from "@/lib/searchCache";
import { APP_BASE_URL } from "@/lib/appBaseUrl";
import { logServerError } from "@/lib/serverErrorLogger";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { bindSellerStripeAccount, sellerStripeOwnerState } from "@/lib/sellerStripePrivateAccess";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";

const ConnectCreateSchema = z.object({
  returnUrl: z.string().min(1).max(500).optional().nullable(),
});

const APP_URL = APP_BASE_URL;
const STRIPE_CONNECT_CREATE_BODY_MAX_BYTES = 8 * 1024;

export async function POST(req: Request) {
  if (getExplicitCrossOriginPostRejection(req)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });

  const { success: rlOk, reset } = await safeRateLimit(stripeConnectRatelimit, userId);
  if (!rlOk) return privateResponse(rateLimitResponse(reset, "Too many requests."));

  let me: Awaited<ReturnType<typeof ensureUserByClerkId>>;
  try {
    me = await ensureUserByClerkId(userId);
  } catch (err) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;
    throw err;
  }

  const seller = await sellerStripeOwnerState(me.id);
  if (seller && req.headers.get("X-Setup-Shop") !== seller.id) {
    return privateJson({ error: "Your shop changed. Reload this page before continuing." }, { status: HTTP_STATUS.CONFLICT });
  }
  if (!seller) return privateJson({ error: "Seller profile not found" }, { status: HTTP_STATUS.NOT_FOUND });

  // Optional custom return URL (used by onboarding wizard)
  let customReturnUrl: string | undefined;
  try {
    const body = ConnectCreateSchema.parse(await readOptionalBoundedJson(req, STRIPE_CONNECT_CREATE_BODY_MAX_BYTES, {}));
    customReturnUrl = safeInternalReturnUrl(body.returnUrl, APP_URL) ?? undefined;
  } catch (error) {
    if (isRequestBodyTooLargeError(error)) {
      return privateJson({ error: "Request body too large" }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE });
    }
    // no body or invalid JSON — use default
  }

  let accountId = seller.stripeAccountId;

  if (!accountId) {
    const account = await createStripeConnectV2Account({
      email: me.email,
      country: STRIPE_CONNECT_COUNTRY,
      idempotencyKey: `connect-v2-account:${seller.id}`,
    });
    await bindSellerStripeAccount(prisma, {
      userId: me.id,
      sellerProfileId: seller.id,
      stripeAccountId: account.id,
      stripeAccountVersion: STRIPE_CONNECT_ACCOUNT_VERSION,
      stripeControllerType: STRIPE_CONNECT_CONTROLLER_SUMMARY,
    });
    if (seller.chargesEnabled) {
      revalidatePublicSellerVisibilityCaches();
    }
    accountId = account.id;
  } else if (!isSupportedStripeConnectAccountVersion(seller.stripeAccountVersion)) {
    return privateJson(
      { error: "This Stripe account was created with an older onboarding flow. Contact support to reconnect payouts." },
      { status: HTTP_STATUS.CONFLICT },
    );
  } else {
    // Refresh charges_enabled status from Stripe
    try {
      const account = await stripe.accounts.retrieve(accountId);
      const mirror = await mirrorStripeChargesEnabled({
        accountId,
        account,
        expectedSellerId: seller.id,
        route: "/api/stripe/connect/create",
      });
      if (!mirror.matched || mirror.sellerId !== seller.id || !mirror.localAccountActive) {
        throw new Error("Stripe account link unavailable");
      }
    } catch (error) {
      logServerError(error, {
        source: "stripe_connect_create_status_refresh",
        extra: {
          stripeAccountVersion: seller.stripeAccountVersion ?? "legacy",
          previousChargesEnabled: seller.chargesEnabled,
        },
      });
      // Never issue an onboarding link using a stale association.
      return privateJson(
        { error: "We couldn’t verify your Stripe connection. Please try again in a few minutes." },
        { status: HTTP_STATUS.SERVICE_UNAVAILABLE },
      );
    }
  }

  // Creation and verification can outlive an unlink or reassignment.
  const current = await sellerStripeOwnerState(me.id);
  if (!current || current.id !== seller.id || current.stripeAccountId !== accountId
    || !isSupportedStripeConnectAccountVersion(current.stripeAccountVersion)) {
    return privateJson({ error: "Your connection changed. Refresh and try again." }, { status: HTTP_STATUS.CONFLICT });
  }

  const refreshUrl = new URL("/dashboard/seller", APP_URL).toString();
  const returnUrl = customReturnUrl ?? new URL("/dashboard/seller?onboarded=1", APP_URL).toString();

  const link = await stripe.accountLinks.create({
    account: accountId!,
    refresh_url: refreshUrl,
    return_url: returnUrl,
    type: "account_onboarding",
  });

  return privateJson({ url: link.url });
}
