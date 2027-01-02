import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("case route observability follow-ups", () => {
  it("captures case message email side-effect failures without blocking the main mutation", () => {
    const route = source("src/app/api/cases/[id]/messages/route.ts");

    assert.match(route, /source: "case_staff_message_email"/);
    assert.match(route, /source: "case_party_message_email"/);
    assert.doesNotMatch(route, /catch\s*\{\s*\/\* non-fatal \*\/\s*\}/);
  });

  it("serializes duplicate case message submits before notification side effects", () => {
    const route = source("src/app/api/cases/[id]/messages/route.ts");
    const migration = source(
      "prisma/migrations/20260729052000_prepare_case_reply_authority/migration.sql",
    );
    const authorityStart = route.indexOf("await replyToCaseWithFixedAuthority({");
    const notificationStart = route.indexOf("// Notify the appropriate party/parties");

    assert.match(migration, /duplicate_cutoff := transition_at - INTERVAL '30 seconds'/);
    assert.match(migration, /pg_catalog\.pg_advisory_xact_lock/);
    assert.match(
      migration,
      /message\."caseId" = locked_case\.id[\s\S]*message\."authorId" = locked_actor\.id[\s\S]*message\.body = p_body/,
    );
    assert.match(
      migration,
      /pg_catalog\.array_agg\([\s\S]*row\."directUploadId"[\s\S]*\) = normalized_upload_ids/,
    );
    assert.match(
      route,
      /if \(result\.action === "replay"\) \{\s*return privateJson\(message, \{ status: 200 \}\)/,
    );
    assert.ok(authorityStart !== -1 && notificationStart > authorityStart);
  });

  it("keeps under-review case messages staff-only at the API boundary", () => {
    const route = source("src/app/api/cases/[id]/messages/route.ts");
    const migration = source(
      "prisma/migrations/20260729052000_prepare_case_reply_authority/migration.sql",
    );

    assert.match(
      migration,
      /actor_acts_as_staff :=\s*NOT actor_is_party/,
    );
    assert.match(
      migration,
      /actor_acts_as_staff[\s\S]*'UNDER_REVIEW'::public\."CaseStatus"[\s\S]*NOT actor_acts_as_staff/,
    );
    assert.match(route, /if \(preflight\.actsAsStaff\)/);
    assert.match(route, /if \(!preflight\.canCreateMessage\)/);
  });

  it("renders admin case deadlines with client-local dates", () => {
    const page = source("src/app/admin/cases/[id]/page.tsx");

    assert.match(page, /import LocalDate from "@\/components\/LocalDate"/);
    assert.match(page, /<LocalDate date=\{caseRecord\.sellerRespondBy\} precise \/>/);
    for (const instant of ["caseRecord.createdAt", "msg.createdAt", "caseRecord.resolvedAt"]) {
      assert.ok(page.includes('<LocalDate date={' + instant + '} precise />'), instant);
    }
    assert.match(page, /buyer and maker can both see this reply/);
    assert.match(page, /Keep\s+internal payment details private/);
    assert.doesNotMatch(page, /deadline\.toLocaleString/);
  });

  it("co-commits case resolution history, staff audit, and participant delivery records", () => {
    const route = source("src/app/api/cases/[id]/resolve/route.ts");
    const finalization = source(
      "src/lib/caseStaffResolutionFinalization.ts",
    );
    const authority = source(
      "prisma/migrations/20260729045000_prepare_case_staff_resolution_authority/migration.sql",
    );
    const finalize = finalization.indexOf("await finalizeCaseStaffResolution(");
    const sellerNotification = finalization.indexOf(
      "sourceType: NOTIFICATION_SOURCE_TYPES.CASE_MESSAGE",
    );
    const emailOutbox = finalization.indexOf(
      "await enqueueEmailOutboxOnce(",
    );

    assert.match(finalization, /prisma\.\$transaction\(async \(tx\) =>/);
    assert.match(finalization, /sourceType: NOTIFICATION_SOURCE_TYPES\.CASE/);
    assert.match(finalization, /sourceType: NOTIFICATION_SOURCE_TYPES\.CASE_MESSAGE/);
    assert.match(finalization, /dedupKey: `case-resolution:\$\{result\.claimId\}`/);
    assert.match(authority, /'STAFF'::public\."CaseMessageAuthorKind"/);
    assert.match(authority, /'RESOLVE_CASE'/);
    assert.match(authority, /INSERT INTO public\."CaseMessage"/);
    assert.match(authority, /INSERT INTO public\."AdminAuditLog"/);
    assert.match(authority, /status = 'FINALIZED'/);
    assert.match(route, /source: "case_refund_provider_record_failed"/);
    assert.match(route, /source: "case_refund_ambiguous_record_failed"/);
    assert.doesNotMatch(route, /source: "case_resolved_email"/);
    assert.doesNotMatch(route, /source: "case_seller_resolution_notification"/);
    assert.doesNotMatch(route, /catch\s*\{\s*\/\* non-fatal \*\/\s*\}/);
    assert.doesNotMatch(route, /\.catch\(\(\) => \{\}\)/);
    assert.ok(
      finalize >= 0
        && sellerNotification > finalize
        && emailOutbox > sellerNotification,
      "fixed Case authority must run before transactional participant delivery reservations",
    );
  });
});

it("isolates each staff Case email recipient across lookup and render failures", async () => {
  const { loadWithStubs } = await import("./helpers/load-with-stubs.mjs");
  const { z } = await import("zod");

  for (const failureStage of ["lookup", "render"]) {
    for (const failedUserId of ["buyer", "seller"]) {
      const queued = [];
      const errors = [];
      const { POST } = loadWithStubs("src/app/api/cases/[id]/messages/route.ts", {
        zod: { z },
        "@clerk/nextjs/server": {
          auth: async () => ({ userId: "staff", sessionId: "session" }),
        },
        "@sentry/nextjs": {
          captureException: (_, context) => errors.push(context),
        },
        "@/lib/db": { prisma: {} },
        "@/lib/ensureUser": {
          ensureUserByClerkId: async () => ({
            id: "staff",
            name: "Staff",
            role: "ADMIN",
          }),
        },
        "@/lib/apiAccountAccess": { accountAccessErrorResponse: () => null },
        "@/lib/notifications": { createNotification: async () => undefined },
        "@/lib/notificationSources": {
          NOTIFICATION_SOURCE_TYPES: { CASE_MESSAGE: "CASE_MESSAGE" },
        },
        "@/lib/email": {
          renderCaseMessageEmail: input => {
            if (
              failureStage === "render"
              && input.recipientEmail === `${failedUserId}@example.test`
            ) {
              throw new Error("render failed");
            }
            return input;
          },
        },
        "@/lib/caseEmail": {
          queueCaseEmail: async job => {
            queued.push(job);
          },
        },
        "@/lib/sellerProfileOwnerAccess": {
          sellerOwnerCore: async () => null,
        },
        "@/lib/ratelimit": {
          adminActionRatelimit: {},
          caseMessageRatelimit: {},
          rateLimitResponse: () => new Response(null, { status: 429 }),
          safeRateLimit: async () => ({ success: true }),
        },
        "@/lib/caseMessagingState": {
          unavailableCaseRecipientMessage: () => "Unavailable",
        },
        "@/lib/caseMessageBody": {
          normalizeCaseMessageBody: body => ({ ok: true, body }),
        },
        "@/lib/sanitize": { truncateText: value => value },
        "@/lib/requestBody": {
          isInvalidJsonBodyError: () => false,
          isRequestBodyTooLargeError: () => false,
          readBoundedJson: async () => ({ body: "We are reviewing this." }),
        },
        "@/lib/requestOriginGuard": {
          getExplicitCrossOriginPostRejection: () => null,
        },
        "@/lib/emailBaseUrl": { EMAIL_APP_URL: "https://example.test" },
        "@/lib/serverErrorLogger": { logServerError: () => undefined },
        "@/lib/privateResponse": {
          privateJson: Response.json,
          privateResponse: response => response,
        },
        "@/lib/adminPinApi": {
          requireStaffAdminPinForApi: async () => null,
        },
        "@/lib/caseEvidence": {
          MAX_CASE_MESSAGE_ATTACHMENTS: 5,
          verifyPrivateCaseEvidenceForReply: async () => {
            throw new Error("No attachment verification expected");
          },
        },
        "@/lib/caseEvidenceRelease": {
          caseEvidenceAttachmentsEnabled: () => false,
        },
        "@/lib/caseReplyAuthority": {
          replyToCaseWithFixedAuthority: async () => ({
            action: "created",
            actsAsStaff: true,
            attachments: [],
            authorKind: "STAFF",
            authorUserId: "staff",
            buyerUserId: "buyer",
            caseId: "case",
            createdAt: new Date("2026-12-19T12:00:00Z"),
            messageId: "message",
            orderId: "order",
            sellerUserId: "seller",
          }),
        },
        "@/lib/prismaRawSqlError": { getPrismaRawSqlState: () => null },
        "@/lib/caseMessagePreflightAuthority": {
          getCaseMessagePreflight: async () => ({
            actsAsStaff: true,
            canCreateMessage: true,
            recipientUnavailableReason: null,
          }),
        },
        "@/lib/userEmailDeliveryAccess": {
          userEmailDeliveryRecipient: async (_, { userId }) => {
            if (failureStage === "lookup" && userId === failedUserId) {
              throw new Error("lookup failed");
            }
            return {
              email: `${userId}@example.test`,
              name: userId === "buyer" ? "Buyer" : "Maker",
            };
          },
        },
      });

      const response = await POST(
        new Request("https://example.test/api/cases/case/messages", {
          method: "POST",
        }),
        { params: Promise.resolve({ id: "case" }) },
      );

      assert.equal(response.status, 201);
      assert.equal(errors.length, 1);
      assert.equal(errors[0].tags.source, "case_staff_message_email");
      assert.equal(
        errors[0].extra.page,
        failedUserId === "buyer" ? "orders" : "sales",
      );
      const deliveredUserId = failedUserId === "buyer" ? "seller" : "buyer";
      assert.equal(queued.length, 1);
      assert.equal(queued[0].userId, deliveredUserId);
      assert.equal(
        queued[0].dedupKey,
        `case-message:message:${deliveredUserId}`,
      );
      assert.equal(
        queued[0].email.caseLink,
        `https://example.test/dashboard/${
          deliveredUserId === "buyer" ? "orders" : "sales"
        }/order`,
      );
    }
  }
});
