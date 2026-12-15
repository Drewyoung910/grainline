import { randomUUID } from "crypto";
import { prisma } from "@/lib/db";
import {
  assertAccountDeletionUserNotAdmin,
  getAccountDeletionAdminRoleBlocker,
} from "@/lib/accountDeletionAdminGuard";
import { userClerkGate } from "@/lib/userIdentityAccess";
import {
  withDbUserContext,
  type DbUserContextTransactionClient,
} from "@/lib/dbUserContext";
import { redactOwnerMakerVerificationForDeletion } from "@/lib/makerVerificationAccess";
import { getAccountDeletionSideEffectClient } from "@/lib/accountDeletionSideEffectDb";
import { deleteAccountNotificationServiceRows } from "@/lib/notificationServiceAccess";
import { deleteAllOwnerSavedSearches } from "@/lib/savedSearchOwnerAccess";
import { deleteAllOwnerSavedBlogPosts } from "@/lib/savedBlogPostOwnerAccess";
import { accountDeletionMediaKeysForCleanup } from "@/lib/urlValidation";
import { redis } from "@/lib/ratelimit";
import {
  ownerActiveCommissionRequestCount,
  ownerCommissionReferenceImageUrls,
  prepareCommissionAccountDeletion,
  redactCommissionAccountDeletion,
} from "@/lib/commissionRequestAccess";
import { revalidatePublicSellerVisibilityCaches } from "@/lib/searchCache";
import {
  accountEmailFallbackEmailsForUser,
  accountEmailSuppressionKeysForEmails,
  deleteCurrentUserEmailAddressHistory,
} from "@/lib/userEmailAddresses";
import {
  redactSupportRequestsForAccountDeletion,
  upsertProviderDeletionSupportRequest,
} from "@/lib/supportRequestAccess";
import { invalidateAccountStateCache } from "@/lib/accountStateCache";
import {
  claimAccountCheckoutStockReservations,
  finalizeCheckoutStockReservationRepair,
  scrubCheckoutStockReservationsForAccount,
} from "@/lib/checkoutStockReservationAuthority";
import { checkoutStockReservationRepairAction, requireUnpaidExpiry } from "@/lib/checkoutStockReservationRepairState";
import { releaseCheckoutLock } from "@/lib/checkoutSessionLock";
import { stripe } from "@/lib/stripe";
import {
  Prisma,
} from "@prisma/client";
import * as Sentry from "@sentry/nextjs";
import { refreshRatingSummariesForReviewer } from "@/lib/sellerRatingSummary";
import {
  buildAccountDeletionAuditJsonPatches,
  markAccountDeletionAuditMetadata,
  redactAccountDeletionAuditMetadata,
  redactAccountDeletionText,
} from "@/lib/accountDeletionAuditRedaction";
import {
  ACCOUNT_DELETION_SIDE_EFFECT_KIND,
  type AccountDeletionAuditRedactionUpdate,
  enqueueAccountDeletionAuditRedactionSideEffects,
  claimAccountDeletionSideEffect,
  enqueueAccountDeletionLocalAnonymizeSideEffect,
  enqueueAccountDeletionMediaDeleteSideEffects,
  failClaimedAccountDeletionSideEffect,
  markAccountDeletionLocalAnonymizeDone,
  processAccountDeletionSideEffectsForUser,
  runAccountDeletionStripeRejectSideEffect,
} from "@/lib/accountDeletionSideEffects";
import { CASE_WINDOW_DAYS } from "@/lib/caseCreateState";
import {
  listActorSentMessageBodiesForDeletion,
  redactActorMessagesForAccountDeletion,
} from "@/lib/conversationMessageAuthority";
import {
  accountDirectUploadPublicUrls,
  releaseDirectUploadsForAccount,
} from "@/lib/directUploadLifecycle";
import {
  getCaseAccountDeletionBlockerCount,
  redactCaseDataForAccountDeletion,
} from "@/lib/caseAccountDeletionAuthority";
import {
  getOrderAccountDeletionBlockerCounts,
  scrubOrderDataForAccountDeletion,
} from "@/lib/orderAccountDeletionAuthority";
import {
  deferProviderDeletedUserAccount,
  finalizeUserAccountDeletion,
  getUserAccountDeletionPreflight,
  getUserAccountDeletionSnapshot,
} from "@/lib/userAccountDeletionAccess";
import {
  anonymizeSellerForAccountDeletion,
  pauseSellerForAccountDeletion,
} from "@/lib/sellerAccountDeletionPrivateAccess";
import { sellerAccountDeletionPublicMediaUrls } from "@/lib/sellerAccountDeletionMediaAccess";
import { deleteAllOwnerReviewVotes } from "@/lib/reviewVoteAccess";
import { redactListingsForAccountDeletion } from "@/lib/listingAccountDeletionAccess";
import { drainMutatingFilterBatches } from "@/lib/drainMutatingFilterBatches";
import { accountDeletionBlogPostMediaOwnerWhere } from "@/lib/accountDeletionMediaState";
import { emailOutboxAccountDeletionPendingCount } from "@/lib/emailOutboxAccess";
import { deleteAllOwnerStockNotifications } from "@/lib/stockNotificationAccess";
import { deleteAllOwnerFavorites } from "@/lib/favoriteAccess";
import { cleanupFollowsForAccountDeletion } from "@/lib/sellerFollowAccess";
import { deleteAllOwnerBlocks } from "@/lib/blockAccess";
import { redactUserReportsForAccountDeletion } from "@/lib/userReportAccess";
import { cleanupSellerFaqsForAccountDeletion } from "@/lib/sellerFaqAccess";
import {
  applyEmailServiceAccountDeletion,
  redactDeletedSellerEmailOutbox,
} from "@/lib/emailServiceAccess";
import {
  acquireAdminAuditLogAccountDeletionWriteFence,
  adminAuditLogAccountDeletionCandidates,
  appendAdminAuditLog,
} from "@/lib/adminAuditLogAccess";

export const ACCOUNT_DELETION_TERMINAL_ORDER_BLOCK_DAYS = CASE_WINDOW_DAYS;
const ACCOUNT_DELETION_REDACTION_BATCH_SIZE = 500;
const ACCOUNT_DELETION_MIN_AUDIT_REDACTION_VALUE_LENGTH = 3;
const ACCOUNT_DELETION_CHECKOUT_RESERVATION_CLEANUP_BATCH_SIZE = 50;
const ACCOUNT_DELETION_LOCK_TTL_SECONDS = 120;
const RELEASE_ACCOUNT_DELETION_LOCK_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;
const releaseAccountDeletionLockScript = redis.createScript<number>(
  RELEASE_ACCOUNT_DELETION_LOCK_SCRIPT,
);
export type AccountDeletionLock = {
  key: string;
  userId: string;
  ownerToken: string;
};

export type AccountDeletionBlocker = {
  code:
    | "buyer_orders"
    | "seller_orders"
    | "open_cases"
    | "active_commissions"
    | "email_delivery_pending"
    | "admin_role";
  count: number;
  message: string;
};

export { getAccountDeletionAdminRoleBlocker } from "@/lib/accountDeletionAdminGuard";

type AuditLogRedactionCandidate = {
  metadata: Prisma.JsonValue;
  reason: string | null;
  metadataSha256: string;
  reasonSha256: string;
  directAccountReference: boolean;
};

type AuditLogRedactionDb = Pick<Prisma.TransactionClient, "$queryRaw">;
type AccountDeletionMediaDb = DbUserContextTransactionClient;

function accountDeletionLockKey(userId: string) {
  return `account-delete:${userId}`;
}

function providerDeletedAccountDataRequestMessage(input: {
  userId: string;
  blockers: AccountDeletionBlocker[];
}) {
  const blockerSummary = input.blockers
    .map((blocker) => `${blocker.code}: ${blocker.count}`)
    .join(", ");
  return [
    "Provider-side account deletion arrived before Grainline deletion blockers cleared.",
    "The local account has been disabled and seller orderability has been paused.",
    `Local user id: ${input.userId}`,
    `Deletion blockers: ${blockerSummary || "unknown"}.`,
    "Keep this data request open until blockers clear and local anonymization has been completed or replayed. Record provider, counsel, or completion evidence before closing.",
  ].join("\n");
}

export async function acquireAccountDeletionLock(userId: string): Promise<AccountDeletionLock | null> {
  const key = accountDeletionLockKey(userId);
  const ownerToken = randomUUID();
  const lockResult = await redis.set(key, ownerToken, {
    nx: true,
    ex: ACCOUNT_DELETION_LOCK_TTL_SECONDS,
  });
  return lockResult === "OK" ? { key, userId, ownerToken } : null;
}

export async function releaseAccountDeletionLock(lock: AccountDeletionLock): Promise<boolean> {
  return releaseAccountDeletionLockScript.eval([lock.key], [lock.ownerToken]).then((result) => (
    result === 1
  )).catch((error) => {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "account_delete_lock_release" },
      extra: { userId: lock.userId },
    });
    return false;
  });
}

function normalizedSensitiveValues(values: Iterable<string | null | undefined>) {
  const seen = new Set<string>();
  return [...values]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value))
    .filter((value) => {
      const key = value.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

async function collectAdminAuditLogRedactionUpdates({
  db,
  claim,
  adminId,
  targetIds,
  accountReferenceValues,
  sensitiveValues,
}: {
  db: AuditLogRedactionDb;
  claim: {
    sideEffectId: string;
    claimGeneration: bigint;
    claimToken: string;
  };
  adminId: string;
  targetIds: string[];
  accountReferenceValues: string[];
  sensitiveValues: string[];
}): Promise<AccountDeletionAuditRedactionUpdate[]> {
  const candidates = new Map<string, AuditLogRedactionCandidate>();
  let cursor: string | null = null;
  for (;;) {
    const matches = await adminAuditLogAccountDeletionCandidates(db, {
      ...claim,
      userId: adminId,
      targetIds,
      referenceValues: accountReferenceValues,
      afterId: cursor,
      limit: ACCOUNT_DELETION_REDACTION_BATCH_SIZE,
    });
    for (const log of matches) {
      candidates.set(log.id, {
        metadata: log.metadata,
        reason: log.reason,
        metadataSha256: log.metadataSha256,
        reasonSha256: log.reasonSha256,
        directAccountReference: true,
      });
    }
    if (matches.length < ACCOUNT_DELETION_REDACTION_BATCH_SIZE) break;
    cursor = matches[matches.length - 1]?.id ?? null;
    if (!cursor) break;
  }

  const updates: AccountDeletionAuditRedactionUpdate[] = [];
  for (const [id, candidate] of candidates) {
    const redacted = redactAccountDeletionAuditMetadata(
      candidate.metadata as Parameters<typeof redactAccountDeletionAuditMetadata>[0],
      sensitiveValues,
    );
    const marked = candidate.directAccountReference
      ? markAccountDeletionAuditMetadata(redacted.metadata)
      : { metadata: redacted.metadata, changed: false };
    const reason = candidate.reason
      ? redactAccountDeletionText(candidate.reason, sensitiveValues, undefined, 1000)
      : { text: null, changed: false };

    if (!redacted.changed && !marked.changed && !reason.changed) continue;
    updates.push({
      logId: id,
      expectedMetadataSha256: candidate.metadataSha256,
      expectedReasonSha256: candidate.reasonSha256,
      ...(redacted.changed || marked.changed
        ? {
            metadataPatches: buildAccountDeletionAuditJsonPatches(
              candidate.metadata as Parameters<typeof buildAccountDeletionAuditJsonPatches>[0],
              marked.metadata,
            ),
          }
        : {}),
      ...(reason.changed && reason.text !== null
        ? { reasonPatches: reason.patches }
        : {}),
    });
  }
  return updates;
}

async function cleanupDeletedSellerFanoutRows(
  tx: Prisma.TransactionClient,
  sellerProfileId: string,
) {
  await redactDeletedSellerEmailOutbox(tx, sellerProfileId);
}

async function archiveBlogPostsForDeletedAccount(
  tx: Prisma.TransactionClient,
  userId: string,
  sellerProfileId: string | null,
) {
  const where: Prisma.BlogPostWhereInput = {
    OR: [
      { authorId: userId },
      ...(sellerProfileId ? [{ sellerProfileId }] : []),
    ],
  };

  function deletedAccountBlogSlug(postId: string, collisionIndex = 0) {
    return collisionIndex === 0 ? `deleted-${postId}` : `deleted-${postId}-${collisionIndex}`;
  }

  async function deletedAccountAvailableBlogSlug(postId: string) {
    for (let collisionIndex = 0; collisionIndex < 100; collisionIndex += 1) {
      const slug = deletedAccountBlogSlug(postId, collisionIndex);
      const existing = await tx.blogPost.findUnique({
        where: { slug },
        select: { id: true },
      });
      if (!existing || existing.id === postId) return slug;
    }
    throw new Error("Could not allocate deleted-account blog archive slug.");
  }

  await drainMutatingFilterBatches({
    keyOf: (post) => post.id,
    loadBatch: () =>
      tx.blogPost.findMany({
        where,
        select: { id: true },
        orderBy: { id: "asc" },
        take: ACCOUNT_DELETION_REDACTION_BATCH_SIZE,
      }),
    mutate: async (post) => {
      const archivedSlug = await deletedAccountAvailableBlogSlug(post.id);
      await tx.blogPost.update({
        where: { id: post.id },
        data: {
          slug: archivedSlug,
          title: "Deleted blog post",
          excerpt: null,
          body: "[Post removed]",
          materialDisclosure: null,
          coverImageUrl: null,
          videoUrl: null,
          authorId: null,
          sellerProfileId: null,
          status: "ARCHIVED",
          featuredListingIds: [],
          tags: [],
          metaDescription: null,
          publishedAt: null,
        },
      });
    },
  });
}

async function getAccountDeletionBlockersInTransaction(
  tx: DbUserContextTransactionClient,
  userId: string,
): Promise<AccountDeletionBlocker[]> {
  // Keep these sequential: app.user_id is transaction-local on this one
  // interactive-transaction connection.
  const orderCounts = await getOrderAccountDeletionBlockerCounts(
    { actorUserId: userId },
    tx,
  );
  const openCases = await getCaseAccountDeletionBlockerCount(userId, tx);
  const activeCommissions = await ownerActiveCommissionRequestCount(tx);
  const accountEmails = await accountEmailFallbackEmailsForUser(tx);
  const emailDeliveryPending = await emailOutboxAccountDeletionPendingCount(
    {
      userId,
      emailKeys: accountEmailSuppressionKeysForEmails(accountEmails),
    },
    tx,
  );

  const blockers: AccountDeletionBlocker[] = [];
  if (orderCounts.buyerOrders > 0) {
    blockers.push({
      code: "buyer_orders",
      count: orderCounts.buyerOrders,
      message: "You have buyer orders that are still open or within the case window. Wait until the case window closes or a refund is issued before deleting your account.",
    });
  }
  if (orderCounts.sellerOrders > 0) {
    blockers.push({
      code: "seller_orders",
      count: orderCounts.sellerOrders,
      message: "You have sales that are still open or within the case window. Fulfill, refund, or wait until the case window closes before deleting your account.",
    });
  }
  if (openCases > 0) {
    blockers.push({
      code: "open_cases",
      count: openCases,
      message: "You have open cases. Resolve them before deleting your account.",
    });
  }
  if (activeCommissions > 0) {
    blockers.push({
      code: "active_commissions",
      count: activeCommissions,
      message: "You have active commission requests. Close them before deleting your account.",
    });
  }
  if (emailDeliveryPending > 0) {
    blockers.push({
      code: "email_delivery_pending",
      count: emailDeliveryPending,
      message: "An email delivery is still being confirmed. Wait a few minutes and try deleting your account again.",
    });
  }

  return blockers;
}

export async function getAccountDeletionBlockers(
  userId: string,
): Promise<AccountDeletionBlocker[]> {
  return withDbUserContext(
    userId,
    (tx) => getAccountDeletionBlockersInTransaction(tx, userId),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

function messageAttachmentUrl(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { kind?: unknown }).kind === "file" &&
      typeof (parsed as { url?: unknown }).url === "string"
    ) {
      return (parsed as { url: string }).url;
    }
  } catch {
    return null;
  }
  return null;
}

function markdownImageUrls(markdown: string) {
  const urls = new Set<string>();
  const imagePattern = /!\[[^\]]*]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match: RegExpExecArray | null;

  while ((match = imagePattern.exec(markdown)) !== null) {
    urls.add(match[1]);
  }

  return [...urls];
}

async function collectAccountDeletionMediaKeys(
  db: AccountDeletionMediaDb,
  userId: string,
  clerkUserId: string,
  sellerProfileId: string | null,
  claim: {
    sideEffectId: string;
    claimGeneration: bigint;
    claimToken: string;
  },
): Promise<string[]> {
  const urls = new Set<string>();
  const sellerMediaUrls = await sellerAccountDeletionPublicMediaUrls(db, {
    sideEffectId: claim.sideEffectId,
    claimGeneration: claim.claimGeneration,
    claimToken: claim.claimToken,
  });
  const reviewPhotos = await db.reviewPhoto.findMany({
    where: { review: { reviewerId: userId } },
    select: { url: true },
  });
  const commissionReferenceImageUrls = await ownerCommissionReferenceImageUrls(db);
  const messages = await listActorSentMessageBodiesForDeletion(userId, db);
  const blogPosts = await db.blogPost.findMany({
    where: accountDeletionBlogPostMediaOwnerWhere(userId, sellerProfileId),
    select: { coverImageUrl: true, videoUrl: true, body: true },
  });
  const directUploads = await accountDirectUploadPublicUrls({
    client: db,
    userId,
  });

  sellerMediaUrls.forEach((url) => urls.add(url));

  reviewPhotos.forEach((photo) => urls.add(photo.url));
  commissionReferenceImageUrls.forEach((url) => urls.add(url));
  messages.forEach((message) => {
    const url = messageAttachmentUrl(message.body);
    if (url) urls.add(url);
  });
  blogPosts.forEach((post) => {
    if (post.coverImageUrl) urls.add(post.coverImageUrl);
    if (post.videoUrl) urls.add(post.videoUrl);
    markdownImageUrls(post.body).forEach((url) => urls.add(url));
  });
  // Private Case evidence is retained with the dispute/order record and has no
  // public URL. Only account-owned public media enters this deletion queue.
  directUploads.forEach((upload) => {
    if (upload.publicUrl) urls.add(upload.publicUrl);
  });

  return accountDeletionMediaKeysForCleanup(urls, clerkUserId);
}

function revalidateDeletedAccountSearchCaches(userId: string) {
  try {
    revalidatePublicSellerVisibilityCaches();
  } catch (error) {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "account_delete_search_cache_revalidate" },
      extra: { userId },
    });
  }
}

async function disableSellerOrderabilityAfterStripeReject(input: {
  userId: string;
  stripeAccountId: string;
  stripeAccountVersion: string | null;
  stripeControllerType: string | null;
  sideEffectId: string;
  claimGeneration: bigint;
  claimToken: string;
}) {
  try {
    await pauseSellerForAccountDeletion(prisma, {
      userId: input.userId,
      stripeAccountId: input.stripeAccountId,
      sideEffectId: input.sideEffectId,
      claimGeneration: input.claimGeneration,
      claimToken: input.claimToken,
    });
    revalidateDeletedAccountSearchCaches(input.userId);
  } catch (error) {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "account_delete_stripe_reject_local_disable" },
      extra: {
        userId: input.userId,
        stripeAccountId: input.stripeAccountId,
        stripeAccountVersion: input.stripeAccountVersion,
        stripeControllerType: input.stripeControllerType,
      },
    });
  }
}

async function cleanupAccountCheckoutStockReservationsForDeletion(input: {
  userId: string;
  sellerProfileId?: string | null;
}) {
  const reservations = await claimAccountCheckoutStockReservations(
    prisma,
    input.userId,
    ACCOUNT_DELETION_CHECKOUT_RESERVATION_CLEANUP_BATCH_SIZE,
  );

  let restored = 0;
  let expired = 0;
  let skipped = 0;
  let failed = 0;

  for (const reservation of reservations) {
    try {
      const sessionId = reservation.stripeSessionId;
      let outcome: Parameters<typeof finalizeCheckoutStockReservationRepair>[0]["outcome"] =
        "NO_SESSION_RESTORE";
      if (!sessionId) {
        const result = await finalizeCheckoutStockReservationRepair({
          reservationId: reservation.reservationId,
          repairGeneration: reservation.repairGeneration,
          outcome,
        });
        if (result.result === "restored") restored += 1;
        else skipped += 1;
        if (
          result.checkoutLockKey &&
          result.stripeSessionId &&
          result.result !== "deferred" &&
          result.result !== "superseded"
        ) {
          await releaseCheckoutLock(result.checkoutLockKey, result.stripeSessionId);
        }
        continue;
      }

      let session: { id: string; status?: string | null; payment_status?: string | null };
      try {
        session = await stripe.checkout.sessions.retrieve(sessionId);
      } catch (error) {
        failed += 1;
        Sentry.captureException(error, {
          level: "warning",
          tags: { source: "account_delete_checkout_reservation_session_retrieve" },
          extra: {
            userId: input.userId,
            sellerProfileId: input.sellerProfileId,
            reservationId: reservation.reservationId,
            stripeSessionId: sessionId,
          },
        });
        await finalizeCheckoutStockReservationRepair({
          reservationId: reservation.reservationId,
          repairGeneration: reservation.repairGeneration,
          outcome: "RETRIEVE_FAILED",
        });
        continue;
      }

      const action = session.id === sessionId ? checkoutStockReservationRepairAction(session) : "skip_unrecognized";
      if (action === "skip_paid_or_complete") {
        outcome = "PAID_OR_COMPLETE";
      } else if (action === "skip_unrecognized") {
        outcome = "UNRECOGNIZED";
        Sentry.captureMessage("Account deletion skipped checkout reservation restore for Stripe session state", {
          level: "warning",
          tags: { source: "account_delete_checkout_reservation_skip" },
          extra: {
            userId: input.userId,
            sellerProfileId: input.sellerProfileId,
            reservationId: reservation.reservationId,
            stripeSessionId: sessionId,
            sessionStatus: session.status,
            paymentStatus: session.payment_status,
            action,
          },
        });
      } else if (action === "expire_and_restore") {
        try {
          requireUnpaidExpiry(sessionId, await stripe.checkout.sessions.expire(sessionId));
          expired += 1;
          outcome = "SESSION_EXPIRED_RESTORE";
        } catch (error) {
          failed += 1;
          Sentry.captureException(error, {
            level: "warning",
            tags: { source: "account_delete_checkout_reservation_session_expire" },
            extra: {
              userId: input.userId,
              sellerProfileId: input.sellerProfileId,
              reservationId: reservation.reservationId,
              stripeSessionId: sessionId,
            },
          });
          outcome = "EXPIRE_FAILED";
        }
      } else {
        outcome = "SESSION_EXPIRED_RESTORE";
      }

      const result = await finalizeCheckoutStockReservationRepair({
        reservationId: reservation.reservationId,
        repairGeneration: reservation.repairGeneration,
        outcome,
      });
      if (result.result === "restored") restored += 1;
      else skipped += 1;
      if (
        result.checkoutLockKey &&
        result.stripeSessionId &&
        result.result !== "deferred" &&
        result.result !== "superseded"
      ) {
        await releaseCheckoutLock(result.checkoutLockKey, result.stripeSessionId);
      }
    } catch (error) {
      failed += 1;
      Sentry.captureException(error, {
        level: "warning",
        tags: { source: "account_delete_checkout_reservation_cleanup" },
        extra: {
          userId: input.userId,
          sellerProfileId: input.sellerProfileId,
          reservationId: reservation.reservationId,
          repairGeneration: reservation.repairGeneration.toString(),
        },
      });
    }
  }

  if (reservations.length > 0) {
    Sentry.captureMessage("Account deletion checkout reservation cleanup completed", {
      level: failed > 0 ? "warning" : "info",
      tags: { source: "account_delete_checkout_reservation_cleanup" },
      extra: {
        userId: input.userId,
        sellerProfileId: input.sellerProfileId,
        scanned: reservations.length,
        restored,
        expired,
        skipped,
        failed,
      },
    });
  }
}

async function scrubCheckoutStockReservationsForDeletedAccount(
  tx: Prisma.TransactionClient,
  userId: string,
) {
  await scrubCheckoutStockReservationsForAccount(tx, userId);
}

async function deferProviderDeletedAccountAnonymization(input: {
  userId: string;
  clerkId: string;
  blockers: AccountDeletionBlocker[];
}) {
  const message = providerDeletedAccountDataRequestMessage({
    userId: input.userId,
    blockers: input.blockers,
  });

  await withDbUserContext(input.userId, async (tx) => {
    const user = await deferProviderDeletedUserAccount(tx, {
      clerkId: input.clerkId,
      expectedUserId: input.userId,
    });
    await pauseSellerForAccountDeletion(tx, { userId: input.userId });
    if (!user) throw new Error("Provider-deleted account could not be deferred");
    await upsertProviderDeletionSupportRequest(tx, message);
  });

  await invalidateAccountStateCache(input.clerkId, "provider_deleted_account_blocked_anonymization");
  revalidateDeletedAccountSearchCaches(input.userId);
  Sentry.captureMessage("Provider deleted account has Grainline deletion blockers; local anonymization deferred", {
    level: "warning",
    tags: { source: "clerk_deleted_account_blocked_anonymization" },
    extra: {
      userId: input.userId,
      blockerCodes: input.blockers.map((blocker) => blocker.code),
      blockerCounts: input.blockers.map((blocker) => ({ code: blocker.code, count: blocker.count })),
    },
  });
}

export async function anonymizeUserAccount(
  userId: string,
  options: {
    lock?: AccountDeletionLock;
    sideEffectId?: string;
    claimGeneration?: bigint;
    claimToken?: string;
  } = {},
) {
  if (options.lock && options.lock.userId !== userId) {
    throw new Error("Account deletion lock does not belong to the requested user");
  }
  const lock = options.lock ?? await acquireAccountDeletionLock(userId);
  if (!lock) return { ok: false, alreadyDeleted: false, inProgress: true };

  let directClaim: {
    sideEffectId: string;
    claimGeneration: bigint;
    claimToken: string;
  } | null = null;

  try {
  const localAnonymizeSideEffectId = options.sideEffectId
    ?? await enqueueAccountDeletionLocalAnonymizeSideEffect(
        getAccountDeletionSideEffectClient(),
        userId,
      );
  let localClaimGeneration = options.claimGeneration;
  let localClaimToken = options.claimToken;
  if (localClaimGeneration === undefined || localClaimToken === undefined) {
    const claim = await claimAccountDeletionSideEffect(localAnonymizeSideEffectId);
    if (claim.action === "done") {
      return { ok: true, alreadyDeleted: true };
    }
    if (claim.action !== "process") {
      throw new Error("Account deletion local anonymization could not be claimed");
    }
    localClaimGeneration = claim.effect.claimGeneration;
    localClaimToken = claim.effect.claimToken;
    directClaim = {
      sideEffectId: localAnonymizeSideEffectId,
      claimGeneration: localClaimGeneration,
      claimToken: localClaimToken,
    };
    if (
      claim.effect.userId !== userId
      || claim.effect.kind !== ACCOUNT_DELETION_SIDE_EFFECT_KIND.LOCAL_ANONYMIZE
    ) {
      throw new Error("Account deletion local anonymization claim was invalid");
    }
  }
  const account = await getUserAccountDeletionPreflight(
    prisma,
    localAnonymizeSideEffectId,
    localClaimGeneration,
    localClaimToken,
  );
  if (account.userId !== userId) {
    throw new Error("Account deletion side effect does not belong to the requested user");
  }
  if (account.deletedAt) {
    await markAccountDeletionLocalAnonymizeDone(
      localAnonymizeSideEffectId,
      localClaimGeneration,
      localClaimToken,
    );
    return { ok: true, alreadyDeleted: true };
  }

  // The claimed preflight is the strongest existing user-id-to-Clerk-id
  // authority available before provider work. Recheck the current role before
  // enqueueing or running any external/local side effect. The locked snapshot
  // below repeats this check before the database anonymization transaction.
  await assertAccountDeletionUserNotAdmin(prisma, {
    userId,
    clerkId: account.clerkId,
  });

  const stripeAccountId = account.stripeAccountId;
  const stripeAccountVersion = account.stripeAccountVersion;
  const stripeControllerType = account.stripeControllerType;
  const stripeRejectSucceeded = stripeAccountId
    ? await runAccountDeletionStripeRejectSideEffect({
        userId,
        stripeAccountId,
        stripeAccountVersion,
        stripeControllerType,
      })
    : true;
  if (stripeRejectSucceeded && stripeAccountId) {
    await assertAccountDeletionUserNotAdmin(prisma, {
      userId,
      clerkId: account.clerkId,
    });
    await disableSellerOrderabilityAfterStripeReject({
      userId,
      stripeAccountId,
      stripeAccountVersion,
      stripeControllerType,
      sideEffectId: localAnonymizeSideEffectId,
      claimGeneration: localClaimGeneration,
      claimToken: localClaimToken,
    });
  }
  await assertAccountDeletionUserNotAdmin(prisma, {
    userId,
    clerkId: account.clerkId,
  });
  await cleanupAccountCheckoutStockReservationsForDeletion({
    userId,
    sellerProfileId: account.sellerProfileId,
  }).catch((error) => {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "account_delete_checkout_reservation_cleanup" },
      extra: { userId, sellerProfileId: account.sellerProfileId },
    });
  });

  const result = await withDbUserContext(userId, async (tx) => {
    await acquireAdminAuditLogAccountDeletionWriteFence(tx, {
      sideEffectId: localAnonymizeSideEffectId,
      claimGeneration: localClaimGeneration,
      claimToken: localClaimToken,
      userId,
    });
    // This is the account-lifecycle side of the message send protocol. Sends
    // take FOR SHARE on both participants before their final block check and
    // insert. Deletion takes FOR UPDATE before scanning/redacting messages, so
    // either the send commits first and is included in redaction, or it waits
    // and observes deleted account state. The external Redis lock prevents two
    // deletion workers; this row lock coordinates with other DB transactions.
    const snapshot = await getUserAccountDeletionSnapshot(
      tx,
      localAnonymizeSideEffectId,
      localClaimGeneration,
      localClaimToken,
    );
    if (snapshot.userId !== userId) {
      throw new Error("Account deletion snapshot does not belong to the requested user");
    }
    await assertAccountDeletionUserNotAdmin(tx, {
      userId: snapshot.userId,
      clerkId: snapshot.clerkId,
    });
    const user = {
      id: snapshot.userId,
      clerkId: snapshot.clerkId,
      email: snapshot.email,
      name: snapshot.name,
      deletedAt: snapshot.deletedAt,
      shippingName: snapshot.shippingName,
      shippingLine1: snapshot.shippingLine1,
      shippingLine2: snapshot.shippingLine2,
      shippingCity: snapshot.shippingCity,
      shippingState: snapshot.shippingState,
      shippingPostalCode: snapshot.shippingPostalCode,
      shippingPhone: snapshot.shippingPhone,
      sellerProfile: snapshot.sellerProfileId ? {
        id: snapshot.sellerProfileId,
        displayName: snapshot.sellerDisplayName,
        city: snapshot.sellerCity,
        state: snapshot.sellerState,
        shipFromName: snapshot.sellerShipFromName,
        shipFromLine1: snapshot.sellerShipFromLine1,
        shipFromLine2: snapshot.sellerShipFromLine2,
        shipFromCity: snapshot.sellerShipFromCity,
        shipFromState: snapshot.sellerShipFromState,
        shipFromPostal: snapshot.sellerShipFromPostal,
        shipFromPhone: snapshot.sellerShipFromPhone,
        tagline: snapshot.sellerTagline,
        bannerImageUrl: snapshot.sellerBannerImageUrl,
        avatarImageUrl: snapshot.sellerAvatarImageUrl,
        workshopImageUrl: snapshot.sellerWorkshopImageUrl,
        instagramUrl: snapshot.sellerInstagramUrl,
        facebookUrl: snapshot.sellerFacebookUrl,
        pinterestUrl: snapshot.sellerPinterestUrl,
        tiktokUrl: snapshot.sellerTiktokUrl,
        websiteUrl: snapshot.sellerWebsiteUrl,
      } : null,
    };

    if (user.deletedAt) {
      return {
        ok: true,
        alreadyDeleted: true,
      };
    }

    const now = new Date();
    const lockedBlockers = await getAccountDeletionBlockersInTransaction(
      tx,
      user.id,
    );
    if (lockedBlockers.length > 0) {
      throw new Error(
        `Account deletion obligations changed after lock: ${lockedBlockers
          .map((blocker) => `${blocker.code}:${blocker.count}`)
          .join(",")}`,
      );
    }
    const auditTargetIds = [user.id, user.sellerProfile?.id].filter(Boolean) as string[];
    const accountEmails = await accountEmailFallbackEmailsForUser(tx);
    const accountSensitiveValues = normalizedSensitiveValues([
      user.id,
      user.clerkId,
      user.email,
      ...accountEmails,
      user.name,
      user.shippingName,
      user.shippingLine1,
      user.shippingLine2,
      user.shippingCity,
      user.shippingState,
      user.shippingPostalCode,
      user.shippingPhone,
      user.sellerProfile?.id,
      user.sellerProfile?.displayName,
      user.sellerProfile?.city,
      user.sellerProfile?.state,
      user.sellerProfile?.shipFromName,
      user.sellerProfile?.shipFromLine1,
      user.sellerProfile?.shipFromLine2,
      user.sellerProfile?.shipFromCity,
      user.sellerProfile?.shipFromState,
      user.sellerProfile?.shipFromPostal,
      user.sellerProfile?.shipFromPhone,
      user.sellerProfile?.tagline,
      user.sellerProfile?.bannerImageUrl,
      user.sellerProfile?.avatarImageUrl,
      user.sellerProfile?.workshopImageUrl,
      user.sellerProfile?.instagramUrl,
      user.sellerProfile?.facebookUrl,
      user.sellerProfile?.pinterestUrl,
      user.sellerProfile?.tiktokUrl,
      user.sellerProfile?.websiteUrl,
    ]);
    const accountAuditReferenceValues = normalizedSensitiveValues([
      user.id,
      user.clerkId,
      user.sellerProfile?.id,
    ]);
    const accountAuditSensitiveValues = normalizedSensitiveValues([
      ...accountAuditReferenceValues,
      user.email,
      ...accountEmails,
      user.name,
      user.shippingName,
      user.shippingLine1,
      user.shippingLine2,
      user.shippingPhone,
      user.sellerProfile?.displayName,
      user.sellerProfile?.shipFromName,
      user.sellerProfile?.shipFromLine1,
      user.sellerProfile?.shipFromLine2,
      user.sellerProfile?.shipFromPhone,
      user.sellerProfile?.bannerImageUrl,
      user.sellerProfile?.avatarImageUrl,
      user.sellerProfile?.workshopImageUrl,
      user.sellerProfile?.instagramUrl,
      user.sellerProfile?.facebookUrl,
      user.sellerProfile?.pinterestUrl,
      user.sellerProfile?.tiktokUrl,
      user.sellerProfile?.websiteUrl,
    ]).filter(
      (value) => Array.from(value).length >= ACCOUNT_DELETION_MIN_AUDIT_REDACTION_VALUE_LENGTH,
    );
    const mediaKeys = await collectAccountDeletionMediaKeys(
      tx,
      user.id,
      user.clerkId,
      user.sellerProfile?.id ?? null,
      {
        sideEffectId: localAnonymizeSideEffectId,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
      },
    );
    await enqueueAccountDeletionMediaDeleteSideEffects(
      tx,
      {
        sideEffectId: localAnonymizeSideEffectId,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
      },
      mediaKeys,
    );
    // Public account media is queued above, then its durable references are
    // released and its lifecycle rows become cleanup-eligible. Private Case
    // evidence remains referenced with the dispute record.
    await releaseDirectUploadsForAccount({
      client: tx,
      userId: user.id,
    });

    await appendAdminAuditLog(tx, {
      adminId: user.id,
      action: "USER_ACCOUNT_DELETE",
      targetType: "USER",
      targetId: user.id,
      reason: "User requested account deletion",
      metadata: {
        hadSellerProfile: Boolean(user.sellerProfile),
        hadStripeAccount: Boolean(stripeAccountId),
        stripeRejectSucceeded,
        deletedAt: now.toISOString(),
      },
    });

    await tx.cart.deleteMany({ where: { userId: user.id } });
    await deleteAllOwnerFavorites(user.id, tx);
    await deleteAllOwnerSavedSearches(user.id, tx);
    await deleteAllOwnerStockNotifications(user.id, tx);
    await scrubCheckoutStockReservationsForDeletedAccount(tx, user.id);
    await deleteAccountNotificationServiceRows(tx, user.id);
    await deleteAllOwnerSavedBlogPosts(user.id, tx);
    await deleteAllOwnerReviewVotes(tx);
    await deleteAllOwnerBlocks(tx);
    await redactActorMessagesForAccountDeletion({
      sideEffectId: localAnonymizeSideEffectId,
      userId: user.id,
      claimGeneration: localClaimGeneration,
      claimToken: localClaimToken,
    }, tx);
    await redactCaseDataForAccountDeletion(
      {
        sideEffectId: localAnonymizeSideEffectId,
        userId: user.id,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
      },
      tx,
    );
    await tx.blogComment.updateMany({
      where: { authorId: user.id },
      data: { body: "[Comment deleted]", approved: false },
    });
    await scrubOrderDataForAccountDeletion(
      {
        actorUserId: user.id,
        additionalSensitiveValues: accountSensitiveValues,
        sideEffectId: localAnonymizeSideEffectId,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
      },
      tx,
    );
    await tx.review.updateMany({
      where: { reviewerId: user.id },
      data: { comment: null },
    });
    await tx.reviewPhoto.deleteMany({
      where: { review: { reviewerId: user.id } },
    });
    await redactUserReportsForAccountDeletion(tx, {
      expectedUserId: user.id,
      sideEffectId: localAnonymizeSideEffectId,
      claimGeneration: localClaimGeneration,
      claimToken: localClaimToken,
    });
    await redactSupportRequestsForAccountDeletion(
      tx,
      accountSensitiveValues,
      accountAuditSensitiveValues,
    );
    await applyEmailServiceAccountDeletion(tx, {
      sideEffectId: localAnonymizeSideEffectId,
      claimGeneration: localClaimGeneration,
      claimToken: localClaimToken,
    });
    await prepareCommissionAccountDeletion(tx, {
      sideEffectId: localAnonymizeSideEffectId,
      claimGeneration: localClaimGeneration,
      claimToken: localClaimToken,
    });

    if (user.sellerProfile) {
      if (stripeRejectSucceeded) {
        await pauseSellerForAccountDeletion(tx, {
          userId: user.id,
          sideEffectId: localAnonymizeSideEffectId,
          claimGeneration: localClaimGeneration,
          claimToken: localClaimToken,
        });
      }
      await tx.sellerProfileViewDaily.deleteMany({
        where: { sellerProfileId: user.sellerProfile.id },
      });
      await tx.sellerMetrics.deleteMany({
        where: { sellerProfileId: user.sellerProfile.id },
      });
      await tx.sellerRatingSummary.deleteMany({
        where: { sellerProfileId: user.sellerProfile.id },
      });
      const listingDeletion = await redactListingsForAccountDeletion(tx, {
        sideEffectId: localAnonymizeSideEffectId,
        expectedUserId: user.id,
        expectedSellerProfileId: user.sellerProfile.id,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
        archivedAt: now,
      });
      auditTargetIds.push(...listingDeletion.listingIds);
      await cleanupDeletedSellerFanoutRows(tx, user.sellerProfile.id);
      await redactOwnerMakerVerificationForDeletion(tx, now);
      await cleanupFollowsForAccountDeletion(tx, {
        sideEffectId: localAnonymizeSideEffectId,
        expectedUserId: user.id,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
      });
      await tx.sellerBroadcast.deleteMany({
        where: { sellerProfileId: user.sellerProfile.id },
      });
      await cleanupSellerFaqsForAccountDeletion(tx, {
        sideEffectId: localAnonymizeSideEffectId,
        expectedUserId: user.id,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
      });
      await anonymizeSellerForAccountDeletion(tx, {
        sellerProfileId: user.sellerProfile.id,
        userId: user.id,
        stripeRejectSucceeded,
        stripeAccountId,
        stripeAccountVersion,
        stripeControllerType,
        sideEffectId: localAnonymizeSideEffectId,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
      });
    } else {
      await cleanupFollowsForAccountDeletion(tx, {
        sideEffectId: localAnonymizeSideEffectId,
        expectedUserId: user.id,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
      });
    }

    await archiveBlogPostsForDeletedAccount(tx, user.id, user.sellerProfile?.id ?? null);
    await redactCommissionAccountDeletion(tx, {
      sideEffectId: localAnonymizeSideEffectId,
      claimGeneration: localClaimGeneration,
      claimToken: localClaimToken,
    });

    const redactionUpdates = await collectAdminAuditLogRedactionUpdates({
      db: tx,
      claim: {
        sideEffectId: localAnonymizeSideEffectId,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
      },
      adminId: user.id,
      targetIds: auditTargetIds,
      accountReferenceValues: accountAuditReferenceValues,
      sensitiveValues: accountAuditSensitiveValues,
    });
    await enqueueAccountDeletionAuditRedactionSideEffects(
      tx,
      {
        sideEffectId: localAnonymizeSideEffectId,
        claimGeneration: localClaimGeneration,
        claimToken: localClaimToken,
      },
      user.id,
      auditTargetIds,
      accountAuditReferenceValues,
      redactionUpdates,
    );

    await deleteCurrentUserEmailAddressHistory(tx);

    await finalizeUserAccountDeletion(tx, {
      sideEffectId: localAnonymizeSideEffectId,
      expectedUserId: user.id,
      claimGeneration: localClaimGeneration,
      claimToken: localClaimToken,
    });

    return {
      ok: true,
      alreadyDeleted: false,
    };
  }, {
    timeout: 30000,
    maxWait: 10000,
    transactionRetry: true,
    attempts: 3,
  }).catch((error) => {
    if (stripeRejectSucceeded && stripeAccountId) {
      Sentry.captureException(error, {
        tags: { source: "account_delete_partial" },
        extra: {
          userId,
          stripeAccountId,
          stripeAccountVersion,
          stripeControllerType,
        },
      });
    }
    throw error;
  });

  await markAccountDeletionLocalAnonymizeDone(
    localAnonymizeSideEffectId,
    localClaimGeneration,
    localClaimToken,
  );

  if (!result.alreadyDeleted) {
    await invalidateAccountStateCache(account.clerkId, "account_delete_account_state_cache_invalidate");
    revalidateDeletedAccountSearchCaches(userId);
    await refreshRatingSummariesForReviewer(userId);

    const redactionResult = await processAccountDeletionSideEffectsForUser(userId, [
      ACCOUNT_DELETION_SIDE_EFFECT_KIND.AUDIT_REDACT,
    ]);
    if (redactionResult.failed > 0) {
      Sentry.captureMessage("Account deletion audit redaction side effects pending retry", {
        level: "warning",
        tags: { source: "account_delete_audit_redaction" },
        extra: { userId, failed: redactionResult.failed },
      });
    }

    const mediaResult = await processAccountDeletionSideEffectsForUser(userId, [
      ACCOUNT_DELETION_SIDE_EFFECT_KIND.MEDIA_DELETE,
    ]);
    if (mediaResult.failed > 0) {
      Sentry.captureMessage("Account deletion media cleanup side effects pending retry", {
        level: "warning",
        tags: { source: "account_delete_media_cleanup" },
        extra: { userId, failed: mediaResult.failed },
      });
    }
  }

  return { ok: result.ok, alreadyDeleted: result.alreadyDeleted };
  } catch (error) {
    if (directClaim) {
      await failClaimedAccountDeletionSideEffect(
        directClaim.sideEffectId,
        directClaim.claimGeneration,
        directClaim.claimToken,
        error,
      ).catch((failureError) => {
        Sentry.captureException(failureError, {
          tags: { source: "account_delete_side_effect_failure_transition" },
          extra: { userId, sideEffectId: directClaim?.sideEffectId },
        });
      });
    }
    throw error;
  } finally {
    await releaseAccountDeletionLock(lock);
  }
}

export async function anonymizeUserAccountByClerkId(clerkId: string) {
  const user = await userClerkGate(prisma, clerkId);
  if (!user) return { ok: true, alreadyDeleted: true, userAbsent: true };
  if (user.deletedAt) return { ok: true, alreadyDeleted: true };

  const blockers = await getAccountDeletionBlockers(user.id);
  const adminRoleBlocker = getAccountDeletionAdminRoleBlocker(user.role);
  if (adminRoleBlocker) blockers.unshift(adminRoleBlocker);
  if (blockers.length > 0) {
    await deferProviderDeletedAccountAnonymization({ userId: user.id, clerkId, blockers });
    return { ok: false, alreadyDeleted: false, blocked: true, blockers };
  }

  return anonymizeUserAccount(user.id);
}
