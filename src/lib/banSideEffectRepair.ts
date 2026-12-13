import * as Sentry from "@sentry/nextjs";
import { expireOpenCheckoutSessionsForSeller } from "@/lib/checkoutSessionExpiry";
import { readBanAuditMetadata } from "@/lib/banAuditMetadata";
import { userBanRepairTarget } from "@/lib/userStaffAccess";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import {
  enqueueBanRepairUserClerkLifecycleSync,
  processUserClerkLifecycleSyncBatch,
} from "@/lib/userClerkLifecycleSync";
import {
  adminAuditLogBanRepairCandidates,
  adminAuditLogBanRepairState,
  appendAdminAuditLogBanRepairEvent,
} from "@/lib/adminAuditLogAccess";

const BAN_SYNC_REPAIR_SCAN_LIMIT = 100;

async function createBanSideEffectAuditLog(input: {
  action:
    | "BAN_USER_CLERK_SYNC"
    | "BAN_USER_CLERK_SYNC_FAILED"
    | "BAN_USER_CHECKOUT_SESSIONS_EXPIRED";
  targetId: string;
  originalActionId: string;
  metadata: Record<string, unknown>;
}) {
  try {
    await appendAdminAuditLogBanRepairEvent(getOrderStaffReadClient(), {
      originalActionId: input.originalActionId,
      action: input.action,
      targetId: input.targetId,
      metadata: input.metadata,
    });
  } catch (error) {
    Sentry.captureException(error, {
      tags: { source: "ban_side_effect_repair_audit" },
      extra: { action: input.action, targetId: input.targetId, originalActionId: input.originalActionId },
    });
  }
}

type BanRepairInput = { originalActionId: string; targetId: string };

export async function repairBanCheckoutSessions(input: BanRepairInput) {
  const staffClient = getOrderStaffReadClient();
  const repairState = await adminAuditLogBanRepairState(staffClient, input);
  const target = await userBanRepairTarget(staffClient, input);
  if (!target || target.deletedAt || !target.banned) return { status: "skipped_target_state" as const };

  const { latestSyncAction, checkoutExpired } = repairState;
  if (!target.sellerProfileId || !target.stripeAccountId || checkoutExpired) {
    return { status: "skipped" as const, latestSyncAction };
  }
  try {
    const expiryResult = await expireOpenCheckoutSessionsForSeller({
      sellerId: target.sellerProfileId,
      stripeAccountId: target.stripeAccountId,
      source: "ban_user_repair",
    });
    if (expiryResult.incomplete || expiryResult.failed !== 0) {
      return { status: "failed" as const, latestSyncAction };
    }
    await createBanSideEffectAuditLog({
      action: "BAN_USER_CHECKOUT_SESSIONS_EXPIRED",
      targetId: input.targetId,
      originalActionId: input.originalActionId,
      metadata: {
        retry: true,
        sellerId: target.sellerProfileId,
        stripeAccountId: target.stripeAccountId,
        ...expiryResult,
      },
    });
    return { status: "repaired" as const, latestSyncAction };
  } catch (error) {
    Sentry.captureException(error, {
      tags: { source: "ban_user_repair_checkout_session_expiry" },
      extra: { targetId: input.targetId, originalActionId: input.originalActionId, sellerId: target.sellerProfileId },
    });
    return { status: "failed" as const, latestSyncAction };
  }
}

export async function repairBanUserExternalSideEffects(input: BanRepairInput) {
  const checkout = await repairBanCheckoutSessions(input);
  if (checkout.status === "skipped_target_state") return checkout;
  const checkoutFailed = checkout.status === "failed";
  if (checkout.latestSyncAction === "BAN_USER_CLERK_SYNC") {
    if (checkoutFailed) return { status: "failed" as const };
    if (checkout.status === "repaired") return { status: "repaired" as const };
    return { status: "skipped_synced" as const };
  }

  const staffClient = getOrderStaffReadClient();
  try {
    const expectedGeneration = await enqueueBanRepairUserClerkLifecycleSync({
      sourceAuditLogId: input.originalActionId,
      targetId: input.targetId,
    }, staffClient);
    const result = await processUserClerkLifecycleSyncBatch({
      take: 1,
      targetUserId: input.targetId,
      expectedGeneration,
    });
    if (result.failed > 0) {
      await createBanSideEffectAuditLog({
        action: "BAN_USER_CLERK_SYNC_FAILED",
        targetId: input.targetId,
        originalActionId: input.originalActionId,
        metadata: {
          retry: true,
          durableLifecycleSync: true,
        },
      });
      return { status: "failed" as const };
    }
    if (result.completed === 0 && result.idleAction !== "done") {
      if (checkoutFailed) return { status: "failed" as const };
      return { status: "skipped_pending" as const };
    }
    await createBanSideEffectAuditLog({
      action: "BAN_USER_CLERK_SYNC",
      targetId: input.targetId,
      originalActionId: input.originalActionId,
      metadata: {
        retry: true,
        durableLifecycleSync: true,
      },
    });
    if (checkoutFailed) return { status: "failed" as const };
    return { status: "repaired" as const };
  } catch (error) {
    Sentry.captureException(error, {
      tags: { source: "ban_user_repair_clerk_sync" },
      extra: { targetId: input.targetId, originalActionId: input.originalActionId },
    });
    return { status: "failed" as const };
  }
}

export async function processBanUserExternalSideEffectRepairBatch({ take = 20 } = {}) {
  const candidates = await adminAuditLogBanRepairCandidates(
    getOrderStaffReadClient(),
    { limit: BAN_SYNC_REPAIR_SCAN_LIMIT },
  );

  let checked = 0;
  let repaired = 0;
  let failed = 0;
  let skipped = 0;

  for (const candidate of candidates) {
    const metadata = readBanAuditMetadata(candidate.metadata);
    if (metadata.externalSyncVersion !== 1) continue;
    if (checked >= take) break;
    checked += 1;

    const result = await repairBanUserExternalSideEffects({
      originalActionId: candidate.id,
      targetId: candidate.targetId,
    });
    if (result.status === "repaired") repaired += 1;
    else if (result.status === "failed") failed += 1;
    else {
      skipped += 1;
    }
  }

  return { checked, repaired, failed, skipped };
}
