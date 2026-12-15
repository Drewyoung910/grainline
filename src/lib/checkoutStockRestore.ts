import * as Sentry from "@sentry/nextjs";
import type { Prisma } from "@prisma/client";
import { releaseCheckoutLock, releasePreparingCheckoutLock } from "@/lib/checkoutSessionLock";
import { refreshCommittedInventoryCaches } from "@/lib/searchCache";
import { stripe } from "@/lib/stripe";
import { mapWithConcurrency } from "@/lib/concurrency";
import {
  checkoutRecoveryOptions, checkoutStockReservationRepairAction,
  matchesCheckoutAttempt, matchesReservedSession, sameCheckoutIdentity, type CreatedCheckout,
} from "@/lib/checkoutStockReservationRepairState";
import {
  abortCheckoutStockReservation,
  claimStaleCheckoutStockReservations,
  bindCheckoutStockReservationSession,
  completeCheckoutStockReservation,
  finalizeCheckoutStockReservationRepair,
  pruneCheckoutStockReservationBatch,
  restoreBuyerExpiredCheckoutStockReservation,
  restoreCheckoutStockReservationFromWebhook,
  restoreSellerExpiredCheckoutStockReservation,
  type CheckoutReservationTransition,
  type CheckoutReservationRepairClaim,
  type CheckoutReservationRepairOutcome,
} from "@/lib/checkoutStockReservationAuthority";

export const CHECKOUT_STOCK_RESERVATION_STALE_BATCH_SIZE = 50;
export const CHECKOUT_STOCK_RESERVATION_TERMINAL_RETENTION_DAYS = 30;
export const CHECKOUT_STOCK_RESERVATION_TERMINAL_PRUNE_BATCH_SIZE = 100;

export type CheckoutStockRestoreLineItem = {
  quantity?: number | null;
  price?: {
    unit_amount?: number | null;
    product?: { metadata?: Record<string, string> } | string | null;
  } | null;
};

export async function lockCheckoutSessionMutation(tx: Prisma.TransactionClient, sessionId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(913337, hashtext(${sessionId}))`;
}

export function checkoutStockReservationMetadata(
  reservationId: string | null | undefined,
  checkoutGroupId?: string | null,
): Record<string, string> {
  return {
    ...(reservationId ? { checkoutReservationId: reservationId } : {}),
    ...(checkoutGroupId ? { checkoutGroupId } : {}),
  };
}

export function checkoutStockReservationTerminalRetentionCutoff({
  now = new Date(),
  retentionDays = CHECKOUT_STOCK_RESERVATION_TERMINAL_RETENTION_DAYS,
}: {
  now?: Date;
  retentionDays?: number;
} = {}) {
  return new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
}

export async function markCheckoutStockReservationCompleted(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    claimGeneration: bigint;
    reservationId?: string | null;
    buyerId?: string | null;
    payloadHash?: string | null;
    sessionId: string;
  },
) {
  if (input.reservationId && input.payloadHash) {
    if (!input.buyerId) {
      throw new Error("Checkout reservation late bind metadata is incomplete");
    }
    await bindCheckoutStockReservationSession({
      reservationId: input.reservationId,
      buyerId: input.buyerId,
      payloadHash: input.payloadHash,
      sessionId: input.sessionId,
    }, tx);
  }
  return completeCheckoutStockReservation(tx, input);
}

export async function restoreStaleCheckoutStockReservations(input: {
  now?: Date;
  take?: number;
  graceMs?: number;
  deadline?: number;
} = {}) {
  const deadline = input.deadline ?? Date.now() + 40_000;
  const take = input.take ?? CHECKOUT_STOCK_RESERVATION_STALE_BATCH_SIZE;
  const claims = await claimStaleCheckoutStockReservations(take);
  const summary = await repairClaimedCheckoutStockReservations(claims, "cron", deadline);
  return { ...summary, hasMore: claims.length === take };
}

async function inspectClaim(claim: CheckoutReservationRepairClaim, deadline: number) {
  const read = checkoutRecoveryOptions(deadline);
  if (!read) return "budget_skipped";
  const id = claim.stripeSessionId;
  if (id === null) return "unbound";
  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(id, {}, read);
  } catch {
    return "retrieve_failed";
  }
  if (!matchesReservedSession(session, id, claim.reservationId)) return "skip_unrecognized";
  const action = checkoutStockReservationRepairAction(session);
  if (action !== "expire_and_restore") return action;

  const expiry = checkoutRecoveryOptions(deadline);
  if (!expiry) return "budget_skipped";
  let reply;
  try {
    reply = await stripe.checkout.sessions.expire(id, {}, expiry);
  } catch {
    // A lost reply may mean either expiry or payment won the race.
    return "expire_failed";
  }
  if (!sameCheckoutIdentity(session, reply)) {
    return "skip_unrecognized";
  }
  const final = checkoutStockReservationRepairAction(reply);
  if (final === "restore") return "expired_now";
  return final === "expire_and_restore" ? "skip_unrecognized" : final;
}

// The existing finalizer records PAID_OR_COMPLETE as paid_missing_local_order.
// Use its non-restoring unknown path while payment is still unconfirmed.
const outcomes = {
  unbound: "NO_SESSION_RESTORE",
  restore: "SESSION_EXPIRED_RESTORE",
  expired_now: "SESSION_EXPIRED_RESTORE",
  paid: "PAID_OR_COMPLETE",
  completed_unpaid: "UNRECOGNIZED",
  skip_unrecognized: "UNRECOGNIZED",
  retrieve_failed: "RETRIEVE_FAILED",
  expire_failed: "EXPIRE_FAILED",
} as const satisfies Record<Exclude<Awaited<ReturnType<typeof inspectClaim>>, "budget_skipped">, CheckoutReservationRepairOutcome>;

// A diagnostic failure must not reclassify a completed repair or interrupt
// the remaining claims. The job summary is an independent warning channel.
function warnRepair(message: string, source: string, repair: "account" | "cron", extra?: Record<string, number>) {
  try {
    Sentry.captureMessage(message, { level: "warning", tags: { source, repair }, ...(extra && { extra }) });
  } catch {
    // Do not log the transport error or raw checkout data.
  }
}

export async function repairClaimedCheckoutStockReservations(
  claims: readonly CheckoutReservationRepairClaim[],
  source: "account" | "cron",
  deadline = Date.now() + 15_000,
) {
  // Keep only bounded counts in CronRun. Ops health counts failed and
  // manualReview once each. A later run can revisit the same reservation.
  const summary = {
    scanned: claims.length, restored: 0, skipped: 0, expired: 0, failed: 0,
    paidWithoutOrder: 0, paidCheckFailed: 0, completedUnpaid: 0, unknownState: 0,
    retrieveFailed: 0, expireFailed: 0, repairFailed: 0, budgetSkipped: 0, manualReview: 0,
  };
  const results = await mapWithConcurrency(claims, 4, async claim => {
    let checkingPaidOrder = false;
    try {
      const observed = await inspectClaim(claim, deadline);
      // A fabricated provider failure would reset expiresAt and delay cron
      // for two hours. Untouched claims become eligible after the lease.
      if (observed === "budget_skipped") {
        summary.budgetSkipped++;
        summary.failed++;
        return;
      }
      if (observed === "expired_now") summary.expired++;
      checkingPaidOrder = observed === "paid";
      const result = await finalizeCheckoutStockReservationRepair({
        reservationId: claim.reservationId,
        repairGeneration: claim.repairGeneration,
        outcome: outcomes[observed],
      });
      checkingPaidOrder = false;
      if (result.result === "restored") summary.restored++;
      else summary.skipped++;

      // Only the generation-fenced finalizer checks Order under the session
      // lock. A webhook could have recorded it during either provider call.
      if (result.result === "deferred") {
        if (observed === "paid") {
          summary.paidWithoutOrder++;
          summary.manualReview++;
          // Warn on the first confirmed exception, even if a later
          // provider timeout prevents the job from saving its summary.
          if (summary.paidWithoutOrder === 1) {
            warnRepair("Paid checkout without a local order at reservation inspection",
              "checkout_stock_reservation_paid_missing_order", source);
          }
        } else if (observed === "completed_unpaid") {
          summary.completedUnpaid++;
        } else {
          summary.failed++;
          if (observed === "retrieve_failed") summary.retrieveFailed++;
          else if (observed === "expire_failed") summary.expireFailed++;
          else summary.unknownState++;
        }
      }
      if (result.checkoutLockKey && result.stripeSessionId &&
          (result.result === "restored" || result.result === "completed" || result.result === "terminal")) {
        await releaseCheckoutLock(result.checkoutLockKey, result.stripeSessionId);
      }
      if (result.stockVisibilityChanged > 0) {
        refreshCommittedInventoryCaches();
      }
    } catch (error) {
      // Subset of repairFailed. Payment was observed, order presence is unknown.
      if (checkingPaidOrder) {
        summary.paidCheckFailed++;
        if (summary.paidCheckFailed === 1) {
          warnRepair("Could not check the local order for a paid checkout",
            "checkout_stock_reservation_paid_check_failed", source);
        }
      }
      throw error;
    }
  });
  summary.repairFailed = results.filter(result => result.status === "rejected").length;
  summary.failed += summary.repairFailed;
  if (summary.failed > 0) {
    warnRepair("Checkout reservation repair needs investigation",
      "checkout_stock_reservation_stale_restore", source, { ...summary });
  }
  return summary;
}

export async function pruneTerminalCheckoutStockReservations(input: {
  now?: Date;
  take?: number;
  retentionDays?: number;
} = {}) {
  const cutoff = checkoutStockReservationTerminalRetentionCutoff({
    now: input.now ?? new Date(),
    retentionDays: input.retentionDays,
  });
  const take = input.take ?? CHECKOUT_STOCK_RESERVATION_TERMINAL_PRUNE_BATCH_SIZE;
  const pruned = await pruneCheckoutStockReservationBatch(take);
  return { pruned, cutoff: cutoff.toISOString() };
}

async function handleFixedReservationTransition(
  transition: CheckoutReservationTransition,
  sessionId: string,
) {
  if (transition.result === "absent") return false;
  if (transition.result === "retained") return true;
  if (transition.checkoutLockKey) {
    await releaseCheckoutLock(transition.checkoutLockKey, sessionId);
  }
  if (transition.stockVisibilityChanged > 0) {
    refreshCommittedInventoryCaches();
  }
  return true;
}

// Keep the signed legacy webhook's session-matched Redis cleanup. A
// missing modern binding or a sweep cannot authorize a metadata unlock.
async function reportMissingDurableStockReservation(input: {
  sessionId: string;
  metadata: Record<string, string | undefined>;
  source: "webhook" | "buyer_expiry" | "seller_expiry";
}) {
  Sentry.captureMessage("Checkout stock restoration requires a durable reservation", {
    level: "error",
    tags: { source: "checkout_stock_restore_missing_reservation", restoreSource: input.source },
  });
  if (input.source === "webhook" && input.metadata.checkoutReservationId === undefined &&
      input.metadata.checkoutLockKey) {
    await releaseCheckoutLock(input.metadata.checkoutLockKey, input.sessionId);
  }
}

export async function restoreUnorderedCheckoutStockOnce(input: {
  eventId: string;
  claimGeneration: bigint;
  sessionId: string;
  metadata: Record<string, string | undefined>;
}) {
  const reservationRestore = await restoreCheckoutStockReservationFromWebhook({
    eventId: input.eventId,
    claimGeneration: input.claimGeneration,
    sessionId: input.sessionId,
  });
  if (await handleFixedReservationTransition(reservationRestore, input.sessionId)) return;
  await reportMissingDurableStockReservation({ ...input, source: "webhook" });
}

export async function restoreBuyerExpiredCheckoutStockOnce(input: {
  buyerId: string;
  sessionId: string;
  metadata: Record<string, string | undefined>;
}) {
  const transition = await restoreBuyerExpiredCheckoutStockReservation({
    buyerId: input.buyerId,
    sessionId: input.sessionId,
  });
  if (!await handleFixedReservationTransition(transition, input.sessionId)) {
    await reportMissingDurableStockReservation({ ...input, source: "buyer_expiry" });
  }
  return transition.result;
}

// One cleanup decision for Buy Now and cart, even when a write succeeds
// but the caller loses its reply. A retry must never cancel a different session.
export async function recoverFailedCheckoutCreation(input: {
  route: "cart_checkout_single" | "cart_checkout_seller";
  buyerId: string;
  payloadHash: string;
  lockKey: string;
  ownerToken: string;
  reservationId: string;
  deadline: number;
  createAttempted: boolean;
  created: CreatedCheckout | null;
  bound: boolean;
}) {
  const { route, buyerId, payloadHash, reservationId, created, lockKey, ownerToken } = input;
  if (created || input.createAttempted || input.bound) {
    let confirmed = false;
    const expiry = checkoutRecoveryOptions(input.deadline);
    // The provider session must also belong to the reservation and
    // lock being cleaned up, even if both provider replies agree.
    if (created && expiry && created.metadata.checkoutReservationId === reservationId &&
        created.metadata.buyerId === buyerId && created.metadata.checkoutPayloadHash === payloadHash &&
        created.metadata.checkoutLockKey === lockKey) {
      try {
        const reply = await stripe.checkout.sessions.expire(created.sessionId, {}, expiry);
        confirmed = matchesCheckoutAttempt(reply, created)
          && reply.livemode === created.livemode
          && checkoutStockReservationRepairAction(reply) === "restore";
      } catch {
        // The provider could have processed either expiry or payment.
      }
    }
    if (!confirmed) {
      Sentry.captureMessage("Checkout reservation retained pending session verification", {
        level: "warning",
        tags: { source: "checkout_outer_error_reservation_retained", route },
      });
      return;
    }
  }

  try {
    let result: CheckoutReservationTransition["result"];
    if (input.bound) {
      if (!created) return;
      // This transition also releases the matching ready lock using the
      // database key. Never supply a fallback lock key on a missing row.
      result = await restoreBuyerExpiredCheckoutStockOnce({
        buyerId, sessionId: created.sessionId, metadata: { checkoutReservationId: reservationId },
      });
    } else {
      // A lost bind reply can leave a bound reservation. The database
      // returns retained in that case and scheduled repair takes over.
      const aborted = await abortCheckoutStockReservation({ reservationId, buyerId, payloadHash });
      result = aborted.result;
      if (aborted.stockVisibilityChanged > 0) {
        refreshCommittedInventoryCaches();
      }
    }
    if (result === "restored" || result === "terminal" || result === "completed") {
      await releasePreparingCheckoutLock(lockKey, ownerToken);
    } else {
      Sentry.captureMessage("Checkout creation recovery deferred", {
        level: "warning", tags: { source: "checkout_stock_restore_deferred", route },
      });
    }
  } catch (error) {
    Sentry.captureException(error, {
      level: "warning", tags: { source: "checkout_stock_restore_failed", route },
      extra: { reason: input.bound ? "confirmed_session_expired" : "checkout_create_error" },
    });
  }
}

export async function restoreSellerExpiredCheckoutStockOnce(input: {
  sellerProfileId: string;
  sessionId: string;
  metadata: Record<string, string | undefined>;
}) {
  const transition = await restoreSellerExpiredCheckoutStockReservation({
    sellerProfileId: input.sellerProfileId,
    sessionId: input.sessionId,
  });
  if (!await handleFixedReservationTransition(transition, input.sessionId)) {
    await reportMissingDurableStockReservation({ ...input, source: "seller_expiry" });
  }
  return transition.result;
}
