import { featuredMigration, mailMigration, preferenceMigration, noticeMigration, supportExportMigration, staffTicketMigration, refundLookupMigration, reviewedRefundSources, reviewedShippingSources, shippingMigrations } from "./helpers/reviewed-shipping-sources.mjs";
import assert from "node:assert/strict";
import { refundHistoryMigration, reviewedShopSources } from "./helpers/reviewed-refund-history-sources.mjs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import pg from "pg";
import { proveRefundLookup } from "../tools/database-full-chain/scenarios/refund-lookup.mjs";
import { proveStaffTicketReader } from "../tools/database-full-chain/scenarios/staff-ticket-reader.mjs";
import { proveSupportExportReader } from "../tools/database-full-chain/scenarios/support-export-reader.mjs";
import { proveReviewReplyNotice, proveReviewReplyPreferences } from "../tools/database-full-chain/scenarios/review-reply-preferences.mjs";
import { provePrivateMessageAttachments } from "../tools/database-full-chain/scenarios/private-message-attachments.mjs";
import { proveUsabilityReadProjections } from "../tools/database-full-chain/scenarios/usability-read-projections.mjs";

import {
  assertDisposablePostgresTarget,
  createPostgresAdapter,
} from "../tools/database-full-chain/postgres/adapter.mjs";
import { createCiRoleScriptCallbacks } from "../tools/database-full-chain/scenarios/ci-role-scripts.mjs";
import {
  applyFullMigrationChain,
  findRepositoryRoot,
  listMigrationArtifacts,
  sha256,
} from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import {
  assertSellerProfilePrivateLayout,
  seedSellerProfilePrivateFixture,
} from "../tools/database-full-chain/scenarios/seller-profile-private-fixture.mjs";
import {
  proveImmutableRefundRepair,
  proveOrderRefund648Inventory,
} from "../tools/database-full-chain/scenarios/order-refund-immutable-event.mjs";
import { proveBlockedPairPaidCheckoutCompletion } from "../tools/database-full-chain/scenarios/paid-checkout-block-race.mjs";
import { proveBlockedCheckoutRefundRecovery } from "../tools/database-full-chain/scenarios/blocked-checkout-refund-recovery.mjs";
import {
  proveCaseRefundRecoveryFindings,
  seedHistoricalAmbiguousMarkerDamage,
} from "../tools/database-full-chain/scenarios/case-refund-recovery.mjs";
import {
  proveDisputeFirstEventCaseCorrection,
  seedDisputeFirstEventPredecessorGap,
} from "../tools/database-full-chain/scenarios/dispute-first-event-case.mjs";
import { proveSellerProfilePublicMapAuthority } from "../tools/database-full-chain/scenarios/seller-profile-public-map.mjs";
import { proveSellerProfilePublicProfileAuthority } from "../tools/database-full-chain/scenarios/seller-profile-public-profile.mjs";
import { proveSellerProfilePublicFavoriteTarget } from "../tools/database-full-chain/scenarios/seller-profile-public-favorite-target.mjs";
import { proveSellerProfilePublicReviewVoteTarget } from "../tools/database-full-chain/scenarios/seller-profile-public-review-vote-target.mjs";
import { proveReviewVoteAuthorities } from "../tools/database-full-chain/scenarios/review-vote-authorities.mjs";
import { proveListingDomainOwnerMutations } from "../tools/database-full-chain/scenarios/listing-domain-owner-mutations.mjs";
import { proveListingDomainDetailAuthorities } from "../tools/database-full-chain/scenarios/listing-domain-detail-authorities.mjs";
import { proveListingDomainPublicCatalog } from "../tools/database-full-chain/scenarios/listing-domain-public-catalog.mjs";
import { proveListingDomainStaffReferences } from "../tools/database-full-chain/scenarios/listing-domain-staff-references.mjs";
import { proveListingDomainReviewHistory } from "../tools/database-full-chain/scenarios/listing-domain-review-history.mjs";
import { proveServiceReferenceLeastPrivilege } from "../tools/database-full-chain/scenarios/service-reference-least-privilege.mjs";
import { proveSellerProfileActorReviewListingTarget } from "../tools/database-full-chain/scenarios/seller-profile-actor-review-listing-target.mjs";
import { proveSellerProfileReportResourceTarget } from "../tools/database-full-chain/scenarios/seller-profile-report-resource-target.mjs";
import { proveSellerProfileParticipantConversationListingTarget } from "../tools/database-full-chain/scenarios/seller-profile-participant-conversation-listing-target.mjs";
import { proveSellerProfileConversationContextListing } from "../tools/database-full-chain/scenarios/seller-profile-conversation-context-listing.mjs";
import { proveSellerProfilePublicFollowerListingTarget } from "../tools/database-full-chain/scenarios/seller-profile-public-follower-listing-target.mjs";
import { proveSellerProfilePublicListingCards } from "../tools/database-full-chain/scenarios/seller-profile-public-listing-cards.mjs";
import { proveSellerProfileListingDetailAuthorities } from "../tools/database-full-chain/scenarios/seller-profile-listing-detail-authorities.mjs";
import { proveSellerProfileSimilarListingCandidates } from "../tools/database-full-chain/scenarios/seller-profile-similar-listing-candidates.mjs";
import { proveSellerProfileQualityScoreAuthorities } from "../tools/database-full-chain/scenarios/seller-profile-quality-score-authorities.mjs";
import { proveSellerProfilePublicVisibilityMirrors } from "../tools/database-full-chain/scenarios/seller-profile-public-visibility-mirrors.mjs";
import { proveSellerProfilePublicBlogAuthorSitemap } from "../tools/database-full-chain/scenarios/seller-profile-public-blog-author-sitemap.mjs";
import { proveSellerProfileOwnerFollowExport } from "../tools/database-full-chain/scenarios/seller-profile-owner-follow-export.mjs";
import { proveSellerProfilePublicRecentlyViewedListings } from "../tools/database-full-chain/scenarios/seller-profile-public-recently-viewed-listings.mjs";
import { proveSellerProfileOwnerReviewReply } from "../tools/database-full-chain/scenarios/seller-profile-owner-review-reply.mjs";
import { proveSellerProfilePublicCommissionInterestAuthority } from "../tools/database-full-chain/scenarios/seller-profile-public-commission-interest.mjs";
import { proveCommissionDomainPreparedAuthorities } from "../tools/database-full-chain/scenarios/commission-domain-authorities.mjs";
import { proveSellerProfileOwnerGuildApplicationAuthority } from "../tools/database-full-chain/scenarios/seller-profile-owner-guild-application.mjs";
import { proveMakerVerificationPreparedAuthorities } from "../tools/database-full-chain/scenarios/maker-verification-authorities.mjs";
import { proveSellerProfileOwnerBootstrapAuthority } from "../tools/database-full-chain/scenarios/seller-profile-owner-bootstrap.mjs";
import { proveSellerProfileStaffReportTargetsAuthority } from "../tools/database-full-chain/scenarios/seller-profile-staff-report-targets.mjs";
import { proveSellerProfileStaffBroadcastTargets } from "../tools/database-full-chain/scenarios/seller-profile-staff-broadcast-targets.mjs";
import { proveSellerProfileStaffVerificationTarget } from "../tools/database-full-chain/scenarios/seller-profile-staff-verification-target.mjs";
import { proveSellerProfileStaffFeatureTransition } from "../tools/database-full-chain/scenarios/seller-profile-staff-feature-transition.mjs";
import { proveSellerProfileStaffListingReviewTransition } from "../tools/database-full-chain/scenarios/seller-profile-staff-listing-review-transition.mjs";
import { proveSellerProfileTransactionStates } from "../tools/database-full-chain/scenarios/seller-profile-transaction-states.mjs";
import { proveSellerProfileAccountDeletionMediaAuthority } from "../tools/database-full-chain/scenarios/seller-profile-account-deletion-media.mjs";
import { proveSellerProfileOwnerFeaturedListingToggle } from "../tools/database-full-chain/scenarios/seller-profile-owner-featured-listing-toggle.mjs";
import { proveSellerProfileOwnerAuxiliaryUpdates } from "../tools/database-full-chain/scenarios/seller-profile-owner-auxiliary-updates.mjs";
import { proveSellerProfileOwnerOnboardingState } from "../tools/database-full-chain/scenarios/seller-profile-owner-onboarding-state.mjs";
import { proveSellerProfileOwnerDashboardStates } from "../tools/database-full-chain/scenarios/seller-profile-owner-dashboard-states.mjs";
import { proveSellerProfileOwnerProfileEditor } from "../tools/database-full-chain/scenarios/seller-profile-owner-profile-editor.mjs";
import { proveSellerProfileSavedListingAuthority } from "../tools/database-full-chain/scenarios/seller-profile-saved-listing.mjs";
import {
  proveSellerProfileSavedBlogPostAuthority,
  proveSellerProfileSavedBlogPostRollback,
} from "../tools/database-full-chain/scenarios/seller-profile-saved-blog-post.mjs";
import { proveSellerProfileBlockFollowCleanup } from "../tools/database-full-chain/scenarios/seller-profile-block-follow-cleanup.mjs";
import { proveSellerProfileFoundingMakerGrant } from "../tools/database-full-chain/scenarios/seller-profile-founding-maker-grant.mjs";
import { proveSellerProfileMetricsIdentity } from "../tools/database-full-chain/scenarios/seller-profile-metrics-identity.mjs";
import { proveSellerProfileServiceIdentities } from "../tools/database-full-chain/scenarios/seller-profile-service-identities.mjs";
import { proveSellerProfileRetainedAuthorityGaps } from "../tools/database-full-chain/scenarios/seller-profile-retained-authority-gaps.mjs";
import { proveSellerProfilePolicylessEnable } from "../tools/database-full-chain/scenarios/seller-profile-enable.mjs";
import { proveSupportRequestAuthorities } from "../tools/database-full-chain/scenarios/support-request-authorities.mjs";
import {
  EMAIL_SUPPRESSION_RECOVERY_MIGRATION,
  proveHistoricalResendFailureSuppressionRepair,
  proveStoredResendSuppressionOrdering,
  seedHistoricalResendFailureSuppressions,
} from "../tools/database-full-chain/scenarios/email-suppression-recovery.mjs";
import {
  CART_CARTITEM_RLS_MIGRATION,
  proveCartCartItemPredecessorExposure,
  proveCartCartItemRlsAuthorities,
  seedCartCartItemPredecessorFixture,
} from "../tools/database-full-chain/scenarios/cart-cartitem-rls.mjs";
import { proveEmailServiceDeliveryLedger } from
  "../tools/database-full-chain/scenarios/email-service-delivery-ledger.mjs";
import {
  EMAIL_PROVIDER_DELETION_FENCE_MIGRATION,
  prepareHistoricalEmailProviderDeletionFenceUpgrade,
  proveEmailProviderDeletionFence,
  seedHistoricalEmailProviderDeletionFenceRows,
} from "../tools/database-full-chain/scenarios/email-provider-deletion-fence.mjs";
import { proveEmailProviderEligibilityFence } from
  "../tools/database-full-chain/scenarios/email-provider-eligibility-fence.mjs";
import {
  EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION,
  EMAIL_SERVICE_LEAST_PRIVILEGE_EMERGENCY_ROLLBACK_MARKER,
  EMAIL_SERVICE_LEAST_PRIVILEGE_PREPARATION_MIGRATION,
  proveEmailServiceLeastPrivilegeActivation,
  proveEmailServiceLeastPrivilegeAuthorities,
  proveEmailServiceLeastPrivilegeRollback,
  seedEmailServiceLeastPrivilegePredecessor,
} from "../tools/database-full-chain/scenarios/email-service-least-privilege.mjs";
import {
  STOCK_NOTIFICATION_PREPARATION_MIGRATION,
  STOCK_NOTIFICATION_RLS_MIGRATION,
  proveStockNotificationPredecessorBlockGap,
  proveStockNotificationPreparedAuthorities,
  proveStockNotificationRlsAuthorities,
  proveStockNotificationRlsRollback,
  seedStockNotificationPredecessorFixture,
} from "../tools/database-full-chain/scenarios/stock-notification-authorities.mjs";
import {
  FAVORITE_PREPARATION_MIGRATION,
  FAVORITE_RLS_MIGRATION,
  proveFavoritePredecessorGap,
  proveFavoritePreparedAuthorities,
  proveFavoriteProvisioningRejectsPolicylessPartial,
  proveFavoriteRlsAuthorities,
  proveFavoriteRlsRollback,
  seedFavoritePredecessorFixture,
} from "../tools/database-full-chain/scenarios/favorite-authorities.mjs";
import {
  FOLLOW_PREPARATION_MIGRATION,
  FOLLOW_RLS_MIGRATION,
  proveFollowPredecessorCompatibility,
  proveFollowPreparedAuthorities,
  proveFollowRlsAuthorities,
  proveFollowRlsRollback,
  seedFollowPredecessorFixture,
} from "../tools/database-full-chain/scenarios/follow-authorities.mjs";
import {
  BLOCK_PREPARATION_MIGRATION,
  BLOCK_RLS_MIGRATION,
  proveBlockPreparedAuthorities,
  proveBlockRlsAuthorities,
  proveBlockRlsRollback,
} from "../tools/database-full-chain/scenarios/block-authorities.mjs";
import {
  proveUserReportPreparedAuthorities,
  proveUserReportRlsAuthorities,
  proveUserReportRlsRollback,
  seedUserReportPredecessorFixture,
  USER_REPORT_PREPARATION_MIGRATION,
  USER_REPORT_RLS_MIGRATION,
} from "../tools/database-full-chain/scenarios/user-report-authorities.mjs";
import {
  SELLER_FAQ_PREPARATION_MIGRATION,
  SELLER_FAQ_RLS_MIGRATION,
  proveSellerFaqPreparedAuthorities,
  proveSellerFaqRlsAuthorities,
  proveSellerFaqRlsRollback,
} from "../tools/database-full-chain/scenarios/seller-faq-authorities.mjs";
import { inspectSellerProfilePublicPreparationProduction } from "../scripts/seller-profile-public-preparation-production-inspect.mjs";
import { inspectOwnerTableRlsActivationProduction } from "../scripts/owner-table-rls-activation-production-inspect.mjs";
import { inspectPrivateTablePreparationProduction } from "../scripts/private-table-preparation-production-inspect.mjs";
import { inspectPrivateTableRlsActivationProduction } from "../scripts/private-table-rls-activation-production-inspect.mjs";
import { inspectPrivilegeReleaseProduction } from "../scripts/privilege-release-production-inspect.mjs";
import {
  SELLER_PROFILE_PUBLIC_ENABLE,
  SELLER_PROFILE_PUBLIC_PREPARATIONS,
} from "../scripts/seller-profile-public-preparation-manifest.mjs";
import { SELLER_PROFILE_FORCE } from
  "../scripts/seller-profile-force-production-inspect.mjs";
import { CASE_REFUND_FOLLOWUP_MIGRATION } from "../scripts/build-case-refund-followup-correction.mjs";
import { DISPUTE_FIRST_EVENT_CASE_MIGRATION } from "../scripts/build-dispute-first-event-case-correction.mjs";

const proofDatabaseUrl = process.env.DATABASE_FULL_CHAIN_PROOF_DATABASE_URL;
const expectedPostgresMajor = process.env.DATABASE_FULL_CHAIN_POSTGRES_MAJOR?.trim() || "16";
const PRIVATE_TABLE_ACTIVATION_RELEASES = new Map([
  ["20261028050000_activate_favorite_rls", "favorite_v1"],
  ["20261028060000_activate_follow_rls", "follow_v1"],
  ["20261028070000_activate_review_vote_rls", "review_vote_v1"],
  ["20261028080000_activate_maker_verification_rls", "maker_verification_v1"],
  [BLOCK_RLS_MIGRATION, "block_v1"],
  [USER_REPORT_RLS_MIGRATION, "user_report_v1"],
  [SELLER_FAQ_RLS_MIGRATION, "seller_faq_v1"],
  ["20261102060000_activate_listing_domain_rls", "listing_domain_v1"],
  ["20261113020000_activate_commission_domain_rls", "commission_domain_v1"],
  ["20261102020000_activate_admin_audit_log_rls", "admin_audit_log_v1"],
]);

// Both disposable CI jobs apply these sources only after the refund readers pass.
function stageLabelSuccessors(all, directory) {
  const predecessors = reviewedRefundSources(all);
  const root = join(directory, "labels");
  const sources = all.slice(predecessors.length);
  for (const { name, sql, checksum } of sources) {
    assert.equal(sha256(sql), checksum);
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "migration.sql"), sql, { flag: "wx" });
  }
  return { predecessors, root, sources };
}

async function proveLabelSuccessors(client, chain, labels) {
  const receipts = async () => (await client.query(`
    SELECT migration_name AS name, checksum,
      finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count = 1 AS ok
    FROM public._prisma_migrations WHERE migration_name = ANY($1::text[]) ORDER BY migration_name
  `, [shippingMigrations])).rows;
  assert.deepEqual(await receipts(), []);
  assert.ok(["16", "17"].includes(expectedPostgresMajor));
  const result = await applyFullMigrationChain({ ...chain, migrationRoot: labels.root });
  assert.deepEqual(result.applied, shippingMigrations);
  assert.deepEqual(result.roleConvergenceRetries, []);
  assert.deepEqual(result.deviations, []);
  const privateStorage = await client.query(`
    SELECT c.relname, c.relrowsecurity AND c.relforcerowsecurity AS forced,
      EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = c.oid) AS policy,
      EXISTS (
        SELECT FROM pg_roles r WHERE r.rolname IN
          ('grainline_app_runtime', 'grainline_staff_read_runtime', 'grainline_account_deletion_runtime')
          AND (has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR has_any_column_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
      ) AS access
    FROM pg_class c WHERE c.oid IN ('public.db1_label_dispatch'::regclass, 'postage965.picker'::regclass)
    ORDER BY c.relname
  `);
  assert.deepEqual(privateStorage.rows, ["db1_label_dispatch", "picker"].map(relname =>
    ({ relname, forced: true, policy: false, access: false })));
  assert.deepEqual(await receipts(), labels.sources.map(({ name, checksum }) => ({ name, checksum, ok: true })));
}

// Repeat the same seller actions against both writer bodies in disposable CI.
async function proveFeaturedSelection(client, { retainsUnavailable }) {
  const actor = "full_chain_featured_owner";
  const shop = "full_chain_featured_shop";
  const choices = Array.from({ length: 6 }, (_, index) => `featured_pick_${index}`);
  const [, sold, removed] = choices;
  const extra = "featured_pick_extra";
  const selected = async () => (await client.query(
    'SELECT "featuredListingIds" FROM public."SellerProfile" WHERE id = $1', [shop],
  )).rows[0].featuredListingIds;
  const add = { applied: true, featured: true };
  const remove = { applied: true, featured: false };
  const refuse = { applied: false, featured: false };
  const toggle = async (id, expected) => {
    // Functional check on disposable CI. Runtime login and grants are verified separately.
    await client.query("SELECT set_config('app.user_id', $1, true)", [actor]);
    const { rows } = await client.query(
      "SELECT * FROM public.grainline_seller_owner_featured_listing_toggle($1, $2)", [shop, id],
    );
    assert.deepEqual(rows, [expected], id);
  };
  await client.query("BEGIN");
  try {
    await client.query(`
      INSERT INTO public."User" (id, "clerkId", email, name, role, banned, "createdAt", "updatedAt")
      VALUES ($1, 'user_test_featured_actor', 'featured-owner@example.test', 'Featured owner', 'USER', false, now(), now())
    `, [actor]);
    await client.query(`
      INSERT INTO public."SellerProfile" (id, "userId", "ownerAccountActive", "displayName",
        "displayNameNormalized", "createdAt", "updatedAt", "chargesEnabled", "stripeAccountSupported", "vacationMode")
      VALUES ($1, $2, true, 'Featured shop', 'featured shop', now(), now(), true, true, false)
    `, [shop, actor]);
    await client.query(`
      INSERT INTO public."Listing" (id, "sellerId", title, description, "priceCents", status,
        "listingType", "stockQuantity", "isPrivate", "createdAt", "updatedAt")
      SELECT id, $1, 'Bowl', 'Featured selection', 1200, 'ACTIVE', 'IN_STOCK', 2, false, now(), now()
      FROM unnest($2::text[]) AS picks(id)
    `, [shop, [...choices, extra]]);
    for (const id of choices) await toggle(id, add);
    assert.deepEqual(await selected(), choices);

    await client.query(`
      UPDATE public."Listing" SET status = 'SOLD_OUT', "stockQuantity" = 0 WHERE id = $1
    `, [sold]);
    // The old writer silently displaced the sold-out pick with a seventh choice.
    await toggle(extra, retainsUnavailable ? refuse : add);
    const pruned = [...choices.filter((id) => id !== sold), extra];
    assert.deepEqual(await selected(), retainsUnavailable ? choices : pruned);

    await client.query('UPDATE public."SellerProfile" SET "vacationMode" = true WHERE id = $1', [shop]);
    await toggle(removed, remove);
    const kept = choices.filter((id) => id !== removed);
    assert.deepEqual(await selected(), retainsUnavailable ? kept : []);
    if (retainsUnavailable) {
      await toggle(extra, refuse);
      await client.query('UPDATE public."SellerProfile" SET "vacationMode" = false WHERE id = $1', [shop]);
      await toggle(extra, add);
      const restocked = await client.query(`
        UPDATE public."Listing" SET status = 'ACTIVE', "stockQuantity" = 2 WHERE id = $1
        RETURNING "sellerPubliclyOrderable"
      `, [sold]);
      assert.deepEqual(restocked.rows, [{ sellerPubliclyOrderable: true }]);
      assert.deepEqual(await selected(), [...kept, extra]);
    }
  } finally {
    await client.query("ROLLBACK");
  }
}

async function proveFeaturedSuccessor(client, chain, featured) {
  const posture = async () => {
    const { rows } = await client.query(`
      SELECT encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') AS body,
        to_jsonb(p) - 'prosrc' AS metadata, p.proowner = current_user::regrole AS owned,
        has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE') AS app,
        has_function_privilege('grainline_staff_read_runtime', p.oid, 'EXECUTE') AS staff,
        has_function_privilege('grainline_account_deletion_runtime', p.oid, 'EXECUTE') AS deletion,
        (SELECT jsonb_agg(jsonb_build_array(c.oid, c.relowner, c.relacl, c.relrowsecurity,
          c.relforcerowsecurity) ORDER BY c.oid) FROM pg_class c WHERE c.relnamespace='public'::regnamespace) AS tables,
        (SELECT jsonb_agg(to_jsonb(pol) ORDER BY pol.oid) FROM pg_policy pol) AS policies,
        (SELECT jsonb_agg(jsonb_build_array(a.attrelid, a.attnum, a.attacl) ORDER BY a.attrelid, a.attnum)
          FROM pg_attribute a WHERE a.attacl IS NOT NULL) AS columns,
        (SELECT jsonb_agg(jsonb_build_array(f.oid, f.proowner, f.proacl) ORDER BY f.oid)
          FROM pg_proc f WHERE f.pronamespace='public'::regnamespace) AS functions
      FROM pg_proc p WHERE p.oid='public.grainline_seller_owner_featured_listing_toggle(text,text)'::regprocedure
    `);
    assert.equal(rows.length, 1);
    const { owned, app, staff, deletion } = rows[0];
    assert.deepEqual({ owned, app, staff, deletion }, { owned: true, app: true, staff: false, deletion: false });
    return rows[0];
  };
  const prefix = async () => (await client.query(`
    SELECT to_jsonb(m)::text AS receipt FROM public._prisma_migrations m WHERE migration_name <> $1 ORDER BY id
  `, [featuredMigration])).rows;
  const receipts = async () => (await client.query(`
    SELECT checksum, finished_at >= started_at AND rolled_back_at IS NULL AND logs IS NULL
      AND applied_steps_count = 1 AS ok FROM public._prisma_migrations WHERE migration_name = $1
  `, [featuredMigration])).rows;
  const prior = await prefix();
  assert.equal(prior.length, 478);
  assert.deepEqual(await receipts(), []);
  const before = await posture();
  assert.equal(before.body, "e0cb4aaf6a8e4ae73d0b43c4e033f45387261a51489c00d2ca89e2079ea064d5");
  await proveFeaturedSelection(client, { retainsUnavailable: false });
  const result = await applyFullMigrationChain({ ...chain, migrationRoot: featured.root });
  assert.deepEqual(result.applied, [featuredMigration]);
  assert.deepEqual(result.roleConvergenceRetries, []);
  assert.deepEqual(result.deviations, []);
  assert.deepEqual(await receipts(), [{ checksum: featured.checksum, ok: true }]);
  assert.deepEqual(await prefix(), prior);
  assert.deepEqual(await posture(), {
    ...before, body: "eaf645fa096f119924effdc7629775af1943cb41b10db099bb23c172568c7d10",
  });
  await proveFeaturedSelection(client, { retainsUnavailable: true });
}

async function proveMailSuccessor(client, chain, mail) {
  const prefix = async () => (await client.query(`
    SELECT to_jsonb(m)::text AS receipt FROM public._prisma_migrations m WHERE migration_name <> $1 ORDER BY id
  `, [mailMigration])).rows;
  const receipts = async () => (await client.query(`
    SELECT checksum, finished_at >= started_at AND rolled_back_at IS NULL AND logs IS NULL
      AND applied_steps_count = 1 AS ok FROM public._prisma_migrations WHERE migration_name = $1
  `, [mailMigration])).rows;
  const prior = await prefix();
  assert.equal(prior.length, 479);
  assert.deepEqual(await receipts(), []);
  const result = await applyFullMigrationChain({ ...chain, migrationRoot: mail.root });
  assert.deepEqual(result.applied, [mailMigration]);
  assert.deepEqual(result.roleConvergenceRetries, []);
  assert.deepEqual(result.deviations, []);
  assert.deepEqual(await receipts(), [{ checksum: mail.checksum, ok: true }]);
  assert.deepEqual(await prefix(), prior);
}

// Both historical postflights and the email rollback require the original functions.
// Stage each reviewed successor separately after stock and seller-list privacy.
function stageShopRemoval(root, directory) {
  const all = listMigrationArtifacts(root);
  const name = "20261230120000_correct_shop_update_removal";
  if (!all.some((entry) => entry.name === name)) {
    assert.ok(!all.some((entry) => [refundHistoryMigration, ...shippingMigrations, featuredMigration, mailMigration, preferenceMigration, noticeMigration, supportExportMigration, staffTicketMigration, refundLookupMigration].includes(entry.name)));
    return;
  }
  const labels = stageLabelSuccessors(reviewedShippingSources(all), directory);
  const stage = ({ name, sql, checksum }, folder) => {
    const root = join(directory, folder);
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "migration.sql"), sql, { flag: "wx" });
    return { root, name, checksum };
  };
  const featured = stage(all.at(-7), "featured");
  const mail = stage(all.at(-6), "mail");
  const preferences = stage(all.at(-5), "preferences");
  const notice = stage(all.at(-4), "notice");
  const supportExport = stage(all.at(-3), "support-export");
  const staffTicket = stage(all.at(-2), "staff-ticket");
  const refundLookup = stage(all.at(-1), "refund-lookup");
  const sources = reviewedShopSources(all);
  const refund = join(directory, "refund");
  assert.equal(sources.length, 475);
  assert.equal(sources.at(-1).name, name);
  assert.equal(sources.at(-1).checksum, "bed6510fe73a95357a993dca15eea6fa10ed65f23d9698ef15a36e36d3ab97eb");
  const manifest = sources.slice(0, -1).map((m) => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(manifest), "a738c41ed3f9f98093c64c1a7ea5ed2763dc47094ab2ddd088f657eff8064888");
  const prior = join(directory, "prior");
  const tail = join(directory, "shop");
  for (const migration of labels.predecessors) {
    const parent = migration.name === refundHistoryMigration ? refund : migration.name === name ? tail : prior;
    const dir = join(parent, migration.name);
    mkdirSync(dir, { recursive: true });
    assert.equal(sha256(migration.sql), migration.checksum);
    writeFileSync(join(dir, "migration.sql"), migration.sql, { flag: "wx" });
  }
  return { prior, tail, sources, labels, featured, mail, preferences, notice, supportExport, staffTicket, refundLookup, refund, refundSource: labels.predecessors.at(-1) };
}

async function proveShopRemoval(client, shop, chain, summary) {
  const result = await applyFullMigrationChain({ ...chain, migrationRoot: shop.tail });
  assert.deepEqual(result.roleConvergenceRetries, []);
  assert.deepEqual([...summary.applied, ...result.applied], shop.sources.map((m) => m.name));
  const { name, checksum } = shop.sources.at(-1);
  const ledger = await client.query(`
    SELECT checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count=1 AS ok
    FROM public._prisma_migrations WHERE migration_name=$1
  `, [name]);
  assert.deepEqual(ledger.rows, [{ checksum, ok: true }]);

  const { PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS: readiness } =
    await import("../scripts/private-table-preparation-runtime-readiness.mjs");
  for (const [identity, hash] of [
    ["grainline_admin_audit_append(text, text, text, text, text, jsonb)", "980d7fdc34d77223fbbb901278cf5ee76f67171e2636607a82843b6e0a8c9615"],
    ["grainline_email_outbox_cancel_seller_broadcast(text)", "0427afb517b9ecabbeb93059b4fc723da59384bfe0c5df374badcc1089645eb5"],
  ]) {
    assert.deepEqual(readiness.filter((entry) => entry.identity === identity), [
      { identity, executeRole: "runtime", sourceSha256: hash, sourceSha256s: [hash] },
    ]);
    const { rows } = await client.query(`
      SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') AS hash,
             has_function_privilege('grainline_app_runtime', oid, 'EXECUTE') AS executable
      FROM pg_catalog.pg_proc WHERE oid=pg_catalog.to_regprocedure($1)
    `, [`public.${identity}`]);
    assert.deepEqual(rows, [{ hash, executable: true }], identity);
  }
}

async function startEmailSuppressionAccountDeletionConcurrencyProof(connectionString) {
  const accountDeletionClient = new pg.Client({ connectionString });
  await accountDeletionClient.connect();
  try {
    await accountDeletionClient.query("BEGIN");
    await accountDeletionClient.query(
      "SET LOCAL statement_timeout = '8s'; SET LOCAL lock_timeout = '6s'; SET LOCAL deadlock_timeout = '100ms'",
    );
    await accountDeletionClient.query(
      'LOCK TABLE public."EmailFailureCount" IN ROW EXCLUSIVE MODE',
    );
  } catch (error) {
    await accountDeletionClient.query("ROLLBACK").catch(() => {});
    await accountDeletionClient.end().catch(() => {});
    throw error;
  }

  const completion = (async () => {
    try {
      let sawRecoveryWaiting = false;
      for (let poll = 0; poll < 200; poll += 1) {
        const waiting = await accountDeletionClient.query(`
          SELECT pg_catalog.count(*)::integer AS count
            FROM pg_catalog.pg_locks
           WHERE locktype = 'relation'
             AND relation = 'public."EmailFailureCount"'::regclass
             AND NOT granted
             AND pid <> pg_catalog.pg_backend_pid()
        `);
        if (Number(waiting.rows[0]?.count ?? 0) > 0) {
          sawRecoveryWaiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(
        sawRecoveryWaiting,
        true,
        "C-715 recovery never waited behind the account-deletion first lock",
      );
      await accountDeletionClient.query(
        'LOCK TABLE public."EmailSuppression" IN ROW EXCLUSIVE MODE',
      );
      await accountDeletionClient.query("COMMIT");
      return Object.freeze({
        sawRecoveryWaiting,
        accountDeletionLockOrder: Object.freeze([
          "EmailFailureCount",
          "EmailSuppression",
        ]),
      });
    } catch (error) {
      await accountDeletionClient.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      await accountDeletionClient.end().catch(() => {});
    }
  })();

  return Object.freeze({
    outcome: completion.then(
      (evidence) => Object.freeze({ evidence, error: null }),
      (error) => Object.freeze({ evidence: null, error }),
    ),
  });
}

test(
  `builds the complete migrated schema on PostgreSQL ${expectedPostgresMajor} before seeding current seller-private data`,
  {
    skip: proofDatabaseUrl ? false : "DATABASE_FULL_CHAIN_PROOF_DATABASE_URL is not set",
    timeout: 120_000,
  },
  async () => {
    const client = new pg.Client({ connectionString: proofDatabaseUrl });
    const preparationEvidenceDirectory = mkdtempSync(
      join(tmpdir(), "seller-profile-public-preparation-full-chain-"),
    );
    await client.connect();
    try {
      const identity = (await client.query(`
        SELECT current_user,
               current_database(),
               current_setting('server_version') AS server_version
      `)).rows[0];
      assert.equal(identity.current_user, "ci");
      assert.equal(identity.current_database, "grainline_ci");
      assertDisposablePostgresTarget(proofDatabaseUrl, identity.server_version, {
        expectedMajor: expectedPostgresMajor,
      });

      const repositoryRoot = findRepositoryRoot();
      const adapter = createPostgresAdapter(client);
      const roles = createCiRoleScriptCallbacks();
      let fixture;
      let historicalCaseRefundDamage;
      let historicalDisputeFirstEventGap;
      let historicalResendFailureSuppressions;
      let emailSuppressionConcurrencyProof;
      let emailSuppressionInterruptionProof;
      let cartCartItemFixture;
      let cartCartItemPredecessorEvidence;
      let cartCartItemReadyEvidencePath;
      let historicalEmailProviderDeletionFenceRows;
      let stockNotificationFixture;
      let stockNotificationPredecessorEvidence;
      let stockNotificationPreparationPreflightPath;
      let stockNotificationPreparationPostflightClosed = false;
      let stockNotificationActivationReadyEvidencePath;
      let favoriteFixture;
      let favoritePredecessorEvidence;
      let favoritePreparationPreflightPath;
      let followFixture;
      let followPredecessorEvidence;
      let followPreparationPreflightPath;
      let followPreparationPostflightClosed = false;
      let blockPreparationPreflightPath;
      let blockPreparationPostflightClosed = false;
      let userReportFixture;
      let userReportPreparationPreflightPath;
      let userReportPreparationPostflightClosed = false;
      let sellerFaqPreparationPreflightPath;
      let sellerFaqPreparationPostflightClosed = false;
      let sellerFaqFixture;
      let emailServiceLeastPrivilegeFixture;
      let emailServiceLeastPrivilegePreparationProved = false;
      let emailServiceLeastPrivilegeActivationPreflightPath;
      const privateActivationPreflightPaths = new Map();
      class DisposableOwnerClient extends pg.Client {
        constructor() {
          super({ connectionString: proofDatabaseUrl });
        }
      }
      const shop = stageShopRemoval(repositoryRoot, preparationEvidenceDirectory);
      const chain = {
        adapter,
        repositoryRoot,
        engine: "postgresql",
        bootstrapRoles: roles.bootstrapRoles,
        convergeRoles: roles.convergeRoles,
      };
      const summary = await applyFullMigrationChain({
        ...chain,
        migrationRoot: shop?.prior,
        beforeMigration: async ({ artifact }) => {
          if (artifact.name === SELLER_PROFILE_PUBLIC_PREPARATIONS[0].name) {
            const evidence = await inspectSellerProfilePublicPreparationProduction({
              DIRECT_URL: proofDatabaseUrl,
              SELLER_PROFILE_PREPARATION_EXPECTED_STATE: "ready",
              SELLER_PROFILE_PREPARATION_EVIDENCE_PATH: join(
                preparationEvidenceDirectory,
                "ready.json",
              ),
              SELLER_PROFILE_PREPARATION_RELEASE_COMMIT: "a".repeat(40),
            });
            assert.equal(evidence.state, "ready");
            assert.equal(evidence.pendingCount, 71);
          }
          if (artifact.name === SELLER_PROFILE_PUBLIC_ENABLE.name) {
            const evidence = await inspectSellerProfilePublicPreparationProduction({
              DIRECT_URL: proofDatabaseUrl,
              SELLER_PROFILE_PREPARATION_EXPECTED_STATE: "prepared",
              SELLER_PROFILE_PREPARATION_EVIDENCE_PATH: join(
                preparationEvidenceDirectory,
                "prepared.json",
              ),
              SELLER_PROFILE_PREPARATION_RELEASE_COMMIT: "a".repeat(40),
            });
            assert.equal(evidence.state, "prepared");
            assert.equal(evidence.pendingCount, 0);
          }
          if (artifact.name === SELLER_PROFILE_FORCE.name) {
            await proveSellerProfilePolicylessEnable({
              database: adapter,
              forced: false,
            });
          }
          if (artifact.name === CASE_REFUND_FOLLOWUP_MIGRATION) {
            fixture = await seedSellerProfilePrivateFixture(adapter);
            historicalCaseRefundDamage =
              await seedHistoricalAmbiguousMarkerDamage({
                database: adapter,
                seller: fixture,
                scenarioNamespace: "migration_chain",
              });
          }
          if (artifact.name === DISPUTE_FIRST_EVENT_CASE_MIGRATION) {
            assert.ok(fixture, "seller fixture must exist before #662 predecessor proof");
            historicalDisputeFirstEventGap =
              await seedDisputeFirstEventPredecessorGap({
                database: adapter,
                seller: fixture,
                scenarioNamespace: "migration_chain",
              });
          }
          if (artifact.name === EMAIL_SUPPRESSION_RECOVERY_MIGRATION) {
            historicalResendFailureSuppressions =
              await seedHistoricalResendFailureSuppressions(adapter);
            emailSuppressionConcurrencyProof =
              await startEmailSuppressionAccountDeletionConcurrencyProof(
                proofDatabaseUrl,
              );
            await adapter.executeMigration(artifact.sql, {
              migrationName: `${artifact.name}-committed-before-ledger`,
            });
            const concurrencyOutcome = await emailSuppressionConcurrencyProof.outcome;
            if (concurrencyOutcome.error) throw concurrencyOutcome.error;
            await proveHistoricalResendFailureSuppressionRepair({
              database: adapter,
              fixture: historicalResendFailureSuppressions,
            });
            const ledgerBeforeResolve = await adapter.query(
              `SELECT pg_catalog.count(*)::integer AS count
                 FROM public."_prisma_migrations"
                WHERE migration_name = $1`,
              [EMAIL_SUPPRESSION_RECOVERY_MIGRATION],
            );
            assert.equal(Number(ledgerBeforeResolve.rows[0]?.count ?? -1), 0);
            emailSuppressionInterruptionProof = Object.freeze({
              sqlCommittedWithoutLedger: true,
              concurrency: concurrencyOutcome.evidence,
            });
          }
          if (artifact.name === CART_CARTITEM_RLS_MIGRATION) {
            assert.ok(fixture, "seller fixture must exist before Cart RLS proof");
            cartCartItemReadyEvidencePath = join(
              preparationEvidenceDirectory,
              "cart-cartitem-owner-table-ready.json",
            );
            const ready = await inspectOwnerTableRlsActivationProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                OWNER_TABLE_RLS_RELEASE_ID: "cart_cart_item_v1",
                OWNER_TABLE_RLS_PHASE: "preflight",
                OWNER_TABLE_RLS_EVIDENCE_PATH: cartCartItemReadyEvidencePath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "c".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(ready.state, "ready");
            assert.equal(ready.policies.length, 0);
            assert.equal(ready.serviceFunctions.length, 0);
            cartCartItemFixture = await seedCartCartItemPredecessorFixture({
              database: adapter,
              seller: fixture,
            });
            cartCartItemPredecessorEvidence =
              await proveCartCartItemPredecessorExposure({
                database: adapter,
                fixture: cartCartItemFixture,
              });
          }
          if (artifact.name === EMAIL_PROVIDER_DELETION_FENCE_MIGRATION) {
            assert.ok(fixture, "seller fixture must exist before email fence upgrade proof");
            historicalEmailProviderDeletionFenceRows =
              await seedHistoricalEmailProviderDeletionFenceRows({
                database: adapter,
                seller: fixture,
              });
            await prepareHistoricalEmailProviderDeletionFenceUpgrade({
              database: adapter,
              migrationSql: artifact.sql,
              historical: historicalEmailProviderDeletionFenceRows,
            });
          }
          if (
            artifact.name === EMAIL_SERVICE_LEAST_PRIVILEGE_PREPARATION_MIGRATION
          ) {
            emailServiceLeastPrivilegeFixture =
              await seedEmailServiceLeastPrivilegePredecessor({
                database: adapter,
              });
          }
          if (
            artifact.name === EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION
          ) {
            assert.ok(
              emailServiceLeastPrivilegeFixture,
              "email service predecessor fixture must precede activation",
            );
            await proveEmailServiceLeastPrivilegeAuthorities({
              database: adapter,
              fixture: emailServiceLeastPrivilegeFixture,
            });
            emailServiceLeastPrivilegeActivationPreflightPath = join(
              preparationEvidenceDirectory,
              "email-service-least-privilege-activation-preflight.json",
            );
            const activationPreflight = await inspectPrivilegeReleaseProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                PRIVILEGE_RELEASE_ID: "email_service_v1",
                PRIVILEGE_RELEASE_PHASE: "preflight",
                PRIVILEGE_RELEASE_EVIDENCE_PATH:
                  emailServiceLeastPrivilegeActivationPreflightPath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "8".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(activationPreflight.state, "pending");
            assert.equal(activationPreflight.catalog.posture, "predecessor");
            emailServiceLeastPrivilegePreparationProved = true;
          }
          if (artifact.name === STOCK_NOTIFICATION_PREPARATION_MIGRATION) {
            assert.ok(fixture, "seller fixture must exist before StockNotification proof");
            stockNotificationPreparationPreflightPath = join(
              preparationEvidenceDirectory,
              "stock-notification-preparation-preflight.json",
            );
            const preparationPreflight = await inspectPrivateTablePreparationProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                PRIVATE_TABLE_PREPARATION_RELEASE_ID: "stock_notification_v1",
                PRIVATE_TABLE_PREPARATION_PHASE: "preflight",
                PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH:
                  stockNotificationPreparationPreflightPath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "d".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(preparationPreflight.state, "pending");
            assert.equal(preparationPreflight.catalog.functions.length, 1);
            stockNotificationFixture = await seedStockNotificationPredecessorFixture({
              database: adapter,
              seller: fixture,
            });
            stockNotificationPredecessorEvidence =
              await proveStockNotificationPredecessorBlockGap({
                database: adapter,
                fixture: stockNotificationFixture,
              });
          }
          if (artifact.name === STOCK_NOTIFICATION_RLS_MIGRATION) {
            assert.ok(
              stockNotificationPreparationPreflightPath,
              "StockNotification preparation preflight must precede activation",
            );
            const preparationPostflight =
              await inspectPrivateTablePreparationProduction(
                {
                  DIRECT_URL: proofDatabaseUrl,
                  PRIVATE_TABLE_PREPARATION_RELEASE_ID: "stock_notification_v1",
                  PRIVATE_TABLE_PREPARATION_PHASE: "postflight",
                  PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH: join(
                    preparationEvidenceDirectory,
                    "stock-notification-preparation-postflight.json",
                  ),
                  PRIVATE_TABLE_PREPARATION_PREVIOUS_EVIDENCE_PATH:
                    stockNotificationPreparationPreflightPath,
                  PRODUCTION_MIGRATION_RELEASE_COMMIT: "d".repeat(40),
                },
                { Client: DisposableOwnerClient, rootDir: repositoryRoot },
              );
            assert.equal(preparationPostflight.state, "applied");
            assert.equal(preparationPostflight.catalog.functions.length, 9);
            stockNotificationPreparationPostflightClosed = true;
            stockNotificationActivationReadyEvidencePath = join(
              preparationEvidenceDirectory,
              "stock-notification-activation-ready.json",
            );
            const activationReady = await inspectOwnerTableRlsActivationProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                OWNER_TABLE_RLS_RELEASE_ID: "stock_notification_v1",
                OWNER_TABLE_RLS_PHASE: "preflight",
                OWNER_TABLE_RLS_EVIDENCE_PATH:
                  stockNotificationActivationReadyEvidencePath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "e".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(activationReady.state, "ready");
            assert.equal(activationReady.policies.length, 0);
            assert.equal(activationReady.retainedFunctions.length, 10);
          }
          if (artifact.name === FAVORITE_PREPARATION_MIGRATION) {
            assert.ok(fixture, "seller fixture must exist before Favorite proof");
            favoritePreparationPreflightPath = join(
              preparationEvidenceDirectory,
              "favorite-preparation-preflight.json",
            );
            const favoritePreflight = await inspectPrivateTablePreparationProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                PRIVATE_TABLE_PREPARATION_RELEASE_ID: "favorite_v1",
                PRIVATE_TABLE_PREPARATION_PHASE: "preflight",
                PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH:
                  favoritePreparationPreflightPath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "f".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(favoritePreflight.state, "pending");
            assert.equal(favoritePreflight.catalog.functions.length, 0);
            favoriteFixture = await seedFavoritePredecessorFixture({
              database: adapter,
              seller: fixture,
            });
            favoritePredecessorEvidence = await proveFavoritePredecessorGap({
              database: adapter,
              fixture: favoriteFixture,
            });
          }
          if (artifact.name === FOLLOW_PREPARATION_MIGRATION) {
            assert.ok(fixture, "seller fixture must exist before Follow proof");
            followPreparationPreflightPath = join(
              preparationEvidenceDirectory,
              "follow-preparation-preflight.json",
            );
            const preparationPreflight = await inspectPrivateTablePreparationProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                PRIVATE_TABLE_PREPARATION_RELEASE_ID: "follow_v1",
                PRIVATE_TABLE_PREPARATION_PHASE: "preflight",
                PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH:
                  followPreparationPreflightPath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "e".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(preparationPreflight.state, "pending");
            assert.equal(preparationPreflight.catalog.functions.length, 0);
            followFixture = await seedFollowPredecessorFixture({
              database: adapter,
            });
            followPredecessorEvidence = await proveFollowPredecessorCompatibility({
              database: adapter,
              fixture: followFixture,
            });
          }
          if (artifact.name === BLOCK_PREPARATION_MIGRATION) {
            blockPreparationPreflightPath = join(
              preparationEvidenceDirectory,
              "block-preparation-preflight.json",
            );
            const preparationPreflight = await inspectPrivateTablePreparationProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                PRIVATE_TABLE_PREPARATION_RELEASE_ID: "block_v1",
                PRIVATE_TABLE_PREPARATION_PHASE: "preflight",
                PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH:
                  blockPreparationPreflightPath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "e".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(preparationPreflight.state, "pending");
            assert.equal(
              preparationPreflight.catalog.functions.length,
              0,
              "all seven Block functions are new and must be absent before preparation",
            );
          }
          if (artifact.name === USER_REPORT_PREPARATION_MIGRATION) {
            assert.ok(fixture, "seller fixture must exist before UserReport proof");
            userReportPreparationPreflightPath = join(
              preparationEvidenceDirectory,
              "user-report-preparation-preflight.json",
            );
            const preparationPreflight = await inspectPrivateTablePreparationProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                PRIVATE_TABLE_PREPARATION_RELEASE_ID: "user_report_v1",
                PRIVATE_TABLE_PREPARATION_PHASE: "preflight",
                PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH:
                  userReportPreparationPreflightPath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "e".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(preparationPreflight.state, "pending");
            assert.equal(preparationPreflight.catalog.functions.length, 0);
            userReportFixture = await seedUserReportPredecessorFixture({
              database: adapter,
              seller: fixture,
            });
          }
          if (artifact.name === SELLER_FAQ_PREPARATION_MIGRATION) {
            sellerFaqPreparationPreflightPath = join(
              preparationEvidenceDirectory,
              "seller-faq-preparation-preflight.json",
            );
            const preparationPreflight = await inspectPrivateTablePreparationProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                PRIVATE_TABLE_PREPARATION_RELEASE_ID: "seller_faq_v1",
                PRIVATE_TABLE_PREPARATION_PHASE: "preflight",
                PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH:
                  sellerFaqPreparationPreflightPath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "f".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(preparationPreflight.state, "pending");
            assert.equal(preparationPreflight.catalog.functions.length, 0);
          }
          if (artifact.name === BLOCK_RLS_MIGRATION) {
            assert.ok(
              blockPreparationPreflightPath,
              "Block Production preflight must run before its preparation",
            );
            const preparationPostflight =
              await inspectPrivateTablePreparationProduction(
                {
                  DIRECT_URL: proofDatabaseUrl,
                  PRIVATE_TABLE_PREPARATION_RELEASE_ID: "block_v1",
                  PRIVATE_TABLE_PREPARATION_PHASE: "postflight",
                  PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH: join(
                    preparationEvidenceDirectory,
                    "block-preparation-postflight.json",
                  ),
                  PRIVATE_TABLE_PREPARATION_PREVIOUS_EVIDENCE_PATH:
                    blockPreparationPreflightPath,
                  PRODUCTION_MIGRATION_RELEASE_COMMIT: "e".repeat(40),
                },
                { Client: DisposableOwnerClient, rootDir: repositoryRoot },
              );
            assert.equal(preparationPostflight.state, "applied");
            assert.equal(preparationPostflight.catalog.functions.length, 7);
            await proveBlockPreparedAuthorities({ database: adapter });
            blockPreparationPostflightClosed = true;
          }
          if (artifact.name === USER_REPORT_RLS_MIGRATION) {
            assert.ok(
              userReportPreparationPreflightPath,
              "UserReport Production preflight must run before its preparation",
            );
            const preparationPostflight =
              await inspectPrivateTablePreparationProduction(
                {
                  DIRECT_URL: proofDatabaseUrl,
                  PRIVATE_TABLE_PREPARATION_RELEASE_ID: "user_report_v1",
                  PRIVATE_TABLE_PREPARATION_PHASE: "postflight",
                  PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH: join(
                    preparationEvidenceDirectory,
                    "user-report-preparation-postflight.json",
                  ),
                  PRIVATE_TABLE_PREPARATION_PREVIOUS_EVIDENCE_PATH:
                    userReportPreparationPreflightPath,
                  PRODUCTION_MIGRATION_RELEASE_COMMIT: "e".repeat(40),
                },
                { Client: DisposableOwnerClient, rootDir: repositoryRoot },
              );
            assert.equal(preparationPostflight.state, "applied");
            assert.equal(preparationPostflight.catalog.functions.length, 8);
            assert.ok(userReportFixture, "UserReport predecessor fixture must be seeded");
            await proveUserReportPreparedAuthorities({
              database: adapter,
              fixture: userReportFixture,
            });
            userReportPreparationPostflightClosed = true;
          }
          if (artifact.name === SELLER_FAQ_RLS_MIGRATION) {
            assert.ok(
              sellerFaqPreparationPreflightPath,
              "SellerFaq Production preflight must run before its preparation",
            );
            const preparationPostflight =
              await inspectPrivateTablePreparationProduction(
                {
                  DIRECT_URL: proofDatabaseUrl,
                  PRIVATE_TABLE_PREPARATION_RELEASE_ID: "seller_faq_v1",
                  PRIVATE_TABLE_PREPARATION_PHASE: "postflight",
                  PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH: join(
                    preparationEvidenceDirectory,
                    "seller-faq-preparation-postflight.json",
                  ),
                  PRIVATE_TABLE_PREPARATION_PREVIOUS_EVIDENCE_PATH:
                    sellerFaqPreparationPreflightPath,
                  PRODUCTION_MIGRATION_RELEASE_COMMIT: "f".repeat(40),
                },
                { Client: DisposableOwnerClient, rootDir: repositoryRoot },
              );
            assert.equal(preparationPostflight.state, "applied");
            assert.equal(preparationPostflight.catalog.functions.length, 4);
            sellerFaqFixture = await proveSellerFaqPreparedAuthorities({
              database: adapter,
              connectionString: proofDatabaseUrl,
            });
            sellerFaqPreparationPostflightClosed = true;
          }
          if (artifact.name === FAVORITE_RLS_MIGRATION) {
            assert.ok(
              favoriteFixture,
              "Favorite fixture must exist before its activation proof",
            );
            assert.ok(
              favoritePreparationPreflightPath,
              "Favorite Production preflight must run before its preparation",
            );
            const favoritePostflight = await inspectPrivateTablePreparationProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                PRIVATE_TABLE_PREPARATION_RELEASE_ID: "favorite_v1",
                PRIVATE_TABLE_PREPARATION_PHASE: "postflight",
                PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH: join(
                  preparationEvidenceDirectory,
                  "favorite-preparation-postflight.json",
                ),
                PRIVATE_TABLE_PREPARATION_PREVIOUS_EVIDENCE_PATH:
                  favoritePreparationPreflightPath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "f".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(favoritePostflight.state, "applied");
            assert.equal(favoritePostflight.catalog.functions.length, 8);

            // Prove restart recovery while the table still has the preparation
            // posture. Once activation runs, this inspector must no longer
            // pretend that the preparation-only table posture remains current.
            const favoriteLedgerRows = (await adapter.query(
              `SELECT id, checksum, finished_at, migration_name, logs,
                      rolled_back_at, started_at, applied_steps_count
                 FROM public."_prisma_migrations"
                WHERE migration_name = $1`,
              [FAVORITE_PREPARATION_MIGRATION],
            )).rows;
            assert.equal(favoriteLedgerRows.length, 1);
            const favoriteLedger = favoriteLedgerRows[0];
            await adapter.query(
              `DELETE FROM public."_prisma_migrations" WHERE migration_name = $1`,
              [FAVORITE_PREPARATION_MIGRATION],
            );
            try {
              const favoriteInterrupted = await inspectPrivateTablePreparationProduction(
                {
                  DIRECT_URL: proofDatabaseUrl,
                  PRIVATE_TABLE_PREPARATION_RELEASE_ID: "favorite_v1",
                  PRIVATE_TABLE_PREPARATION_PHASE: "preflight",
                  PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH: join(
                    preparationEvidenceDirectory,
                    "favorite-preparation-applied-unrecorded.json",
                  ),
                  PRODUCTION_MIGRATION_RELEASE_COMMIT: "f".repeat(40),
                },
                { Client: DisposableOwnerClient, rootDir: repositoryRoot },
              );
              assert.equal(favoriteInterrupted.state, "applied_unrecorded");
              assert.equal(favoriteInterrupted.catalog.functions.length, 8);
            } finally {
              await adapter.query(
                `INSERT INTO public."_prisma_migrations"
                   (id, checksum, finished_at, migration_name, logs,
                    rolled_back_at, started_at, applied_steps_count)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [
                  favoriteLedger.id,
                  favoriteLedger.checksum,
                  favoriteLedger.finished_at,
                  favoriteLedger.migration_name,
                  favoriteLedger.logs,
                  favoriteLedger.rolled_back_at,
                  favoriteLedger.started_at,
                  favoriteLedger.applied_steps_count,
                ],
              );
            }
            await proveFavoritePreparedAuthorities({
              database: adapter,
              connectionString: proofDatabaseUrl,
              fixture: favoriteFixture,
            });
          }
          if (artifact.name === FOLLOW_RLS_MIGRATION) {
            assert.ok(
              followFixture,
              "Follow fixture must exist before its activation proof",
            );
            assert.ok(
              followPreparationPreflightPath,
              "Follow Production preflight must run before its preparation",
            );
            const followPreparationPostflight =
              await inspectPrivateTablePreparationProduction(
                {
                  DIRECT_URL: proofDatabaseUrl,
                  PRIVATE_TABLE_PREPARATION_RELEASE_ID: "follow_v1",
                  PRIVATE_TABLE_PREPARATION_PHASE: "postflight",
                  PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH: join(
                    preparationEvidenceDirectory,
                    "follow-preparation-postflight.json",
                  ),
                  PRIVATE_TABLE_PREPARATION_PREVIOUS_EVIDENCE_PATH:
                    followPreparationPreflightPath,
                  PRODUCTION_MIGRATION_RELEASE_COMMIT: "e".repeat(40),
                },
                { Client: DisposableOwnerClient, rootDir: repositoryRoot },
              );
            assert.equal(followPreparationPostflight.state, "applied");
            assert.equal(followPreparationPostflight.catalog.functions.length, 6);
            followPreparationPostflightClosed = true;
            await proveFollowPreparedAuthorities({
              database: adapter,
              connectionString: proofDatabaseUrl,
              fixture: followFixture,
            });
          }
          const privateActivationReleaseId = PRIVATE_TABLE_ACTIVATION_RELEASES.get(
            artifact.name,
          );
          if (privateActivationReleaseId) {
            const evidencePath = join(
              preparationEvidenceDirectory,
              `${privateActivationReleaseId}-activation-preflight.json`,
            );
            const activationPreflight = await inspectPrivateTableRlsActivationProduction(
              {
                DIRECT_URL: proofDatabaseUrl,
                PRIVATE_TABLE_RLS_ACTIVATION_RELEASE_ID: privateActivationReleaseId,
                PRIVATE_TABLE_RLS_ACTIVATION_PHASE: "preflight",
                PRIVATE_TABLE_RLS_ACTIVATION_EVIDENCE_PATH: evidencePath,
                PRODUCTION_MIGRATION_RELEASE_COMMIT: "9".repeat(40),
              },
              { Client: DisposableOwnerClient, rootDir: repositoryRoot },
            );
            assert.equal(activationPreflight.state, "ready");
            privateActivationPreflightPaths.set(
              privateActivationReleaseId,
              evidencePath,
            );
          }
        },
        onProgress: ({ index, total, name, retried }) => {
          if (index === total || index % 50 === 0 || retried) {
            process.stderr.write(
              `[database-full-chain] ${index}/${total} ${name}${retried ? " (retried after role convergence)" : ""}\n`,
            );
          }
        },
      });

      const artifacts = listMigrationArtifacts(repositoryRoot, { migrationRoot: shop?.prior });
      assert.equal(summary.applied.length, artifacts.length);
      assert.deepEqual(summary.applied, artifacts.map(({ name }) => name));
      assert.equal(summary.applied.at(-1), artifacts.at(-1).name);
      assert.deepEqual(
        summary.roleConvergenceRetries.map(({ migration }) => migration),
        [
          "20260801194000_enable_direct_upload_rls",
          "20260927090000_enable_order_rls",
        ],
      );

      for (const releaseId of PRIVATE_TABLE_ACTIVATION_RELEASES.values()) {
        const previousPath = privateActivationPreflightPaths.get(releaseId);
        assert.ok(previousPath, `${releaseId} activation preflight did not run`);
        const activationPostflight = await inspectPrivateTableRlsActivationProduction(
          {
            DIRECT_URL: proofDatabaseUrl,
            PRIVATE_TABLE_RLS_ACTIVATION_RELEASE_ID: releaseId,
            PRIVATE_TABLE_RLS_ACTIVATION_PHASE: "postflight",
            PRIVATE_TABLE_RLS_ACTIVATION_EVIDENCE_PATH: join(
              preparationEvidenceDirectory,
              `${releaseId}-activation-postflight.json`,
            ),
            PRIVATE_TABLE_RLS_ACTIVATION_PREVIOUS_EVIDENCE_PATH: previousPath,
            PRODUCTION_MIGRATION_RELEASE_COMMIT: "9".repeat(40),
          },
          { Client: DisposableOwnerClient, rootDir: repositoryRoot },
        );
        assert.equal(activationPostflight.state, "active");
      }

      assert.ok(
        stockNotificationPreparationPreflightPath,
        "StockNotification Production preflight must run before its preparation",
      );
      assert.equal(
        stockNotificationPreparationPostflightClosed,
        true,
        "StockNotification preparation postflight must close before activation",
      );
      assert.ok(
        followPreparationPreflightPath,
        "Follow Production preflight must run before its preparation",
      );
      assert.equal(
        followPreparationPostflightClosed,
        true,
        "Follow preparation postflight must close before activation",
      );
      await assertSellerProfilePrivateLayout(adapter);
      await proveSellerProfilePolicylessEnable({
        database: adapter,
        forced: true,
      });
      assert.ok(fixture, "seller fixture must be seeded before Case follow-up");
      assert.ok(
        historicalCaseRefundDamage,
        "#710 damage must be seeded by the predecessor before Case follow-up",
      );
      const seller = (await adapter.query(
        `SELECT seller.id,
                seller."stripeAccountSupported" AS supported,
                seller_private."stripeAccountId" AS stripe_account_id,
                seller_private."shipFromPhone" AS ship_from_phone
           FROM public."SellerProfile" AS seller
           JOIN public."SellerProfilePrivate" AS seller_private
             ON seller_private."sellerProfileId" = seller.id
          WHERE seller."userId" = $1`,
        [fixture.userId],
      )).rows;
      assert.deepEqual(seller, [{
        id: fixture.sellerProfileId,
        supported: true,
        stripe_account_id: fixture.stripeAccountId,
        ship_from_phone: "+15125550100",
      }]);
      await proveSellerProfilePublicMapAuthority({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfilePublicProfileAuthority({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfilePublicFavoriteTarget({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfilePublicReviewVoteTarget({
        database: adapter,
        seller: fixture,
      });
      await proveReviewVoteAuthorities({
        connectionString: proofDatabaseUrl,
        database: adapter,
        repositoryRoot,
        seller: fixture,
      });
      await proveListingDomainOwnerMutations({
        connectionString: proofDatabaseUrl,
        database: adapter,
        seller: fixture,
      });
      await proveListingDomainDetailAuthorities({
        database: adapter,
        seller: fixture,
      });
      await proveListingDomainPublicCatalog({
        connectionString: proofDatabaseUrl,
        database: adapter,
        repositoryRoot,
        seller: fixture,
      });
      await proveListingDomainStaffReferences({
        database: adapter,
        seller: fixture,
      });
      await proveListingDomainReviewHistory({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileActorReviewListingTarget({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileReportResourceTarget({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileParticipantConversationListingTarget({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileConversationContextListing({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfilePublicFollowerListingTarget({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfilePublicListingCards({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileListingDetailAuthorities({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileSimilarListingCandidates({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileQualityScoreAuthorities({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfilePublicVisibilityMirrors({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfilePublicBlogAuthorSitemap({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileOwnerFollowExport({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfilePublicRecentlyViewedListings({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileOwnerReviewReply({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileOwnerGuildApplicationAuthority({
        database: adapter,
        seller: fixture,
      });
      await proveMakerVerificationPreparedAuthorities({
        database: adapter,
        seller: fixture,
        connectionString: proofDatabaseUrl,
      });
      await proveSellerProfileOwnerBootstrapAuthority({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileStaffReportTargetsAuthority({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileStaffBroadcastTargets({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileStaffVerificationTarget({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileStaffFeatureTransition({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileStaffListingReviewTransition({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileTransactionStates({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileAccountDeletionMediaAuthority({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileOwnerFeaturedListingToggle({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileOwnerAuxiliaryUpdates({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileOwnerOnboardingState({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileOwnerDashboardStates({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileOwnerProfileEditor({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileSavedListingAuthority({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileSavedBlogPostAuthority({
        database: adapter,
        seller: fixture,
        connectionString: proofDatabaseUrl,
      });
      const ownerTableEvidencePath = join(
        preparationEvidenceDirectory,
        "saved-blog-post-owner-table-active.json",
      );
      const ownerTableEvidence = await inspectOwnerTableRlsActivationProduction(
        {
          DIRECT_URL: proofDatabaseUrl,
          OWNER_TABLE_RLS_RELEASE_ID: "saved_blog_post_v1",
          OWNER_TABLE_RLS_PHASE: "preflight",
          OWNER_TABLE_RLS_EVIDENCE_PATH: ownerTableEvidencePath,
          PRODUCTION_MIGRATION_RELEASE_COMMIT: "b".repeat(40),
        },
        { Client: DisposableOwnerClient, rootDir: repositoryRoot },
      );
      assert.equal(ownerTableEvidence.state, "active");
      assert.equal(ownerTableEvidence.policies.length, 3);
      assert.equal(ownerTableEvidence.guard.triggerName, "grainline_saved_blog_post_insert_guard");
      const ownerTablePostflight = await inspectOwnerTableRlsActivationProduction(
        {
          DIRECT_URL: proofDatabaseUrl,
          OWNER_TABLE_RLS_RELEASE_ID: "saved_blog_post_v1",
          OWNER_TABLE_RLS_PHASE: "postflight",
          OWNER_TABLE_RLS_EVIDENCE_PATH: join(
            preparationEvidenceDirectory,
            "saved-blog-post-owner-table-postflight.json",
          ),
          OWNER_TABLE_RLS_PREVIOUS_EVIDENCE_PATH: ownerTableEvidencePath,
          PRODUCTION_MIGRATION_RELEASE_COMMIT: "b".repeat(40),
        },
        { Client: DisposableOwnerClient, rootDir: repositoryRoot },
      );
      assert.equal(ownerTablePostflight.state, "active");
      assert.ok(
        cartCartItemReadyEvidencePath,
        "Cart/CartItem ready evidence must exist before activation",
      );
      const cartCartItemPostflight = await inspectOwnerTableRlsActivationProduction(
        {
          DIRECT_URL: proofDatabaseUrl,
          OWNER_TABLE_RLS_RELEASE_ID: "cart_cart_item_v1",
          OWNER_TABLE_RLS_PHASE: "postflight",
          OWNER_TABLE_RLS_EVIDENCE_PATH: join(
            preparationEvidenceDirectory,
            "cart-cartitem-owner-table-postflight.json",
          ),
          OWNER_TABLE_RLS_PREVIOUS_EVIDENCE_PATH: cartCartItemReadyEvidencePath,
          PRODUCTION_MIGRATION_RELEASE_COMMIT: "c".repeat(40),
        },
        { Client: DisposableOwnerClient, rootDir: repositoryRoot },
      );
      assert.equal(cartCartItemPostflight.state, "active");
      assert.equal(cartCartItemPostflight.policies.length, 8);
      assert.equal(cartCartItemPostflight.serviceFunctions.length, 2);
      await proveSellerProfilePublicCommissionInterestAuthority({
        database: adapter,
        seller: fixture,
      });
      await proveCommissionDomainPreparedAuthorities({
        connectionString: proofDatabaseUrl,
        database: adapter,
        seller: fixture,
        repositoryRoot,
      });
      await provePrivateMessageAttachments({ connectionString: proofDatabaseUrl, database: adapter });
      // Present only when the applied chain includes the usability release.
      const usabilityApplied = (await adapter.query(
        "SELECT pg_catalog.to_regprocedure('public.grainline_order_seller_group_counts(text)') IS NOT NULL AS present",
      )).rows[0].present;
      if (usabilityApplied) {
        await proveUsabilityReadProjections({ connectionString: proofDatabaseUrl, database: adapter });
      }
      await proveSellerProfileBlockFollowCleanup({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileFoundingMakerGrant({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileMetricsIdentity({
        database: adapter,
        seller: fixture,
      });
      await proveSellerProfileServiceIdentities({
        database: adapter,
        seller: fixture,
      });
      const retainedAuthorityFixture = await seedSellerProfilePrivateFixture(adapter, {
        suffix: "retained_authority_gaps",
      });
      await proveSellerProfileRetainedAuthorityGaps({
        database: adapter,
        seller: retainedAuthorityFixture,
      });
      await proveImmutableRefundRepair({
        database: adapter,
        repositoryRoot,
        seller: fixture,
      });
      await proveOrderRefund648Inventory({
        database: adapter,
        repositoryRoot,
      });
      await proveBlockedPairPaidCheckoutCompletion({
        database: adapter,
        seller: fixture,
      });
      await proveBlockedCheckoutRefundRecovery({
        database: adapter,
        repositoryRoot,
        seller: fixture,
      });
      await proveCaseRefundRecoveryFindings({
        database: adapter,
        seller: fixture,
        historicalDamage: historicalCaseRefundDamage,
        requireHistoricalDamage: true,
        expectDisputeFirstEventCase: true,
        scenarioNamespace: "migration_chain",
      });
      assert.ok(
        historicalDisputeFirstEventGap,
        "#662 predecessor gap must be seeded before its correction migration",
      );
      await proveDisputeFirstEventCaseCorrection({
        database: adapter,
        seller: fixture,
        historicalGap: historicalDisputeFirstEventGap,
        scenarioNamespace: "migration_chain",
      });
      await proveSupportRequestAuthorities({ database: adapter });
      assert.deepEqual(cartCartItemPredecessorEvidence, {
        crossOwnerRead: true,
        crossOwnerWrite: true,
      });
      await proveCartCartItemRlsAuthorities({
        database: adapter,
        fixture: cartCartItemFixture,
        connectionString: proofDatabaseUrl,
      });
      await proveEmailServiceDeliveryLedger({ database: adapter });
      await proveEmailProviderDeletionFence({
        database: adapter,
        connectionString: proofDatabaseUrl,
        seller: fixture,
        historical: historicalEmailProviderDeletionFenceRows,
      });
      await proveEmailProviderEligibilityFence({
        database: adapter,
        connectionString: proofDatabaseUrl,
      });
      assert.ok(
        emailServiceLeastPrivilegeFixture,
        "email service predecessor fixture must precede preparation",
      );
      if (!emailServiceLeastPrivilegePreparationProved) {
        await proveEmailServiceLeastPrivilegeAuthorities({
          database: adapter,
          fixture: emailServiceLeastPrivilegeFixture,
        });
      } else {
        assert.ok(
          emailServiceLeastPrivilegeActivationPreflightPath,
          "email-service activation preflight must run before migration",
        );
        const activationPostflight = await inspectPrivilegeReleaseProduction(
          {
            DIRECT_URL: proofDatabaseUrl,
            PRIVILEGE_RELEASE_ID: "email_service_v1",
            PRIVILEGE_RELEASE_PHASE: "postflight",
            PRIVILEGE_RELEASE_EVIDENCE_PATH: join(
              preparationEvidenceDirectory,
              "email-service-least-privilege-activation-postflight.json",
            ),
            PRIVILEGE_RELEASE_PREVIOUS_EVIDENCE_PATH:
              emailServiceLeastPrivilegeActivationPreflightPath,
            PRODUCTION_MIGRATION_RELEASE_COMMIT: "8".repeat(40),
          },
          { Client: DisposableOwnerClient, rootDir: repositoryRoot },
        );
        assert.equal(activationPostflight.state, "applied");
        assert.equal(activationPostflight.catalog.posture, "successor");
        assert.equal(activationPostflight.functions.length, 31);
        assert.equal(
          activationPostflight.functions.find(
            (entry) => entry.signature
              === "public.grainline_account_deletion_email_key_core(text)",
          )?.runtimeExecute,
          false,
        );
        await proveEmailServiceLeastPrivilegeActivation({ database: adapter });
        await client.query(readFileSync(
          join(
            repositoryRoot,
            "docs/rls-drafts/email-service-least-privilege-activation-rollback.sql",
          ),
          "utf8",
        ));
        await roles.convergeRoles(adapter, repositoryRoot, {
          migration: "email-service-activation-rollback-proof",
        });
        await proveEmailServiceLeastPrivilegeRollback({ database: adapter });
        await client.query(readFileSync(
          join(
            repositoryRoot,
            `prisma/migrations/${EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION}/migration.sql`,
          ),
          "utf8",
        ));
        const restoredLedger = await client.query(
          `UPDATE public._prisma_migrations
              SET logs = pg_catalog.replace(
                COALESCE(logs, ''),
                $3,
                ''
              )
            WHERE migration_name = $1
              AND checksum = $2
              AND finished_at IS NOT NULL
              AND rolled_back_at IS NULL
              AND applied_steps_count IN (0, 1)
              AND pg_catalog.strpos(COALESCE(logs, ''), $3) > 0
          RETURNING id`,
          [
            EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION,
            "cfcdc7a36d2378910681f0992adc719d4645fe123c212372c274900ce2447ecf",
            EMAIL_SERVICE_LEAST_PRIVILEGE_EMERGENCY_ROLLBACK_MARKER,
          ],
        );
        assert.equal(
          restoredLedger.rowCount,
          1,
          "disposable proof must restore the exact activation ledger after reactivation",
        );
        await roles.convergeRoles(adapter, repositoryRoot, {
          migration: "email-service-activation-restoration-proof",
        });
        await proveEmailServiceLeastPrivilegeActivation({ database: adapter });
      }
      assert.deepEqual(stockNotificationPredecessorEvidence, {
        blockedNotificationCreated: true,
      });
      assert.ok(
        stockNotificationFixture,
        "StockNotification predecessor fixture must be seeded before preparation",
      );
      await proveStockNotificationPreparedAuthorities({
        database: adapter,
        connectionString: proofDatabaseUrl,
        fixture: stockNotificationFixture,
      });
      await proveStockNotificationRlsAuthorities({
        database: adapter,
        fixture: stockNotificationFixture,
      });
      assert.equal(
        blockPreparationPostflightClosed,
        true,
        "Block preparation postflight must close before activation",
      );
      assert.equal(
        userReportPreparationPostflightClosed,
        true,
        "UserReport preparation postflight must close before activation",
      );
      assert.equal(
        sellerFaqPreparationPostflightClosed,
        true,
        "SellerFaq preparation postflight must close before activation",
      );
      assert.ok(userReportFixture, "UserReport predecessor fixture must be seeded");
      assert.ok(sellerFaqFixture, "SellerFaq prepared fixture must be retained");

      await proveBlockRlsAuthorities({ database: adapter });
      await client.query(readFileSync(
        join(repositoryRoot, "docs/rls-drafts/block-activation-rollback.sql"),
        "utf8",
      ));
      await proveBlockRlsRollback({ database: adapter });
      await client.query(readFileSync(
        join(
          repositoryRoot,
          `prisma/migrations/${BLOCK_RLS_MIGRATION}/migration.sql`,
        ),
        "utf8",
      ));
      await proveBlockRlsAuthorities({ database: adapter });

      await proveUserReportRlsAuthorities({
        database: adapter,
        fixture: userReportFixture,
      });
      await client.query(readFileSync(
        join(repositoryRoot, "docs/rls-drafts/user-report-activation-rollback.sql"),
        "utf8",
      ));
      await proveUserReportRlsRollback({ database: adapter });
      await client.query(readFileSync(
        join(
          repositoryRoot,
          `prisma/migrations/${USER_REPORT_RLS_MIGRATION}/migration.sql`,
        ),
        "utf8",
      ));
      await proveUserReportRlsAuthorities({
        database: adapter,
        fixture: userReportFixture,
      });

      await proveSellerFaqRlsAuthorities({
        database: adapter,
        fixture: sellerFaqFixture,
      });
      await client.query(readFileSync(
        join(repositoryRoot, "docs/rls-drafts/seller-faq-activation-rollback.sql"),
        "utf8",
      ));
      await proveSellerFaqRlsRollback({ database: adapter });
      await client.query(readFileSync(
        join(
          repositoryRoot,
          `prisma/migrations/${SELLER_FAQ_RLS_MIGRATION}/migration.sql`,
        ),
        "utf8",
      ));
      await proveSellerFaqRlsAuthorities({
        database: adapter,
        fixture: sellerFaqFixture,
      });
      assert.ok(
        stockNotificationActivationReadyEvidencePath,
        "StockNotification activation preflight must precede activation",
      );
      const stockNotificationActivationPostflight =
        await inspectOwnerTableRlsActivationProduction(
          {
            DIRECT_URL: proofDatabaseUrl,
            OWNER_TABLE_RLS_RELEASE_ID: "stock_notification_v1",
            OWNER_TABLE_RLS_PHASE: "postflight",
            OWNER_TABLE_RLS_EVIDENCE_PATH: join(
              preparationEvidenceDirectory,
              "stock-notification-activation-postflight.json",
            ),
            OWNER_TABLE_RLS_PREVIOUS_EVIDENCE_PATH:
              stockNotificationActivationReadyEvidencePath,
            PRODUCTION_MIGRATION_RELEASE_COMMIT: "e".repeat(40),
          },
          { Client: DisposableOwnerClient, rootDir: repositoryRoot },
        );
      assert.equal(stockNotificationActivationPostflight.state, "active");
      assert.equal(stockNotificationActivationPostflight.policies.length, 2);
      assert.equal(
        stockNotificationActivationPostflight.retainedFunctions.length,
        10,
      );
      await client.query(readFileSync(
        join(
          repositoryRoot,
          "docs/rls-drafts/stock-notification-activation-rollback.sql",
        ),
        "utf8",
      ));
      await proveStockNotificationRlsRollback({
        database: adapter,
        fixture: stockNotificationFixture,
      });
      await client.query(readFileSync(
        join(
          repositoryRoot,
          `prisma/migrations/${STOCK_NOTIFICATION_RLS_MIGRATION}/migration.sql`,
        ),
        "utf8",
      ));
      await proveStockNotificationRlsAuthorities({
        database: adapter,
        fixture: stockNotificationFixture,
      });
      assert.deepEqual(favoritePredecessorEvidence, {
        blockedFavoriteInserted: true,
      });
      assert.ok(
        favoriteFixture,
        "Favorite predecessor fixture must be seeded before preparation",
      );
      await proveFavoriteRlsAuthorities({
        database: adapter,
        fixture: favoriteFixture,
      });
      await proveFavoriteProvisioningRejectsPolicylessPartial({
        database: adapter,
        repositoryRoot,
      });
      await client.query(readFileSync(
        join(repositoryRoot, "docs/rls-drafts/favorite-activation-rollback.sql"),
        "utf8",
      ));
      await proveFavoriteRlsRollback({
        database: adapter,
        fixture: favoriteFixture,
      });
      await client.query(readFileSync(
        join(
          repositoryRoot,
          `prisma/migrations/${FAVORITE_RLS_MIGRATION}/migration.sql`,
        ),
        "utf8",
      ));
      await proveFavoriteRlsAuthorities({
        database: adapter,
        fixture: favoriteFixture,
      });
      assert.deepEqual(followPredecessorEvidence, {
        directRelationshipVisible: true,
      });
      assert.ok(
        followFixture,
        "Follow predecessor fixture must be seeded before preparation",
      );
      await proveFollowRlsAuthorities({
        database: adapter,
        fixture: followFixture,
      });
      await client.query(readFileSync(
        join(repositoryRoot, "docs/rls-drafts/follow-activation-rollback.sql"),
        "utf8",
      ));
      await proveFollowRlsRollback({
        database: adapter,
        fixture: followFixture,
      });
      await client.query(readFileSync(
        join(
          repositoryRoot,
          `prisma/migrations/${FOLLOW_RLS_MIGRATION}/migration.sql`,
        ),
        "utf8",
      ));
      await proveFollowRlsAuthorities({
        database: adapter,
        fixture: followFixture,
      });
      await client.query(readFileSync(
        join(repositoryRoot, "docs/rls-drafts/cart-cartitem-activation-rollback.sql"),
        "utf8",
      ));
      const rollbackState = (await client.query(`
        SELECT relname, relrowsecurity, relforcerowsecurity
          FROM pg_catalog.pg_class
         WHERE oid IN ('public."Cart"'::regclass, 'public."CartItem"'::regclass)
         ORDER BY relname
      `)).rows;
      assert.deepEqual(rollbackState, [
        { relname: "Cart", relrowsecurity: true, relforcerowsecurity: false },
        { relname: "CartItem", relrowsecurity: true, relforcerowsecurity: false },
      ]);
      await client.query(`
        ALTER TABLE public."Cart" FORCE ROW LEVEL SECURITY;
        ALTER TABLE public."CartItem" FORCE ROW LEVEL SECURITY;
      `);
      await proveHistoricalResendFailureSuppressionRepair({
        database: adapter,
        fixture: historicalResendFailureSuppressions,
      });
      assert.ok(
        emailSuppressionInterruptionProof,
        "C-715 SQL-commit/ledger interruption proof must run before replay",
      );
      assert.deepEqual(emailSuppressionInterruptionProof, {
        sqlCommittedWithoutLedger: true,
        concurrency: {
          sawRecoveryWaiting: true,
          accountDeletionLockOrder: ["EmailFailureCount", "EmailSuppression"],
        },
      });
      const resolvedRecoveryLedger = await adapter.query(
        `SELECT checksum, finished_at, rolled_back_at, applied_steps_count
           FROM public."_prisma_migrations"
          WHERE migration_name = $1`,
        [EMAIL_SUPPRESSION_RECOVERY_MIGRATION],
      );
      assert.equal(resolvedRecoveryLedger.rows.length, 1);
      assert.equal(resolvedRecoveryLedger.rows[0].finished_at instanceof Date, true);
      assert.equal(resolvedRecoveryLedger.rows[0].rolled_back_at, null);
      assert.equal(Number(resolvedRecoveryLedger.rows[0].applied_steps_count), 1);
      assert.deepEqual(await proveStoredResendSuppressionOrdering({
        database: adapter,
      }), [
        "complaint:direct-preserved-after-generic",
        "complaint:direct-replaced-generic",
        "bounce:direct-preserved-after-generic",
        "bounce:direct-replaced-generic",
      ]);
      await proveSellerProfileSavedBlogPostRollback({
        database: adapter,
        repositoryRoot,
      });
      assert.deepEqual(
        await proveServiceReferenceLeastPrivilege({
          connectionString: proofDatabaseUrl,
          database: adapter,
          ownerClient: client,
          repositoryRoot,
        }),
        {
          siteConfig: ["SELECT"],
          systemAuditLog: ["INSERT", "SELECT"],
          foundingMakerGrant: ["SELECT"],
          metro: ["INSERT", "SELECT", "UPDATE"],
          siteMetricsSnapshot: ["INSERT", "SELECT", "UPDATE"],
          sellerExactMapConsentEvent: [],
        },
      );
      if (shop) {
        await proveShopRemoval(client, shop, chain, summary);
        const prepared = await applyFullMigrationChain({ ...chain, migrationRoot: shop.refund });
        assert.deepEqual(prepared.roleConvergenceRetries, []);
        assert.deepEqual(prepared.applied, [refundHistoryMigration]);
        const receipt = await client.query(`
          SELECT checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count=1 AS ok
          FROM public._prisma_migrations WHERE migration_name=$1
        `, [refundHistoryMigration]);
        assert.deepEqual(receipt.rows, [{ checksum: shop.refundSource.checksum, ok: true }]);
        const grants = await client.query(`
          SELECT count(*)::int AS n,
            count(*) FILTER (WHERE has_function_privilege('grainline_app_runtime', oid, 'EXECUTE'))::int AS app,
            count(*) FILTER (WHERE has_function_privilege('grainline_staff_read_runtime', oid, 'EXECUTE'))::int AS staff
          FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace
            AND proname = ANY($1::text[])
        `, [[
          "grainline_order_refund_evidence_v2", "grainline_order_seller_list_group_v2",
          "grainline_order_seller_group_counts_v2", "grainline_order_seller_group_page_v3",
          "grainline_order_payment_buyer_refund_outcomes_v2", "grainline_order_payment_seller_refund_outcomes_v2",
          "grainline_order_payment_staff_timeline_v2", "grainline_order_staff_page_v3",
        ]]);
        assert.deepEqual(grants.rows, [{ n: 8, app: 5, staff: 1 }]);
        await proveLabelSuccessors(client, chain, shop.labels);
        await proveFeaturedSuccessor(client, chain, shop.featured);
        await proveMailSuccessor(client, chain, shop.mail);
        await proveReviewReplyPreferences(client, chain, shop.preferences);
        await proveReviewReplyNotice(client, chain, shop.notice);
        await proveSupportExportReader(client, chain, shop.supportExport);
        await proveStaffTicketReader(client, chain, shop.staffTicket);
        await proveRefundLookup(client, chain, shop.refundLookup);
      }
    } finally {
      await client.end();
      rmSync(preparationEvidenceDirectory, { recursive: true, force: true });
    }
  },
);
