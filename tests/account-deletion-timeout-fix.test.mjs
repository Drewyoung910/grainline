import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("account deletion timeout and terminal UX guardrails", () => {
  it("keeps large account deletion transactions on an explicit timeout budget", () => {
    const accountDeletion = source("src/lib/accountDeletion.ts");

    assert.match(accountDeletion, /withDbUserContext\(userId, async \(tx\) =>/);
    assert.match(
      accountDeletion,
      /timeout: 30000,\s*maxWait: 10000,\s*transactionRetry: true,\s*attempts: 3,/s,
    );
    assert.match(accountDeletion, /source: "account_delete_partial"/);
    assert.match(accountDeletion, /throw error/);
  });

  it("makes audit-redaction plans durable before the deletion transaction commits", () => {
    const accountDeletion = source("src/lib/accountDeletion.ts");
    const transactionStart = accountDeletion.indexOf("const result = await withDbUserContext");
    const transactionEnd = accountDeletion.indexOf(
      "  }).catch((error) => {",
      transactionStart,
    );
    assert.notEqual(transactionStart, -1);
    assert.notEqual(transactionEnd, -1);

    const transactionBody = accountDeletion.slice(transactionStart, transactionEnd);
    const writeFence = transactionBody.indexOf(
      "await acquireAdminAuditLogAccountDeletionWriteFence(",
    );
    const snapshot = transactionBody.indexOf("await getUserAccountDeletionSnapshot(");
    assert.ok(writeFence >= 0 && writeFence < snapshot);
    assert.match(transactionBody, /collectAdminAuditLogRedactionUpdates\(\{\s*db: tx,/s);
    assert.match(transactionBody, /enqueueAccountDeletionAuditRedactionSideEffects\(\s*tx,/s);
    const enqueue = transactionBody.indexOf("await enqueueAccountDeletionAuditRedactionSideEffects(");
    const finalize = transactionBody.indexOf("await finalizeUserAccountDeletion(");
    assert.ok(enqueue > -1 && finalize > -1 && enqueue < finalize);
    assert.ok(
      transactionEnd < accountDeletion.indexOf(
        "await markAccountDeletionLocalAnonymizeDone(",
        transactionEnd,
      ),
      "the durable redaction plan must commit before local anonymization is completed",
    );
    assert.doesNotMatch(
      accountDeletion.slice(transactionEnd),
      /collectAdminAuditLogRedactionUpdates\(\{/,
    );
    assert.match(accountDeletion, /source: "account_delete_audit_redaction"/);
    assert.match(accountDeletion, /source: "account_delete_media_cleanup"/);
  });

  it("keeps Prisma work sequential in account-deletion transaction helpers", () => {
    const accountDeletion = source("src/lib/accountDeletion.ts");
    const sellerFanoutStart = accountDeletion.indexOf("async function cleanupDeletedSellerFanoutRows");
    const sellerFanoutEnd = accountDeletion.indexOf(
      "async function archiveBlogPostsForDeletedAccount",
      sellerFanoutStart,
    );
    const mediaCollectionStart = accountDeletion.indexOf("async function collectAccountDeletionMediaKeys");
    const mediaCollectionEnd = accountDeletion.indexOf("function revalidateDeletedAccountSearchCaches", mediaCollectionStart);

    assert.notEqual(sellerFanoutStart, -1);
    assert.notEqual(sellerFanoutEnd, -1);
    assert.notEqual(mediaCollectionStart, -1);
    assert.notEqual(mediaCollectionEnd, -1);

    const sellerFanout = accountDeletion.slice(sellerFanoutStart, sellerFanoutEnd);
    const mediaCollection = accountDeletion.slice(mediaCollectionStart, mediaCollectionEnd);
    assert.doesNotMatch(sellerFanout, /Promise\.all\s*\(/);
    assert.doesNotMatch(mediaCollection, /Promise\.all\s*\(/);
    assert.match(
      sellerFanout,
      /await redactDeletedSellerEmailOutbox\(tx, sellerProfileId\)/,
    );
    assert.doesNotMatch(
      sellerFanout,
      /tx\.(?:sellerBroadcast|listing|notification)\.|deleteNotification(?:Source|Link)Rows/,
    );
    assert.match(
      mediaCollection,
      /await sellerAccountDeletionPublicMediaUrls\(db, \{[\s\S]*await db\.reviewPhoto\.findMany[\s\S]*await ownerCommissionReferenceImageUrls\(db\)[\s\S]*await listActorSentMessageBodiesForDeletion\(userId, db\)[\s\S]*await db\.blogPost\.findMany[\s\S]*await accountDirectUploadPublicUrls\(\{\s*client: db,\s*userId,\s*\}\)/,
    );
    assert.doesNotMatch(mediaCollection, /db\.commissionRequest\./);
    assert.doesNotMatch(mediaCollection, /db\.directUpload\./);
  });

  it("defensively disables seller orderability inside the deletion transaction", () => {
    const accountDeletion = source("src/lib/accountDeletion.ts");
    const sellerPrivateAccess = source("src/lib/sellerAccountDeletionPrivateAccess.ts");

    assert.match(
      accountDeletion,
      /if \(stripeRejectSucceeded\) \{\s*await pauseSellerForAccountDeletion\(tx, \{\s*userId: user\.id,\s*sideEffectId: localAnonymizeSideEffectId,\s*claimGeneration: localClaimGeneration,\s*claimToken: localClaimToken,\s*\}\)/s,
    );
    assert.match(sellerPrivateAccess, /grainline_seller_account_deletion_pause/);
    assert.match(sellerPrivateAccess, /\$queryRaw/);
    assert.doesNotMatch(sellerPrivateAccess, /client\.sellerProfile\./);
  });

  it("marks sellers non-orderable after Stripe reject before the large transaction", () => {
    const accountDeletion = source("src/lib/accountDeletion.ts");
    const sellerPrivateAccess = source("src/lib/sellerAccountDeletionPrivateAccess.ts");
    const stripeReject = accountDeletion.indexOf("const stripeRejectSucceeded =");
    const preTransactionDisable = accountDeletion.indexOf("await disableSellerOrderabilityAfterStripeReject");
    const transactionStart = accountDeletion.indexOf("const result = await withDbUserContext");

    assert.notEqual(stripeReject, -1);
    assert.notEqual(preTransactionDisable, -1);
    assert.notEqual(transactionStart, -1);
    assert.ok(stripeReject < preTransactionDisable);
    assert.ok(preTransactionDisable < transactionStart);
    assert.match(accountDeletion, /async function disableSellerOrderabilityAfterStripeReject/);
    assert.match(
      accountDeletion,
      /pauseSellerForAccountDeletion\(prisma, \{\s*userId: input\.userId,\s*stripeAccountId: input\.stripeAccountId,\s*sideEffectId: input\.sideEffectId,\s*claimGeneration: input\.claimGeneration,\s*claimToken: input\.claimToken,\s*\}\)/s,
    );
    assert.match(
      sellerPrivateAccess,
      /\$\{input\.stripeAccountId \?\? null\}::text/,
    );
    assert.match(sellerPrivateAccess, /Account deletion seller provider identity changed/);
    assert.match(accountDeletion, /sideEffectId: localAnonymizeSideEffectId/);
    assert.match(accountDeletion, /claimGeneration: localClaimGeneration/);
    assert.match(accountDeletion, /claimToken: localClaimToken/);
    assert.match(accountDeletion, /source: "account_delete_stripe_reject_local_disable"/);
  });

  it("expires, restores, and scrubs account checkout stock reservations during deletion", () => {
    const accountDeletion = source("src/lib/accountDeletion.ts");
    const authority = source("docs/rls-drafts/checkout-stock-reservation-authority.sql")
      .replace(/\s+/g, " ");
    const cleanupStart = accountDeletion.indexOf("async function cleanupAccountCheckoutStockReservationsForDeletion");
    const scrubStart = accountDeletion.indexOf("async function scrubCheckoutStockReservationsForDeletedAccount");
    const anonymizeStart = accountDeletion.indexOf("export async function anonymizeUserAccount");
    const transactionStart = accountDeletion.indexOf("const result = await withDbUserContext");

    assert.notEqual(cleanupStart, -1);
    assert.notEqual(scrubStart, -1);
    assert.notEqual(anonymizeStart, -1);
    assert.notEqual(transactionStart, -1);
    assert.ok(cleanupStart < anonymizeStart);
    assert.ok(scrubStart < anonymizeStart);
    assert.ok(
      accountDeletion.indexOf("cleanupAccountCheckoutStockReservationsForDeletion({", anonymizeStart) <
        transactionStart,
      "best-effort Stripe/session cleanup should run before the large anonymization transaction",
    );
    assert.ok(
      accountDeletion.indexOf("scrubCheckoutStockReservationsForDeletedAccount(tx", transactionStart) >
        transactionStart,
      "reservation identifier scrubbing should run inside the local anonymization transaction",
    );
    assert.match(accountDeletion, /ACCOUNT_DELETION_CHECKOUT_RESERVATION_CLEANUP_BATCH_SIZE = 50/);
    assert.match(accountDeletion, /claimAccountCheckoutStockReservations\(\s*prisma,\s*input\.userId,\s*ACCOUNT_DELETION_CHECKOUT_RESERVATION_CLEANUP_BATCH_SIZE/);
    assert.match(accountDeletion, /repairClaimedCheckoutStockReservations\(reservations, "account"\)/);
    const repair = source("src/lib/checkoutStockRestore.ts");
    assert.match(repair, /stripe\.checkout\.sessions\.retrieve\(id, \{\}, read\)/);
    assert.match(repair, /matchesReservedSession\(session, id, claim\.reservationId\)/);
    assert.match(repair, /checkoutStockReservationRepairAction\(session\)/);
    assert.match(repair, /stripe\.checkout\.sessions\.expire\(id, \{\}, expiry\)/);
    assert.match(repair, /sameCheckoutIdentity\(session, reply\)/);
    assert.match(repair, /finalizeCheckoutStockReservationRepair\(\{/);
    assert.match(repair, /repairGeneration: claim\.repairGeneration/);
    assert.match(repair, /unbound: "NO_SESSION_RESTORE"/);
    assert.match(repair, /paid: "PAID_OR_COMPLETE"/);
    assert.match(repair, /completed_unpaid: "UNRECOGNIZED"/);
    assert.match(repair, /expired_now: "SESSION_EXPIRED_RESTORE"/);
    assert.match(accountDeletion, /source: "account_delete_checkout_reservation_cleanup"/);
    assert.match(accountDeletion, /scrubCheckoutStockReservationsForAccount\(tx, userId\)/);
    assert.doesNotMatch(accountDeletion, /(?:prisma|tx)\.checkoutStockReservation\./);
    assert.match(authority, /safe_limit := LEAST\(p_limit, 50\)/);
    assert.match(authority, /Active checkout reservations must be repaired before account scrub/);
    assert.match(authority, /"checkoutLockKey" = 'deleted:' \|\| reservation\.id/);
    assert.match(authority, /"payloadHash" = 'deleted'/);
    assert.match(authority, /"buyerId" = NULL/);
    assert.match(authority, /"sellerId" = NULL/);
  });

  it("writes a user-requested account deletion audit row before anonymization", () => {
    const accountDeletion = source("src/lib/accountDeletion.ts");
    const auditCreate = accountDeletion.indexOf('action: "USER_ACCOUNT_DELETE"');
    const userRedaction = accountDeletion.indexOf("deletedEmail");
    const transactionStart = accountDeletion.indexOf("const result = await withDbUserContext");
    const transactionEnd = accountDeletion.indexOf(
      "  }).catch((error) => {",
      transactionStart,
    );

    assert.notEqual(auditCreate, -1);
    assert.ok(auditCreate > transactionStart && auditCreate < transactionEnd);
    assert.ok(auditCreate > userRedaction, "audit row should be built after deletion metadata is computed");
    assert.match(accountDeletion, /adminId: user\.id/);
    assert.match(accountDeletion, /targetType: "USER"/);
    assert.match(accountDeletion, /targetId: user\.id/);
    assert.match(accountDeletion, /reason: "User requested account deletion"/);
    assert.match(accountDeletion, /await appendAdminAuditLog\(tx, \{/);
    assert.match(accountDeletion, /hadStripeAccount: Boolean\(stripeAccountId\)/);
    assert.match(accountDeletion, /stripeRejectSucceeded/);
  });

  it("serializes account deletion anonymization before Stripe side effects", () => {
    const accountDeletion = source("src/lib/accountDeletion.ts");
    const route = source("src/app/api/account/delete/route.ts");

    assert.match(accountDeletion, /function accountDeletionLockKey\(userId: string\)/);
    assert.match(accountDeletion, /return `account-delete:\$\{userId\}`/);
    assert.match(accountDeletion, /export async function acquireAccountDeletionLock/);
    assert.match(accountDeletion, /const ownerToken = randomUUID\(\)/);
    assert.match(accountDeletion, /redis\.set\(key, ownerToken, \{\s*nx: true,\s*ex: ACCOUNT_DELETION_LOCK_TTL_SECONDS/s);
    assert.match(accountDeletion, /redis\.call\("GET", KEYS\[1\]\) == ARGV\[1\]/);
    assert.match(accountDeletion, /redis\.call\("DEL", KEYS\[1\]\)/);
    assert.match(
      accountDeletion,
      /releaseAccountDeletionLockScript\.eval\(\[lock\.key\], \[lock\.ownerToken\]\)/,
    );
    assert.doesNotMatch(accountDeletion, /redis\.del\(lock\.key\)/);
    const anonymizeStart = accountDeletion.indexOf("export async function anonymizeUserAccount");
    assert.ok(
      accountDeletion.indexOf("await acquireAccountDeletionLock(userId)", anonymizeStart) <
        accountDeletion.indexOf("runAccountDeletionStripeRejectSideEffect", anonymizeStart),
      "account deletion lock must be acquired before Stripe account rejection",
    );
    assert.match(accountDeletion, /source: "account_delete_lock_release"/);
    assert.match(route, /const deletionLock = await acquireAccountDeletionLock\(me\.id\)/);
    assert.ok(
      route.indexOf("const deletionLock = await acquireAccountDeletionLock(me.id)") <
        route.indexOf("users.deleteUser(clerkId)"),
      "account deletion route must acquire the lock before deleting the Clerk user",
    );
    assert.match(route, /releaseAccountDeletionLock\(deletionLock\)/);
    assert.match(
      route,
      /enqueueAccountDeletionLocalAnonymizeSideEffect\(\s*getAccountDeletionSideEffectClient\(\),\s*me\.id/s,
    );
    assert.ok(
      route.indexOf("users.deleteUser(clerkId)") <
        route.indexOf("enqueueAccountDeletionLocalAnonymizeSideEffect("),
      "account deletion route must not enqueue local anonymization until Clerk deletion succeeds",
    );
    assert.match(route, /anonymizeUserAccount\(me\.id, \{\s*lock: deletionLock,\s*sideEffectId,/s);
    assert.match(route, /"inProgress" in anonymized && anonymized\.inProgress/);
    assert.match(route, /status: HTTP_STATUS\.CONFLICT/);
  });

  it("locks the deleting User before message redaction so sends cannot race the scan", () => {
    const accountDeletion = source("src/lib/accountDeletion.ts");
    const authority = source(
      "prisma/migrations/20261006020000_prepare_user_account_deletion_authorities/migration.sql",
    );
    const transactionStart = accountDeletion.indexOf("const result = await withDbUserContext");
    const userLock = accountDeletion.indexOf("getUserAccountDeletionSnapshot(", transactionStart);
    const messageRedaction = accountDeletion.indexOf(
      "await redactActorMessagesForAccountDeletion({",
      transactionStart,
    );
    const finalUserUpdate = accountDeletion.indexOf("await finalizeUserAccountDeletion", transactionStart);

    assert.ok(userLock > transactionStart, "deletion must lock the local User inside its DB transaction");
    assert.match(authority, /FROM public\."User" AS account_user[\s\S]*WHERE account_user\.id = discovered_user_id[\s\S]*FOR UPDATE/);
    assert.ok(userLock < messageRedaction, "the User lock must precede all message redaction scans");
    assert.ok(userLock < finalUserUpdate, "the lifecycle lock must not be deferred to the final User update");
    assert.ok(messageRedaction < finalUserUpdate, "message redaction must finish before the User is anonymized");
  });

  it("keeps account deletion behind same-origin, fresh-session, and server confirmation checks", () => {
    const route = source("src/app/api/account/delete/route.ts");
    const button = source("src/components/AccountDeletionButton.tsx");

    assert.match(route, /import \{ auth, clerkClient, reverificationErrorResponse \} from "@clerk\/nextjs\/server"/);
    assert.match(route, /getExplicitCrossOriginPostRejection\(req\)/);
    assert.match(route, /hasFreshAccountDeletionSession\(session\.factorVerificationAge\)/);
    assert.match(route, /reverificationErrorResponse\(ACCOUNT_DELETION_REVERIFICATION\)/);
    assert.match(route, /confirmText: z\.literal\("DELETE"\)/);
    assert.match(route, /readBoundedJson\(req, ACCOUNT_DELETION_BODY_MAX_BYTES\)/);

    const guardIndex = route.indexOf("getExplicitCrossOriginPostRejection(req)");
    const authIndex = route.indexOf("await auth()");
    const viewerIndex = route.indexOf("req.headers.get(ACCOUNT_DATA_VIEWER_HEADER)");
    const freshnessIndex = route.indexOf("hasFreshAccountDeletionSession(session.factorVerificationAge)");
    const bodyIndex = route.indexOf("readBoundedJson(req, ACCOUNT_DELETION_BODY_MAX_BYTES)");
    const rateIndex = route.indexOf("safeRateLimit(accountDeletionRatelimit");
    const blockersIndex = route.indexOf("getAccountDeletionBlockers(me.id)");
    const lockIndex = route.indexOf("acquireAccountDeletionLock(me.id)");
    const clerkIndex = route.indexOf("users.deleteUser(clerkId)");

    assert.ok(guardIndex >= 0);
    assert.ok(authIndex > guardIndex);
    assert.ok(viewerIndex > authIndex);
    assert.ok(freshnessIndex > viewerIndex);
    assert.ok(bodyIndex > freshnessIndex);
    assert.ok(rateIndex > bodyIndex);
    assert.ok(blockersIndex > rateIndex);
    assert.ok(lockIndex > blockersIndex);
    assert.ok(clerkIndex > lockIndex);

    assert.match(button, /useReverification\(requestAccountDeletion\)/);
    assert.match(button, /credentials: "same-origin"/);
    assert.match(button, /\[ACCOUNT_DATA_VIEWER_HEADER\]: viewerId/);
    assert.match(button, /"Content-Type": "application\/json"/);
    assert.match(button, /body: JSON\.stringify\(\{ confirmText \}\)/);
    assert.match(button, /isReverificationCancelledError\(error\)/);
  });

  it("treats post-Clerk anonymization failures as terminal for the client", () => {
    const route = source("src/app/api/account/delete/route.ts");
    const button = source("src/components/AccountDeletionButton.tsx");
    const deletedPage = source("src/app/account/deleted/page.tsx");
    const middleware = source("src/middleware.ts");

    assert.match(route, /clerkSessionDeleted: true/);
    assert.match(button, /data\.clerkSessionDeleted/);
    assert.match(button, /clearSignedOutLocalAccountState\(\)/);
    assert.match(button, /finishDeletedAccount\("\/account\/deleted\?status=support"\)/);
    assert.match(button, /finishDeletedAccount\("\/account\/deleted"\)/);
    assert.match(button, /catch \{[\s\S]*?window\.location\.assign\(redirectUrl\)/);
    assert.match(deletedPage, /robots: \{ index: false, follow: false \}/);
    assert.match(deletedPage, /const supportNeeded = \(await searchParams\)\.status === "support"/);
    assert.match(deletedPage, /Your account has been deleted/);
    assert.match(deletedPage, /Your account deletion needs support/);
    assert.match(deletedPage, /couldn't finish anonymizing your Grainline data/);
    assert.match(middleware, /"\/account\/deleted"/);
  });

  it("documents the deletion contract and fixes the account settings link label", () => {
    assert.match(source("src/lib/workspaceNav.ts"), /href: "\/account\/settings", label: "Account settings"/);
    assert.doesNotMatch(source("src/app/account/page.tsx"), /Notification preferences →/);

    const claude = source("CLAUDE.md");
    assert.match(claude, /Account deletion transaction behavior/);
    assert.match(claude, /timeout: 30000/);
    assert.match(claude, /Do not re-merge audit-log scans or R2 object deletion into the transaction/);

    assert.match(source("docs/runbook.md"), /public support\/legal request handling/);
  });
});
