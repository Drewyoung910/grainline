import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("admin server action guardrails", () => {
  it("blocks suspended or deleted staff accounts inside admin server actions", () => {
    for (const path of [
      "src/app/admin/actions.ts",
      "src/app/admin/blog/page.tsx",
      "src/app/admin/verification/page.tsx",
    ]) {
      const text = source(path);
      assert.match(
        text,
        /userClerkGate\(prisma,\s*userId\)/,
        `${path} must use the bounded current-user gate inside admin server actions`,
      );
      if (path === "src/app/admin/verification/page.tsx") {
        assert.match(text, /if \(me\.deletedAt\) redirect\("\/account\/deleted"\)/);
        assert.match(text, /if \(me\.banned\) redirect\("\/banned"\)/);
      } else {
        assert.match(
          text,
          /banned\s*\|\|\s*[^;\n]*deletedAt/,
          `${path} must block suspended or deleted staff accounts inside admin server actions`,
        );
      }
    }

    const broadcastActions = source("src/app/admin/broadcasts/page.tsx");
    assert.match(broadcastActions, /requireAdminPageAccess\(\)/);
    assert.doesNotMatch(broadcastActions, /\bprisma\.user\./);

    const supportActions = source("src/app/admin/support/actions.ts");
    assert.match(supportActions, /requireAdminPageAccess\(\)/);
    assert.doesNotMatch(supportActions, /\bprisma\.user\./);
  });

  it("blocks suspended or deleted staff accounts inside admin APIs", () => {
    for (const path of [
      "src/app/api/admin/listings/[id]/route.ts",
      "src/app/api/admin/listings/[id]/review/route.ts",
      "src/app/api/admin/users/[id]/ban/route.ts",
      "src/app/api/admin/audit/[id]/undo/route.ts",
      "src/app/api/admin/email/route.ts",
      "src/app/api/admin/reports/[id]/resolve/route.ts",
      "src/app/api/admin/reviews/[id]/route.ts",
      "src/app/api/admin/verify-pin/route.ts",
    ]) {
      const text = source(path);
      assert.match(
        text,
        /userClerkGate\(prisma,\s*(?:userId|clerkId)\)/,
        `${path} must use the bounded current-user gate before admin access`,
      );
      assert.match(
        text,
        /banned\s*\|\|\s*[^;\n]*deletedAt/,
        `${path} must block suspended or deleted staff accounts before admin access`,
      );
    }
  });

  it("keeps sensitive admin pages locally guarded before page data queries", () => {
    const helper = source("src/lib/adminPageAccess.ts");
    assert.match(helper, /auth\(\)/);
    assert.match(helper, /userClerkGate\(prisma,\s*userId\)/);
    assert.match(helper, /if \(user\.deletedAt\) redirect\("\/account\/deleted"\)/);
    assert.match(helper, /if \(user\.banned\) redirect\("\/banned"\)/);
    assert.match(helper, /user\.role !== "EMPLOYEE"\s*&&\s*user\.role !== "ADMIN"/);
    assert.match(helper, /verifyAdminPinCookieValue\(/);
    assert.match(helper, /cookieStore\.get\(ADMIN_PIN_COOKIE_NAME\)/);
    assert.match(helper, /sessionId/);

    for (const [path, queryNeedle] of [
      ["src/app/admin/orders/page.tsx", "readStaffOrderPage("],
      ["src/app/admin/orders/[id]/page.tsx", "readStaffOrderDetail("],
      ["src/app/admin/flagged/page.tsx", "readStaffOrderPage("],
      ["src/app/admin/cases/page.tsx", "getStaffCaseQueue"],
      ["src/app/admin/cases/[id]/page.tsx", "getVisibleCaseById"],
      ["src/app/admin/broadcasts/page.tsx", "prisma.sellerBroadcast.findMany"],
      ["src/app/admin/blog/page.tsx", "prisma.blogPost.findMany"],
      ["src/app/admin/verification/page.tsx", "makerVerificationStaffPendingPage("],
      ["src/app/admin/audit/page.tsx", "adminAuditLogStaffCount("],
      ["src/app/admin/metrics/page.tsx", "getCachedHomepageStats("],
      ["src/app/admin/users/page.tsx", "userStaffDirectoryCount("],
      ["src/app/admin/reviews/page.tsx", "prisma.review.count"],
      ["src/app/admin/review/page.tsx", "sellerProfileStaffListingReviewQueue("],
      ["src/app/admin/reports/page.tsx", "userReportStaffOpenPage("],
      ["src/app/admin/support/page.tsx", "readSupportRequestStaffState("],
    ]) {
      const text = source(path);
      const pageStart = text.indexOf("export default async function");
      const pageText = text.slice(pageStart);
      assert.match(text, /requireAdminPageAccess/, `${path} must import/call the admin page guard`);
      const accessCall = /\/admin\/(?:audit|metrics|users)\//.test(path)
        ? 'await requireAdminPageAccess("ADMIN")' : "await requireAdminPageAccess()";
      assert.ok(
        pageText.indexOf(accessCall) >= 0 &&
          pageText.indexOf(accessCall) < pageText.indexOf(queryNeedle),
        `${path} must guard admin page access before sensitive data queries`,
      );
      const challenge = pageText.indexOf("if (!staff) return <AdminPinGate />;");
      assert.ok(challenge > pageText.indexOf(accessCall) && challenge < pageText.indexOf(queryNeedle),
        `${path} must withhold data and retain the PIN challenge`);
    }

    const layout = source("src/app/admin/layout.tsx");
    assert.match(layout, /if \(user\.deletedAt\) redirect\("\/account\/deleted"\)/);
    assert.match(layout, /if \(user\.banned\) redirect\("\/banned"\)/);
    assert.ok(
      layout.indexOf('if (user.deletedAt) redirect("/account/deleted")') <
        layout.indexOf('if (user.banned) redirect("/banned")'),
      "the shared admin layout must preserve deleted-account precedence",
    );
  });

  it("rate-limits admin server actions before local admin DB lookups", () => {
    for (const path of [
      "src/app/admin/actions.ts",
      "src/app/admin/blog/page.tsx",
      "src/app/admin/verification/page.tsx",
    ]) {
      const text = source(path);
      assert.match(text, /adminActionRatelimit/, `${path} must use adminActionRatelimit`);
      assert.match(text, /safeRateLimit\(adminActionRatelimit, userId\)/, `${path} must rate-limit by Clerk userId before DB lookup`);
      assert.ok(
        text.indexOf("safeRateLimit(adminActionRatelimit, userId)") <
          text.indexOf("userClerkGate(prisma, userId)"),
        `${path} must rate-limit before local admin user lookup`,
      );
    }

    const broadcastActions = source("src/app/admin/broadcasts/page.tsx");
    assert.match(broadcastActions, /const \{ userId \} = await auth\(\)/);
    assert.match(broadcastActions, /safeRateLimit\(adminActionRatelimit, userId\)/);
    assert.ok(
      broadcastActions.indexOf("safeRateLimit(adminActionRatelimit, userId)") <
        broadcastActions.indexOf("requireAdminPageAccess()"),
      "broadcast delete must rate-limit before the shared admin DB and PIN boundary",
    );

    const supportActions = source("src/app/admin/support/actions.ts");
    assert.match(supportActions, /const \{ userId \} = await auth\(\)/);
    assert.match(supportActions, /safeRateLimit\(adminActionRatelimit, userId\)/);
    assert.ok(
      supportActions.indexOf("safeRateLimit(adminActionRatelimit, userId)") <
        supportActions.indexOf("requireAdminPageAccess()"),
      "support actions must rate-limit before the shared admin DB and PIN boundary",
    );
  });

  it("lets staff record an externally voided label before refund reconciliation", () => {
    const actions = source("src/app/admin/actions.ts");
    const panel = source("src/app/admin/orders/[id]/AdminOrderActions.tsx");
    const page = source("src/app/admin/orders/[id]/page.tsx");

    assert.match(actions, /export async function recordLabelVoided/);
    assert.match(actions, /const evidence = staffText\(formData, "evidence"\)/);
    assert.match(actions, /codePointLength\(evidence\) < 10/);
    assert.match(actions, /evidence\.length > LABEL_VOID_EVIDENCE_MAX_CHARS/);
    assert.match(actions, /staffClient\.\$transaction\(async \(tx\) =>/);
    assert.match(actions, /appendStaffOrderNote\([\s\S]*?admin\.id,[\s\S]*?orderId,[\s\S]*?evidence[\s\S]*?tx/);
    assert.match(actions, /recordStaffOrderLabelVoided\(admin\.id, orderId, tx\)/);
    assert.match(actions, /throw new LabelVoidTransitionError\(labelStatus\)/);
    assert.match(actions, /verifyAdminPinCookieValue/);
    const authority = source("docs/rls-drafts/order-staff-mutation-authority.sql");
    assert.match(authority, /"labelStatus" IS DISTINCT FROM 'PURCHASED'/);
    assert.match(authority, /"labelClawbackStatus" IN \('RETRY_PENDING', 'RETRYING'\)/);
    assert.match(authority, /"labelStatus" = 'VOIDED'/);
    assert.match(authority, /'RECORD_LABEL_VOIDED'/);
    assert.match(actions, /source: "admin_order_record_label_voided"/);
    assert.match(panel, /recordLabelVoided/);
    assert.match(panel, /Only use this after staff has voided or reconciled the carrier label outside Grainline/);
    assert.match(panel, /window\.confirm\("Confirm that the carrier label has already been voided or externally reconciled/);
    assert.match(panel, /name="evidence"[\s\S]*?minLength=\{10\}[\s\S]*?maxLength=\{1000\}[\s\S]*?required/);
    assert.match(panel, /labelStatus === "PURCHASED"/);
    assert.match(panel, /labelClawbackStatus !== "RETRY_PENDING"/);
    assert.match(page, /labelStatus=\{order\.labelStatus \?\? null\}/);
    assert.match(page, /labelClawbackStatus=\{order\.labelClawbackStatus \?\? null\}/);
  });

  it("surfaces first-party refund accounting evidence on admin order payment events", () => {
    const page = source("src/app/admin/orders/[id]/page.tsx");
    const authority = source("src/lib/orderPaymentEventReadAuthority.ts");
    const state = source("src/lib/orderPaymentEventReadState.ts");
    const migration = source(
      "prisma/migrations/20260829020000_prepare_order_payment_event_read_authority/migration.sql",
    );

    assert.match(page, /staffOrderPaymentTimeline\(staff\.id, order\.id\)/);
    assert.match(page, /const refundAccounting = event\.refundAccounting/);
    assert.doesNotMatch(page, /event\.metadata|refundAccountingFromMetadata/);
    assert.match(authority, /grainline_order_payment_staff_timeline/);
    assert.match(state, /orderPaymentStaffTimelineFromRows/);
    assert.match(migration, /metadata #>> '\{refundAccounting,transferReversalId\}'/);
    assert.match(page, /transferReversalId/);
    assert.match(page, /transferReversalAmountCents/);
    assert.match(page, /platformFundedRefundCents/);
    assert.match(page, /originalTransferAmountCents/);
    assert.match(page, />Refund accounting</);
    assert.match(page, /Transfer reversal:/);
    assert.match(page, /Seller recovery:/);
    assert.match(page, /Platform funded:/);
    assert.match(page, /Original seller transfer:/);
  });

  it("does not allow admin email to become an arbitrary external sender", () => {
    const route = source("src/app/api/admin/email/route.ts");
    const usersPage = source("src/app/admin/users/page.tsx");

    assert.match(
      route,
      /privateResponse\(\s*rateLimitResponse\(rl\.reset,\s*"Too many admin email attempts\."\),?\s*\)/,
    );
    assert.match(route, /Admin email can only be sent to an existing Grainline user/);
    assert.match(route, /userStaffEmailRecipient\(staffClient, \{\s*actorId: admin\.id,\s*email: normalizedInputEmail,/s);
    assert.match(route, /recipientUserId = recipient\.id/);
    assert.match(route, /userId: recipientUserId/);
    assert.match(usersPage, /No Grainline user exists for/);
    assert.match(usersPage, /support mailbox for external replies/);
    assert.doesNotMatch(usersPage, /<AdminEmailForm\s+defaultTo=\{emailParam\}/);
  });

  it("handles stale broadcast deletes without throwing and cleans queued side effects", () => {
    const broadcasts = source("src/app/admin/broadcasts/page.tsx");
    const emailServiceAccess = source("src/lib/emailServiceAccess.ts");

    assert.match(broadcasts, /tx\.sellerBroadcast\.findUnique/);
    assert.match(broadcasts, /tx\.sellerBroadcast\.deleteMany\(\{ where: \{ id \} \}\)/);
    assert.match(broadcasts, /if \(cancellation === "missing"\) return null/);
    assert.match(broadcasts, /if \(deleted\.count !== 1\) throw/);
    assert.doesNotMatch(broadcasts, /sellerBroadcast\.delete\(\{/);
    assert.match(broadcasts, /deleteSellerBroadcastNotificationServiceRows\(tx, broadcast\.id\)/);
    assert.doesNotMatch(broadcasts, /tx\.notification\.|sourceType: null|sourceId: null/);
    assert.match(broadcasts, /cancelSellerBroadcastEmails\(tx, id\)/);
    assert.doesNotMatch(broadcasts, /tx\.emailOutbox\./);
    assert.match(emailServiceAccess, /public\.grainline_email_outbox_cancel_seller_broadcast/);
  });
});
