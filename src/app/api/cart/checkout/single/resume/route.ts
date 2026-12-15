import { checkoutAccountConflict } from "@/lib/checkoutRequest";
import { auth } from "@clerk/nextjs/server";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import {
  checkoutRatelimit,
  rateLimitResponse,
  safeRateLimit,
} from "@/lib/ratelimit";
import {
  getCheckoutLock,
  singleCheckoutLockKey,
} from "@/lib/checkoutSessionLock";
import {
  resolveSingleCheckoutResume,
  singleCheckoutResumeSourceIsAvailable,
} from "@/lib/singleCheckoutResume";
import { checkoutFormCurrent, isReadyCheckoutLock } from "@/lib/checkoutStockReservationRepairState";
import { stripe } from "@/lib/stripe";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { logServerError } from "@/lib/serverErrorLogger";
import { HTTP_STATUS } from "@/lib/httpStatus";
import {
  CHECKOUT_PAIR_UNAVAILABLE_MESSAGE,
  checkoutPairIsBlocked,
} from "@/lib/checkoutBlockState";
import { sellerCheckoutPrivateState } from "@/lib/sellerCheckoutPrivateAccess";
import { sellerSingleCheckoutResumeSource } from "@/lib/sellerTransactionAccess";

export const runtime = "nodejs";
export const maxDuration = 30;

const EMPTY_RESUME = Object.freeze({
  clientSecret: null,
  sessionId: null,
  completedSessionId: null,
  processingSessionId: null,
});

const UNAVAILABLE_RESUME = Object.freeze({
  error: "This checkout is no longer available.",
});

function unverifiedCheckout() {
  return privateJson(
    { error: "We couldn't verify your existing checkout. Please try again shortly." },
    { status: HTTP_STATUS.SERVICE_UNAVAILABLE },
  );
}

export async function GET(req: Request) {
  try {
    const { userId } = await auth();
    if (!userId)
      return privateJson(
        { error: "Sign in required" },
        { status: HTTP_STATUS.UNAUTHORIZED },
      );
    const accountConflict = checkoutAccountConflict(req, userId);
    if (accountConflict) return accountConflict;

    const { success, reset } = await safeRateLimit(checkoutRatelimit, `resume:${userId}`);
    if (!success)
      return privateResponse(
        rateLimitResponse(reset, "Too many payment status checks."),
      );

    const listingIds = new URL(req.url).searchParams.getAll("listingId");
    const listingId = listingIds.length === 1 ? listingIds[0] : null;
    if (!listingId || !/^[A-Za-z0-9_-]{8,191}$/.test(listingId)) {
      return privateJson(
        { error: "Invalid listing" },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    const me = await ensureUserByClerkId(userId);
    const checkoutLockKey = singleCheckoutLockKey(me.id, listingId);
    const lock = await getCheckoutLock(checkoutLockKey);
    // A preparing lock can already have a provider session. Wait for the
    // original request to publish its result before offering a new checkout.
    if (lock === null) return privateJson(EMPTY_RESUME);
    if (!isReadyCheckoutLock(lock)) return unverifiedCheckout();

    const session = await stripe.checkout.sessions.retrieve(
      lock.sessionId, {}, { timeout: 5_000, maxNetworkRetries: 0 },
    ).catch((error: unknown) => {
      logServerError(error, { source: "single_checkout_resume_retrieve", level: "warning" });
      return null;
    });
    if (!session) return unverifiedCheckout();
    // Paid/complete state is bound to the server-held Session, buyer, listing,
    // lock key and payload hash. Do not compare Stripe seller metadata to
    // itself, and do not make a terminal result depend on later listing state.
    const terminalResume = resolveSingleCheckoutResume(lock, session, {
      buyerId: me.id,
      listingId,
      checkoutLockKey,
    });
    if (terminalResume === "expired") return privateJson(EMPTY_RESUME);
    if (terminalResume === "cancel_only") return unverifiedCheckout();
    if (
      terminalResume?.completedSessionId ||
      terminalResume?.processingSessionId
    ) {
      return privateJson(terminalResume);
    }

    // Stock may be zero because this exact ready Session owns the final-unit
    // reservation. Every other mutable orderability rule must still hold:
    // resuming must not bypass a later listing, seller or account shutdown.
    const listing = await sellerSingleCheckoutResumeSource(me.id, listingId);
    if (!listing || !singleCheckoutResumeSourceIsAvailable(listing, me.id)) {
      return privateJson(UNAVAILABLE_RESUME, { status: HTTP_STATUS.CONFLICT });
    }
    const checkoutPrivateState = await sellerCheckoutPrivateState({
      buyerUserId: me.id,
      sellerProfileId: listing.seller.id,
      cartId: null,
      listingId,
    });
    if (!checkoutPrivateState) {
      return privateJson(UNAVAILABLE_RESUME, { status: HTTP_STATUS.CONFLICT });
    }
    const resumed = resolveSingleCheckoutResume(lock, session, {
      buyerId: me.id,
      listingId,
      sellerId: listing.seller.id,
      sellerStripeAccountId: checkoutPrivateState.stripeAccountId,
      checkoutLockKey,
    });
    if (!resumed || resumed === "expired") return unverifiedCheckout();
    if (await checkoutPairIsBlocked(me.id, listing.seller.userId)) {
      return privateJson(
        { error: CHECKOUT_PAIR_UNAVAILABLE_MESSAGE },
        { status: HTTP_STATUS.CONFLICT },
      );
    }
    if (resumed === "cancel_only") {
      return privateJson({
        ...UNAVAILABLE_RESUME, code: "CANCEL_ONLY", cancellationSessionId: lock.sessionId,
      }, { status: HTTP_STATUS.CONFLICT });
    }
    if (resumed.clientSecret && !checkoutFormCurrent(session.expires_at)) return unverifiedCheckout();
    return privateJson(resumed);
  } catch (error) {
    if (isAccountAccessError(error)) {
      return privateJson(
        { error: error.message, code: error.code },
        { status: error.status },
      );
    }
    logServerError(error, {
      source: "single_checkout_resume",
      tags: { route: "/api/cart/checkout/single/resume" },
    });
    return privateJson(
      { error: "Server error" },
      { status: HTTP_STATUS.INTERNAL_SERVER_ERROR },
    );
  }
}
