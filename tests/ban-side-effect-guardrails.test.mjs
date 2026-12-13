import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("ban side-effect guardrails", () => {
  it("commits durable Clerk sync before best-effort notifications and processes the target", () => {
    const ban = source("src/lib/ban.ts");

    assert.match(ban, /Promise\.allSettled\(/);
    assert.match(ban, /source: 'ban_user_buyer_notification'/);
    assert.match(ban, /try \{\s*const expiryResult = await expireOpenCheckoutSessionsForSeller/s);
    assert.match(ban, /source: 'ban_user_checkout_session_expiry'/);
    assert.match(ban, /await enqueueUserClerkLifecycleSync\(tx, \{[\s\S]*sourceAuditLogId: banAuditLog\.id,[\s\S]*desiredBanned: true/s);
    assert.match(ban, /await processUserClerkLifecycleSyncBatch\(\{\s*take: 1,\s*targetUserId: userId,\s*expectedGeneration: clerkSync\.expectedGeneration,?\s*\}\)/s);
    assert.doesNotMatch(ban, /banClerkUserAndRevokeSessions/);
  });

  it("closes active buyer commissions and restores ban-added order review markers on unban", () => {
    const ban = source("src/lib/ban.ts");
    const audit = source("src/lib/audit.ts");
    const authority = source("src/lib/orderBanReviewAuthority.ts");

    assert.match(ban, /const commissionRequests = await closeCommissionRequestsForStaffBan\(\s*tx,\s*banReviewCapability,\s*userId,\s*\)/s);
    assert.match(ban, /buildBanAuditMetadata\(\{[\s\S]*commissionRequests,[\s\S]*openOrderSnapshots: flaggedOpenOrders/s);
    assert.doesNotMatch(ban, /(?:prisma|tx)\.commissionRequest\./);
    assert.match(ban, /flagBannedSellerOpenOrders\(\s*banReviewCapability,\s*userId,\s*tx/s);
    assert.match(ban, /openOrderSnapshots: flaggedOpenOrders/);
    assert.match(ban, /restoreBannedSellerOrderReviews\(\s*banReviewCapability,\s*userId,\s*capabilityBanMetadata\.flaggedOpenOrders,\s*tx/s);
    assert.match(audit, /restoreBannedSellerOrderReviews\(\s*banReviewCapability,\s*log\.targetId,\s*banMetadata\?\.flaggedOpenOrders \?\? \[\],\s*tx/s);
    assert.match(ban, /mintCommissionBanRestoreCapability\(\s*adminId,\s*userId,\s*capabilityBanMetadata\.previousCommissionRequests,\s*staffClient/s);
    assert.match(ban, /restoreCommissionRequestsForStaffBan\(\s*tx,\s*commissionRestoreCapability,\s*userId,\s*capabilityBanMetadata\.previousCommissionRequests/s);
    assert.match(audit, /mintCommissionBanRestoreCapability\(\s*adminId,\s*log\.targetId,\s*banMetadata\?\.previousCommissionRequests \?\? \[\],\s*staffClient/s);
    assert.match(audit, /restoreCommissionRequestsForStaffBan\(\s*tx,\s*commissionRestoreCapability,\s*log\.targetId,\s*banMetadata\.previousCommissionRequests/s);
    assert.match(authority, /grainline_order_flag_banned_seller_open_orders/);
    assert.match(authority, /grainline_order_restore_banned_seller_reviews/);
    assert.doesNotMatch(ban, /(?:prisma|tx)\.order\./);
    assert.doesNotMatch(audit, /(?:prisma|tx)\.order\./);
  });

  it("lets an already-undone ban retry only the failed Clerk unban sync", () => {
    const audit = source("src/lib/audit.ts");
    const staffAuthority = source("src/lib/userStaffAccess.ts");

    assert.match(audit, /retryUndoBanClerkSyncIfPending/);
    assert.match(audit, /UNDO_BAN_USER_CLERK_SYNC_FAILED/);
    assert.match(audit, /if \(log\.undone\) \{\s*if \(await retryUndoBanClerkSyncIfPending\(log, adminId\)\) return/s);
    assert.match(audit, /Cannot retry Clerk unban because the account is currently banned/);
    assert.match(audit, /admin_undo_clerk_retry_lookup/);
    assert.match(audit, /if \(!hasLogin\) \{[\s\S]*waiting for cleanup/s);
    assert.match(audit, /userStaffUnbanApply\(tx, \{[\s\S]*expectedBannedAt: appliedBannedAt/s);
    assert.match(staffAuthority, /grainline_user_staff_unban_apply/);
    assert.match(audit, /enqueueUnbanConvergence\(tx, \{[\s\S]*targetId: log\.targetId/u);
    assert.match(audit, /action: 'UNDO_BAN_USER_CLERK_SYNC'[\s\S]*originalActionId: log\.id/u);
    assert.match(audit, /processUserClerkLifecycleSyncBatch\(\{/u);
    assert.match(audit, /result\.completed === 0 && result\.idleAction !== 'done'/u);
    assert.doesNotMatch(audit, /await unbanClerkUser\(/u);
  });

  it("does not issue an unfenced provider call for an already-unbanned user", () => {
    const ban = source("src/lib/ban.ts");

    assert.doesNotMatch(ban, /async function convergeAlreadyUnbannedClerkTarget/);
    assert.doesNotMatch(ban, /await unbanClerkUser\(/);
    assert.match(ban, /if \(!target\.banned\) \{[\s\S]*enqueueUnbanConvergence\(tx, \{/u);
    assert.ok(ban.indexOf("hasLogin = await clerkUserExists(target.clerkId)") < ban.indexOf("if (!target.banned) {"));
    assert.doesNotMatch(ban, /idempotentConvergence|convergenceAuditLog/u);
    assert.match(ban, /requireImmediateClerkLifecycleConvergence\(/u);
    assert.match(ban, /sourceAuditLogId: unbanAuditLog\.id,[\s\S]*desiredBanned: false/u);
  });

  it("does not create a second ban event when staff retry failed Clerk convergence", () => {
    const ban = source("src/lib/ban.ts");
    const banFunction = ban.slice(
      ban.indexOf("export async function banUser"),
      ban.indexOf("export async function unbanUser"),
    );

    const convergence = banFunction.indexOf("convergeAlreadyBannedExternalSideEffects");
    const capability = banFunction.indexOf("mintBanReviewCapability");
    assert.ok(convergence >= 0 && convergence < capability);
    assert.match(ban, /sourceAuditLogId: matchingBanLog\.id/);
    assert.match(ban, /desiredBanned: true/);
    assert.doesNotMatch(ban, /unmatchedHistoricalBan: true/);
    assert.match(banFunction, /userStaffBanApply\(tx, \{/);
  });

  it("rejects stale manual unban work rather than clearing a newer ban", () => {
    const ban = source("src/lib/ban.ts");
    const unbanFunction = ban.slice(ban.indexOf("export async function unbanUser"));

    assert.match(unbanFunction, /userStaffUnbanApply\(tx, \{/);
    assert.match(unbanFunction, /capabilityId: userUnbanCapability/);
    assert.match(unbanFunction, /expectedBannedAt: target\.bannedAt/);
    assert.doesNotMatch(unbanFunction, /(?:prisma|tx)\.user\./);
    assert.match(ban, /User ban state changed\. Refresh and try again\./);
  });
});
