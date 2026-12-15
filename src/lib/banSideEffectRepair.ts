import * as Sentry from "@sentry/nextjs";
import { banClerkUserAndRevokeSessions } from "@/lib/clerkUserLifecycle";
import { expireOpenCheckoutSessionsForSeller } from "@/lib/checkoutSessionExpiry";
import { readBanAuditMetadata } from "@/lib/banAuditMetadata";
import { sanitizeEmailOutboxError } from "@/lib/emailOutboxSanitize";
import { userBanRepairTarget } from "@/lib/userStaffAccess";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import {
  adminAuditLogBanRepairCandidates,
  adminAuditLogBanRepairState,
  appendAdminAuditLogBanRepairEvent,
} from "@/lib/adminAuditLogAccess";

const BAN_SYNC_REPAIR_SCAN_LIMIT = 100;

function warn(source: string) {
  try {
    Sentry.captureMessage("Ban follow-up incomplete", { level: "warning", tags: { source } });
  } catch {
    // Keep the job result and the remaining candidates independent of logging.
  }
}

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
    return true;
  } catch {
    warn("ban_side_effect_repair_audit");
    return false;
  }
}

export async function repairBanUserExternalSideEffects(input: {
  originalActionId: string;
  targetId: string;
  deadline?: number;
}) {
  const staffClient = getOrderStaffReadClient();
  const repairState = await adminAuditLogBanRepairState(staffClient, {
    originalActionId: input.originalActionId,
    targetId: input.targetId,
  });
  const synced = repairState.latestSyncAction === "BAN_USER_CLERK_SYNC";
  if (synced && repairState.checkoutExpired) return { status: "skipped_synced" as const };

  const target = await userBanRepairTarget(staffClient, {
    originalActionId: input.originalActionId,
    targetId: input.targetId,
  });
  if (!target || target.deletedAt || !target.banned) return { status: "skipped_target_state" as const };

  const sellerId = repairState.checkoutExpired ? null : target.sellerProfileId;
  if (synced && !sellerId) return { status: "skipped_synced" as const };
  // Staff reads also consume time. Do not initiate a provider action if the
  // job has already exhausted its budget while checking authority.
  if (input.deadline !== undefined && Date.now() >= input.deadline) return { status: "failed" as const };

  async function syncClerk(clerkId: string) {
    if (synced) return true;
    try {
      const result = await banClerkUserAndRevokeSessions(clerkId);
      return createBanSideEffectAuditLog({
        action: "BAN_USER_CLERK_SYNC",
        targetId: input.targetId,
        originalActionId: input.originalActionId,
        metadata: {
          retry: true,
          clerkUserId: clerkId,
          revokedSessionCount: result.revokedSessionCount,
        },
      });
    } catch (error) {
      warn("ban_user_repair_clerk_sync");
      await createBanSideEffectAuditLog({
        action: "BAN_USER_CLERK_SYNC_FAILED",
        targetId: input.targetId,
        originalActionId: input.originalActionId,
        metadata: {
          retry: true,
          clerkUserId: clerkId,
          error: sanitizeEmailOutboxError(error),
        },
      });
      return false;
    }
  }

  // Start both after the same staff-authorized state check. A slow Clerk
  // call must not defer the Stripe scan until after a possible unban.
  const repairCheckout = async () => {
    if (!sellerId) return true;
    try {
      const expiryResult = await expireOpenCheckoutSessionsForSeller({
        sellerId,
        deadline: input.deadline,
        source: "ban_user_repair",
      });
      // A completion record suppresses subsequent retries for this ban.
      if (expiryResult.failed > 0) throw new Error("Seller checkout cleanup incomplete");
      return createBanSideEffectAuditLog({
        action: "BAN_USER_CHECKOUT_SESSIONS_EXPIRED",
        targetId: input.targetId,
        originalActionId: input.originalActionId,
        metadata: {
          retry: true,
          sellerId,
          stripeAccountId: target.stripeAccountId,
          ...expiryResult,
        },
      });
    } catch {
      warn("ban_user_repair_checkout_session_expiry");
      return false;
    }
  };
  const [clerk, checkout] = await Promise.allSettled([syncClerk(target.clerkId), repairCheckout()]);
  if (clerk.status === "rejected" || !clerk.value || checkout.status === "rejected" || !checkout.value) {
    return { status: "failed" as const };
  }
  return { status: "repaired" as const };
}

export async function processBanUserExternalSideEffectRepairBatch({ take = 20, deadline = Date.now() + 45_000 } = {}) {
  const candidates = await adminAuditLogBanRepairCandidates(
    getOrderStaffReadClient(),
    { limit: BAN_SYNC_REPAIR_SCAN_LIMIT },
  );

  let checked = 0;
  let repaired = 0;
  let failed = 0;
  let skipped = 0;

  for (const candidate of candidates) {
    // The staff function returns recent bans, including already settled ones.
    // Limit side effects separately from the bounded scan of 100 audit rows.
    if (repaired + failed >= take || Date.now() >= deadline) {
      return { checked, repaired, failed, skipped, partialIssueCount: 1 };
    }
    const metadata = readBanAuditMetadata(candidate.metadata);
    if (metadata.externalSyncVersion !== 1) continue;
    checked += 1;
    try {
      const result = await repairBanUserExternalSideEffects({
        deadline,
        originalActionId: candidate.id,
        targetId: candidate.targetId,
      });
      if (result.status === "repaired") repaired += 1;
      else if (result.status === "failed") failed += 1;
      else skipped += 1;
    } catch {
      // The ban may have been undone since the candidate scan. Never act
      // without fresh authority or skip unrelated bans on a read failure.
      failed += 1;
      warn("ban_side_effect_repair_candidate");
    }
  }

  return {
    checked, repaired, failed, skipped,
    ...(candidates.length === BAN_SYNC_REPAIR_SCAN_LIMIT ? { partialIssueCount: 1 } : {}),
  };
}
