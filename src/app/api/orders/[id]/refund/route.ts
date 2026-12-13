// src/app/api/orders/[id]/refund/route.ts
// Seller-initiated refund. Issues a Stripe refund immediately. Connected
// seller refunds use Stripe reverse_transfer under the manual transfer_data
// checkout model; full refunds also restore IN_STOCK inventory.
import { auth } from "@clerk/nextjs/server";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import {
  rateLimitResponse,
  refundRatelimit,
  safeRateLimit,
} from "@/lib/ratelimit";
import { revalidateFeaturedMakerCaches, revalidateListingSearchCaches } from "@/lib/searchCache";
import {
  sellerRefundPreflightConflictResponse,
} from "@/lib/refundRouteState";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { logServerError } from "@/lib/serverErrorLogger";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { claimSellerOrderRefund, SellerRefundConfirmationChanged } from "@/lib/orderRefundClaimAuthority";
import {
  orderRefundProviderEvidence,
  type OrderRefundProviderEvidence,
  type OrderRefundRecordResult,
} from "@/lib/orderRefundRecordAuthority";
import { finalizeSellerOrderRefund } from "@/lib/orderRefundFinalization";
import { StripeRefundTerminalStatusError } from "@/lib/marketplaceRefunds";
import {
  isOrderRefundProviderReconciliationRequiredError,
  resolveOrderRefundProviderOutcome,
} from "@/lib/orderRefundProviderReconciliation";
import { markOrderRefundClaimAmbiguous } from "@/lib/orderRefundReconciliationAuthority";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import { sellerRefundPreflight } from "@/lib/orderSellerRefundPreflightAuthority";

const RefundSchema = z.object({
  type: z.enum(["FULL", "PARTIAL"]).optional(),
  amountCents: z.number().int().positive().optional(),
  currency: z.string().regex(/^[a-z]{3}$/).optional(),
  intent: z.enum(["START", "RETRY"]).optional(),
  restoreStock: z
    .array(
      z.object({
        listingId: z.string().min(1),
        quantity: z.number().int().positive().max(99),
      }),
    )
    .max(50)
    .optional(),
});
const REFUND_BODY_MAX_BYTES = 16 * 1024;
const REFUND_PROVIDER_RETRY_AFTER_SECONDS = 30;

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
    if (crossOriginRejection) {
      return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    }

    const { id: orderId } = await params;

    const { userId } = await auth();
    if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });

    const { success, reset } = await safeRateLimit(refundRatelimit, userId);
    if (!success)
      return privateResponse(
        rateLimitResponse(reset, "Too many refund attempts."),
      );

    const me = await ensureUserByClerkId(userId);

    let refundParsed;
    try {
      refundParsed = RefundSchema.parse(
        await readBoundedJson(req, REFUND_BODY_MAX_BYTES),
      );
    } catch (e) {
      if (isRequestBodyTooLargeError(e)) {
        return privateJson(
          { error: "Request body too large" },
          { status: HTTP_STATUS.PAYLOAD_TOO_LARGE },
        );
      }
      if (isInvalidJsonBodyError(e)) {
        return privateJson({ error: "Invalid JSON" }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (e instanceof z.ZodError) {
        return privateJson(
          { error: "Invalid input", details: e.issues },
          { status: HTTP_STATUS.BAD_REQUEST },
        );
      }
      throw e;
    }

    if (refundParsed.type === "PARTIAL") {
      return privateJson(
        {
          error:
            "Seller partial refunds require Grainline staff review. Issue a full refund or contact support.",
        },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    const type = "FULL" as const;
    const requestedStockRestores = refundParsed.restoreStock ?? [];

    if (type === "FULL" && requestedStockRestores.length > 0) {
      return privateJson(
        {
          error:
            "Full refunds restore eligible stock automatically. Do not provide restoreStock.",
        },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    const { intent, amountCents, currency } = refundParsed;
    if (refundParsed.type !== type || !intent || !amountCents || !currency) {
      return privateJson(
        { error: "Reload the order and review the full refund before continuing." },
        { status: HTTP_STATUS.CONFLICT },
      );
    }

    const initialDecision = await sellerRefundPreflight({
      actorUserId: me.id,
      orderId,
    });
    // Distinguish an explicit retry from a fresh confirmation. The claim
    // rechecks both intent and amount under the database lock.
    const initialConflict = initialDecision === "PROCESSING" && intent === "RETRY"
      ? null
      : sellerRefundPreflightConflictResponse(initialDecision);
    if (initialConflict) {
      return privateJson(
        { error: initialConflict.error },
        { status: initialConflict.status },
      );
    }

    if (intent === "RETRY" && initialDecision !== "PROCESSING") {
      return privateJson(
        { error: "There is no refund to retry. Reload the order to check its status." },
        { status: HTTP_STATUS.CONFLICT },
      );
    }

    let refundClaim;
    try {
      refundClaim = await claimSellerOrderRefund({
        actorUserId: me.id,
        orderId,
        intent,
        amountCents,
        currency,
      });
    } catch (error) {
      if (error instanceof SellerRefundConfirmationChanged) {
        return privateJson(
          { error: "The refund details changed. Reload the order before continuing." },
          { status: HTTP_STATUS.CONFLICT },
        );
      }
      // The shared Order constraint closes the final label/refund race after
      // both requests have loaded an eligible row. Prisma's pg adapter retains
      // SQLSTATE but not the CHECK name, so corroborate 23514 against fresh
      // label state before presenting it as a normal conflict. Unrelated
      // invariant failures still fail loudly.
      if (getPrismaRawSqlState(error) !== "23514") throw error;
      const freshDecision = await sellerRefundPreflight({
        actorUserId: me.id,
        orderId,
      });
      if (freshDecision !== "LABEL_BLOCKED") {
        throw error;
      }
      const conflict = sellerRefundPreflightConflictResponse(freshDecision);
      if (!conflict) throw error;
      return privateJson({ error: conflict.error }, { status: conflict.status });
    }
    if (!refundClaim) {
      const freshDecision = await sellerRefundPreflight({
        actorUserId: me.id,
        orderId,
      });
      const conflict = sellerRefundPreflightConflictResponse(freshDecision) ?? {
        status: HTTP_STATUS.CONFLICT,
        error: "Refund state changed while processing. Refresh and try again.",
      };
      return privateJson(
        { error: conflict.error },
        { status: conflict.status },
      );
    }
    const refundAmountCents = refundClaim.refundAmountCents;
    const holdReceipt = async () => {
      await markOrderRefundClaimAmbiguous({
        claim: refundClaim,
        reason: "SELLER_PROVIDER_AMBIGUOUS",
      });
      return privateJson(
        { error: "The refund needs staff review. Do not retry or ship until it is resolved." },
        { status: HTTP_STATUS.CONFLICT },
      );
    };

    let refundId: string | null = null;
    let refundIds: string[] = [];
    let refundProviderEvidence: OrderRefundProviderEvidence | null = null;
    let refundRecordResult: OrderRefundRecordResult | null = null;
    try {
      const refund = await resolveOrderRefundProviderOutcome(refundClaim);
      refundId = refund.primaryRefundId;
      refundIds = refund.refundIds;
      if (!refundId) {
        throw new Error(
          "Seller refund completed without a primary refund identifier.",
        );
      }
      const providerEvidence = orderRefundProviderEvidence(refund);
      refundProviderEvidence = providerEvidence;
      refundRecordResult = await finalizeSellerOrderRefund({
        actorUserId: me.id,
        orderId,
        claim: refundClaim,
        evidence: providerEvidence,
      });
      if (refundRecordResult.restoredActiveListingCount > 0) {
        revalidateListingSearchCaches();
        revalidateFeaturedMakerCaches();
      }
    } catch (err) {
      if (refundId) {
        // A receipt conflict is permanent for this order snapshot.
        if (getPrismaRawSqlState(err) === "G1301") return await holdReceipt();
        Sentry.captureException(err, {
          tags: { source: "seller_refund_finalize_retry" },
          extra: { orderId, refundId, refundIds, refundAmountCents },
        });
        if (!refundProviderEvidence) {
          throw err;
        }
        try {
          refundRecordResult = await finalizeSellerOrderRefund({
            actorUserId: me.id,
            orderId,
            claim: refundClaim,
            evidence: refundProviderEvidence,
          });
          if (refundRecordResult.restoredActiveListingCount > 0) {
            revalidateListingSearchCaches();
            revalidateFeaturedMakerCaches();
          }
        } catch (dbError) {
          if (getPrismaRawSqlState(dbError) === "G1301") return await holdReceipt();
          Sentry.captureException(dbError, {
            tags: { source: "seller_refund_finalize_retry_failed" },
            extra: { orderId, refundId, refundIds, refundAmountCents },
          });
          throw dbError;
        }
      } else {
        if (
          isOrderRefundProviderReconciliationRequiredError(err)
          || err instanceof StripeRefundTerminalStatusError
        ) {
          try {
            await markOrderRefundClaimAmbiguous({
              claim: refundClaim,
              reason: "SELLER_PROVIDER_AMBIGUOUS",
            });
          } catch (dbError) {
            Sentry.captureException(dbError, {
              tags: { source: "seller_refund_ambiguous_record_failed" },
              extra: { orderId, refundAmountCents },
            });
            throw dbError;
          }
          return privateJson(
            {
              error:
                "The refund needs staff review. Do not retry or ship until it is resolved.",
            },
            { status: HTTP_STATUS.CONFLICT },
          );
        }

        // Stripe explicitly supports replaying a POST with the same
        // idempotency key after a connection failure. Keep the exact claim
        // pending so the next request first inspects Stripe, then reuses the
        // claim-bound key only when no provider effect exists.
        Sentry.captureException(err, {
          tags: { source: "seller_refund_provider_retryable" },
          extra: { orderId, refundAmountCents },
        });
        return privateJson(
          {
            error:
              "The refund result is unknown. Check this order again before retrying.",
          },
          {
            status: HTTP_STATUS.SERVICE_UNAVAILABLE,
            headers: {
              "Retry-After": String(REFUND_PROVIDER_RETRY_AFTER_SECONDS),
            },
          },
        );
      }
    }

    if (!refundId || !refundRecordResult) {
      throw new Error("Seller refund completed without durable refund authority");
    }
    return privateJson({
      ok: true,
      orderId,
      refundAmountCents,
      currency: refundClaim.currency,
      refundFinal: refundProviderEvidence?.refundStatus === "succeeded",
    });
  } catch (err) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;

    logServerError(err, { source: "seller_refund_route" });
    return privateJson({ error: "Server error" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
  }
}
