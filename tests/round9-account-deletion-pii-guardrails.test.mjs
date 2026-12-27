import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { adminAuditLogPreparationMigrationPath } from "./helpers/admin-audit-log-preparation-migration-path.mjs";
import { blockPreparationMigrationPath } from "./helpers/block-preparation-migration-path.mjs";
import { emailServiceLeastPrivilegeMigrationPath } from "./helpers/email-service-least-privilege-migration-path.mjs";
import { listingDomainPreparationMigrationPath } from "./helpers/listing-domain-preparation-migration-path.mjs";
import { sellerProfilePrivateMigrationPath } from "./helpers/seller-profile-private-migration-path.mjs";
import { supportRequestPreparationMigrationPath } from "./helpers/support-request-preparation-migration-path.mjs";

function source(path) {
  return readFileSync(path, "utf8");
}

const ORDER_PII_FIELDS = [
  "shipToCity",
  "shipToState",
  "shipToPostalCode",
  "shipToCountry",
  "quotedToCity",
  "quotedToState",
  "quotedToPostalCode",
  "quotedToCountry",
  "trackingCarrier",
  "trackingNumber",
  "sellerNotes",
  "shippoShipmentId",
  "shippoRateObjectId",
  "shippoTransactionId",
  "labelUrl",
  "labelCarrier",
  "labelTrackingNumber",
];

describe("Round 9 account deletion PII guardrails", () => {
  it("scrubs retained order address, tracking, label, and seller-note PII on delete and retention prune", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const deletionAuthority = source(
      "prisma/migrations/20260905020000_prepare_order_account_deletion_authority/migration.sql",
    );
    const retention = source(
      "prisma/migrations/20260729057000_prepare_case_order_active_authority/migration.sql",
    );

    for (const field of ORDER_PII_FIELDS) {
      assert.match(deletionAuthority, new RegExp(`"${field}" = NULL`), `account deletion must clear ${field}`);
      assert.match(retention, new RegExp(`"${field}" = NULL`), `retention prune must clear ${field}`);
      assert.match(retention, new RegExp(`"${field}" IS NOT NULL`), `retention prune must detect ${field}`);
    }

    assert.match(deletionAuthority, /"buyerDataPurgedAt" = COALESCE/);
    assert.match(
      retention,
      /"buyerDataPurgedAt" =\s*pg_catalog\.clock_timestamp\(\) AT TIME ZONE 'UTC'/,
    );
    assert.match(deletion, /scrubOrderDataForAccountDeletion/);
    assert.match(deletionAuthority, /DELETE FROM public\."OrderShippingRateQuote" AS quote/);
    assert.match(deletionAuthority, /source_order\."buyerId" = locked_actor\.id/);
    assert.match(deletionAuthority, /source_order\."sellerProfileId" = source_seller_profile_id/);
    assert.match(
      retention,
      /EXISTS \(\s*SELECT 1\s*FROM public\."OrderShippingRateQuote" AS quote/s,
    );
    assert.match(
      retention,
      /DELETE FROM public\."OrderShippingRateQuote" AS quote/s,
    );
    assert.match(retention, /WHERE quote\."orderId" = pii_candidates\.id/);
  });

  it("prevents seller notes from reintroducing retained order PII after prune", () => {
    const retention = source("src/lib/orderPiiRetention.ts");
    const fulfillment = source("src/app/api/orders/[id]/fulfillment/route.ts");
    const authority = source(
      "prisma/migrations/20260901130000_prepare_order_fulfillment_authority/migration.sql",
    );
    const salesPage = source("src/app/dashboard/sales/[orderId]/page.tsx");

    assert.doesNotMatch(retention, /WHERE "buyerDataPurgedAt" IS NULL/);
    assert.match(fulfillment, /payload\.noteEntry === null \? null : sanitizeText\(normalizeFormLineBreaks\(payload\.noteEntry\)\)/);
    assert.match(fulfillment, /Array\.from\(sellerNotes\)\.length > 2000/);
    assert.doesNotMatch(fulfillment, /truncateText\(sanitizeText\(payload\./);
    assert.match(fulfillment, /updateSellerOrderNotes\(\{/);
    assert.match(
      authority,
      /p_seller_notes IS NOT NULL AND locked_order\."buyerDataPurgedAt" IS NOT NULL/,
    );
    assert.match(authority, /'reason', 'buyer_data_purged'/);
    assert.ok(
      salesPage.indexOf("order.buyerDataPurgedAt ?") < salesPage.indexOf("<SellerNotesForm"),
      "seller notes form should only render before buyer data is purged",
    );
  });

  it("scrubs seller-owned retained order fulfillment artifacts on seller deletion", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const authority = source(
      "prisma/migrations/20260905020000_prepare_order_account_deletion_authority/migration.sql",
    );
    const sellerOrderStart = authority.indexOf("IF source_seller_profile_id IS NULL THEN");
    const sellerOrderEnd = authority.indexOf("WITH deleted_quotes AS", sellerOrderStart);
    const sellerOrderUpdate = authority.slice(sellerOrderStart, sellerOrderEnd);

    assert.match(deletion, /scrubOrderDataForAccountDeletion/);
    assert.match(sellerOrderUpdate, /target_order\."sellerProfileId" = source_seller_profile_id/);
    assert.doesNotMatch(sellerOrderUpdate, /Listing|OrderItem/);
    for (const field of [
      "trackingCarrier",
      "trackingNumber",
      "sellerNotes",
      "shippoShipmentId",
      "shippoRateObjectId",
      "shippoTransactionId",
      "labelUrl",
      "labelCarrier",
      "labelTrackingNumber",
    ]) {
      assert.match(sellerOrderUpdate, new RegExp(`"${field}" = NULL`), `seller deletion must clear ${field}`);
    }
  });

  it("removes only deleted-user-created blocks and keeps media cleanup scoped to the deleted sender", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const blockAccess = source("src/lib/blockAccess.ts");
    const blockPreparation = source(blockPreparationMigrationPath());

    assert.match(deletion, /deleteAllOwnerBlocks\(tx\)/);
    assert.match(blockAccess, /grainline_user_block_delete_owned\(\)/);
    assert.match(
      blockPreparation,
      /DELETE FROM public\."Block" AS relationship\s+WHERE relationship\."blockerId" = request_user_id;/,
    );
    assert.doesNotMatch(
      blockPreparation.slice(
        blockPreparation.indexOf("CREATE FUNCTION public.grainline_user_block_delete_owned"),
        blockPreparation.indexOf("$grainline_user_block_delete_owned$;", blockPreparation.indexOf("CREATE FUNCTION public.grainline_user_block_delete_owned")),
      ),
      /relationship\."blockedId"/,
    );
    assert.match(deletion, /listActorSentMessageBodiesForDeletion\(userId, db\)/);
    assert.doesNotMatch(deletion, /db\.message\./);
    assert.doesNotMatch(deletion, /where: \{ OR: \[\{ senderId: userId \}, \{ recipientId: userId \}\] \}/);
  });

  it("redacts other-party message and case-message bodies that quote deleted-account values", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const authority = source("src/lib/conversationMessageAuthority.ts");
    const serviceSql = source("docs/rls-drafts/conversation-message-service-authority.sql");
    const caseDeletionMigration = source(
      "prisma/migrations/20260729061000_prepare_case_account_deletion_authority/migration.sql",
    );
    const messageRedactionFunction = serviceSql.slice(
      serviceSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_message_redact_for_account_deletion"),
      serviceSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_seller_message_response_metrics"),
    );

    assert.match(authority, /public\.grainline_message_redact_for_account_deletion/);
    assert.match(messageRedactionFunction, /UPDATE public\."Message" AS message\s*SET body = '\[Message deleted\]'/);
    assert.match(messageRedactionFunction, /message\."senderId" <> p_actor_id\s*AND message\."recipientId" = p_actor_id/);
    assert.match(messageRedactionFunction, /grainline_account_deletion_redact_text_core/);
    assert.match(
      caseDeletionMigration,
      /UPDATE public\."CaseMessage" AS message[\s\S]*message\."authorId" = locked_user\.id/,
    );
    assert.match(
      caseDeletionMigration,
      /message\."authorId" IS DISTINCT FROM locked_user\.id[\s\S]*FROM public\."Case" AS parent_case[\s\S]*parent_case\."buyerId" = locked_user\.id[\s\S]*OR parent_case\."sellerId" = locked_user\.id/,
    );
    assert.match(
      caseDeletionMigration,
      /UPDATE public\."Case" AS case_row[\s\S]*case_row\."buyerId" = locked_user\.id/,
    );
    assert.match(
      caseDeletionMigration,
      /grainline_account_deletion_redact_text_core\([\s\S]*case_row\.description,[\s\S]*sensitive_values/,
    );
    assert.match(
      deletion,
      /redactActorMessagesForAccountDeletion\(\{[\s\S]*userId: user\.id,[\s\S]*claimGeneration: localClaimGeneration,[\s\S]*claimToken: localClaimToken,[\s\S]*\}, tx\)/,
    );
    assert.doesNotMatch(deletion, /FROM "Message"|tx\.message\./);
    assert.match(deletion, /redactCaseDataForAccountDeletion\(/);
    assert.doesNotMatch(
      deletion,
      /FROM "(?:Case|CaseMessage)"|tx\.(?:case|caseMessage)\./,
    );
  });

  it("redacts deleted-account values from retained order review notes", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const authority = source(
      "prisma/migrations/20260905020000_prepare_order_account_deletion_authority/migration.sql",
    );

    assert.match(
      authority,
      /SET "reviewNote" = public\.grainline_account_deletion_redact_text_core\([\s\S]*target_order\."reviewNote",[\s\S]*sensitive_values/,
    );
    assert.doesNotMatch(authority, /review_candidates|MATERIALIZED/);
    assert.match(authority, /grainline_account_deletion_redact_text_core/);
    assert.match(authority, /target_order\."buyerId" = locked_actor\.id/);
    assert.match(authority, /target_order\."sellerProfileId" = source_seller_profile_id/);
    assert.doesNotMatch(authority, /JOIN public\."(?:OrderItem|Listing)"/);
    assert.match(deletion, /scrubOrderDataForAccountDeletion\([\s\S]*accountSensitiveValues/);
    assert.doesNotMatch(deletion, /redactOrderReviewNotesForDeletedAccount/);
  });

  it("preserves conversations without deleted-account email fallbacks", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const threadPage = source("src/app/messages/[id]/page.tsx");
    const inboxPage = source("src/app/messages/page.tsx");
    const threadRenderQueryStart = threadPage.indexOf("const conversation = await getActorConversation(me.id, id)");
    const threadRenderQueryEnd = threadPage.indexOf("  // --- Server actions", threadRenderQueryStart);
    assert.ok(threadRenderQueryStart > -1, "thread page must keep an actor-scoped conversation render projection");
    assert.ok(threadRenderQueryEnd > threadRenderQueryStart, "thread render query must stay bounded before side effects");
    const threadRenderQuery = threadPage.slice(
      threadRenderQueryStart,
      threadRenderQueryEnd,
    );

    assert.doesNotMatch(deletion, /conversation\.deleteMany/);
    assert.match(deletion, /redactActorMessagesForAccountDeletion\(\{/);
    assert.doesNotMatch(threadRenderQuery, /email: true/);
    assert.doesNotMatch(inboxPage, /select: \{[^}]*email: true/s);
    assert.doesNotMatch(inboxPage, /email:\s*\{\s*contains:\s*q/);
    assert.match(threadPage, /otherSellerProfile\?\.displayName \|\| other\?\.name \|\| "User"/);
    assert.match(inboxPage, /seller\?\.displayName \|\| other\?\.name \|\| "User"/);
  });

  it("uses saved shipping fields as deletion redaction needles", () => {
    const deletion = source("src/lib/accountDeletion.ts");

    for (const field of [
      "shippingName",
      "shippingLine1",
      "shippingLine2",
      "shippingCity",
      "shippingState",
      "shippingPostalCode",
      "shippingPhone",
    ]) {
      assert.match(deletion, new RegExp(`user\\.${field}`), `sensitive values must include ${field}`);
    }
  });

  it("uses seller contact, address, and profile URLs as deletion redaction needles", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const access = source("src/lib/userAccountDeletionAccess.ts");
    const sensitiveStart = deletion.indexOf("const accountSensitiveValues = normalizedSensitiveValues");
    const sensitiveEnd = deletion.indexOf("]);", sensitiveStart);
    const sensitiveBlock = deletion.slice(sensitiveStart, sensitiveEnd);

    for (const field of [
      "shipFromName",
      "shipFromLine1",
      "shipFromLine2",
      "shipFromCity",
      "shipFromState",
      "shipFromPostal",
      "shipFromPhone",
      "instagramUrl",
      "facebookUrl",
      "pinterestUrl",
      "tiktokUrl",
      "websiteUrl",
    ]) {
      const accessField = `seller${field[0].toUpperCase()}${field.slice(1)}`;
      assert.match(access, new RegExp(`${accessField}: string \\| null`), `deletion snapshot must include ${field}`);
      assert.match(sensitiveBlock, new RegExp(`user\\.sellerProfile\\?\\.${field}`), `sensitive values must include ${field}`);
    }
  });

  it("scrubs seller gallery alt text and email outbox content on account deletion", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const emailServiceAccess = source("src/lib/emailServiceAccess.ts");
    const emailServiceMigration = source(
      emailServiceLeastPrivilegeMigrationPath(),
    );
    const sellerDeletionAuthority = source(
      sellerProfilePrivateMigrationPath("20261014160000_prepare_seller_profile_private_account_deletion_app_authorities"),
    );

    assert.match(deletion, /anonymizeSellerForAccountDeletion\(tx, \{/);
    assert.match(sellerDeletionAuthority, /"galleryImageUrls" = ARRAY\[\]::text\[\]/);
    assert.match(sellerDeletionAuthority, /"galleryAltTexts" = ARRAY\[\]::text\[\]/);
    assert.match(deletion, /applyEmailServiceAccountDeletion\(tx, \{/);
    assert.match(emailServiceAccess, /public\.grainline_email_service_account_deletion_apply/);
    assert.match(emailServiceMigration, /SET status = 'SKIPPED'/);
    assert.match(emailServiceMigration, /'deleted-account@deleted\.thegrainline\.local'/);
    assert.match(emailServiceMigration, /THEN '\[Email removed after account deletion\]'/);
    assert.match(emailServiceMigration, /ELSE '{}'::jsonb/);
    assert.match(emailServiceMigration, /DELETE FROM public\."EmailFailureCount"/);
    assert.match(emailServiceMigration, /DELETE FROM public\."NewsletterSubscriber"/);
    assert.doesNotMatch(deletion, /tx\.(?:emailOutbox|emailFailureCount|newsletterSubscriber|emailSuppression)\./);
    assert.match(deletion, /await deleteCurrentUserEmailAddressHistory\(tx\)/);
    assert.doesNotMatch(deletion, /tx\.userEmailAddress\./);
    assert.match(
      deletion,
      /await releaseDirectUploadsForAccount\(\{\s*client: tx,\s*userId: user\.id,\s*\}\)/s,
    );
    assert.doesNotMatch(deletion, /tx\.directUpload\./);
  });

  it("scrubs account-linked support and data-request contact fields on account deletion", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const access = source("src/lib/supportRequestAccess.ts");
    const authority = source(supportRequestPreparationMigrationPath());

    assert.match(deletion, /redactSupportRequestsForAccountDeletion\(/);
    assert.doesNotMatch(deletion, /tx\.supportRequest\./);
    assert.match(access, /grainline_support_request_account_deletion_redact_batch/);
    assert.match(authority, /"userId" = NULL/);
    assert.match(authority, /name = NULL/);
    assert.match(authority, /email = 'deleted-account@deleted\.thegrainline\.local'/);
    assert.match(authority, /"orderId" = NULL/);
    assert.match(authority, /"listingId" = NULL/);
    assert.match(authority, /message = '\[Support request removed after account deletion\]'/);
    assert.match(authority, /grainline_account_deletion_redact_text_core/);
  });

  it("does not let one hard provider suppression block account-deletion suppressions for other aliases", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const migration = source(
      emailServiceLeastPrivilegeMigrationPath(),
    );

    assert.match(deletion, /applyEmailServiceAccountDeletion\(tx, \{/);
    assert.match(migration, /suppression\.reason::text = 'MANUAL'/);
    assert.match(migration, /WHERE NOT EXISTS \([\s\S]*suppression\.email = candidate\.email/s);
    assert.match(migration, /ON CONFLICT \(email\) DO NOTHING/);
  });

  it("scrubs authored blog comments on account deletion", () => {
    const deletion = source("src/lib/accountDeletion.ts");

    assert.match(deletion, /tx\.blogComment\.updateMany\(\{\s*where: \{ authorId: user\.id \},\s*data: \{ body: "\[Comment deleted\]", approved: false \},\s*\}\)/s);
  });

  it("scrubs seller listing title and body fields on account deletion", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const access = source("src/lib/listingAccountDeletionAccess.ts");
    const authority = source(listingDomainPreparationMigrationPath());

    assert.match(deletion, /redactListingsForAccountDeletion\(tx,/u);
    assert.doesNotMatch(deletion, /tx\.listing\.updateMany/u);
    assert.match(access, /grainline_listing_account_deletion_redact/u);
    assert.match(authority, /title = 'Deleted listing'/u);
    assert.match(authority, /status = 'HIDDEN'/u);
    assert.match(authority, /"isPrivate" = true/u);
    assert.match(authority, /description = '\[Listing removed\]'/u);
    assert.match(authority, /tags = ARRAY\[\]::text\[\]/u);
    assert.match(authority, /"metaDescription" = NULL/u);
    assert.match(authority, /materials = ARRAY\[\]::text\[\]/u);
  });

  it("removes retained seller-defined listing variant text on account deletion", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const authority = source(listingDomainPreparationMigrationPath());
    const functionStart = authority.indexOf(
      "CREATE FUNCTION public.grainline_listing_account_deletion_redact(",
    );
    const functionEnd = authority.indexOf(
      "CREATE FUNCTION public.grainline_listing_owner_delete_lock(",
      functionStart,
    );
    const listingRedaction = authority.slice(functionStart, functionEnd);
    const variantDeleteStart = listingRedaction.indexOf(
      'DELETE FROM public."ListingVariantGroup"',
    );
    const listingUpdateStart = listingRedaction.indexOf(
      'UPDATE public."Listing" AS listing',
      variantDeleteStart,
    );

    assert.doesNotMatch(deletion, /tx\.listingVariantGroup\.deleteMany/u);
    assert.ok(variantDeleteStart > -1, "account deletion authority must remove seller variant groups");
    assert.ok(
      listingUpdateStart > variantDeleteStart,
      "variant text should be removed before retained listing rows are scrubbed",
    );
    assert.match(
      listingRedaction.slice(variantDeleteStart, listingUpdateStart),
      /listing\."sellerId" = source_seller_profile_id/u,
    );
  });

  it("scrubs maker verification personal details and reviewer linkage", () => {
    const deletion = source("src/lib/accountDeletion.ts");

    const verificationUpdateStart = deletion.indexOf("await redactOwnerMakerVerificationForDeletion(tx, now);");
    const verificationUpdateEnd = deletion.indexOf("await tx.follow.deleteMany", verificationUpdateStart);
    const verificationUpdate = deletion.slice(verificationUpdateStart, verificationUpdateEnd);

    assert.ok(verificationUpdateStart > -1, "account deletion must invoke maker verification redaction");
    assert.match(verificationUpdate, /redactOwnerMakerVerificationForDeletion\(tx, now\)/);
    const authority = source(
      process.env.MAKER_VERIFICATION_PREPARATION_MIGRATION_PATH?.trim()
        || "prisma/migrations/20261028040000_prepare_maker_verification_authorities/migration.sql",
    );
    for (const pattern of [
      /"craftDescription" = '\[Deleted\]'/,
      /"guildMasterCraftBusiness" = NULL/,
      /"yearsExperience" = 0/,
      /"portfolioUrl" = NULL/,
      /status = 'REJECTED'/,
      /"reviewedById" = NULL/,
      /"reviewNotes" = NULL/,
      /"appliedAt" = p_applied_at/,
      /"reviewedAt" = NULL/,
    ]) assert.match(authority, pattern);
  });

  it("redacts account identifiers from admin audit reasons as well as metadata", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const preparation = source(adminAuditLogPreparationMigrationPath());
    const referenceStart = deletion.indexOf(
      "const accountAuditReferenceValues = normalizedSensitiveValues",
    );
    const referenceEnd = deletion.indexOf("]);", referenceStart);
    const referenceBlock = deletion.slice(referenceStart, referenceEnd);
    const auditNeedlesStart = deletion.indexOf(
      "const accountAuditSensitiveValues = normalizedSensitiveValues",
    );
    const auditNeedlesEnd = deletion.indexOf("]);", auditNeedlesStart);
    const auditNeedlesBlock = deletion.slice(auditNeedlesStart, auditNeedlesEnd);

    assert.ok(referenceStart > -1);
    assert.match(referenceBlock, /user\.id/);
    assert.match(referenceBlock, /user\.clerkId/);
    assert.match(referenceBlock, /user\.sellerProfile\?\.id/);
    assert.doesNotMatch(referenceBlock, /email|name|city|state|postal/i);
    assert.ok(auditNeedlesStart > -1);
    assert.match(
      deletion,
      /ACCOUNT_DELETION_MIN_AUDIT_REDACTION_VALUE_LENGTH = 3/,
    );
    assert.match(
      deletion.slice(auditNeedlesStart, auditNeedlesEnd + 160),
      /Array\.from\(value\)\.length >= ACCOUNT_DELETION_MIN_AUDIT_REDACTION_VALUE_LENGTH/,
    );
    assert.doesNotMatch(
      auditNeedlesBlock,
      /shippingCity|shippingState|shippingPostalCode|sellerProfile\?\.(?:city|state|shipFromCity|shipFromState|shipFromPostal|tagline)/,
    );
    assert.match(deletion, /adminAuditLogAccountDeletionCandidates/);
    assert.match(preparation, /jsonb_path_exists\(/);
    assert.match(preparation, /@ == \$account_reference/);
    assert.doesNotMatch(deletion, /collectAuditLogsBySensitiveMetadata/);
    assert.doesNotMatch(deletion, /position\(\$\{normalized\} in lower\(metadata::text\)\)/);
    assert.match(
      deletion,
      /redactAccountDeletionText\(candidate\.reason, sensitiveValues, undefined, 1000\)/,
    );
    assert.match(deletion, /expectedMetadataSha256: candidate\.metadataSha256/);
    assert.match(deletion, /buildAccountDeletionAuditJsonPatches/);
    assert.match(deletion, /expectedReasonSha256: candidate\.reasonSha256/);
    assert.match(deletion, /metadataSha256: log\.metadataSha256/);
    assert.match(deletion, /reasonSha256: log\.reasonSha256/);
    assert.doesNotMatch(
      source("src/lib/accountDeletionSideEffects.ts"),
      /sensitiveValues:/,
    );
  });

  it("resets retained deleted-account role while keeping deleted accounts blocked", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const authority = source(
      "prisma/migrations/20261006020000_prepare_user_account_deletion_authorities/migration.sql",
    );

    const userUpdateStart = deletion.indexOf("await finalizeUserAccountDeletion");

    assert.ok(userUpdateStart > -1, "account deletion must anonymize the retained user row");
    assert.match(authority, /role = 'USER'::public\."Role"/);
    assert.match(authority, /banned = true/);
    assert.match(authority, /"deletedAt" = changed_at/);
  });

  it("allocates collision-safe deleted-account blog archive slugs", () => {
    const deletion = source("src/lib/accountDeletion.ts");
    const exportRoute = source("src/app/api/account/export/route.ts");

    assert.match(deletion, /function deletedAccountBlogSlug\(postId: string, collisionIndex = 0\)/);
    assert.match(deletion, /`deleted-\$\{postId\}-\$\{collisionIndex\}`/);
    assert.match(deletion, /async function deletedAccountAvailableBlogSlug\(postId: string\)/);
    assert.match(deletion, /tx\.blogPost\.findUnique\(\{\s*where: \{ slug \}/s);
    assert.match(deletion, /const archivedSlug = await deletedAccountAvailableBlogSlug\(post\.id\)/);
    assert.match(deletion, /materialDisclosure: null/);
    assert.match(exportRoute, /materialDisclosure: true/);
    assert.doesNotMatch(deletion, /slug: `deleted-\$\{post\.id\}`/);
  });
});
