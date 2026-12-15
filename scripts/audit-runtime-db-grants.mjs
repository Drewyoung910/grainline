#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { USER_ISOLATED_STAFF_PRIVATE_FUNCTION_NAMES } from "./user-authority-catalog.mjs";
import {
  assertDeterministicPostgresEnvironment,
  assertExplicitPostgresConnectionAuthority,
  assertReviewedPostgresConnectionParameters,
  parseCanonicalPostgresDatabaseName,
  postgresChannelBindingClientOptions,
} from "./postgres-url-safety.mjs";
import {
  conversationMessageAuthorityFunctionsForState,
  CONVERSATION_MESSAGE_EMAIL_OUTBOX_FUNCTIONS,
  CONVERSATION_MESSAGE_PRIVATE_FUNCTION_NAMES,
} from "./conversation-message-authority-catalog.mjs";
import {
  DIRECT_UPLOAD_PRIVATE_FUNCTION_NAMES,
} from "./direct-upload-authority-catalog.mjs";
import {
  DIRECT_UPLOAD_ACTIVATION_FUNCTIONS,
} from "./direct-upload-activation-catalog.mjs";
import {
  CASE_INVARIANT_PRIVATE_FUNCTION_NAMES,
} from "./case-invariant-catalog.mjs";
import {
  CHECKOUT_STOCK_RESERVATION_ACTIVATED_PRIVATE_FUNCTION_NAMES,
  CHECKOUT_STOCK_RESERVATION_POST_CUTOVER_PRIVATE_FUNCTION_NAMES,
  CHECKOUT_STOCK_RESERVATION_PRIVATE_FUNCTION_NAMES,
  CHECKOUT_STOCK_RESERVATION_SOURCE_CUTOVER_MIGRATION,
  CHECKOUT_STOCK_RESERVATION_SOURCE_CUTOVER_MIGRATION_SHA256,
} from "./checkout-stock-reservation-authority-catalog.mjs";
import {
  ORDER_REFUND_RECORD_PRIVATE_FUNCTION_NAMES,
} from "./order-refund-record-authority-catalog.mjs";
import {
  ORDER_REFUND_RECONCILIATION_AUTHORITY_MIGRATION,
  ORDER_REFUND_RECONCILIATION_PRIVATE_FUNCTION_NAMES,
} from "./order-refund-reconciliation-authority-catalog.mjs";
import {
  ORDER_PAYMENT_EVENT_INVARIANT_FUNCTIONS,
} from "./order-payment-event-invariants-catalog.mjs";
import {
  ORDER_PAYMENT_EVENT_AGGREGATE_AUTHORITY_FUNCTIONS,
} from "./order-payment-event-aggregate-authority-catalog.mjs";
import {
  ORDER_PAYMENT_EVENT_TRANSITION_AUTHORITY_FUNCTIONS,
} from "./order-payment-event-transition-authority-catalog.mjs";
import {
  ORDER_PAYMENT_EVENT_RETIRED_RUNTIME_FUNCTION_IDENTITIES,
} from "./order-payment-event-activation-catalog.mjs";
import {
  ORDER_PARTICIPANT_RUNTIME_PRIVATE_FUNCTION_NAMES,
} from "./order-participant-list-authority-catalog.mjs";
import {
  ORDER_LABEL_PRIVATE_FUNCTION_NAMES,
} from "./order-label-authority-catalog.mjs";
import {
  ORDER_ZERO_DIRECT_COMPATIBLE_PRIVATE_FUNCTIONS,
} from "./stage-order-zero-direct-compatible-prefix.mjs";
import {
  isReviewedSuccessfulMigration,
} from "./reviewed-manually-applied-migrations.mjs";
import {
  ACCOUNT_DELETION_SIDE_EFFECT_AUTHORITY,
  privateTableRlsActivation,
} from "./private-table-rls-activation-catalog.mjs";
import {
  privateTableFunctionExecuteRoles,
  privateTablePreparation,
} from "./private-table-preparation-catalog.mjs";
import {
  SELLER_PROFILE_PUBLIC_PREPARATIONS,
} from "./seller-profile-public-preparation-manifest.mjs";

const { Client } = pg;

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADMIN_AUDIT_LOG_PREPARATION = privateTablePreparation("admin_audit_log_v1");
const ADMIN_AUDIT_STAFF_FUNCTION_IDENTITIES = Object.freeze(
  ADMIN_AUDIT_LOG_PREPARATION.functions
    .filter((entry) => privateTableFunctionExecuteRoles(entry).includes("staff"))
    .map((entry) => `${entry.name}(${entry.arguments.replaceAll(", ", ",")})`),
);
const ADMIN_AUDIT_ACCOUNT_DELETION_WORKER_FUNCTION_IDENTITIES = new Set(
  ADMIN_AUDIT_LOG_PREPARATION.functions
    .filter((entry) => privateTableFunctionExecuteRoles(entry).includes("account_deletion"))
    .map((entry) => `${entry.name}(${entry.arguments.replaceAll(", ", ",")})`),
);
const ADMIN_AUDIT_RUNTIME_PRIVATE_FUNCTION_NAMES = Object.freeze(
  ADMIN_AUDIT_LOG_PREPARATION.functions
    .filter((entry) => !privateTableFunctionExecuteRoles(entry).includes("runtime"))
    .map((entry) => entry.name),
);

export const REQUIRED_TABLE_PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE"];
export const ACCOUNT_DELETION_SIDE_EFFECT_HARDENED_TABLE_PRIVILEGES = Object.freeze([
  "SELECT",
  "INSERT",
  "DELETE",
]);
export const SERVICE_REFERENCE_TABLE_PRIVILEGES = Object.freeze({
  SiteConfig: Object.freeze(["SELECT"]),
  SystemAuditLog: Object.freeze(["SELECT", "INSERT"]),
  FoundingMakerGrant: Object.freeze(["SELECT"]),
  Metro: Object.freeze(["SELECT", "INSERT", "UPDATE"]),
  SiteMetricsSnapshot: Object.freeze(["SELECT", "INSERT", "UPDATE"]),
});
export const SAVED_SEARCH_PHASE_A_TABLE_PRIVILEGES = ["SELECT", "INSERT", "DELETE"];
export const NOTIFICATION_ACTIVATION_TABLE_PRIVILEGES = ["SELECT"];
export const NOTIFICATION_ACTIVATION_COLUMN_PRIVILEGES = ["read:UPDATE"];
export const CONVERSATION_MESSAGE_ACTIVATION_TABLE_PRIVILEGES = ["SELECT"];
export const CASE_ACTIVATION_TABLES = Object.freeze([
  "Case",
  "CaseMessage",
  "CaseMessageAttachment",
]);
export const STRIPE_WEBHOOK_EVENT_TABLE = "StripeWebhookEvent";
export const CLERK_WEBHOOK_EVENT_TABLE = "ClerkWebhookEvent";
export const ACCOUNT_DELETION_SIDE_EFFECT_TABLE = "AccountDeletionSideEffect";
export const CLERK_WEBHOOK_EVENT_ACTIVATION_MIGRATION =
  "20261010160000_enable_clerk_webhook_event_rls";
export const CLERK_WEBHOOK_EVENT_ACTIVATION_MIGRATION_SHA256 =
  "7c5fc7f61280a14695b8a2b2c4e1b3d354aeae40f581f952e529015cf70066d9";
export const CLERK_WEBHOOK_EVENT_FORCE_MIGRATION =
  "20261013030000_force_clerk_webhook_event_rls";
export const CLERK_WEBHOOK_EVENT_FORCE_MIGRATION_SHA256 =
  "e240c9f51e187616b1ef3c8a5ea7153bc4670fc90dbda30be6fb92ae1dc5a77e";
export const ACCOUNT_DELETION_SIDE_EFFECT_ACTIVATION_MIGRATION =
  "20261011180000_enable_account_deletion_side_effect_rls";
export const ACCOUNT_DELETION_SIDE_EFFECT_ACTIVATION_MIGRATION_SHA256 =
  "86b511f8fec0104c4ef3c1fbc7b2017d40847b286ac92bf26cdafc12518c5b3b";
export const ACCOUNT_DELETION_SIDE_EFFECT_FORCE_MIGRATION =
  "20261012120000_force_account_deletion_side_effect_rls";
export const ACCOUNT_DELETION_SIDE_EFFECT_FORCE_MIGRATION_SHA256 =
  "7bcb3ecfeab41ec457a58845e380b8837b21e75ac077ef0c045674ff1a4ce7ec";
export const ACCOUNT_DELETION_CLAIM_FENCE_PREPARATION_MIGRATION =
  "20261011170000_prepare_account_deletion_side_effect_claim_fence";
export const ACCOUNT_DELETION_CLAIM_FENCE_PREPARATION_MIGRATION_SHA256 =
  "2b79282ad52c8f4f5c417eebeb1593b157bd66b8fd66d792185865383e1f5924";
export const ACCOUNT_DELETION_MEDIA_KEY_PREPARATION_MIGRATION =
  "20261011173000_prepare_account_deletion_media_key_fence";
export const ACCOUNT_DELETION_MEDIA_KEY_PREPARATION_MIGRATION_SHA256 =
  "d132a70f9673815f8e789151761ed2da1031c5d58c8313c6dc25fe7c430a0ba9";
export const CHECKOUT_STOCK_RESERVATION_TABLE = "CheckoutStockReservation";
export const SELLER_PAYOUT_EVENT_TABLE = "SellerPayoutEvent";
export const ORDER_PAYMENT_EVENT_TABLE = "OrderPaymentEvent";
export const CORE_ORDER_TABLE = "Order";
export const ORDER_ITEM_TABLE = "OrderItem";
export const ORDER_QUOTE_TABLE = "OrderShippingRateQuote";
export const USER_TABLE = "User";
export const USER_EMAIL_ADDRESS_TABLE = "UserEmailAddress";
export const SUPPORT_REQUEST_TABLE = "SupportRequest";
export const MAKER_VERIFICATION_TABLE = "MakerVerification";
export const FOLLOW_TABLE = "Follow";
const FOLLOW_RLS_ACTIVATION_RELEASE = privateTableRlsActivation("follow_v1");
const BLOCK_PREPARATION_RELEASE = privateTablePreparation("block_v1");
const EMAIL_SERVICE_PREPARATION_RELEASE =
  privateTablePreparation("email_service_v1");
const LISTING_DOMAIN_PREPARATION_RELEASE =
  privateTablePreparation("listing_domain_v1");
const COMMISSION_DOMAIN_PREPARATION_RELEASE =
  privateTablePreparation("commission_domain_v1");
const BLOCK_RLS_ACTIVATION_RELEASE = privateTableRlsActivation("block_v1");
const USER_REPORT_RLS_ACTIVATION_RELEASE =
  privateTableRlsActivation("user_report_v1");
const SELLER_FAQ_RLS_ACTIVATION_RELEASE =
  privateTableRlsActivation("seller_faq_v1");
const LISTING_DOMAIN_RLS_ACTIVATION_RELEASE =
  privateTableRlsActivation("listing_domain_v1");
const COMMISSION_DOMAIN_RLS_ACTIVATION_RELEASE =
  privateTableRlsActivation("commission_domain_v1");
const ADMIN_AUDIT_LOG_RLS_ACTIVATION_RELEASE =
  privateTableRlsActivation("admin_audit_log_v1");
const ADMIN_AUDIT_ACTIVATION_RUNTIME_PRIVATE_FUNCTION_NAMES = Object.freeze(
  ADMIN_AUDIT_LOG_RLS_ACTIVATION_RELEASE.functionChanges.additions
    .filter(
      (entry) => !privateTableFunctionExecuteRoles(entry).includes("runtime"),
    )
    .map((entry) => entry.name),
);
export const ADMIN_AUDIT_LOG_PREPARATION_MIGRATION =
  ADMIN_AUDIT_LOG_PREPARATION.migration;
export const ADMIN_AUDIT_LOG_PREPARATION_MIGRATION_SHA256 =
  ADMIN_AUDIT_LOG_PREPARATION.migrationSha256;
export const ADMIN_AUDIT_LOG_RLS_ACTIVATION_MIGRATION =
  ADMIN_AUDIT_LOG_RLS_ACTIVATION_RELEASE.migration;
export const ADMIN_AUDIT_LOG_RLS_ACTIVATION_MIGRATION_SHA256 =
  ADMIN_AUDIT_LOG_RLS_ACTIVATION_RELEASE.migrationSha256;
export const BLOCK_TABLE = BLOCK_RLS_ACTIVATION_RELEASE.table;
export const USER_REPORT_TABLE = USER_REPORT_RLS_ACTIVATION_RELEASE.table;
export const SELLER_FAQ_TABLE = SELLER_FAQ_RLS_ACTIVATION_RELEASE.table;
export const ADMIN_AUDIT_LOG_TABLE =
  ADMIN_AUDIT_LOG_RLS_ACTIVATION_RELEASE.table;
export const BLOCK_PREPARATION_MIGRATION =
  BLOCK_PREPARATION_RELEASE.migration;
export const BLOCK_PREPARATION_MIGRATION_SHA256 =
  BLOCK_PREPARATION_RELEASE.migrationSha256;
export const EMAIL_SERVICE_PREPARATION_MIGRATION =
  EMAIL_SERVICE_PREPARATION_RELEASE.migration;
export const EMAIL_SERVICE_PREPARATION_MIGRATION_SHA256 =
  EMAIL_SERVICE_PREPARATION_RELEASE.migrationSha256;
export const EMAIL_SERVICE_PREPARATION_NEW_FUNCTION_NAMES = Object.freeze(
  EMAIL_SERVICE_PREPARATION_RELEASE.functions
    .filter((entry) => !entry.predecessorSourceSha256)
    .map((entry) => entry.name),
);
export const LISTING_DOMAIN_PREPARATION_MIGRATION =
  LISTING_DOMAIN_PREPARATION_RELEASE.migration;
export const LISTING_DOMAIN_PREPARATION_MIGRATION_SHA256 =
  LISTING_DOMAIN_PREPARATION_RELEASE.migrationSha256;
export const LISTING_DOMAIN_PREPARATION_FUNCTION_NAMES = Object.freeze(
  LISTING_DOMAIN_PREPARATION_RELEASE.functions.map((entry) => entry.name),
);
export const LISTING_DOMAIN_PREPARATION_NEW_FUNCTION_NAMES = Object.freeze(
  LISTING_DOMAIN_PREPARATION_RELEASE.functions
    .filter((entry) => !entry.predecessorSourceSha256)
    .map((entry) => entry.name),
);
export const COMMISSION_DOMAIN_PREPARATION_MIGRATION =
  COMMISSION_DOMAIN_PREPARATION_RELEASE.migration;
export const COMMISSION_DOMAIN_PREPARATION_MIGRATION_SHA256 =
  COMMISSION_DOMAIN_PREPARATION_RELEASE.migrationSha256;
export const COMMISSION_DOMAIN_PREPARATION_NEW_FUNCTION_NAMES = Object.freeze(
  COMMISSION_DOMAIN_PREPARATION_RELEASE.functions
    .filter((entry) => !entry.predecessorSourceSha256)
    .map((entry) => entry.name),
);
export const LISTING_DOMAIN_STAFF_REVIEW_PREDECESSOR_MIGRATION =
  SELLER_PROFILE_PUBLIC_PREPARATIONS.at(-1).name;
export const LISTING_DOMAIN_STAFF_REVIEW_PREDECESSOR_MIGRATION_SHA256 =
  SELLER_PROFILE_PUBLIC_PREPARATIONS.at(-1).checksum;
const LISTING_DOMAIN_STAFF_REVIEW_PREDECESSOR_FUNCTION =
  "grainline_seller_staff_listing_review_transition";
const LISTING_DOMAIN_FEATURED_TOGGLE_PREDECESSOR =
  SELLER_PROFILE_PUBLIC_PREPARATIONS.find(
    ({ name }) => name
      === "20261020160000_prepare_seller_profile_owner_featured_listing_toggle",
  );
export const LISTING_DOMAIN_FEATURED_TOGGLE_PREDECESSOR_MIGRATION =
  LISTING_DOMAIN_FEATURED_TOGGLE_PREDECESSOR.name;
export const LISTING_DOMAIN_FEATURED_TOGGLE_PREDECESSOR_MIGRATION_SHA256 =
  LISTING_DOMAIN_FEATURED_TOGGLE_PREDECESSOR.checksum;
const LISTING_DOMAIN_FEATURED_TOGGLE_PREDECESSOR_FUNCTION =
  "grainline_seller_owner_featured_listing_toggle";
export const LISTING_DOMAIN_MESSAGE_LIST_PREDECESSOR_MIGRATION =
  "20260726022500_prepare_conversation_message_authority";
export const LISTING_DOMAIN_MESSAGE_LIST_PREDECESSOR_MIGRATION_SHA256 =
  "eba8daf4228efd0d13c35a8a99b68167fa879b11791f3059efbaa7599c793b98";
const LISTING_DOMAIN_MESSAGE_LIST_PREDECESSOR_FUNCTION =
  "grainline_message_list";
export const BLOCK_RLS_ACTIVATION_MIGRATION =
  BLOCK_RLS_ACTIVATION_RELEASE.migration;
export const BLOCK_RLS_ACTIVATION_MIGRATION_SHA256 =
  BLOCK_RLS_ACTIVATION_RELEASE.migrationSha256;
export const USER_REPORT_RLS_ACTIVATION_MIGRATION =
  USER_REPORT_RLS_ACTIVATION_RELEASE.migration;
export const USER_REPORT_RLS_ACTIVATION_MIGRATION_SHA256 =
  USER_REPORT_RLS_ACTIVATION_RELEASE.migrationSha256;
export const SELLER_FAQ_RLS_ACTIVATION_MIGRATION =
  SELLER_FAQ_RLS_ACTIVATION_RELEASE.migration;
export const SELLER_FAQ_RLS_ACTIVATION_MIGRATION_SHA256 =
  SELLER_FAQ_RLS_ACTIVATION_RELEASE.migrationSha256;
export const LISTING_DOMAIN_RLS_ACTIVATION_MIGRATION =
  LISTING_DOMAIN_RLS_ACTIVATION_RELEASE.migration;
export const LISTING_DOMAIN_RLS_ACTIVATION_MIGRATION_SHA256 =
  LISTING_DOMAIN_RLS_ACTIVATION_RELEASE.migrationSha256;
export const COMMISSION_DOMAIN_RLS_ACTIVATION_MIGRATION =
  COMMISSION_DOMAIN_RLS_ACTIVATION_RELEASE.migration;
export const COMMISSION_DOMAIN_RLS_ACTIVATION_MIGRATION_SHA256 =
  COMMISSION_DOMAIN_RLS_ACTIVATION_RELEASE.migrationSha256;
export const COMMISSION_DOMAIN_TABLES = Object.freeze(
  [...COMMISSION_DOMAIN_RLS_ACTIVATION_RELEASE.tables],
);
const COMMISSION_DOMAIN_TABLE_NAME_SET = new Set(COMMISSION_DOMAIN_TABLES);
export const COMMISSION_DOMAIN_RETIRED_RUNTIME_FUNCTION_NAMES = Object.freeze(
  COMMISSION_DOMAIN_RLS_ACTIVATION_RELEASE.functionChanges.retained.map(
    (entry) => entry.name,
  ),
);
export const LISTING_DOMAIN_TABLES = Object.freeze(
  [...LISTING_DOMAIN_RLS_ACTIVATION_RELEASE.tables],
);
const LISTING_DOMAIN_TABLE_NAME_SET = new Set(LISTING_DOMAIN_TABLES);
export const LISTING_DOMAIN_PUBLIC_COLUMN_PRIVILEGES = Object.freeze(
  Object.fromEntries(Object.entries(
    LISTING_DOMAIN_RLS_ACTIVATION_RELEASE.activatedRuntimeColumns,
  ).map(([tableName, columns]) => [
    tableName,
    Object.freeze(columns.map((column) => (
      `${/^[a-z_][a-z0-9_$]*$/u.test(column)
        ? column
        : `"${column.replaceAll('"', '""')}"`}:SELECT`
    ))),
  ])),
);
export const FOLLOW_RLS_ACTIVATION_MIGRATION =
  FOLLOW_RLS_ACTIVATION_RELEASE.migration;
export const FOLLOW_RLS_ACTIVATION_MIGRATION_SHA256 =
  FOLLOW_RLS_ACTIVATION_RELEASE.migrationSha256;
export const FOLLOW_ACTIVATED_PRIVATE_FUNCTION_NAMES = Object.freeze(
  FOLLOW_RLS_ACTIVATION_RELEASE.functionChanges.retained
    .filter((entry) => (
      entry.predecessorExecuteRole === "runtime"
      && entry.activatedExecuteRole === "none"
    ))
    .map((entry) => entry.name),
);
export const BLOCK_ACTIVATED_PRIVATE_FUNCTION_NAMES = Object.freeze(
  BLOCK_RLS_ACTIVATION_RELEASE.functionChanges.retained
    .filter((entry) => (
      entry.predecessorExecuteRole === "runtime"
      && entry.activatedExecuteRole === "none"
    ))
    .map((entry) => entry.name),
);
export const SAVED_BLOG_POST_TABLE = "SavedBlogPost";
export const SAVED_BLOG_POST_OWNER_TABLE_PRIVILEGES = ["SELECT", "INSERT", "DELETE"];
export const CART_CART_ITEM_OWNER_TABLE_PRIVILEGES = ["SELECT", "INSERT", "DELETE"];
export const STOCK_NOTIFICATION_TABLE = "StockNotification";
export const STOCK_NOTIFICATION_OWNER_TABLE_PRIVILEGES = ["SELECT", "DELETE"];
export const FAVORITE_TABLE = "Favorite";
export const FAVORITE_OWNER_TABLE_PRIVILEGES = ["SELECT", "DELETE"];
export const REVIEW_VOTE_TABLE = "ReviewVote";
export const REVIEW_VOTE_OWNER_TABLE_PRIVILEGES = ["SELECT"];
export const CART_OWNER_COLUMN_PRIVILEGES = ["\"updatedAt\":UPDATE"];
export const CART_ITEM_OWNER_COLUMN_PRIVILEGES = [
  "\"priceCents\":UPDATE",
  "\"priceVersion\":UPDATE",
  "\"selectedVariantOptionIds\":UPDATE",
  "quantity:UPDATE",
];
const SELLER_DEAUTHORIZATION_APPLICATION_MIGRATION =
  "20260905120000_prepare_order_seller_deauthorization_authority";
const ORDER_STAFF_CAPABILITY_MIGRATION =
  "20260905100000_prepare_order_ban_review_authority";
const ORDER_DISPUTE_RECOVERY_MIGRATION =
  "20260930040000_prepare_order_dispute_recovery";
export const ORDER_SELLER_EMAIL_PROJECTION_RETIREMENT_MIGRATION =
  "20260928220000_retire_seller_buyer_email_projection_predecessors";
export const ORDER_SELLER_EMAIL_PROJECTION_RETIREMENT_MIGRATION_SHA256 =
  "3a1f173fac0293ec05c43b44e9cd2a6895dcdd47effce55236e7e7c7a55fb799";
export const ORDER_ITEM_QUOTE_RUNTIME_LOCK_MIGRATION =
  "20260929130000_revoke_order_item_shipping_quote_runtime_access";
export const ORDER_ITEM_QUOTE_RUNTIME_LOCK_MIGRATION_SHA256 =
  "32c085b262400201864e6bfb7d32829b886b99a48771f62da141352c1c8bab99";
export const SERVICE_REFERENCE_LEAST_PRIVILEGE_MIGRATION =
  "20261101020000_narrow_service_reference_runtime_privileges";
export const SERVICE_REFERENCE_LEAST_PRIVILEGE_MIGRATION_SHA256 =
  "5ae6d88826690ae5f0a653c02c87ae28fc76bb9f3609119402b2590594edbc6c";
export const EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION =
  "20261101090000_activate_email_service_least_privilege";
export const EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION_SHA256 =
  "cfcdc7a36d2378910681f0992adc719d4645fe123c212372c274900ce2447ecf";
export const EMAIL_SERVICE_LEAST_PRIVILEGE_EMERGENCY_ROLLBACK_MARKER =
  "GRAINLINE_EMERGENCY_ROLLBACK:email_service_v1";
export const EMAIL_SERVICE_LEAST_PRIVILEGE_TABLES = Object.freeze([
  "NewsletterSubscriber",
  "EmailSuppression",
  "ResendWebhookEvent",
  "EmailOutbox",
  "EmailFailureCount",
]);
const EMAIL_SERVICE_LEAST_PRIVILEGE_TABLE_SET = new Set(
  EMAIL_SERVICE_LEAST_PRIVILEGE_TABLES,
);
export const SELLER_PROFILE_DEAUTHORIZE_COMPAT_MIGRATION =
  "20261013180000_move_provider_identity_seller_private_sql_callers";
export const SELLER_PROFILE_DEAUTHORIZE_COMPAT_MIGRATION_SHA256 =
  "b00708a8cff7171ac148087a808a928472ea283beb6b67e961e39fb808fb0992";
export const SELLER_PROFILE_RECONCILIATION_COMPAT_MIGRATION =
  "20261013190000_move_reconciliation_seller_private_sql_callers";
export const SELLER_PROFILE_RECONCILIATION_COMPAT_MIGRATION_SHA256 =
  "3d76c45f60d4379253c2bdd57d0d3ce79d5e2c2ae9cad84b1f1027baf84d93e4";
export const SELLER_PROFILE_PRIVATE_PREPARATION_MIGRATION =
  "20261013120000_prepare_seller_profile_private_boundary";
export const SELLER_PROFILE_PRIVATE_PREPARATION_MIGRATION_SHA256 =
  "2404303e767ead69b7c9a7f8543519506552218dc25e254b3dc7ca4ea25e0305";
export const SELLER_PROFILE_PRIVATE_PREDECESSOR_RETIREMENT_MIGRATION =
  "20261015010000_retire_seller_profile_private_predecessor";
export const SELLER_PROFILE_PRIVATE_PREDECESSOR_RETIREMENT_MIGRATION_SHA256 =
  "d111e615a40cd0c2936eeb137db23c5fbcc63c7acb81bce27a36d71229963b3a";
export const SELLER_PROFILE_POST_RETIREMENT_REPAIR_MIGRATION =
  "20261015013000_repair_account_deletion_after_seller_profile_retirement";
export const SELLER_PROFILE_POST_RETIREMENT_REPAIR_MIGRATION_SHA256 =
  "c2884361016a554b28afebe58776938faf695c39c86fb22c9d40c87949e02368";
export const SELLER_PROFILE_PRIVATE_INVARIANTS_MIGRATION =
  "20261015080000_restore_seller_profile_private_invariants";
export const SELLER_PROFILE_PRIVATE_INVARIANTS_MIGRATION_SHA256 =
  "983c4a52e5390819f7608dd1245c19ce60b4708e85c062f0e9df3556e71ca0ed";
export const SELLER_PROFILE_PRIVATE_ENABLE_MIGRATION =
  "20261015100000_enable_seller_profile_private_rls";
export const SELLER_PROFILE_PRIVATE_ENABLE_MIGRATION_SHA256 =
  "3a5d128c6a5d5a7bd4bc768fe0d57d674b24a35a07ae776e442722481f26426c";
export const SELLER_PROFILE_PRIVATE_FORCE_MIGRATION =
  "20261015120000_force_seller_profile_private_rls";
export const SELLER_PROFILE_PRIVATE_FORCE_MIGRATION_SHA256 =
  "fe6178fbf52d6601c1ae99b3421c81624811fb0e31ac4c1939a9a59e1a2c1409";
export const SELLER_PROFILE_TABLE = "SellerProfile";
export const SELLER_PROFILE_PUBLIC_PREPARATION_MIGRATION =
  "20261020235950_prepare_seller_profile_public_blog_author_sitemap";
export const SELLER_PROFILE_PUBLIC_PREPARATION_MIGRATION_SHA256 =
  "b7dd31897eb4b0952f4cb313e4e08965c1d71319635af05629423214ba093fdf";
export const SELLER_PROFILE_PUBLIC_ENABLE_MIGRATION =
  "20261020240000_enable_seller_profile_rls";
export const SELLER_PROFILE_PUBLIC_ENABLE_MIGRATION_SHA256 =
  "f5b4676735d005748b597220584ceecfb8af5539aa72a95a83ac56cd4151e9b5";
export const SELLER_PROFILE_PUBLIC_FORCE_MIGRATION =
  "20261020250000_force_seller_profile_rls";
export const SELLER_PROFILE_PUBLIC_FORCE_MIGRATION_SHA256 =
  "7f1daf72f956f84e81dd591b33230e76059f8e6445683eeac0f4359b363e3dd2";
export const EMAIL_DELIVERY_LEDGER_PREPARATION_MIGRATION =
  "20261025010000_prepare_email_delivery_ledger";
export const EMAIL_DELIVERY_LEDGER_PREPARATION_MIGRATION_SHA256 =
  "4d30e75337b9713bca643b4b4c5db1a247e913995448ea89e09929e4fba0405d";
export const EMAIL_PROVIDER_DELETION_FENCE_MIGRATION =
  "20261025020000_fence_email_provider_and_account_deletion";
export const EMAIL_PROVIDER_DELETION_FENCE_MIGRATION_SHA256 =
  "4d30904d8cb094b403ef9adc4d4268f979d408137aeb228b59a95bca7858cace";
export const EMAIL_PROVIDER_ELIGIBILITY_FENCE_MIGRATION =
  "20261025030000_fence_email_provider_and_eligibility_changes";
export const EMAIL_PROVIDER_ELIGIBILITY_FENCE_MIGRATION_SHA256 =
  "969aff03c7d720067d8a2d39057fed5048c12b60d521666aff7bce12ffd762e4";
export const DIRECT_MESSAGE_EMAIL_OUTBOX_MIGRATION =
  "20261201020000_enqueue_direct_message_email_outbox";
export const DIRECT_MESSAGE_EMAIL_OUTBOX_MIGRATION_SHA256 =
  "b38fd4e618ff03bd4b85540e319d43c2e9d94d7652f7adea8d17a37d5244bfc7";
export const PRIVATE_MESSAGE_ATTACHMENTS_MIGRATION =
  "20261208010000_prepare_private_message_attachments";
export const PRIVATE_MESSAGE_ATTACHMENTS_MIGRATION_SHA256 =
  "bfdc8e15bf04dee9dc6fcf983926bd761c87977b46451ccf655235960b7c2147";
export const EMAIL_DELIVERY_LEDGER_PREPARATION_FUNCTION_NAMES = Object.freeze([
  "grainline_email_delivery_is_hard_suppressed",
  "grainline_email_outbox_begin_provider_attempt",
  "grainline_email_outbox_claim_batch",
  "grainline_email_outbox_claim_core",
  "grainline_email_outbox_claim_one",
  "grainline_email_outbox_complete",
  "grainline_email_outbox_defer",
  "grainline_email_outbox_effective_lane",
  "grainline_email_outbox_fail",
  "grainline_email_outbox_recipient_state",
  "grainline_email_outbox_safe_error",
  "grainline_email_outbox_skip",
]);
export const EMAIL_PROVIDER_DELETION_FENCE_NEW_FUNCTION_NAMES = Object.freeze([
  "grainline_email_outbox_account_deletion_fence",
  "grainline_email_outbox_enqueue_legacy",
  "grainline_email_outbox_lock_keys",
  "grainline_email_outbox_source_owner",
]);
export const EMAIL_PROVIDER_ELIGIBILITY_FENCE_NEW_FUNCTION_NAMES = Object.freeze([
  "grainline_email_hard_suppression_apply",
]);
export const EMAIL_DELIVERY_PRIVATE_FUNCTION_NAMES = Object.freeze([
  "grainline_email_delivery_is_hard_suppressed",
  "grainline_email_outbox_claim_core",
  "grainline_email_outbox_effective_lane",
  "grainline_email_outbox_lock_keys",
  "grainline_email_outbox_recipient_state",
  "grainline_email_outbox_safe_error",
  "grainline_email_outbox_source_owner",
]);
export const SELLER_PROFILE_PRIVATE_PREPARATION_FUNCTION_NAMES = Object.freeze([
  "grainline_seller_profile_private_mirror",
  "grainline_seller_profile_supported_snapshot",
]);
export const SELLER_PROFILE_PRIVATE_RETIREMENT_FUNCTION_NAMES = Object.freeze([
  "grainline_seller_profile_private_initialize",
]);
export const SELLER_PROFILE_PRIVATE_INVARIANT_FUNCTION_NAMES = Object.freeze([
  "grainline_seller_profile_private_supported_snapshot_sync",
  "grainline_seller_profile_supported_snapshot_guard",
]);
export const ORDER_ITEM_QUOTE_RUNTIME_LOCKED_TABLES = Object.freeze([
  "OrderItem",
  "OrderShippingRateQuote",
]);
export const ORDER_SELLER_EMAIL_PROJECTION_RETIRED_RUNTIME_FUNCTION_NAMES =
  Object.freeze([
    "grainline_order_seller_detail_v2",
    "grainline_order_seller_detail_v3",
    "grainline_order_seller_detail_v4",
    "grainline_order_seller_recent_sales",
  ]);
export const RUNTIME_PRIVATE_TABLES = Object.freeze([
  "MessageAttachment",
  "CaseResolutionClaim",
  "CaseStripeDisputeApplication",
  "CaseSellerRefundApplication",
  "CaseOpenApplication",
  "DirectUploadReference",
  "OrderDisputeRecovery",
  "OrderRefundReconciliation",
  "OrderPackage",
  "RefundInspection",
  "RefundObservation",
  "OrderSellerPayout",
  "OrderSellerPayoutAttempt",
  "OrderStaffCapability",
  "SellerDeauthorizationApplication",
  "SellerExactMapConsentEvent",
  "SellerProfilePrivate",
  "UserClerkLifecycleSync",
]);
export const POLICYLESS_SERVICE_RLS_TABLES = Object.freeze([
  "MessageAttachment",
  "CaseResolutionClaim",
  "CaseStripeDisputeApplication",
  "CaseSellerRefundApplication",
  "CaseOpenApplication",
  "DirectUploadReference",
  "OrderDisputeRecovery",
  "OrderRefundReconciliation",
  "OrderPackage",
  "RefundInspection",
  "RefundObservation",
  "OrderSellerPayout",
  "OrderSellerPayoutAttempt",
  "OrderStaffCapability",
  "SellerDeauthorizationApplication",
  "UserClerkLifecycleSync",
]);
export const REQUIRED_SEQUENCE_PRIVILEGES = ["USAGE", "SELECT"];
export const REQUIRED_FUNCTION_PRIVILEGES = ["EXECUTE"];
export const REQUIRED_TYPE_PRIVILEGES = ["USAGE"];
export const PUBLIC_EXECUTE_FUNCTION_ALLOWLIST = Object.freeze([
  "grainline_notification_preferences_valid(jsonb)",
]);
export const STAFF_READ_FUNCTION_IDENTITIES = Object.freeze([
  "grainline_order_staff_page_v2(text,text,integer,integer)",
  "grainline_order_staff_detail_v2(text,text)",
  "grainline_order_staff_mark_reviewed(text,text)",
  "grainline_order_staff_record_label_voided(text,text)",
  "grainline_order_staff_append_note(text,text,text)",
  "grainline_order_staff_capability_mint(text,text,text,jsonb)",
  "grainline_user_staff_directory_count(text,text)",
  "grainline_user_staff_directory_page(text,text,integer)",
  "grainline_user_staff_exact_email_target(text,text)",
  "grainline_user_staff_report_labels(text,text[])",
  "grainline_user_staff_admin_labels(text,text[])",
  "grainline_user_staff_email_recipient(text,text,text)",
  "grainline_user_staff_ban_target(text,text)",
  "grainline_user_staff_capability_mint(text,text,text,timestamp without time zone)",
  "grainline_user_ban_repair_target(text,text)",
  "grainline_user_clerk_lifecycle_claim(text)",
  "grainline_user_clerk_lifecycle_complete(text,bigint,uuid)",
  "grainline_user_clerk_lifecycle_fail(text,bigint,uuid,text)",
  "grainline_seller_guild_staff_roster(text,text)",
  "grainline_seller_guild_staff_master_pending(text)",
  "grainline_seller_guild_staff_transition(text,text,text,text,text,boolean)",
  "grainline_maker_verification_staff_pending_count(text)",
  "grainline_maker_verification_staff_pending_page(text,timestamp without time zone,text,integer)",
  "grainline_seller_guild_staff_master_pending_count(text)",
  "grainline_seller_guild_staff_master_pending_page(text,timestamp without time zone,text,integer)",
  "grainline_seller_guild_staff_roster_count(text,text)",
  "grainline_seller_guild_staff_roster_page(text,text,timestamp without time zone,text,integer)",
  "grainline_seller_staff_feature_transition(text,text,text)",
  "grainline_seller_staff_listing_review_transition(text,text,text,text)",
  "grainline_seller_staff_listing_detail_profile(text,text)",
  "grainline_seller_staff_listing_review_transition(text,text,text,text,timestamp without time zone)",
  "grainline_seller_staff_listing_remove_transition(text,text,text,timestamp without time zone)",
  "grainline_seller_staff_listing_undo_transition(text,text,text)",
  "grainline_seller_staff_listing_review_queue(text,integer)",
  "grainline_listing_staff_detail_source(text,text)",
  "grainline_listing_staff_reference_targets(text,text[])",
  "grainline_listing_staff_seller_active_public_count(text,text)",
  "grainline_seller_staff_broadcast_targets(text,text[])",
  "grainline_seller_staff_report_targets(text,text[])",
  "grainline_seller_staff_verification_target(text,text)",
  "grainline_seller_staff_orderability_state(text,text)",
  "grainline_order_staff_packages(text,text)",
  "grainline_order_staff_review_version(text,text)",
  "grainline_order_staff_review_reason(text,text)",
  "grainline_order_staff_mark_reviewed_v2(text,text,text)",
  "grainline_order_staff_package_void(text,text,uuid,text)",
  "grainline_user_report_staff_open_count(text)",
  "grainline_user_report_staff_open_page(text,timestamp without time zone,text,integer)",
  "grainline_user_report_staff_top_reporters(text,timestamp without time zone,integer)",
  "grainline_user_report_staff_resolve(text,text,text,text)",
  ...ADMIN_AUDIT_STAFF_FUNCTION_IDENTITIES,
]);
export const MIGRATION_STAFF_READ_FUNCTION_IDENTITIES = Object.freeze(
  [
    "grainline_user_staff_directory_count(text,text)",
    "grainline_user_staff_directory_page(text,text,integer)",
    "grainline_user_staff_exact_email_target(text,text)",
    "grainline_user_staff_report_labels(text,text[])",
    "grainline_user_staff_email_recipient(text,text,text)",
    "grainline_user_staff_ban_target(text,text)",
    "grainline_user_staff_capability_mint(text,text,text,timestamp without time zone)",
    "grainline_user_ban_repair_target(text,text)",
    "grainline_user_clerk_lifecycle_claim(text)",
    "grainline_user_clerk_lifecycle_complete(text,bigint,uuid)",
    "grainline_user_clerk_lifecycle_fail(text,bigint,uuid,text)",
    "grainline_user_staff_admin_labels(text,text[])",
    "grainline_seller_guild_staff_roster(text,text)",
    "grainline_seller_guild_staff_master_pending(text)",
    "grainline_seller_guild_staff_transition(text,text,text,text,text,boolean)",
    "grainline_maker_verification_staff_pending_count(text)",
    "grainline_maker_verification_staff_pending_page(text,timestamp without time zone,text,integer)",
    "grainline_seller_guild_staff_master_pending_count(text)",
    "grainline_seller_guild_staff_master_pending_page(text,timestamp without time zone,text,integer)",
    "grainline_seller_guild_staff_roster_count(text,text)",
    "grainline_seller_guild_staff_roster_page(text,text,timestamp without time zone,text,integer)",
    "grainline_seller_staff_feature_transition(text,text,text)",
    "grainline_seller_staff_listing_review_transition(text,text,text,text)",
    "grainline_seller_staff_listing_detail_profile(text,text)",
    "grainline_seller_staff_listing_review_transition(text,text,text,text,timestamp without time zone)",
    "grainline_seller_staff_listing_remove_transition(text,text,text,timestamp without time zone)",
    "grainline_seller_staff_listing_undo_transition(text,text,text)",
    "grainline_seller_staff_listing_review_queue(text,integer)",
    "grainline_listing_staff_detail_source(text,text)",
    "grainline_listing_staff_reference_targets(text,text[])",
    "grainline_listing_staff_seller_active_public_count(text,text)",
    "grainline_seller_staff_broadcast_targets(text,text[])",
    "grainline_seller_staff_report_targets(text,text[])",
    "grainline_seller_staff_verification_target(text,text)",
    "grainline_seller_staff_orderability_state(text,text)",
    "grainline_order_staff_packages(text,text)",
    "grainline_order_staff_review_version(text,text)",
    "grainline_order_staff_review_reason(text,text)",
    "grainline_order_staff_mark_reviewed_v2(text,text,text)",
    "grainline_order_staff_package_void(text,text,uuid,text)",
    "grainline_user_report_staff_open_count(text)",
    "grainline_user_report_staff_open_page(text,timestamp without time zone,text,integer)",
    "grainline_user_report_staff_top_reporters(text,timestamp without time zone,integer)",
    "grainline_user_report_staff_resolve(text,text,text,text)",
    ...ADMIN_AUDIT_STAFF_FUNCTION_IDENTITIES,
  ],
);
export const MIGRATION_ORDER_STAFF_READ_FUNCTION_IDENTITIES = Object.freeze(
  STAFF_READ_FUNCTION_IDENTITIES.slice(0, 6),
);
export const STAFF_READ_BOOTSTRAP_MARKER_PATTERN =
  /^grainline:staff-read-bootstrap:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:[0-9a-f]{40}$/u;
const AUDIT_CONNECTION_TIMEOUT_MS = 10_000;
const AUDIT_STATEMENT_TIMEOUT_MS = 30_000;
const AUDIT_QUERY_TIMEOUT_MS = 35_000;
export const SAVED_SEARCH_CATALOG_EVIDENCE_PREFIX =
  "SAVED_SEARCH_CATALOG_STATE=";
export const REQUIRE_DIRECT_URL_FLAG = "--require-direct-url";
export const ALLOW_LOOPBACK_CI_FLAG = "--allow-loopback-ci";
export const ORDER_ZERO_DIRECT_PRIVATE_STAFF_READ_STAGE =
  "order-zero-direct-private";
export const ORDER_USER_COMBINED_STAFF_READ_STAGE =
  "order-user-combined";
export const STAFF_READ_STAGE_FLAG_PREFIX = "--staff-read-stage=";
export const SELLER_PROFILE_PRIVATE_BOUNDARY_ISOLATED_ENV =
  "SELLER_PROFILE_PRIVATE_BOUNDARY_MIGRATION_ISOLATED";
export const SELLER_PROFILE_PUBLIC_CANDIDATE_ISOLATED_ENV =
  "SELLER_PROFILE_PUBLIC_CANDIDATE_ISOLATED";
export const USER_ACCUMULATED_ACCESS_MIGRATIONS_DIR_ENV =
  "USER_ACCUMULATED_ACCESS_MIGRATIONS_DIR";
export const USER_RELATIONSHIP_AUTHORITY_MIGRATION =
  "20261006030000_prepare_user_relationship_authorities";
export const USER_RELATIONSHIP_AUTHORITY_MIGRATION_SHA256 =
  "eef3833d5bccd93668cc32c5fcbbdda7ece7f6ee786407ea245e760c0c30bdae";
export const USER_RELATIONSHIP_TEMPORARILY_REAPPLIED_FUNCTIONS = Object.freeze([
  "grainline_user_conversation_participants",
]);

const OBJECT_TYPE_TABLE = "r";
const OBJECT_TYPE_SEQUENCE = "S";
const OBJECT_TYPE_FUNCTION = "f";
const OBJECT_TYPE_TYPE = "T";
const REQUIRED_EXTENSION_RUNTIME_FUNCTIONS = {
  pg_trgm: ["public.similarity(text, text)"],
};
const REQUIRED_EXTENSION_RUNTIME_OPERATORS = {
  pg_trgm: [
    { schema: "public", name: "%", leftType: "text", rightType: "text" },
  ],
};

export function resolveTemporarilyAbsentCiTables(
  env = process.env,
  { allowLoopbackCi = false } = {},
) {
  const temporarilyAbsentTables = [];
  for (const [variable, table] of [
    [SELLER_PROFILE_PRIVATE_BOUNDARY_ISOLATED_ENV, "SellerProfilePrivate"],
    [SELLER_PROFILE_PUBLIC_CANDIDATE_ISOLATED_ENV, "SellerExactMapConsentEvent"],
  ]) {
    const value = env[variable];
    if (value === undefined || value === "") continue;
    if (
      value !== "true"
      || !allowLoopbackCi
      || env.GITHUB_ACTIONS !== "true"
    ) {
      throw new Error(
        `${variable} is allowed only as exact true in loopback CI`,
      );
    }
    temporarilyAbsentTables.push(table);
  }
  return Object.freeze(temporarilyAbsentTables);
}

export function resolveTemporarilyReappliedCiFunctions(
  env = process.env,
  { allowLoopbackCi = false } = {},
) {
  const migrationsDir = env[USER_ACCUMULATED_ACCESS_MIGRATIONS_DIR_ENV];
  if (migrationsDir === undefined || migrationsDir === "") {
    return Object.freeze([]);
  }
  if (
    env.GITHUB_ACTIONS !== "true"
    || !allowLoopbackCi
    || !path.isAbsolute(migrationsDir)
  ) {
    throw new Error(
      `${USER_ACCUMULATED_ACCESS_MIGRATIONS_DIR_ENV} is allowed only as an absolute path in loopback GitHub CI`,
    );
  }
  const migrationPath = path.join(
    migrationsDir,
    USER_RELATIONSHIP_AUTHORITY_MIGRATION,
    "migration.sql",
  );
  if (!existsSync(migrationPath)) {
    throw new Error(
      `${USER_ACCUMULATED_ACCESS_MIGRATIONS_DIR_ENV} is missing the reviewed User relationship migration`,
    );
  }
  const migrationSql = readFileSync(migrationPath, "utf8");
  if (sha256(migrationSql) !== USER_RELATIONSHIP_AUTHORITY_MIGRATION_SHA256) {
    throw new Error("reviewed User relationship migration checksum mismatch");
  }
  if (!migrationSql.includes(
    "FUNCTION public.grainline_user_conversation_participants(",
  )) {
    throw new Error(
      "reviewed User relationship migration is missing the Conversation participant helper",
    );
  }
  return USER_RELATIONSHIP_TEMPORARILY_REAPPLIED_FUNCTIONS;
}

export const SAVED_SEARCH_RLS_POLICIES = Object.freeze({
  saved_search_owner_select: Object.freeze({
    command: "r",
    usingExpression: `"userId" = NULLIF(current_setting('app.user_id', true), '')`,
    checkExpression: null,
  }),
  saved_search_owner_insert: Object.freeze({
    command: "a",
    usingExpression: null,
    checkExpression: `"userId" = NULLIF(current_setting('app.user_id', true), '')`,
  }),
  saved_search_owner_delete: Object.freeze({
    command: "d",
    usingExpression: `"userId" = NULLIF(current_setting('app.user_id', true), '')`,
    checkExpression: null,
  }),
});

export const NOTIFICATION_RLS_POLICIES = Object.freeze({
  grainline_notification_recipient_select: Object.freeze({
    command: "r",
    usingExpression: `"userId" = NULLIF(current_setting('app.user_id', true), '')`,
    checkExpression: null,
  }),
  grainline_notification_recipient_update: Object.freeze({
    command: "w",
    usingExpression: `"userId" = NULLIF(current_setting('app.user_id', true), '')`,
    checkExpression: `"userId" = NULLIF(current_setting('app.user_id', true), '')`,
  }),
});

export const CONVERSATION_RLS_POLICIES = Object.freeze({
  grainline_conversation_participant_or_reported_select: Object.freeze({
    command: "r",
    usingExpression:
      `((NULLIF(current_setting('app.user_id', true), '') = "userAId") OR (NULLIF(current_setting('app.user_id', true), '') = "userBId")) OR grainline_conversation_staff_report_visible(id)`,
    checkExpression: null,
  }),
});

export const MESSAGE_RLS_POLICIES = Object.freeze({
  grainline_message_participant_or_reported_select: Object.freeze({
    command: "r",
    usingExpression:
      `((NULLIF(current_setting('app.user_id', true), '') = "senderId") OR (NULLIF(current_setting('app.user_id', true), '') = "recipientId")) OR grainline_conversation_staff_report_visible("conversationId")`,
    checkExpression: null,
  }),
});

// Phase B is a separate, post-skew release. Its migration forces the already
// reviewed policies only after owner credentials and sessions have drained.
export const SAVED_SEARCH_RLS_FORCE_EXPECTED = true;

export const SAVED_SEARCH_OWNER_RPC_FUNCTIONS = Object.freeze({
  grainline_saved_search_list: Object.freeze({
    identityArguments: "p_user_id text, p_take integer, p_search_id text",
    sourceSha256: "8fb745049da3f57fe116392124c13b7e55bb669d087a88a89a8126bad6b28d19",
  }),
  grainline_saved_search_delete_one: Object.freeze({
    identityArguments: "p_user_id text, p_search_id text",
    sourceSha256: "d34ee291a4ca9338b341f9e128249902e9d63b4330461e3fbed1dddce4ca3424",
  }),
});

export const NOTIFICATION_RECIPIENT_RPC_FUNCTIONS = Object.freeze([
  "grainline_notification_unread_count",
  "grainline_notification_bell",
  "grainline_notification_page",
  "grainline_notification_mark_one_read",
  "grainline_notification_mark_many_read",
  "grainline_notification_mark_conversation_read",
  "grainline_notification_export",
  "grainline_notification_recent_low_stock",
]);

export const NOTIFICATION_SERVICE_RPC_FUNCTIONS = Object.freeze([
  "grainline_notification_create_core",
  "grainline_notification_create_source_fanout",
  "grainline_notification_create_social_event",
  "grainline_notification_create_message_event",
  "grainline_notification_create_case_event",
  "grainline_notification_create_commission_event",
  "grainline_notification_create_inventory_event",
  "grainline_notification_create_verification_event",
  "grainline_notification_create_moderation_event",
  "grainline_notification_create_account_warning",
  "grainline_notification_create_order_event",
  "grainline_notification_claim_back_in_stock",
  "grainline_notification_delete_for_account",
  "grainline_notification_delete_blog_comment",
  "grainline_notification_delete_seller_broadcast",
  "grainline_notification_prune_read_batch",
  "grainline_notification_prune_unread_batch",
]);

const NOTIFICATION_PRIVATE_RPC_FUNCTIONS = new Set([
  "grainline_notification_create_core",
]);

// Trigger functions run through their owning table triggers, and transition
// helpers run only inside reviewed database-owned functions. The application
// role must never be able to invoke either family as ordinary functions. Keep
// these exceptions explicit instead of treating every grainline_* function as
// a runtime RPC.
export const RUNTIME_PRIVATE_FUNCTIONS = Object.freeze([
  "grainline_package_seed",
  "grainline_refund_warning",
  "grainline_refund_needs_review",
  "grainline_order_staff_review_version",
  "grainline_order_staff_review_reason",
  "grainline_order_staff_mark_reviewed_v2",
  "grainline_package_sync",
  "grainline_next_package",
  "grainline_label_download_allowed",
  "grainline_order_staff_packages",
  "grainline_order_staff_package_void",
  "grainline_seller_profile_deauthorize_compat",
  ...SELLER_PROFILE_PRIVATE_RETIREMENT_FUNCTION_NAMES,
  ...SELLER_PROFILE_PRIVATE_INVARIANT_FUNCTION_NAMES,
  "grainline_seller_profile_reconciliation_required_compat",
  "grainline_case_resolution_claim_immutable",
  "grainline_case_resolution_claim_lease_valid",
  ...CASE_INVARIANT_PRIVATE_FUNCTION_NAMES,
  "grainline_conversation_participants_immutable",
  "grainline_message_participants_match_conversation",
  "grainline_message_route_immutable",
  "grainline_message_maintain_thread_state",
  "grainline_seller_owner_public_state_bind",
  "grainline_seller_exact_map_consent_event_immutable",
  "grainline_seller_exact_map_consent_revoke",
  "grainline_user_public_seller_state_sync",
  "grainline_blog_post_author_public_state_bind",
  "grainline_listing_seller_public_state_bind",
  "grainline_listing_actor_transaction_source_core",
  "grainline_listing_children_replace_core",
  "grainline_listing_detail_source_core",
  "grainline_listing_materials_guard",
  "grainline_blog_comment_author_public_state_bind",
  "grainline_user_public_blog_state_sync",
  "grainline_seller_public_blog_state_sync",
  "grainline_seller_rating_listing_state_sync",
  "grainline_saved_blog_post_insert_guard",
  "grainline_favorite_count_maintain",
  "grainline_favorite_update_forbidden",
  "grainline_listing_favorite_count_guard",
  "grainline_review_vote_insert_guard",
  "grainline_review_vote_delete_lock_guard",
  "grainline_review_vote_update_forbidden",
  "grainline_review_vote_count_after_delete",
  "grainline_review_reviewer_public_state_bind",
  "grainline_commission_buyer_public_state_bind",
  "grainline_user_public_review_commission_state_sync",
  "grainline_seller_public_commission_state_sync",
  ...USER_ISOLATED_STAFF_PRIVATE_FUNCTION_NAMES,
  "grainline_seller_guild_staff_roster",
  "grainline_seller_guild_staff_master_pending",
  "grainline_seller_guild_staff_transition",
  "grainline_maker_verification_staff_pending_count",
  "grainline_maker_verification_staff_pending_page",
  "grainline_seller_guild_staff_master_pending_count",
  "grainline_seller_guild_staff_master_pending_page",
  "grainline_seller_guild_staff_roster_count",
  "grainline_seller_guild_staff_roster_page",
  "grainline_seller_guild_staff_transition_prepared_impl",
  "grainline_seller_guild_member_revoke_prepared_impl",
  "grainline_seller_guild_metrics_apply_prepared_impl",
  "grainline_seller_staff_feature_transition",
  "grainline_seller_staff_listing_review_transition",
  "grainline_seller_staff_listing_detail_profile",
  "grainline_seller_staff_listing_remove_transition",
  "grainline_seller_staff_listing_undo_transition",
  "grainline_seller_staff_listing_review_queue",
  "grainline_listing_staff_detail_source",
  "grainline_listing_staff_reference_targets",
  "grainline_listing_staff_seller_active_public_count",
  "grainline_seller_staff_broadcast_targets",
  "grainline_seller_staff_report_targets",
  "grainline_seller_staff_verification_target",
  "grainline_seller_staff_orderability_state",
  "grainline_user_report_staff_open_count",
  "grainline_user_report_staff_open_page",
  "grainline_user_report_staff_top_reporters",
  "grainline_user_report_staff_resolve",
  "grainline_order_item_seller_key_bind",
  "grainline_order_item_seller_key_complete",
  "grainline_order_seller_key_assert",
  "grainline_order_seller_key_complete",
  "grainline_order_seller_payout_eligibility_project",
  "grainline_user_clerk_lifecycle_claim",
  "grainline_user_clerk_lifecycle_complete",
  "grainline_user_clerk_lifecycle_fail",
  ...CHECKOUT_STOCK_RESERVATION_PRIVATE_FUNCTION_NAMES,
  ...DIRECT_UPLOAD_PRIVATE_FUNCTION_NAMES,
  ...CONVERSATION_MESSAGE_PRIVATE_FUNCTION_NAMES,
  "grainline_message_attachment_release",
  "grainline_message_attachment_redact",
  "grainline_order_seller_list_group",
  ...NOTIFICATION_PRIVATE_RPC_FUNCTIONS,
  ...ORDER_REFUND_RECORD_PRIVATE_FUNCTION_NAMES,
  ...ORDER_REFUND_RECONCILIATION_PRIVATE_FUNCTION_NAMES,
  ...ORDER_PAYMENT_EVENT_INVARIANT_FUNCTIONS,
  ...ORDER_PAYMENT_EVENT_AGGREGATE_AUTHORITY_FUNCTIONS,
  ...ORDER_PAYMENT_EVENT_TRANSITION_AUTHORITY_FUNCTIONS,
  ...ORDER_PARTICIPANT_RUNTIME_PRIVATE_FUNCTION_NAMES,
  ...ORDER_LABEL_PRIVATE_FUNCTION_NAMES,
  ...ORDER_ZERO_DIRECT_COMPATIBLE_PRIVATE_FUNCTIONS.map(([name]) => name),
  ...EMAIL_DELIVERY_PRIVATE_FUNCTION_NAMES,
  "grainline_order_refund_blocks_fulfillment",
  "grainline_order_blocked_checkout_refund_witness_immutable",
  // These projections belong only to the separately authenticated bounded
  // staff-read login. Ordinary application runtime must never inherit them.
  "grainline_order_staff_detail_v2",
  "grainline_order_staff_page_v2",
]);

const RUNTIME_PRIVATE_TABLE_NAME_SET = new Set(RUNTIME_PRIVATE_TABLES);
const ORDER_ITEM_QUOTE_RUNTIME_LOCKED_TABLE_NAME_SET = new Set(
  ORDER_ITEM_QUOTE_RUNTIME_LOCKED_TABLES,
);
const CASE_ACTIVATION_TABLE_NAME_SET = new Set(CASE_ACTIVATION_TABLES);

export function directUploadRlsActivationExpected(inventory) {
  return (inventory?.rlsForceTables ?? []).includes("DirectUpload")
    && !(inventory?.rlsPolicyTables ?? []).includes("DirectUpload");
}

export function caseRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const forced = new Set(inventory?.rlsForceTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  const protectedTablesEnabled = CASE_ACTIVATION_TABLES.every(
    (tableName) => enabled.has(tableName)
      && !policies.has(tableName),
  );
  const forceCount = CASE_ACTIVATION_TABLES.filter(
    (tableName) => forced.has(tableName),
  ).length;
  return protectedTablesEnabled
    && (forceCount === 0 || forceCount === CASE_ACTIVATION_TABLES.length);
}

export function caseRlsForceExpected(inventory) {
  const forced = new Set(inventory?.rlsForceTables ?? []);
  return caseRlsActivationExpected(inventory)
    && CASE_ACTIVATION_TABLES.every((tableName) => forced.has(tableName));
}

export function stripeWebhookEventRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(STRIPE_WEBHOOK_EVENT_TABLE)
    && !policies.has(STRIPE_WEBHOOK_EVENT_TABLE);
}

export function stripeWebhookEventRlsForceExpected(inventory) {
  return stripeWebhookEventRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(STRIPE_WEBHOOK_EVENT_TABLE);
}

export function clerkWebhookEventRlsActivationExpected(inventory) {
  if (typeof inventory?.clerkWebhookEventRlsActivationApplied === "boolean") {
    return inventory.clerkWebhookEventRlsActivationApplied;
  }
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(CLERK_WEBHOOK_EVENT_TABLE)
    && !policies.has(CLERK_WEBHOOK_EVENT_TABLE);
}

export function clerkWebhookEventRlsForceExpected(inventory) {
  if (typeof inventory?.clerkWebhookEventRlsForceApplied === "boolean") {
    return inventory.clerkWebhookEventRlsForceApplied;
  }
  return clerkWebhookEventRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(CLERK_WEBHOOK_EVENT_TABLE);
}

export function accountDeletionSideEffectRlsActivationExpected(inventory) {
  if (typeof inventory?.accountDeletionSideEffectRlsActivationApplied === "boolean") {
    return inventory.accountDeletionSideEffectRlsActivationApplied;
  }
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(ACCOUNT_DELETION_SIDE_EFFECT_TABLE)
    && policies.has(ACCOUNT_DELETION_SIDE_EFFECT_TABLE);
}

export function accountDeletionSideEffectRlsForceExpected(inventory) {
  if (typeof inventory?.accountDeletionSideEffectRlsForceApplied === "boolean") {
    return inventory.accountDeletionSideEffectRlsForceApplied;
  }
  return accountDeletionSideEffectRlsActivationExpected(inventory) &&
    (inventory?.rlsForceTables ?? []).includes(
      ACCOUNT_DELETION_SIDE_EFFECT_TABLE,
    );
}

const ACCOUNT_DELETION_CLAIM_FENCE_MARKER =
  "grainline_account_deletion_claim_user";
const ACCOUNT_DELETION_CLAIM_FENCE_FUNCTION_NAMES = new Set([
  ACCOUNT_DELETION_CLAIM_FENCE_MARKER,
  "grainline_account_deletion_media_enqueue_claimed",
  "grainline_account_deletion_side_effect_claim",
  "grainline_account_deletion_side_effect_complete",
  "grainline_account_deletion_side_effect_fail",
]);
const ACCOUNT_DELETION_MEDIA_KEY_FUNCTION_NAMES = new Set([
  "grainline_account_deletion_media_key_enqueue_claimed",
]);
const ACCOUNT_DELETION_ALWAYS_PRIVATE_FUNCTION_IDENTITIES = new Set([
  "grainline_account_deletion_claim_user(text,bigint,uuid)",
]);
const ACCOUNT_DELETION_LEGACY_FUNCTION_IDENTITIES = new Set([
  "grainline_account_deletion_media_enqueue_claimed(text,bigint,uuid,text[])",
  "grainline_user_account_deletion_preflight(text)",
  "grainline_user_account_deletion_snapshot(text)",
  "grainline_user_account_deletion_finalize(text)",
  "grainline_case_account_deletion_redact(text)",
  "grainline_message_redact_for_account_deletion(text)",
  "grainline_order_account_deletion_scrub(text,text[])",
]);
const ACCOUNT_DELETION_WORKER_FUNCTION_IDENTITIES = new Set([
  "grainline_account_deletion_side_effect_claim(text)",
  "grainline_account_deletion_side_effect_complete(text,bigint,uuid)",
  "grainline_account_deletion_side_effect_fail(text,bigint,uuid,text)",
]);
const ACCOUNT_DELETION_RUNTIME_FUNCTION_IDENTITIES = new Set([
  "grainline_account_deletion_media_key_enqueue_claimed(text,bigint,uuid,text[])",
]);

function normalizedFunctionIdentity(row) {
  const argumentTypes = typeof row?.argument_types === "string"
    ? row.argument_types.replace(/\s*,\s*/g, ",").trim()
    : "";
  return `${row?.function_name ?? ""}(${argumentTypes})`;
}

export function accountDeletionClaimFencePreparationExpected(inventory) {
  if (typeof inventory?.accountDeletionClaimFencePreparationApplied === "boolean") {
    return inventory.accountDeletionClaimFencePreparationApplied;
  }
  return (inventory?.functions ?? []).includes(ACCOUNT_DELETION_CLAIM_FENCE_MARKER);
}

export function accountDeletionMediaKeyPreparationExpected(inventory) {
  if (typeof inventory?.accountDeletionMediaKeyPreparationApplied === "boolean") {
    return inventory.accountDeletionMediaKeyPreparationApplied;
  }
  return (inventory?.functions ?? []).includes(
    "grainline_account_deletion_media_key_enqueue_claimed",
  );
}

export function withAppliedAccountDeletionAuthority(
  inventory,
  { claimFenceApplied, mediaKeyApplied },
) {
  const functions = (inventory?.functions ?? []).filter((name) => {
    if (ACCOUNT_DELETION_CLAIM_FENCE_FUNCTION_NAMES.has(name)) {
      return claimFenceApplied;
    }
    if (ACCOUNT_DELETION_MEDIA_KEY_FUNCTION_NAMES.has(name)) {
      return mediaKeyApplied;
    }
    return true;
  });
  return {
    ...inventory,
    functions,
    accountDeletionClaimFencePreparationApplied: claimFenceApplied,
    accountDeletionMediaKeyPreparationApplied: mediaKeyApplied,
  };
}

const EMAIL_DELIVERY_TRANSITION_FUNCTION_NAMES = new Set([
  ...EMAIL_DELIVERY_LEDGER_PREPARATION_FUNCTION_NAMES,
  ...EMAIL_PROVIDER_DELETION_FENCE_NEW_FUNCTION_NAMES,
  ...EMAIL_PROVIDER_ELIGIBILITY_FENCE_NEW_FUNCTION_NAMES,
]);

export function withAppliedEmailDeliveryAuthority(
  inventory,
  { preparationApplied, fenceApplied, eligibilityFenceApplied = false },
) {
  const functions = (inventory?.functions ?? []).filter(
    (name) => !EMAIL_DELIVERY_TRANSITION_FUNCTION_NAMES.has(name),
  );
  if (preparationApplied) {
    functions.push(...EMAIL_DELIVERY_LEDGER_PREPARATION_FUNCTION_NAMES);
  }
  if (fenceApplied) {
    functions.push(...EMAIL_PROVIDER_DELETION_FENCE_NEW_FUNCTION_NAMES);
  }
  if (eligibilityFenceApplied) {
    functions.push(...EMAIL_PROVIDER_ELIGIBILITY_FENCE_NEW_FUNCTION_NAMES);
  }
  return {
    ...inventory,
    functions: sortedUnique(functions),
    emailDeliveryLedgerPreparationApplied: preparationApplied,
    emailProviderDeletionFenceApplied: fenceApplied,
    emailProviderEligibilityFenceApplied: eligibilityFenceApplied,
  };
}

const EMAIL_SERVICE_PREPARATION_NEW_FUNCTION_NAME_SET = new Set(
  EMAIL_SERVICE_PREPARATION_NEW_FUNCTION_NAMES,
);

export function withAppliedEmailServicePreparation(
  inventory,
  preparationApplied,
) {
  const functions = preparationApplied
    ? [...(inventory?.functions ?? [])]
    : (inventory?.functions ?? []).filter(
      (name) => !EMAIL_SERVICE_PREPARATION_NEW_FUNCTION_NAME_SET.has(name),
    );
  return {
    ...inventory,
    functions: sortedUnique(functions),
    emailServicePreparationApplied: preparationApplied,
  };
}

const DIRECT_MESSAGE_EMAIL_OUTBOX_FUNCTION_NAME_SET = new Set(
  CONVERSATION_MESSAGE_EMAIL_OUTBOX_FUNCTIONS.map((entry) => entry.name),
);

export function withAppliedDirectMessageEmailOutboxAuthority(
  inventory,
  applied,
) {
  const functions = applied
    ? [
      ...(inventory?.functions ?? []),
      ...DIRECT_MESSAGE_EMAIL_OUTBOX_FUNCTION_NAME_SET,
    ]
    : (inventory?.functions ?? []).filter(
      (name) => !DIRECT_MESSAGE_EMAIL_OUTBOX_FUNCTION_NAME_SET.has(name),
    );
  return {
    ...inventory,
    functions: sortedUnique(functions),
    messageEmailOutboxApplied: applied,
  };
}

const LISTING_DOMAIN_PREPARATION_FUNCTION_NAME_SET = new Set(
  LISTING_DOMAIN_PREPARATION_FUNCTION_NAMES,
);

export function withAppliedListingDomainPreparation(
  inventory,
  {
    preparationApplied,
    staffReviewPredecessorApplied,
    featuredTogglePredecessorApplied,
    messageListPredecessorApplied,
  },
) {
  const functions = preparationApplied
    ? [...(inventory?.functions ?? [])]
    : (inventory?.functions ?? []).filter((name) => {
      if (!LISTING_DOMAIN_PREPARATION_FUNCTION_NAME_SET.has(name)) return true;
      if (name === LISTING_DOMAIN_STAFF_REVIEW_PREDECESSOR_FUNCTION) {
        return staffReviewPredecessorApplied;
      }
      if (name === LISTING_DOMAIN_FEATURED_TOGGLE_PREDECESSOR_FUNCTION) {
        return featuredTogglePredecessorApplied;
      }
      if (name === LISTING_DOMAIN_MESSAGE_LIST_PREDECESSOR_FUNCTION) {
        return messageListPredecessorApplied;
      }
      return false;
    });
  return {
    ...inventory,
    functions: sortedUnique(functions),
    listingDomainPreparationApplied: preparationApplied,
    listingDomainStaffReviewPredecessorApplied:
      staffReviewPredecessorApplied,
    listingDomainFeaturedTogglePredecessorApplied:
      featuredTogglePredecessorApplied,
    listingDomainMessageListPredecessorApplied:
      messageListPredecessorApplied,
  };
}

const COMMISSION_DOMAIN_PREPARATION_NEW_FUNCTION_NAME_SET = new Set(
  COMMISSION_DOMAIN_PREPARATION_NEW_FUNCTION_NAMES,
);

export function withAppliedCommissionDomainPreparation(
  inventory,
  preparationApplied,
) {
  const functions = preparationApplied
    ? [...(inventory?.functions ?? [])]
    : (inventory?.functions ?? []).filter(
      (name) => !COMMISSION_DOMAIN_PREPARATION_NEW_FUNCTION_NAME_SET.has(name),
    );
  return {
    ...inventory,
    functions: sortedUnique(functions),
    commissionDomainPreparationApplied: preparationApplied,
  };
}

export function collectListingDomainMigrationOrderIssues({
  preparationApplied,
  staffReviewPredecessorApplied,
  messageListPredecessorApplied,
}) {
  if (!preparationApplied) return [];
  return [
    ...(!staffReviewPredecessorApplied
      ? ["Listing domain preparation is applied without its exact staff-review prerequisite"]
      : []),
    ...(!messageListPredecessorApplied
      ? ["Listing domain preparation is applied without its exact message-list prerequisite"]
      : []),
  ];
}

export function withAppliedSellerProfileCallerAuthority(
  inventory,
  { deauthorizeCompatApplied, reconciliationCompatApplied },
) {
  const functions = (inventory?.functions ?? []).filter((name) => {
    if (name === "grainline_seller_profile_deauthorize_compat") {
      return deauthorizeCompatApplied;
    }
    if (name === "grainline_seller_profile_reconciliation_required_compat") {
      return reconciliationCompatApplied;
    }
    return true;
  });
  return {
    ...inventory,
    functions,
    sellerProfileDeauthorizeCompatApplied: deauthorizeCompatApplied,
    sellerProfileReconciliationCompatApplied: reconciliationCompatApplied,
  };
}

export function withAppliedSellerProfilePredecessorRetirement(
  inventory,
  { preparationApplied, retirementApplied },
) {
  const transitionFunctionNames = new Set([
    ...SELLER_PROFILE_PRIVATE_PREPARATION_FUNCTION_NAMES,
    ...SELLER_PROFILE_PRIVATE_RETIREMENT_FUNCTION_NAMES,
  ]);
  const functions = (inventory?.functions ?? []).filter(
    (name) => !transitionFunctionNames.has(name),
  );
  if (retirementApplied) {
    functions.push(...SELLER_PROFILE_PRIVATE_RETIREMENT_FUNCTION_NAMES);
  } else if (preparationApplied) {
    functions.push(...SELLER_PROFILE_PRIVATE_PREPARATION_FUNCTION_NAMES);
  }
  return {
    ...inventory,
    functions: sortedUnique(functions),
    sellerProfilePrivatePreparationApplied: preparationApplied,
    sellerProfilePrivatePredecessorRetirementApplied: retirementApplied,
  };
}

export function collectSellerProfilePrivateMigrationOrderIssues({
  preparationApplied,
  retirementApplied,
  postRetirementRepairApplied = false,
  invariantsApplied = false,
  enableApplied = false,
  forceApplied = false,
}) {
  const issues = [];
  if (retirementApplied && !preparationApplied) {
    issues.push(
      "SellerProfile private predecessor retirement is applied without its exact preparation prerequisite",
    );
  }
  if (postRetirementRepairApplied && !retirementApplied) {
    issues.push(
      "SellerProfile post-retirement repair is applied without exact predecessor retirement",
    );
  }
  if (invariantsApplied && (!retirementApplied || !postRetirementRepairApplied)) {
    issues.push(
      "SellerProfile private invariants are applied without exact retirement and post-retirement repair prerequisites",
    );
  }
  if (enableApplied && !invariantsApplied) {
    issues.push(
      "SellerProfilePrivate RLS ENABLE is applied without its exact invariant prerequisite",
    );
  }
  if (forceApplied && !enableApplied) {
    issues.push(
      "SellerProfilePrivate RLS FORCE is applied without its exact ENABLE prerequisite",
    );
  }
  return issues;
}

export function collectSellerProfilePublicMigrationOrderIssues({
  preparationApplied,
  privateForceApplied,
  enableApplied,
  forceApplied = false,
}) {
  const issues = [];
  if (enableApplied && !preparationApplied) {
    issues.push(
      "SellerProfile public RLS ENABLE is applied without its exact final preparation prerequisite",
    );
  }
  if (enableApplied && !privateForceApplied) {
    issues.push(
      "SellerProfile public RLS ENABLE is applied without accepted SellerProfilePrivate FORCE",
    );
  }
  if (forceApplied && !enableApplied) {
    issues.push(
      "SellerProfile public RLS FORCE is applied without its exact ENABLE prerequisite",
    );
  }
  return issues;
}

export function withAppliedSellerProfilePrivateInvariants(inventory, applied) {
  const invariantNames = new Set(SELLER_PROFILE_PRIVATE_INVARIANT_FUNCTION_NAMES);
  const functions = (inventory?.functions ?? []).filter(
    (name) => !invariantNames.has(name),
  );
  if (applied) functions.push(...SELLER_PROFILE_PRIVATE_INVARIANT_FUNCTION_NAMES);
  return {
    ...inventory,
    functions: sortedUnique(functions),
    sellerProfilePrivateInvariantsApplied: applied,
  };
}

export function collectPublicFunctionExecuteIssues(rows) {
  const allowed = new Set(PUBLIC_EXECUTE_FUNCTION_ALLOWLIST);
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row.public_execute && !allowed.has(normalizedFunctionIdentity(row)))
    .map((row) => `${normalizedFunctionIdentity(row)} must revoke EXECUTE from PUBLIC`);
}

export function collectRestrictedRoleEffectiveFunctionIssues(rows, expectedByRole = {}) {
  const allowed = new Set(PUBLIC_EXECUTE_FUNCTION_ALLOWLIST);
  const issues = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const role = String(row?.role_name ?? "unknown");
    if (!row?.role_exists) {
      issues.push(`restricted role ${role} does not exist`);
      continue;
    }
    const directValues = sortedUnique((row.direct_function_identities ?? [])
      .map((identity) => String(identity).replace(/\s*,\s*/gu, ",").trim()));
    const direct = new Set(directValues);
    const effectiveValues = sortedUnique((row.effective_function_identities ?? [])
      .map((identity) => String(identity).replace(/\s*,\s*/gu, ",").trim())
      .filter((identity) => !allowed.has(identity)));
    const expected = expectedByRole[role];
    if (Array.isArray(expected)) {
      const expectedValues = sortedUnique(expected
        .map((identity) => String(identity).replace(/\s*,\s*/gu, ",").trim()));
      if (directValues.join("|") !== expectedValues.join("|")) {
        issues.push(
          `restricted role ${role} direct function authority drifted: ${directValues.join(", ") || "none"}`,
        );
      }
      if (effectiveValues.join("|") !== expectedValues.join("|")) {
        issues.push(
          `restricted role ${role} effective function authority drifted: ${effectiveValues.join(", ") || "none"}`,
        );
      }
      continue;
    }
    const unexpected = effectiveValues.filter((identity) => !direct.has(identity));
    if (unexpected.length > 0) {
      issues.push(
        `restricted role ${role} has non-direct effective function authority: ${unexpected.join(", ")}`,
      );
    }
  }
  return issues;
}

export function collectStaffReadRoleMarkerIssues(rows) {
  return (Array.isArray(rows) ? rows : []).flatMap((row) => {
    if (!row?.role_exists || row.role_marker === null || row.role_marker === undefined) {
      return [];
    }
    return STAFF_READ_BOOTSTRAP_MARKER_PATTERN.test(String(row.role_marker))
      ? []
      : [`restricted role ${String(row.role_name ?? "unknown")} bootstrap marker is invalid`];
  });
}

export function staffReadFunctionIdentitiesForInventory(
  inventory,
  roleMarker = null,
  staffReadStage = null,
) {
  const functionNames = new Set(inventory?.functions ?? []);
  const listingIdentityAllowed = (identity) => {
    const oldReviewIdentity =
      "grainline_seller_staff_listing_review_transition(text,text,text,text)";
    const newReviewIdentity =
      "grainline_seller_staff_listing_review_transition(text,text,text,text,timestamp without time zone)";
    if (identity === oldReviewIdentity) {
      return inventory?.listingDomainPreparationApplied === undefined
        ? true
        : inventory.listingDomainStaffReviewPredecessorApplied;
    }
    if (identity === newReviewIdentity) {
      return inventory?.listingDomainPreparationApplied === undefined
        ? true
        : inventory.listingDomainPreparationApplied;
    }
    return true;
  };
  const availableIdentities = (identities) => identities.filter((identity) =>
    functionNames.has(identity.slice(0, identity.indexOf("(")))
    && !(identity === "grainline_order_staff_mark_reviewed(text,text)"
      && functionNames.has("grainline_order_staff_mark_reviewed_v2"))
    && listingIdentityAllowed(identity));
  const combinedIdentities = [
    ...new Set([
      ...STAFF_READ_FUNCTION_IDENTITIES,
      ...MIGRATION_STAFF_READ_FUNCTION_IDENTITIES,
    ]),
  ].filter((identity) => availableIdentities([identity]).length === 1);
  if (staffReadStage !== null) {
    if (![ORDER_ZERO_DIRECT_PRIVATE_STAFF_READ_STAGE,
      ORDER_USER_COMBINED_STAFF_READ_STAGE].includes(staffReadStage)) {
      throw new Error("unknown staff-read audit stage");
    }
    if (roleMarker !== null && roleMarker !== undefined) {
      throw new Error("explicit staff-read audit stage requires an unmarked role");
    }
    return staffReadStage === ORDER_ZERO_DIRECT_PRIVATE_STAFF_READ_STAGE
      ? []
      : combinedIdentities;
  }
  if (STAFF_READ_BOOTSTRAP_MARKER_PATTERN.test(String(roleMarker ?? ""))) {
    return combinedIdentities;
  }
  const userMigrationIdentities = availableIdentities(
    MIGRATION_STAFF_READ_FUNCTION_IDENTITIES,
  );
  if (userMigrationIdentities.length > 0) return userMigrationIdentities;
  return availableIdentities(MIGRATION_ORDER_STAFF_READ_FUNCTION_IDENTITIES);
}

export function accountDeletionRuntimeExecuteExpected(row, inventory) {
  if (!accountDeletionClaimFencePreparationExpected(inventory)) {
    return null;
  }
  const argumentTypes = typeof row?.argument_types === "string"
    ? row.argument_types.replace(/\s*,\s*/g, ",").trim()
    : "";
  const identity = `${row?.function_name ?? ""}(${argumentTypes})`;
  if (ACCOUNT_DELETION_ALWAYS_PRIVATE_FUNCTION_IDENTITIES.has(identity)) {
    return false;
  }
  if (ACCOUNT_DELETION_LEGACY_FUNCTION_IDENTITIES.has(identity)) {
    return !accountDeletionSideEffectRlsActivationExpected(inventory);
  }
  if (ACCOUNT_DELETION_WORKER_FUNCTION_IDENTITIES.has(identity)) {
    return !accountDeletionSideEffectRlsActivationExpected(inventory);
  }
  if (ADMIN_AUDIT_ACCOUNT_DELETION_WORKER_FUNCTION_IDENTITIES.has(identity)) {
    return false;
  }
  if (ACCOUNT_DELETION_RUNTIME_FUNCTION_IDENTITIES.has(identity)) {
    return true;
  }
  return null;
}

export function collectAccountDeletionWorkerBoundaryIssues(state, inventory) {
  if (!accountDeletionClaimFencePreparationExpected(inventory)) {
    return [];
  }
  const issues = [];
  const active = accountDeletionSideEffectRlsActivationExpected(inventory);
  const forced = accountDeletionSideEffectRlsForceExpected(inventory);
  const hardened = inventory?.adminAuditLogRlsActivationApplied === true;
  if (!state?.role_exists) {
    return ["account-deletion worker role does not exist"];
  }
  for (const attribute of [
    "role_super",
    "role_inherit",
    "role_createdb",
    "role_createrole",
    "role_replication",
    "role_bypassrls",
  ]) {
    if (state[attribute]) issues.push(`account-deletion worker has ${attribute}`);
  }
  if (!state.role_canlogin) issues.push("account-deletion worker must have LOGIN");
  if (Number(state.membership_count ?? 0) !== 0) {
    issues.push("account-deletion worker has unreviewed role membership");
  }
  if (state.database_create) issues.push("account-deletion worker has database CREATE");
  if (!state.schema_usage) issues.push("account-deletion worker lacks public schema USAGE");
  if (state.schema_create) issues.push("account-deletion worker has public schema CREATE");
  if (Number(state.owned_public_object_count ?? 0) !== 0) {
    issues.push("account-deletion worker owns public objects");
  }
  const actualTablePrivileges = sortedUnique(
    (state.table_privileges ?? []).map((value) => String(value).toUpperCase()),
  );
  const expectedTablePrivileges = hardened
    ? ACCOUNT_DELETION_SIDE_EFFECT_HARDENED_TABLE_PRIVILEGES
    : REQUIRED_TABLE_PRIVILEGES;
  if (actualTablePrivileges.join(",") !== expectedTablePrivileges.slice().sort().join(",")) {
    issues.push(
      `account-deletion worker table privileges drifted: ${actualTablePrivileges.join(",") || "none"}`,
    );
  }
  if (Number(state.column_acl_count ?? 0) !== 0) {
    issues.push("account-deletion worker has direct column privileges");
  }
  if (Number(state.table_grant_option_count ?? 0) !== 0) {
    issues.push("account-deletion worker has table grant options");
  }
  if ((state.unexpected_table_privileges ?? []).length > 0) {
    issues.push(
      `account-deletion worker has unrelated table authority: ${state.unexpected_table_privileges.join(", ")}`,
    );
  }
  if ((state.unexpected_type_privileges ?? []).length > 0) {
    issues.push(
      `account-deletion worker has unrelated type authority: ${state.unexpected_type_privileges.join(", ")}`,
    );
  }
  if (active) {
    if (!state.rls_enabled || Boolean(state.rls_forced) !== forced) {
      issues.push("AccountDeletionSideEffect activation posture drifted");
    }
    const exactPolicy = hardened
      ? Number(state.policy_count ?? 0) === 3
        && Number(state.hardened_exact_policy_count ?? 0) === 3
      : Number(state.policy_count ?? 0) === 1
        && Number(state.exact_policy_count ?? 0) === 1;
    if (!exactPolicy) {
      issues.push("AccountDeletionSideEffect exact worker policy drifted");
    }
  } else if (state.rls_enabled || state.rls_forced || Number(state.policy_count ?? 0) !== 0) {
    issues.push("AccountDeletionSideEffect predecessor RLS posture drifted");
  }
  const actualFunctions = sortedUnique(
    (state.function_identities ?? []).map((value) => String(value).replace(/\s*,\s*/g, ",")),
  );
  const effectiveFunctions = sortedUnique(
    (state.effective_function_identities ?? []).map((value) => String(value).replace(/\s*,\s*/g, ",")),
  );
  const expectedFunctions = new Set(ACCOUNT_DELETION_WORKER_FUNCTION_IDENTITIES);
  const functionNames = new Set(inventory?.functions ?? []);
  if (functionNames.has("grainline_admin_audit_account_deletion_redaction_apply")) {
    for (const identity of ADMIN_AUDIT_ACCOUNT_DELETION_WORKER_FUNCTION_IDENTITIES) {
      expectedFunctions.add(identity);
    }
  }
  const sortedExpectedFunctions = [...expectedFunctions].sort();
  if (actualFunctions.join("|") !== sortedExpectedFunctions.join("|")) {
    issues.push(
      `account-deletion worker function authority drifted: ${actualFunctions.join(", ") || "none"}`,
    );
  }
  if (effectiveFunctions.join("|") !== sortedExpectedFunctions.join("|")) {
    issues.push(
      `account-deletion worker effective function authority drifted: ${effectiveFunctions.join(", ") || "none"}`,
    );
  }
  if (Number(state.function_grant_option_count ?? 0) !== 0) {
    issues.push("account-deletion worker has function EXECUTE grant option");
  }
  if (Number(state.public_account_deletion_execute_count ?? 0) !== 0) {
    issues.push("account-deletion functions grant EXECUTE to PUBLIC");
  }
  return issues;
}

export async function readAccountDeletionWorkerBoundaryState(client) {
  const result = await client.query(`
    WITH worker AS (
      SELECT role.*
        FROM pg_catalog.pg_roles AS role
       WHERE role.rolname = 'grainline_account_deletion_runtime'
    ), target AS (
      SELECT class.*
        FROM pg_catalog.pg_class AS class
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid = class.relnamespace
       WHERE namespace.nspname = 'public'
         AND class.relname = 'AccountDeletionSideEffect'
         AND class.relkind = 'r'
    )
    SELECT
      EXISTS (SELECT 1 FROM worker) AS role_exists,
      COALESCE((SELECT rolsuper FROM worker), false) AS role_super,
      COALESCE((SELECT rolinherit FROM worker), false) AS role_inherit,
      COALESCE((SELECT rolcanlogin FROM worker), false) AS role_canlogin,
      COALESCE((SELECT rolcreatedb FROM worker), false) AS role_createdb,
      COALESCE((SELECT rolcreaterole FROM worker), false) AS role_createrole,
      COALESCE((SELECT rolreplication FROM worker), false) AS role_replication,
      COALESCE((SELECT rolbypassrls FROM worker), false) AS role_bypassrls,
      (SELECT pg_catalog.count(*)::integer
         FROM pg_catalog.pg_auth_members AS membership
         JOIN pg_catalog.pg_roles AS member ON member.oid = membership.member
         JOIN pg_catalog.pg_roles AS granted_role
           ON granted_role.oid = membership.roleid
         JOIN pg_catalog.pg_roles AS grantor ON grantor.oid = membership.grantor
        WHERE (
          membership.member = (SELECT oid FROM worker)
          OR membership.roleid = (SELECT oid FROM worker)
        )
          AND NOT (
            granted_role.rolname = 'grainline_account_deletion_runtime'
            AND member.rolname = 'neondb_owner'
            AND grantor.rolname = 'cloud_admin'
            AND membership.admin_option
            AND NOT membership.inherit_option
            AND NOT membership.set_option
          )) AS membership_count,
      COALESCE(pg_catalog.has_database_privilege(
        (SELECT oid FROM worker), current_database(), 'CREATE'
      ), false) AS database_create,
      COALESCE(pg_catalog.has_schema_privilege(
        (SELECT oid FROM worker), 'public', 'USAGE'
      ), false) AS schema_usage,
      COALESCE(pg_catalog.has_schema_privilege(
        (SELECT oid FROM worker), 'public', 'CREATE'
      ), false) AS schema_create,
      ((SELECT pg_catalog.count(*)::integer
          FROM pg_catalog.pg_class AS class
          JOIN pg_catalog.pg_namespace AS namespace
            ON namespace.oid = class.relnamespace
         WHERE namespace.nspname = 'public'
           AND class.relowner = (SELECT oid FROM worker))
       + (SELECT pg_catalog.count(*)::integer
            FROM pg_catalog.pg_proc AS procedure
            JOIN pg_catalog.pg_namespace AS namespace
              ON namespace.oid = procedure.pronamespace
           WHERE namespace.nspname = 'public'
             AND procedure.proowner = (SELECT oid FROM worker))
       + (SELECT pg_catalog.count(*)::integer
            FROM pg_catalog.pg_type AS type
            JOIN pg_catalog.pg_namespace AS namespace
              ON namespace.oid = type.typnamespace
           WHERE namespace.nspname = 'public'
             AND type.typowner = (SELECT oid FROM worker)))
        AS owned_public_object_count,
      COALESCE((SELECT relrowsecurity FROM target), false) AS rls_enabled,
      COALESCE((SELECT relforcerowsecurity FROM target), false) AS rls_forced,
      (SELECT pg_catalog.count(*)::integer
         FROM pg_catalog.pg_policy AS policy
        WHERE policy.polrelid = (SELECT oid FROM target)) AS policy_count,
      (SELECT pg_catalog.count(*)::integer
         FROM pg_catalog.pg_policy AS policy
        WHERE policy.polrelid = (SELECT oid FROM target)
          AND policy.polname =
              'AccountDeletionSideEffect_account_deletion_runtime_all'
          AND policy.polcmd = '*'
          AND policy.polpermissive
          AND policy.polroles = ARRAY[(SELECT oid FROM worker)]::oid[]
          AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'true'
          AND pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid) = 'true')
        AS exact_policy_count,
      (SELECT pg_catalog.count(*)::integer
         FROM pg_catalog.pg_policy AS policy
        WHERE policy.polrelid = (SELECT oid FROM target)
          AND policy.polpermissive
          AND policy.polroles = ARRAY[(SELECT oid FROM worker)]::oid[]
          AND (
            (policy.polname =
               'AccountDeletionSideEffect_account_deletion_runtime_select'
             AND policy.polcmd = 'r'
             AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'true'
             AND policy.polwithcheck IS NULL)
            OR
            (policy.polname =
               'AccountDeletionSideEffect_account_deletion_runtime_insert'
             AND policy.polcmd = 'a'
             AND policy.polqual IS NULL
             AND pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid) = $1)
            OR
            (policy.polname =
               'AccountDeletionSideEffect_account_deletion_runtime_delete_done'
             AND policy.polcmd = 'd'
             AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = $2
             AND policy.polwithcheck IS NULL)
          )) AS hardened_exact_policy_count,
      ARRAY(
        SELECT DISTINCT pg_catalog.upper(acl.privilege_type)
          FROM target
          CROSS JOIN LATERAL pg_catalog.aclexplode(
            COALESCE(target.relacl, pg_catalog.acldefault('r', target.relowner))
          ) AS acl
         WHERE acl.grantee = (SELECT oid FROM worker)
         ORDER BY 1
      ) AS table_privileges,
      (SELECT pg_catalog.count(*)::integer
         FROM pg_catalog.pg_attribute AS attribute
         CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS acl
        WHERE attribute.attrelid = (SELECT oid FROM target)
          AND attribute.attnum > 0
          AND NOT attribute.attisdropped
          AND acl.grantee = (SELECT oid FROM worker)) AS column_acl_count,
      (SELECT pg_catalog.count(*)::integer
         FROM target
         CROSS JOIN LATERAL pg_catalog.aclexplode(
           COALESCE(target.relacl, pg_catalog.acldefault('r', target.relowner))
         ) AS acl
        WHERE acl.grantee = (SELECT oid FROM worker)
          AND acl.is_grantable) AS table_grant_option_count,
      ARRAY(
        SELECT DISTINCT pg_catalog.format('%I.%I:%s', namespace.nspname, class.relname, acl.privilege_type)
          FROM pg_catalog.pg_class AS class
          JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = class.relnamespace
          CROSS JOIN LATERAL pg_catalog.aclexplode(
            COALESCE(class.relacl, pg_catalog.acldefault('r', class.relowner))
          ) AS acl
         WHERE namespace.nspname = 'public'
           AND class.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
           AND class.relname <> 'AccountDeletionSideEffect'
           AND acl.grantee = (SELECT oid FROM worker)
         ORDER BY 1
      ) AS unexpected_table_privileges,
      ARRAY(
        SELECT DISTINCT pg_catalog.format('%I.%I:%s', namespace.nspname, type.typname, acl.privilege_type)
          FROM pg_catalog.pg_type AS type
          JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = type.typnamespace
          CROSS JOIN LATERAL pg_catalog.aclexplode(type.typacl) AS acl
         WHERE namespace.nspname = 'public'
           AND acl.grantee = (SELECT oid FROM worker)
         ORDER BY 1
      ) AS unexpected_type_privileges,
      ARRAY(
        SELECT pg_catalog.format('%s(%s)', procedure.proname, pg_catalog.oidvectortypes(procedure.proargtypes))
          FROM pg_catalog.pg_proc AS procedure
          JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
          CROSS JOIN LATERAL pg_catalog.aclexplode(
            COALESCE(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
          ) AS acl
         WHERE namespace.nspname = 'public'
           AND acl.grantee = (SELECT oid FROM worker)
           AND acl.privilege_type = 'EXECUTE'
         ORDER BY 1
      ) AS function_identities,
      ARRAY(
        SELECT pg_catalog.format('%s(%s)', procedure.proname, pg_catalog.oidvectortypes(procedure.proargtypes))
          FROM pg_catalog.pg_proc AS procedure
          JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
         WHERE namespace.nspname = 'public'
           AND procedure.proname LIKE 'grainline\\_%' ESCAPE '\\'
           AND pg_catalog.has_function_privilege(
             (SELECT oid FROM worker), procedure.oid, 'EXECUTE'
           )
           AND pg_catalog.format('%s(%s)', procedure.proname, pg_catalog.oidvectortypes(procedure.proargtypes))
             <> 'grainline_notification_preferences_valid(jsonb)'
         ORDER BY 1
      ) AS effective_function_identities,
      (SELECT pg_catalog.count(*)::integer
         FROM pg_catalog.pg_proc AS procedure
         JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
         CROSS JOIN LATERAL pg_catalog.aclexplode(
           COALESCE(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
         ) AS acl
        WHERE namespace.nspname = 'public'
          AND acl.grantee = (SELECT oid FROM worker)
          AND acl.privilege_type = 'EXECUTE'
          AND acl.is_grantable) AS function_grant_option_count
      ,(SELECT pg_catalog.count(*)::integer
          FROM pg_catalog.pg_proc AS procedure
          JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
          CROSS JOIN LATERAL pg_catalog.aclexplode(
            COALESCE(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
          ) AS acl
         WHERE namespace.nspname = 'public'
           AND procedure.proname IN (
             'grainline_account_deletion_side_effect_claim',
             'grainline_account_deletion_side_effect_complete',
             'grainline_account_deletion_side_effect_fail',
             'grainline_account_deletion_media_enqueue_claimed',
             'grainline_account_deletion_media_key_enqueue_claimed',
             'grainline_account_deletion_claim_user',
             'grainline_user_account_deletion_preflight',
             'grainline_user_account_deletion_snapshot',
             'grainline_user_account_deletion_finalize',
             'grainline_case_account_deletion_redact',
             'grainline_message_redact_for_account_deletion',
             'grainline_order_account_deletion_scrub',
             'grainline_admin_audit_account_deletion_redaction_apply',
             'grainline_admin_audit_account_deletion_legacy_redaction_apply'
           )
           AND acl.grantee = 0
           AND acl.privilege_type = 'EXECUTE')
        AS public_account_deletion_execute_count
  `, [
    ACCOUNT_DELETION_SIDE_EFFECT_AUTHORITY.activatedPolicies[1].withCheck,
    ACCOUNT_DELETION_SIDE_EFFECT_AUTHORITY.activatedPolicies[2].using,
  ]);
  return result.rows[0] ?? {};
}

export async function readRestrictedRoleEffectiveFunctionState(client, roleNames) {
  const result = await client.query(`
    WITH requested(role_name) AS (
      SELECT pg_catalog.unnest($1::text[])
    )
    SELECT
      requested.role_name,
      role.oid IS NOT NULL AS role_exists,
      pg_catalog.shobj_description(role.oid, 'pg_authid') AS role_marker,
      ARRAY(
        SELECT pg_catalog.format('%s(%s)', procedure.proname, pg_catalog.oidvectortypes(procedure.proargtypes))
          FROM pg_catalog.pg_proc AS procedure
          JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
          CROSS JOIN LATERAL pg_catalog.aclexplode(
            COALESCE(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
          ) AS acl
         WHERE namespace.nspname = 'public'
           AND procedure.proname LIKE 'grainline\\_%' ESCAPE '\\'
           AND acl.grantee = role.oid
           AND acl.privilege_type = 'EXECUTE'
         ORDER BY 1
      ) AS direct_function_identities,
      ARRAY(
        SELECT pg_catalog.format('%s(%s)', procedure.proname, pg_catalog.oidvectortypes(procedure.proargtypes))
          FROM pg_catalog.pg_proc AS procedure
          JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
         WHERE namespace.nspname = 'public'
           AND procedure.proname LIKE 'grainline\\_%' ESCAPE '\\'
           AND pg_catalog.has_function_privilege(role.oid, procedure.oid, 'EXECUTE')
         ORDER BY 1
      ) AS effective_function_identities
      FROM requested
      LEFT JOIN pg_catalog.pg_roles AS role ON role.rolname = requested.role_name
     ORDER BY requested.role_name
  `, [roleNames]);
  return result.rows;
}

export function checkoutStockReservationRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(CHECKOUT_STOCK_RESERVATION_TABLE)
    && !policies.has(CHECKOUT_STOCK_RESERVATION_TABLE);
}

export function checkoutStockReservationRlsForceExpected(inventory) {
  return checkoutStockReservationRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(
      CHECKOUT_STOCK_RESERVATION_TABLE,
    );
}

export function sellerPayoutEventRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(SELLER_PAYOUT_EVENT_TABLE)
    && !policies.has(SELLER_PAYOUT_EVENT_TABLE);
}

export function sellerPayoutEventRlsForceExpected(inventory) {
  return sellerPayoutEventRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(SELLER_PAYOUT_EVENT_TABLE);
}

export function orderPaymentEventRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(ORDER_PAYMENT_EVENT_TABLE)
    && !policies.has(ORDER_PAYMENT_EVENT_TABLE);
}

export function orderPaymentEventRlsForceExpected(inventory) {
  return orderPaymentEventRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(ORDER_PAYMENT_EVENT_TABLE);
}

export function coreOrderRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(CORE_ORDER_TABLE) && !policies.has(CORE_ORDER_TABLE);
}

export function coreOrderRlsForceExpected(inventory) {
  return coreOrderRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(CORE_ORDER_TABLE);
}

export function orderItemRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(ORDER_ITEM_TABLE) && !policies.has(ORDER_ITEM_TABLE);
}

export function orderItemRlsForceExpected(inventory) {
  return orderItemRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(ORDER_ITEM_TABLE);
}

export function orderQuoteRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(ORDER_QUOTE_TABLE) && !policies.has(ORDER_QUOTE_TABLE);
}

export function orderQuoteRlsForceExpected(inventory) {
  return orderQuoteRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(ORDER_QUOTE_TABLE);
}

export function userEmailAddressRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(USER_EMAIL_ADDRESS_TABLE)
    && !policies.has(USER_EMAIL_ADDRESS_TABLE);
}

export function userRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(USER_TABLE) && !policies.has(USER_TABLE);
}

export function userRlsForceExpected(inventory) {
  return userRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(USER_TABLE);
}

export function userEmailAddressRlsForceExpected(inventory) {
  return userEmailAddressRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(USER_EMAIL_ADDRESS_TABLE);
}

export function supportRequestRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(SUPPORT_REQUEST_TABLE)
    && !policies.has(SUPPORT_REQUEST_TABLE);
}

export function supportRequestRlsForceExpected(inventory) {
  return supportRequestRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(SUPPORT_REQUEST_TABLE);
}

export function makerVerificationRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(MAKER_VERIFICATION_TABLE)
    && !policies.has(MAKER_VERIFICATION_TABLE);
}

export function makerVerificationRlsForceExpected(inventory) {
  return makerVerificationRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(MAKER_VERIFICATION_TABLE);
}

export function followRlsActivationExpected(inventory) {
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(FOLLOW_TABLE) && !policies.has(FOLLOW_TABLE);
}

export function followRlsForceExpected(inventory) {
  return followRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(FOLLOW_TABLE);
}

export function adminAuditLogRlsActivationExpected(inventory) {
  return policylessCatalogActivationExpected(
    inventory,
    ADMIN_AUDIT_LOG_TABLE,
    "adminAuditLogRlsActivationApplied",
  );
}

export function adminAuditLogRlsForceExpected(inventory) {
  return policylessCatalogForceExpected(
    inventory,
    ADMIN_AUDIT_LOG_TABLE,
    "adminAuditLogRlsActivationApplied",
  );
}
function policylessCatalogActivationExpected(inventory, tableName, stateField) {
  if (typeof inventory?.[stateField] === "boolean") {
    return inventory[stateField];
  }
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(tableName) && !policies.has(tableName);
}

function policylessCatalogForceExpected(
  inventory,
  tableName,
  stateField,
) {
  return policylessCatalogActivationExpected(inventory, tableName, stateField)
    && (inventory?.rlsForceTables ?? []).includes(tableName);
}

export function blockRlsActivationExpected(inventory) {
  return policylessCatalogActivationExpected(
    inventory,
    BLOCK_TABLE,
    "blockRlsActivationApplied",
  );
}

export function blockRlsForceExpected(inventory) {
  return policylessCatalogForceExpected(
    inventory,
    BLOCK_TABLE,
    "blockRlsActivationApplied",
  );
}

export function userReportRlsActivationExpected(inventory) {
  return policylessCatalogActivationExpected(
    inventory,
    USER_REPORT_TABLE,
    "userReportRlsActivationApplied",
  );
}

export function userReportRlsForceExpected(inventory) {
  return policylessCatalogForceExpected(
    inventory,
    USER_REPORT_TABLE,
    "userReportRlsActivationApplied",
  );
}

export function sellerFaqRlsActivationExpected(inventory) {
  return policylessCatalogActivationExpected(
    inventory,
    SELLER_FAQ_TABLE,
    "sellerFaqRlsActivationApplied",
  );
}

export function sellerFaqRlsForceExpected(inventory) {
  return policylessCatalogForceExpected(
    inventory,
    SELLER_FAQ_TABLE,
    "sellerFaqRlsActivationApplied",
  );
}

export function sellerProfileRlsActivationExpected(inventory) {
  if (typeof inventory?.sellerProfileRlsActivationApplied === "boolean") {
    return inventory.sellerProfileRlsActivationApplied;
  }
  const enabled = new Set(inventory?.rlsEnableTables ?? []);
  const policies = new Set(inventory?.rlsPolicyTables ?? []);
  return enabled.has(SELLER_PROFILE_TABLE)
    && !policies.has(SELLER_PROFILE_TABLE);
}

export function sellerProfileRlsForceExpected(inventory) {
  if (typeof inventory?.sellerProfileRlsForceApplied === "boolean") {
    return inventory.sellerProfileRlsForceApplied;
  }
  return sellerProfileRlsActivationExpected(inventory)
    && (inventory?.rlsForceTables ?? []).includes(SELLER_PROFILE_TABLE);
}

export function runtimePrivateFunctionNames(inventory) {
  const directUploadActivated = directUploadRlsActivationExpected(inventory);
  const reservationActivated =
    checkoutStockReservationRlsActivationExpected(inventory);
  const reservationSourceCutoverApplied =
    inventory?.checkoutStockReservationSourceCutoverApplied === true;
  const orderPaymentEventActivated =
    orderPaymentEventRlsActivationExpected(inventory);
  const sellerEmailProjectionRetirementApplied =
    inventory?.orderSellerEmailProjectionRetirementApplied === true;
  const sellerProfilePrivatePredecessorPrepared =
    inventory?.sellerProfilePrivatePreparationApplied === true
    && inventory?.sellerProfilePrivatePredecessorRetirementApplied !== true;
  const followActivated =
    typeof inventory?.followRlsActivationApplied === "boolean"
      ? inventory.followRlsActivationApplied
      : followRlsActivationExpected(inventory);
  const blockActivated =
    typeof inventory?.blockRlsActivationApplied === "boolean"
      ? inventory.blockRlsActivationApplied
      : blockRlsActivationExpected(inventory);
  const commissionDomainActivated =
    inventory?.commissionDomainRlsActivationApplied === true;
  const adminAuditPrepared = (inventory?.functions ?? []).includes(
    "grainline_admin_audit_append",
  );
  const adminAuditActivated = adminAuditLogRlsActivationExpected(inventory);
  if (
    !directUploadActivated
    && !reservationActivated
    && !reservationSourceCutoverApplied
    && !orderPaymentEventActivated
    && !sellerEmailProjectionRetirementApplied
    && !sellerProfilePrivatePredecessorPrepared
    && !followActivated
    && !blockActivated
    && !commissionDomainActivated
    && !adminAuditPrepared
    && !adminAuditActivated
  ) {
    return [...RUNTIME_PRIVATE_FUNCTIONS];
  }
  return sortedUnique([
    ...RUNTIME_PRIVATE_FUNCTIONS,
    ...(directUploadActivated
      ? DIRECT_UPLOAD_ACTIVATION_FUNCTIONS
        .filter((entry) => !entry.runtimeExecute && !(
          entry.name === "grainline_direct_upload_record_private_message"
          && (inventory?.functions ?? []).includes("grainline_message_attachment_send")
          && (inventory?.tables ?? []).includes("MessageAttachment")
        ))
        .map((entry) => entry.name)
      : []),
    ...(reservationSourceCutoverApplied
      ? CHECKOUT_STOCK_RESERVATION_POST_CUTOVER_PRIVATE_FUNCTION_NAMES
      : reservationActivated
        ? CHECKOUT_STOCK_RESERVATION_ACTIVATED_PRIVATE_FUNCTION_NAMES
        : []),
    ...(orderPaymentEventActivated
      ? ORDER_PAYMENT_EVENT_RETIRED_RUNTIME_FUNCTION_IDENTITIES.map(
        (identity) => identity.slice(0, identity.indexOf("(")),
      )
      : []),
    ...(sellerEmailProjectionRetirementApplied
      ? ORDER_SELLER_EMAIL_PROJECTION_RETIRED_RUNTIME_FUNCTION_NAMES
      : []),
    ...(sellerProfilePrivatePredecessorPrepared
      ? SELLER_PROFILE_PRIVATE_PREPARATION_FUNCTION_NAMES
      : []),
    ...(followActivated
      ? FOLLOW_ACTIVATED_PRIVATE_FUNCTION_NAMES
      : []),
    ...(blockActivated
      ? BLOCK_ACTIVATED_PRIVATE_FUNCTION_NAMES
      : []),
    ...(commissionDomainActivated
      ? COMMISSION_DOMAIN_RETIRED_RUNTIME_FUNCTION_NAMES
      : []),
    ...(adminAuditPrepared
      ? ADMIN_AUDIT_RUNTIME_PRIVATE_FUNCTION_NAMES
      : []),
    ...(adminAuditActivated
      ? ADMIN_AUDIT_ACTIVATION_RUNTIME_PRIVATE_FUNCTION_NAMES
      : []),
  ]);
}

export async function readCheckoutStockReservationSourceCutoverState(client) {
  const relation = await client.query(
    "SELECT pg_catalog.to_regclass('public._prisma_migrations') AS migration_table",
  );
  if (relation.rows[0]?.migration_table === null) {
    return Object.freeze({
      applied: false,
      issues: Object.freeze([]),
    });
  }

  const result = await client.query(
    `SELECT checksum, finished_at, rolled_back_at, applied_steps_count
       FROM public._prisma_migrations
      WHERE migration_name = $1`,
    [CHECKOUT_STOCK_RESERVATION_SOURCE_CUTOVER_MIGRATION],
  );
  if (result.rows.length === 0) {
    return Object.freeze({
      applied: false,
      issues: Object.freeze([]),
    });
  }

  const row = result.rows[0];
  const exact = result.rows.length === 1
    && row.checksum === CHECKOUT_STOCK_RESERVATION_SOURCE_CUTOVER_MIGRATION_SHA256
    && row.finished_at !== null
    && row.finished_at !== undefined
    && row.rolled_back_at === null
    && Number(row.applied_steps_count) === 1;
  return Object.freeze({
    applied: exact,
    issues: Object.freeze(exact ? [] : [
      "CheckoutStockReservation source-cutover migration ledger is partial or drifted",
    ]),
  });
}

export async function readOrderSellerEmailProjectionRetirementState(client) {
  const relation = await client.query(
    "SELECT pg_catalog.to_regclass('public._prisma_migrations') AS migration_table",
  );
  if (relation.rows[0]?.migration_table === null) {
    return Object.freeze({ applied: false, issues: Object.freeze([]) });
  }

  const result = await client.query(
    `SELECT checksum, finished_at, rolled_back_at, applied_steps_count
       FROM public._prisma_migrations
      WHERE migration_name = $1`,
    [ORDER_SELLER_EMAIL_PROJECTION_RETIREMENT_MIGRATION],
  );
  if (result.rows.length === 0) {
    return Object.freeze({ applied: false, issues: Object.freeze([]) });
  }

  const row = result.rows[0];
  const exact = result.rows.length === 1
    && row.checksum === ORDER_SELLER_EMAIL_PROJECTION_RETIREMENT_MIGRATION_SHA256
    && row.finished_at !== null
    && row.finished_at !== undefined
    && row.rolled_back_at === null
    && Number(row.applied_steps_count) === 1;
  return Object.freeze({
    applied: exact,
    issues: Object.freeze(exact ? [] : [
      "Order seller email-projection retirement migration ledger is partial or drifted",
    ]),
  });
}

export async function readOrderItemQuoteRuntimeLockState(client) {
  const relation = await client.query(
    "SELECT pg_catalog.to_regclass('public._prisma_migrations') AS migration_table",
  );
  if (relation.rows[0]?.migration_table === null) {
    return Object.freeze({ applied: false, issues: Object.freeze([]) });
  }

  const result = await client.query(
    `SELECT checksum, finished_at, rolled_back_at, applied_steps_count
       FROM public._prisma_migrations
      WHERE migration_name = $1`,
    [ORDER_ITEM_QUOTE_RUNTIME_LOCK_MIGRATION],
  );
  if (result.rows.length === 0) {
    return Object.freeze({ applied: false, issues: Object.freeze([]) });
  }

  const row = result.rows[0];
  const exact = result.rows.length === 1
    && row.checksum === ORDER_ITEM_QUOTE_RUNTIME_LOCK_MIGRATION_SHA256
    && row.finished_at !== null
    && row.finished_at !== undefined
    && row.rolled_back_at === null
    && Number(row.applied_steps_count) === 1;
  return Object.freeze({
    applied: exact,
    issues: Object.freeze(exact ? [] : [
      "Order item/quote runtime-lock migration ledger is partial or drifted",
    ]),
  });
}

export async function readServiceReferenceLeastPrivilegeState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SERVICE_REFERENCE_LEAST_PRIVILEGE_MIGRATION,
    checksum: SERVICE_REFERENCE_LEAST_PRIVILEGE_MIGRATION_SHA256,
    label: "service/reference least-privilege",
  });
}

export async function readEmailServiceLeastPrivilegeActivationState(client) {
  const relation = await client.query(
    "SELECT pg_catalog.to_regclass('public._prisma_migrations') AS migration_table",
  );
  if (relation.rows[0]?.migration_table === null) {
    return Object.freeze({
      applied: false,
      predecessorHelperRequired: false,
      issues: Object.freeze([]),
    });
  }
  const result = await client.query(
    `SELECT migration_name, checksum, finished_at, rolled_back_at,
            applied_steps_count, logs
       FROM public._prisma_migrations
      WHERE migration_name = $1`,
    [EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION],
  );
  if (result.rows.length === 0) {
    return Object.freeze({
      applied: false,
      predecessorHelperRequired: false,
      issues: Object.freeze([]),
    });
  }
  const row = result.rows[0];
  const exact = result.rows.length === 1
    && row.checksum === EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION_SHA256
    && row.finished_at !== null
    && [0, 1].includes(Number(row.applied_steps_count));
  if (!exact) {
    return Object.freeze({
      applied: false,
      predecessorHelperRequired: false,
      issues: Object.freeze([
        "email-service least-privilege activation migration ledger is partial or drifted",
      ]),
    });
  }
  const emergencyRollback = row.rolled_back_at === null
    && String(row.logs ?? "").includes(
      EMAIL_SERVICE_LEAST_PRIVILEGE_EMERGENCY_ROLLBACK_MARKER,
    );
  return Object.freeze({
    applied: row.rolled_back_at === null && !emergencyRollback,
    predecessorHelperRequired: emergencyRollback || row.rolled_back_at !== null,
    issues: Object.freeze([]),
  });
}

async function readExactMigrationAppliedState(
  client,
  { migration, checksum, label },
) {
  const relation = await client.query(
    "SELECT pg_catalog.to_regclass('public._prisma_migrations') AS migration_table",
  );
  if (relation.rows[0]?.migration_table === null) {
    return Object.freeze({ applied: false, issues: Object.freeze([]) });
  }
  const result = await client.query(
    `SELECT migration_name, checksum, finished_at, rolled_back_at, applied_steps_count
       FROM public._prisma_migrations
      WHERE migration_name = $1`,
    [migration],
  );
  if (result.rows.length === 0) {
    return Object.freeze({ applied: false, issues: Object.freeze([]) });
  }
  const row = result.rows[0];
  const exact = result.rows.length === 1
    && row.checksum === checksum
    && isReviewedSuccessfulMigration(row);
  return Object.freeze({
    applied: exact,
    issues: Object.freeze(exact ? [] : [
      `${label} migration ledger is partial or drifted`,
    ]),
  });
}

export async function readClerkWebhookEventActivationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: CLERK_WEBHOOK_EVENT_ACTIVATION_MIGRATION,
    checksum: CLERK_WEBHOOK_EVENT_ACTIVATION_MIGRATION_SHA256,
    label: "ClerkWebhookEvent activation",
  });
}

export async function readFollowRlsActivationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: FOLLOW_RLS_ACTIVATION_MIGRATION,
    checksum: FOLLOW_RLS_ACTIVATION_MIGRATION_SHA256,
    label: "Follow RLS activation",
  });
}

export async function readBlockPreparationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: BLOCK_PREPARATION_MIGRATION,
    checksum: BLOCK_PREPARATION_MIGRATION_SHA256,
    label: "Block compatible preparation",
  });
}

export async function readListingDomainPreparationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: LISTING_DOMAIN_PREPARATION_MIGRATION,
    checksum: LISTING_DOMAIN_PREPARATION_MIGRATION_SHA256,
    label: "Listing domain compatible preparation",
  });
}

export async function readCommissionDomainPreparationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: COMMISSION_DOMAIN_PREPARATION_MIGRATION,
    checksum: COMMISSION_DOMAIN_PREPARATION_MIGRATION_SHA256,
    label: "Commission domain compatible preparation",
  });
}

export async function readListingDomainStaffReviewPredecessorState(client) {
  return readExactMigrationAppliedState(client, {
    migration: LISTING_DOMAIN_STAFF_REVIEW_PREDECESSOR_MIGRATION,
    checksum: LISTING_DOMAIN_STAFF_REVIEW_PREDECESSOR_MIGRATION_SHA256,
    label: "Listing domain staff-review predecessor",
  });
}

export async function readListingDomainFeaturedTogglePredecessorState(client) {
  return readExactMigrationAppliedState(client, {
    migration: LISTING_DOMAIN_FEATURED_TOGGLE_PREDECESSOR_MIGRATION,
    checksum: LISTING_DOMAIN_FEATURED_TOGGLE_PREDECESSOR_MIGRATION_SHA256,
    label: "Listing domain featured-toggle predecessor",
  });
}

export async function readListingDomainMessageListPredecessorState(client) {
  return readExactMigrationAppliedState(client, {
    migration: LISTING_DOMAIN_MESSAGE_LIST_PREDECESSOR_MIGRATION,
    checksum: LISTING_DOMAIN_MESSAGE_LIST_PREDECESSOR_MIGRATION_SHA256,
    label: "Listing domain message-list predecessor",
  });
}

export async function readBlockRlsActivationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: BLOCK_RLS_ACTIVATION_MIGRATION,
    checksum: BLOCK_RLS_ACTIVATION_MIGRATION_SHA256,
    label: "Block RLS activation",
  });
}

export async function readUserReportRlsActivationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: USER_REPORT_RLS_ACTIVATION_MIGRATION,
    checksum: USER_REPORT_RLS_ACTIVATION_MIGRATION_SHA256,
    label: "UserReport RLS activation",
  });
}

export async function readSellerFaqRlsActivationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_FAQ_RLS_ACTIVATION_MIGRATION,
    checksum: SELLER_FAQ_RLS_ACTIVATION_MIGRATION_SHA256,
    label: "SellerFaq RLS activation",
  });
}

export async function readListingDomainRlsActivationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: LISTING_DOMAIN_RLS_ACTIVATION_MIGRATION,
    checksum: LISTING_DOMAIN_RLS_ACTIVATION_MIGRATION_SHA256,
    label: "Listing domain RLS activation",
  });
}

export async function readCommissionDomainRlsActivationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: COMMISSION_DOMAIN_RLS_ACTIVATION_MIGRATION,
    checksum: COMMISSION_DOMAIN_RLS_ACTIVATION_MIGRATION_SHA256,
    label: "Commission domain RLS activation",
  });
}

export async function readAdminAuditLogPreparationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: ADMIN_AUDIT_LOG_PREPARATION_MIGRATION,
    checksum: ADMIN_AUDIT_LOG_PREPARATION_MIGRATION_SHA256,
    label: "AdminAuditLog compatible preparation",
  });
}

export async function readAdminAuditLogRlsActivationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: ADMIN_AUDIT_LOG_RLS_ACTIVATION_MIGRATION,
    checksum: ADMIN_AUDIT_LOG_RLS_ACTIVATION_MIGRATION_SHA256,
    label: "AdminAuditLog RLS activation",
  });
}

export function collectAdminAuditLogMigrationOrderIssues({
  preparationApplied,
  activationApplied,
}) {
  return activationApplied && !preparationApplied
    ? ["AdminAuditLog RLS activation is applied without its exact compatible preparation"]
    : [];
}

export async function readClerkWebhookEventForceState(client) {
  return readExactMigrationAppliedState(client, {
    migration: CLERK_WEBHOOK_EVENT_FORCE_MIGRATION,
    checksum: CLERK_WEBHOOK_EVENT_FORCE_MIGRATION_SHA256,
    label: "ClerkWebhookEvent FORCE",
  });
}

export function collectClerkWebhookEventMigrationOrderIssues({
  activationApplied,
  forceApplied,
}) {
  return forceApplied && !activationApplied
    ? ["ClerkWebhookEvent FORCE is applied without its exact activation prerequisite"]
    : [];
}

export async function readAccountDeletionSideEffectActivationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: ACCOUNT_DELETION_SIDE_EFFECT_ACTIVATION_MIGRATION,
    checksum: ACCOUNT_DELETION_SIDE_EFFECT_ACTIVATION_MIGRATION_SHA256,
    label: "AccountDeletionSideEffect activation",
  });
}

export async function readAccountDeletionSideEffectForceState(client) {
  return readExactMigrationAppliedState(client, {
    migration: ACCOUNT_DELETION_SIDE_EFFECT_FORCE_MIGRATION,
    checksum: ACCOUNT_DELETION_SIDE_EFFECT_FORCE_MIGRATION_SHA256,
    label: "AccountDeletionSideEffect FORCE",
  });
}

export async function readAccountDeletionClaimFencePreparationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: ACCOUNT_DELETION_CLAIM_FENCE_PREPARATION_MIGRATION,
    checksum: ACCOUNT_DELETION_CLAIM_FENCE_PREPARATION_MIGRATION_SHA256,
    label: "AccountDeletionSideEffect claim-fence preparation",
  });
}

export async function readAccountDeletionMediaKeyPreparationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: ACCOUNT_DELETION_MEDIA_KEY_PREPARATION_MIGRATION,
    checksum: ACCOUNT_DELETION_MEDIA_KEY_PREPARATION_MIGRATION_SHA256,
    label: "AccountDeletionSideEffect media-key preparation",
  });
}

export async function readSellerProfileDeauthorizeCompatState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_DEAUTHORIZE_COMPAT_MIGRATION,
    checksum: SELLER_PROFILE_DEAUTHORIZE_COMPAT_MIGRATION_SHA256,
    label: "SellerProfile deauthorization compatibility",
  });
}

export async function readSellerProfileReconciliationCompatState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_RECONCILIATION_COMPAT_MIGRATION,
    checksum: SELLER_PROFILE_RECONCILIATION_COMPAT_MIGRATION_SHA256,
    label: "SellerProfile reconciliation compatibility",
  });
}

export async function readSellerProfilePrivatePreparationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_PRIVATE_PREPARATION_MIGRATION,
    checksum: SELLER_PROFILE_PRIVATE_PREPARATION_MIGRATION_SHA256,
    label: "SellerProfile private preparation",
  });
}

export async function readSellerProfilePrivatePredecessorRetirementState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_PRIVATE_PREDECESSOR_RETIREMENT_MIGRATION,
    checksum: SELLER_PROFILE_PRIVATE_PREDECESSOR_RETIREMENT_MIGRATION_SHA256,
    label: "SellerProfile private predecessor retirement",
  });
}

export async function readSellerProfilePostRetirementRepairState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_POST_RETIREMENT_REPAIR_MIGRATION,
    checksum: SELLER_PROFILE_POST_RETIREMENT_REPAIR_MIGRATION_SHA256,
    label: "SellerProfile post-retirement account-deletion repair",
  });
}

export async function readSellerProfilePrivateInvariantsState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_PRIVATE_INVARIANTS_MIGRATION,
    checksum: SELLER_PROFILE_PRIVATE_INVARIANTS_MIGRATION_SHA256,
    label: "SellerProfile private invariants",
  });
}

export async function readSellerProfilePrivateEnableState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_PRIVATE_ENABLE_MIGRATION,
    checksum: SELLER_PROFILE_PRIVATE_ENABLE_MIGRATION_SHA256,
    label: "SellerProfilePrivate RLS ENABLE",
  });
}

export async function readSellerProfilePrivateForceState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_PRIVATE_FORCE_MIGRATION,
    checksum: SELLER_PROFILE_PRIVATE_FORCE_MIGRATION_SHA256,
    label: "SellerProfilePrivate RLS FORCE",
  });
}

export async function readSellerProfilePublicPreparationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_PUBLIC_PREPARATION_MIGRATION,
    checksum: SELLER_PROFILE_PUBLIC_PREPARATION_MIGRATION_SHA256,
    label: "SellerProfile public final preparation",
  });
}

export async function readSellerProfilePublicEnableState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_PUBLIC_ENABLE_MIGRATION,
    checksum: SELLER_PROFILE_PUBLIC_ENABLE_MIGRATION_SHA256,
    label: "SellerProfile public RLS ENABLE",
  });
}

export async function readSellerProfilePublicForceState(client) {
  return readExactMigrationAppliedState(client, {
    migration: SELLER_PROFILE_PUBLIC_FORCE_MIGRATION,
    checksum: SELLER_PROFILE_PUBLIC_FORCE_MIGRATION_SHA256,
    label: "SellerProfile public RLS FORCE",
  });
}

export async function readEmailDeliveryLedgerPreparationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: EMAIL_DELIVERY_LEDGER_PREPARATION_MIGRATION,
    checksum: EMAIL_DELIVERY_LEDGER_PREPARATION_MIGRATION_SHA256,
    label: "email delivery-ledger preparation",
  });
}

export async function readEmailServicePreparationState(client) {
  return readExactMigrationAppliedState(client, {
    migration: EMAIL_SERVICE_PREPARATION_MIGRATION,
    checksum: EMAIL_SERVICE_PREPARATION_MIGRATION_SHA256,
    label: "email service least-privilege preparation",
  });
}

export async function readEmailProviderDeletionFenceState(client) {
  return readExactMigrationAppliedState(client, {
    migration: EMAIL_PROVIDER_DELETION_FENCE_MIGRATION,
    checksum: EMAIL_PROVIDER_DELETION_FENCE_MIGRATION_SHA256,
    label: "email provider/account-deletion fence",
  });
}

export async function readEmailProviderEligibilityFenceState(client) {
  return readExactMigrationAppliedState(client, {
    migration: EMAIL_PROVIDER_ELIGIBILITY_FENCE_MIGRATION,
    checksum: EMAIL_PROVIDER_ELIGIBILITY_FENCE_MIGRATION_SHA256,
    label: "email provider/eligibility fence",
  });
}

export async function readDirectMessageEmailOutboxState(client) {
  return readExactMigrationAppliedState(client, {
    migration: DIRECT_MESSAGE_EMAIL_OUTBOX_MIGRATION,
    checksum: DIRECT_MESSAGE_EMAIL_OUTBOX_MIGRATION_SHA256,
    label: "direct-message email outbox",
  });
}

export async function readPrivateMessageAttachmentsState(client) {
  return readExactMigrationAppliedState(client, {
    migration: PRIVATE_MESSAGE_ATTACHMENTS_MIGRATION,
    checksum: PRIVATE_MESSAGE_ATTACHMENTS_MIGRATION_SHA256,
    label: "private-message attachment preparation",
  });
}

export function messageEmailOutboxAuthorityExpected({
  directMessageEmailOutboxApplied = false,
  privateMessageAttachmentsApplied = false,
} = {}) {
  return directMessageEmailOutboxApplied || privateMessageAttachmentsApplied;
}

export function collectEmailDeliveryMigrationOrderIssues({
  preparationApplied,
  fenceApplied,
  eligibilityFenceApplied = false,
}) {
  const issues = [];
  if (fenceApplied && !preparationApplied) {
    issues.push(
      "email provider/account-deletion fence is applied without its exact delivery-ledger prerequisite",
    );
  }
  if (eligibilityFenceApplied && !fenceApplied) {
    issues.push(
      "email provider/eligibility fence is applied without its exact account-deletion-fence prerequisite",
    );
  }
  return issues;
}

export function collectAccountDeletionMigrationOrderIssues({
  claimFenceApplied,
  mediaKeyApplied,
  activationApplied,
  forceApplied = false,
}) {
  const issues = [];
  if (mediaKeyApplied && !claimFenceApplied) {
    issues.push(
      "AccountDeletionSideEffect media-key preparation is applied without its claim-fence prerequisite",
    );
  }
  if (activationApplied && (!claimFenceApplied || !mediaKeyApplied)) {
    issues.push(
      "AccountDeletionSideEffect activation is applied without both exact preparation migrations",
    );
  }
  if (forceApplied && !activationApplied) {
    issues.push(
      "AccountDeletionSideEffect FORCE is applied without its exact activation prerequisite",
    );
  }
  return issues;
}

export function policylessServiceRlsTableNames(inventory) {
  return [
    ...POLICYLESS_SERVICE_RLS_TABLES,
    ...(directUploadRlsActivationExpected(inventory) ? ["DirectUpload"] : []),
    ...(caseRlsActivationExpected(inventory) ? CASE_ACTIVATION_TABLES : []),
    ...(stripeWebhookEventRlsActivationExpected(inventory)
      ? [STRIPE_WEBHOOK_EVENT_TABLE]
      : []),
    ...(clerkWebhookEventRlsActivationExpected(inventory)
      ? [CLERK_WEBHOOK_EVENT_TABLE]
      : []),
    ...(checkoutStockReservationRlsActivationExpected(inventory)
      ? [CHECKOUT_STOCK_RESERVATION_TABLE]
      : []),
    ...(sellerPayoutEventRlsActivationExpected(inventory)
      ? [SELLER_PAYOUT_EVENT_TABLE]
      : []),
    ...(orderPaymentEventRlsActivationExpected(inventory)
      ? [ORDER_PAYMENT_EVENT_TABLE]
      : []),
    ...(coreOrderRlsActivationExpected(inventory)
      ? [CORE_ORDER_TABLE]
      : []),
    ...(orderItemRlsActivationExpected(inventory)
      ? [ORDER_ITEM_TABLE]
      : []),
    ...(orderQuoteRlsActivationExpected(inventory)
      ? [ORDER_QUOTE_TABLE]
      : []),
    ...(userEmailAddressRlsActivationExpected(inventory)
      ? [USER_EMAIL_ADDRESS_TABLE]
      : []),
    ...(userRlsActivationExpected(inventory) ? [USER_TABLE] : []),
    ...(supportRequestRlsActivationExpected(inventory)
      ? [SUPPORT_REQUEST_TABLE]
      : []),
    ...(followRlsActivationExpected(inventory) ? [FOLLOW_TABLE] : []),
    ...(makerVerificationRlsActivationExpected(inventory)
      ? [MAKER_VERIFICATION_TABLE]
      : []),
    ...(adminAuditLogRlsActivationExpected(inventory)
      ? [ADMIN_AUDIT_LOG_TABLE]
      : []),
    ...(blockRlsActivationExpected(inventory) ? [BLOCK_TABLE] : []),
    ...(userReportRlsActivationExpected(inventory) ? [USER_REPORT_TABLE] : []),
    ...(sellerFaqRlsActivationExpected(inventory) ? [SELLER_FAQ_TABLE] : []),
    ...(inventory?.commissionDomainRlsActivationApplied === true
      ? COMMISSION_DOMAIN_TABLES
      : []),
    ...(inventory?.sellerProfilePrivateRlsEnabled
      ? ["SellerProfilePrivate"]
      : []),
    ...(sellerProfileRlsActivationExpected(inventory)
      ? [SELLER_PROFILE_TABLE]
      : []),
  ];
}

function sortedUnique(values) {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function mappedDbName(block, fallbackName) {
  const mapMatch = block.match(/^\s*@@map\("([^"]+)"\)/m);
  return mapMatch?.[1] ?? fallbackName;
}

function sqlStatements(sql) {
  // This is only a lightweight REVOKE detector for migration files, not a
  // general SQL parser. Do not reuse it for statements where dollar-quoted
  // function bodies or semicolon placement affects correctness.
  return sql
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
}

function readMigrationSql(rootDir) {
  const migrationsDir = path.join(rootDir, "prisma", "migrations");
  if (!existsSync(migrationsDir)) return "";
  return readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(migrationsDir, entry.name, "migration.sql"))
    .filter((migrationPath) => existsSync(migrationPath))
    .map((migrationPath) => readFileSync(migrationPath, "utf8"))
    .join("\n");
}

function hasBalancedOuterParentheses(value) {
  if (!value.startsWith("(") || !value.endsWith(")")) return false;
  let depth = 0;
  let inSingleQuote = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "'" && value[index + 1] === "'") {
      index += 1;
      continue;
    }
    if (character === "'") {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (inSingleQuote) continue;
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (depth === 0 && index < value.length - 1) return false;
  }
  return depth === 0 && !inSingleQuote;
}

export function normalizeRlsPolicyExpression(expression) {
  if (expression === null || expression === undefined) return null;
  const value = String(expression);
  let normalized = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (inSingleQuote) {
      normalized += character;
      if (character === "'" && value[index + 1] === "'") {
        normalized += value[index + 1];
        index += 1;
      } else if (character === "'") {
        inSingleQuote = false;
      }
      continue;
    }
    if (inDoubleQuote) {
      normalized += character;
      if (character === '"' && value[index + 1] === '"') {
        normalized += value[index + 1];
        index += 1;
      } else if (character === '"') {
        inDoubleQuote = false;
      }
      continue;
    }
    if (character === "'") {
      inSingleQuote = true;
      normalized += character;
      continue;
    }
    if (character === '"') {
      inDoubleQuote = true;
      normalized += character;
      continue;
    }

    const castMatch = value.slice(index).match(/^::(?:text|character\s+varying)\b/i);
    if (castMatch) {
      index += castMatch[0].length - 1;
      continue;
    }
    if (/\s/.test(character)) {
      if (normalized.length > 0 && !normalized.endsWith(" ")) normalized += " ";
      continue;
    }
    normalized += character;
  }

  normalized = normalized.trim();
  while (hasBalancedOuterParentheses(normalized)) {
    normalized = normalized.slice(1, -1).trim();
  }
  return normalized;
}

export function normalizeSavedSearchCatalogState(row) {
  if (!row || row.table_name !== "SavedSearch") {
    throw new Error("live catalog is missing public.SavedSearch");
  }
  if (
    typeof row.rls_enabled !== "boolean"
    || typeof row.rls_forced !== "boolean"
  ) {
    throw new Error("live SavedSearch RLS catalog flags are invalid");
  }

  const policyCount = Number(row.policy_count);
  if (!Number.isSafeInteger(policyCount) || policyCount < 0) {
    throw new Error("live SavedSearch policy count is invalid");
  }

  return Object.freeze({
    schema: "public",
    table: "SavedSearch",
    relrowsecurity: row.rls_enabled,
    relforcerowsecurity: row.rls_forced,
    policy_count: policyCount,
  });
}

export function formatSavedSearchCatalogEvidence(state) {
  const normalized = normalizeSavedSearchCatalogState({
    table_name: state?.table,
    rls_enabled: state?.relrowsecurity,
    rls_forced: state?.relforcerowsecurity,
    policy_count: state?.policy_count,
  });
  return `${SAVED_SEARCH_CATALOG_EVIDENCE_PREFIX}${JSON.stringify(normalized)}`;
}

export async function readSavedSearchCatalogState(client) {
  const result = await client.query(
    `SELECT
        c.relname AS table_name,
        c.relrowsecurity AS rls_enabled,
        c.relforcerowsecurity AS rls_forced,
        COUNT(p.oid)::integer AS policy_count
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_policy p ON p.polrelid = c.oid
      WHERE n.nspname = 'public'
        AND c.relname = 'SavedSearch'
        AND c.relkind IN ('r', 'p')
      GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity`,
  );
  if (result.rows.length !== 1) {
    throw new Error("live catalog must contain exactly one public.SavedSearch table");
  }
  return normalizeSavedSearchCatalogState(result.rows[0]);
}

export function resolveGrantAuditConnection(env, argv = []) {
  assertDeterministicPostgresEnvironment(env, "grant audit");
  const unknownArgs = argv.filter(
    (arg) => arg !== REQUIRE_DIRECT_URL_FLAG
      && arg !== ALLOW_LOOPBACK_CI_FLAG
      && !arg.startsWith(STAFF_READ_STAGE_FLAG_PREFIX),
  );
  if (unknownArgs.length > 0) {
    throw new Error("grant audit received an unknown command-line argument");
  }
  const directUrl = env.DIRECT_URL;
  const auditUrl = env.GRANT_AUDIT_DATABASE_URL;
  const requireDirectUrl = argv.includes(REQUIRE_DIRECT_URL_FLAG);
  const allowLoopbackCi = argv.includes(ALLOW_LOOPBACK_CI_FLAG);
  if (requireDirectUrl && allowLoopbackCi) {
    throw new Error(
      `${REQUIRE_DIRECT_URL_FLAG} cannot be combined with ${ALLOW_LOOPBACK_CI_FLAG}`,
    );
  }

  if (requireDirectUrl) {
    if (!directUrl) {
      throw new Error("DIRECT_URL is required for guarded post-migration grant audit");
    }
    if (auditUrl && auditUrl !== directUrl) {
      throw new Error(
        "GRANT_AUDIT_DATABASE_URL must be absent or exactly match DIRECT_URL during guarded post-migration audit",
      );
    }
    parseGrantAuditDatabaseIdentity(directUrl, "DIRECT_URL", {
      requireReviewedParameters: true,
    });
    return directUrl;
  }

  const connectionString = auditUrl || directUrl;
  if (!connectionString) {
    throw new Error("GRANT_AUDIT_DATABASE_URL or DIRECT_URL is required for grant audit");
  }
  parseGrantAuditDatabaseIdentity(
    connectionString,
    auditUrl ? "GRANT_AUDIT_DATABASE_URL" : "DIRECT_URL",
    { allowLoopbackCi },
  );
  return connectionString;
}

export function resolveStaffReadAuditStage(argv = []) {
  const stageArguments = argv.filter((arg) =>
    arg.startsWith(STAFF_READ_STAGE_FLAG_PREFIX));
  if (stageArguments.length === 0) return null;
  if (stageArguments.length !== 1) {
    throw new Error("grant audit accepts at most one staff-read audit stage");
  }
  if (!argv.includes(ALLOW_LOOPBACK_CI_FLAG)) {
    throw new Error("staff-read audit stage is allowed only with loopback CI");
  }
  const stage = stageArguments[0].slice(STAFF_READ_STAGE_FLAG_PREFIX.length);
  if (![ORDER_ZERO_DIRECT_PRIVATE_STAFF_READ_STAGE,
    ORDER_USER_COMBINED_STAFF_READ_STAGE].includes(stage)) {
    throw new Error("grant audit received an unknown staff-read audit stage");
  }
  return stage;
}

function isLoopbackHostname(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function assertLocalAuditConnectionParameters(parsed, label) {
  const parameters = [...parsed.searchParams.entries()];
  if (
    parameters.length !== 1
    || parameters[0][0] !== "sslmode"
    || parameters[0][1].toLowerCase() !== "disable"
  ) {
    throw new Error(
      `${label} loopback development transport must use only sslmode=disable`,
    );
  }
}

export function parseGrantAuditDatabaseIdentity(
  value,
  label,
  {
    allowLoopbackCi = false,
    requireReviewedParameters = false,
  } = {},
) {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()) {
    throw new Error(
      `${label} must be a non-empty PostgreSQL URL without surrounding whitespace`,
    );
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid PostgreSQL URL`);
  }
  if (!/^postgres(?:ql)?:$/.test(parsed.protocol)) {
    throw new Error(`${label} must use the postgres/postgresql protocol`);
  }
  assertExplicitPostgresConnectionAuthority(parsed, label);

  const isLoopback = isLoopbackHostname(parsed.hostname);
  if (allowLoopbackCi && !isLoopback) {
    throw new Error(`${label} may use ${ALLOW_LOOPBACK_CI_FLAG} only with a loopback host`);
  }
  const loopbackDevelopmentTransport =
    allowLoopbackCi && !requireReviewedParameters && isLoopback;
  if (loopbackDevelopmentTransport) {
    assertLocalAuditConnectionParameters(parsed, label);
  } else {
    assertReviewedPostgresConnectionParameters(parsed, label);
  }

  const databaseName = parseCanonicalPostgresDatabaseName(parsed, label);

  return Object.freeze({ databaseName });
}

export async function assertGrantAuditConnectionMatches(
  client,
  expectedDatabaseName,
  expectedMigrationRole,
) {
  if (!client || typeof client.query !== "function") {
    throw new TypeError("client must expose query()");
  }
  if (typeof expectedDatabaseName !== "string" || expectedDatabaseName.length === 0) {
    throw new TypeError("expectedDatabaseName must be a non-empty string");
  }
  if (typeof expectedMigrationRole !== "string" || expectedMigrationRole.length === 0) {
    throw new TypeError("expectedMigrationRole must be a non-empty string");
  }

  const result = await client.query(
    `SELECT
        current_database() AS database_name,
        current_user AS current_user_name,
        session_user AS session_user_name`,
  );
  if (
    result.rows.length !== 1
    || result.rows[0]?.database_name !== expectedDatabaseName
    || result.rows[0]?.current_user_name !== expectedMigrationRole
    || result.rows[0]?.session_user_name !== expectedMigrationRole
  ) {
    throw new Error(
      "grant audit live database or session role does not match the reviewed connection identity",
    );
  }
}

function normalizedPolicyRoles(value) {
  if (Array.isArray(value)) return sortedUnique(value.map(String));
  if (value === null || value === undefined) return [];
  return sortedUnique(String(value).replace(/^\{|\}$/g, "").split(",").filter(Boolean));
}

function collectExactRlsPolicyIssues(
  rows,
  runtimeRole,
  {
    tableName,
    expectedPolicies,
    expectedForce,
  },
) {
  const issues = [];
  if (!Array.isArray(rows) || rows.length === 0) {
    return [`missing expected table ${tableName} for exact RLS policy audit`];
  }

  const tableState = rows[0];
  if (!tableState.rls_enabled) {
    issues.push(`table ${tableName} must have ROW LEVEL SECURITY enabled`);
  }
  if (Boolean(tableState.rls_forced) !== expectedForce) {
    issues.push(
      expectedForce
        ? `table ${tableName} must have FORCE ROW LEVEL SECURITY enabled`
        : `table ${tableName} must keep FORCE ROW LEVEL SECURITY disabled for this release`,
    );
  }

  const policies = rows.filter((row) => typeof row.policy_name === "string");
  const expectedNames = Object.keys(expectedPolicies).sort();
  const actualNames = policies.map((row) => row.policy_name).sort();
  for (const missingName of missingItems(expectedNames, actualNames)) {
    issues.push(`${tableName} is missing policy ${missingName}`);
  }
  for (const extraName of missingItems(actualNames, expectedNames)) {
    issues.push(`${tableName} has unexpected policy ${extraName}`);
  }

  for (const policy of policies) {
    const expected = expectedPolicies[policy.policy_name];
    if (!expected) continue;
    if (!policy.policy_permissive) {
      issues.push(`${tableName} policy ${policy.policy_name} must be PERMISSIVE`);
    }
    if (policy.policy_command !== expected.command) {
      issues.push(
        `${tableName} policy ${policy.policy_name} has command ${policy.policy_command ?? "unknown"}, expected ${expected.command}`,
      );
    }
    const roles = normalizedPolicyRoles(policy.policy_roles);
    if (roles.length !== 1 || roles[0] !== runtimeRole) {
      issues.push(
        `${tableName} policy ${policy.policy_name} has roles ${roles.join(", ") || "none"}, expected only ${runtimeRole}`,
      );
    }
    const actualUsing = normalizeRlsPolicyExpression(policy.using_expression);
    const expectedUsing = normalizeRlsPolicyExpression(expected.usingExpression);
    if (actualUsing !== expectedUsing) {
      issues.push(
        `${tableName} policy ${policy.policy_name} has an unexpected USING expression: actual=${JSON.stringify(actualUsing)} expected=${JSON.stringify(expectedUsing)}`,
      );
    }
    const actualCheck = normalizeRlsPolicyExpression(policy.check_expression);
    const expectedCheck = normalizeRlsPolicyExpression(expected.checkExpression);
    if (actualCheck !== expectedCheck) {
      issues.push(
        `${tableName} policy ${policy.policy_name} has an unexpected WITH CHECK expression: actual=${JSON.stringify(actualCheck)} expected=${JSON.stringify(expectedCheck)}`,
      );
    }
  }

  return issues;
}

export function collectSavedSearchPolicyIssues(
  rows,
  runtimeRole,
  expectedForce = SAVED_SEARCH_RLS_FORCE_EXPECTED,
) {
  return collectExactRlsPolicyIssues(rows, runtimeRole, {
    tableName: "SavedSearch",
    expectedPolicies: SAVED_SEARCH_RLS_POLICIES,
    expectedForce,
  });
}

export function collectNotificationPolicyIssues(
  rows,
  runtimeRole,
  expectedForce = false,
) {
  return collectExactRlsPolicyIssues(rows, runtimeRole, {
    tableName: "Notification",
    expectedPolicies: NOTIFICATION_RLS_POLICIES,
    expectedForce,
  });
}

export function collectConversationPolicyIssues(
  rows,
  runtimeRole,
  expectedForce = false,
) {
  return collectExactRlsPolicyIssues(rows, runtimeRole, {
    tableName: "Conversation",
    expectedPolicies: CONVERSATION_RLS_POLICIES,
    expectedForce,
  });
}

export function collectMessagePolicyIssues(
  rows,
  runtimeRole,
  expectedForce = false,
) {
  return collectExactRlsPolicyIssues(rows, runtimeRole, {
    tableName: "Message",
    expectedPolicies: MESSAGE_RLS_POLICIES,
    expectedForce,
  });
}

async function readExactRlsPolicyState(client, tableName) {
  const result = await client.query(
    `SELECT
        c.relrowsecurity AS rls_enabled,
        c.relforcerowsecurity AS rls_forced,
        p.polname AS policy_name,
        p.polcmd AS policy_command,
        p.polpermissive AS policy_permissive,
        CASE
          WHEN p.oid IS NULL THEN ARRAY[]::text[]
          ELSE ARRAY(
            SELECT CASE
                     WHEN policy_role.role_oid = 0 THEN 'PUBLIC'
                     ELSE pg_get_userbyid(policy_role.role_oid)::text
                   END
              FROM unnest(p.polroles) AS policy_role(role_oid)
             ORDER BY 1
          )
        END AS policy_roles,
        pg_get_expr(p.polqual, p.polrelid) AS using_expression,
        pg_get_expr(p.polwithcheck, p.polrelid) AS check_expression
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_policy p ON p.polrelid = c.oid
      WHERE n.nspname = 'public'
        AND c.relname = $1
        AND c.relkind IN ('r', 'p')
      ORDER BY p.polname`,
    [tableName],
  );
  return result.rows;
}

export async function readSavedSearchPolicyState(client) {
  return readExactRlsPolicyState(client, "SavedSearch");
}

export async function readNotificationPolicyState(client) {
  return readExactRlsPolicyState(client, "Notification");
}

export async function readConversationPolicyState(client) {
  return readExactRlsPolicyState(client, "Conversation");
}

export async function readMessagePolicyState(client) {
  return readExactRlsPolicyState(client, "Message");
}

export function collectNotificationFunctionIssues(rows, runtimeRole, migrationRole) {
  const issues = [];
  const functionRows = Array.isArray(rows) ? rows : [];
  const recipientNames = new Set(NOTIFICATION_RECIPIENT_RPC_FUNCTIONS);
  const serviceNames = new Set(NOTIFICATION_SERVICE_RPC_FUNCTIONS);
  const expectedNames = [...recipientNames, ...serviceNames].sort();

  for (const functionName of expectedNames) {
    const namedRows = functionRows.filter((row) => row.function_name === functionName);
    if (namedRows.length === 0) {
      issues.push(`missing expected Notification RPC ${functionName}`);
      continue;
    }
    if (namedRows.length !== 1) {
      issues.push(`Notification RPC ${functionName} must have exactly one overload`);
      continue;
    }
    const row = namedRows[0];
    const label = `${functionName}(${row.args ?? "unknown"})`;
    if (row.owner_name !== migrationRole) {
      issues.push(`${label} owned by ${row.owner_name ?? "unknown"}, expected ${migrationRole}`);
    }
    if (row.owner_name === runtimeRole) {
      issues.push(`runtime role owns Notification RPC ${label}`);
    }
    if (Boolean(row.security_definer) !== serviceNames.has(functionName)) {
      issues.push(
        `${label} must be ${serviceNames.has(functionName) ? "SECURITY DEFINER" : "SECURITY INVOKER"}`,
      );
    }
    if (row.leakproof) issues.push(`${label} must not be LEAKPROOF`);
    if (row.volatility !== "v") issues.push(`${label} must be VOLATILE`);
    if (row.parallel_safety !== "u") issues.push(`${label} must be PARALLEL UNSAFE`);
    if (row.function_kind !== "f") issues.push(`${label} must be an ordinary function`);
    if (row.language_name !== "plpgsql") issues.push(`${label} must use PL/pgSQL`);
    const functionConfig = Array.isArray(row.function_config)
      ? row.function_config.map(String).sort()
      : [];
    if (functionConfig.length !== 1 || functionConfig[0] !== "search_path=pg_catalog") {
      issues.push(`${label} must set only search_path=pg_catalog`);
    }
    if (row.public_execute) issues.push(`${label} must revoke EXECUTE from PUBLIC`);
    if (row.runtime_execute_grantable) {
      issues.push(`${label} runtime EXECUTE must not be grantable`);
    }
    if (Array.isArray(row.other_role_execute) && row.other_role_execute.length > 0) {
      issues.push(`${label} grants EXECUTE to unexpected roles: ${row.other_role_execute.join(", ")}`);
    }

    const runtimeExecuteExpected = !NOTIFICATION_PRIVATE_RPC_FUNCTIONS.has(functionName);
    if (Boolean(row.runtime_direct_execute) !== runtimeExecuteExpected) {
      issues.push(
        runtimeExecuteExpected
          ? `${label} runtime role must have direct EXECUTE`
          : `${label} must remain runtime-ungranted`,
      );
    }
  }

  for (const row of functionRows) {
    if (!expectedNames.includes(row.function_name)) {
      issues.push(`unexpected Notification RPC ${row.function_name}(${row.args ?? "unknown"})`);
    }
  }
  return issues;
}

export function collectConversationMessageFunctionIssues(
  rows,
  runtimeRole,
  migrationRole,
  inventory = {},
) {
  const issues = [];
  const functionRows = Array.isArray(rows) ? rows : [];
  const accountDeletionClaimFencePresent =
    accountDeletionClaimFencePreparationExpected(inventory);
  const accountDeletionActive = accountDeletionSideEffectRlsActivationExpected(
    inventory,
  );
  const commissionDomainActivated =
    inventory?.commissionDomainRlsActivationApplied === true;
  const emailServicePredecessorHelperRequired =
    inventory?.emailServicePredecessorHelperRequired === true;
  const expectedFunctions = conversationMessageAuthorityFunctionsForState({
    blockPreparationApplied: Boolean(inventory.blockPreparationApplied),
    blockActivationApplied: blockRlsActivationExpected(inventory),
    messageEmailOutboxApplied: Boolean(inventory.messageEmailOutboxApplied),
  }).flatMap(
    (entry) => {
      if (entry.name !== "grainline_message_redact_for_account_deletion") {
        return [{
          ...entry,
          runtimeExecute:
            entry.name === "grainline_account_deletion_email_key_core"
            && emailServicePredecessorHelperRequired
              ? true
              : entry.name === "grainline_message_create_commission_interest"
                && commissionDomainActivated
                ? false
                : entry.runtimeExecute,
        }];
      }
      const legacy = {
        ...entry,
        runtimeExecute: accountDeletionActive ? false : entry.runtimeExecute,
      };
      return accountDeletionClaimFencePresent
        ? [
            legacy,
            {
              ...entry,
              signature: "text,text,bigint,uuid",
              runtimeExecute: true,
            },
          ]
        : [legacy];
    },
  );
  const normalizedArgumentTypes = (value) => (
    typeof value === "string" ? value.replace(/\s*,\s*/g, ",").trim() : value
  );
  const expectedIdentities = new Set(
    expectedFunctions.map(
      (entry) => `${entry.name}(${normalizedArgumentTypes(entry.signature)})`,
    ),
  );

  for (const expected of expectedFunctions) {
    const expectedArgumentTypes = normalizedArgumentTypes(expected.signature);
    const matchingRows = functionRows.filter(
      (row) => row.function_name === expected.name
        && normalizedArgumentTypes(row.argument_types ?? row.args) === expectedArgumentTypes,
    );
    if (matchingRows.length === 0) {
      issues.push(
        `missing expected Conversation/Message RPC ${expected.name}(${expected.signature})`,
      );
      continue;
    }
    if (matchingRows.length !== 1) {
      issues.push(
        `Conversation/Message RPC ${expected.name}(${expected.signature}) must have exactly one definition`,
      );
      continue;
    }

    const row = matchingRows[0];
    const label = `${expected.name}(${row.argument_types ?? row.args ?? "unknown"})`;
    if (row.owner_name !== migrationRole) {
      issues.push(
        `${label} owned by ${row.owner_name ?? "unknown"}, expected ${migrationRole}`,
      );
    }
    if (row.owner_name === runtimeRole) {
      issues.push(`runtime role owns Conversation/Message RPC ${label}`);
    }
    if (Boolean(row.security_definer) !== expected.securityDefiner) {
      issues.push(
        `${label} must be ${expected.securityDefiner ? "SECURITY DEFINER" : "SECURITY INVOKER"}`,
      );
    }
    if (row.leakproof) issues.push(`${label} must not be LEAKPROOF`);
    if (row.volatility !== expected.volatility) {
      issues.push(
        `${label} has volatility ${row.volatility ?? "unknown"}, expected ${expected.volatility}`,
      );
    }
    if (row.parallel_safety !== expected.parallelSafety) {
      issues.push(
        `${label} has parallel safety ${row.parallel_safety ?? "unknown"}, expected ${expected.parallelSafety}`,
      );
    }
    if (row.function_kind !== "f") {
      issues.push(`${label} must be an ordinary function`);
    }
    if (row.language_name !== expected.language) {
      issues.push(
        `${label} uses ${row.language_name ?? "unknown"}, expected ${expected.language}`,
      );
    }
    const functionConfig = Array.isArray(row.function_config)
      ? row.function_config.map(String).sort()
      : [];
    if (
      functionConfig.length !== 1
      || functionConfig[0] !== "search_path=pg_catalog"
    ) {
      issues.push(`${label} must set only search_path=pg_catalog`);
    }
    if (row.public_execute) {
      issues.push(`${label} must revoke EXECUTE from PUBLIC`);
    }
    if (row.runtime_execute_grantable) {
      issues.push(`${label} runtime EXECUTE must not be grantable`);
    }
    if (
      Array.isArray(row.other_role_execute)
      && row.other_role_execute.length > 0
    ) {
      issues.push(
        `${label} grants EXECUTE to unexpected roles: ${row.other_role_execute.join(", ")}`,
      );
    }
    if (Boolean(row.runtime_direct_execute) !== expected.runtimeExecute) {
      issues.push(
        expected.runtimeExecute
          ? `${label} runtime role must have direct EXECUTE`
          : `${label} must remain runtime-ungranted`,
      );
    }
    if (
      Object.hasOwn(row, "execute_priv")
      && Boolean(row.execute_priv) !== expected.runtimeExecute
    ) {
      issues.push(
        expected.runtimeExecute
          ? `${label} runtime role lacks effective EXECUTE`
          : `${label} runtime role must not have effective EXECUTE`,
      );
    }
  }

  for (const row of functionRows) {
    const identity = `${row.function_name}(${normalizedArgumentTypes(
      row.argument_types ?? row.args,
    )})`;
    if (!expectedIdentities.has(identity)) {
      issues.push(
        `unexpected Conversation/Message RPC ${row.function_name}(${row.argument_types ?? row.args ?? "unknown"})`,
      );
    }
  }

  return issues;
}

export function collectRuntimeFunctionGrantOptionIssues(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row.runtime_execute_grantable)
    .map((row) => (
      `${row.function_name}(${row.args ?? "unknown"}) runtime EXECUTE must not be grantable`
    ));
}

export function deriveGrantInventory(rootDir = ROOT_DIR) {
  const schema = readFileSync(path.join(rootDir, "prisma", "schema.prisma"), "utf8");
  const migrationSql = readMigrationSql(rootDir);
  const runtimeProvisioningPath = path.join(rootDir, "scripts", "provision-runtime-db-role.sql");
  const runtimeProvisioningSql = existsSync(runtimeProvisioningPath)
    ? readFileSync(runtimeProvisioningPath, "utf8")
    : "";
  // Historical proof workflows intentionally hide successor migrations but
  // still run the branch-tip provisioning script. Recognize the deliberately
  // narrowed, app-compatible predecessor only when both its fail-closed
  // posture guard and exact UPDATE revocation remain present. The live audit
  // will then reject either an absent revocation or any extra table privilege.
  const savedBlogPostOwnerPrivilegesProvisioned = runtimeProvisioningSql.includes(
    "SavedBlogPost RLS is partially or unexpectedly configured; refusing runtime-role provisioning",
  ) && runtimeProvisioningSql.includes(
    'REVOKE UPDATE ON TABLE public."SavedBlogPost" FROM :"runtime_role"',
  );

  const modelBlocks = [...schema.matchAll(/^model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([\s\S]*?)^}/gm)];
  const schemaTables = modelBlocks.map((match) => mappedDbName(match[2], match[1]));
  // SQL-only package ledger. Its manual writer is generated from the
  // reviewed seller transition, so it has no literal CREATE FUNCTION.
  const unitPackages = migrationSql.includes('CREATE TABLE public."OrderPackage"');
  if (unitPackages && !schemaTables.includes("OrderPackage")) schemaTables.push("OrderPackage");
  for (const table of ["RefundInspection", "RefundObservation"]) {
    if (migrationSql.includes(`CREATE TABLE public."${table}"`) && !schemaTables.includes(table)) schemaTables.push(table);
  }
  // CI intentionally removes sealed successor migrations while replaying each
  // historical release prefix. Prisma schema remains at the branch tip during
  // those intermediate audits, so a successor-only model is expected only
  // after its exact CREATE TABLE migration is restored. Keep this exception
  // named and byte-bound instead of weakening missing-table checks generally.
  const refundReconciliationMigrationPresent = migrationSql.includes(
    'CREATE TABLE public."OrderRefundReconciliation"',
  ) && existsSync(path.join(
    rootDir,
    "prisma",
    "migrations",
    ORDER_REFUND_RECONCILIATION_AUTHORITY_MIGRATION,
    "migration.sql",
  ));
  const sellerDeauthorizationApplicationMigrationPresent = migrationSql.includes(
    'CREATE TABLE public."SellerDeauthorizationApplication"',
  ) && existsSync(path.join(
    rootDir,
    "prisma",
    "migrations",
    SELLER_DEAUTHORIZATION_APPLICATION_MIGRATION,
    "migration.sql",
  ));
  const orderStaffCapabilityMigrationPath = path.join(
    rootDir,
    "prisma",
    "migrations",
    ORDER_STAFF_CAPABILITY_MIGRATION,
    "migration.sql",
  );
  const orderStaffCapabilityMigrationPresent =
    existsSync(orderStaffCapabilityMigrationPath)
    && readFileSync(orderStaffCapabilityMigrationPath, "utf8").includes(
      'CREATE TABLE public."OrderStaffCapability"',
    );
  const orderDisputeRecoveryMigrationPath = path.join(
    rootDir,
    "prisma",
    "migrations",
    ORDER_DISPUTE_RECOVERY_MIGRATION,
    "migration.sql",
  );
  const orderDisputeRecoveryMigrationPresent =
    existsSync(orderDisputeRecoveryMigrationPath)
    && readFileSync(orderDisputeRecoveryMigrationPath, "utf8").includes(
      'CREATE TABLE public."OrderDisputeRecovery"',
    )
    && readFileSync(orderDisputeRecoveryMigrationPath, "utf8").includes(
      'CREATE TYPE public."OrderDisputeRecoveryStatus" AS ENUM',
    );
  const orderSellerPayoutMigrationPath = path.join(
    rootDir,
    "prisma",
    "migrations",
    "20261202010000_prepare_order_seller_payout_ledger",
    "migration.sql",
  );
  const orderSellerPayoutMigration = existsSync(orderSellerPayoutMigrationPath)
    ? readFileSync(orderSellerPayoutMigrationPath, "utf8")
    : "";
  const orderSellerPayoutMigrationPresent =
    orderSellerPayoutMigration.includes('CREATE TABLE public."OrderSellerPayout"')
    && orderSellerPayoutMigration.includes(
      'CREATE TABLE public."OrderSellerPayoutAttempt"',
    )
    && orderSellerPayoutMigration.includes(
      'CREATE TYPE public."OrderSellerPayoutStatus" AS ENUM',
    )
    && orderSellerPayoutMigration.includes(
      'CREATE TYPE public."OrderSellerPayoutAttemptStatus" AS ENUM',
    );
  const userClerkLifecycleMigrationPath = path.join(
    rootDir,
    "prisma",
    "migrations",
    "20261202020000_prepare_user_clerk_lifecycle_sync",
    "migration.sql",
  );
  const userClerkLifecycleMigrationPresent =
    existsSync(userClerkLifecycleMigrationPath)
    && readFileSync(userClerkLifecycleMigrationPath, "utf8").includes(
      'CREATE TABLE public."UserClerkLifecycleSync"',
    );
  const tables = sortedUnique(schemaTables.filter(
    (tableName) => tableName !== "MessageAttachment"
      || migrationSql.includes('CREATE TABLE public."MessageAttachment"'),
  ).filter(
    (tableName) => tableName !== "OrderRefundReconciliation"
      || refundReconciliationMigrationPresent,
  ).filter(
    (tableName) => tableName !== "SellerDeauthorizationApplication"
      || sellerDeauthorizationApplicationMigrationPresent,
  ).filter(
    (tableName) => tableName !== "OrderStaffCapability"
      || orderStaffCapabilityMigrationPresent,
  ).filter(
    (tableName) => tableName !== "OrderDisputeRecovery"
      || orderDisputeRecoveryMigrationPresent,
  ).filter(
    (tableName) => ![
      "OrderSellerPayout",
      "OrderSellerPayoutAttempt",
    ].includes(tableName) || orderSellerPayoutMigrationPresent,
  ).filter(
    (tableName) => tableName !== "UserClerkLifecycleSync"
      || userClerkLifecycleMigrationPresent,
  ));
  const enumBlocks = [...schema.matchAll(/^enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([\s\S]*?)^}/gm)];
  const enums = sortedUnique(
    enumBlocks.map((match) => mappedDbName(match[2], match[1])).filter(
      (enumName) => enumName !== "OrderDisputeRecoveryStatus"
        || orderDisputeRecoveryMigrationPresent,
    ).filter(
      (enumName) => ![
        "OrderSellerPayoutStatus",
        "OrderSellerPayoutAttemptStatus",
      ].includes(enumName) || orderSellerPayoutMigrationPresent,
    ),
  );
  const fixedIntSingletonIds = sortedUnique(
    modelBlocks.flatMap((match) =>
      [...match[2].matchAll(/^\s+([A-Za-z_][A-Za-z0-9_]*)\s+Int\s+@id\s+@default\(1\)/gm)]
        .map((fieldMatch) => `${match[1]}.${fieldMatch[1]}`),
    ),
  );
  const autoincrementFields = sortedUnique(
    modelBlocks.flatMap((match) =>
      [...match[2].matchAll(/^\s+([A-Za-z_][A-Za-z0-9_]*)\s+\w+.*@default\(autoincrement\(\)\)/gm)]
        .map((fieldMatch) => `${match[1]}.${fieldMatch[1]}`),
    ),
  );
  const sequenceSqlReferences = sortedUnique(
    [
      ...migrationSql.matchAll(/\bCREATE\s+SEQUENCE\b|\bBIGSERIAL\b|\bSERIAL\b|\bnextval\s*\(/gi),
    ].map((match) => match[0].replace(/\s+/g, " ").trim().toUpperCase()),
  );
  const extensions = sortedUnique(
    [...migrationSql.matchAll(/\bCREATE\s+EXTENSION\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([A-Za-z_][A-Za-z0-9_]*)"?/gi)]
      .map((match) => match[1]),
  );
  // Track name-level function lifecycle in migration order. A simple CREATE
  // scan keeps functions that a later migration explicitly retires, which in
  // turn makes the live grant audit demand catalog entries that must be gone.
  // Grainline DROP FUNCTION migrations retire every overload of the named
  // internal helper; a later CREATE/CREATE OR REPLACE restores the name.
  const functionLifecycle = new Map();
  for (const match of migrationSql.matchAll(
    /\b(?:(CREATE\s+(?:OR\s+REPLACE\s+)?|DROP\s+(?:IF\s+EXISTS\s+)?)FUNCTION\s+(?:"?public"?\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?\s*\(|ALTER\s+FUNCTION\s+(?:"?public"?\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?\s*\([^;]*?\)\s+RENAME\s+TO\s+"?([A-Za-z_][A-Za-z0-9_]*)"?)/gi,
  )) {
    const [, operation, name, renamedFrom, renamedTo] = match;
    if (renamedFrom && renamedTo) {
      if (renamedFrom.startsWith("grainline_")) {
        functionLifecycle.set(renamedFrom, false);
      }
      if (renamedTo.startsWith("grainline_")) {
        functionLifecycle.set(renamedTo, true);
      }
      continue;
    }
    if (!name.startsWith("grainline_")) continue;
    functionLifecycle.set(name, /^CREATE\b/i.test(operation));
  }
  if (unitPackages) functionLifecycle.set("grainline_order_package_ship", true);
  const functions = sortedUnique(
    [...functionLifecycle]
      .filter(([, exists]) => exists)
      .map(([name]) => name),
  );
  const publicRevokes = sortedUnique(
    sqlStatements(migrationSql)
      .map((statement) => statement.replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/u, ""))
      .filter(
        (statement) =>
          /^(?:REVOKE\b|ALTER\s+DEFAULT\s+PRIVILEGES\b[\s\S]*\bREVOKE\b)/i.test(statement)
          && /\bFROM\s+PUBLIC\b/i.test(statement),
      )
      .map((statement) => statement
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .replace(/\s*,\s*/g, ", ")
        .trim()),
  );
  const publicDefaultPrivilegeRevokes = publicRevokes.filter((statement) =>
    /\bALTER\s+DEFAULT\s+PRIVILEGES\b/i.test(statement),
  );
  const rlsPolicyTables = sortedUnique(
    [...migrationSql.matchAll(
      /\bCREATE\s+POLICY\s+(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\s+ON\s+(?:public\.)?(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/gi,
    )].map((match) => match[1] ?? match[2]),
  );
  const rlsForceTables = new Set();
  for (const match of migrationSql.matchAll(
    /\bALTER\s+TABLE\s+(?:public\.)?(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))\s+(NO\s+)?FORCE\s+ROW\s+LEVEL\s+SECURITY\b/gi,
  )) {
    const tableName = match[1] ?? match[2];
    if (match[3]) rlsForceTables.delete(tableName);
    else rlsForceTables.add(tableName);
  }
  const rlsEnableTables = new Set();
  for (const match of migrationSql.matchAll(
    /\bALTER\s+TABLE\s+(?:public\.)?(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))\s+(ENABLE|DISABLE)\s+ROW\s+LEVEL\s+SECURITY\b/gi,
  )) {
    const tableName = match[1] ?? match[2];
    if (match[3].toUpperCase() === "ENABLE") rlsEnableTables.add(tableName);
    else rlsEnableTables.delete(tableName);
  }

  return {
    tables,
    enums,
    functions,
    fixedIntSingletonIds,
    autoincrementFields,
    sequenceSqlReferences,
    extensions,
    publicRevokes,
    publicDefaultPrivilegeRevokes,
    rlsPolicyTables,
    rlsEnableTables: sortedUnique([...rlsEnableTables]),
    rlsForceTables: sortedUnique([...rlsForceTables]),
    savedBlogPostOwnerPrivilegesProvisioned,
  };
}

export function formatInventorySummary(inventory) {
  return [
    `${inventory.tables.length} tables`,
    `${inventory.enums.length} enums`,
    `${inventory.functions.length} grainline_* functions`,
    `${(inventory.extensions ?? []).length} extensions`,
    `${(inventory.rlsPolicyTables ?? []).length} RLS policy tables`,
    `${inventory.sequenceSqlReferences.length} sequence references`,
  ].join(", ");
}

export function defaultPrivilegeRequirements(inventory) {
  const requirements = [
    [OBJECT_TYPE_TABLE, REQUIRED_TABLE_PRIVILEGES],
    [OBJECT_TYPE_SEQUENCE, REQUIRED_SEQUENCE_PRIVILEGES],
  ];
  const publicDefaultPrivilegeRevokes = inventory.publicDefaultPrivilegeRevokes ?? [];

  if (publicDefaultPrivilegeRevokes.some((statement) => /\bFUNCTIONS?\b|\bROUTINES?\b/i.test(statement))) {
    requirements.push([OBJECT_TYPE_FUNCTION, REQUIRED_FUNCTION_PRIVILEGES]);
  }

  if (publicDefaultPrivilegeRevokes.some((statement) => /\bTYPES?\b/i.test(statement))) {
    requirements.push([OBJECT_TYPE_TYPE, REQUIRED_TYPE_PRIVILEGES]);
  }

  return requirements;
}

export function requiredRuntimeTablePrivileges(tableName, inventory) {
  const rlsPolicyTables = inventory.rlsPolicyTables ?? [];
  const serviceReferencePrivileges = SERVICE_REFERENCE_TABLE_PRIVILEGES[tableName];
  if (
    serviceReferencePrivileges
    && inventory?.serviceReferenceLeastPrivilegeApplied === true
  ) return [...serviceReferencePrivileges];
  if (
    EMAIL_SERVICE_LEAST_PRIVILEGE_TABLE_SET.has(tableName)
    && inventory?.emailServiceLeastPrivilegeActivationApplied === true
  ) return [];
  if (
    RUNTIME_PRIVATE_TABLE_NAME_SET.has(tableName)
    || (
      ORDER_ITEM_QUOTE_RUNTIME_LOCKED_TABLE_NAME_SET.has(tableName)
      && inventory?.orderItemQuoteRuntimeLockApplied === true
    )
    || (
      CASE_ACTIVATION_TABLE_NAME_SET.has(tableName)
      && caseRlsActivationExpected(inventory)
    )
    || (
      tableName === "DirectUpload"
      && directUploadRlsActivationExpected(inventory)
    )
    || (
      tableName === STRIPE_WEBHOOK_EVENT_TABLE
      && stripeWebhookEventRlsActivationExpected(inventory)
    )
    || (
      tableName === CLERK_WEBHOOK_EVENT_TABLE
      && clerkWebhookEventRlsActivationExpected(inventory)
    )
    || (
      tableName === ACCOUNT_DELETION_SIDE_EFFECT_TABLE
      && accountDeletionSideEffectRlsActivationExpected(inventory)
    )
    || (
      tableName === CHECKOUT_STOCK_RESERVATION_TABLE
      && checkoutStockReservationRlsActivationExpected(inventory)
    )
    || (
      tableName === SELLER_PAYOUT_EVENT_TABLE
      && sellerPayoutEventRlsActivationExpected(inventory)
    )
    || (
      tableName === ORDER_PAYMENT_EVENT_TABLE
      && orderPaymentEventRlsActivationExpected(inventory)
    )
    || (
      tableName === CORE_ORDER_TABLE
      && coreOrderRlsActivationExpected(inventory)
    )
    || (
      tableName === ORDER_ITEM_TABLE
      && orderItemRlsActivationExpected(inventory)
    )
    || (
      tableName === ORDER_QUOTE_TABLE
      && orderQuoteRlsActivationExpected(inventory)
    )
    || (
      tableName === USER_EMAIL_ADDRESS_TABLE
      && userEmailAddressRlsActivationExpected(inventory)
    )
    || (
      tableName === USER_TABLE
      && userRlsActivationExpected(inventory)
    )
    || (
      tableName === SUPPORT_REQUEST_TABLE
      && supportRequestRlsActivationExpected(inventory)
    )
    || (
      tableName === FOLLOW_TABLE
      && followRlsActivationExpected(inventory)
    )
    || (
      tableName === MAKER_VERIFICATION_TABLE
      && makerVerificationRlsActivationExpected(inventory)
    )
    || (
      tableName === BLOCK_TABLE
      && blockRlsActivationExpected(inventory)
    )
    || (
      tableName === USER_REPORT_TABLE
      && userReportRlsActivationExpected(inventory)
    )
    || (
      tableName === SELLER_FAQ_TABLE
      && sellerFaqRlsActivationExpected(inventory)
    )
    || (
      LISTING_DOMAIN_TABLE_NAME_SET.has(tableName)
      && inventory?.listingDomainRlsActivationApplied === true
    )
    || (
      COMMISSION_DOMAIN_TABLE_NAME_SET.has(tableName)
      && inventory?.commissionDomainRlsActivationApplied === true
    )
    || (
      tableName === ADMIN_AUDIT_LOG_TABLE
      && adminAuditLogRlsActivationExpected(inventory)
    )
    || (
      tableName === SELLER_PROFILE_TABLE
      && sellerProfileRlsActivationExpected(inventory)
    )
  ) {
    return [];
  }
  if (
    (tableName === "Conversation" || tableName === "Message")
    && rlsPolicyTables.includes(tableName)
  ) {
    return CONVERSATION_MESSAGE_ACTIVATION_TABLE_PRIVILEGES;
  }
  if (tableName === "Notification" && rlsPolicyTables.includes("Notification")) {
    return NOTIFICATION_ACTIVATION_TABLE_PRIVILEGES;
  }
  if (tableName === "SavedSearch" && rlsPolicyTables.includes("SavedSearch")) {
    return SAVED_SEARCH_PHASE_A_TABLE_PRIVILEGES;
  }
  if (
    tableName === SAVED_BLOG_POST_TABLE
    && (
      inventory?.savedBlogPostOwnerPrivilegesProvisioned === true
      || rlsPolicyTables.includes(SAVED_BLOG_POST_TABLE)
    )
  ) {
    return SAVED_BLOG_POST_OWNER_TABLE_PRIVILEGES;
  }
  if (
    (tableName === "Cart" || tableName === "CartItem")
    && rlsPolicyTables.includes(tableName)
  ) {
    return CART_CART_ITEM_OWNER_TABLE_PRIVILEGES;
  }
  if (
    tableName === STOCK_NOTIFICATION_TABLE
    && rlsPolicyTables.includes(STOCK_NOTIFICATION_TABLE)
  ) {
    return STOCK_NOTIFICATION_OWNER_TABLE_PRIVILEGES;
  }
  if (
    tableName === FAVORITE_TABLE
    && rlsPolicyTables.includes(FAVORITE_TABLE)
  ) {
    return FAVORITE_OWNER_TABLE_PRIVILEGES;
  }
  if (
    tableName === REVIEW_VOTE_TABLE
    && rlsPolicyTables.includes(REVIEW_VOTE_TABLE)
  ) {
    return REVIEW_VOTE_OWNER_TABLE_PRIVILEGES;
  }
  return REQUIRED_TABLE_PRIVILEGES;
}

export function requiredRuntimeColumnPrivileges(tableName, inventory) {
  const rlsPolicyTables = inventory.rlsPolicyTables ?? [];
  if (
    LISTING_DOMAIN_TABLE_NAME_SET.has(tableName)
    && inventory?.listingDomainRlsActivationApplied === true
  ) {
    return [...LISTING_DOMAIN_PUBLIC_COLUMN_PRIVILEGES[tableName]];
  }
  if (tableName === "Notification" && rlsPolicyTables.includes("Notification")) {
    return NOTIFICATION_ACTIVATION_COLUMN_PRIVILEGES;
  }
  if (tableName === "Cart" && rlsPolicyTables.includes("Cart")) {
    return CART_OWNER_COLUMN_PRIVILEGES;
  }
  if (tableName === "CartItem" && rlsPolicyTables.includes("CartItem")) {
    return CART_ITEM_OWNER_COLUMN_PRIVILEGES;
  }
  return [];
}

export function collectPolicylessServiceRlsIssues(rows, inventory) {
  const issues = [];
  const rowByTable = new Map(
    (Array.isArray(rows) ? rows : []).map((row) => [row.table_name, row]),
  );
  for (const tableName of policylessServiceRlsTableNames(inventory)) {
    if (!(inventory?.tables ?? []).includes(tableName)) continue;
    const row = rowByTable.get(tableName);
    const forceExpected = CASE_ACTIVATION_TABLE_NAME_SET.has(tableName)
      ? caseRlsForceExpected(inventory)
      : tableName === STRIPE_WEBHOOK_EVENT_TABLE
        ? stripeWebhookEventRlsForceExpected(inventory)
        : tableName === CLERK_WEBHOOK_EVENT_TABLE
          ? clerkWebhookEventRlsForceExpected(inventory)
        : tableName === CHECKOUT_STOCK_RESERVATION_TABLE
          ? checkoutStockReservationRlsForceExpected(inventory)
        : tableName === SELLER_PAYOUT_EVENT_TABLE
          ? sellerPayoutEventRlsForceExpected(inventory)
        : tableName === ORDER_PAYMENT_EVENT_TABLE
          ? orderPaymentEventRlsForceExpected(inventory)
        : tableName === CORE_ORDER_TABLE
          ? coreOrderRlsForceExpected(inventory)
        : tableName === ORDER_ITEM_TABLE
          ? orderItemRlsForceExpected(inventory)
        : tableName === ORDER_QUOTE_TABLE
          ? orderQuoteRlsForceExpected(inventory)
        : tableName === USER_EMAIL_ADDRESS_TABLE
          ? userEmailAddressRlsForceExpected(inventory)
        : tableName === USER_TABLE
          ? userRlsForceExpected(inventory)
        : tableName === SUPPORT_REQUEST_TABLE
          ? supportRequestRlsForceExpected(inventory)
        : tableName === FOLLOW_TABLE
          ? followRlsForceExpected(inventory)
        : tableName === MAKER_VERIFICATION_TABLE
          ? makerVerificationRlsForceExpected(inventory)
        : tableName === ADMIN_AUDIT_LOG_TABLE
          ? adminAuditLogRlsForceExpected(inventory)
        : tableName === BLOCK_TABLE
          ? blockRlsForceExpected(inventory)
        : tableName === USER_REPORT_TABLE
          ? userReportRlsForceExpected(inventory)
        : tableName === SELLER_FAQ_TABLE
          ? sellerFaqRlsForceExpected(inventory)
        : COMMISSION_DOMAIN_TABLE_NAME_SET.has(tableName)
          ? inventory?.commissionDomainRlsActivationApplied === true
        : tableName === "SellerProfilePrivate"
          ? inventory?.sellerProfilePrivateRlsForced === true
        : tableName === SELLER_PROFILE_TABLE
          ? sellerProfileRlsForceExpected(inventory)
        : true;
    if (!row) {
      issues.push(
        forceExpected
          ? `service-only table ${tableName} must have ENABLE and FORCE ROW LEVEL SECURITY with zero policies`
          : `service-only table ${tableName} must have ENABLE ROW LEVEL SECURITY, NO FORCE and zero policies`,
      );
      continue;
    }
    if (!row.rls_enabled) {
      issues.push(
        `service-only table ${tableName} must have ROW LEVEL SECURITY enabled`,
      );
    }
    if (Boolean(row.rls_forced) !== forceExpected) {
      issues.push(
        forceExpected
          ? `service-only table ${tableName} must have FORCE ROW LEVEL SECURITY enabled`
          : `service-only table ${tableName} must keep FORCE ROW LEVEL SECURITY disabled for this release`,
      );
    }
    if (Number(row.policy_count) !== 0) {
      issues.push(
        `service-only table ${tableName} must retain zero policies`,
      );
    }
  }
  return issues;
}

function missingItems(expected, actual) {
  const actualSet = new Set(actual);
  return expected.filter((item) => !actualSet.has(item));
}

function collectMissingPrivileges(rows, nameField, privileges) {
  const issues = [];
  for (const row of rows) {
    for (const privilege of privileges) {
      const field = `${privilege.toLowerCase()}_priv`;
      if (!row[field]) {
        issues.push(`${row[nameField]} lacks ${privilege}`);
      }
    }
  }
  return issues;
}

function normalizedPrivilegeArray(value) {
  if (!Array.isArray(value)) return [];
  return sortedUnique(value.map((privilege) => String(privilege).toUpperCase()));
}

function sha256(value) {
  if (typeof value !== "string") return null;
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function collectSavedSearchOwnerRpcIssues(rows, runtimeRole, migrationRole) {
  const issues = [];
  const rpcRows = Array.isArray(rows) ? rows : [];

  for (const [functionName, expected] of Object.entries(SAVED_SEARCH_OWNER_RPC_FUNCTIONS)) {
    const namedRows = rpcRows.filter((row) => row.function_name === functionName);
    const exactRow = namedRows.find(
      (row) => row.identity_arguments === expected.identityArguments,
    );
    const label = `${functionName}(${expected.identityArguments})`;

    if (!exactRow) {
      issues.push(`missing expected SavedSearch owner RPC ${label}`);
    }
    for (const row of namedRows) {
      if (row.identity_arguments !== expected.identityArguments) {
        issues.push(
          `SavedSearch owner RPC ${functionName} has unexpected overload (${row.identity_arguments ?? "unknown"})`,
        );
      }
    }
    if (!exactRow) continue;

    if (exactRow.owner_name !== migrationRole) {
      issues.push(`${label} owned by ${exactRow.owner_name ?? "unknown"}, expected ${migrationRole}`);
    }
    if (exactRow.owner_name === runtimeRole) {
      issues.push(`runtime role owns SavedSearch owner RPC ${label}`);
    }
    if (exactRow.security_definer) {
      issues.push(`${label} must be SECURITY INVOKER`);
    }
    if (exactRow.leakproof) {
      issues.push(`${label} must not be LEAKPROOF`);
    }
    if (exactRow.volatility !== "v") {
      issues.push(`${label} must be VOLATILE`);
    }
    if (exactRow.parallel_safety !== "u") {
      issues.push(`${label} must be PARALLEL UNSAFE`);
    }
    if (exactRow.function_kind !== "f") {
      issues.push(`${label} must be an ordinary function`);
    }
    if (exactRow.language_name !== "plpgsql") {
      issues.push(`${label} must use PL/pgSQL`);
    }
    if (!exactRow.return_contract_valid) {
      issues.push(`${label} has an unexpected return contract`);
    }
    if (typeof exactRow.function_source !== "string") {
      issues.push(`${label} function body source could not be read`);
    } else if (sha256(exactRow.function_source) !== expected.sourceSha256) {
      issues.push(`${label} body fingerprint changed`);
    }

    const functionConfig = Array.isArray(exactRow.function_config)
      ? [...exactRow.function_config].map(String).sort()
      : [];
    if (
      functionConfig.length !== 1 ||
      functionConfig[0] !== "search_path=pg_catalog"
    ) {
      issues.push(`${label} must set only search_path=pg_catalog`);
    }

    const runtimePrivileges = normalizedPrivilegeArray(exactRow.runtime_privileges);
    if (
      runtimePrivileges.length !== 1 ||
      runtimePrivileges[0] !== "EXECUTE"
    ) {
      issues.push(`${label} runtime role must have exactly direct EXECUTE`);
    }
    if (normalizedPrivilegeArray(exactRow.runtime_grant_option_privileges).length > 0) {
      issues.push(`${label} runtime EXECUTE must not be grantable`);
    }
    if (normalizedPrivilegeArray(exactRow.public_privileges).length > 0) {
      issues.push(`${label} must revoke all privileges from PUBLIC`);
    }
    if (normalizedPrivilegeArray(exactRow.public_grant_option_privileges).length > 0) {
      issues.push(`${label} PUBLIC privileges must not be grantable`);
    }
    if (normalizedPrivilegeArray(exactRow.other_role_privileges).length > 0) {
      issues.push(`${label} grants privileges to an unexpected role`);
    }
    if (normalizedPrivilegeArray(exactRow.other_role_grant_option_privileges).length > 0) {
      issues.push(`${label} grants grant-option privileges to an unexpected role`);
    }
  }

  return issues;
}

export async function readSavedSearchOwnerRpcState(client, runtimeRole) {
  const rpcNames = Object.keys(SAVED_SEARCH_OWNER_RPC_FUNCTIONS);
  const result = await client.query(
    `SELECT
        p.proname AS function_name,
        pg_get_function_identity_arguments(p.oid) AS identity_arguments,
        pg_get_userbyid(p.proowner) AS owner_name,
        p.prosecdef AS security_definer,
        p.proleakproof AS leakproof,
        p.provolatile AS volatility,
        p.proparallel AS parallel_safety,
        p.prokind AS function_kind,
        l.lanname AS language_name,
        p.proconfig AS function_config,
        p.prosrc AS function_source,
        CASE
          WHEN p.proname = 'grainline_saved_search_list'
            THEN p.proretset
              AND p.prorettype = 'public."SavedSearch"'::regtype
          WHEN p.proname = 'grainline_saved_search_delete_one'
            THEN NOT p.proretset
              AND p.prorettype = 'pg_catalog.int4'::regtype
          ELSE false
        END AS return_contract_valid,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
           WHERE acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
           ORDER BY 1
        ) AS runtime_privileges,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
           WHERE acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
             AND acl.is_grantable
           ORDER BY 1
        ) AS runtime_grant_option_privileges,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
           WHERE acl.grantee = 0
           ORDER BY 1
        ) AS public_privileges,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
           WHERE acl.grantee = 0
             AND acl.is_grantable
           ORDER BY 1
        ) AS public_grant_option_privileges,
        ARRAY(
          SELECT DISTINCT format('%s:%s', privilege_role.rolname, upper(acl.privilege_type))
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
            JOIN pg_roles privilege_role ON privilege_role.oid = acl.grantee
           WHERE acl.grantee <> p.proowner
             AND acl.grantee <> (SELECT oid FROM pg_roles WHERE rolname = $1)
           ORDER BY 1
        ) AS other_role_privileges,
        ARRAY(
          SELECT DISTINCT format('%s:%s', privilege_role.rolname, upper(acl.privilege_type))
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
            JOIN pg_roles privilege_role ON privilege_role.oid = acl.grantee
           WHERE acl.grantee <> p.proowner
             AND acl.grantee <> (SELECT oid FROM pg_roles WHERE rolname = $1)
             AND acl.is_grantable
           ORDER BY 1
        ) AS other_role_grant_option_privileges
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_language l ON l.oid = p.prolang
      WHERE n.nspname = 'public'
        AND p.proname = ANY($2::text[])
      ORDER BY p.proname, identity_arguments`,
    [runtimeRole, rpcNames],
  );
  return result.rows;
}

export function collectTablePrivilegeAllowlistIssues(
  row,
  label,
  {
    checkColumnPrivileges = true,
    requiredPrivileges = REQUIRED_TABLE_PRIVILEGES,
    requiredColumnPrivileges = [],
  } = {},
) {
  if (!Array.isArray(row?.runtime_privileges)) {
    return [`${label} exact runtime-role table privilege state could not be read`];
  }
  if (!Array.isArray(row?.runtime_grant_option_privileges)) {
    return [`${label} runtime-role table grant-option state could not be read`];
  }
  if (!Array.isArray(row?.public_privileges)) {
    return [`${label} exact PUBLIC table privilege state could not be read`];
  }
  if (!Array.isArray(row?.public_grant_option_privileges)) {
    return [`${label} PUBLIC table grant-option state could not be read`];
  }
  if (checkColumnPrivileges && !Array.isArray(row?.runtime_column_privileges)) {
    return [`${label} runtime-role column privilege state could not be read`];
  }
  if (checkColumnPrivileges && !Array.isArray(row?.runtime_column_grant_option_privileges)) {
    return [`${label} runtime-role column grant-option state could not be read`];
  }
  if (checkColumnPrivileges && !Array.isArray(row?.public_column_privileges)) {
    return [`${label} PUBLIC column privilege state could not be read`];
  }
  if (checkColumnPrivileges && !Array.isArray(row?.public_column_grant_option_privileges)) {
    return [`${label} PUBLIC column grant-option state could not be read`];
  }
  const allowed = new Set(requiredPrivileges);
  const allowedColumnPrivileges = new Set(requiredColumnPrivileges);
  const runtimePrivileges = normalizedPrivilegeArray(row.runtime_privileges);
  const missing = requiredPrivileges
    .filter((privilege) => !runtimePrivileges.includes(privilege));
  const unexpected = runtimePrivileges
    .filter((privilege) => !allowed.has(privilege));
  const runtimeGrantOptions = normalizedPrivilegeArray(row.runtime_grant_option_privileges);
  const publicPrivileges = normalizedPrivilegeArray(row.public_privileges);
  const publicGrantOptions = normalizedPrivilegeArray(row.public_grant_option_privileges);
  const runtimeColumnPrivileges = checkColumnPrivileges
    ? sortedUnique(row.runtime_column_privileges.map(String))
    : [];
  const runtimeColumnGrantOptions = checkColumnPrivileges
    ? sortedUnique(row.runtime_column_grant_option_privileges.map(String))
    : [];
  const publicColumnPrivileges = checkColumnPrivileges
    ? sortedUnique(row.public_column_privileges.map(String))
    : [];
  const publicColumnGrantOptions = checkColumnPrivileges
    ? sortedUnique(row.public_column_grant_option_privileges.map(String))
    : [];
  const missingColumnPrivileges = checkColumnPrivileges
    ? requiredColumnPrivileges.filter((privilege) => !runtimeColumnPrivileges.includes(privilege))
    : [];
  const unexpectedColumnPrivileges = checkColumnPrivileges
    ? runtimeColumnPrivileges.filter((privilege) => !allowedColumnPrivileges.has(privilege))
    : [];
  const issues = [];
  if (missing.length > 0) {
    issues.push(`${label} runtime role is missing direct table privileges: ${missing.join(", ")}`);
  }
  if (unexpected.length > 0) {
    issues.push(`${label} runtime role has unexpected table privileges: ${unexpected.join(", ")}`);
  }
  if (runtimeGrantOptions.length > 0) {
    issues.push(`${label} runtime role has grant options: ${runtimeGrantOptions.join(", ")}`);
  }
  if (publicPrivileges.length > 0) {
    issues.push(`${label} grants table privileges to PUBLIC: ${publicPrivileges.join(", ")}`);
  }
  if (publicGrantOptions.length > 0) {
    issues.push(`${label} grants table privileges with grant option to PUBLIC: ${publicGrantOptions.join(", ")}`);
  }
  if (missingColumnPrivileges.length > 0) {
    issues.push(`${label} runtime role is missing column privileges: ${missingColumnPrivileges.join(", ")}`);
  }
  if (unexpectedColumnPrivileges.length > 0) {
    issues.push(`${label} runtime role has unexpected column privileges: ${unexpectedColumnPrivileges.join(", ")}`);
  }
  if (runtimeColumnGrantOptions.length > 0) {
    issues.push(`${label} runtime role has column grant options: ${runtimeColumnGrantOptions.join(", ")}`);
  }
  if (publicColumnPrivileges.length > 0) {
    issues.push(`${label} PUBLIC has column privileges: ${publicColumnPrivileges.join(", ")}`);
  }
  if (publicColumnGrantOptions.length > 0) {
    issues.push(`${label} PUBLIC has column grant options: ${publicColumnGrantOptions.join(", ")}`);
  }
  return issues;
}

export async function auditLiveDatabase({
  client,
  runtimeRole,
  migrationRole,
  inventory,
  staffReadStage = null,
  temporarilyAbsentTables = [],
  temporarilyReappliedFunctions = [],
}) {
  const issues = [];
  const expectedRlsPolicyTables = new Set(inventory.rlsPolicyTables ?? []);
  const expectedRlsForceTables = new Set(inventory.rlsForceTables ?? []);

  const reservationSourceCutover =
    await readCheckoutStockReservationSourceCutoverState(client);
  issues.push(...reservationSourceCutover.issues);
  const sellerEmailProjectionRetirement =
    await readOrderSellerEmailProjectionRetirementState(client);
  issues.push(...sellerEmailProjectionRetirement.issues);
  const orderItemQuoteRuntimeLock =
    await readOrderItemQuoteRuntimeLockState(client);
  issues.push(...orderItemQuoteRuntimeLock.issues);
  const serviceReferenceLeastPrivilege =
    await readServiceReferenceLeastPrivilegeState(client);
  issues.push(...serviceReferenceLeastPrivilege.issues);
  const emailServicePreparation =
    await readEmailServicePreparationState(client);
  issues.push(...emailServicePreparation.issues);
  const emailServiceLeastPrivilegeActivation =
    await readEmailServiceLeastPrivilegeActivationState(client);
  issues.push(...emailServiceLeastPrivilegeActivation.issues);
  const clerkWebhookEventActivation =
    await readClerkWebhookEventActivationState(client);
  issues.push(...clerkWebhookEventActivation.issues);
  const clerkWebhookEventForce =
    await readClerkWebhookEventForceState(client);
  issues.push(...clerkWebhookEventForce.issues);
  const followRlsActivation =
    await readFollowRlsActivationState(client);
  issues.push(...followRlsActivation.issues);
  const blockPreparation = await readBlockPreparationState(client);
  issues.push(...blockPreparation.issues);
  const blockRlsActivation = await readBlockRlsActivationState(client);
  issues.push(...blockRlsActivation.issues);
  const userReportRlsActivation =
    await readUserReportRlsActivationState(client);
  issues.push(...userReportRlsActivation.issues);
  const sellerFaqRlsActivation =
    await readSellerFaqRlsActivationState(client);
  issues.push(...sellerFaqRlsActivation.issues);
  const listingDomainPreparation =
    await readListingDomainPreparationState(client);
  issues.push(...listingDomainPreparation.issues);
  const listingDomainStaffReviewPredecessor =
    await readListingDomainStaffReviewPredecessorState(client);
  issues.push(...listingDomainStaffReviewPredecessor.issues);
  const listingDomainFeaturedTogglePredecessor =
    await readListingDomainFeaturedTogglePredecessorState(client);
  issues.push(...listingDomainFeaturedTogglePredecessor.issues);
  const listingDomainMessageListPredecessor =
    await readListingDomainMessageListPredecessorState(client);
  issues.push(...listingDomainMessageListPredecessor.issues);
  issues.push(...collectListingDomainMigrationOrderIssues({
    preparationApplied: listingDomainPreparation.applied,
    staffReviewPredecessorApplied:
      listingDomainStaffReviewPredecessor.applied,
    messageListPredecessorApplied:
      listingDomainMessageListPredecessor.applied,
  }));
  const listingDomainRlsActivation =
    await readListingDomainRlsActivationState(client);
  issues.push(...listingDomainRlsActivation.issues);
  const commissionDomainRlsActivation =
    await readCommissionDomainRlsActivationState(client);
  issues.push(...commissionDomainRlsActivation.issues);
  const commissionDomainPreparation =
    await readCommissionDomainPreparationState(client);
  issues.push(...commissionDomainPreparation.issues);
  const adminAuditLogPreparation =
    await readAdminAuditLogPreparationState(client);
  issues.push(...adminAuditLogPreparation.issues);
  const adminAuditLogRlsActivation =
    await readAdminAuditLogRlsActivationState(client);
  issues.push(...adminAuditLogRlsActivation.issues);
  issues.push(...collectAdminAuditLogMigrationOrderIssues({
    preparationApplied: adminAuditLogPreparation.applied,
    activationApplied: adminAuditLogRlsActivation.applied,
  }));
  issues.push(...collectClerkWebhookEventMigrationOrderIssues({
    activationApplied: clerkWebhookEventActivation.applied,
    forceApplied: clerkWebhookEventForce.applied,
  }));
  const accountDeletionClaimFencePreparation =
    await readAccountDeletionClaimFencePreparationState(client);
  issues.push(...accountDeletionClaimFencePreparation.issues);
  const accountDeletionMediaKeyPreparation =
    await readAccountDeletionMediaKeyPreparationState(client);
  issues.push(...accountDeletionMediaKeyPreparation.issues);
  const accountDeletionSideEffectActivation =
    await readAccountDeletionSideEffectActivationState(client);
  issues.push(...accountDeletionSideEffectActivation.issues);
  const accountDeletionSideEffectForce =
    await readAccountDeletionSideEffectForceState(client);
  issues.push(...accountDeletionSideEffectForce.issues);
  const sellerProfileDeauthorizeCompat =
    await readSellerProfileDeauthorizeCompatState(client);
  issues.push(...sellerProfileDeauthorizeCompat.issues);
  const sellerProfileReconciliationCompat =
    await readSellerProfileReconciliationCompatState(client);
  issues.push(...sellerProfileReconciliationCompat.issues);
  const sellerProfilePrivatePreparation =
    await readSellerProfilePrivatePreparationState(client);
  issues.push(...sellerProfilePrivatePreparation.issues);
  const sellerProfilePrivatePredecessorRetirement =
    await readSellerProfilePrivatePredecessorRetirementState(client);
  issues.push(...sellerProfilePrivatePredecessorRetirement.issues);
  const sellerProfilePostRetirementRepair =
    await readSellerProfilePostRetirementRepairState(client);
  issues.push(...sellerProfilePostRetirementRepair.issues);
  const sellerProfilePrivateInvariants =
    await readSellerProfilePrivateInvariantsState(client);
  issues.push(...sellerProfilePrivateInvariants.issues);
  const sellerProfilePrivateEnable =
    await readSellerProfilePrivateEnableState(client);
  issues.push(...sellerProfilePrivateEnable.issues);
  const sellerProfilePrivateForce =
    await readSellerProfilePrivateForceState(client);
  issues.push(...sellerProfilePrivateForce.issues);
  const sellerProfilePublicPreparation =
    await readSellerProfilePublicPreparationState(client);
  issues.push(...sellerProfilePublicPreparation.issues);
  const sellerProfilePublicEnable =
    await readSellerProfilePublicEnableState(client);
  issues.push(...sellerProfilePublicEnable.issues);
  const sellerProfilePublicForce =
    await readSellerProfilePublicForceState(client);
  issues.push(...sellerProfilePublicForce.issues);
  const emailDeliveryLedgerPreparation =
    await readEmailDeliveryLedgerPreparationState(client);
  issues.push(...emailDeliveryLedgerPreparation.issues);
  const emailProviderDeletionFence =
    await readEmailProviderDeletionFenceState(client);
  issues.push(...emailProviderDeletionFence.issues);
  const emailProviderEligibilityFence =
    await readEmailProviderEligibilityFenceState(client);
  issues.push(...emailProviderEligibilityFence.issues);
  const directMessageEmailOutbox =
    await readDirectMessageEmailOutboxState(client);
  issues.push(...directMessageEmailOutbox.issues);
  const privateMessageAttachments =
    await readPrivateMessageAttachmentsState(client);
  issues.push(...privateMessageAttachments.issues);
  const messageEmailOutboxAuthorityApplied =
    messageEmailOutboxAuthorityExpected({
      directMessageEmailOutboxApplied: directMessageEmailOutbox.applied,
      privateMessageAttachmentsApplied: privateMessageAttachments.applied,
    });
  issues.push(...collectSellerProfilePrivateMigrationOrderIssues({
    preparationApplied: sellerProfilePrivatePreparation.applied,
    retirementApplied: sellerProfilePrivatePredecessorRetirement.applied,
    postRetirementRepairApplied: sellerProfilePostRetirementRepair.applied,
    invariantsApplied: sellerProfilePrivateInvariants.applied,
    enableApplied: sellerProfilePrivateEnable.applied,
    forceApplied: sellerProfilePrivateForce.applied,
  }));
  issues.push(...collectSellerProfilePublicMigrationOrderIssues({
    preparationApplied: sellerProfilePublicPreparation.applied,
    privateForceApplied: sellerProfilePrivateForce.applied,
    enableApplied: sellerProfilePublicEnable.applied,
    forceApplied: sellerProfilePublicForce.applied,
  }));
  issues.push(...collectAccountDeletionMigrationOrderIssues({
    claimFenceApplied: accountDeletionClaimFencePreparation.applied,
    mediaKeyApplied: accountDeletionMediaKeyPreparation.applied,
    activationApplied: accountDeletionSideEffectActivation.applied,
    forceApplied: accountDeletionSideEffectForce.applied,
  }));
  issues.push(...collectEmailDeliveryMigrationOrderIssues({
    preparationApplied: emailDeliveryLedgerPreparation.applied,
    fenceApplied: emailProviderDeletionFence.applied,
    eligibilityFenceApplied: emailProviderEligibilityFence.applied,
  }));
  const liveEmailDeliveryAuthorityInventory = withAppliedEmailDeliveryAuthority(
    withAppliedSellerProfilePrivateInvariants(
      withAppliedSellerProfilePredecessorRetirement(
        withAppliedSellerProfileCallerAuthority(
          withAppliedAccountDeletionAuthority(inventory, {
            claimFenceApplied: accountDeletionClaimFencePreparation.applied,
            mediaKeyApplied: accountDeletionMediaKeyPreparation.applied,
          }),
          {
            deauthorizeCompatApplied: sellerProfileDeauthorizeCompat.applied,
            reconciliationCompatApplied: sellerProfileReconciliationCompat.applied,
          },
        ),
        {
          preparationApplied: sellerProfilePrivatePreparation.applied,
          retirementApplied: sellerProfilePrivatePredecessorRetirement.applied,
        },
      ),
      sellerProfilePrivateInvariants.applied,
    ),
    {
      preparationApplied: emailDeliveryLedgerPreparation.applied,
      fenceApplied: emailProviderDeletionFence.applied,
      eligibilityFenceApplied: emailProviderEligibilityFence.applied,
    },
  );
  const liveAuthorityInventory = {
    ...withAppliedDirectMessageEmailOutboxAuthority(
      withAppliedCommissionDomainPreparation(
        withAppliedListingDomainPreparation(
          withAppliedEmailServicePreparation(
            liveEmailDeliveryAuthorityInventory,
            emailServicePreparation.applied,
          ),
          {
            preparationApplied: listingDomainPreparation.applied,
            staffReviewPredecessorApplied:
              listingDomainStaffReviewPredecessor.applied,
            featuredTogglePredecessorApplied:
              listingDomainFeaturedTogglePredecessor.applied,
            messageListPredecessorApplied:
              listingDomainMessageListPredecessor.applied,
          },
        ),
        commissionDomainPreparation.applied,
      ),
      messageEmailOutboxAuthorityApplied,
    ),
    checkoutStockReservationSourceCutoverApplied:
      reservationSourceCutover.applied,
    orderSellerEmailProjectionRetirementApplied:
      sellerEmailProjectionRetirement.applied,
    orderItemQuoteRuntimeLockApplied: orderItemQuoteRuntimeLock.applied,
    serviceReferenceLeastPrivilegeApplied:
      serviceReferenceLeastPrivilege.applied,
    emailServiceLeastPrivilegeActivationApplied:
      emailServiceLeastPrivilegeActivation.applied,
    emailServicePredecessorHelperRequired:
      emailServiceLeastPrivilegeActivation.predecessorHelperRequired,
    clerkWebhookEventRlsActivationApplied:
      clerkWebhookEventActivation.applied,
    clerkWebhookEventRlsForceApplied:
      clerkWebhookEventForce.applied,
    accountDeletionSideEffectRlsActivationApplied:
      accountDeletionSideEffectActivation.applied,
    accountDeletionSideEffectRlsForceApplied:
      accountDeletionSideEffectForce.applied,
    sellerProfilePrivateRlsEnabled: sellerProfilePrivateEnable.applied,
    sellerProfilePrivateRlsForced: sellerProfilePrivateForce.applied,
    sellerProfileRlsActivationApplied: sellerProfilePublicEnable.applied,
    sellerProfileRlsForceApplied: sellerProfilePublicForce.applied,
    followRlsActivationApplied: followRlsActivation.applied,
    blockPreparationApplied: blockPreparation.applied,
    blockRlsActivationApplied: blockRlsActivation.applied,
    messageEmailOutboxApplied: messageEmailOutboxAuthorityApplied,
    userReportRlsActivationApplied: userReportRlsActivation.applied,
    sellerFaqRlsActivationApplied: sellerFaqRlsActivation.applied,
    listingDomainRlsActivationApplied: listingDomainRlsActivation.applied,
    commissionDomainRlsActivationApplied: commissionDomainRlsActivation.applied,
    commissionDomainPreparationApplied: commissionDomainPreparation.applied,
    adminAuditLogPreparationApplied: adminAuditLogPreparation.applied,
    adminAuditLogRlsActivationApplied: adminAuditLogRlsActivation.applied,
  };
  liveAuthorityInventory.functions = sortedUnique([
    ...liveAuthorityInventory.functions,
    ...temporarilyReappliedFunctions,
  ]);

  const roleResult = await client.query(
    `SELECT
        rolname,
        rolbypassrls,
        rolsuper,
        rolcreatedb,
        rolcreaterole,
        rolreplication,
        rolcanlogin,
        rolinherit
       FROM pg_roles
      WHERE rolname = $1`,
    [runtimeRole],
  );
  if (roleResult.rowCount === 0) {
    return [`runtime role ${runtimeRole} does not exist`];
  }
  const migrationRoleResult = await client.query(
    `SELECT rolname
       FROM pg_roles
      WHERE rolname = $1`,
    [migrationRole],
  );
  if (migrationRoleResult.rowCount === 0) {
    return [`migration role ${migrationRole} does not exist`];
  }
  if (runtimeRole === migrationRole) {
    issues.push(`runtime role ${runtimeRole} must differ from migration role ${migrationRole}`);
  }

  const connectionRoleResult = await client.query(
    `SELECT current_user AS current_user_name, session_user AS session_user_name`,
  );
  const connectionRole = connectionRoleResult.rows[0];
  if (
    connectionRole?.current_user_name !== migrationRole ||
    connectionRole?.session_user_name !== migrationRole
  ) {
    issues.push(
      `audit connection uses current_user ${connectionRole?.current_user_name ?? "unknown"} ` +
        `and session_user ${connectionRole?.session_user_name ?? "unknown"}, expected migration role ${migrationRole}`,
    );
  }

  const role = roleResult.rows[0];
  for (const attr of ["rolbypassrls", "rolsuper", "rolcreatedb", "rolcreaterole", "rolreplication"]) {
    if (role[attr]) issues.push(`runtime role ${runtimeRole} has ${attr}`);
  }
  if (!role.rolcanlogin) issues.push(`runtime role ${runtimeRole} must have LOGIN`);
  if (role.rolinherit) issues.push(`runtime role ${runtimeRole} must have NOINHERIT`);

  if (accountDeletionClaimFencePreparationExpected(liveAuthorityInventory)) {
    issues.push(
      ...collectAccountDeletionWorkerBoundaryIssues(
        await readAccountDeletionWorkerBoundaryState(client),
        liveAuthorityInventory,
      ),
    );
  }

  const membershipResult = await client.query(
    `WITH RECURSIVE memberships AS (
        SELECT parent.oid, parent.rolname
          FROM pg_auth_members m
          JOIN pg_roles child ON child.oid = m.member
          JOIN pg_roles parent ON parent.oid = m.roleid
         WHERE child.rolname = $1
        UNION
        SELECT parent.oid, parent.rolname
          FROM memberships current_membership
          JOIN pg_auth_members m ON m.member = current_membership.oid
          JOIN pg_roles parent ON parent.oid = m.roleid
      )
      SELECT DISTINCT rolname AS role_name
        FROM memberships
       ORDER BY rolname`,
    [runtimeRole],
  );
  for (const row of membershipResult.rows) {
    issues.push(`runtime role ${runtimeRole} is member of role ${row.role_name}`);
  }

  const databaseResult = await client.query(
    `SELECT has_database_privilege($1, current_database(), 'CREATE') AS create_priv`,
    [runtimeRole],
  );
  if (databaseResult.rows[0]?.create_priv) {
    issues.push(`runtime role ${runtimeRole} has CREATE on current database`);
  }

  const schemaResult = await client.query(
    `SELECT
        has_schema_privilege($1, 'public', 'USAGE') AS usage_priv,
        has_schema_privilege($1, 'public', 'CREATE') AS create_priv`,
    [runtimeRole],
  );
  if (!schemaResult.rows[0]?.usage_priv) issues.push(`runtime role ${runtimeRole} lacks USAGE on schema public`);
  if (schemaResult.rows[0]?.create_priv) issues.push(`runtime role ${runtimeRole} has CREATE on schema public`);

  const nonPublicSchemaResult = await client.query(
    `SELECT
        n.nspname AS schema_name,
        has_schema_privilege($1, n.oid, 'CREATE') AS create_priv
       FROM pg_namespace n
      WHERE n.nspname <> 'public'
        AND n.nspname <> 'information_schema'
        AND n.nspname !~ '^pg_'
      ORDER BY n.nspname`,
    [runtimeRole],
  );
  for (const row of nonPublicSchemaResult.rows) {
    if (row.create_priv) {
      issues.push(`runtime role ${runtimeRole} has CREATE on non-public schema ${row.schema_name}`);
    }
  }

  const temporarilyAbsentTableSet = new Set(temporarilyAbsentTables);
  const expectedTables = inventory.tables.filter(
    (tableName) => !temporarilyAbsentTableSet.has(tableName),
  );
  const tableResult = await client.query(
    `SELECT
        c.relname AS table_name,
        pg_get_userbyid(c.relowner) AS owner_name,
        has_table_privilege($1, c.oid, 'SELECT') AS select_priv,
        has_table_privilege($1, c.oid, 'INSERT') AS insert_priv,
        has_table_privilege($1, c.oid, 'UPDATE') AS update_priv,
        has_table_privilege($1, c.oid, 'DELETE') AS delete_priv,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS acl
           WHERE acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
           ORDER BY 1
        ) AS runtime_privileges,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS acl
           WHERE acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
             AND acl.is_grantable
           ORDER BY 1
        ) AS runtime_grant_option_privileges,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS acl
           WHERE acl.grantee = 0
           ORDER BY 1
        ) AS public_privileges,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS acl
           WHERE acl.grantee = 0
             AND acl.is_grantable
           ORDER BY 1
        ) AS public_grant_option_privileges,
        ARRAY(
          SELECT DISTINCT format('%I:%s', a.attname, upper(acl.privilege_type))
            FROM pg_attribute a
            CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
           WHERE a.attrelid = c.oid
             AND a.attnum > 0
             AND NOT a.attisdropped
             AND acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
           ORDER BY 1
        ) AS runtime_column_privileges,
        ARRAY(
          SELECT DISTINCT format('%I:%s', a.attname, upper(acl.privilege_type))
            FROM pg_attribute a
            CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
           WHERE a.attrelid = c.oid
             AND a.attnum > 0
             AND NOT a.attisdropped
             AND acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
             AND acl.is_grantable
           ORDER BY 1
        ) AS runtime_column_grant_option_privileges,
        ARRAY(
          SELECT DISTINCT format('%I:%s', a.attname, upper(acl.privilege_type))
            FROM pg_attribute a
            CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
           WHERE a.attrelid = c.oid
             AND a.attnum > 0
             AND NOT a.attisdropped
             AND acl.grantee = 0
           ORDER BY 1
        ) AS public_column_privileges,
        ARRAY(
          SELECT DISTINCT format('%I:%s', a.attname, upper(acl.privilege_type))
            FROM pg_attribute a
            CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
           WHERE a.attrelid = c.oid
             AND a.attnum > 0
             AND NOT a.attisdropped
             AND acl.grantee = 0
             AND acl.is_grantable
           ORDER BY 1
        ) AS public_column_grant_option_privileges
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p')
        AND c.relname = ANY($2::text[])
      ORDER BY c.relname`,
    [runtimeRole, expectedTables],
  );
  issues.push(
    ...missingItems(expectedTables, tableResult.rows.map((row) => row.table_name))
      .map((table) => `missing expected table ${table}`),
  );
  for (const row of tableResult.rows) {
    const requiredPrivileges = requiredRuntimeTablePrivileges(
      row.table_name,
      liveAuthorityInventory,
    );
    const requiredColumnPrivileges = requiredRuntimeColumnPrivileges(
      row.table_name,
      liveAuthorityInventory,
    );
    issues.push(...collectMissingPrivileges([row], "table_name", requiredPrivileges));
    issues.push(
      ...collectTablePrivilegeAllowlistIssues(row, `table ${row.table_name}`, {
        requiredPrivileges,
        requiredColumnPrivileges,
      }),
    );
    if (
      row.table_name === "SavedSearch"
      && expectedRlsPolicyTables.has("SavedSearch")
      && row.update_priv
    ) {
      issues.push("table SavedSearch must not grant effective UPDATE during phase A");
    }
    if (
      row.table_name === "Notification"
      && expectedRlsPolicyTables.has("Notification")
      && (row.insert_priv || row.update_priv || row.delete_priv)
    ) {
      issues.push(
        "table Notification must not grant effective table-level INSERT, UPDATE, or DELETE after activation",
      );
    }
    if (
      (row.table_name === "Conversation" || row.table_name === "Message")
      && expectedRlsPolicyTables.has(row.table_name)
      && (row.insert_priv || row.update_priv || row.delete_priv)
    ) {
      issues.push(
        `table ${row.table_name} must not grant effective INSERT, UPDATE, or DELETE after Conversation/Message activation`,
      );
    }
    if (row.owner_name === runtimeRole) issues.push(`runtime role owns table ${row.table_name}`);
    if (row.owner_name !== migrationRole) {
      issues.push(`table ${row.table_name} owned by ${row.owner_name}, expected ${migrationRole}`);
    }
  }

  const rlsPolicyResult = await client.query(
    `SELECT
        c.relname AS table_name,
        c.relrowsecurity AS rls_enabled,
        c.relforcerowsecurity AS rls_forced,
        COUNT(p.oid)::integer AS policy_count,
        string_agg(p.polname::text, ', ' ORDER BY p.polname::text) AS policy_names
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_policy p ON p.polrelid = c.oid
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p')
        AND c.relname = ANY($1::text[])
        AND (c.relrowsecurity OR c.relforcerowsecurity OR p.oid IS NOT NULL)
      GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
      ORDER BY c.relname`,
    [inventory.tables],
  );
  // Without these triggers a paid item can silently lose its packages,
  // or a deduction/retention change may never reach the correct box.
  if (inventory.tables.includes("OrderPackage")) {
    const triggers = await client.query(`
      SELECT t.tgname, c.relname, t.tgtype, ARRAY(
        SELECT a.attname::text FROM pg_catalog.pg_attribute a
        WHERE a.attrelid=c.oid AND a.attnum=ANY(t.tgattr)
        ORDER BY a.attname
      ) AS columns
      FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
      JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
      WHERE c.relnamespace='public'::regnamespace AND p.pronamespace=c.relnamespace
        AND p.proname=t.tgname AND p.prosecdef AND p.proowner=$1::regrole
        AND p.proconfig=ARRAY['search_path=pg_catalog']
        AND t.tgenabled='O' AND t.tgqual IS NULL AND t.tgnargs=0
        AND t.tgname IN ('grainline_package_seed','grainline_package_sync')
    `, [migrationRole]);
    for (const [name, table, type, columns] of [
      ["grainline_package_seed", "OrderItem", 5, []],
      ["grainline_package_sync", "Order", 17, ["labelClawbackReversalId", "labelStatus", "shippoRateObjectId"]],
    ]) {
      const matches = triggers.rows.filter(row => row.tgname === name);
      if (matches.length !== 1 || matches[0].relname !== table || matches[0].tgtype !== type
          || JSON.stringify(matches[0].columns) !== JSON.stringify(columns)) {
        issues.push(`OrderPackage trigger drift: ${name}`);
      }
    }
  }
  const policylessServiceRlsTables = new Set(
    policylessServiceRlsTableNames(liveAuthorityInventory),
  );
  for (const row of rlsPolicyResult.rows) {
    const hasPolicies = Number(row.policy_count) > 0;
    const policyList = typeof row.policy_names === "string" && row.policy_names.length > 0
      ? row.policy_names
      : "none";
    if (hasPolicies && !expectedRlsPolicyTables.has(row.table_name)) {
      issues.push(
        `table ${row.table_name} has live RLS policies (${policyList}) absent from the reviewed migration inventory`,
      );
    }
    if (hasPolicies && !row.rls_enabled) {
      issues.push(
        `table ${row.table_name} has RLS policies (${policyList}) but ROW LEVEL SECURITY is not enabled`,
      );
    }
    const policylessServiceTable = policylessServiceRlsTables.has(
      row.table_name,
    );
    if (row.rls_enabled && !hasPolicies && !policylessServiceTable) {
      issues.push(
        `table ${row.table_name} has ROW LEVEL SECURITY enabled but zero policies`,
      );
    }
    if (row.rls_forced && !hasPolicies && !policylessServiceTable) {
      issues.push(
        `table ${row.table_name} has FORCE ROW LEVEL SECURITY enabled but zero policies`,
      );
    }
    const forceExpected = expectedRlsForceTables.has(row.table_name);
    if (hasPolicies && Boolean(row.rls_forced) !== forceExpected) {
      issues.push(
        forceExpected
          ? `table ${row.table_name} has RLS policies (${policyList}) but FORCE ROW LEVEL SECURITY is not enabled`
          : `table ${row.table_name} has RLS policies (${policyList}) but FORCE ROW LEVEL SECURITY must remain disabled for this release`,
      );
    }
  }
  issues.push(
    ...collectPolicylessServiceRlsIssues(
      rlsPolicyResult.rows,
      liveAuthorityInventory,
    ),
  );

  if (expectedRlsPolicyTables.has("SavedSearch")) {
    issues.push(
      ...collectSavedSearchPolicyIssues(
        await readSavedSearchPolicyState(client),
        runtimeRole,
      ),
    );
  }

  if (expectedRlsPolicyTables.has("Notification")) {
    issues.push(
      ...collectNotificationPolicyIssues(
        await readNotificationPolicyState(client),
        runtimeRole,
        expectedRlsForceTables.has("Notification"),
      ),
    );
  }

  if (expectedRlsPolicyTables.has("Conversation")) {
    issues.push(
      ...collectConversationPolicyIssues(
        await readConversationPolicyState(client),
        runtimeRole,
        expectedRlsForceTables.has("Conversation"),
      ),
    );
  }

  if (expectedRlsPolicyTables.has("Message")) {
    issues.push(
      ...collectMessagePolicyIssues(
        await readMessagePolicyState(client),
        runtimeRole,
        expectedRlsForceTables.has("Message"),
      ),
    );
  }

  const untrackedTableResult = await client.query(
    `SELECT
        c.relname AS table_name,
        pg_get_userbyid(c.relowner) AS owner_name,
        has_table_privilege($1, c.oid, 'SELECT') AS select_priv,
        has_table_privilege($1, c.oid, 'INSERT') AS insert_priv,
        has_table_privilege($1, c.oid, 'UPDATE') AS update_priv,
        has_table_privilege($1, c.oid, 'DELETE') AS delete_priv,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS acl
           WHERE acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
           ORDER BY 1
        ) AS runtime_privileges,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS acl
           WHERE acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
             AND acl.is_grantable
           ORDER BY 1
        ) AS runtime_grant_option_privileges,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS acl
           WHERE acl.grantee = 0
           ORDER BY 1
        ) AS public_privileges,
        ARRAY(
          SELECT DISTINCT upper(acl.privilege_type)
            FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS acl
           WHERE acl.grantee = 0
             AND acl.is_grantable
           ORDER BY 1
        ) AS public_grant_option_privileges,
        ARRAY(
          SELECT DISTINCT format('%I:%s', a.attname, upper(acl.privilege_type))
            FROM pg_attribute a
            CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
           WHERE a.attrelid = c.oid
             AND a.attnum > 0
             AND NOT a.attisdropped
             AND acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
           ORDER BY 1
        ) AS runtime_column_privileges,
        ARRAY(
          SELECT DISTINCT format('%I:%s', a.attname, upper(acl.privilege_type))
            FROM pg_attribute a
            CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
           WHERE a.attrelid = c.oid
             AND a.attnum > 0
             AND NOT a.attisdropped
             AND acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
             AND acl.is_grantable
           ORDER BY 1
        ) AS runtime_column_grant_option_privileges,
        ARRAY(
          SELECT DISTINCT format('%I:%s', a.attname, upper(acl.privilege_type))
            FROM pg_attribute a
            CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
           WHERE a.attrelid = c.oid
             AND a.attnum > 0
             AND NOT a.attisdropped
             AND acl.grantee = 0
           ORDER BY 1
        ) AS public_column_privileges,
        ARRAY(
          SELECT DISTINCT format('%I:%s', a.attname, upper(acl.privilege_type))
            FROM pg_attribute a
            CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
           WHERE a.attrelid = c.oid
             AND a.attnum > 0
             AND NOT a.attisdropped
             AND acl.grantee = 0
             AND acl.is_grantable
           ORDER BY 1
        ) AS public_column_grant_option_privileges
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p')
        AND NOT (c.relname = ANY($2::text[]))
      ORDER BY c.relname`,
    [runtimeRole, inventory.tables],
  );
  for (const row of untrackedTableResult.rows) {
    const runtimeGranted = normalizedPrivilegeArray(row.runtime_privileges);
    if (runtimeGranted.length > 0) {
      issues.push(`runtime role has ${runtimeGranted.join("/")} on untracked public table ${row.table_name}`);
    }
    const publicGranted = normalizedPrivilegeArray(row.public_privileges);
    if (publicGranted.length > 0) {
      issues.push(`PUBLIC has ${publicGranted.join("/")} on untracked public table ${row.table_name}`);
    }
    const runtimeGrantOptions = normalizedPrivilegeArray(row.runtime_grant_option_privileges);
    if (runtimeGrantOptions.length > 0) {
      issues.push(`runtime role has grant options ${runtimeGrantOptions.join("/")} on untracked public table ${row.table_name}`);
    }
    const publicGrantOptions = normalizedPrivilegeArray(row.public_grant_option_privileges);
    if (publicGrantOptions.length > 0) {
      issues.push(`PUBLIC has grant options ${publicGrantOptions.join("/")} on untracked public table ${row.table_name}`);
    }
    const runtimeColumnPrivileges = sortedUnique((row.runtime_column_privileges ?? []).map(String));
    if (runtimeColumnPrivileges.length > 0) {
      issues.push(`runtime role has column privileges ${runtimeColumnPrivileges.join(", ")} on untracked public table ${row.table_name}`);
    }
    const publicColumnPrivileges = sortedUnique((row.public_column_privileges ?? []).map(String));
    if (publicColumnPrivileges.length > 0) {
      issues.push(`PUBLIC has column privileges ${publicColumnPrivileges.join(", ")} on untracked public table ${row.table_name}`);
    }
    const runtimeColumnGrantOptions = sortedUnique((row.runtime_column_grant_option_privileges ?? []).map(String));
    if (runtimeColumnGrantOptions.length > 0) {
      issues.push(`runtime role has column grant options ${runtimeColumnGrantOptions.join(", ")} on untracked public table ${row.table_name}`);
    }
    const publicColumnGrantOptions = sortedUnique((row.public_column_grant_option_privileges ?? []).map(String));
    if (publicColumnGrantOptions.length > 0) {
      issues.push(`PUBLIC has column grant options ${publicColumnGrantOptions.join(", ")} on untracked public table ${row.table_name}`);
    }
    if (row.owner_name === runtimeRole) issues.push(`runtime role owns untracked public table ${row.table_name}`);
  }

  const sequenceResult = await client.query(
    `SELECT
        c.relname AS sequence_name,
        pg_get_userbyid(c.relowner) AS owner_name,
        has_sequence_privilege($1, c.oid, 'USAGE') AS usage_priv,
        has_sequence_privilege($1, c.oid, 'SELECT') AS select_priv
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'S'
      ORDER BY c.relname`,
    [runtimeRole],
  );
  if (inventory.sequenceSqlReferences.length === 0 && sequenceResult.rows.length > 0) {
    issues.push(`live DB has public sequences not represented in source inventory: ${sequenceResult.rows.map((row) => row.sequence_name).join(", ")}`);
  }
  issues.push(...collectMissingPrivileges(sequenceResult.rows, "sequence_name", REQUIRED_SEQUENCE_PRIVILEGES));
  for (const row of sequenceResult.rows) {
    if (row.owner_name === runtimeRole) issues.push(`runtime role owns sequence ${row.sequence_name}`);
    if (row.owner_name !== migrationRole) {
      issues.push(`sequence ${row.sequence_name} owned by ${row.owner_name}, expected ${migrationRole}`);
    }
  }

  const functionResult = await client.query(
    `SELECT
        p.proname AS function_name,
        pg_get_function_identity_arguments(p.oid) AS args,
        pg_catalog.oidvectortypes(p.proargtypes) AS argument_types,
        pg_get_userbyid(p.proowner) AS owner_name,
        has_function_privilege($1, p.oid, 'EXECUTE') AS execute_priv,
        p.prosecdef AS security_definer,
        p.proleakproof AS leakproof,
        p.provolatile AS volatility,
        p.proparallel AS parallel_safety,
        p.prokind AS function_kind,
        l.lanname AS language_name,
        p.proconfig AS function_config,
        EXISTS (
          SELECT 1
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
           WHERE acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
             AND acl.privilege_type = 'EXECUTE'
        ) AS runtime_direct_execute,
        EXISTS (
          SELECT 1
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
           WHERE acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
             AND acl.privilege_type = 'EXECUTE'
             AND acl.is_grantable
        ) AS runtime_execute_grantable,
        EXISTS (
          SELECT 1
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
           WHERE acl.grantee = 0
             AND acl.privilege_type = 'EXECUTE'
        ) AS public_execute,
        ARRAY(
          SELECT DISTINCT privilege_role.rolname
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
            JOIN pg_roles privilege_role ON privilege_role.oid = acl.grantee
           WHERE acl.grantee <> p.proowner
             AND acl.grantee <> (SELECT oid FROM pg_roles WHERE rolname = $1)
             AND acl.privilege_type = 'EXECUTE'
           ORDER BY 1
        ) AS other_role_execute
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_language l ON l.oid = p.prolang
      WHERE n.nspname = 'public'
        AND p.proname LIKE 'grainline\\_%' ESCAPE '\\'
      ORDER BY p.proname, args`,
    [runtimeRole],
  );
  const functionNames = sortedUnique(functionResult.rows.map((row) => row.function_name));
  const runtimePrivateFunctionNameSet = new Set(
    runtimePrivateFunctionNames(liveAuthorityInventory),
  );
  issues.push(...collectRuntimeFunctionGrantOptionIssues(functionResult.rows));
  issues.push(...collectPublicFunctionExecuteIssues(functionResult.rows));
  issues.push(
    ...missingItems(liveAuthorityInventory.functions, functionNames)
      .map((fn) => `missing expected function ${fn}`),
  );
  issues.push(
    ...functionNames.filter((fn) => !liveAuthorityInventory.functions.includes(fn))
      .map((fn) => `live DB has untracked grainline_* function ${fn}`),
  );
  for (const row of functionResult.rows) {
    const accountDeletionExecuteExpected =
      accountDeletionRuntimeExecuteExpected(row, liveAuthorityInventory);
    const emailServiceHelperExecuteExpected =
      row.function_name === "grainline_account_deletion_email_key_core"
      && String(row.args ?? "").replace(/\s+/gu, "") === "text"
        ? liveAuthorityInventory.emailServicePredecessorHelperRequired === true
        : null;
    const runtimeExecuteExpected = emailServiceHelperExecuteExpected
      ?? accountDeletionExecuteExpected
      ?? !runtimePrivateFunctionNameSet.has(row.function_name);
    if (runtimeExecuteExpected && !row.execute_priv) {
      issues.push(`${row.function_name}(${row.args}) lacks EXECUTE`);
    }
    if (!runtimeExecuteExpected && row.execute_priv) {
      issues.push(`${row.function_name}(${row.args}) must remain runtime-ungranted`);
    }
    if (row.owner_name === runtimeRole) issues.push(`runtime role owns function ${row.function_name}(${row.args})`);
    if (row.owner_name !== migrationRole) {
      issues.push(`function ${row.function_name}(${row.args}) owned by ${row.owner_name}, expected ${migrationRole}`);
    }
  }

  const staffReadAuthorityExpected = (liveAuthorityInventory.functions ?? []).some(
    (name) => [
      ...STAFF_READ_FUNCTION_IDENTITIES,
      ...MIGRATION_STAFF_READ_FUNCTION_IDENTITIES,
    ].some(
      (identity) => identity.startsWith(`${name}(`),
    ),
  );
  if (staffReadAuthorityExpected) {
    const staffReadState = await readRestrictedRoleEffectiveFunctionState(
      client,
      ["grainline_staff_read_runtime"],
    );
    const expectedStaffReadFunctions = staffReadFunctionIdentitiesForInventory(
      liveAuthorityInventory,
      staffReadState[0]?.role_marker,
      staffReadStage,
    );
    issues.push(...collectStaffReadRoleMarkerIssues(staffReadState));
    issues.push(
      ...collectRestrictedRoleEffectiveFunctionIssues(
        staffReadState,
        {
          grainline_staff_read_runtime: expectedStaffReadFunctions,
        },
      ),
    );
  }

  const savedSearchOwnerRpcNames = Object.keys(SAVED_SEARCH_OWNER_RPC_FUNCTIONS);
  if (savedSearchOwnerRpcNames.every((name) => inventory.functions.includes(name))) {
    issues.push(
      ...collectSavedSearchOwnerRpcIssues(
        await readSavedSearchOwnerRpcState(client, runtimeRole),
        runtimeRole,
        migrationRole,
      ),
    );
  }

  if (expectedRlsPolicyTables.has("Notification")) {
    const notificationFunctionNames = new Set([
      ...NOTIFICATION_RECIPIENT_RPC_FUNCTIONS,
      ...NOTIFICATION_SERVICE_RPC_FUNCTIONS,
    ]);
    issues.push(
      ...collectNotificationFunctionIssues(
        functionResult.rows.filter((row) => notificationFunctionNames.has(row.function_name)),
        runtimeRole,
        migrationRole,
      ),
    );
  }

  const conversationMessageFunctionNames = new Set(
    conversationMessageAuthorityFunctionsForState({
      blockPreparationApplied: blockPreparation.applied,
      blockActivationApplied: blockRlsActivation.applied,
      messageEmailOutboxApplied:
        liveAuthorityInventory.messageEmailOutboxApplied,
    }).map((entry) => entry.name),
  );
  if (
    [...conversationMessageFunctionNames].every(
      (name) => liveAuthorityInventory.functions.includes(name),
    )
  ) {
    issues.push(
      ...collectConversationMessageFunctionIssues(
        functionResult.rows.filter(
          (row) => conversationMessageFunctionNames.has(row.function_name),
        ),
        runtimeRole,
        migrationRole,
        liveAuthorityInventory,
      ),
    );
  }

  const requiredExtensions = inventory.extensions ?? [];
  if (requiredExtensions.length > 0) {
    const extensionResult = await client.query(
      `SELECT
          extname AS extension_name,
          pg_get_userbyid(extowner) AS owner_name
         FROM pg_extension
        WHERE extname = ANY($1::text[])
        ORDER BY extname`,
      [requiredExtensions],
    );
    const liveExtensions = sortedUnique(extensionResult.rows.map((row) => row.extension_name));
    issues.push(
      ...missingItems(requiredExtensions, liveExtensions).map((extension) => `missing expected extension ${extension}`),
    );
    for (const row of extensionResult.rows) {
      if (row.owner_name === runtimeRole) issues.push(`runtime role owns extension ${row.extension_name}`);
      if (row.owner_name !== migrationRole) {
        issues.push(`extension ${row.extension_name} owned by ${row.owner_name}, expected ${migrationRole}`);
      }
    }

    const extensionFunctionResult = await client.query(
      `SELECT
          e.extname AS extension_name,
          format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS function_signature,
          pg_get_userbyid(p.proowner) AS owner_name,
          has_function_privilege($1, p.oid, 'EXECUTE') AS execute_priv,
          has_function_privilege($3, p.oid, 'EXECUTE WITH GRANT OPTION') AS migration_grant_option_priv
         FROM pg_extension e
         JOIN pg_depend d ON d.refclassid = 'pg_extension'::regclass
                           AND d.refobjid = e.oid
                           AND d.classid = 'pg_proc'::regclass
                           AND d.deptype = 'e'
         JOIN pg_proc p ON p.oid = d.objid
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE e.extname = ANY($2::text[])
        ORDER BY e.extname, function_signature`,
      [runtimeRole, requiredExtensions, migrationRole],
    );
    for (const row of extensionFunctionResult.rows) {
      if (!row.execute_priv) {
        if (row.migration_grant_option_priv) {
          issues.push(`extension ${row.extension_name} function ${row.function_signature} lacks EXECUTE`);
        } else {
          issues.push(
            `extension ${row.extension_name} function ${row.function_signature} lacks EXECUTE and ` +
              `is not grantable by migration role ${migrationRole} (owner ${row.owner_name})`,
          );
        }
      }
    }

    const runtimeFunctionTargets = requiredExtensions.flatMap((extension) =>
      (REQUIRED_EXTENSION_RUNTIME_FUNCTIONS[extension] ?? [])
        .map((signature) => ({ extension, signature })),
    );
    if (runtimeFunctionTargets.length > 0) {
      const runtimeFunctionResult = await client.query(
        `SELECT
            target.extension_name,
            target.signature AS function_signature,
            target.function_oid IS NOT NULL AS exists_priv,
            CASE
              WHEN target.function_oid IS NULL THEN false
              ELSE has_function_privilege($1, target.function_oid, 'EXECUTE')
            END AS execute_priv,
            CASE
              WHEN target.function_oid IS NULL THEN true
              ELSE has_function_privilege($4, target.function_oid, 'EXECUTE WITH GRANT OPTION')
            END AS migration_grant_option_priv,
            pg_get_userbyid(p.proowner) AS owner_name
           FROM (
             SELECT extension_name, signature, to_regprocedure(signature) AS function_oid
               FROM unnest($2::text[], $3::text[]) AS target(extension_name, signature)
           ) target
           LEFT JOIN pg_proc p ON p.oid = target.function_oid
          ORDER BY target.extension_name, target.signature`,
        [
          runtimeRole,
          runtimeFunctionTargets.map((target) => target.extension),
          runtimeFunctionTargets.map((target) => target.signature),
          migrationRole,
        ],
      );
      for (const row of runtimeFunctionResult.rows) {
        if (!row.exists_priv) {
          issues.push(`missing required extension ${row.extension_name} runtime function ${row.function_signature}`);
        } else if (!row.execute_priv) {
          if (row.migration_grant_option_priv) {
            issues.push(`extension ${row.extension_name} runtime function ${row.function_signature} lacks EXECUTE`);
          } else {
            issues.push(
              `extension ${row.extension_name} runtime function ${row.function_signature} lacks EXECUTE and ` +
                `is not grantable by migration role ${migrationRole} (owner ${row.owner_name})`,
            );
          }
        }
      }
    }

    const runtimeOperatorTargets = requiredExtensions.flatMap((extension) =>
      (REQUIRED_EXTENSION_RUNTIME_OPERATORS[extension] ?? [])
        .map((operator) => ({ extension, ...operator })),
    );
    if (runtimeOperatorTargets.length > 0) {
      const runtimeOperatorResult = await client.query(
        `SELECT
            target.extension_name,
            format('%I.%s(%s, %s)', target.operator_schema, target.operator_name, target.left_type, target.right_type)
              AS operator_signature,
            o.oid IS NOT NULL AS exists_priv,
            CASE
              WHEN o.oid IS NULL THEN false
              ELSE has_function_privilege($1, o.oprcode, 'EXECUTE')
            END AS execute_priv,
            CASE
              WHEN o.oid IS NULL THEN NULL
              ELSE format('%I.%I(%s)', pn.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
            END AS function_signature,
            CASE
              WHEN o.oid IS NULL THEN true
              ELSE has_function_privilege($7, o.oprcode, 'EXECUTE WITH GRANT OPTION')
            END AS migration_grant_option_priv,
            pg_get_userbyid(p.proowner) AS function_owner_name
           FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
             AS target(extension_name, operator_schema, operator_name, left_type, right_type)
           LEFT JOIN pg_namespace n ON n.nspname = target.operator_schema
           LEFT JOIN pg_type lt ON lt.oid = to_regtype(target.left_type)
           LEFT JOIN pg_type rt ON rt.oid = to_regtype(target.right_type)
           LEFT JOIN pg_operator o ON o.oprnamespace = n.oid
                                  AND o.oprname = target.operator_name
                                  AND o.oprleft = lt.oid
                                  AND o.oprright = rt.oid
           LEFT JOIN pg_proc p ON p.oid = o.oprcode
           LEFT JOIN pg_namespace pn ON pn.oid = p.pronamespace
          ORDER BY target.extension_name, operator_signature`,
        [
          runtimeRole,
          runtimeOperatorTargets.map((target) => target.extension),
          runtimeOperatorTargets.map((target) => target.schema),
          runtimeOperatorTargets.map((target) => target.name),
          runtimeOperatorTargets.map((target) => target.leftType),
          runtimeOperatorTargets.map((target) => target.rightType),
          migrationRole,
        ],
      );
      for (const row of runtimeOperatorResult.rows) {
        if (!row.exists_priv) {
          issues.push(`missing required extension ${row.extension_name} runtime operator ${row.operator_signature}`);
        } else if (!row.execute_priv) {
          if (row.migration_grant_option_priv) {
            issues.push(
              `extension ${row.extension_name} runtime operator ${row.operator_signature} backing function ` +
                `${row.function_signature ?? "unknown"} lacks EXECUTE`,
            );
          } else {
            issues.push(
              `extension ${row.extension_name} runtime operator ${row.operator_signature} backing function ` +
                `${row.function_signature ?? "unknown"} lacks EXECUTE and is not grantable by migration role ` +
                `${migrationRole} (owner ${row.function_owner_name ?? "unknown"})`,
            );
          }
        }
      }
    }
  }

  const enumResult = await client.query(
    `SELECT
        t.typname AS type_name,
        pg_get_userbyid(t.typowner) AS owner_name,
        has_type_privilege($1, t.oid, 'USAGE') AS usage_priv
       FROM pg_type t
       JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public'
        AND t.typtype = 'e'
      ORDER BY t.typname`,
    [runtimeRole],
  );
  const enumNames = enumResult.rows.map((row) => row.type_name);
  issues.push(...missingItems(inventory.enums, enumNames).map((type) => `missing expected enum type ${type}`));
  issues.push(...enumNames.filter((type) => !inventory.enums.includes(type)).map((type) => `live DB has untracked enum type ${type}`));
  for (const row of enumResult.rows) {
    if (!row.usage_priv) issues.push(`${row.type_name} lacks USAGE`);
    if (row.owner_name === runtimeRole) issues.push(`runtime role owns enum type ${row.type_name}`);
    if (row.owner_name !== migrationRole) {
      issues.push(`enum type ${row.type_name} owned by ${row.owner_name}, expected ${migrationRole}`);
    }
  }

  const defaultRoleResult = await client.query(
    `SELECT oid, rolname
       FROM pg_roles
      WHERE rolname IN ($1, $2)`,
    [migrationRole, runtimeRole],
  );
  const expectedDefaultRoleRows = runtimeRole === migrationRole ? 1 : 2;
  if (defaultRoleResult.rows.length < expectedDefaultRoleRows) {
    issues.push(`migration role ${migrationRole} and runtime role ${runtimeRole} must both exist for default-privilege audit`);
    return issues;
  }

  const defaultPrivilegeResult = await client.query(
    `SELECT
        d.defaclobjtype,
        d.defaclnamespace,
        n.nspname AS schema_name,
        privilege.privilege_type,
        privilege.is_grantable,
        CASE
          WHEN privilege.grantee = 0 THEN 'PUBLIC'
          ELSE pg_get_userbyid(privilege.grantee)::text
        END AS grantee_name
       FROM pg_default_acl d
       LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
       CROSS JOIN LATERAL aclexplode(d.defaclacl) AS privilege
      WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = $1)
        AND privilege.grantee IN (
          0,
          (SELECT oid FROM pg_roles WHERE rolname = $2)
        )
        AND (d.defaclnamespace = 0 OR n.nspname = 'public')`,
    [migrationRole, runtimeRole],
  );
  const runtimeDefaultRows = defaultPrivilegeResult.rows
    .filter((row) => row.grantee_name === runtimeRole);
  const runtimePublicDefaultRows = runtimeDefaultRows
    .filter((row) => row.defaclnamespace !== 0 && row.schema_name === "public");
  const defaultGrants = new Set(
    runtimePublicDefaultRows.map((row) => `${row.defaclobjtype}:${row.privilege_type}`),
  );
  for (const [objectType, privileges] of defaultPrivilegeRequirements(inventory)) {
    for (const privilege of privileges) {
      if (!defaultGrants.has(`${objectType}:${privilege}`)) {
        issues.push(`default privileges for migration role ${migrationRole} do not grant ${privilege} on ${objectType} objects to ${runtimeRole}`);
      }
    }
  }
  const runtimeDefaultTableRows = runtimePublicDefaultRows
    .filter((row) => row.defaclobjtype === OBJECT_TYPE_TABLE);
  issues.push(
    ...collectTablePrivilegeAllowlistIssues(
      {
        runtime_privileges: runtimeDefaultTableRows.map((row) => row.privilege_type),
        runtime_grant_option_privileges: runtimeDefaultTableRows
          .filter((row) => row.is_grantable)
          .map((row) => row.privilege_type),
        public_privileges: defaultPrivilegeResult.rows
          .filter((row) => row.defaclobjtype === OBJECT_TYPE_TABLE && row.grantee_name === "PUBLIC")
          .map((row) => row.privilege_type),
        public_grant_option_privileges: defaultPrivilegeResult.rows
          .filter((row) => (
            row.defaclobjtype === OBJECT_TYPE_TABLE
            && row.grantee_name === "PUBLIC"
            && row.is_grantable
          ))
          .map((row) => row.privilege_type),
      },
      `default table privileges for migration role ${migrationRole} to ${runtimeRole}`,
      { checkColumnPrivileges: false },
    ),
  );
  for (const row of defaultPrivilegeResult.rows) {
    if (
      row.defaclobjtype === OBJECT_TYPE_TABLE
      && row.grantee_name === runtimeRole
      && row.defaclnamespace === 0
    ) {
      issues.push(
        `default table privileges for migration role ${migrationRole} to ${runtimeRole} must be scoped to schema public`,
      );
    }
    if (row.defaclobjtype === OBJECT_TYPE_TABLE && row.grantee_name === "PUBLIC") {
      issues.push(
        `default table privileges for migration role ${migrationRole} grant ${row.privilege_type} to PUBLIC`,
      );
    }
  }

  return issues;
}

async function main() {
  const runtimeRole = process.env.RUNTIME_DB_ROLE;
  const migrationRole = process.env.MIGRATION_DB_ROLE;
  const argv = process.argv.slice(2);
  const requireDirectUrl = argv.includes(REQUIRE_DIRECT_URL_FLAG);
  const allowLoopbackCi = argv.includes(ALLOW_LOOPBACK_CI_FLAG);
  let connectionString;
  let expectedDatabaseName;
  let staffReadStage;
  let temporarilyAbsentTables;
  let temporarilyReappliedFunctions;
  try {
    connectionString = resolveGrantAuditConnection(process.env, argv);
    staffReadStage = resolveStaffReadAuditStage(argv);
    temporarilyAbsentTables = resolveTemporarilyAbsentCiTables(process.env, {
      allowLoopbackCi,
    });
    temporarilyReappliedFunctions = resolveTemporarilyReappliedCiFunctions(
      process.env,
      { allowLoopbackCi },
    );
    expectedDatabaseName = parseGrantAuditDatabaseIdentity(
      connectionString,
      requireDirectUrl ? "DIRECT_URL" : "grant audit database URL",
      { allowLoopbackCi, requireReviewedParameters: requireDirectUrl },
    ).databaseName;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
    return;
  }

  if (!runtimeRole || !migrationRole) {
    console.error(
      "Usage: GRANT_AUDIT_DATABASE_URL=\"$DIRECT_URL\" RUNTIME_DB_ROLE=grainline_app_runtime MIGRATION_DB_ROLE=neondb_owner node scripts/audit-runtime-db-grants.mjs",
    );
    console.error("GRANT_AUDIT_DATABASE_URL may be omitted when DIRECT_URL is already exported.");
    process.exitCode = 2;
    return;
  }

  const inventory = deriveGrantInventory();
  const client = new Client({
    ...postgresChannelBindingClientOptions(new URL(connectionString)),
    connectionString,
    connectionTimeoutMillis: AUDIT_CONNECTION_TIMEOUT_MS,
    statement_timeout: AUDIT_STATEMENT_TIMEOUT_MS,
    query_timeout: AUDIT_QUERY_TIMEOUT_MS,
  });
  await client.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await assertGrantAuditConnectionMatches(
      client,
      expectedDatabaseName,
      migrationRole,
    );
    const issues = await auditLiveDatabase({
      client,
      runtimeRole,
      migrationRole,
      inventory,
      staffReadStage,
      temporarilyAbsentTables,
      temporarilyReappliedFunctions,
    });
    if (issues.length > 0) {
      await client.query("ROLLBACK");
      console.error(`Runtime DB grant audit failed for ${runtimeRole}.`);
      for (const issue of issues) console.error(`- ${issue}`);
      process.exitCode = 1;
      return;
    }
    const savedSearchCatalogState = await readSavedSearchCatalogState(client);
    await client.query("COMMIT");
    console.log(formatSavedSearchCatalogEvidence(savedSearchCatalogState));
    console.log(`Runtime DB grant audit passed for ${runtimeRole}: ${formatInventorySummary(inventory)}.`);
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original audit error; the connection will be closed below.
    }
    throw error;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
