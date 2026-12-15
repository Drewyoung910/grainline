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
import { isCheckoutSessionId } from "@/lib/checkoutSessionHandle";
import { stripe } from "@/lib/stripe";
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
        session = await stripe.checkout.sessions.retrieve(sessionId, {
          expand: ["line_items.data.price.product"],
        });
      } catch (error) {
        Sentry.captureException(error, {
          tags: { source: "cart_checkout_rollback_retrieve" },
          extra: { stripeSessionId: sessionId },
        });
        results.push({ sessionId, status: "failed", reason: "retrieve_failed" });
        continue;
      }

      const metadata = (session.metadata ?? {}) as Record<
        string,
        string | undefined
      >;
      if (session.id !== sessionId || session.mode !== "payment" || session.ui_mode !== "embedded") {
        results.push({ sessionId, status: "failed", reason: "retrieve_failed" });
        continue;
      }
      if (metadata.buyerId !== me.id) {
        results.push({ sessionId, status: "failed", reason: "not_found" });
        continue;
      }

      if (session.payment_status === "paid") {
        results.push({
          sessionId,
          status: "failed",
          reason: "already_paid",
        });
        continue;
      }

      if (session.status === "complete") {
        results.push({
          sessionId,
          status: "failed",
          reason: "already_completed",
        });
        continue;
      }

      if (session.payment_status !== "unpaid") {
        results.push({ sessionId, status: "failed", reason: "retrieve_failed" });
        continue;
      }
      let shouldRestore = session.status === "expired";
      if (session.status === "open") {
        try {
          const expired = await stripe.checkout.sessions.expire(sessionId);
          // The retrieval predates the cancellation. Restore stock only for
          // the exact unpaid Session that Stripe confirms has expired.
          if (expired.id !== sessionId || expired.status !== "expired" ||
              expired.payment_status !== "unpaid") {
            results.push({ sessionId, status: "failed", reason: "expire_failed" });
            continue;
          }
          shouldRestore = true;
        } catch (error) {
          Sentry.captureException(error, {
            tags: { source: "cart_checkout_rollback_expire" },
            extra: { stripeSessionId: sessionId },
          });
          results.push({
            sessionId,
            status: "failed",
            reason: "expire_failed",
          });
          continue;
        }
      }

      if (!shouldRestore) {
        results.push({
          sessionId,
          status: "failed",
          reason: "not_restorable",
        });
        continue;
      }

      try {
        await restoreBuyerExpiredCheckoutStockOnce({
          buyerId: me.id,
          sessionId,
          metadata,
        });
        results.push({ sessionId, status: "restored" });
      } catch (error) {
        Sentry.captureException(error, {
          tags: { source: "cart_checkout_rollback_restore" },
          extra: { stripeSessionId: sessionId },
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
