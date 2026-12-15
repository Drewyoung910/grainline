import * as Sentry from "@sentry/nextjs";
import { revalidateFeaturedMakerCaches, revalidateListingSearchCaches } from "@/lib/searchCache";
import { prisma } from "@/lib/db";
import { renderRefundIssuedEmail } from "@/lib/email";
import {
  enqueueEmailOutboxOnce,
  processEmailOutboxJobById,
} from "@/lib/emailOutbox";
import { localRefundEvidenceEventId } from "@/lib/localRefundEvidence";
import { createNotificationOrThrow } from "@/lib/notifications";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import type { OrderRefundClaim } from "@/lib/orderRefundClaimAuthority";
import {
  recordBlockedCheckoutOrderRefund,
  recordReconciledBlockedCheckoutOrderRefund,
  recordSellerOrderRefund,
  type OrderRefundProviderEvidence,
  type OrderRefundRecordResult,
} from "@/lib/orderRefundRecordAuthority";
import { userEmailDeliveryRecipient } from "@/lib/userEmailDeliveryAccess";

// Every refund entry point uses the same post-commit invalidation. A stale
// storefront cache must never trigger another financial operation.
function refreshRefundListings(result: OrderRefundRecordResult) {
  if (result.restoredActiveListingCount > 0) {
    try {
      revalidateListingSearchCaches();
      revalidateFeaturedMakerCaches();
    } catch (error) {
      Sentry.captureException(error, { tags: { source: "refund_cache_refresh" } });
    }
  }
}

const SELLER_REFUND_ACTION = "SELLER_REFUND_RECORDED";
const BLOCKED_CHECKOUT_REFUND_ACTION = "BLOCKED_CHECKOUT_REFUND_RECORDED";

/**
 * Commits the source-bound payment record and every durable buyer-facing
 * seller-refund side effect together. The email worker remains the delivery
 * boundary: after this transaction commits it can recover a missed direct
 * send from the deterministic outbox row without replaying the Stripe refund.
 */
export async function finalizeSellerOrderRefund(input: {
  actorUserId: string;
  orderId: string;
  claim: OrderRefundClaim;
  evidence: OrderRefundProviderEvidence;
}) {
  const committed = await prisma.$transaction(async (tx) => {
    const result = await recordSellerOrderRefund(input, tx);
    if (!result.buyerUserId) {
      return { result, emailOutboxId: null };
    }

    const sourceId = localRefundEvidenceEventId(
      SELLER_REFUND_ACTION,
      result.refundId,
    );
    await createNotificationOrThrow({
      userId: result.buyerUserId,
      type: "REFUND_ISSUED",
      title: "Refund started",
      body: "Your maker started a refund for your order.",
      sourceType: NOTIFICATION_SOURCE_TYPES.ORDER_PAYMENT,
      sourceId: sourceId,
      relatedUserId: input.actorUserId,
    }, tx);

    const buyer = await userEmailDeliveryRecipient(tx, {
      userId: result.buyerUserId,
    });
    let emailOutboxId: string | null = null;
    if (buyer?.email) {
      const email = renderRefundIssuedEmail({
        buyer,
        refundAmountCents: result.refundAmountCents,
        currency: input.claim.currency,
        orderId: result.orderId,
      });
      const enqueued = await enqueueEmailOutboxOnce(
        {
          ...email,
          dedupKey: `refund-issued:${sourceId}`,
          templateName: "refund_issued",
          userId: result.buyerUserId,
          preferenceKey: "EMAIL_REFUND_ISSUED",
          sourceType: NOTIFICATION_SOURCE_TYPES.ORDER_PAYMENT,
          sourceId,
        },
        tx,
      );
      emailOutboxId = enqueued.created ? enqueued.job?.id ?? null : null;
    }

    return { result, emailOutboxId };
  });

  refreshRefundListings(committed.result);
  if (committed.emailOutboxId) {
    await processEmailOutboxJobById(committed.emailOutboxId);
  }
  return committed.result;
}

/**
 * The blocked-checkout buyer notification and refund-email reservation commit
 * with the source-validated payment record. Provider retries therefore cannot
 * duplicate delivery, and the outbox worker can recover a post-commit exit
 * without issuing another refund.
 */
export async function finalizeBlockedCheckoutOrderRefund(input: {
  orderId: string;
  claim: OrderRefundClaim;
  evidence: OrderRefundProviderEvidence;
  reconciliationId?: string;
}) {
  const committed = await prisma.$transaction(async (tx) => {
    const result = input.reconciliationId
      ? await recordReconciledBlockedCheckoutOrderRefund(
          {
            reconciliationId: input.reconciliationId,
            orderId: input.orderId,
            claim: input.claim,
            evidence: input.evidence,
          },
          tx,
        )
      : await recordBlockedCheckoutOrderRefund(input, tx);
    if (!result.buyerUserId) {
      return { result, emailOutboxId: null };
    }

    const sourceId = localRefundEvidenceEventId(
      BLOCKED_CHECKOUT_REFUND_ACTION,
      result.refundId,
    );

    await createNotificationOrThrow({
      userId: result.buyerUserId,
      type: "REFUND_ISSUED",
      title: "Refund started",
      body: "We started a refund because checkout could not be completed.",
      sourceType: NOTIFICATION_SOURCE_TYPES.ORDER_PAYMENT,
      sourceId,
    }, tx);

    const buyer = await userEmailDeliveryRecipient(tx, {
      userId: result.buyerUserId,
    });
    let emailOutboxId: string | null = null;
    if (buyer?.email) {
      const email = renderRefundIssuedEmail({
        buyer,
        refundAmountCents: result.refundAmountCents,
        currency: input.claim.currency,
        orderId: result.orderId,
        checkoutNotCompleted: true,
      });
      const enqueued = await enqueueEmailOutboxOnce(
        {
          ...email,
          dedupKey: `refund-issued:${sourceId}`,
          templateName: "refund_issued",
          userId: result.buyerUserId,
          preferenceKey: "EMAIL_REFUND_ISSUED",
          sourceType: NOTIFICATION_SOURCE_TYPES.ORDER_PAYMENT,
          sourceId,
        },
        tx,
      );
      emailOutboxId = enqueued.created ? enqueued.job?.id ?? null : null;
    }

    return { result, emailOutboxId };
  });

  refreshRefundListings(committed.result);
  if (committed.emailOutboxId) {
    await processEmailOutboxJobById(committed.emailOutboxId);
  }
  return committed.result;
}
