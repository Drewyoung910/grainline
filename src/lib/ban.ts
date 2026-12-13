import { stripe } from './stripe'
import { buildBanAuditMetadata } from './banAuditMetadata'
import { repairBanCheckoutSessions } from './banSideEffectRepair'
import { clerkUserExists } from './clerkUserLifecycle'
import {
  expireOpenCheckoutSessionsForBuyer,
  expireOpenCheckoutSessionsForSeller,
} from './checkoutSessionExpiry'
import { createNotification } from './notifications'
import { NOTIFICATION_SOURCE_TYPES } from './notificationSources'
import {
  closeCommissionRequestsForStaffBan,
  mintCommissionBanRestoreCapability,
  restoreCommissionRequestsForStaffBan,
} from './commissionRequestAccess'
import { revalidatePublicSellerVisibilityCaches } from './searchCache'
import { invalidateAccountStateCache } from './accountStateCache'
import { readBanAuditMetadata } from './banAuditMetadata'
import {
  flagBannedSellerOpenOrders,
  mintBanReviewCapability,
  restoreBannedSellerOrderReviews,
} from './orderBanReviewAuthority'
import { getOrderStaffReadClient } from './orderStaffReadDb'
import { sanitizeEmailOutboxError } from './emailOutboxSanitize'
import { sanitizeAdminAuditReason } from './audit'
import { withDbUserContext } from './dbUserContext'
import {
  mintUserStaffCapability,
  userStaffBanApply,
  userStaffBanTarget,
  userStaffUnbanApply,
} from './userStaffAccess'
import {
  sellerStaffOrderabilityState,
  transitionSellerStaffOrderability,
} from './sellerStaffPrivateAccess'
import {
  adminAuditLogStaffBanRows,
  appendAdminAuditLog,
  appendAdminAuditLogForActor,
} from './adminAuditLogAccess'
import * as Sentry from '@sentry/nextjs'
import { refreshRatingSummariesForReviewer } from '@/lib/sellerRatingSummary'
import {
  enqueueBanRepairUserClerkLifecycleSync,
  enqueueUnbanConvergence,
  enqueueUserClerkLifecycleSync,
  processUserClerkLifecycleSyncBatch,
} from './userClerkLifecycleSync'

export class BanUserPolicyError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "BanUserPolicyError";
    this.status = status;
  }
}

export class BanUserExternalSyncError extends BanUserPolicyError {
  constructor(message: string) {
    super(message, 503);
    this.name = "BanUserExternalSyncError";
  }
}

function requireImmediateClerkLifecycleConvergence(
  result: Awaited<ReturnType<typeof processUserClerkLifecycleSyncBatch>>,
  localOutcome: string,
) {
  if (result.completed > 0 || result.idleAction === 'done') return
  if (result.superseded > 0) {
    throw new BanUserPolicyError('A newer account action took precedence. Refresh before retrying.', 409)
  }
  const nextStep = result.failed > 0 && result.idleAction === null
    ? 'Clerk synchronization is queued for retry.'
    : 'Clerk synchronization is unconfirmed. Ask an operator to review it.'
  throw new BanUserExternalSyncError(`${localOutcome} ${nextStep}`)
}

function throwBanAuthorityPolicyError(error: unknown): never {
  const message = error instanceof Error ? error.message : ''
  if (message.includes('User not found')) {
    throw new BanUserPolicyError('User not found', 404)
  }
  if (message.includes('Cannot ban admin accounts')) {
    throw new BanUserPolicyError('Cannot ban admin accounts')
  }
  if (message.includes('Cannot unban admin accounts')) {
    throw new BanUserPolicyError('Cannot unban admin accounts')
  }
  if (message.includes('User ban state changed')) {
    throw new BanUserPolicyError('User ban state changed. Refresh and try again.', 409)
  }
  throw error
}

function throwSellerOrderabilityPolicyError(error: unknown): never {
  const message = error instanceof Error ? error.message : ''
  if (
    message.includes('Seller staff orderability state changed')
    || message.includes('Seller staff orderability target changed')
  ) {
    throw new BanUserPolicyError('Seller profile changed. Refresh and try again.', 409)
  }
  throw error
}

async function requireBanReviewTarget(
  adminId: string,
  userId: string,
  operation: 'ban' | 'unban',
) {
  const target = await userStaffBanTarget(getOrderStaffReadClient(), {
    actorId: adminId,
    targetId: userId,
  })
  if (!target || target.deletedAt) {
    throw new BanUserPolicyError('User not found', 404)
  }
  if (target.role === 'ADMIN') {
    throw new BanUserPolicyError(`Cannot ${operation} admin accounts`)
  }
  // This preserves the existing HTTP error contract only. The staff-session
  // capability mint and consumer repeat target validation and remain the
  // source-validating authority boundary across concurrent state changes.
  return target
}

async function convergeAlreadyBannedExternalSideEffects({
  userId,
  adminId,
  bannedAt,
}: {
  userId: string
  adminId: string
  bannedAt: Date | null
}) {
  const recentBanLogs = await adminAuditLogStaffBanRows(
    getOrderStaffReadClient(),
    {
      actorId: adminId,
      targetId: userId,
      onlyActive: true,
      limit: 25,
    },
  )
  const matchingBanLog = recentBanLogs.find((log) => {
    const metadata = readBanAuditMetadata(log.metadata)
    return metadata.externalSyncVersion === 1
      && metadata.appliedBannedAt === bannedAt?.toISOString()
  })

  if (matchingBanLog) {
    // Staff may repair a different admin's decision. Keep the original
    // source, and record the actual requester only on the sync result.
    const expectedGeneration = await enqueueBanRepairUserClerkLifecycleSync({
      targetId: userId,
      sourceAuditLogId: matchingBanLog.id,
    }, getOrderStaffReadClient())
    const result = await processUserClerkLifecycleSyncBatch({
      take: 1,
      targetUserId: userId,
      expectedGeneration,
    })
    if (result.completed > 0 || result.idleAction === 'done' || result.failed > 0) {
      await logClerkSyncResult({
        adminId,
        action: result.failed > 0 ? 'BAN_USER_CLERK_SYNC_FAILED' : 'BAN_USER_CLERK_SYNC',
        targetId: userId,
        originalActionId: matchingBanLog.id,
        metadata: { retry: true, durableLifecycleSync: true },
      })
    }
    // A Clerk-only retry can leave a seller's open payment sessions untouched.
    // Recheck the original ban before retrying expiry, never a newer action.
    const checkout = result.superseded > 0 ? null : await repairBanCheckoutSessions({
      originalActionId: matchingBanLog.id,
      targetId: userId,
    })
    if (checkout?.status === 'skipped_target_state') {
      throw new BanUserPolicyError('A newer account action took precedence. Refresh before retrying.', 409)
    }
    requireImmediateClerkLifecycleConvergence(
      result,
      checkout?.status === 'failed'
        ? 'User remains banned locally. Some checkout sessions may still be open.'
        : 'User remains banned locally.',
    )
    if (checkout?.status === 'failed') {
      throw new BanUserExternalSyncError('User remains banned locally. Some checkout sessions may still be open. Retry the repair.')
    }
    return
  }
  throw new BanUserExternalSyncError(
    'User is already banned, but the historical ban has no durable Clerk synchronization source. Contact support.',
  )
}

async function logClerkSyncResult({
  adminId,
  action,
  targetId,
  originalActionId,
  metadata,
}: {
  adminId: string
  action:
    | 'BAN_USER_CHECKOUT_SESSIONS_EXPIRED'
    | 'BAN_USER_CLERK_SYNC'
    | 'BAN_USER_CLERK_SYNC_FAILED'
  targetId: string
  originalActionId?: string
  metadata: Record<string, unknown>
}) {
  try {
    await appendAdminAuditLogForActor({
      adminId,
      action,
      targetType: 'USER',
      targetId,
      metadata: {
        ...(originalActionId ? { originalActionId } : {}),
        ...metadata,
      },
    })
  } catch (error) {
    Sentry.captureException(error, {
      tags: { source: 'ban_clerk_sync_audit' },
      extra: { action, targetId },
    })
  }
}

async function notifyBuyersOfBannedSellerOrders(
  orders: Array<{ id: string; buyerId: string | null }>,
  banAuditLogId: string,
  bannedSellerUserId: string,
) {
  const notifiableOrders = orders.filter((order): order is { id: string; buyerId: string } => Boolean(order.buyerId))
  const results = await Promise.allSettled(
    notifiableOrders.map((order) =>
      createNotification({
        userId: order.buyerId,
        type: 'ACCOUNT_WARNING',
        title: 'Order under support review',
        body: 'The maker is currently unavailable. Grainline staff will review the order and next steps.',
        link: `/dashboard/orders/${order.id}`,
        sourceType: NOTIFICATION_SOURCE_TYPES.BANNED_SELLER_ORDER,
        sourceId: `${banAuditLogId}:${order.id}`,
        relatedUserId: bannedSellerUserId,
      }),
    ),
  )

  results.forEach((result, index) => {
    if (result.status === 'fulfilled') return
    Sentry.captureException(result.reason, {
      tags: { source: 'ban_user_buyer_notification' },
      extra: {
        orderId: notifiableOrders[index]?.id,
        buyerId: notifiableOrders[index]?.buyerId,
      },
    })
  })
}

function revalidateAccountStateSearchCaches(source: string, userId: string) {
  try {
    revalidatePublicSellerVisibilityCaches()
  } catch (error) {
    Sentry.captureException(error, {
      level: 'warning',
      tags: { source },
      extra: { userId },
    })
  }
}

export async function banUser({ userId, adminId, reason }: {
  userId: string; adminId: string; reason: string
}) {
  const reviewedTarget = await requireBanReviewTarget(adminId, userId, 'ban')
  if (reviewedTarget.banned) {
    await convergeAlreadyBannedExternalSideEffects({
      userId,
      adminId,
      bannedAt: reviewedTarget.bannedAt,
    })
    return
  }
  const staffClient = getOrderStaffReadClient()
  const reviewedSeller = await sellerStaffOrderabilityState(staffClient, {
    actorId: adminId,
    targetUserId: userId,
  })
  const userBanCapability = await mintUserStaffCapability(staffClient, {
    actorId: adminId,
    targetId: userId,
    operation: 'USER_BAN',
    expectedBannedAt: null,
  })
  const banReviewCapability = await mintBanReviewCapability(
    adminId,
    userId,
    'BAN_REVIEW_FLAG',
    null,
    staffClient,
  )
  const clerkSync = await withDbUserContext(adminId, async (tx) => {
    const bannedAt = new Date()
    let target: Awaited<ReturnType<typeof userStaffBanApply>>
    try {
      target = await userStaffBanApply(tx, {
        capabilityId: userBanCapability,
        targetId: userId,
        bannedAt,
        reason,
      })
    } catch (error) {
      throwBanAuthorityPolicyError(error)
    }
    const commissionRequests = await closeCommissionRequestsForStaffBan(
      tx,
      banReviewCapability,
      userId,
    )
    let sellerPublic: Awaited<ReturnType<typeof transitionSellerStaffOrderability>>
    try {
      sellerPublic = await transitionSellerStaffOrderability(tx, {
        targetUserId: userId,
        expected: reviewedSeller
          ? {
              id: reviewedSeller.id,
              chargesEnabled: reviewedSeller.chargesEnabled,
              vacationMode: reviewedSeller.vacationMode,
            }
          : null,
        next: reviewedSeller ? { chargesEnabled: false, vacationMode: true } : null,
      })
    } catch (error) {
      throwSellerOrderabilityPolicyError(error)
    }
    const sellerProfile = sellerPublic
      ? { ...sellerPublic, stripeAccountId: reviewedSeller?.stripeAccountId ?? null }
      : null
    // Preserve the maker's durable interest and Conversation evidence. Public
    // projections hide banned participants, and unban can restore visibility.
    const removedCommissionInterestRequestIds: string[] = []
    const flaggedOpenOrders = await flagBannedSellerOpenOrders(
      banReviewCapability,
      userId,
      tx,
    )
    const banAuditLog = await appendAdminAuditLog(tx, {
      adminId,
      action: 'BAN_USER',
      targetType: 'USER',
      targetId: userId,
      reason: sanitizeAdminAuditReason(reason) ?? undefined,
      metadata: {
        ...buildBanAuditMetadata({
          sellerProfile,
          commissionRequests,
          openOrderSnapshots: flaggedOpenOrders,
          appliedBannedAt: bannedAt,
        }),
        removedCommissionInterestRequestIds,
      }
    })
    const expectedGeneration = await enqueueUserClerkLifecycleSync(tx, {
      actorId: adminId,
      targetId: userId,
      sourceAuditLogId: banAuditLog.id,
      desiredBanned: true,
    })
    return {
      expectedGeneration,
      clerkId: target.clerkId,
      banAuditLogId: banAuditLog.id,
      sellerCheckoutExpiry: sellerProfile?.stripeAccountId
        ? { sellerId: sellerProfile.id, stripeAccountId: sellerProfile.stripeAccountId }
        : null,
      flaggedOpenOrders: flaggedOpenOrders.map((order) => ({
        id: order.id,
        buyerId: order.buyerId,
      })),
    }
  })

  await invalidateAccountStateCache(clerkSync.clerkId, 'ban_user_account_state_cache_invalidate')
  revalidateAccountStateSearchCaches('ban_user_search_cache_revalidate', userId)

  let checkoutWarning: string | undefined
  if (clerkSync.sellerCheckoutExpiry) {
    try {
      const expiryResult = await expireOpenCheckoutSessionsForSeller({
        ...clerkSync.sellerCheckoutExpiry,
        source: 'ban_user',
      })
      // Any such audit event suppresses future repair for this ban.
      if (expiryResult.incomplete || expiryResult.failed !== 0) {
        throw new Error('Seller checkout expiration is incomplete')
      }
      await logClerkSyncResult({
        adminId,
        action: 'BAN_USER_CHECKOUT_SESSIONS_EXPIRED',
        targetId: userId,
        originalActionId: clerkSync.banAuditLogId,
        metadata: {
          ...clerkSync.sellerCheckoutExpiry,
          ...expiryResult,
        },
      })
    } catch (error) {
      checkoutWarning = 'Some checkout sessions may still be open. Check the ban repair status.'
      Sentry.captureException(error, {
        tags: { source: 'ban_user_checkout_session_expiry' },
        extra: { userId, adminId, ...clerkSync.sellerCheckoutExpiry },
      })
    }
  }

  // Best effort, and it reports its own failures. A session it misses expires
  // within 31 minutes, and a payment on one is refunded automatically.
  await expireOpenCheckoutSessionsForBuyer({ buyerId: userId, source: 'ban_user' })

  await notifyBuyersOfBannedSellerOrders(
    clerkSync.flaggedOpenOrders,
    clerkSync.banAuditLogId,
    userId,
  )

  await refreshRatingSummariesForReviewer(userId)
  const lifecycleResult = await processUserClerkLifecycleSyncBatch({
    take: 1,
    targetUserId: userId,
    expectedGeneration: clerkSync.expectedGeneration,
  })
  requireImmediateClerkLifecycleConvergence(
    lifecycleResult,
    checkoutWarning ? `User was banned locally. ${checkoutWarning}` : 'User was banned locally.',
  )
  return { warning: checkoutWarning }
}

export async function unbanUser({ userId, adminId, reason }: {
  userId: string; adminId: string; reason: string
}) {
  const target = await requireBanReviewTarget(adminId, userId, 'unban')
  // A person who deleted their Clerk account while orders were open stays banned
  // here until cleanup. Apply the same fence to idempotent convergence so it
  // cannot create a permanently retrying job for an identity that no longer
  // exists at the provider.
  let hasLogin: boolean
  try {
    hasLogin = await clerkUserExists(target.clerkId)
  } catch (error) {
    Sentry.captureException(error, {
      tags: { source: 'unban_user_clerk_lookup' },
      extra: { userId, adminId },
    })
    throw new BanUserExternalSyncError("Clerk could not be reached, so nothing was changed. Try again.")
  }
  if (!hasLogin) {
    throw new BanUserPolicyError(
      'This person deleted their account and it is waiting for cleanup, so it cannot be unbanned.',
      409,
    )
  }
  if (!target.banned) {
    const expectedGeneration = await withDbUserContext(adminId, (tx) => enqueueUnbanConvergence(tx, {
      actorId: adminId,
      targetId: userId,
    }))
    await invalidateAccountStateCache(target.clerkId, 'unban_user_account_state_cache_invalidate')
    const lifecycleResult = await processUserClerkLifecycleSyncBatch({
      take: 1,
      targetUserId: userId,
      expectedGeneration,
    })
    requireImmediateClerkLifecycleConvergence(
      lifecycleResult,
      'User is unbanned locally.',
    )
    return { sellerRestoreWarning: null }
  }
  const staffClient = getOrderStaffReadClient()
  const seller = await sellerStaffOrderabilityState(staffClient, {
    actorId: adminId,
    targetUserId: userId,
  })
  let sellerRestore: { id: string; chargesEnabled: boolean; vacationMode: boolean } | null = null
  let sellerRestoreWarning: string | null = null
  let sellerRestoreError: string | null = null
  if (seller?.stripeAccountId) {
    try {
      const account = await stripe.accounts.retrieve(seller.stripeAccountId)
      const chargesEnabled = Boolean(
        account.charges_enabled &&
        account.details_submitted &&
        !account.requirements?.disabled_reason
      )
      sellerRestore = { id: seller.id, chargesEnabled, vacationMode: !chargesEnabled }
    } catch (err) {
      sellerRestoreWarning = "Stripe account could not be verified; seller shop settings were left unchanged."
      sellerRestoreError = sanitizeEmailOutboxError(err)
      Sentry.captureException(err, {
        tags: { source: 'unban_user_stripe_restore' },
        extra: { userId, adminId, sellerProfileId: seller.id, stripeAccountId: seller.stripeAccountId },
      })
    }
  }
  const [latestBanForCapability] = await adminAuditLogStaffBanRows(staffClient, {
    actorId: adminId,
    targetId: userId,
    onlyActive: false,
    limit: 1,
  })
  const capabilityBanMetadata = readBanAuditMetadata(latestBanForCapability?.metadata)
  if (seller && !seller.stripeAccountId) {
    // No Stripe account to read, and the ban forced vacation on. Put back what the
    // maker had, or they stay hidden with no sign of why.
    sellerRestore = {
      id: seller.id,
      chargesEnabled: false,
      vacationMode: capabilityBanMetadata.previousSellerProfile?.vacationMode ?? false,
    }
  }
  const userUnbanCapability = await mintUserStaffCapability(staffClient, {
    actorId: adminId,
    targetId: userId,
    operation: 'USER_UNBAN',
    expectedBannedAt: target.bannedAt,
  })
  const banReviewCapability = await mintBanReviewCapability(
    adminId,
    userId,
    'BAN_REVIEW_RESTORE',
    capabilityBanMetadata.flaggedOpenOrders,
    staffClient,
  )
  const commissionRestoreCapability = await mintCommissionBanRestoreCapability(
    adminId,
    userId,
    capabilityBanMetadata.previousCommissionRequests,
    staffClient,
  )
  const clerkSync = await withDbUserContext(adminId, async (tx) => {
    const restoredFlaggedOrderReviews = await restoreBannedSellerOrderReviews(
      banReviewCapability,
      userId,
      capabilityBanMetadata.flaggedOpenOrders,
      tx,
    )
    let previousUser: Awaited<ReturnType<typeof userStaffUnbanApply>>
    try {
      previousUser = await userStaffUnbanApply(tx, {
        capabilityId: userUnbanCapability,
        targetId: userId,
        expectedBannedAt: target.bannedAt,
      })
    } catch (error) {
      throwBanAuthorityPolicyError(error)
    }
    let previousSellerProfile: Awaited<ReturnType<typeof transitionSellerStaffOrderability>>
    try {
      previousSellerProfile = await transitionSellerStaffOrderability(tx, {
        targetUserId: userId,
        expected: seller
          ? {
              id: seller.id,
              chargesEnabled: seller.chargesEnabled,
              vacationMode: seller.vacationMode,
            }
          : null,
        next: sellerRestore
          ? {
              chargesEnabled: sellerRestore.chargesEnabled,
              vacationMode: sellerRestore.vacationMode,
            }
          : null,
      })
    } catch (error) {
      throwSellerOrderabilityPolicyError(error)
    }
    await restoreCommissionRequestsForStaffBan(
      tx,
      commissionRestoreCapability,
      userId,
      capabilityBanMetadata.previousCommissionRequests,
    )
    const unbanAuditLog = await appendAdminAuditLog(tx, {
      adminId,
      action: 'UNBAN_USER',
      targetType: 'USER',
      targetId: userId,
      reason: sanitizeAdminAuditReason(reason) ?? undefined,
      metadata: {
        previousUser: previousUser
          ? {
              banned: previousUser.banned,
              bannedAt: previousUser.bannedAt?.toISOString() ?? null,
              banReason: previousUser.banReason,
              bannedBy: previousUser.bannedBy,
            }
          : null,
        previousSellerProfile,
        restoredFlaggedOrderReviews,
        restoredSellerProfile: sellerRestore,
        sellerRestoreWarning,
        sellerRestoreError,
      }
    })
    const expectedGeneration = await enqueueUserClerkLifecycleSync(tx, {
      actorId: adminId,
      targetId: userId,
      sourceAuditLogId: unbanAuditLog.id,
      desiredBanned: false,
    })
    return {
      expectedGeneration,
      clerkId: previousUser.clerkId,
      sellerRestoreWarning,
    }
  })

  await invalidateAccountStateCache(clerkSync.clerkId, 'unban_user_account_state_cache_invalidate')
  revalidateAccountStateSearchCaches('unban_user_search_cache_revalidate', userId)

  await refreshRatingSummariesForReviewer(userId)
  const lifecycleResult = await processUserClerkLifecycleSyncBatch({
    take: 1,
    targetUserId: userId,
    expectedGeneration: clerkSync.expectedGeneration,
  })
  requireImmediateClerkLifecycleConvergence(
    lifecycleResult,
    'User was unbanned locally.',
  )

  return {
    sellerRestoreWarning: clerkSync.sellerRestoreWarning,
  }
}
