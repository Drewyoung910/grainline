import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const path = "src/lib/ban.ts";

// The real unban flow with its ports stubbed. Nothing here exercises the database.
function fixture({
  clerkLookup = async () => true,
  targetBanned = true,
  staffAllowed = true,
  seller = { id: "seller", stripeAccountId: null, chargesEnabled: false, vacationMode: true },
  banMetadata = {},
  stripeFails = false,
  checkoutFailed = false,
  syncResult = { checked: 1, completed: 1, superseded: 0, failed: 0, idleAction: null },
} = {}) {
  const staff = { role: "staff" };
  const state = {
    transactions: 0,
    transitions: [],
    commissionRestores: [],
    audits: [],
    enqueues: [],
    syncRuns: [],
    ratingRefreshes: [],
    checkoutRepairs: [],
  };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const tx = {
    adminAuditLog: {
      create: async ({ data }) => {
        state.audits.push(data);
        return { id: "audit" };
      },
    },
  };
  const dependencies = {
    "@/lib/sellerRatingSummary": {
      refreshRatingSummariesForReviewer: async (id) => state.ratingRefreshes.push(id),
    },
    "./db": {
      prisma: {
        adminAuditLog: {
          findFirst: async () => ({ metadata: banMetadata }),
        },
      },
    },
    "./stripe": {
      stripe: {
        accounts: {
          retrieve: async () => {
            if (stripeFails) throw new Error("stripe down");
            return { charges_enabled: true, details_submitted: true, requirements: {} };
          },
        },
      },
    },
    "./banAuditMetadata": {
      buildBanAuditMetadata: () => ({}),
      readBanAuditMetadata: (value) => ({
        appliedBannedAt: null,
        externalSyncVersion: null,
        previousSellerProfile: null,
        previousCommissionRequests: [],
        flaggedOpenOrders: [],
        ...value,
      }),
    },
    "./clerkUserLifecycle": {
      banClerkUserAndRevokeSessions: async () => ({ revokedSessionCount: 0 }),
      clerkUserExists: clerkLookup,
      unbanClerkUser: async () => {},
    },
    "./orderBanReviewAuthority": {
      flagBannedSellerOpenOrders: async () => [],
      mintBanReviewCapability: async () => "review-capability",
      restoreBannedSellerOrderReviews: async () => [],
    },
    "./orderStaffReadDb": { getOrderStaffReadClient: () => staff },
    "./adminAuditLogAccess": {
      adminAuditLogStaffBanRows: async () => [{ id: "original", metadata: banMetadata }],
      appendAdminAuditLog: async (_client, input) => {
        state.audits.push(input);
        return { id: "audit" };
      },
      appendAdminAuditLogForActor: async input => { state.audits.push(input); return { id: "audit-sync" }; },
    },
    "./emailOutboxSanitize": { sanitizeEmailOutboxError: (error) => String(error) },
    "./audit": { sanitizeAdminAuditReason: (reason) => reason },
    "./banSideEffectRepair": {
      repairBanCheckoutSessions: async (input) => {
        state.checkoutRepairs.push(input);
        return { status: checkoutFailed ? "failed" : "repaired" };
      },
    },
    "./userClerkLifecycleSync": {
      enqueueBanRepairUserClerkLifecycleSync: async (input, client) => {
        assert.equal(client, staff);
        state.enqueues.push({ kind: "repair", input });
        return 1n;
      },
      enqueueUnbanConvergence: async (client, input) => {
        assert.equal(client, tx);
        state.enqueues.push({ kind: "convergence", input });
        return 1n;
      },
      enqueueUserClerkLifecycleSync: async (client, input) => {
        state.enqueues.push({ client, input });
        return 1n;
      },
      processUserClerkLifecycleSyncBatch: async (input) => {
        assert.equal(input.expectedGeneration, 1n);
        state.syncRuns.push(input);
        return syncResult;
      },
    },
    "./commissionRequestAccess": {
      closeCommissionRequestsForStaffBan: async () => [],
      mintCommissionBanRestoreCapability: async () => "commission-capability",
      restoreCommissionRequestsForStaffBan: async (...args) => {
        state.commissionRestores.push(args);
        return 1;
      },
    },
    "./dbUserContext": {
      withDbUserContext: async (_id, callback) => {
        state.transactions += 1;
        return callback(tx);
      },
    },
    "./userStaffAccess": {
      mintUserStaffCapability: async () => "capability",
      userStaffBanApply: async () => ({}),
      userStaffBanTarget: async () => !staffAllowed ? null : ({
        id: "user", role: "USER", banned: targetBanned, bannedAt: new Date(1), deletedAt: null, clerkId: "clerk",
      }),
      userStaffUnbanApply: async () => ({ clerkId: "clerk", banned: true, bannedAt: new Date(1), banReason: "r", bannedBy: "a" }),
    },
    "./sellerStaffPrivateAccess": {
      sellerStaffOrderabilityState: async () => seller,
      transitionSellerStaffOrderability: async (_tx, input) => {
        state.transitions.push(input);
        return null;
      },
    },
    "./accountStateCache": { invalidateAccountStateCache: async () => {} },
    "./searchCache": { revalidatePublicSellerVisibilityCaches: () => {} },
    "@sentry/nextjs": { captureException: () => {} },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Date, console, Error, Boolean, Set, Map, Promise,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  return {
    state,
    exports,
    unban: () => exports.unbanUser({ userId: "user", adminId: "admin", reason: "reason" }),
  };
}

test("an account deleted in Clerk and waiting for cleanup cannot be unbanned", async () => {
  const subject = fixture({ clerkLookup: async () => false });
  await assert.rejects(subject.unban(), (error) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /deleted/);
    return true;
  });
  assert.equal(subject.state.transactions, 0);
});

test("an already-unbanned account with no Clerk identity does not enqueue an endless repair", async () => {
  const subject = fixture({
    targetBanned: false,
    clerkLookup: async () => false,
  });
  await assert.rejects(subject.unban(), (error) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /deleted/);
    return true;
  });
  assert.equal(subject.state.transactions, 0);
  assert.equal(subject.state.enqueues.length, 0);
  assert.equal(subject.state.syncRuns.length, 0);
});

test("a Clerk outage stops the unban before anything local changes", async () => {
  const subject = fixture({
    clerkLookup: async () => {
      throw new Error("clerk down");
    },
  });
  await assert.rejects(subject.unban(), (error) => error.status === 503);
  assert.equal(subject.state.transactions, 0);
});

test("a maker with no Stripe account does not stay stuck on vacation after an unban", async () => {
  const subject = fixture({
    banMetadata: {
      previousSellerProfile: { id: "seller", chargesEnabled: false, vacationMode: false },
    },
  });
  await subject.unban();
  assert.equal(subject.state.transitions[0].next.chargesEnabled, false);
  assert.equal(subject.state.transitions[0].next.vacationMode, false);
  assert.equal(subject.state.enqueues.length, 1);
  assert.equal(subject.state.enqueues[0].input.actorId, "admin");
  assert.equal(subject.state.enqueues[0].input.targetId, "user");
  assert.equal(subject.state.enqueues[0].input.sourceAuditLogId, "audit");
  assert.equal(subject.state.enqueues[0].input.desiredBanned, false);
  assert.equal(subject.state.syncRuns.length, 1);
  assert.equal(subject.state.syncRuns[0].take, 1);
  assert.equal(subject.state.syncRuns[0].targetUserId, "user");
});

test("a failed immediate Clerk sync remains queued and is reported to staff", async () => {
  const subject = fixture({
    syncResult: { checked: 1, completed: 0, superseded: 0, failed: 1, idleAction: null },
  });

  await assert.rejects(subject.unban(), (error) => {
    assert.equal(error.status, 503);
    assert.match(error.message, /queued for retry/);
    return true;
  });
  assert.equal(subject.state.transactions, 1);
  assert.equal(subject.state.enqueues.length, 1);
  assert.equal(subject.state.syncRuns.length, 1);
});

test("uncertain, busy and missing Clerk work never promises automatic retry", async () => {
  for (const [idleAction, failed] of [["unavailable", 1], ["unavailable", 0], ["missing", 0]]) {
    const subject = fixture({
      syncResult: { checked: failed, completed: 0, superseded: 0, failed, idleAction },
    });
    await assert.rejects(subject.unban(), (error) => {
      assert.equal(error.status, 503);
      assert.match(error.message, /unbanned locally/);
      assert.doesNotMatch(error.message, /queued for retry/);
      assert.match(error.message, /confirm|review/i);
      return true;
    });
    assert.deepEqual(subject.state.ratingRefreshes, ["user"]);
  }
});

test("a concurrently completed Clerk sync counts as converged", async () => {
  const subject = fixture({
    syncResult: { checked: 0, completed: 0, superseded: 0, failed: 0, idleAction: "done" },
  });

  await subject.unban();
  assert.equal(subject.state.enqueues.length, 1);
});

test("a maker who chose vacation before the ban stays on vacation", async () => {
  const subject = fixture({
    banMetadata: {
      previousSellerProfile: { id: "seller", chargesEnabled: false, vacationMode: true },
    },
  });
  await subject.unban();
  assert.equal(subject.state.transitions[0].next.vacationMode, true);
});

test("a manual unban reopens the commission requests the ban closed", async () => {
  const subject = fixture({
    banMetadata: {
      previousCommissionRequests: [{ id: "commission", status: "OPEN" }],
    },
  });
  await subject.unban();
  assert.equal(subject.state.commissionRestores.length, 1);
  const [, capabilityId, targetUserId, previousRequests] = subject.state.commissionRestores[0];
  assert.equal(capabilityId, "commission-capability");
  assert.equal(targetUserId, "user");
  assert.deepEqual(previousRequests, [{ id: "commission", status: "OPEN" }]);
});

test("an already unbanned user requests convergence without a second state change", async () => {
  const subject = fixture({ targetBanned: false });
  await subject.unban();
  assert.equal(subject.state.audits.length, 0);
  assert.equal(subject.state.enqueues.length, 1);
  const [job] = subject.state.enqueues;
  assert.equal(job.kind, "convergence");
  assert.deepEqual({ ...job.input }, { actorId: "admin", targetId: "user" });
  assert.equal(subject.state.syncRuns.length, 1);
});

test("the original or another staff member can repair only the current ban", async () => {
  for (const adminId of ["admin", "second-admin"]) {
    const subject = fixture({ banMetadata: { externalSyncVersion: 1, appliedBannedAt: new Date(1).toISOString() } });
    await subject.exports.banUser({ userId: "user", adminId, reason: "retry" });
    const [job] = subject.state.enqueues;
    assert.equal(job.kind, "repair");
    assert.deepEqual({ ...job.input }, { targetId: "user", sourceAuditLogId: "original" });
    assert.equal(subject.state.audits.length, 1);
    assert.equal(subject.state.audits[0].action, "BAN_USER_CLERK_SYNC");
    assert.equal(subject.state.audits[0].adminId, adminId);
    assert.equal(subject.state.audits[0].metadata.originalActionId, "original");
  }
});

test("staff retry runs the matching checkout repair even when the provider is already synced", async () => {
  for (const checkoutFailed of [true, false]) {
    const subject = fixture({
      checkoutFailed,
      banMetadata: { externalSyncVersion: 1, appliedBannedAt: new Date(1).toISOString() },
      syncResult: { checked: 0, completed: 0, superseded: 0, failed: 0, idleAction: "done" },
    });
    const attempt = subject.exports.banUser({ userId: "user", adminId: "second-admin", reason: "retry" });
    if (checkoutFailed) await assert.rejects(attempt, (error) => error.status === 503 && /checkout/.test(error.message));
    else await attempt;
    assert.deepEqual(subject.state.checkoutRepairs.map(x => ({ ...x })), [{ originalActionId: "original", targetId: "user" }]);
    assert.equal(subject.state.transactions, 0);
  }
});

test("denied staff and stale ban evidence cannot start a repair", async () => {
  for (const staffAllowed of [true, false]) {
    const subject = fixture({ staffAllowed, banMetadata: {
      externalSyncVersion: 1, appliedBannedAt: new Date(staffAllowed ? 2 : 1).toISOString(),
    } });
    await assert.rejects(subject.exports.banUser({ userId: "user", adminId: "admin", reason: "retry" }));
    assert.equal(subject.state.enqueues.length, 0);
    assert.equal(subject.state.syncRuns.length, 0);
  }
});

test("a superseded retry does not attribute the newer change to the old ban", async () => {
  const subject = fixture({
    banMetadata: { externalSyncVersion: 1, appliedBannedAt: new Date(1).toISOString() },
    syncResult: { checked: 1, completed: 0, superseded: 1, failed: 0, idleAction: null },
  });
  await assert.rejects(
    subject.exports.banUser({ userId: "user", adminId: "second-admin", reason: "retry" }),
    (error) => error.status === 409 && /newer account action/.test(error.message),
  );
  assert.equal(subject.state.audits.length, 0);
  assert.equal(subject.state.checkoutRepairs.length, 0);
});
