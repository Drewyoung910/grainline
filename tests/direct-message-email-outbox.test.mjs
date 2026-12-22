import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("direct-message email outbox", () => {
  const migrationPath =
    process.env.DIRECT_MESSAGE_EMAIL_OUTBOX_MIGRATION_PATH
    ?? "prisma/migrations/20261201020000_enqueue_direct_message_email_outbox/migration.sql";
  const recipientThrottleCorrectionPath =
    process.env.DIRECT_MESSAGE_EMAIL_RECIPIENT_THROTTLE_MIGRATION_PATH
    ?? "prisma/migrations/20261222050000_correct_direct_message_email_recipient_throttle/migration.sql";

  it("classifies new-message delivery as optional without changing existing lanes", () => {
    const migration = source(migrationPath);
    const laneFunction = migration.slice(
      migration.indexOf("CREATE OR REPLACE FUNCTION public.grainline_email_outbox_effective_lane"),
      migration.indexOf("REVOKE ALL ON FUNCTION public.grainline_email_outbox_effective_lane"),
    );

    assert.match(laneFunction, /'new_message'[\s\S]*RETURN 'OPTIONAL'/);
    assert.doesNotMatch(
      laneFunction.slice(
        laneFunction.indexOf("IF p_template_name IN ("),
        laneFunction.indexOf("RETURN 'TRANSACTIONAL'"),
      ),
      /'new_message'/,
    );
    assert.match(source("src/lib/emailOutbox.ts"), /"new_message"/);
  });

  it("binds the source Message and throttles each recipient only for a durable job", () => {
    const migration = source(recipientThrottleCorrectionPath);
    const start = migration.indexOf(
      "CREATE OR REPLACE FUNCTION public.grainline_conversation_enqueue_message_email",
    );
    const end = migration.indexOf("COMMIT;", start);
    const authority = migration.slice(start, end);
    const enqueue = authority.indexOf("grainline_email_outbox_enqueue_legacy");
    const durable = authority.indexOf('IF enqueue_result."jobId" IS NOT NULL THEN');
    const throttle = authority.indexOf('SET "lastMessageEmailSentAt" = source_message."createdAt"');

    assert.ok(start >= 0 && end > start);
    assert.match(authority, /message\."senderId" = p_actor_id/);
    assert.match(authority, /message\.kind IS NULL/);
    assert.match(authority, /message\."isSystemMessage" = false/);
    assert.match(authority, /source_message\."recipientId" <> p_actor_id/);
    assert.match(authority, /previous_message\."recipientId" = source_message\."recipientId"/);
    assert.match(authority, /previous_outbox\."userId" = source_message\."recipientId"/);
    assert.match(authority, /previous_outbox\."preferenceKey" = 'EMAIL_NEW_MESSAGE'/);
    assert.match(authority, /previous_outbox\."templateName" = 'new_message'/);
    assert.match(authority, /source_message\."createdAt" - interval '5 minutes'/);
    assert.match(authority, /'EMAIL_NEW_MESSAGE'[\s\S]*'new_message'[\s\S]*'new-message:' \|\| p_message_id/);
    assert.ok(enqueue >= 0 && enqueue < durable && durable < throttle);
    assert.match(authority, /RETURN QUERY SELECT NULL::text, false, 'throttled'::text/);
  });

  it("commits the job with the Message and attempts delivery only afterward", () => {
    const page = source("src/app/messages/[id]/page.tsx");
    const transaction = page.indexOf("committed = await prisma.$transaction");
    const message = page.indexOf("await sendActorOrdinaryMessage", transaction);
    const enqueue = page.indexOf("emailOutbox = await enqueueActorConversationMessageEmail", message);
    const commitBoundary = page.indexOf('}, { isolationLevel: "ReadCommitted" });', enqueue);
    const immediate = page.indexOf("await processNewlyEnqueuedEmailOutboxJob", commitBoundary);

    assert.ok(transaction >= 0 && transaction < message);
    assert.ok(message < enqueue && enqueue < commitBoundary && commitBoundary < immediate);
    assert.match(page.slice(enqueue, commitBoundary), /notificationMessageId/);
    assert.match(page.slice(enqueue, commitBoundary), /tx,/);
    assert.doesNotMatch(page, /await sendNewMessageEmail/);
  });

  it("renders no private message preview into the durable email", () => {
    const email = source("src/lib/email.ts");
    const start = email.indexOf("export function renderNewMessageEmail");
    const end = email.indexOf("export async function sendNewMessageEmail", start);
    const renderer = email.slice(start, end);

    assert.ok(start >= 0 && end > start);
    assert.match(renderer, /Open the conversation to read and reply/);
    assert.match(renderer, /New message from \$\{safeSubject\(sender\)\} on Grainline/);
    assert.doesNotMatch(renderer, /messagePreview|blockquote/);
  });

  it("uses a neutral sender label when the shop-name projection fails", () => {
    const page = source("src/app/messages/[id]/page.tsx");
    const lookup = page.indexOf("const senderShop = await sellerOwnerCore(me.id)");
    const transaction = page.indexOf("committed = await prisma.$transaction", lookup);
    const senderNamePreparation = page.slice(lookup, transaction);

    assert.ok(lookup >= 0 && transaction > lookup);
    assert.match(
      senderNamePreparation,
      /catch \(error\) \{[\s\S]*senderEmailName = "Someone";[\s\S]*logServerError\(error/,
    );
  });
});
