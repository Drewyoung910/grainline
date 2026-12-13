import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("ban side-effect repair cron guardrails", () => {
  it("counts failed checkout expiry even while the Clerk claim is busy", async () => {
    for (const mode of ["throw", "partial", "incomplete", "success"]) {
      const events = [];
      const subject = loadWithStubs("src/lib/banSideEffectRepair.ts", {
        "@/lib/adminAuditLogAccess": {
          adminAuditLogBanRepairState: async () => ({ checkoutExpired: false }),
          appendAdminAuditLogBanRepairEvent: async (_client, event) => events.push(event),
        },
        "@/lib/userStaffAccess": {
          userBanRepairTarget: async () => ({ banned: true, sellerProfileId: "s", stripeAccountId: "a" }),
        },
        "@/lib/checkoutSessionExpiry": {
          expireOpenCheckoutSessionsForSeller: async () => {
            if (mode === "throw") throw new Error("checkout expiry failed");
            return { failed: mode === "partial" ? 1 : 0, incomplete: mode === "incomplete" };
          },
        },
        "@/lib/userClerkLifecycleSync": {
          enqueueBanRepairUserClerkLifecycleSync: async () => 1n,
          processUserClerkLifecycleSyncBatch: async () => ({ failed: 0, completed: 0, idleAction: "unavailable" }),
        },
      });
      const result = await subject.repairBanUserExternalSideEffects({ originalActionId: "log", targetId: "u" });
      assert.equal(result.status, mode === "success" ? "skipped_pending" : "failed");
      assert.equal(events.length, mode === "success" ? 1 : 0);
    }
  });

  it("records modern BAN_USER audit rows with enough data for repair and guarded undo", () => {
    const ban = source("src/lib/ban.ts");
    const metadata = source("src/lib/banAuditMetadata.ts");
    const audit = source("src/lib/audit.ts");
    const staffAuthority = source("src/lib/userStaffAccess.ts");

    assert.match(ban, /const bannedAt = new Date\(\)/);
    assert.match(ban, /appliedBannedAt: bannedAt/);
    assert.match(ban, /banAuditLogId: banAuditLog\.id/);
    assert.match(ban, /sourceAuditLogId: banAuditLog\.id/);
    assert.match(ban, /desiredBanned: true/);
    assert.match(ban, /import \{ sanitizeEmailOutboxError \} from '\.\/emailOutboxSanitize'/);
    assert.match(ban, /sellerRestoreError = sanitizeEmailOutboxError\(err\)/);
    assert.doesNotMatch(ban, /error: error instanceof Error \? error\.message : String\(error\)/);
    assert.doesNotMatch(ban, /sellerRestoreError = err instanceof Error \? err\.message : String\(err\)/);
    assert.match(metadata, /appliedBannedAt: appliedBannedAt\?\.toISOString\(\) \?\? null/);
    assert.match(metadata, /externalSyncVersion = 1/);
    assert.match(audit, /dateFromMetadata\(banMetadata\?\.appliedBannedAt \?\? null\)/);
    assert.match(audit, /expectedBannedAt: appliedBannedAt/);
    assert.match(staffAuthority, /grainline_user_staff_unban_apply/);
    assert.match(audit, /User ban state changed before undo could be applied/);
  });

  it("runs modern and legacy Clerk retries through one generation-fenced worker", () => {
    const repair = source("src/lib/banSideEffectRepair.ts");
    const route = source("src/app/api/cron/ban-side-effects/route.ts");
    const vercel = source("vercel.json");

    assert.match(repair, /readBanAuditMetadata\(candidate\.metadata\)/);
    assert.match(repair, /metadata\.externalSyncVersion !== 1/);
    assert.match(repair, /adminAuditLogBanRepairCandidates/);
    assert.match(repair, /adminAuditLogBanRepairState/);
    assert.match(repair, /appendAdminAuditLogBanRepairEvent/);
    assert.match(repair, /!target\.stripeAccountId \|\| checkoutExpired/);
    assert.match(repair, /latestSyncAction === "BAN_USER_CLERK_SYNC"/);
    assert.match(repair, /expireOpenCheckoutSessionsForSeller\(\{/);
    assert.match(repair, /expiryResult\.incomplete \|\| expiryResult\.failed !== 0/);
    assert.match(repair, /enqueueBanRepairUserClerkLifecycleSync\(\{/);
    assert.match(repair, /processUserClerkLifecycleSyncBatch\(\{/);
    assert.doesNotMatch(repair, /banClerkUserAndRevokeSessions/);
    assert.match(repair, /action: "BAN_USER_CLERK_SYNC_FAILED"/);
    assert.match(repair, /durableLifecycleSync: true/);
    assert.match(route, /verifyCronRequest\(request\)/);
    assert.match(route, /beginCronRun\("ban-side-effects", halfHourBucket\(\)\)/);
    assert.match(route, /USER_CLERK_LIFECYCLE_BATCH_SIZE = 10/);
    assert.match(route, /LEGACY_BAN_REPAIR_BATCH_SIZE = 10/);
    assert.match(route, /processUserClerkLifecycleSyncBatch\(\{[\s\S]*take: USER_CLERK_LIFECYCLE_BATCH_SIZE/);
    assert.match(route, /processBanUserExternalSideEffectRepairBatch\(\{[\s\S]*take: LEGACY_BAN_REPAIR_BATCH_SIZE/);
    assert.match(route, /const failed = lifecycle\.failed \+ legacy\.failed/);
    assert.match(route, /const result = \{ lifecycle, legacy, failed \}/);
    assert.match(vercel, /"path": "\/api\/cron\/ban-side-effects"/);
    assert.match(vercel, /"schedule": "20,50 \* \* \* \*"/);
  });
});
