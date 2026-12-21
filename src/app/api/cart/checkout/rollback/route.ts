import { checkoutAccountConflict } from "@/lib/checkoutRequest";
import { auth } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";
import { z } from "zod";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import {
  cartMutationRatelimit,
  rateLimitResponse,
  safeRateLimit,
} from "@/lib/ratelimit";
import { stripe } from "@/lib/stripe";
import { mapWithConcurrency } from "@/lib/concurrency";
import {
  checkoutRecoveryOptions, checkoutStockReservationRepairAction,
  isCheckoutSessionId, matchesPaymentSession, matchesReservedSession, resolveLostCheckoutExpiry, sameCheckoutIdentity,
} from "@/lib/checkoutStockReservationRepairState";
import {
  restoreBuyerExpiredCheckoutStockOnce,
} from "@/lib/checkoutStockRestore";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";

const RollbackSchema = z.object({
  sessionIds: z.array(z.string().refine(isCheckoutSessionId)).min(1).max(20),
});

export const runtime = "nodejs";
export const maxDuration = 60;
const CHECKOUT_ROLLBACK_BODY_MAX_BYTES = 16 * 1024;

// Do not let a transport failure change a buyer's cancellation result.
function warn(tags: { source: string }) {
  try {
    Sentry.captureMessage("Checkout cancellation could not be confirmed", { level: "warning", tags });
  } catch {
    // The caller still needs the per-session outcome.
  }
}

export async function POST(req: Request) {
  // Leave time for the local transaction and for returning partial results.
  const deadline = Date.now() + 45_000;
  try {
    const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
    if (crossOriginRejection) {
      return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    }

    const { userId } = await auth();
    if (!userId)
      return privateJson({ error: "Sign in required" }, { status: HTTP_STATUS.UNAUTHORIZED });

    const accountConflict = checkoutAccountConflict(req, userId);
    if (accountConflict) return accountConflict;

    const me = await ensureUserByClerkId(userId);
    const rl = await safeRateLimit(cartMutationRatelimit, me.id);
    if (!rl.success) {
      return privateResponse(
        rateLimitResponse(
          rl.reset,
          "Too many requests.",
        ),
      );
    }

    let parsed;
    try {
      parsed = RollbackSchema.parse(
        await readBoundedJson(req, CHECKOUT_ROLLBACK_BODY_MAX_BYTES),
      );
    } catch (error) {
      if (isRequestBodyTooLargeError(error)) {
        return privateJson(
          { error: "Request body too large" },
          { status: HTTP_STATUS.PAYLOAD_TOO_LARGE },
        );
      }
      if (isInvalidJsonBodyError(error)) {
        return privateJson({ error: "Invalid JSON" }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (error instanceof z.ZodError) {
        return privateJson(
          { error: "Invalid input", details: error.issues },
          { status: HTTP_STATUS.BAD_REQUEST },
        );
      }
      throw error;
    }

    const sessionIds = [...new Set(parsed.sessionIds)];
    const options = () => req.signal.aborted ? null : checkoutRecoveryOptions(deadline);
    const attempts = await mapWithConcurrency(sessionIds, 4, async sessionId => {
      const failed = (reason: string) => ({ sessionId, status: "failed", reason });
      const read = options();
      if (!read) return failed("retrieve_failed");
      let session: Stripe.Checkout.Session;
      try {
        session = await stripe.checkout.sessions.retrieve(sessionId, {}, read);
      } catch {
        warn({ source: "cart_checkout_rollback_retrieve" });
        return failed("retrieve_failed");
      }
      if (!matchesPaymentSession(session, sessionId) || session.ui_mode !== "embedded") return failed("retrieve_failed");
      const metadata = session.metadata ?? {};
      if (metadata.buyerId !== me.id) return failed("not_found");

      let action = checkoutStockReservationRepairAction(session);
      // Older paid and processing sessions may have no reservation.
      const reservationId = metadata.checkoutReservationId;
      if (action !== "paid" && action !== "completed_unpaid" &&
          !matchesReservedSession(session, sessionId, reservationId)) return failed("retrieve_failed");
      const attemptedExpiry = action === "expire_and_restore";
      if (attemptedExpiry) {
        const expiry = options();
        if (!expiry) return failed("expire_failed");
        try {
          const reply = await stripe.checkout.sessions.expire(sessionId, {}, expiry);
          if (!sameCheckoutIdentity(session, reply) || reply.ui_mode !== "embedded") return failed("expire_failed");
          action = checkoutStockReservationRepairAction(reply);
        } catch {
          const observed = await resolveLostCheckoutExpiry(session, deadline,
            (id, config) => stripe.checkout.sessions.retrieve(id, {}, config), req.signal);
          if (!observed) {
            warn({ source: "cart_checkout_rollback_expire" });
            return failed("expire_failed");
          }
          action = observed;
        }
      }

      if (action === "paid") return failed("already_paid");
      if (action === "completed_unpaid") return failed("already_completed");
      if (action !== "restore") return failed(attemptedExpiry ? "expire_failed" : "retrieve_failed");

      // Even if the browser disconnected, settle a confirmed expiry. The
      // database checks for a concurrent order under the webhook's lock.
      try {
        const result = await restoreBuyerExpiredCheckoutStockOnce({
          buyerId: me.id,
          sessionId,
          metadata,
        });
        if (result === "restored" || result === "terminal") return { sessionId, status: "restored" };
        return failed(result === "completed" ? "already_completed" : "restore_failed");
      } catch {
        warn({ source: "cart_checkout_rollback_restore" });
        return failed("restore_failed");
      }
    });
    const results = attempts.map((attempt, i) => {
      if (attempt.status === "fulfilled") return attempt.value;
      warn({ source: "cart_checkout_rollback" });
      return { sessionId: sessionIds[i], status: "failed", reason: "unknown" };
    });

    return privateJson({
      ok: results.every((result) => result.status !== "failed"),
      results,
    });
  } catch {
    warn({ source: "cart_checkout_rollback" });
    return privateJson(
      { error: "Server error rolling back checkout" },
      { status: HTTP_STATUS.INTERNAL_SERVER_ERROR },
    );
  }
}
