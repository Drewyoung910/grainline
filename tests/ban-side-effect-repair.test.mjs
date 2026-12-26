import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function source(path) {
  return readFileSync(path, "utf8");
}

// Run both the batch and the per-ban decision. Database and provider calls
// stay local to the fixture, including the original-action audit trail.
function repairBatch(rows, onCheck = () => {}) {
  const checked = [], effects = [], events = [];
  const candidates = rows.map((row, i) => ({
    id: `ban-${i}`, targetId: `user-${i}`, metadata: { externalSyncVersion: row.version ?? 1 },
  }));
  const byAction = new Map(candidates.map((candidate, i) => [candidate.id, rows[i]]));
  const byTarget = new Map(candidates.map((candidate, i) => [candidate.targetId, rows[i]]));
  const repair = loadWithStubs("src/lib/banSideEffectRepair.ts", {
    "@/lib/banAuditMetadata": loadWithStubs("src/lib/banAuditMetadata.ts"),
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => ({}) },
    "@/lib/adminAuditLogAccess": {
      adminAuditLogBanRepairCandidates: (_client, { limit }) => {
        assert.equal(limit, 100);
        return candidates.slice(0, limit);
      },
      adminAuditLogBanRepairState: (_client, { originalActionId }) => {
        checked.push(originalActionId);
        onCheck();
        const row = byAction.get(originalActionId);
        return {
          latestSyncAction: row.retryClerk ? "BAN_USER_CLERK_SYNC_FAILED" : "BAN_USER_CLERK_SYNC",
          checkoutExpired: !row.retryCheckout,
        };
      },
      appendAdminAuditLogBanRepairEvent: (_client, event) => events.push([event.originalActionId, event.action]),
    },
    "@/lib/userStaffAccess": {
      userBanRepairTarget: (_client, { originalActionId, targetId }) => {
        if (byAction.get(originalActionId).unbanned) return null;
        return { banned: true, clerkId: targetId, sellerProfileId: `shop-${targetId}`, stripeAccountId: "acct" };
      },
    },
    "@/lib/clerkUserLifecycle": {
      banClerkUserAndRevokeSessions: id => {
        effects.push(["clerk", id]);
        if (byTarget.get(id).fail) throw new Error("mock failure");
        return { revokedSessionCount: 1 };
      },
    },
    "@/lib/checkoutSessionExpiry": {
      expireOpenCheckoutSessionsForSeller: ({ sellerId }) => {
        effects.push(["checkout", sellerId]);
        return { checked: 1, expired: 1, failed: 0 };
      },
    },
  });
  return { run: repair.processBanUserExternalSideEffectRepairBatch, checked, effects, events };
}

describe("ban side-effect repair batch", () => {
  it("retries a failed ban after 20 newer synced bans without repeating settled work", async () => {
    const batch = repairBatch([...Array(20).fill({}), { retryClerk: true }]);
    const result = await batch.run({ take: 20 });
    assert.deepEqual(batch.effects, [["clerk", "user-20"]]);
    assert.deepEqual(batch.events, [["ban-20", "BAN_USER_CLERK_SYNC"]]);
    assert.deepEqual(result, { checked: 21, repaired: 1, failed: 0, skipped: 20 });
  });

  it("charges failed and checkout-only attempts to take and skips old or inactive bans", async () => {
    const batch = repairBatch([
      { version: 0 }, { unbanned: true, retryClerk: true }, { retryClerk: true, fail: true },
      {}, { retryCheckout: true }, { retryClerk: true },
    ]);
    const result = await batch.run({ take: 2 });
    assert.deepEqual(batch.checked, ["ban-1", "ban-2", "ban-3", "ban-4"]);
    assert.deepEqual(batch.effects, [["clerk", "user-2"], ["checkout", "shop-user-4"]]);
    assert.deepEqual(batch.events, [
      ["ban-2", "BAN_USER_CLERK_SYNC_FAILED"], ["ban-4", "BAN_USER_CHECKOUT_SESSIONS_EXPIRED"],
    ]);
    assert.deepEqual(result, { checked: 4, repaired: 1, failed: 1, skipped: 2 });
  });

  it("never requests more than 100 recent bans even if every candidate is already synced", async () => {
    const batch = repairBatch([...Array(100).fill({}), { retryClerk: true }]);
    assert.deepEqual(await batch.run(), { checked: 100, repaired: 0, failed: 0, skipped: 100 });
    assert.deepEqual(batch.effects, []);
  });

  it("reports a partial run before starting another candidate near the cron timeout", async t => {
    t.mock.timers.enable({ apis: ["Date"] });
    const batch = repairBatch([{}, { retryClerk: true }], () => t.mock.timers.tick(45_000));
    assert.deepEqual(await batch.run(), { checked: 1, repaired: 0, failed: 0, skipped: 1, partialIssueCount: 1 });
    assert.deepEqual(batch.effects, []);
  });
});

describe("ban side-effect repair cron guardrails", () => {
  it("records modern BAN_USER audit rows with enough data for repair and guarded undo", () => {
    const ban = source("src/lib/ban.ts");
    const metadata = source("src/lib/banAuditMetadata.ts");
    const audit = source("src/lib/audit.ts");
    const staffAuthority = source("src/lib/userStaffAccess.ts");

    assert.match(ban, /const bannedAt = new Date\(\)/);
    assert.match(ban, /appliedBannedAt: bannedAt/);
    assert.match(ban, /banAuditLogId: banAuditLog\.id/);
    assert.match(ban, /originalActionId: clerkSync\.banAuditLogId/);
    assert.match(ban, /import \{ sanitizeEmailOutboxError \} from '\.\/emailOutboxSanitize'/);
    assert.match(ban, /error: sanitizeEmailOutboxError\(error\)/);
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

  it("adds a cron that retries missing or failed Clerk ban sync for modern ban logs", () => {
    const repair = source("src/lib/banSideEffectRepair.ts");
    const route = source("src/app/api/cron/ban-side-effects/route.ts");
    const vercel = source("vercel.json");

    assert.match(repair, /readBanAuditMetadata\(candidate\.metadata\)/);
    assert.match(repair, /metadata\.externalSyncVersion !== 1/);
    assert.match(repair, /adminAuditLogBanRepairCandidates/);
    assert.match(repair, /adminAuditLogBanRepairState/);
    assert.match(repair, /appendAdminAuditLogBanRepairEvent/);
    assert.match(repair, /const checkoutAlreadyExpired = repairState\.checkoutExpired/);
    assert.match(repair, /latestSyncAction === "BAN_USER_CLERK_SYNC"/);
    assert.match(repair, /expireOpenCheckoutSessionsForSeller\(\{/);
    assert.match(repair, /checkoutRepaired = true/);
    assert.match(repair, /banClerkUserAndRevokeSessions\(target\.clerkId\)/);
    assert.match(repair, /action: "BAN_USER_CLERK_SYNC_FAILED"/);
    assert.match(repair, /import \{ sanitizeEmailOutboxError \} from "@\/lib\/emailOutboxSanitize"/);
    assert.match(repair, /error: sanitizeEmailOutboxError\(error\)/);
    assert.doesNotMatch(repair, /error: error instanceof Error \? error\.message : String\(error\)/);
    assert.match(route, /verifyCronRequest\(request\)/);
    assert.match(route, /beginCronRun\("ban-side-effects", halfHourBucket\(\)\)/);
    assert.match(route, /processBanUserExternalSideEffectRepairBatch\(\{ take: 20 \}\)/);
    assert.match(vercel, /"path": "\/api\/cron\/ban-side-effects"/);
    assert.match(vercel, /"schedule": "20,50 \* \* \* \*"/);
  });
});
