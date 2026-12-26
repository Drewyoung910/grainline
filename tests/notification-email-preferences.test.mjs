import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const { emailPreferenceDefaultEnabled, isEmailNotificationEnabled } = await import("../src/lib/notificationEmailPreferences.ts");

function source(path) {
  return readFileSync(path, "utf8");
}

describe("notification email preferences", () => {
  it("keeps high-volume marketing-style email preferences default-off", () => {
    assert.equal(emailPreferenceDefaultEnabled("EMAIL_SELLER_BROADCAST"), false);
  });

  it("keeps transactional email preferences default-on for transient preference lookup failures", () => {
    assert.equal(emailPreferenceDefaultEnabled("EMAIL_NEW_ORDER"), true);
    assert.equal(emailPreferenceDefaultEnabled("EMAIL_CASE_MESSAGE"), true);
  });

  it("fails closed for unsupported email preference keys", () => {
    assert.equal(emailPreferenceDefaultEnabled("EMAIL_NEW_FOLLOWER"), false);
    assert.equal(isEmailNotificationEnabled({ EMAIL_NEW_FOLLOWER: true }, "EMAIL_NEW_FOLLOWER"), false);
    assert.equal(isEmailNotificationEnabled({ EMAIL_ORDER_SHIPPED: true }, "EMAIL_ORDER_SHIPPED"), false);
  });

  it("keeps transactional emails enabled and honors optional default-on preferences", () => {
    assert.equal(isEmailNotificationEnabled({ EMAIL_NEW_ORDER: false }, "EMAIL_NEW_ORDER"), true);
    assert.equal(isEmailNotificationEnabled({ EMAIL_NEW_ORDER: true }, "EMAIL_NEW_ORDER"), true);
    assert.equal(isEmailNotificationEnabled({ EMAIL_NEW_ORDER: "false" }, "EMAIL_NEW_ORDER"), true);
    assert.equal(isEmailNotificationEnabled(["EMAIL_NEW_ORDER"], "EMAIL_NEW_ORDER"), true);
    assert.equal(isEmailNotificationEnabled({ EMAIL_NEW_MESSAGE: false }, "EMAIL_NEW_MESSAGE"), false);
  });

  it("enables default-off emails only for explicit boolean true", () => {
    assert.equal(isEmailNotificationEnabled({ EMAIL_SELLER_BROADCAST: true }, "EMAIL_SELLER_BROADCAST"), true);
    assert.equal(isEmailNotificationEnabled({ EMAIL_SELLER_BROADCAST: false }, "EMAIL_SELLER_BROADCAST"), false);
    assert.equal(isEmailNotificationEnabled({ EMAIL_SELLER_BROADCAST: "true" }, "EMAIL_SELLER_BROADCAST"), false);
    assert.equal(isEmailNotificationEnabled({}, "EMAIL_SELLER_BROADCAST"), false);
  });

  it("shows seller email toggles only for currently gated seller email senders", () => {
    const sellerSettings = source("src/app/dashboard/seller/page.tsx");

    for (const key of [
      "EMAIL_NEW_ORDER",
      "EMAIL_CASE_OPENED",
      "EMAIL_REFUND_ISSUED",
      "EMAIL_PAYMENT_DISPUTE",
      "EMAIL_NEW_FOLLOWER",
      "EMAIL_LISTING_APPROVED",
      "EMAIL_LISTING_REJECTED",
      "EMAIL_LOW_STOCK",
      "EMAIL_ACCOUNT_WARNING",
      "EMAIL_LISTING_FLAGGED_BY_USER",
      "EMAIL_PAYOUT_FAILED",
    ]) {
      assert.doesNotMatch(sellerSettings, new RegExp(`type: "${key}"`));
    }

    for (const key of [
      "EMAIL_CUSTOM_ORDER",
      "EMAIL_NEW_REVIEW",
      "EMAIL_VERIFICATION_APPROVED",
      "EMAIL_VERIFICATION_REJECTED",
    ]) {
      assert.match(sellerSettings, new RegExp(`type: "${key}"`));
    }
  });

  it("names Guild warnings and reinstatements on their own in-app and email switches", async () => {
    const controls = new Map();
    const Page = loadWithStubs("src/app/dashboard/seller/page.tsx", {
      "@clerk/nextjs/server": { auth: () => ({ userId: "signed-in" }) },
      "@/lib/ensureSeller": { ensureSeller: () => ({ seller: { id: "shop", userId: "maker" } }) },
      "@/lib/ensureUser": { ensureUser: () => ({ id: "maker" }) },
      "@/lib/listingOwnerAccess": { listingOwnerCounts: async () => ({ draftCount: 0 }) },
      "@/lib/userRelationshipAccess": { userOwnerNotificationPreferences: () => ({
        EMAIL_VERIFICATION_REJECTED: false, VERIFICATION_APPROVED: false,
      }) },
      "@/lib/notificationPreferenceKeys": loadWithStubs("src/lib/notificationPreferenceKeys.ts"),
      "@/components/NotificationToggle": { NotificationToggle: ({ type, enabled, label }) => {
        controls.set(type, { enabled, label });
        return null;
      } },
    }).default;
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ section: "notifications" }) }));
    for (const prefix of ["", "EMAIL_"]) {
      const warnings = controls.get(prefix + "VERIFICATION_REJECTED");
      const approvals = controls.get(prefix + "VERIFICATION_APPROVED");
      assert.equal(warnings.enabled, prefix === "");
      assert.equal(approvals.enabled, prefix === "EMAIL_");
      assert.match(warnings.label, /warnings.*rejections.*revocations/i);
      assert.match(approvals.label, /approvals.*reinstatements/i);
      assert.equal(/email/i.test(warnings.label), prefix === "EMAIL_");
      assert.equal(/email/i.test(approvals.label), prefix === "EMAIL_");
    }
    assert.match(html, /Guild Master badge is at risk/);
    assert.match(html, /Guild Member badge is reinstated/);
  });

  it("honors new-message email preferences for text messages", () => {
    const messageThread = source("src/app/messages/[id]/page.tsx");
    const emailStart = messageThread.indexOf("const recipientUser = await userEmailDeliveryRecipient");
    const emailBlock = messageThread.slice(emailStart, messageThread.indexOf("return {", emailStart));

    assert.match(emailBlock, /userEmailDeliveryRecipient\(tx, \{[\s\S]*userId: recipientId,[\s\S]*preferenceKey: "EMAIL_NEW_MESSAGE"/);
    assert.match(emailBlock, /if \(recipientUser\)/);
    assert.match(emailBlock, /enqueueActorConversationMessageEmail/);
    assert.doesNotMatch(emailBlock, /messagePreview/);
    assert.doesNotMatch(emailBlock, /Sent an attachment/);
  });

  it("uses the refund preference for buyer refunds and the case preference for seller decisions", () => {
    const finalization = source(
      "src/lib/caseStaffResolutionFinalization.ts",
    );

    assert.match(
      finalization,
      /preferenceKey: refunding\s*\?\s*"EMAIL_REFUND_ISSUED"\s*:\s*"EMAIL_CASE_RESOLVED"/,
    );
    assert.match(
      finalization,
      /await enqueueEmailOutboxOnce\([\s\S]*preferenceKey: refunding/,
    );
    assert.equal(
      finalization.match(/preferenceKey: "EMAIL_CASE_RESOLVED"/g)?.length,
      2,
      "the seller recipient lookup and seller outbox row must both honor the case-resolution preference",
    );
  });

  it("exposes the shared custom-order email preference on buyer and seller settings", () => {
    const accountSettings = source("src/app/account/settings/page.tsx");
    const sellerSettings = source("src/app/dashboard/seller/page.tsx");
    const requestRoute = source("src/app/api/messages/custom-order-request/route.ts");
    const readyLink = source("src/lib/customOrderReadyLink.ts");

    assert.match(accountSettings, /type="EMAIL_CUSTOM_ORDER"/);
    assert.match(accountSettings, /label="Custom order updates"/);
    assert.match(sellerSettings, /type: "EMAIL_CUSTOM_ORDER", label: "Custom order updates"/);
    assert.match(requestRoute, /userEmailDeliveryRecipient\(prisma, \{[\s\S]*userId: sellerUserId,[\s\S]*preferenceKey: "EMAIL_CUSTOM_ORDER"/);
    assert.match(readyLink, /userEmailDeliveryRecipient\(prisma, \{[\s\S]*userId: source\.buyerUserId,[\s\S]*preferenceKey: "EMAIL_CUSTOM_ORDER"/);
  });

  it("honors verification email preferences before admin verification emails", () => {
    const adminVerification = source("src/app/admin/verification/page.tsx");
    const approvalPreference = 'preferenceKey: "EMAIL_VERIFICATION_APPROVED"';
    const rejectedPreference = 'preferenceKey: "EMAIL_VERIFICATION_REJECTED"';
    const firstApprovalPref = adminVerification.indexOf(approvalPreference);
    const firstApprovalSend = adminVerification.indexOf("await sendVerificationApproved");
    const firstRejectionPref = adminVerification.indexOf(rejectedPreference);
    const firstRejectionSend = adminVerification.indexOf("await sendVerificationRejected");
    const revokePref = adminVerification.indexOf(rejectedPreference, firstRejectionPref + 1);
    const revokeMemberSend = adminVerification.indexOf("await sendGuildMemberRevokedEmail");
    const secondApprovalPref = adminVerification.indexOf(approvalPreference, firstApprovalPref + 1);
    const secondRevokePref = adminVerification.indexOf(rejectedPreference, revokePref + 1);
    const revokeMasterSend = adminVerification.indexOf("await sendGuildMasterRevokedEmail");

    assert.ok(firstApprovalPref >= 0 && firstApprovalPref < firstApprovalSend);
    assert.ok(firstRejectionPref >= 0 && firstRejectionPref < firstRejectionSend);
    assert.ok(revokePref >= 0 && revokePref < revokeMemberSend);
    assert.ok(secondApprovalPref >= 0 && secondApprovalPref < adminVerification.lastIndexOf("await sendVerificationApproved"));
    assert.ok(secondRevokePref >= 0 && secondRevokePref < revokeMasterSend);
  });

  it("honors verification email preferences before cron Guild warning and revocation emails", () => {
    const guildMemberCheck = source("src/app/api/cron/guild-member-check/route.ts");
    const guildMetrics = source("src/app/api/cron/guild-metrics/route.ts");
    const rejectedPreference = 'preferenceKey: "EMAIL_VERIFICATION_REJECTED"';
    const memberPref = guildMemberCheck.indexOf(rejectedPreference);
    const memberSend = guildMemberCheck.indexOf("await sendGuildMemberRevokedEmail");
    const warningPref = guildMetrics.indexOf(rejectedPreference);
    const warningSend = guildMetrics.indexOf("await sendGuildMasterWarningEmail");
    const revokePref = guildMetrics.indexOf(rejectedPreference, warningPref + 1);
    const revokeSend = guildMetrics.indexOf("await sendGuildMasterRevokedEmail");

    assert.ok(memberPref >= 0 && memberPref < memberSend);
    assert.ok(warningPref >= 0 && warningPref < warningSend);
    assert.ok(revokePref >= 0 && revokePref < revokeSend);
  });
});
