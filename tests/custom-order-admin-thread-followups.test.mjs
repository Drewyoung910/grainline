import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

const directMessageEmailRecipientThrottleMigrationPath =
  process.env.DIRECT_MESSAGE_EMAIL_RECIPIENT_THROTTLE_MIGRATION_PATH
  ?? "prisma/migrations/20261222050000_correct_direct_message_email_recipient_throttle/migration.sql";

describe("custom-order and staff-thread audit follow-ups", () => {
  it("sends custom-order ready links from every successful activation path", () => {
    const helper = source("src/lib/customOrderReadyLink.ts");
    const authority = source("src/lib/conversationMessageAuthority.ts");
    const serviceSql = source("docs/rls-drafts/conversation-message-service-authority.sql");
    const readyFunction = serviceSql.slice(
      serviceSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_message_send_custom_order_ready"),
      serviceSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_account_deletion_email_key_core"),
    );
    const customPage = source("src/app/dashboard/listings/custom/page.tsx");
    const adminReview = source("src/app/api/admin/listings/[id]/review/route.ts");
    const sellerActions = source("src/app/seller/[id]/shop/actions.ts");

    assert.match(helper, /dedupScope: source\.listingId/);
    assert.match(helper, /sendCustomOrderReady/);
    assert.match(helper, /sendActorCustomOrderReady\(/);
    assert.match(authority, /public\.grainline_message_send_custom_order_ready/);
    assert.match(readyFunction, /pg_catalog\.pg_advisory_xact_lock\(\s*913349/);
    assert.match(readyFunction, /pg_catalog\.hashtext\(p_listing_id\)/);
    assert.match(helper, /sendCustomOrderReadyLink\(\{\s*listingId,\s*sellerUserId,\s*\}: \{\s*listingId: string;\s*sellerUserId: string;\s*\}\)/);
    assert.doesNotMatch(helper, /prisma\.listing\./);
    assert.match(helper, /messageDelivered: false, messageCreated: false/);
    assert.match(helper, /messageDelivered: true, messageCreated: committed\.created/);
    assert.doesNotMatch(helper, /conversationId,\s*sellerUserId,\s*buyerUserId,\s*sellerName,\s*listing,/);
    assert.match(readyFunction, /listing\."reservedForUserId" = initial_source\.buyer_user_id/);
    assert.match(readyFunction, /listing\."customOrderConversationId" = initial_source\.conversation_id/);
    assert.match(readyFunction, /existing_message\.message_count <> 1/);
    assert.match(readyFunction, /'custom_order_link',\s*true,\s*message_sent_at/);
    assert.match(helper, /existing valid message heals a prior post-commit notification failure/);
    assert.match(customPage, /sendCustomOrderReadyLink\(\{\s*listingId: created\.id,\s*sellerUserId: seller\.userId,\s*\}\)/);
    assert.match(customPage, /startActorConversation\(me\.id, reservedForUserId, null\)/);
    assert.match(customPage, /availableConversation\.conversationId !== conversationId/);
    assert.match(customPage, /if \(!readyLink\.messageDelivered\)/);
    assert.match(customPage, /createListingOwner\(seller\.userId, \{[\s\S]*status: ListingStatus\.PENDING_REVIEW/);
    assert.match(customPage, /readyLink=unavailable/);
    assert.match(adminReview, /listing\.customOrderConversationId && listing\.reservedForUserId/);
    assert.match(adminReview, /async function deliverCustomOrderReadyLink/);
    assert.match(adminReview, /sendCustomOrderReadyLink\(\{\s*listingId: listing\.id,\s*sellerUserId: listing\.seller\.userId,\s*\}\)/);
    assert.equal(
      (adminReview.match(/await deliverCustomOrderReadyLink\(listing\)/g) ?? []).length,
      2,
    );
    assert.match(adminReview, /if \(!transition\.applied\) \{[\s\S]*listing\.status === 'ACTIVE' &&[\s\S]*listing\.customOrderConversationId &&[\s\S]*listing\.reservedForUserId/);
    assert.match(sellerActions, /import \{ sendCustomOrderReadyLink \} from "@\/lib\/customOrderReadyLink"/);
    const heldPath = sellerActions.slice(
      sellerActions.indexOf("if (shouldHold)"),
      sellerActions.indexOf("} else {", sellerActions.indexOf("if (shouldHold)")),
    );
    const activatedPath = sellerActions.slice(
      sellerActions.indexOf("} else {", sellerActions.indexOf("if (shouldHold)")),
      sellerActions.indexOf("} catch (error)", sellerActions.indexOf("if (shouldHold)")),
    );
    assert.doesNotMatch(heldPath, /sendCustomOrderReadyLink/);
    assert.match(
      activatedPath,
      /if \(listing\.isPrivate && listing\.reservedForUserId && listing\.customOrderConversationId\) \{[\s\S]*sendCustomOrderReadyLink\(\{\s*listingId,\s*sellerUserId: listing\.seller\.userId,\s*\}\)/,
    );
    assert.ok(
      activatedPath.indexOf("status: \"ACTIVE\"") < activatedPath.indexOf("await sendCustomOrderReadyLink"),
      "the ready link must be sent only after the guarded ACTIVE transition succeeds",
    );
  });

  it("lets staff view reported message threads without becoming a participant", () => {
    const threadPage = source("src/app/messages/[id]/page.tsx");
    const recipientSql = source("docs/rls-drafts/conversation-message-recipient-access.sql");

    assert.match(threadPage, /const isActiveStaff =[\s\S]*me\.role === "ADMIN" \|\| me\.role === "EMPLOYEE"/);
    assert.match(threadPage, /verifyAdminPinCookieValue\([\s\S]*ADMIN_PIN_COOKIE_NAME[\s\S]*userId,[\s\S]*sessionId/);
    assert.match(threadPage, /if \(!canStaffReviewThread\) return notFound\(\)/);
    assert.match(threadPage, /getActorConversation\(me\.id, id\)/);
    assert.match(recipientSql, /public\.grainline_conversation_staff_report_visible\(conversation\.id\)/);
    assert.match(threadPage, /const isStaffReviewMode = canStaffReviewThread && !isParticipant/);
    assert.match(threadPage, /\{isParticipant && <MarkReadClient id=\{id\} \/>\}/);
    assert.match(threadPage, /isParticipant && !otherUnavailableReason/);
    assert.match(threadPage, /Staff review/);
  });

  it("keeps message thread side effects observable and account-state guarded", () => {
    const customOrderRoute = source("src/app/api/messages/custom-order-request/route.ts");
    const customOrderAccess = source("src/lib/customOrderRequestAccess.ts");
    const serviceSql = source("docs/rls-drafts/conversation-message-service-authority.sql");
    const customRequestFunction = serviceSql.slice(
      serviceSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_message_send_custom_request"),
      serviceSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_message_create_commission_interest"),
    );
    const threadPage = source("src/app/messages/[id]/page.tsx");

    assert.match(customOrderRoute, /Sentry\.captureException\(error, \{/);
    assert.match(customOrderRoute, /source: "custom_order_request_notification"/);
    assert.match(customOrderRoute, /source: "custom_order_request_email"/);
    assert.doesNotMatch(customOrderRoute, /catch\s*\{\s*\/\* non-fatal \*\/\s*\}/);

    assert.ok(
      customOrderRoute.indexOf("Budget must be a valid dollar amount") <
        customOrderRoute.indexOf("createCustomOrderRequestMessage({"),
      "custom order budget validation must run before entering the atomic write helper",
    );
    assert.match(customOrderRoute, /z\.enum\(\["no_rush", "2_months", "1_month", "2_weeks"\]\)/);
    assert.match(customOrderAccess, /sendActorCustomOrderRequest\(input\)/);
    assert.match(customRequestFunction, /p_description IS NULL/);
    assert.match(customRequestFunction, /pg_catalog\.char_length\(p_description\) > 500/);
    assert.ok(
      customRequestFunction.indexOf("p_description IS NULL") <
        customRequestFunction.indexOf("grainline_conversation_get_or_create_core"),
      "database payload validation must precede conversation creation side effects",
    );
    assert.match(customRequestFunction, /transaction_isolation'\) <> 'read committed'/);

    assert.match(threadPage, /userClerkGate\(prisma, userId\)/);
    assert.match(threadPage, /if \(me\.banned \|\| me\.deletedAt\) return \{ ok: false(?:, error: \"[^\"]+\")? \};/);
  });

  it("rejects empty thread messages before writes and keeps email recovery durable", () => {
    const threadPage = source("src/app/messages/[id]/page.tsx");

    const emptyMessageGuard = "if (!body && attachments.length === 0)";
    assert.match(threadPage, /if \(!body && attachments\.length === 0\) \{/);
    assert.match(threadPage, /Write a message or attach an image\./);
    assert.ok(
      threadPage.indexOf(emptyMessageGuard) <
        threadPage.indexOf("const c = await getActorConversation(me.id, id)"),
      "empty text-and-attachment guard should run before conversation lookup/update work",
    );
    assert.ok(
      threadPage.indexOf(emptyMessageGuard) <
        threadPage.indexOf("const createdText = body ? await sendActorOrdinaryMessage"),
      "empty text-and-attachment guard should run before fixed message/thread writes",
    );
    assert.match(threadPage, /source: "message_thread_email_sender_name"/);
    assert.match(threadPage, /processNewlyEnqueuedEmailOutboxJob\(\s*committedEmailOutbox,\s*processEmailOutboxJobById/s);
    assert.doesNotMatch(threadPage, /await sendNewMessageEmail/);
  });

  it("atomically throttles new-message email notifications per recipient and conversation", () => {
    const schema = source("prisma/schema.prisma");
    const threadPage = source("src/app/messages/[id]/page.tsx");
    const authority = source("src/lib/conversationMessageAuthority.ts");
    const migration = source(directMessageEmailRecipientThrottleMigrationPath);
    const emailFunction = migration.slice(
      migration.indexOf("CREATE OR REPLACE FUNCTION public.grainline_conversation_enqueue_message_email"),
      migration.indexOf("COMMIT;", migration.indexOf("CREATE OR REPLACE FUNCTION public.grainline_conversation_enqueue_message_email")),
    );

    assert.match(schema, /lastMessageEmailSentAt\s+DateTime\?/);
    assert.doesNotMatch(threadPage, /const recentReply = await prisma\.message\.findFirst/);
    assert.match(threadPage, /enqueueActorConversationMessageEmail\(\s*me\.id,\s*notificationMessageId/s);
    assert.match(authority, /public\.grainline_conversation_enqueue_message_email/);
    assert.match(emailFunction, /message\."senderId" = p_actor_id/);
    assert.match(emailFunction, /previous_message\."recipientId" = source_message\."recipientId"/);
    assert.match(emailFunction, /source_message\."createdAt" - interval '5 minutes'/);
    assert.match(emailFunction, /grainline_email_outbox_enqueue_legacy/);
    assert.match(emailFunction, /IF enqueue_result\."jobId" IS NOT NULL THEN[\s\S]*SET "lastMessageEmailSentAt" = source_message\."createdAt"/);
    const enqueueCall = threadPage.indexOf(
      "emailOutbox = await enqueueActorConversationMessageEmail",
    );
    assert.ok(
      enqueueCall >= 0
        && enqueueCall < threadPage.indexOf("processNewlyEnqueuedEmailOutboxJob", enqueueCall),
      "the durable intent must commit before the immediate provider attempt",
    );
  });

  it("sets firstResponseAt through a null-preconditioned update", () => {
    const serviceSql = source("docs/rls-drafts/conversation-message-service-authority.sql");
    const ordinaryFunction = serviceSql.slice(
      serviceSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_message_send_ordinary"),
      serviceSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_conversation_set_archived"),
    );

    assert.match(ordinaryFunction, /locked_conversation\."firstResponseAt" IS NULL/);
    assert.match(ordinaryFunction, /prior_message\."senderId" <> p_actor_id/);
    assert.match(ordinaryFunction, /SET "firstResponseAt" = "sentAt"/);
    assert.match(ordinaryFunction, /conversation\."firstResponseAt" IS NULL/);
  });

  it("bounds stable message cursors before recipient-RPC keyset filters", () => {
    const listRoute = source("src/app/api/messages/[id]/list/route.ts");
    const streamRoute = source("src/app/api/messages/[id]/stream/route.ts");
    const authority = source("src/lib/conversationMessageAuthority.ts");
    const recipientSql = source("docs/rls-drafts/conversation-message-recipient-access.sql");
    const cursor = source("src/lib/messageCursor.ts");
    const limits = source("src/lib/messagePolling.ts");

    assert.match(limits, /export const MESSAGE_POLL_LIMIT = 200/);

    assert.match(listRoute, /const sinceRaw = url\.searchParams\.get\("since"\)/);
    assert.match(listRoute, /const sinceIdRaw = url\.searchParams\.get\("sinceId"\)/);
    assert.match(listRoute, /parseMessageCursor\(sinceRaw, sinceIdRaw, \{ requireId: true \}\)/);
    assert.match(listRoute, /parseMessageCursor\(beforeRaw, beforeIdRaw, \{ requireId: true \}\)/);
    assert.match(listRoute, /import \{ MESSAGE_POLL_LIMIT \} from "@\/lib\/messagePolling"/);
    assert.match(listRoute, /direction: historyMode \? "before" : "after"/);
    assert.match(listRoute, /cursor: beforeCursor \?\? sinceCursor/);
    assert.match(listRoute, /limit: historyMode \? MESSAGE_POLL_LIMIT \+ 1 : MESSAGE_POLL_LIMIT/);
    assert.doesNotMatch(listRoute, /new Date\(Number\(since\)\)/);

    assert.match(streamRoute, /parseMessageCursor\(/);
    assert.match(streamRoute, /url\.searchParams\.get\("sinceId"\)/);
    assert.match(streamRoute, /import \{ MESSAGE_POLL_LIMIT \} from "@\/lib\/messagePolling"/);
    assert.match(streamRoute, /direction: "after"/);
    assert.match(streamRoute, /limit: MESSAGE_POLL_LIMIT/);
    assert.doesNotMatch(streamRoute, /Number\(url\.searchParams\.get\("since"\)/);
    assert.match(authority, /public\.grainline_message_list/);
    const messageListSql = recipientSql.slice(
      recipientSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_message_list"),
      recipientSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_message_unread_count"),
    );
    assert.match(messageListSql, /p_direction NOT IN \('before', 'after'\)/);
    assert.match(messageListSql, /ORDER BY message\."createdAt" DESC, message\.id DESC/);
    assert.match(messageListSql, /ORDER BY message\."createdAt" ASC, message\.id ASC/);
    assert.match(messageListSql, /bounded_limit := GREATEST\(1, LEAST\(COALESCE\(p_limit, 50\), 201\)\)/);
    assert.match(cursor, /createdAt: cursor\.createdAt, id: \{ gt: cursor\.id \}/);
    assert.match(cursor, /createdAt: cursor\.createdAt, id: \{ lt: cursor\.id \}/);
  });

  it("keeps message stream cleanup safe after client aborts", () => {
    const streamRoute = source("src/app/api/messages/[id]/stream/route.ts");

    assert.match(streamRoute, /safeEnqueue/);
    assert.match(streamRoute, /closeStream/);
    assert.match(streamRoute, /controller\.close\(\)/);
    assert.match(streamRoute, /catch \{\s*\/\/ The client may already have closed the stream/s);
    assert.match(streamRoute, /addEventListener\("abort", closeStream, \{ once: true \}\)/);
  });
});
