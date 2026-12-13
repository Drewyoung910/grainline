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
import { checkoutStockReservationRepairAction, matchesPaymentSession, matchesReservedSession } from "@/lib/checkoutStockReservationRepairState";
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
  sessionIds: z.array(z.string().min(1)).min(1).max(20),
});

export const runtime = "nodejs";
export const maxDuration = 60;
const CHECKOUT_ROLLBACK_BODY_MAX_BYTES = 16 * 1024;

export async function POST(req: Request) {
  try {
    const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
    if (crossOriginRejection) {
      return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    }

    const { userId } = await auth();
    if (!userId)
      return privateJson({ error: "Sign in required" }, { status: HTTP_STATUS.UNAUTHORIZED });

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

    const results: Array<{
      sessionId: string;
      status: "restored" | "failed";
      reason?: string;
    }> = [];

    const sessionIds = [...new Set(parsed.sessionIds)];
    for (const sessionId of sessionIds) {
      let session: Stripe.Checkout.Session;
      try {
        session = await stripe.checkout.sessions.retrieve(sessionId);
      } catch (error) {
        Sentry.captureException(error, {
          tags: { source: "cart_checkout_rollback_retrieve" },
        });
        results.push({ sessionId, status: "failed", reason: "retrieve_failed" });
        continue;
      }

      if (!matchesPaymentSession(session, sessionId)) {
        results.push({ sessionId, status: "failed", reason: "retrieve_failed" });
        continue;
      }
      const metadata = session.metadata ?? {};
      if (metadata.buyerId !== me.id) {
        results.push({ sessionId, status: "failed", reason: "not_found" });
        continue;
      }

      let action = checkoutStockReservationRepairAction(session);
      // A paid or processing result still matters for an older checkout.
      // Only touch stock or expire a session with a reservation binding.
      const reservationId = metadata.checkoutReservationId;
      if (action !== "paid" && action !== "completed_unpaid" &&
          !matchesReservedSession(session, sessionId, reservationId)) {
        results.push({ sessionId, status: "failed", reason: "retrieve_failed" });
        continue;
      }
      const attemptedExpiry = action === "expire_and_restore";
      if (attemptedExpiry) {
        try {
          const reply = await stripe.checkout.sessions.expire(sessionId);
          if (!matchesReservedSession(reply, sessionId, reservationId) ||
              reply.livemode !== session.livemode || reply.metadata?.buyerId !== me.id) {
            results.push({ sessionId, status: "failed", reason: "expire_failed" });
            continue;
          }
          action = checkoutStockReservationRepairAction(reply);
        } catch (error) {
          Sentry.captureException(error, {
            tags: { source: "cart_checkout_rollback_expire" },
          });
          results.push({ sessionId, status: "failed", reason: "expire_failed" });
          continue;
        }
      }

      if (action !== "restore") {
        const reason = action === "paid" ? "already_paid"
          : action === "completed_unpaid" ? "already_completed"
          : attemptedExpiry ? "expire_failed" : "retrieve_failed";
        results.push({ sessionId, status: "failed", reason });
        continue;
      }

      try {
        const result = await restoreBuyerExpiredCheckoutStockOnce({
          buyerId: me.id,
          sessionId,
          metadata,
        });
        // The database checks for a local order under the same lock used
        // by the webhook. Do not return the buyer to a second payment.
        if (result === "restored" || result === "terminal") {
          results.push({ sessionId, status: "restored" });
        } else {
          results.push({ sessionId, status: "failed",
            reason: result === "completed" ? "already_completed" : "restore_failed" });
        }
      } catch (error) {
        Sentry.captureException(error, {
          tags: { source: "cart_checkout_rollback_restore" },
        });
        results.push({ sessionId, status: "failed", reason: "restore_failed" });
      }
    }

    return privateJson({
      ok: results.every((result) => result.status !== "failed"),
      results,
    });
  } catch (error) {
    Sentry.captureException(error, {
      tags: { source: "cart_checkout_rollback" },
    });
    return privateJson(
      { error: "Server error rolling back checkout" },
      { status: HTTP_STATUS.INTERNAL_SERVER_ERROR },
    );
  }
}
