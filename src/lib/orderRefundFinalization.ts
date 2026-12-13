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
} from "@/lib/orderRefundRecordAuthority";
import { userEmailDeliveryRecipient } from "@/lib/userEmailDeliveryAccess";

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

    const refundConfirmed = input.evidence.refundStatus === "succeeded";
    const sourceId = localRefundEvidenceEventId(
      SELLER_REFUND_ACTION,
      result.refundId,
    );
    await createNotificationOrThrow({
      userId: result.buyerUserId,
      type: "REFUND_ISSUED",
      title: refundConfirmed ? "Refund issued" : "Refund submitted",
      body: refundConfirmed ? "Your refund has been issued." : "Your refund is awaiting confirmation. Check your order for updates.",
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
        refundConfirmed,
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
      emailOutboxId = enqueued.job?.id ?? null;
    }

    return { result, emailOutboxId };
  });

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

    const refundConfirmed = input.evidence.refundStatus === "succeeded";
    const sourceId = localRefundEvidenceEventId(
      BLOCKED_CHECKOUT_REFUND_ACTION,
      result.refundId,
    );

    await createNotificationOrThrow({
      userId: result.buyerUserId,
      type: "REFUND_ISSUED",
      title: refundConfirmed ? "Payment refunded" : "Refund submitted",
      body: refundConfirmed
        ? "Your payment was refunded because this order could not be completed."
        : "We couldn’t complete this order. Your full refund is awaiting confirmation.",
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
        refundConfirmed,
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
      emailOutboxId = enqueued.job?.id ?? null;
    }

    return { result, emailOutboxId };
  });

  if (committed.emailOutboxId) {
    await processEmailOutboxJobById(committed.emailOutboxId);
  }
  return committed.result;
}
