#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  functionSourceFromMigration,
  privateTablePreparation,
  verifyPrivateTablePreparationSource,
} from "./private-table-preparation-catalog.mjs";

const RELEASE_ID_PATTERN = /^[a-z][a-z0-9_]{2,63}$/u;

export const PRIVATE_TABLE_RLS_ACTIVATION_CONFIRMATION =
  "activate-reviewed-private-table-rls";

const OWNER_USER_ID_QUAL =
  "(\"userId\" = NULLIF(current_setting('app.user_id'::text, true), ''::text))";
const OWNER_SOCIAL_MINIMUM_COMPATIBLE_COMMIT =
  "0c0e9e67081c2ad7b27d97bc3f5956ecd2090549";
const BLOCK_REPORT_FAQ_MINIMUM_COMPATIBLE_COMMIT =
  "47cec35f29d3bdea3376e10a52659f6587ca7af5";
const PREDECESSOR_CRUD = Object.freeze([
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
]);
const NO_PRIVILEGES = Object.freeze([]);
const NO_POLICIES = Object.freeze([]);
const NO_FUNCTION_CHANGES = Object.freeze({
  retained: Object.freeze([]),
  replacements: Object.freeze([]),
  inPlaceReplacements: Object.freeze([]),
  additions: Object.freeze([]),
});

export const ACCOUNT_DELETION_SIDE_EFFECT_AUTHORITY = Object.freeze({
  table: "AccountDeletionSideEffect",
  predecessorPrivileges: PREDECESSOR_CRUD,
  activatedPrivileges: Object.freeze(["SELECT", "INSERT", "DELETE"]),
  predecessorPolicies: Object.freeze([
    Object.freeze({
      name: "AccountDeletionSideEffect_account_deletion_runtime_all",
      command: "*",
      permissive: true,
      roles: Object.freeze(["grainline_account_deletion_runtime"]),
      using: "true",
      withCheck: "true",
    }),
  ]),
  activatedPolicies: Object.freeze([
    Object.freeze({
      name: "AccountDeletionSideEffect_account_deletion_runtime_select",
      command: "r",
      permissive: true,
      roles: Object.freeze(["grainline_account_deletion_runtime"]),
      using: "true",
      withCheck: null,
    }),
    Object.freeze({
      name: "AccountDeletionSideEffect_account_deletion_runtime_insert",
      command: "a",
      permissive: true,
      roles: Object.freeze(["grainline_account_deletion_runtime"]),
      using: null,
      withCheck: `(((status)::text = 'PENDING'::text) AND (attempts = 0) AND ("claimGeneration" = 0) AND ("claimToken" IS NULL) AND ("processingStartedAt" IS NULL) AND ("processedAt" IS NULL) AND ("lastError" IS NULL) AND ((((kind)::text = 'LOCAL_ANONYMIZE'::text) AND (("dedupKey")::text = ('account-delete:local:'::text || ("userId")::text)) AND (payload = '{}'::jsonb)) OR (((kind)::text = 'STRIPE_REJECT'::text) AND (("dedupKey")::text ~~ (('account-delete:stripe:'::text || ("userId")::text) || ':%'::text)) AND (jsonb_typeof(payload) = 'object'::text) AND (payload ?& ARRAY['stripeAccountId'::text, 'stripeAccountVersion'::text, 'stripeControllerType'::text]) AND ((payload - ARRAY['stripeAccountId'::text, 'stripeAccountVersion'::text, 'stripeControllerType'::text]) = '{}'::jsonb) AND (jsonb_typeof((payload -> 'stripeAccountId'::text)) = 'string'::text) AND (btrim((payload ->> 'stripeAccountId'::text)) <> ''::text) AND (((payload -> 'stripeAccountVersion'::text) = 'null'::jsonb) OR (jsonb_typeof((payload -> 'stripeAccountVersion'::text)) = 'string'::text)) AND (((payload -> 'stripeControllerType'::text) = 'null'::jsonb) OR (jsonb_typeof((payload -> 'stripeControllerType'::text)) = 'string'::text)))))`,
    }),
    Object.freeze({
      name: "AccountDeletionSideEffect_account_deletion_runtime_delete_done",
      command: "d",
      permissive: true,
      roles: Object.freeze(["grainline_account_deletion_runtime"]),
      using: `(((status)::text = 'DONE'::text) AND ("processedAt" IS NOT NULL) AND ("processedAt" < ((transaction_timestamp() AT TIME ZONE 'UTC'::text) - '90 days'::interval)))`,
      withCheck: null,
    }),
  ]),
});
const PREPARATION_MIGRATION_PATH_ENV_BY_RELEASE = Object.freeze({
  favorite_v1: "FAVORITE_PREPARATION_MIGRATION_PATH",
  follow_v1: "FOLLOW_PREPARATION_MIGRATION_PATH",
  review_vote_v1: "REVIEW_VOTE_PREPARATION_MIGRATION_PATH",
  maker_verification_v1: "MAKER_VERIFICATION_PREPARATION_MIGRATION_PATH",
  block_v1: "BLOCK_PREPARATION_MIGRATION_PATH",
  user_report_v1: "USER_REPORT_PREPARATION_MIGRATION_PATH",
  seller_faq_v1: "SELLER_FAQ_PREPARATION_MIGRATION_PATH",
  listing_domain_v1: "LISTING_DOMAIN_PREPARATION_MIGRATION_PATH",
  commission_domain_v1: "COMMISSION_DOMAIN_PREPARATION_MIGRATION_PATH",
  admin_audit_log_v1: "ADMIN_AUDIT_LOG_PREPARATION_MIGRATION_PATH",
});
const ACTIVATION_MIGRATION_PATH_ENV_BY_RELEASE = Object.freeze({
  favorite_v1: "FAVORITE_RLS_ACTIVATION_MIGRATION_PATH",
  follow_v1: "FOLLOW_RLS_ACTIVATION_MIGRATION_PATH",
  review_vote_v1: "REVIEW_VOTE_RLS_ACTIVATION_MIGRATION_PATH",
  maker_verification_v1: "MAKER_VERIFICATION_ACTIVATION_MIGRATION_PATH",
  block_v1: "BLOCK_RLS_ACTIVATION_MIGRATION_PATH",
  user_report_v1: "USER_REPORT_RLS_ACTIVATION_MIGRATION_PATH",
  seller_faq_v1: "SELLER_FAQ_RLS_ACTIVATION_MIGRATION_PATH",
  listing_domain_v1: "LISTING_DOMAIN_RLS_ACTIVATION_MIGRATION_PATH",
  commission_domain_v1: "COMMISSION_DOMAIN_RLS_ACTIVATION_MIGRATION_PATH",
  admin_audit_log_v1: "ADMIN_AUDIT_LOG_RLS_ACTIVATION_MIGRATION_PATH",
});

const LISTING_DOMAIN_TABLES = Object.freeze([
  "Listing",
  "Photo",
  "ListingVariantGroup",
  "ListingVariantOption",
]);

const LISTING_DOMAIN_PUBLIC_COLUMNS = Object.freeze({
  Listing: Object.freeze([
    "id", "sellerId", "title", "description", "priceCents", "currency",
    "status", "createdAt", "updatedAt", "archivedAt", "videoUrl", "tags",
    "processingTimeMinDays", "processingTimeMaxDays", "listingType",
    "stockQuantity", "shipsWithinDays", "category", "clickCount", "viewCount",
    "isPrivate", "cityMetroId", "metroId", "qualityScore", "materials",
    "metaDescription", "productHeightIn", "productLengthIn", "productWidthIn",
    "sellerPubliclyOrderable", "sellerDisplayName",
    "sellerDisplayNameNormalized", "sellerAverageRating", "sellerReviewCount",
    "favoriteCount",
  ]),
  Photo: Object.freeze(["id", "listingId", "url", "altText", "sortOrder", "createdAt"]),
  ListingVariantGroup: Object.freeze(["id", "listingId", "name", "sortOrder"]),
  ListingVariantOption: Object.freeze([
    "id", "groupId", "label", "priceAdjustCents", "sortOrder", "inStock",
  ]),
});

export const PRIVATE_TABLE_RLS_ACTIVATIONS = Object.freeze({
  favorite_v1: Object.freeze({
    preparationReleaseId: "favorite_v1",
    minimumCompatibleAppCommit: OWNER_SOCIAL_MINIMUM_COMPATIBLE_COMMIT,
    migration: "20261028050000_activate_favorite_rls",
    migrationSha256:
      "e338d85fd1e2a124ce0a32cb755836f35c565ce4fabc374d0df4cdc07f9fb358",
    rollbackPath: "docs/rls-drafts/favorite-activation-rollback.sql",
    rollbackSha256:
      "dc0b04333dee53f3a729dc2de20f49a91d6117238ef97e0821acf42940b6a304",
    table: "Favorite",
    mode: "owner_policy_combined_enable_force",
    policies: Object.freeze([
      Object.freeze({
        name: "favorite_owner_select",
        command: "r",
        permissive: true,
        roles: Object.freeze(["grainline_app_runtime"]),
        using: OWNER_USER_ID_QUAL,
        withCheck: null,
      }),
      Object.freeze({
        name: "favorite_owner_delete",
        command: "d",
        permissive: true,
        roles: Object.freeze(["grainline_app_runtime"]),
        using: OWNER_USER_ID_QUAL,
        withCheck: null,
      }),
    ]),
    predecessorRuntimePrivileges: PREDECESSOR_CRUD,
    activatedRuntimePrivileges: Object.freeze(["SELECT", "DELETE"]),
    activatedStaffPrivileges: NO_PRIVILEGES,
    activatedPublicPrivileges: NO_PRIVILEGES,
    sourceTests: Object.freeze(["tests/favorite-rls-activation.test.mjs"]),
    rollbackTriggerDrops: Object.freeze([]),
    functionChanges: NO_FUNCTION_CHANGES,
  }),
  follow_v1: Object.freeze({
    preparationReleaseId: "follow_v1",
    minimumCompatibleAppCommit: OWNER_SOCIAL_MINIMUM_COMPATIBLE_COMMIT,
    migration: "20261028060000_activate_follow_rls",
    migrationSha256:
      "a2b8de8d2e6ad171b4eee951b32cbecdcf40999fcad85b1f1a72e8bab71007e2",
    rollbackPath: "docs/rls-drafts/follow-activation-rollback.sql",
    rollbackSha256:
      "db9baa25124fc650e9d08e383933a5b13bdad7fdb30b77726d7499a66019bc0c",
    table: "Follow",
    mode: "policyless_combined_enable_force",
    policies: NO_POLICIES,
    predecessorRuntimePrivileges: PREDECESSOR_CRUD,
    activatedRuntimePrivileges: NO_PRIVILEGES,
    activatedStaffPrivileges: NO_PRIVILEGES,
    activatedPublicPrivileges: NO_PRIVILEGES,
    sourceTests: Object.freeze(["tests/follow-rls-activation.test.mjs"]),
    rollbackTriggerDrops: Object.freeze([]),
    functionChanges: Object.freeze({
      retained: Object.freeze([
        Object.freeze({
          name: "grainline_user_follower_notification_page",
          arguments: "text, text, integer",
          sourceMd5: "471b1caf9907d6d370ec1cb8ea5aa718",
          securityDefiner: true,
          predecessorExecuteRole: "runtime",
          activatedExecuteRole: "none",
        }),
      ]),
      replacements: Object.freeze([]),
      additions: Object.freeze([]),
    }),
  }),
  review_vote_v1: Object.freeze({
    preparationReleaseId: "review_vote_v1",
    minimumCompatibleAppCommit: OWNER_SOCIAL_MINIMUM_COMPATIBLE_COMMIT,
    migration: "20261028070000_activate_review_vote_rls",
    migrationSha256:
      "0d9a9081354a199f0ead4744ca2b8782a5e370c5fe95013c796ffde6ced6ff6a",
    rollbackPath: "docs/rls-drafts/review-vote-activation-rollback.sql",
    rollbackSha256:
      "3b8db98d85c6fb8309f13608d787775cc796a409afba99b60f51bc718c3cc6b3",
    table: "ReviewVote",
    mode: "owner_policy_combined_enable_force",
    policies: Object.freeze([
      Object.freeze({
        name: "review_vote_owner_select",
        command: "r",
        permissive: true,
        roles: Object.freeze(["grainline_app_runtime"]),
        using: OWNER_USER_ID_QUAL,
        withCheck: null,
      }),
    ]),
    predecessorRuntimePrivileges: PREDECESSOR_CRUD,
    activatedRuntimePrivileges: Object.freeze(["SELECT"]),
    activatedStaffPrivileges: NO_PRIVILEGES,
    activatedPublicPrivileges: NO_PRIVILEGES,
    sourceTests: Object.freeze(["tests/review-vote-rls-activation.test.mjs"]),
    rollbackTriggerDrops: Object.freeze(["ReviewVote_count_after_delete"]),
    functionChanges: Object.freeze({
      retained: Object.freeze([]),
      replacements: Object.freeze([]),
      additions: Object.freeze([
        Object.freeze({
          name: "grainline_review_vote_count_after_delete",
          arguments: "",
          executeRole: "none",
        }),
      ]),
    }),
  }),
  maker_verification_v1: Object.freeze({
    preparationReleaseId: "maker_verification_v1",
    minimumCompatibleAppCommit: OWNER_SOCIAL_MINIMUM_COMPATIBLE_COMMIT,
    migration: "20261028080000_activate_maker_verification_rls",
    migrationSha256:
      "7868277f03b599768784c0f3a44a3c7bb28c8b64772a24f6183c538ec6f3401c",
    rollbackPath: "docs/rls-drafts/maker-verification-activation-rollback.sql",
    rollbackSha256:
      "b0deed025ab8d21daa57818f66f9324cfa5a71c353230a49d2d97003a4a867d0",
    table: "MakerVerification",
    mode: "policyless_combined_enable_force",
    policies: NO_POLICIES,
    predecessorRuntimePrivileges: PREDECESSOR_CRUD,
    activatedRuntimePrivileges: NO_PRIVILEGES,
    activatedStaffPrivileges: NO_PRIVILEGES,
    activatedPublicPrivileges: NO_PRIVILEGES,
    sourceTests: Object.freeze(["tests/maker-verification-preparation.test.mjs"]),
    rollbackTriggerDrops: Object.freeze([]),
    functionChanges: NO_FUNCTION_CHANGES,
  }),
  block_v1: Object.freeze({
    preparationReleaseId: "block_v1",
    minimumCompatibleAppCommit: BLOCK_REPORT_FAQ_MINIMUM_COMPATIBLE_COMMIT,
    migration: "20261030040000_activate_block_rls",
    migrationSha256:
      "cec9c1c6345225304fcae3b2d433ade6c73e1d6d98f0d461126390f7f0c29e73",
    rollbackPath: "docs/rls-drafts/block-activation-rollback.sql",
    rollbackSha256:
      "e1d0d020ca072149e441c7db5110209579d7d2449692cc3728b98b920c7bea28",
    table: "Block",
    mode: "policyless_combined_enable_force",
    policies: NO_POLICIES,
    predecessorRuntimePrivileges: PREDECESSOR_CRUD,
    activatedRuntimePrivileges: NO_PRIVILEGES,
    activatedStaffPrivileges: NO_PRIVILEGES,
    activatedPublicPrivileges: NO_PRIVILEGES,
    sourceTests: Object.freeze([
      "tests/block-report-seller-faq-rls-activation.test.mjs",
    ]),
    rollbackTriggerDrops: Object.freeze([]),
    functionChanges: Object.freeze({
      retained: Object.freeze([
        Object.freeze({
          name: "grainline_conversation_inbox",
          arguments: "text, boolean, text, timestamp without time zone, text, integer",
          sourceMd5: "4b2884765f4ca0db432c4678f98b1bdd",
          securityDefiner: false,
          predecessorExecuteRole: "runtime",
          activatedExecuteRole: "none",
        }),
        Object.freeze({
          name: "grainline_message_unread_count",
          arguments: "text",
          sourceMd5: "6465832d045b72cc2762907f66a461f3",
          securityDefiner: false,
          predecessorExecuteRole: "runtime",
          activatedExecuteRole: "none",
        }),
      ]),
      replacements: Object.freeze([]),
      additions: Object.freeze([]),
    }),
  }),
  user_report_v1: Object.freeze({
    preparationReleaseId: "user_report_v1",
    minimumCompatibleAppCommit: BLOCK_REPORT_FAQ_MINIMUM_COMPATIBLE_COMMIT,
    migration: "20261030050000_activate_user_report_rls",
    migrationSha256:
      "0c488a187a0f2389d32c2860f03e39d6a93dede288a9caf43483fe87c1f626fc",
    rollbackPath: "docs/rls-drafts/user-report-activation-rollback.sql",
    rollbackSha256:
      "db500b9c9f25092946c9742ee4fbe5ab20d069741dd4a43d157c4ddb6514c1dc",
    table: "UserReport",
    mode: "policyless_combined_enable_force",
    policies: NO_POLICIES,
    predecessorRuntimePrivileges: PREDECESSOR_CRUD,
    activatedRuntimePrivileges: NO_PRIVILEGES,
    activatedStaffPrivileges: NO_PRIVILEGES,
    activatedPublicPrivileges: NO_PRIVILEGES,
    sourceTests: Object.freeze([
      "tests/block-report-seller-faq-rls-activation.test.mjs",
    ]),
    rollbackTriggerDrops: Object.freeze([]),
    functionChanges: NO_FUNCTION_CHANGES,
  }),
  seller_faq_v1: Object.freeze({
    preparationReleaseId: "seller_faq_v1",
    minimumCompatibleAppCommit: BLOCK_REPORT_FAQ_MINIMUM_COMPATIBLE_COMMIT,
    migration: "20261030060000_activate_seller_faq_rls",
    migrationSha256:
      "d79661da61c150e893e927ea389afcaede307ad3c8b45b95977ce38e26634154",
    rollbackPath: "docs/rls-drafts/seller-faq-activation-rollback.sql",
    rollbackSha256:
      "877666c051dacca7ef4e9ff169437fde8d01360b972966d6914bd79ebfb45150",
    table: "SellerFaq",
    mode: "policyless_combined_enable_force",
    policies: NO_POLICIES,
    predecessorRuntimePrivileges: PREDECESSOR_CRUD,
    activatedRuntimePrivileges: NO_PRIVILEGES,
    activatedStaffPrivileges: NO_PRIVILEGES,
    activatedPublicPrivileges: NO_PRIVILEGES,
    sourceTests: Object.freeze([
      "tests/block-report-seller-faq-rls-activation.test.mjs",
    ]),
    rollbackTriggerDrops: Object.freeze([]),
    functionChanges: NO_FUNCTION_CHANGES,
  }),
  listing_domain_v1: Object.freeze({
    preparationReleaseId: "listing_domain_v1",
    minimumCompatibleAppCommit: "5a10c0df3282ec400ca6785922aceab11d4e7ed9",
    migration: "20261102060000_activate_listing_domain_rls",
    migrationSha256: "49b7c1700d4db1cc6434a6bcaa2e6577df6c31fb762737553cfee62034c5b168",
    rollbackPath: "docs/rls-drafts/listing-domain-activation-rollback.sql",
    rollbackSha256: "7033b6c3dbd664f802c2a16fb4c8300e236e08c5b25accbd675f09e5472b6f6a",
    table: "Listing",
    tables: LISTING_DOMAIN_TABLES,
    mode: "public_catalog_combined_enable_force",
    policies: Object.freeze([
      Object.freeze({
        table: "Listing",
        name: "listing_public_select",
        command: "r",
        permissive: true,
        roles: Object.freeze(["grainline_app_runtime"]),
        using: `((status = 'ACTIVE'::"ListingStatus") AND ("isPrivate" = false) AND ("archivedAt" IS NULL) AND ("sellerPubliclyOrderable" = true))`,
        withCheck: null,
      }),
      Object.freeze({
        table: "Photo",
        name: "photo_public_select",
        command: "r",
        permissive: true,
        roles: Object.freeze(["grainline_app_runtime"]),
        using: `(EXISTS ( SELECT 1
   FROM "Listing" listing
  WHERE ((listing.id = "Photo"."listingId") AND (listing.status = 'ACTIVE'::"ListingStatus") AND (listing."isPrivate" = false) AND (listing."archivedAt" IS NULL) AND (listing."sellerPubliclyOrderable" = true))))`,
        withCheck: null,
      }),
      Object.freeze({
        table: "ListingVariantGroup",
        name: "listing_variant_group_public_select",
        command: "r",
        permissive: true,
        roles: Object.freeze(["grainline_app_runtime"]),
        using: `(EXISTS ( SELECT 1
   FROM "Listing" listing
  WHERE ((listing.id = "ListingVariantGroup"."listingId") AND (listing.status = 'ACTIVE'::"ListingStatus") AND (listing."isPrivate" = false) AND (listing."archivedAt" IS NULL) AND (listing."sellerPubliclyOrderable" = true))))`,
        withCheck: null,
      }),
      Object.freeze({
        table: "ListingVariantOption",
        name: "listing_variant_option_public_select",
        command: "r",
        permissive: true,
        roles: Object.freeze(["grainline_app_runtime"]),
        using: `(EXISTS ( SELECT 1
   FROM ("ListingVariantGroup" variant_group
     JOIN "Listing" listing ON ((listing.id = variant_group."listingId")))
  WHERE ((variant_group.id = "ListingVariantOption"."groupId") AND (listing.status = 'ACTIVE'::"ListingStatus") AND (listing."isPrivate" = false) AND (listing."archivedAt" IS NULL) AND (listing."sellerPubliclyOrderable" = true))))`,
        withCheck: null,
      }),
    ]),
    predecessorRuntimePrivileges: PREDECESSOR_CRUD,
    activatedRuntimePrivileges: NO_PRIVILEGES,
    activatedRuntimeColumns: LISTING_DOMAIN_PUBLIC_COLUMNS,
    activatedStaffPrivileges: NO_PRIVILEGES,
    activatedPublicPrivileges: NO_PRIVILEGES,
    sourceTests: Object.freeze(["tests/listing-domain-rls-activation.test.mjs"]),
    rollbackTriggerDrops: Object.freeze([]),
    functionChanges: NO_FUNCTION_CHANGES,
  }),
  commission_domain_v1: Object.freeze({
    preparationReleaseId: "commission_domain_v1",
    minimumCompatibleAppCommit: "8b6b34c4ba3bfe3a85dd3e352176d4c7e9a6c9eb",
    migration: "20261113020000_activate_commission_domain_rls",
    migrationSha256: "b84685453deef07f43cce445982eb6f0859ac9ee59442b5d4f0302d87525664f",
    rollbackPath: "docs/rls-drafts/commission-domain-activation-rollback.sql",
    rollbackSha256: "1c3c261fba15245cd505183d063a9000453d941aec7261f7cd298a8570c2b2d5",
    table: "CommissionRequest",
    tables: Object.freeze(["CommissionRequest", "CommissionInterest"]),
    mode: "policyless_domain_combined_enable_force",
    policies: NO_POLICIES,
    predecessorRuntimePrivileges: PREDECESSOR_CRUD,
    activatedRuntimePrivileges: NO_PRIVILEGES,
    activatedStaffPrivileges: NO_PRIVILEGES,
    activatedPublicPrivileges: NO_PRIVILEGES,
    sourceTests: Object.freeze([
      "tests/commission-domain-rls-activation.test.mjs",
    ]),
    rollbackTriggerDrops: Object.freeze([]),
    functionChanges: Object.freeze({
      retained: Object.freeze([
        Object.freeze({
          name: "grainline_message_create_commission_interest",
          arguments: "text, text, text, text, text",
          sourceMd5: "8247283d3e79765eceac777d091b0dd0",
          securityDefiner: true,
          predecessorExecuteRole: "runtime",
          activatedExecuteRole: "none",
        }),
        Object.freeze({
          name: "grainline_direct_upload_sync_commission_request",
          arguments: "text, text",
          sourceMd5: "ade11756e28500c0c17f053c6e0a5b65",
          securityDefiner: true,
          predecessorExecuteRole: "runtime",
          activatedExecuteRole: "none",
        }),
        Object.freeze({
          name: "grainline_seller_service_commission_interest_targets",
          arguments: "text, integer",
          sourceMd5: "ea3bea27379b693177990a09cc5f2651",
          securityDefiner: true,
          predecessorExecuteRole: "runtime",
          activatedExecuteRole: "none",
        }),
      ]),
      replacements: Object.freeze([]),
      additions: Object.freeze([]),
    }),
  }),
  admin_audit_log_v1: Object.freeze({
    preparationReleaseId: "admin_audit_log_v1",
    minimumCompatibleAppCommit:
      "0350b1c47e884b6da900136c81c05a4d7bb49435",
    migration: "20261102020000_activate_admin_audit_log_rls",
    migrationSha256:
      "6e1f00ae7fb10d64ee67d65804bd8400e08b1468db6855913faddf43a27ecc6b",
    rollbackPath: "docs/rls-drafts/admin-audit-log-activation-rollback.sql",
    rollbackSha256:
      "cf5e26d9ba81997239c186721d7c477a562cdbf48d663d837f281ae88727706f",
    table: "AdminAuditLog",
    mode: "policyless_combined_enable_force",
    policies: NO_POLICIES,
    predecessorRuntimePrivileges: PREDECESSOR_CRUD,
    activatedRuntimePrivileges: NO_PRIVILEGES,
    activatedStaffPrivileges: NO_PRIVILEGES,
    activatedAccountDeletionPrivileges: NO_PRIVILEGES,
    activatedPublicPrivileges: NO_PRIVILEGES,
    companionAuthority: ACCOUNT_DELETION_SIDE_EFFECT_AUTHORITY,
    sourceTests: Object.freeze([
      "tests/admin-audit-log-rls-activation.test.mjs",
    ]),
    reviewedSuccessorFunctions: Object.freeze([
      Object.freeze({
        name: "grainline_seller_staff_listing_review_transition",
        arguments: "text, text, text, text, timestamp without time zone",
        executeRole: "staff",
        sourceMd5: "b5d1b63fea0f7e56b366a9e80e9f38e4",
        securityDefiner: true,
        volatility: "v",
      }),
      Object.freeze({
        name: "grainline_seller_staff_listing_remove_transition",
        arguments: "text, text, text, timestamp without time zone",
        executeRole: "staff",
        sourceMd5: "2b657d81f4f84053e10781018a80eef6",
        securityDefiner: true,
        volatility: "v",
      }),
      Object.freeze({
        name: "grainline_seller_staff_listing_undo_transition",
        arguments: "text, text, text",
        executeRole: "staff",
        sourceMd5: "6dcbda0ca1fda2f0be64d674ac397168",
        securityDefiner: true,
        volatility: "v",
      }),
    ]),
    rollbackTriggerDrops: Object.freeze([]),
    functionChanges: Object.freeze({
      retained: Object.freeze([]),
      replacements: Object.freeze([]),
      inPlaceReplacements: Object.freeze([
        Object.freeze({
          name: "grainline_account_deletion_side_effect_complete",
          arguments: "text, bigint, uuid",
          executeRoles: Object.freeze(["account_deletion"]),
          securityDefiner: true,
          volatility: "v",
          predecessorMigrationPath:
            "prisma/migrations/20261011170000_prepare_account_deletion_side_effect_claim_fence/migration.sql",
          predecessorMigrationPathEnv:
            "ACCOUNT_DELETION_CLAIM_FENCE_PREPARATION_MIGRATION_PATH",
          predecessorMigrationSha256:
            "2b79282ad52c8f4f5c417eebeb1593b157bd66b8fd66d792185865383e1f5924",
          predecessorSourceSha256:
            "852fa8760b660e877ef1aaf0698d1c409c9a90b46b856813b46c34969da7da12",
        }),
        Object.freeze({
          name: "grainline_admin_audit_account_deletion_candidates",
          arguments: "text, bigint, uuid, text[], text[], text, integer",
        }),
        Object.freeze({
          name: "grainline_admin_audit_account_deletion_redaction_plans_enqueue",
          arguments: "text, bigint, uuid, text[], text[], jsonb",
        }),
        Object.freeze({
          name: "grainline_admin_audit_account_deletion_redaction_apply",
          arguments: "text, bigint, uuid, text",
        }),
      ]),
      additions: Object.freeze([
        Object.freeze({
          name: "grainline_admin_audit_redaction_json_transition_safe",
          arguments: "jsonb, jsonb",
          executeRole: "none",
          securityDefiner: false,
          volatility: "i",
        }),
      ]),
    }),
  }),
});

export const PRIVATE_TABLE_RLS_ACTIVATION_BATCHES = Object.freeze({
  owner_social_verification_v1: Object.freeze([
    "favorite_v1",
    "follow_v1",
    "review_vote_v1",
    "maker_verification_v1",
  ]),
  block_report_seller_faq_v1: Object.freeze([
    "block_v1",
    "user_report_v1",
    "seller_faq_v1",
  ]),
});

const PRIVATE_TABLE_RLS_ACTIVATION_LATER_PENDING = Object.freeze({
  block_report_seller_faq_v1: Object.freeze([
    "20261101020000_narrow_service_reference_runtime_privileges",
    "20261101080000_prepare_email_service_least_privilege",
  ]),
});

const LISTING_DOMAIN_LATER_SOURCES = Object.freeze([
  "20261113010000_prepare_commission_domain_authorities",
  "20261113020000_activate_commission_domain_rls",
  "20261130010000_correct_pending_order_case_eligibility",
  "20261201010000_correct_seller_featured_listing_eligibility",
  "20261201020000_enqueue_direct_message_email_outbox",
  "20261202010000_prepare_order_seller_payout_ledger",
  "20261202020000_prepare_user_clerk_lifecycle_sync",
  "20261208010000_prepare_private_message_attachments",
  "20261212010000_prepare_usability_read_projections",
  "20261212020000_correct_seller_refund_queue",
  "20261222010000_prepare_admin_seller_timeline",
  "20261222020000_prepare_admin_marketplace_activity",
  "20261222030000_prepare_seller_list_buyer_email_removal",
  "20261228010000_correct_catalog_in_stock_availability",
  "20261230120000_correct_shop_update_removal",
  "20261230123000_prepare_order_refund_history_readers",
  "20261231100000_prepare_order_label_dispatch_journal",
  "20261231110000_prepare_order_label_quote_snapshot",
  "20261231113000_retain_featured_listing_choices",
  "20261231114500_correct_direct_message_email_recipient_throttle",
  "20261231115000_prepare_review_reply_preferences",
  "20261231115100_enable_review_reply_notice",
  "20261231115200_isolate_internal_support_exports",
  "20261231115300_read_staff_support_ticket",
  "20261231115400_shortcut_empty_refund_history",
]);
const COMMISSION_DOMAIN_LATER_SOURCES = Object.freeze([
  "20261130010000_correct_pending_order_case_eligibility",
  "20261201010000_correct_seller_featured_listing_eligibility",
  "20261201020000_enqueue_direct_message_email_outbox",
  "20261202010000_prepare_order_seller_payout_ledger",
  "20261202020000_prepare_user_clerk_lifecycle_sync",
  "20261208010000_prepare_private_message_attachments",
  "20261212010000_prepare_usability_read_projections",
  "20261212020000_correct_seller_refund_queue",
  "20261222010000_prepare_admin_seller_timeline",
  "20261222020000_prepare_admin_marketplace_activity",
  "20261222030000_prepare_seller_list_buyer_email_removal",
  "20261228010000_correct_catalog_in_stock_availability",
  "20261230120000_correct_shop_update_removal",
  "20261230123000_prepare_order_refund_history_readers",
  "20261231100000_prepare_order_label_dispatch_journal",
  "20261231110000_prepare_order_label_quote_snapshot",
  "20261231113000_retain_featured_listing_choices",
  "20261231114500_correct_direct_message_email_recipient_throttle",
  "20261231115000_prepare_review_reply_preferences",
  "20261231115100_enable_review_reply_notice",
  "20261231115200_isolate_internal_support_exports",
  "20261231115300_read_staff_support_ticket",
  "20261231115400_shortcut_empty_refund_history",
]);
const ADMIN_AUDIT_LOG_LATER_SOURCES = Object.freeze([
  "20261102050000_prepare_listing_domain_authorities",
  "20261102060000_activate_listing_domain_rls",
  ...LISTING_DOMAIN_LATER_SOURCES,
]);
const BLOCK_REPORT_SELLER_FAQ_LATER_SOURCES = Object.freeze([
  "20261101020000_narrow_service_reference_runtime_privileges",
  "20261101080000_prepare_email_service_least_privilege",
  "20261101090000_activate_email_service_least_privilege",
  "20261102010000_prepare_admin_audit_log_authorities",
  "20261102020000_activate_admin_audit_log_rls",
  ...ADMIN_AUDIT_LOG_LATER_SOURCES,
]);
const OWNER_SOCIAL_VERIFICATION_LATER_SOURCES = Object.freeze([
  "20261030010000_prepare_block_authorities",
  "20261030020000_prepare_user_report_authorities",
  "20261030030000_prepare_seller_faq_authorities",
  "20261030040000_activate_block_rls",
  "20261030050000_activate_user_report_rls",
  "20261030060000_activate_seller_faq_rls",
  ...BLOCK_REPORT_SELLER_FAQ_LATER_SOURCES,
]);
const PRIVATE_TABLE_RLS_ACTIVATION_LATER_SOURCES = Object.freeze({
  favorite_v1: Object.freeze([
    "20261028060000_activate_follow_rls",
    "20261028070000_activate_review_vote_rls",
    "20261028080000_activate_maker_verification_rls",
    ...OWNER_SOCIAL_VERIFICATION_LATER_SOURCES,
  ]),
  follow_v1: Object.freeze([
    "20261028070000_activate_review_vote_rls",
    "20261028080000_activate_maker_verification_rls",
    ...OWNER_SOCIAL_VERIFICATION_LATER_SOURCES,
  ]),
  review_vote_v1: Object.freeze([
    "20261028080000_activate_maker_verification_rls",
    ...OWNER_SOCIAL_VERIFICATION_LATER_SOURCES,
  ]),
  maker_verification_v1: OWNER_SOCIAL_VERIFICATION_LATER_SOURCES,
  owner_social_verification_v1: OWNER_SOCIAL_VERIFICATION_LATER_SOURCES,
  block_report_seller_faq_v1: BLOCK_REPORT_SELLER_FAQ_LATER_SOURCES,
  admin_audit_log_v1: ADMIN_AUDIT_LOG_LATER_SOURCES,
  listing_domain_v1: LISTING_DOMAIN_LATER_SOURCES,
  commission_domain_v1: COMMISSION_DOMAIN_LATER_SOURCES,
});

function stopped(message) {
  return new Error(`private-table RLS activation stopped: ${message}`);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function artifact(rootDir, relativePath, expectedDigest, label) {
  const absolutePath = path.isAbsolute(relativePath)
    ? relativePath
    : path.join(rootDir, relativePath);
  const bytes = readFileSync(absolutePath);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== expectedDigest) throw stopped(`${label} digest drifted`);
  return Object.freeze({
    path: absolutePath,
    digest,
    sql: bytes.toString("utf8"),
  });
}

function signatureLiteral(entry) {
  return `public.${entry.name}(${entry.arguments.replace(/,\s+/gu, ",")})`;
}

export function privateTableRlsActivation(releaseId) {
  if (typeof releaseId !== "string" || !RELEASE_ID_PATTERN.test(releaseId)) {
    throw stopped("release id is invalid");
  }
  const release = PRIVATE_TABLE_RLS_ACTIVATIONS[releaseId];
  if (!release) throw stopped("release id is not reviewed");
  const preparation = privateTablePreparation(release.preparationReleaseId);
  if (preparation.table !== release.table) {
    throw stopped("preparation table drifted");
  }
  return Object.freeze({ ...release, preparation });
}

export function privateTableRlsActivationReleaseIds(selectionId) {
  if (typeof selectionId !== "string" || !RELEASE_ID_PATTERN.test(selectionId)) {
    throw stopped("release id is invalid");
  }
  if (PRIVATE_TABLE_RLS_ACTIVATIONS[selectionId]) {
    return Object.freeze([selectionId]);
  }
  const batch = PRIVATE_TABLE_RLS_ACTIVATION_BATCHES[selectionId];
  if (!batch) throw stopped("release id is not reviewed");
  const releases = batch.map((releaseId) => privateTableRlsActivation(releaseId));
  const migrations = releases.map((release) => release.migration);
  if (new Set(batch).size !== batch.length || new Set(migrations).size !== migrations.length) {
    throw stopped("batch contains duplicate releases");
  }
  const sortedMigrations = [...migrations].sort((left, right) => left.localeCompare(right));
  if (migrations.join("|") !== sortedMigrations.join("|")) {
    throw stopped("batch migrations are not ordered");
  }
  const minimumCommits = new Set(
    releases.map((release) => release.minimumCompatibleAppCommit),
  );
  if (minimumCommits.size !== 1) {
    throw stopped("batch minimum compatible app commits differ");
  }
  return batch;
}

export function privateTableRlsActivationLaterPendingMigrations(selectionId) {
  privateTableRlsActivationReleaseIds(selectionId);
  return PRIVATE_TABLE_RLS_ACTIVATION_LATER_PENDING[selectionId]
    ?? Object.freeze([]);
}

export function privateTableRlsActivationLaterSourceMigrations(selectionId) {
  privateTableRlsActivationReleaseIds(selectionId);
  return PRIVATE_TABLE_RLS_ACTIVATION_LATER_SOURCES[selectionId]
    ?? Object.freeze([]);
}

export function privateTableRlsActivationMigrationPath(release) {
  return `prisma/migrations/${release.migration}/migration.sql`;
}

function migrationPathOverride(releaseId, envByRelease, genericEnvName) {
  const releaseEnvName = envByRelease[releaseId];
  const releasePath = releaseEnvName
    ? process.env[releaseEnvName]?.trim()
    : undefined;
  const configured = releasePath || process.env[genericEnvName]?.trim();
  if (!configured) return undefined;
  return configured.endsWith("/migration.sql")
    ? configured
    : `${configured}/migration.sql`;
}

function externalPredecessorMigrationPath(change) {
  const configured = change.predecessorMigrationPathEnv === undefined
    ? undefined
    : process.env[change.predecessorMigrationPathEnv]?.trim();
  return configured || change.predecessorMigrationPath;
}

export function privateTablePreparationMigrationOverride(releaseId) {
  return migrationPathOverride(
    releaseId,
    PREPARATION_MIGRATION_PATH_ENV_BY_RELEASE,
    "PRIVATE_TABLE_PREPARATION_MIGRATION_PATH",
  );
}

export function privateTableRlsActivationMigrationOverride(releaseId) {
  return migrationPathOverride(
    releaseId,
    ACTIVATION_MIGRATION_PATH_ENV_BY_RELEASE,
    "PRIVATE_TABLE_RLS_ACTIVATION_MIGRATION_PATH",
  );
}

export function verifyPrivateTableRlsActivationSource(
  releaseId,
  rootDir = process.cwd(),
) {
  const release = privateTableRlsActivation(releaseId);
  const preparation = verifyPrivateTablePreparationSource(
    release.preparationReleaseId,
    rootDir,
    privateTablePreparationMigrationOverride(releaseId),
  );
  const activation = artifact(
    rootDir,
    privateTableRlsActivationMigrationOverride(releaseId)
      || privateTableRlsActivationMigrationPath(release),
    release.migrationSha256,
    "activation migration",
  );
  const rollback = artifact(
    rootDir,
    release.rollbackPath,
    release.rollbackSha256,
    "rollback",
  );
  if (
    !Array.isArray(release.policies)
    || new Set(release.policies.map((policy) => policy.name)).size
      !== release.policies.length
    || release.policies.some((policy) => (
      !/^[a-z][a-z0-9_]{2,63}$/u.test(policy.name)
      || !["r", "a", "w", "d"].includes(policy.command)
      || policy.permissive !== true
      || !Array.isArray(policy.roles)
      || policy.roles.length < 1
      || typeof policy.using !== "string"
      || (policy.withCheck !== null && typeof policy.withCheck !== "string")
    ))
  ) {
    throw stopped("policy catalog is invalid");
  }
  if (
    !Array.isArray(release.sourceTests)
    || release.sourceTests.length < 1
    || release.sourceTests.some((testPath) => (
      typeof testPath !== "string"
      || !/^tests\/[A-Za-z0-9._-]+\.test\.mjs$/u.test(testPath)
    ))
  ) {
    throw stopped("source-test catalog is invalid");
  }
  const companionAuthority = release.companionAuthority;
  if (companionAuthority !== undefined && (
    companionAuthority !== ACCOUNT_DELETION_SIDE_EFFECT_AUTHORITY
    || release.table !== "AdminAuditLog"
    || companionAuthority.predecessorPolicies.length !== 1
    || companionAuthority.activatedPolicies.length !== 3
    || companionAuthority.predecessorPrivileges.join("|") !== PREDECESSOR_CRUD.join("|")
    || companionAuthority.activatedPrivileges.join("|") !== "SELECT|INSERT|DELETE"
  )) {
    throw stopped("companion authority catalog is invalid");
  }
  const reviewedSuccessorFunctions = release.reviewedSuccessorFunctions ?? [];
  if (
    !Array.isArray(reviewedSuccessorFunctions)
    || new Set(reviewedSuccessorFunctions.map(signatureLiteral)).size
      !== reviewedSuccessorFunctions.length
    || reviewedSuccessorFunctions.some((entry) => (
      typeof entry.name !== "string"
      || typeof entry.arguments !== "string"
      || entry.executeRole !== "staff"
      || !/^[0-9a-f]{32}$/u.test(entry.sourceMd5 ?? "")
      || entry.securityDefiner !== true
      || entry.volatility !== "v"
      || !activation.sql.includes(`'${signatureLiteral(entry)}'`)
      || !activation.sql.includes(`'${entry.sourceMd5}'`)
    ))
  ) {
    throw stopped("reviewed successor function catalog drifted");
  }
  if (release.mode === "policyless_domain_combined_enable_force") {
    if (
      !Array.isArray(release.tables)
      || release.tables.length < 2
      || new Set(release.tables).size !== release.tables.length
      || !release.tables.includes(release.table)
      || release.policies.length !== 0
      || release.activatedRuntimePrivileges.length !== 0
      || release.activatedStaffPrivileges.length !== 0
      || release.activatedPublicPrivileges.length !== 0
      || release.functionChanges.replacements.length !== 0
      || release.functionChanges.additions.length !== 0
    ) {
      throw stopped("policyless-domain activation catalog is invalid");
    }
    const activationLock = activation.sql.match(
      /LOCK\s+TABLE\s+([\s\S]*?)\s+IN\s+ACCESS\s+EXCLUSIVE\s+MODE/iu,
    )?.[1] ?? "";
    const rollbackLock = rollback.sql.match(
      /LOCK\s+TABLE\s+([\s\S]*?)\s+IN\s+ACCESS\s+EXCLUSIVE\s+MODE/iu,
    )?.[1] ?? "";
    for (const table of release.tables) {
      const tablePattern = `public\\."${escapeRegExp(table)}"`;
      if (
        !activationLock.includes(`public."${table}"`)
        || !rollbackLock.includes(`public."${table}"`)
        || !new RegExp(`ALTER\\s+TABLE\\s+${tablePattern}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, "iu").test(activation.sql)
        || !new RegExp(`ALTER\\s+TABLE\\s+${tablePattern}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`, "iu").test(activation.sql)
        || !new RegExp(`ALTER\\s+TABLE\\s+${tablePattern}\\s+NO\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`, "iu").test(rollback.sql)
        || !new RegExp(`ALTER\\s+TABLE\\s+${tablePattern}\\s+DISABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, "iu").test(rollback.sql)
      ) {
        throw stopped(`policyless-domain table transition drifted for ${table}`);
      }
    }
    if (
      /\bCREATE\s+POLICY\b/iu.test(activation.sql)
      || /\b(?:NO\s+FORCE|DISABLE)\s+ROW\s+LEVEL\s+SECURITY\b/iu.test(activation.sql)
      || /\b(?:ENABLE|FORCE)\s+ROW\s+LEVEL\s+SECURITY\b/iu.test(
        rollback.sql.replace(/NO\s+FORCE\s+ROW\s+LEVEL\s+SECURITY/giu, ""),
      )
      || /\bCREATE\s+POLICY\b/iu.test(rollback.sql)
      || /\bDROP\s+(?:TABLE|COLUMN|FUNCTION|TRIGGER|POLICY)\b/iu.test(activation.sql)
      || /\bDROP\s+(?:TABLE|COLUMN|FUNCTION|TRIGGER|POLICY)\b/iu.test(rollback.sql)
    ) {
      throw stopped("policyless-domain activation or rollback is destructive");
    }
    for (const entry of preparation.release.functions) {
      const literal = signatureLiteral(entry).replaceAll("'", "''");
      if (!activation.sql.includes(`'${literal}'`)) {
        throw stopped(`reviewed operation ${literal} is absent from activation preflight`);
      }
    }
    for (const change of release.functionChanges.retained) {
      const literal = signatureLiteral(change);
      if (
        !activation.sql.includes(literal)
        || !rollback.sql.includes(literal)
        || !/^[0-9a-f]{32}$/u.test(change.sourceMd5)
        || typeof change.securityDefiner !== "boolean"
        || change.predecessorExecuteRole !== "runtime"
        || change.activatedExecuteRole !== "none"
      ) {
        throw stopped(`retained function transition drifted for ${literal}`);
      }
    }
    return Object.freeze({
      releaseId,
      release,
      preparation,
      migrationPath: activation.path,
      migrationDigest: activation.digest,
      rollbackPath: rollback.path,
      rollbackDigest: rollback.digest,
      activeFunctionSources: new Map(),
    });
  }
  if (release.mode === "public_catalog_combined_enable_force") {
    if (
      !Array.isArray(release.tables)
      || release.tables.length < 2
      || new Set(release.tables).size !== release.tables.length
      || !release.tables.includes(release.table)
      || !release.activatedRuntimeColumns
      || Object.keys(release.activatedRuntimeColumns).sort().join("|")
        !== [...release.tables].sort().join("|")
      || release.activatedRuntimePrivileges.length !== 0
      || release.functionChanges !== NO_FUNCTION_CHANGES
    ) {
      throw stopped("public-catalog activation catalog is invalid");
    }
    const activationPolicyNames = [
      ...activation.sql.matchAll(/\bCREATE\s+POLICY\s+([a-z][a-z0-9_]*)/giu),
    ].map((match) => match[1]).sort();
    const expectedPolicyNames = release.policies.map((policy) => policy.name).sort();
    if (activationPolicyNames.join("|") !== expectedPolicyNames.join("|")) {
      throw stopped("activation policy set drifted");
    }
    const rollbackPolicyNames = [
      ...rollback.sql.matchAll(/\bDROP\s+POLICY\s+([a-z][a-z0-9_]*)/giu),
    ].map((match) => match[1]).sort();
    if (rollbackPolicyNames.join("|") !== expectedPolicyNames.join("|")) {
      throw stopped("rollback policy set drifted");
    }
    const columnGrants = new Map(
      [...activation.sql.matchAll(
        /GRANT\s+SELECT\s*\(([\s\S]*?)\)\s+ON\s+TABLE\s+public\."([^"]+)"\s+TO\s+grainline_app_runtime/giu,
      )].map((match) => [
        match[2],
        match[1].split(",").map((column) => column.trim().replace(/^"|"$/gu, "")),
      ]),
    );
    for (const table of release.tables) {
      const quotedTable = escapeRegExp(table);
      const tablePattern = `public\\."${quotedTable}"`;
      if (
        !new RegExp(`ALTER\\s+TABLE\\s+${tablePattern}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, "iu").test(activation.sql)
        || !new RegExp(`ALTER\\s+TABLE\\s+${tablePattern}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`, "iu").test(activation.sql)
        || !new RegExp(`ALTER\\s+TABLE\\s+${tablePattern}\\s+NO\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`, "iu").test(rollback.sql)
        || !new RegExp(`ALTER\\s+TABLE\\s+${tablePattern}\\s+DISABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, "iu").test(rollback.sql)
      ) {
        throw stopped(`public-catalog table transition drifted for ${table}`);
      }
      const actualColumns = columnGrants.get(table);
      if (!actualColumns || actualColumns.join("|") !== release.activatedRuntimeColumns[table].join("|")) {
        throw stopped(`public-catalog column grant drifted for ${table}`);
      }
    }
    for (const policy of release.policies) {
      if (
        !release.tables.includes(policy.table)
        || !new RegExp(`CREATE\\s+POLICY\\s+${escapeRegExp(policy.name)}\\s+ON\\s+public\\."${escapeRegExp(policy.table)}"`, "iu").test(activation.sql)
        || !new RegExp(`DROP\\s+POLICY\\s+${escapeRegExp(policy.name)}\\s+ON\\s+public\\."${escapeRegExp(policy.table)}"`, "iu").test(rollback.sql)
      ) {
        throw stopped(`reviewed policy ${policy.name} table binding drifted`);
      }
    }
    const activationLock = activation.sql.match(
      /LOCK\s+TABLE\s+([\s\S]*?)\s+IN\s+ACCESS\s+EXCLUSIVE\s+MODE/iu,
    )?.[1] ?? "";
    const rollbackLock = rollback.sql.match(
      /LOCK\s+TABLE\s+([\s\S]*?)\s+IN\s+ACCESS\s+EXCLUSIVE\s+MODE/iu,
    )?.[1] ?? "";
    if (release.tables.some((table) => (
      !activationLock.includes(`public."${table}"`)
      || !rollbackLock.includes(`public."${table}"`)
    ))) {
      throw stopped("public-catalog lock set drifted");
    }
    if (
      /\b(?:NO\s+FORCE|DISABLE)\s+ROW\s+LEVEL\s+SECURITY\b/iu.test(activation.sql)
      || /\bCREATE\s+POLICY\b/iu.test(rollback.sql)
      || /\bDROP\s+(?:TABLE|COLUMN|FUNCTION|TRIGGER)\b/iu.test(activation.sql)
      || /\bDROP\s+(?:TABLE|COLUMN|FUNCTION|TRIGGER)\b/iu.test(rollback.sql)
    ) {
      throw stopped("public-catalog activation or rollback is destructive");
    }
    for (const entry of preparation.release.functions) {
      const literal = signatureLiteral(entry).replaceAll("'", "''");
      if (!activation.sql.includes(`'${literal}'`)) {
        throw stopped(`reviewed operation ${literal} is absent from activation preflight`);
      }
    }
    return Object.freeze({
      releaseId,
      release,
      preparation,
      migrationPath: activation.path,
      migrationDigest: activation.digest,
      rollbackPath: rollback.path,
      rollbackDigest: rollback.digest,
      activeFunctionSources: new Map(),
    });
  }
  const quotedTable = escapeRegExp(release.table);
  const tablePattern = `public\\."${quotedTable}"`;
  const activationTableStatements = [
    ...activation.sql.matchAll(/\b(?:ALTER|LOCK)\s+TABLE\s+public\."([^"]+)"/giu),
  ].map((match) => match[1]);
  const activationLock = activation.sql.match(
    /LOCK\s+TABLE\s+([\s\S]*?)\s+IN\s+ACCESS\s+EXCLUSIVE\s+MODE/iu,
  )?.[1] ?? "";
  const rollbackLock = rollback.sql.match(
    /LOCK\s+TABLE\s+([\s\S]*?)\s+IN\s+ACCESS\s+EXCLUSIVE\s+MODE/iu,
  )?.[1] ?? "";
  if (
    !["owner_policy_combined_enable_force", "policyless_combined_enable_force"]
      .includes(release.mode)
    || (release.mode === "policyless_combined_enable_force"
      && release.policies.length !== 0)
    || (release.mode === "owner_policy_combined_enable_force"
      && release.policies.length === 0)
    || !new RegExp(
      `ALTER\\s+TABLE\\s+${tablePattern}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`,
      "iu",
    ).test(activation.sql)
    || !new RegExp(
      `ALTER\\s+TABLE\\s+${tablePattern}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`,
      "iu",
    ).test(activation.sql)
    || !new RegExp(
      `REVOKE\\s+ALL(?:\\s+PRIVILEGES)?\\s+ON\\s+TABLE\\s+${tablePattern}[\\s\\S]*?FROM\\s+PUBLIC,\\s*grainline_app_runtime(?:,\\s*grainline_staff_read_runtime)?`,
      "iu",
    ).test(activation.sql)
    || !activationLock.includes(`public."${release.table}"`)
    || (companionAuthority !== undefined
      && !activationLock.includes(`public."${companionAuthority.table}"`))
    || activationTableStatements.length !== 3
    || activationTableStatements.some((table) => table !== release.table)
    || /\b(?:NO\s+FORCE|DISABLE)\s+ROW\s+LEVEL\s+SECURITY\b/iu.test(activation.sql)
    || /\bDROP\s+(?:TABLE|COLUMN|TRIGGER)\b/iu.test(activation.sql)
  ) {
    throw stopped("migration is not the reviewed combined activation shape");
  }
  for (const policy of release.policies) {
    if (!new RegExp(
      `CREATE\\s+POLICY\\s+${escapeRegExp(policy.name)}\\s+ON\\s+${tablePattern}`,
      "iu",
    ).test(activation.sql)) {
      throw stopped(`reviewed policy ${policy.name} is absent from activation`);
    }
  }
  for (const policy of companionAuthority?.activatedPolicies ?? []) {
    if (!new RegExp(
      `CREATE\\s+POLICY\\s+"?${escapeRegExp(policy.name)}"?\\s+ON\\s+public\\."${escapeRegExp(companionAuthority.table)}"`,
      "iu",
    ).test(activation.sql)) {
      throw stopped(`reviewed companion policy ${policy.name} is absent from activation`);
    }
  }
  const activationPolicyNames = [
    ...activation.sql.matchAll(/\bCREATE\s+POLICY\s+"?([A-Za-z][A-Za-z0-9_]*)"?/gu),
  ].map((match) => match[1]).sort();
  const expectedPolicyNames = [
    ...release.policies,
    ...(companionAuthority?.activatedPolicies ?? []),
  ].map((policy) => policy.name).sort();
  if (activationPolicyNames.join("|") !== expectedPolicyNames.join("|")) {
    throw stopped("activation policy set drifted");
  }
  const activationDroppedPolicyNames = [
    ...activation.sql.matchAll(/\bDROP\s+POLICY\s+"?([A-Za-z][A-Za-z0-9_]*)"?/gu),
  ].map((match) => match[1]).sort();
  const expectedActivationDroppedPolicyNames = (
    companionAuthority?.predecessorPolicies ?? []
  ).map((policy) => policy.name).sort();
  if (
    activationDroppedPolicyNames.join("|")
      !== expectedActivationDroppedPolicyNames.join("|")
  ) {
    throw stopped("activation predecessor policy set drifted");
  }
  const activatedPrivileges = release.activatedRuntimePrivileges.join(",\\s*");
  const activationGrant = new RegExp(
    `GRANT\\s+${activatedPrivileges}\\s+ON\\s+TABLE\\s+${tablePattern}\\s+TO\\s+grainline_app_runtime`,
    "iu",
  );
  if (
    (release.activatedRuntimePrivileges.length > 0 && !activationGrant.test(activation.sql))
    || (release.activatedRuntimePrivileges.length === 0
      && new RegExp(`GRANT[\\s\\S]{0,120}ON\\s+TABLE\\s+${tablePattern}`, "iu")
        .test(activation.sql))
  ) {
    throw stopped("activation runtime grant shape drifted");
  }
  if (companionAuthority !== undefined && !new RegExp(
    `GRANT\\s+SELECT,\\s*INSERT,\\s*DELETE\\s+ON\\s+TABLE\\s+public\\."${escapeRegExp(companionAuthority.table)}"\\s+TO\\s+grainline_account_deletion_runtime`,
    "iu",
  ).test(activation.sql)) {
    throw stopped("activation companion grant shape drifted");
  }
  for (const entry of [
    ...preparation.release.functions,
    ...(preparation.release.retainedFunctions ?? []),
  ]) {
    const literal = signatureLiteral(entry).replaceAll("'", "''");
    if (!activation.sql.includes(`'${literal}'`)) {
      throw stopped(`reviewed operation ${literal} is absent from activation preflight`);
    }
  }
  const rollbackTableStatements = [
    ...rollback.sql.matchAll(/\b(?:ALTER|LOCK)\s+TABLE\s+public\."([^"]+)"/giu),
  ].map((match) => match[1]);
  if (
    !new RegExp(
      `GRANT\\s+SELECT,\\s*INSERT,\\s*UPDATE,\\s*DELETE\\s+ON\\s+TABLE\\s+${tablePattern}\\s+TO\\s+grainline_app_runtime`,
      "iu",
    ).test(rollback.sql)
    || !new RegExp(
      `ALTER\\s+TABLE\\s+${tablePattern}\\s+NO\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`,
      "iu",
    ).test(rollback.sql)
    || !new RegExp(
      `ALTER\\s+TABLE\\s+${tablePattern}\\s+DISABLE\\s+ROW\\s+LEVEL\\s+SECURITY`,
      "iu",
    ).test(rollback.sql)
    || !rollbackLock.includes(`public."${release.table}"`)
    || (companionAuthority !== undefined
      && !rollbackLock.includes(`public."${companionAuthority.table}"`))
    || rollbackTableStatements.length !== 3
    || rollbackTableStatements.some((table) => table !== release.table)
    || /\b(?:ENABLE|FORCE)\s+ROW\s+LEVEL\s+SECURITY\b/iu.test(
      rollback.sql.replace(/NO\s+FORCE\s+ROW\s+LEVEL\s+SECURITY/giu, ""),
    )
    || /\bDROP\s+(?:TABLE|COLUMN)\b/iu.test(rollback.sql)
  ) {
    throw stopped("rollback is not the reviewed predecessor-restoration shape");
  }
  for (const policy of release.policies) {
    if (!new RegExp(
      `DROP\\s+POLICY\\s+${escapeRegExp(policy.name)}\\s+ON\\s+${tablePattern}`,
      "iu",
    ).test(rollback.sql)) {
      throw stopped(`reviewed policy ${policy.name} is absent from rollback`);
    }
  }
  for (const policy of companionAuthority?.activatedPolicies ?? []) {
    if (!new RegExp(
      `DROP\\s+POLICY\\s+"?${escapeRegExp(policy.name)}"?\\s+ON\\s+public\\."${escapeRegExp(companionAuthority.table)}"`,
      "iu",
    ).test(rollback.sql)) {
      throw stopped(`reviewed companion policy ${policy.name} is absent from rollback`);
    }
  }
  const rollbackPolicyNames = [
    ...rollback.sql.matchAll(/\bDROP\s+POLICY\s+"?([A-Za-z][A-Za-z0-9_]*)"?/gu),
  ].map((match) => match[1]).sort();
  if (rollbackPolicyNames.join("|") !== expectedPolicyNames.join("|")) {
    throw stopped("rollback policy set drifted");
  }
  const rollbackCreatedPolicyNames = [
    ...rollback.sql.matchAll(/\bCREATE\s+POLICY\s+"?([A-Za-z][A-Za-z0-9_]*)"?/gu),
  ].map((match) => match[1]).sort();
  const expectedRollbackCreatedPolicyNames = (
    companionAuthority?.predecessorPolicies ?? []
  ).map((policy) => policy.name).sort();
  if (
    rollbackCreatedPolicyNames.join("|")
      !== expectedRollbackCreatedPolicyNames.join("|")
  ) {
    throw stopped("rollback predecessor policy set drifted");
  }
  if (companionAuthority !== undefined && !new RegExp(
    `GRANT\\s+SELECT,\\s*INSERT,\\s*UPDATE,\\s*DELETE\\s+ON\\s+TABLE\\s+public\\."${escapeRegExp(companionAuthority.table)}"\\s+TO\\s+grainline_account_deletion_runtime`,
    "iu",
  ).test(rollback.sql)) {
    throw stopped("rollback companion grant shape drifted");
  }
  const rollbackTriggerNames = [
    ...rollback.sql.matchAll(/\bDROP\s+TRIGGER\s+"?([A-Za-z0-9_]+)"?/giu),
  ].map((match) => match[1]).sort();
  const expectedRollbackTriggerNames = [...release.rollbackTriggerDrops].sort();
  if (rollbackTriggerNames.join("|") !== expectedRollbackTriggerNames.join("|")) {
    throw stopped("rollback trigger set drifted");
  }
  for (const change of release.functionChanges.retained) {
    const literal = signatureLiteral(change);
    if (
      !activation.sql.includes(literal)
      || !rollback.sql.includes(literal)
      || !/^[0-9a-f]{32}$/u.test(change.sourceMd5)
      || typeof change.securityDefiner !== "boolean"
    ) {
      throw stopped(`retained function transition drifted for ${literal}`);
    }
  }
  const activeFunctionSources = new Map();
  const inPlacePredecessorSources = new Map();
  for (const change of release.functionChanges.replacements) {
    const source = functionSourceFromMigration(activation.sql, change.name);
    activeFunctionSources.set(change.name, source);
    if (
      !activation.sql.includes(`RENAME TO ${change.compatibilityName}`)
      || !rollback.sql.includes(`RENAME TO ${change.name}`)
    ) {
      throw stopped(`replacement transition drifted for ${change.name}`);
    }
  }
  for (const change of release.functionChanges.inPlaceReplacements ?? []) {
    const replacePattern = new RegExp(
      `\\bCREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${escapeRegExp(change.name)}\\s*\\(`,
      "iu",
    );
    if (!replacePattern.test(activation.sql) || !replacePattern.test(rollback.sql)) {
      throw stopped(`in-place replacement DDL drifted for ${change.name}`);
    }
    const activeSource = functionSourceFromMigration(activation.sql, change.name);
    const rollbackSource = functionSourceFromMigration(rollback.sql, change.name);
    let predecessorSource = preparation.functionSources.get(change.name);
    if (predecessorSource === undefined) {
      if (
        typeof change.predecessorMigrationPath !== "string"
        || (
          change.predecessorMigrationPathEnv !== undefined
          && !/^[A-Z][A-Z0-9_]+$/u.test(change.predecessorMigrationPathEnv)
        )
        || !/^[0-9a-f]{64}$/u.test(change.predecessorMigrationSha256 ?? "")
        || !/^[0-9a-f]{64}$/u.test(change.predecessorSourceSha256 ?? "")
        || !Array.isArray(change.executeRoles)
        || change.executeRoles.length < 1
        || change.executeRoles.some((role) => (
          !["runtime", "staff", "account_deletion"].includes(role)
        ))
        || change.securityDefiner !== true
        || !["i", "s", "v"].includes(change.volatility)
      ) {
        throw stopped(`external in-place predecessor drifted for ${change.name}`);
      }
      const predecessorArtifact = artifact(
        rootDir,
        externalPredecessorMigrationPath(change),
        change.predecessorMigrationSha256,
        `${change.name} predecessor migration`,
      );
      predecessorSource = functionSourceFromMigration(
        predecessorArtifact.sql,
        change.name,
      );
      if (
        createHash("sha256").update(predecessorSource, "utf8").digest("hex")
          !== change.predecessorSourceSha256
      ) {
        throw stopped(`external in-place predecessor body drifted for ${change.name}`);
      }
    }
    if (predecessorSource === undefined || rollbackSource !== predecessorSource) {
      throw stopped(`in-place replacement rollback drifted for ${change.name}`);
    }
    inPlacePredecessorSources.set(change.name, predecessorSource);
    activeFunctionSources.set(change.name, activeSource);
  }
  for (const change of release.functionChanges.additions) {
    activeFunctionSources.set(
      change.name,
      functionSourceFromMigration(activation.sql, change.name),
    );
    if (!rollback.sql.includes(`DROP FUNCTION public.${change.name}(`)) {
      throw stopped(`added function rollback drifted for ${change.name}`);
    }
  }
  return Object.freeze({
    releaseId,
    release,
    preparation,
    migrationPath: activation.path,
    migrationDigest: activation.digest,
    rollbackPath: rollback.path,
    rollbackDigest: rollback.digest,
    inPlacePredecessorSources,
    activeFunctionSources,
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const selection = process.env.PRIVATE_TABLE_RLS_ACTIVATION_RELEASE_ID ?? "";
    const releaseIds = privateTableRlsActivationReleaseIds(selection);
    const verified = releaseIds.map((releaseId) => (
      verifyPrivateTableRlsActivationSource(releaseId)
    ));
    if (process.argv.includes("--release-ids")) {
      process.stdout.write(`${releaseIds.join("\n")}\n`);
    } else if (process.argv.includes("--preparation-release-ids")) {
      process.stdout.write(`${verified.map(
        (entry) => entry.release.preparationReleaseId,
      ).join("\n")}\n`);
    } else if (process.argv.includes("--migrations")) {
      process.stdout.write(`${verified.map((entry) => entry.release.migration).join("\n")}\n`);
    } else if (process.argv.includes("--later-source-migrations")) {
      const migrations = privateTableRlsActivationLaterSourceMigrations(selection);
      if (migrations.length > 0) process.stdout.write(`${migrations.join("\n")}\n`);
    } else if (process.argv.includes("--later-pending-migrations")) {
      const migrations = privateTableRlsActivationLaterPendingMigrations(selection);
      if (migrations.length > 0) process.stdout.write(`${migrations.join("\n")}\n`);
    } else if (process.argv.includes("--tests")) {
      process.stdout.write(`${[...new Set(verified.flatMap(
        (entry) => entry.release.sourceTests,
      ))].join("\n")}\n`);
    } else if (process.argv.includes("--minimum-compatible-app-commit")) {
      process.stdout.write(`${verified[0].release.minimumCompatibleAppCommit}\n`);
    } else {
      process.stdout.write(`${verified[0].release.migration}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
