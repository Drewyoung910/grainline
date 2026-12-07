import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { adminAuditLogPreparationMigrationPath } from "./helpers/admin-audit-log-preparation-migration-path.mjs";
import { supportRequestPreparationMigrationPath } from "./helpers/support-request-preparation-migration-path.mjs";

const { isAlwaysOnEmailPreferenceKey } = await import(
  "../src/lib/emailPreferencePolicy.ts"
);

function source(path) {
  return readFileSync(path, "utf8");
}

describe("admin query and email guardrails", () => {
  it("bounds admin pagination before Prisma skip math", () => {
    for (const path of [
      "src/app/admin/users/page.tsx",
      "src/app/admin/audit/page.tsx",
      "src/app/admin/broadcasts/page.tsx",
      "src/app/admin/reviews/page.tsx",
      "src/app/admin/support/page.tsx",
    ]) {
      const text = source(path);

      assert.match(text, /parseBoundedPositiveIntParam/);
      assert.match(text, /parseBoundedPositiveIntParam\([^,]+, 1, 1000\)/);
      assert.match(text, /const requestedPage = parseBoundedPositiveIntParam/);
      assert.match(text, /const totalPages = Math\.max\(1, Math\.ceil\(/);
      assert.match(text, /const page = Math\.min\(requestedPage, totalPages\)/);
      assert.doesNotMatch(text, /Math\.max\(1,\s*parseInt\(/);
      assert.doesNotMatch(text, /skip: \(requestedPage - 1\)/);
    }
  });

  it("keeps admin list ordering deterministic on equal timestamps", () => {
    const users = source("src/app/admin/users/page.tsx");
    const audit = source("src/app/admin/audit/page.tsx");
    const broadcasts = source("src/app/admin/broadcasts/page.tsx");
    const auditMigration = source(adminAuditLogPreparationMigrationPath());
    const reviews = source("src/app/admin/reviews/page.tsx");
    const supportMigration = source(supportRequestPreparationMigrationPath());

    assert.match(users, /userStaffDirectoryPage\(staffClient, \{ actorId: staff\.id, query: q, page \}\)/);
    assert.match(audit, /adminAuditLogStaffPage\(staffClient,/);
    assert.match(auditMigration, /ORDER BY audit\."createdAt" DESC, audit\.id DESC/);
    assert.match(broadcasts, /orderBy: \[\{ sentAt: "desc" \}, \{ id: "desc" \}\]/);
    assert.match(reviews, /orderBy: \[\{ createdAt: "desc" \}, \{ id: "desc" \}\]/);
    assert.match(reviews, /photos: \{ orderBy: \[\{ sortOrder: "asc" \}, \{ id: "asc" \}\] \}/);
    assert.match(supportMigration, /ORDER BY request\."slaDueAt" ASC, request\."createdAt" ASC, request\.id ASC/);
    assert.match(supportMigration, /ORDER BY request\."closedAt" DESC, request\.id DESC/);
  });

  it("does not silently truncate admin review or support queues", () => {
    const reviews = source("src/app/admin/reviews/page.tsx");
    const support = source("src/app/admin/support/page.tsx");
    const supportMigration = source(supportRequestPreparationMigrationPath());

    assert.match(reviews, /const PAGE_SIZE = 50/);
    assert.match(reviews, /const total = await prisma\.review\.count\(\)/);
    assert.match(reviews, /skip: \(page - 1\) \* PAGE_SIZE/);
    assert.match(reviews, /take: PAGE_SIZE/);
    assert.doesNotMatch(reviews, /take: 100/);

    assert.match(support, /const ACTIVE_PAGE_SIZE = 50/);
    assert.match(support, /const activeCount = supportState\.activeCount/);
    assert.match(support, /Support Requests \(\{activeCount\} open\)/);
    assert.match(support, /readSupportRequestStaffState\(\s*staff\.id,\s*requestedPage,\s*ACTIVE_PAGE_SIZE,\s*20,\s*\)/);
    assert.match(supportMigration, /OFFSET \(\(p_page - 1\) \* p_page_size\)/);
    assert.match(supportMigration, /LIMIT p_page_size/);
    assert.match(supportMigration, /LIMIT p_recent_limit/);
  });

  it("lets staff reply from the support request without weakening external-recipient controls", () => {
    const support = source("src/app/admin/support/page.tsx");
    const emailForm = source("src/components/admin/AdminEmailForm.tsx");
    const emailRoute = source("src/app/api/admin/email/route.ts");

    assert.match(support, /<AdminEmailForm/);
    assert.match(support, /defaultTo=\{request\.email\}/);
    assert.match(support, /defaultSubject=\{replySubject\(request\)\}/);
    assert.match(support, /contextLabel=\{`Support request #\$\{request\.id\}`\}/);
    assert.match(support, /lockRecipient/);
    assert.match(support, /canViewUsers=\{staff\.role === "ADMIN"\}/);
    // Grainline only sends to an active registered account; offer it only there.
    assert.match(support, /canSendThroughGrainline=\{canSendTo\(request\)\}/);
    assert.match(support, /staff\.role === "ADMIN" && sendableEmails\.has\(/);
    assert.match(support, /userStaffEmailRecipient\(getOrderStaffReadClient\(\), \{ actorId: staff\.id, email \}\)/);
    assert.match(support, /Replies aren't saved to this request/);
    assert.match(support, /href=\{`\/admin\/orders\/\$\{request\.orderId\}`\}/);
    assert.match(support, /publicListingPath\(request\.listingId\)[\s\S]*?\?preview=admin/);
    assert.match(emailForm, /allowServerSend = true/);
    assert.match(emailForm, /if \(!allowServerSend\) return/);
    assert.match(emailForm, /\{allowServerSend && \(/);
    assert.match(emailForm, /Send through Grainline/);
    assert.match(emailForm, /Open email app/);
    assert.match(emailForm, /readApiErrorMessage/);
    assert.match(emailRoute, /Admin email can only be sent to an existing Grainline user/);
  });

  it("bounds free-text search params before contains queries", () => {
    const users = source("src/app/admin/users/page.tsx");
    const broadcasts = source("src/app/admin/broadcasts/page.tsx");
    const messages = source("src/app/messages/page.tsx");
    const messageControls = source("src/components/MessageInboxControls.tsx");

    assert.match(users, /const q = truncateText\(\(qParam \?\? ""\)\.trim\(\), 200\)/);
    assert.match(users, /maxLength=\{200\}/);
    assert.match(broadcasts, /const q = truncateText\(\(sp\.q \?\? ""\)\.trim\(\), 200\)/);
    assert.match(broadcasts, /maxLength=\{200\}/);
    assert.match(messages, /const q = messageSearchQuery\(qParam\)/);
    assert.match(messages, /import MessageInboxControls/);
    assert.match(messages, /<MessageInboxControls/);
    assert.match(messageControls, /maxLength=\{200\}/);
  });

  it("routes always-on refund email through the fenced outbox worker", () => {
    const finalization = source("src/lib/orderRefundFinalization.ts");
    const outbox = source("src/lib/emailOutbox.ts");

    assert.equal(isAlwaysOnEmailPreferenceKey("EMAIL_REFUND_ISSUED"), true);
    assert.match(finalization, /preferenceKey: "EMAIL_REFUND_ISSUED"/);
    assert.match(finalization, /processEmailOutboxJobById\(committed\.emailOutboxId\)/);
    assert.match(outbox, /claimEmailOutboxJob\(id\)/);
    assert.match(outbox, /beginProviderAttempt: beginEmailOutboxProviderAttempt/);
    assert.doesNotMatch(finalization, /shouldSendEmail\(/);
    assert.doesNotMatch(outbox, /shouldSendEmail\(/);
  });

  it("uses the configured email app URL for dynamic notification links", () => {
    const messageThread = source("src/app/messages/[id]/page.tsx");
    const reviews = source("src/app/api/reviews/route.ts");

    assert.match(messageThread, /import \{ EMAIL_APP_URL \} from "@\/lib\/emailBaseUrl"/);
    assert.match(messageThread, /new URL\(`\/messages\/\$\{id\}`, EMAIL_APP_URL\)\.toString\(\)/);
    assert.doesNotMatch(messageThread, /conversationUrl:\s*`https:\/\/thegrainline\.com/);

    assert.match(reviews, /import \{ EMAIL_APP_URL \} from "@\/lib\/emailBaseUrl"/);
    assert.match(reviews, /new URL\(`\$\{publicListingPath\(listingId, listing\.title\)\}#reviews`, EMAIL_APP_URL\)\.toString\(\)/);
    assert.doesNotMatch(reviews, /reviewUrl:\s*`https:\/\/thegrainline\.com/);
  });

  it("uses explicit staff preview links for pending admin listing review", () => {
    const adminReview = source("src/app/admin/review/page.tsx");
    const listingPage = source("src/app/listing/[id]/page.tsx");

    assert.match(adminReview, /\$\{publicListingPath\(listing\.id, listing\.title\)\}\?preview=admin/);
    assert.match(listingPage, /sp\.preview === "admin"/);
    assert.match(listingPage, /staffPreview/);
    assert.match(listingPage, /me\.role === "ADMIN" \|\| me\.role === "EMPLOYEE"/);
  });
});
