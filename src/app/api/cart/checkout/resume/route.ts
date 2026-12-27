import { checkoutAccountConflict } from "@/lib/checkoutRequest";
import { auth } from "@clerk/nextjs/server";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import {
  cartCheckoutLockKey,
  getCheckoutLock,
} from "@/lib/checkoutSessionLock";
import { clientSecretMatchesSession, isCheckoutSessionId } from "@/lib/checkoutSessionHandle";
import { stripe } from "@/lib/stripe";
import {
  cartReadRatelimit,
  checkoutRatelimit,
  rateLimitResponse,
  safeRateLimit,
} from "@/lib/ratelimit";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { logServerError } from "@/lib/serverErrorLogger";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { ownerCartForCheckoutResume } from "@/lib/cartOwnerAccess";
import { resumeCheckoutStockReservations } from "@/lib/checkoutStockReservationAuthority";
import { getBlockedUserIdsFor } from "@/lib/blocks";

export const runtime = "nodejs";

type ResumedShippingAddress = {
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  phone: string | null;
};

function shippingAddressFromMetadata(
  metadata: Record<string, string>,
): ResumedShippingAddress | null {
  const name = metadata.quotedToName;
  const line1 = metadata.quotedToLine1;
  const city = metadata.quotedToCity;
  const state = metadata.quotedToState;
  const postalCode = metadata.quotedToPostalCode;
  if (!name || !line1 || !city || !state || !postalCode) return null;
  return {
    name,
    line1,
    line2: metadata.quotedToLine2 || null,
    city,
    state,
    postalCode,
    phone: metadata.quotedToPhone || null,
  };
}

// An incomplete result is neither an empty cart nor a smaller checkout.
// Never send a partial list of payable sessions on a verification failure.
function unavailable() {
  return privateJson(
    { error: "We couldn’t verify every payment. Check your orders and try again." },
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

    // The cart asks this on every load, so it must not spend checkout attempts
    // or look up finished sessions at Stripe.
    const openOnly = new URL(req.url).searchParams.get("open") === "1";
    const { success, reset } = await safeRateLimit(
      openOnly ? cartReadRatelimit : checkoutRatelimit,
      userId,
    );
    if (!success)
      return privateResponse(
        rateLimitResponse(reset, "Too many checkout attempts."),
      );

    const me = await ensureUserByClerkId(userId);
    const cart = await ownerCartForCheckoutResume(me.id);

    const cartId = cart?.id ?? null;
    const sellers = new Map<string, { name: string; userId: string }>();
    for (const item of cart?.items ?? []) {
      if (!sellers.has(item.listing.sellerId)) {
        sellers.set(item.listing.sellerId, {
          name: item.listing.seller.displayName,
          userId: item.listing.seller.userId,
        });
      }
    }
    const blockedUserIds = await getBlockedUserIdsFor(me.id);

    const clientSecrets: {
      sellerId: string;
      sellerName: string;
      secret: string;
      sessionId: string;
    }[] = [];
    const completedSessionIds: string[] = [];
    const expiredSessionIds: string[] = [];
    const completedSessionIdSet = new Set<string>();
    const processingSessions: { sellerId: string; sessionId: string }[] = [];
    const processingSessionIdSet = new Set<string>();
    let shippingAddress: ResumedShippingAddress | null = null;
    let activeCheckoutGroupId: string | null = null;

    for (const [sellerId, seller] of sellers) {
      if (!cartId) continue;
      const checkoutLockKey = cartCheckoutLockKey(cartId, sellerId);
      const lock = await getCheckoutLock(checkoutLockKey);
      if (!lock) continue;
      if (lock.state !== "ready" || !isCheckoutSessionId(lock.sessionId) ||
          typeof lock.payloadHash !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(lock.payloadHash))
        return unavailable();

      let session: Awaited<
        ReturnType<typeof stripe.checkout.sessions.retrieve>
      >;
      try {
        // The cart waits for this on every load, so a slow Stripe must not stall it.
        session = await stripe.checkout.sessions.retrieve(
          lock.sessionId,
          {},
          {
            timeout: 5_000,
            maxNetworkRetries: 0,
          },
        );
      } catch (error) {
        logServerError(error, {
          source: "cart_checkout_resume_lock_retrieve",
          level: "warning",
          extra: { stripeSessionId: lock.sessionId },
        });
        return unavailable();
      }
      const metadata = session.metadata ?? {};
      if (
        session.id !== lock.sessionId ||
        session.mode !== "payment" || session.ui_mode !== "embedded" ||
        metadata.checkoutPayloadHash !== lock.payloadHash ||
        metadata.buyerId !== me.id ||
        metadata.cartId !== cartId ||
        metadata.sellerId !== sellerId ||
        metadata.checkoutLockKey !== checkoutLockKey
      ) {
        return unavailable();
      }
      // An expired lock can linger until its cleanup webhook runs. It must
      // not choose the group for a later checkout.
      if (session.status === "expired" && session.payment_status === "unpaid") {
        // Only a verified session can establish expiry. A missing lock cannot.
        expiredSessionIds.push(session.id);
        continue;
      }
      if (!metadata.checkoutGroupId || metadata.checkoutGroupId.length > 100 ||
          (activeCheckoutGroupId && activeCheckoutGroupId !== metadata.checkoutGroupId))
        return unavailable();
      activeCheckoutGroupId = metadata.checkoutGroupId;
      if (session.payment_status === "paid") {
        completedSessionIds.push(session.id);
        completedSessionIdSet.add(session.id);
        shippingAddress ??= shippingAddressFromMetadata(metadata);
        continue;
      }
      if (session.status === "complete") {
        processingSessions.push({ sellerId, sessionId: session.id });
        processingSessionIdSet.add(session.id);
        shippingAddress ??= shippingAddressFromMetadata(metadata);
        continue;
      }
      if (blockedUserIds.has(seller.userId)) continue;
      if (session.status !== "open" || session.payment_status !== "unpaid")
        return unavailable();

      const sessionClientSecret = session.client_secret;
      if (!clientSecretMatchesSession(session.id, sessionClientSecret) ||
          sessionClientSecret !== lock.clientSecret) return unavailable();

      shippingAddress ??= shippingAddressFromMetadata(metadata);
      clientSecrets.push({
        sellerId,
        sellerName: seller.name,
        secret: sessionClientSecret,
        sessionId: session.id,
      });
    }

    if (openOnly) {
      return privateJson({
        clientSecrets,
        completedSessionIds,
        processingSessions,
        shippingAddress,
      });
    }

    const recentCompletedReservationRows =
      await resumeCheckoutStockReservations({
        buyerId: me.id,
        checkoutGroupId: activeCheckoutGroupId,
      });
    const completedCheckoutGroupId =
      activeCheckoutGroupId ??
      recentCompletedReservationRows[0]?.checkoutGroupId ??
      null;
    const recentCompletedReservations = completedCheckoutGroupId
      ? recentCompletedReservationRows
      : [];

    for (const reservation of recentCompletedReservations) {
      if (!isCheckoutSessionId(reservation.stripeSessionId) ||
          reservation.checkoutGroupId !== completedCheckoutGroupId) return unavailable();
      if (
        completedSessionIdSet.has(reservation.stripeSessionId) ||
        processingSessionIdSet.has(reservation.stripeSessionId)
      )
        continue;
      let session: Awaited<
        ReturnType<typeof stripe.checkout.sessions.retrieve>
      >;
      try {
        session = await stripe.checkout.sessions.retrieve(
          reservation.stripeSessionId, {}, { timeout: 5_000, maxNetworkRetries: 0 },
        );
      } catch (error) {
        logServerError(error, {
          source: "cart_checkout_resume_completed_session_retrieve",
          level: "warning",
          extra: { stripeSessionId: reservation.stripeSessionId },
        });
        return unavailable();
      }
      const metadata = session.metadata ?? {};
      if (
        session.id !== reservation.stripeSessionId ||
        session.mode !== "payment" || session.ui_mode !== "embedded" ||
        metadata.buyerId !== me.id ||
        !metadata.cartId || (cartId && metadata.cartId !== cartId) ||
        metadata.checkoutGroupId !== completedCheckoutGroupId
      ) return unavailable();
      if (session.payment_status === "paid") {
        completedSessionIds.push(session.id);
        completedSessionIdSet.add(session.id);
      } else if (
        session.status === "complete" &&
        typeof metadata.sellerId === "string" &&
        metadata.sellerId
      ) {
        processingSessions.push({
          sellerId: metadata.sellerId,
          sessionId: session.id,
        });
        processingSessionIdSet.add(session.id);
      } else {
        return unavailable();
      }
      shippingAddress ??= shippingAddressFromMetadata(metadata);
    }

    return privateJson({
      clientSecrets,
      completedSessionIds,
      processingSessions,
      ...(processingSessions.length || completedSessionIds.length
        ? { checkoutSource: activeCheckoutGroupId ? "active" : "history" } : {}),
      ...(expiredSessionIds.length ? { expiredSessionIds } : {}),
      shippingAddress,
    });
  } catch (err) {
    if (isAccountAccessError(err)) {
      return privateJson(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    logServerError(err, {
      source: "cart_checkout_resume",
      tags: { route: "/api/cart/checkout/resume" },
    });
    return privateJson(
      { error: "Server error" },
      { status: HTTP_STATUS.INTERNAL_SERVER_ERROR },
    );
  }
}
