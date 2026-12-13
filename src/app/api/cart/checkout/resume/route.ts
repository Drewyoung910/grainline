import { auth } from "@clerk/nextjs/server";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import {
  cartCheckoutLockKey,
  getCheckoutLock,
} from "@/lib/checkoutSessionLock";
import {
  isReadyCheckoutLock,
  matchesPaymentSession,
} from "@/lib/checkoutStockReservationRepairState";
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
    // A finished payment can outlive its cart line. Use its group only
    // when there is no payment left to resume or wait for.
    const paid = new Map<string, string>();
    const completedSessionIds: string[] = [];
    const completedSessionIdSet = new Set<string>();
    const processingSessions: { sellerId: string; sessionId: string }[] = [];
    const processingSessionIdSet = new Set<string>();
    let shippingAddress: ResumedShippingAddress | null = null;
    let activeCheckoutGroupId: string | null = null;

    for (const [sellerId, seller] of sellers) {
      if (!cartId) continue;
      const checkoutLockKey = cartCheckoutLockKey(cartId, sellerId);
      const lock = await getCheckoutLock(checkoutLockKey);
      if (lock?.state !== "ready") continue;
      if (!isReadyCheckoutLock(lock)) {
        if (openOnly) continue;
        return unverifiedCheckout();
      }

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
        if (!openOnly) throw error;
        logServerError(error, {
          source: "cart_checkout_resume_open_retrieve",
          level: "warning",
        });
        continue;
      }
      const metadata = session?.metadata ?? {};
      if (
        !matchesPaymentSession(session, lock.sessionId) ||
        session.ui_mode !== "embedded" ||
        metadata.buyerId !== me.id ||
        metadata.cartId !== cartId ||
        metadata.sellerId !== sellerId ||
        metadata.checkoutLockKey !== checkoutLockKey ||
        metadata.checkoutPayloadHash !== lock.payloadHash ||
        typeof metadata.checkoutGroupId !== "string" ||
        !metadata.checkoutGroupId.trim() ||
        metadata.checkoutGroupId.length > 100
      ) {
        if (openOnly) continue;
        return unverifiedCheckout();
      }

      // An expired or blocked open checkout must not select the group
      // or supply a delivery address for another seller's payment.
      if (session.status === "expired" && session.payment_status === "unpaid")
        continue;
      if (session.status === "complete") {
        if (session.payment_status !== "paid" && session.payment_status !== "unpaid") {
          if (openOnly) continue;
          return unverifiedCheckout();
        }
      } else if (
        session.status !== "open" || session.payment_status !== "unpaid" ||
        session.client_secret !== lock.clientSecret
      ) {
        if (openOnly) continue;
        return unverifiedCheckout();
      }
      if (session.payment_status === "paid") {
        if (!openOnly) paid.set(session.id, metadata.checkoutGroupId);
        continue;
      }
      if (session.status === "open" && blockedUserIds.has(seller.userId)) continue;
      if (activeCheckoutGroupId && activeCheckoutGroupId !== metadata.checkoutGroupId)
        continue;
      activeCheckoutGroupId = metadata.checkoutGroupId;
      if (session.status === "complete") {
        processingSessions.push({ sellerId, sessionId: session.id });
        processingSessionIdSet.add(session.id);
        continue;
      }
      if (!openOnly) shippingAddress ??= shippingAddressFromMetadata(metadata);
      clientSecrets.push({
        sellerId,
        sellerName: seller.name,
        secret: lock.clientSecret,
        sessionId: session.id,
      });
    }

    if (openOnly) {
      // Keep the existing keys for cached clients. The cart banner needs
      // only seller/session handles, never credentials or the buyer's address.
      return privateJson({
        clientSecrets: clientSecrets.map(({ sellerId, sessionId }) => ({ sellerId, sessionId })),
        completedSessionIds: [],
        processingSessions,
        shippingAddress: null,
      });
    }

    for (const [sessionId, groupId] of paid) {
      activeCheckoutGroupId ??= groupId;
      if (groupId !== activeCheckoutGroupId) continue;
      completedSessionIds.push(sessionId);
      completedSessionIdSet.add(sessionId);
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

    // If the only evidence of payment is temporarily unreadable, do not
    // send the buyer back to start over. Keep other verified sellers usable.
    let unresolvedOrder = false;
    for (const reservation of recentCompletedReservations) {
      if (
        !reservation.stripeSessionId ||
        reservation.checkoutGroupId !== completedCheckoutGroupId ||
        completedSessionIdSet.has(reservation.stripeSessionId) ||
        processingSessionIdSet.has(reservation.stripeSessionId)
      )
        continue;
      let session: Awaited<
        ReturnType<typeof stripe.checkout.sessions.retrieve>
      >;
      try {
        session = await stripe.checkout.sessions.retrieve(
          reservation.stripeSessionId,
          {},
          { timeout: 5_000, maxNetworkRetries: 0 },
        );
      } catch (error) {
        unresolvedOrder = true;
        logServerError(error, {
          source: "cart_checkout_resume_completed_session_retrieve",
          level: "warning",
        });
        continue;
      }
      if (
        !matchesPaymentSession(session, reservation.stripeSessionId) ||
        session.status !== "complete" ||
        session.ui_mode !== "embedded"
      ) {
        unresolvedOrder = true;
        continue;
      }
      const metadata = session.metadata ?? {};
      if (
        metadata.buyerId !== me.id ||
        !metadata.cartId ||
        metadata.checkoutGroupId !== completedCheckoutGroupId
      ) {
        unresolvedOrder = true;
        continue;
      }
      if (cartId && metadata.cartId !== cartId) continue;
      if (session.payment_status === "paid") {
        completedSessionIds.push(session.id);
        completedSessionIdSet.add(session.id);
      } else if (
        session.payment_status === "unpaid" &&
        typeof metadata.sellerId === "string" &&
        metadata.sellerId
      ) {
        processingSessions.push({
          sellerId: metadata.sellerId,
          sessionId: session.id,
        });
        processingSessionIdSet.add(session.id);
      } else {
        unresolvedOrder = true;
      }
    }

    if (
      unresolvedOrder &&
      !clientSecrets.length &&
      !completedSessionIds.length &&
      !processingSessions.length
    ) return unverifiedCheckout();

    return privateJson({
      clientSecrets,
      completedSessionIds,
      processingSessions,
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
