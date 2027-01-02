import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { deriveGrantInventory } from "../scripts/audit-runtime-db-grants.mjs";
import { USER_AUTHORITY_GROUPS } from "../scripts/user-authority-catalog.mjs";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
const migrations = [
  "20261006010000_prepare_user_staff_ban_authorities",
  "20261006020000_prepare_user_account_deletion_authorities",
  "20261006030000_prepare_user_relationship_authorities",
  "20261007155000_correct_user_clerk_identity_placeholder",
  "20261007160000_converge_user_cross_domain_authorities",
];
const enableMigration = "20261008010000_enable_user_rls";
const forceMigration = "20261008020000_force_user_rls";
const heldMigrations = [...migrations, enableMigration, forceMigration];
const heldTests = [
  "db-grant-inventory.test.mjs",
  "user-staff-ban-authorities.test.mjs",
  "user-account-deletion-authorities.test.mjs",
  "user-relationship-authorities.test.mjs",
  "user-cross-domain-authority-convergence.test.mjs",
  "user-cross-domain-convergence-production-workflow.test.mjs",
  "email-normalization-followups.test.mjs",
  "user-rls-enable-postgres-proof.test.mjs",
  "user-rls-enable-production-inspect.test.mjs",
  "user-rls-enable-production-workflow.test.mjs",
  "user-rls-enable-release.test.mjs",
  "user-rls-force-postgres-proof.test.mjs",
  "user-rls-force-production-workflow.test.mjs",
  "user-rls-force-release.test.mjs",
  "user-authority-catalog.test.mjs",
  "user-accumulated-access-ci.test.mjs",
  "order-ban-review-authority.test.mjs",
  "order-staff-read-role-provision.test.mjs",
  "order-staff-read-role-catalog-postgres.test.mjs",
  "account-deletion-blocker-refund-state.test.mjs",
  "account-deletion-timeout-fix.test.mjs",
  "round9-account-deletion-pii-guardrails.test.mjs",
  "admin-moderation-screen-ui.test.mjs",
  "conversation-message-pre-rls-audit.test.mjs",
  "conversation-message-recipient-rls.test.mjs",
];
const packageOwnedTests = [
  "user-clerk-identity-authority-postgres.test.mjs",
  "user-email-address-history.test.mjs",
  "private-table-rls-activation-production.test.mjs",
];
const accountDeletionSuccessorTests = [
  "account-deletion-side-effect-ci.test.mjs",
  "account-deletion-side-effect-activation-postgres.test.mjs",
  "account-deletion-side-effect-database-contract.test.mjs",
  "account-deletion-side-effect-production-inspect.test.mjs",
  "account-deletion-side-effect-production-workflows.test.mjs",
  "account-deletion-side-effects.test.mjs",
];
const accountDeletionSuccessorMigrations = [
  "20261011170000_prepare_account_deletion_side_effect_claim_fence",
  "20261011173000_prepare_account_deletion_media_key_fence",
  "20261011180000_enable_account_deletion_side_effect_rls",
  "20261012120000_force_account_deletion_side_effect_rls",
];
const accountDeletionPostRetirementRepair =
  "20261015013000_repair_account_deletion_after_seller_profile_retirement";
const blockedCheckoutRefundWitness =
  "20261015030000_preserve_blocked_checkout_refund_witness";
const supportRequestPreparationMigration =
  "20261023010000_prepare_support_request_authorities";
const supportRequestEnableMigration =
  "20261023020000_enable_support_request_rls";
const supportRequestEmailReuseCorrectionMigration =
  "20261023050000_correct_support_request_email_reuse_privacy";
const supportRequestForceMigration =
  "20261023060000_force_support_request_rls";
const supportRequestCandidateMigrations = [
  supportRequestPreparationMigration,
  supportRequestEnableMigration,
  supportRequestEmailReuseCorrectionMigration,
  supportRequestForceMigration,
];
const supportRequestCandidateTests = [
  "private-table-enable-production.test.mjs",
  "private-table-force-production.test.mjs",
  "private-table-preparation-production.test.mjs",
  "support-request-email-reuse-privacy-production-workflow.test.mjs",
];
const ownerTableCandidateMigrations = [
  "20261023070000_activate_saved_blog_post_rls",
  "20261023080000_activate_cart_cart_item_rls",
  "20261027040000_activate_stock_notification_rls",
];
const ownerTableCandidateTests = [
  "owner-table-rls-activation-production.test.mjs",
  "seller-profile-owner-saved-blog-post-authority-postgres.test.mjs",
  "stock-notification-rls-activation-production.test.mjs",
];
const emailDeliveryLedgerCandidateMigration =
  "20261025010000_prepare_email_delivery_ledger";
const emailDeliveryLedgerCandidateTests = [
  "email-service-delivery-ledger-postgres-proof.test.mjs",
];
const emailProviderDeletionFenceMigration =
  "20261025020000_fence_email_provider_and_account_deletion";
const emailProviderEligibilityFenceMigration =
  "20261025030000_fence_email_provider_and_eligibility_changes";
const emailOutboxContractCorrectionMigration =
  "20261027020000_correct_email_outbox_contracts";
const emailEligibilityLockOrderCorrectionMigration =
  "20261027030000_correct_email_eligibility_lock_order";
const stockNotificationPreparationMigration =
  "20261026010000_prepare_stock_notification_authorities";
const blockPreparationMigration =
  "20261030010000_prepare_block_authorities";
const blockActivationMigration =
  "20261030040000_activate_block_rls";
const userReportPreparationMigration =
  "20261030020000_prepare_user_report_authorities";
const userReportActivationMigration =
  "20261030050000_activate_user_report_rls";
const sellerFaqPreparationMigration =
  "20261030030000_prepare_seller_faq_authorities";
const sellerFaqActivationMigration =
  "20261030060000_activate_seller_faq_rls";
const listingDomainPreparationMigration =
  "20261102050000_prepare_listing_domain_authorities";
const listingDomainActivationMigration =
  "20261102060000_activate_listing_domain_rls";
const listingDomainFeaturedEligibilityCorrectionMigration =
  "20261201010000_correct_seller_featured_listing_eligibility";
const directMessageEmailOutboxMigration =
  "20261201020000_enqueue_direct_message_email_outbox";
const orderSellerPayoutLedgerMigration =
  "20261202010000_prepare_order_seller_payout_ledger";
const userClerkLifecycleSyncMigration =
  "20261202020000_prepare_user_clerk_lifecycle_sync";
const sellerListPrivacyMigration =
  "20261222030000_prepare_seller_list_buyer_email_removal";
const commissionDomainPreparationMigration =
  "20261113010000_prepare_commission_domain_authorities";
const commissionDomainActivationMigration =
  "20261113020000_activate_commission_domain_rls";
const serviceReferenceLeastPrivilegeMigration =
  "20261101020000_narrow_service_reference_runtime_privileges";
const emailServiceLeastPrivilegeMigration =
  "20261101080000_prepare_email_service_least_privilege";
const emailServiceLeastPrivilegeActivationMigration =
  "20261101090000_activate_email_service_least_privilege";
const favoritePreparationMigration =
  "20261028010000_prepare_favorite_authorities";
const followPreparationMigration =
  "20261028020000_prepare_follow_authorities";
const reviewVotePreparationMigration =
  "20261028030000_prepare_review_vote_authorities";
const makerVerificationPreparationMigration =
  "20261028040000_prepare_maker_verification_authorities";
const makerVerificationActivationMigration =
  "20261028080000_activate_maker_verification_rls";
const favoriteActivationMigration =
  "20261028050000_activate_favorite_rls";
const followActivationMigration =
  "20261028060000_activate_follow_rls";
const reviewVoteActivationMigration =
  "20261028070000_activate_review_vote_rls";
const reviewVoteCandidateMigrations = [
  reviewVotePreparationMigration,
  reviewVoteActivationMigration,
];
const adminAuditLogCandidateMigrations = [
  "20261102010000_prepare_admin_audit_log_authorities",
  "20261102020000_activate_admin_audit_log_rls",
];
const sellerProfilePrivateBoundaryMigrations = [
  "20261013120000_prepare_seller_profile_private_boundary",
  "20261013130000_move_seller_supported_snapshot_sql_callers",
  "20261013140000_move_checkout_seller_private_sql_callers",
  "20261013150000_move_custom_order_seller_private_sql_callers",
  "20261013160000_move_case_guild_seller_private_sql_caller",
  "20261013170000_move_order_label_seller_private_sql_caller",
  "20261013180000_move_provider_identity_seller_private_sql_callers",
  "20261013190000_move_reconciliation_seller_private_sql_callers",
  "20261013200000_move_final_seller_private_sql_callers",
  "20261013210000_move_account_deletion_seller_private_sql_callers",
];
const admittedTests = [...heldTests, ...packageOwnedTests];
const staffScript = "scripts/provision-order-staff-read-role.sql";
const grantAuditScript = "scripts/audit-runtime-db-grants.mjs";
const runtimeProvisionScript = "scripts/provision-runtime-db-role.sql";
const historicalBase = "66746f47e87a73a6efce2ee6833542be5a86cc57";
const historicalStaffBlob = "46fd8e1bfa086cb097adf194eb193389122ee9d9";
const historicalStaffCatalogBlob = "6d0a46c02fa040e7651b675696cec67ad1b2fdd3";
const sellerProfilePredecessor = "0b10fab0e0072cb6dfba83119e3881c7cc0afa27";
const sellerProfilePredecessorStaffBlob = "abffb4dce9351bdd64e63b3d846e8abd27e98e9f";
const sellerProfilePredecessorGrantAuditBlob = "38bd25785a96b50b3148843608f1a927b7d867ac";
const sellerProfilePredecessorRuntimeProvisionBlob = "6824b5ecb9a7e9f4bc6e2d440d22f6b6a2a38e5a";

function step(name) {
  const start = workflow.indexOf(`      - name: ${name}\n`);
  assert.ok(start >= 0, name);
  const next = workflow.indexOf("\n      - ", start + 1);
  return workflow.slice(start, next < 0 ? undefined : next);
}

function bashBody(name) {
  return step(name).split("        run: |\n")[1].split("\n").map((line) => line.startsWith("          ") ? line.slice(10) : line).join("\n");
}

function accountDeletionSuccessorTestPath(file) {
  const livePath = path.join("tests", file);
  if (existsSync(livePath)) return livePath;
  const stagedPath = path.join(
    process.env.RUNNER_TEMP ?? "",
    "account-deletion-side-effect-claim-fence",
    file,
  );
  assert.ok(existsSync(stagedPath), `missing isolated AccountDeletionSideEffect test ${file}`);
  return stagedPath;
}

function accumulatedUserTestPath(file) {
  const livePath = path.join("tests", file);
  if (existsSync(livePath)) return livePath;
  const stagedPath = path.join(
    process.env.RUNNER_TEMP ?? "",
    "seller-profile-public-candidate",
    "tests",
    file,
  );
  assert.ok(
    existsSync(stagedPath),
    `missing isolated accumulated User test ${file}`,
  );
  return stagedPath;
}

function accountDeletionSuccessorMigrationPath(migration) {
  const livePath = path.join("prisma", "migrations", migration);
  if (existsSync(livePath)) return livePath;
  const stagedPath = path.join(
    process.env.RUNNER_TEMP ?? "",
    "account-deletion-side-effect-claim-fence",
    migration,
  );
  assert.ok(existsSync(stagedPath), `missing isolated AccountDeletionSideEffect migration ${migration}`);
  return stagedPath;
}

function accountDeletionPostRetirementRepairPath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    accountDeletionPostRetirementRepair,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = path.join(
    process.env.RUNNER_TEMP ?? "",
    "account-deletion-post-retirement-repair",
    accountDeletionPostRetirementRepair,
  );
  assert.ok(existsSync(stagedPath), "missing isolated account-deletion post-retirement repair");
  return stagedPath;
}

function blockedCheckoutRefundWitnessSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    blockedCheckoutRefundWitness,
  );
  if (existsSync(livePath)) return livePath;
  const isolatedMigrationPath =
    process.env.BLOCKED_CHECKOUT_REFUND_WITNESS_MIGRATION_PATH;
  assert.ok(
    isolatedMigrationPath && path.isAbsolute(isolatedMigrationPath),
    "missing absolute isolated blocked-checkout refund witness migration path",
  );
  assert.ok(
    existsSync(isolatedMigrationPath),
    "missing isolated blocked-checkout refund witness migration",
  );
  return path.dirname(isolatedMigrationPath);
}

function supportRequestCandidateMigrationPath(migration) {
  const livePath = path.join(
    "prisma",
    "migrations",
    migration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = path.join(
    process.env.RUNNER_TEMP ?? "",
    "support-request-candidate",
    "migrations",
    migration,
  );
  assert.ok(existsSync(stagedPath), `missing isolated SupportRequest migration ${migration}`);
  return stagedPath;
}

function supportRequestPreparationTestPath(file) {
  const livePath = path.join("tests", file);
  if (existsSync(livePath)) return livePath;
  const stagedPath = path.join(
    process.env.RUNNER_TEMP ?? "",
    "support-request-candidate",
    "tests",
    file,
  );
  assert.ok(existsSync(stagedPath), `missing isolated SupportRequest preparation test ${file}`);
  return stagedPath;
}

function ownerTableCandidateMigrationPath(migration) {
  const livePath = path.join("prisma", "migrations", migration);
  if (existsSync(livePath)) return livePath;
  const stagedPath = path.join(
    process.env.RUNNER_TEMP ?? "",
    "saved-blog-post-rls-candidate",
    "migrations",
    migration,
  );
  assert.ok(existsSync(stagedPath), `missing isolated owner-table migration ${migration}`);
  return stagedPath;
}

function ownerTableCandidateTestPath(file) {
  const livePath = path.join("tests", file);
  if (existsSync(livePath)) return livePath;
  const stagedPath = path.join(
    process.env.RUNNER_TEMP ?? "",
    "saved-blog-post-rls-candidate",
    "tests",
    file,
  );
  assert.ok(existsSync(stagedPath), `missing isolated owner-table test ${file}`);
  return stagedPath;
}

function emailDeliveryLedgerCandidateMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    emailDeliveryLedgerCandidateMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = path.join(
    process.env.RUNNER_TEMP ?? "",
    "email-delivery-ledger-candidate",
    "migrations",
    emailDeliveryLedgerCandidateMigration,
  );
  assert.ok(existsSync(stagedPath), "missing isolated email delivery-ledger migration");
  return stagedPath;
}

function emailDeliveryLedgerCandidateTestPath(file) {
  const livePath = path.join("tests", file);
  if (existsSync(livePath)) return livePath;
  const stagedPath = path.join(
    process.env.RUNNER_TEMP ?? "",
    "email-delivery-ledger-candidate",
    "tests",
    file,
  );
  assert.ok(existsSync(stagedPath), `missing isolated email delivery-ledger test ${file}`);
  return stagedPath;
}

function emailProviderDeletionFenceMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    emailProviderDeletionFenceMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = process.env.EMAIL_PROVIDER_DELETION_FENCE_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && existsSync(stagedPath),
    "missing isolated email provider/account-deletion fence migration",
  );
  return stagedPath;
}

function emailProviderEligibilityFenceMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    emailProviderEligibilityFenceMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = process.env.EMAIL_PROVIDER_ELIGIBILITY_FENCE_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && existsSync(stagedPath),
    "missing isolated email provider/eligibility fence migration",
  );
  return stagedPath;
}

function emailOutboxContractCorrectionMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    emailOutboxContractCorrectionMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath =
    process.env.EMAIL_OUTBOX_CONTRACT_CORRECTION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && path.isAbsolute(stagedPath) && existsSync(stagedPath),
    "missing isolated email outbox contract correction migration",
  );
  return stagedPath;
}

function emailEligibilityLockOrderCorrectionMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    emailEligibilityLockOrderCorrectionMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath =
    process.env.EMAIL_ELIGIBILITY_LOCK_ORDER_CORRECTION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && path.isAbsolute(stagedPath) && existsSync(stagedPath),
    "missing isolated email eligibility lock-order correction migration",
  );
  return stagedPath;
}

function stockNotificationPreparationMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    stockNotificationPreparationMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = process.env.STOCK_NOTIFICATION_PREPARATION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && existsSync(stagedPath),
    "missing isolated StockNotification preparation migration",
  );
  return stagedPath;
}

function blockPreparationMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    blockPreparationMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = process.env.BLOCK_PREPARATION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && existsSync(stagedPath),
    "missing isolated Block preparation migration",
  );
  return path.basename(stagedPath) === "migration.sql"
    ? path.dirname(stagedPath)
    : stagedPath;
}

function userReportPreparationMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    userReportPreparationMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = process.env.USER_REPORT_PREPARATION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && existsSync(stagedPath),
    "missing isolated UserReport preparation migration",
  );
  return path.basename(stagedPath) === "migration.sql"
    ? path.dirname(stagedPath)
    : stagedPath;
}

function sellerFaqPreparationMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    sellerFaqPreparationMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = process.env.SELLER_FAQ_PREPARATION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && existsSync(stagedPath),
    "missing isolated SellerFaq preparation migration",
  );
  return path.basename(stagedPath) === "migration.sql"
    ? path.dirname(stagedPath)
    : stagedPath;
}

function commissionDomainPreparationMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    commissionDomainPreparationMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath =
    process.env.COMMISSION_DOMAIN_PREPARATION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && path.isAbsolute(stagedPath) && existsSync(stagedPath),
    "missing isolated Commission domain preparation migration",
  );
  return path.basename(stagedPath) === "migration.sql"
    ? path.dirname(stagedPath)
    : stagedPath;
}

function privateTableCandidateMigrationSourcePath(migration, envName) {
  const livePath = path.join("prisma", "migrations", migration);
  if (existsSync(livePath)) return livePath;
  const stagedPath = process.env[envName]?.trim() ?? "";
  assert.ok(
    stagedPath && path.isAbsolute(stagedPath) && existsSync(stagedPath),
    `missing absolute isolated activation migration ${migration}`,
  );
  return path.basename(stagedPath) === "migration.sql"
    ? path.dirname(stagedPath)
    : stagedPath;
}

function favoritePreparationMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    favoritePreparationMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = process.env.FAVORITE_PREPARATION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && existsSync(stagedPath),
    "missing isolated Favorite preparation migration",
  );
  return stagedPath;
}

function followCandidateMigrationSourcePath(migration) {
  const livePath = path.join(
    "prisma",
    "migrations",
    migration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = process.env.FOLLOW_PREPARATION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && existsSync(stagedPath),
    `missing isolated Follow source package for ${migration}`,
  );
  const stagedMigrations = path.dirname(stagedPath);
  const candidatePath = path.join(stagedMigrations, migration);
  assert.ok(
    existsSync(candidatePath),
    `missing isolated Follow migration ${migration}`,
  );
  return candidatePath;
}

function reviewVotePreparationMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    reviewVotePreparationMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath = process.env.REVIEW_VOTE_PREPARATION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && existsSync(stagedPath),
    `missing isolated ReviewVote source package for ${reviewVotePreparationMigration}`,
  );
  const stagedMigrations = path.dirname(path.dirname(stagedPath));
  const candidatePath = path.join(
    stagedMigrations,
    reviewVotePreparationMigration,
  );
  assert.ok(
    existsSync(candidatePath),
    `missing isolated ReviewVote migration ${reviewVotePreparationMigration}`,
  );
  return candidatePath;
}

function makerVerificationMigrationSourcePath(migration) {
  const livePath = path.join("prisma", "migrations", migration);
  if (existsSync(livePath)) return livePath;
  const stagedPath = migration === makerVerificationPreparationMigration
    ? process.env.MAKER_VERIFICATION_PREPARATION_MIGRATION_PATH ?? ""
    : process.env.MAKER_VERIFICATION_ACTIVATION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && existsSync(stagedPath),
    `missing isolated MakerVerification migration ${migration}`,
  );
  return path.dirname(stagedPath);
}

function serviceReferenceLeastPrivilegeMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    serviceReferenceLeastPrivilegeMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath =
    process.env.SERVICE_REFERENCE_LEAST_PRIVILEGE_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && path.isAbsolute(stagedPath) && existsSync(stagedPath),
    "missing isolated service/reference least-privilege migration",
  );
  return path.dirname(stagedPath);
}

function emailServiceLeastPrivilegeMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    emailServiceLeastPrivilegeMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath =
    process.env.EMAIL_SERVICE_LEAST_PRIVILEGE_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && path.isAbsolute(stagedPath) && existsSync(stagedPath),
    "missing isolated email service least-privilege migration",
  );
  return path.dirname(stagedPath);
}

function emailServiceLeastPrivilegeActivationMigrationSourcePath() {
  const livePath = path.join(
    "prisma",
    "migrations",
    emailServiceLeastPrivilegeActivationMigration,
  );
  if (existsSync(livePath)) return livePath;
  const stagedPath =
    process.env.EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION_PATH ?? "";
  assert.ok(
    stagedPath && path.isAbsolute(stagedPath) && existsSync(stagedPath),
    "missing isolated email service least-privilege activation migration",
  );
  return path.dirname(stagedPath);
}

function favoriteActivationMigrationSourcePath() {
  const stagedPath = process.env.FAVORITE_RLS_ACTIVATION_MIGRATION_PATH?.trim() ?? "";
  if (stagedPath !== "") {
    assert.ok(
      path.isAbsolute(stagedPath) && existsSync(stagedPath),
      "missing absolute isolated Favorite activation migration",
    );
    return path.dirname(stagedPath);
  }
  const livePath = path.join(
    "prisma",
    "migrations",
    favoriteActivationMigration,
  );
  if (existsSync(livePath)) return livePath;
  assert.fail("Favorite activation migration is unavailable");
}

function reviewVoteActivationMigrationSourcePath() {
  const stagedPath = process.env.REVIEW_VOTE_RLS_ACTIVATION_MIGRATION_PATH?.trim() ?? "";
  if (stagedPath !== "") {
    assert.ok(
      path.isAbsolute(stagedPath) && existsSync(stagedPath),
      "missing absolute isolated ReviewVote activation migration",
    );
    return path.dirname(stagedPath);
  }
  const livePath = path.join(
    "prisma",
    "migrations",
    reviewVoteActivationMigration,
  );
  if (existsSync(livePath)) return livePath;
  assert.fail("ReviewVote activation migration is unavailable");
}

test("every test with a literal held-migration dependency is admitted before replay isolation", () => {
  const omitted = [];
  for (const file of readdirSync("tests").filter((name) => name.endsWith(".test.mjs"))) {
    const parsed = ts.createSourceFile(file, readFileSync(path.join("tests", file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    function visit(node) {
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
        && migrations.some((migration) => node.text.startsWith("prisma/migrations/" + migration + "/"))
        && !admittedTests.includes(file)) omitted.push(file);
      ts.forEachChild(node, visit);
    }
    visit(parsed);
  }
  assert.deepEqual([...new Set(omitted)], []);
});

test("new User families are proved then isolated until historical prerequisites finish", () => {
  const verify = "Verify accumulated User access source package";
  const isolate = "Isolate accumulated User access until its predecessors pass";
  const restore = "Restore accumulated User access source package";
  const restoreEnable = "Restore User policyless ENABLE source package";
  const restoreForce = "Restore User policyless FORCE source package";
  const apply = "Apply accumulated User access in disposable PostgreSQL";
  const audit = "Audit runtime grants after accumulated User access";
  const converge = "Converge accumulated User and Order isolated runtime and staff grants";
  const restoreCurrentGrantSources =
    "Restore SellerProfile private-boundary migration after all predecessors";
  const reconvergeCurrent =
    "Reconverge current runtime grants after restored money corrections";
  const auditCurrent = "Audit runtime grants after Case refund recovery";
  const isolateWitness =
    "Isolate blocked-checkout refund witness until immutable refund repair passes";
  const restoreWitness =
    "Restore blocked-checkout refund witness after immutable refund repair";
  const applyWitness =
    "Apply blocked-checkout refund witness after immutable refund repair";
  assert.ok(workflow.indexOf(verify) < workflow.indexOf(isolate));
  assert.ok(workflow.indexOf(isolate) < workflow.indexOf("Isolate User public-identity first package"));
  assert.ok(workflow.indexOf(restore) > workflow.indexOf("Audit runtime grants after User public seller-state snapshot"));
  assert.ok(workflow.indexOf(restore) < workflow.indexOf(apply));
  assert.ok(workflow.indexOf(apply) < workflow.indexOf(audit));
  assert.ok(workflow.indexOf(apply) < workflow.indexOf(converge));
  assert.ok(workflow.indexOf(converge) < workflow.indexOf(audit));
  assert.match(step(converge), /--file=scripts\/provision-runtime-db-role\.sql/);
  assert.match(step(converge), /--file=scripts\/provision-order-staff-read-role\.sql/);
  assert.ok(workflow.indexOf(restoreCurrentGrantSources) < workflow.indexOf(reconvergeCurrent));
  assert.ok(workflow.indexOf(reconvergeCurrent) < workflow.indexOf(auditCurrent));
  assert.match(step(reconvergeCurrent), /--file=scripts\/provision-runtime-db-role\.sql/);
  assert.ok(workflow.indexOf(audit) < workflow.indexOf("Production build"));
  assert.ok(workflow.indexOf(isolateWitness) < workflow.indexOf(
    "Isolate immutable Order refund-event repair until current Production predecessors pass",
  ));
  assert.ok(workflow.indexOf(isolateWitness) < workflow.indexOf(restore));
  assert.ok(workflow.indexOf(restoreWitness) > workflow.indexOf(
    "Apply immutable Order refund-event repair after current Production predecessors",
  ));
  assert.ok(workflow.indexOf(restoreWitness) < workflow.indexOf(applyWitness));
  assert.ok(step(isolateWitness).includes(blockedCheckoutRefundWitness));
  assert.match(
    step(isolateWitness),
    /BLOCKED_CHECKOUT_REFUND_WITNESS_MIGRATION_PATH=\$holding\/\$migration\/migration\.sql/,
  );
  assert.ok(step(restoreWitness).includes(blockedCheckoutRefundWitness));
  assert.ok(step(applyWitness).includes(blockedCheckoutRefundWitness));
  for (const migration of migrations) {
    for (const name of [isolate, restore, apply]) assert.ok(step(name).includes(migration), `${name}: ${migration}`);
  }
  assert.ok(step(isolate).includes(enableMigration));
  assert.ok(step(restoreEnable).includes(enableMigration));
  assert.ok(step(isolate).includes(forceMigration));
  assert.ok(step(restoreForce).includes(forceMigration));
  assert.ok(workflow.indexOf(restoreEnable) > workflow.indexOf(restore));
  assert.ok(workflow.indexOf(restoreEnable) < workflow.indexOf("Re-verify User policyless ENABLE source package"));
  assert.ok(workflow.indexOf(restoreForce) > workflow.indexOf("Audit runtime grants after User policyless ENABLE"));
  assert.ok(workflow.indexOf(restoreForce) < workflow.indexOf("Re-verify User policyless FORCE source package"));
  for (const file of heldTests) {
    assert.ok(step(verify).includes(file), file);
    assert.ok(step(isolate).includes(file), file);
  }
  assert.match(step(apply), /psql "\$DIRECT_URL" --set=ON_ERROR_STOP=on/);
  assert.match(step(apply), /--file="prisma\/migrations\/\$migration\/migration\.sql"/);
  assert.doesNotMatch(step(apply), /gh |vercel|workflow_dispatch|environment: Production/);
  assert.ok(step(isolate).includes(historicalBase));
  assert.ok(step(isolate).includes(historicalStaffBlob));
  assert.ok(step(isolate).includes(staffScript));
  assert.ok(step(restore).includes(staffScript));
  assert.ok(step(restore).includes(sellerProfilePredecessor));
  assert.ok(step(restore).includes(sellerProfilePredecessorStaffBlob));
  assert.ok(step(restore).includes(sellerProfilePredecessorGrantAuditBlob));
  assert.ok(step(restore).includes(sellerProfilePredecessorRuntimeProvisionBlob));
  assert.match(step(restore), /"\$seller_holding\/provision-order-staff-read-role\.sql"/);
  assert.match(step(restore), /"\$seller_holding\/audit-runtime-db-grants\.mjs"/);
  assert.match(step(restore), /"\$seller_holding\/provision-runtime-db-role\.sql"/);
  assert.match(step(converge), /--set=staff_role=grainline_staff_read_runtime/);
  assert.match(step(converge), /--set=migration_role=ci/);
  assert.match(step(converge), /--file=scripts\/provision-order-staff-read-role\.sql/);
  for (const auditStep of [
    audit,
    "Audit runtime grants after User block-email authorities",
    "Audit runtime grants after User follower authorities",
    "Audit runtime grants after User staff admin-label authority",
    "Audit runtime grants after User policyless ENABLE",
    "Audit runtime grants after User policyless FORCE",
    "Audit runtime grants after Clerk webhook event authority",
    "Audit runtime grants after AccountDeletionSideEffect FORCE",
  ]) {
    assert.match(
      step(auditStep),
      /--allow-loopback-ci --staff-read-stage=order-user-combined/u,
      auditStep,
    );
  }
});

test("package-owned tests remain available for their later isolation steps", () => {
  const accumulated = step("Isolate accumulated User access until its predecessors pass");
  const clerkIdentity = step("Isolate User Clerk identity authority until historical release guards pass");
  const clerkIdentityReplay = step("Re-verify User Clerk identity authority source package");
  const emailAddress = step("Isolate UserEmailAddress authority until historical release guards pass");
  assert.doesNotMatch(accumulated, /user-clerk-identity-authority-postgres\.test\.mjs/);
  assert.doesNotMatch(accumulated, /user-email-address-history\.test\.mjs/);
  assert.match(clerkIdentity, /user-clerk-identity-authority-postgres\.test\.mjs/);
  assert.match(
    clerkIdentityReplay,
    /USER_CLERK_IDENTITY_PLACEHOLDER_CORRECTION_MIGRATION_PATH: \$\{\{ runner\.temp \}\}\/user-accumulated-access\/20261007155000_correct_user_clerk_identity_placeholder\/migration\.sql/,
  );
  assert.match(emailAddress, /user-email-address-history\.test\.mjs/);
});

test("seller-list privacy is isolated from historical grant-source replay", () => {
  const preserve = "Preserve full-chain sources for post-isolation tests";
  const isolate = "Isolate seller-list privacy successor from historical release guards";
  const restore = "Restore seller-list privacy successor after historical release guards";
  assert.ok(workflow.indexOf(preserve) < workflow.indexOf(isolate));
  assert.ok(workflow.indexOf(isolate) < workflow.indexOf("Isolate accumulated User access until its predecessors pass"));
  assert.ok(workflow.indexOf(restore) > workflow.indexOf("Restore accumulated User access source package"));
  assert.ok(workflow.indexOf(restore) > workflow.indexOf("Restore usability read projections after historical release guards"));
  assert.ok(workflow.indexOf(restore) < workflow.indexOf("Apply complete public SellerProfile chain for final Production build"));
  assert.ok(step(isolate).includes(sellerListPrivacyMigration));
  assert.ok(step(restore).includes('echo "ORDER_SELLER_LIST_PRIVACY_MIGRATION_PATH=" >> "$GITHUB_ENV"'));
  assert.ok(step(restore).includes(sellerListPrivacyMigration));
  const stockHold = "Isolate catalog stock correction from historical release guards";
  const stockRestore = "Restore catalog stock correction after historical release guards";
  const verify = "Verify accumulated User access source package";
  assert.ok(workflow.indexOf(isolate) < workflow.indexOf(stockHold));
  assert.ok(workflow.indexOf(stockHold) < workflow.indexOf(verify));
  assert.ok(workflow.indexOf(verify) < workflow.indexOf(stockRestore));
  assert.ok(workflow.indexOf(stockRestore) < workflow.indexOf(restore));
  assert.ok(step(stockHold).includes("CATALOG_IN_STOCK_MIGRATION_PATH=$RUNNER_TEMP/catalog-in-stock/migration.sql"));
  assert.ok(step(stockRestore).includes('echo "CATALOG_IN_STOCK_MIGRATION_PATH=" >> "$GITHUB_ENV"'));
  // This test also runs after CI has already moved both sources out of the checkout.
  const stock = "20261228010000_correct_catalog_in_stock_availability";
  for (const [name, held, digest] of [
    [stock, process.env.CATALOG_IN_STOCK_MIGRATION_PATH, "d429c45ec264c94fb1f519282433b2bd7f5968be553b6af8247b10eeb0d77e74"],
    [sellerListPrivacyMigration, process.env.ORDER_SELLER_LIST_PRIVACY_MIGRATION_PATH, "ee9672fe64e46c95f30984b1e9146513647ee92b9723338bac57bc51a5b0b266"],
  ]) {
    const local = path.join("prisma/migrations", name, "migration.sql");
    if (held) assert.equal(existsSync(local), false, name);
    assert.equal(createHash("sha256").update(readFileSync(held || local)).digest("hex"), digest, name);
  }
});

test("SupportRequest candidate is isolated before exact-latest historical release guards", () => {
  const verify = "Verify SupportRequest preparation, ENABLE, and FORCE source package";
  const isolate = "Isolate SupportRequest candidate until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restore = "Restore SupportRequest candidate after historical release guards";
  assert.ok(workflow.indexOf(verify) < workflow.indexOf(isolate));
  assert.ok(workflow.indexOf(isolate) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restore));
});

test("owner-table candidates are isolated before exact-latest historical release guards", () => {
  const isolateName = "Isolate SavedBlogPost RLS candidate until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore SavedBlogPost RLS candidate after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  for (const migration of [
    "20261023070000_activate_saved_blog_post_rls",
    "20261023080000_activate_cart_cart_item_rls",
  ]) {
    assert.match(isolate, new RegExp(migration));
    assert.match(restore, new RegExp(migration));
  }
  assert.match(isolate, /mv "prisma\/migrations\/\$migration"/);
  assert.match(restore, /mv "\$holding\/migrations\/\$migration" "prisma\/migrations\/\$migration"/);
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("MakerVerification candidates are proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify MakerVerification preparation source package";
  const isolateName = "Isolate MakerVerification candidates until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore MakerVerification candidates after historical release guards";
  const verify = step(verifyName);
  const isolate = step(isolateName);
  const restore = step(restoreName);
  assert.match(
    verify,
    /DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR: \$\{\{ runner\.temp \}\}\/database-full-chain-source\/migrations/u,
  );
  assert.match(isolate, new RegExp(makerVerificationPreparationMigration));
  assert.match(isolate, new RegExp(makerVerificationActivationMigration));
  assert.match(restore, new RegExp(makerVerificationPreparationMigration));
  assert.match(restore, new RegExp(makerVerificationActivationMigration));
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("email delivery-ledger preparation is proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify email delivery-ledger preparation source package";
  const isolateName = "Isolate email delivery-ledger preparation until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore email delivery-ledger preparation after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  assert.match(isolate, new RegExp(emailDeliveryLedgerCandidateMigration));
  assert.match(isolate, /email-service-delivery-ledger-postgres-proof\.test\.mjs/u);
  assert.match(restore, new RegExp(emailDeliveryLedgerCandidateMigration));
  assert.match(restore, /email-service-delivery-ledger-postgres-proof\.test\.mjs/u);
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("email provider/account-deletion fence is proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify email provider/account-deletion fence source package";
  const isolateName = "Isolate email provider/account-deletion fence until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore email provider/account-deletion fence after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  assert.match(isolate, new RegExp(emailProviderDeletionFenceMigration));
  assert.match(restore, new RegExp(emailProviderDeletionFenceMigration));
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("email provider/eligibility fence is proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify email provider/eligibility fence source package";
  const isolateName = "Isolate email provider/eligibility fence until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreDeletion = "Restore email provider/account-deletion fence after historical release guards";
  const restoreName = "Restore email provider/eligibility fence after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  assert.match(isolate, new RegExp(emailProviderEligibilityFenceMigration));
  assert.match(restore, new RegExp(emailProviderEligibilityFenceMigration));
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreDeletion));
  assert.ok(workflow.indexOf(restoreDeletion) < workflow.indexOf(restoreName));
});

test("StockNotification preparation is proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify StockNotification preparation source package";
  const isolateName = "Isolate StockNotification preparation until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore StockNotification preparation after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  assert.match(isolate, new RegExp(stockNotificationPreparationMigration));
  assert.match(restore, new RegExp(stockNotificationPreparationMigration));
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("Block preparation and activation are proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify Block preparation source package";
  const isolateName = "Isolate Block source packages until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore Block source packages after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  for (const migration of [blockPreparationMigration, blockActivationMigration]) {
    assert.match(isolate, new RegExp(migration));
    assert.match(restore, new RegExp(migration));
  }
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("UserReport preparation and activation are proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify UserReport preparation source package";
  const isolateName = "Isolate UserReport source packages until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore UserReport source packages after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  for (const migration of [userReportPreparationMigration, userReportActivationMigration]) {
    assert.match(isolate, new RegExp(migration));
    assert.match(restore, new RegExp(migration));
  }
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("SellerFaq preparation and activation are proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify SellerFaq preparation source package";
  const isolateName = "Isolate SellerFaq source packages until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore SellerFaq source packages after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  for (const migration of [sellerFaqPreparationMigration, sellerFaqActivationMigration]) {
    assert.match(isolate, new RegExp(migration));
    assert.match(restore, new RegExp(migration));
  }
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("Listing domain candidates are isolated and restored around historical guards", () => {
  const isolateName = "Isolate Listing domain source packages until historical release guards pass";
  const predecessorReplay = "Prepare SellerProfile public predecessor schema for historical audit replay";
  const restoreName = "Restore Listing domain source packages after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  for (const migration of [
    listingDomainPreparationMigration,
    listingDomainActivationMigration,
    listingDomainFeaturedEligibilityCorrectionMigration,
    directMessageEmailOutboxMigration,
  ]) {
    assert.match(isolate, new RegExp(migration));
    assert.match(restore, new RegExp(migration));
  }
  assert.match(isolate, /DIRECT_MESSAGE_EMAIL_OUTBOX_MIGRATION_PATH=/u);
  assert.match(restore, /DIRECT_MESSAGE_EMAIL_OUTBOX_MIGRATION_PATH=/u);
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(predecessorReplay));
  assert.ok(workflow.indexOf(predecessorReplay) < workflow.indexOf(restoreName));
});

test("Order seller payout ledger is isolated around historical grant auditors", () => {
  const isolateName =
    "Isolate Order seller payout ledger until historical release guards pass";
  const firstHistoricalGuard =
    "Verify compatible Order checkout receipt authority release";
  const predecessorReplay =
    "Prepare SellerProfile public predecessor schema for historical audit replay";
  const restoreName =
    "Restore Order seller payout ledger after historical release guards";
  assert.match(step(isolateName), new RegExp(orderSellerPayoutLedgerMigration));
  assert.match(step(restoreName), new RegExp(orderSellerPayoutLedgerMigration));
  assert.match(step(isolateName), /ORDER_SELLER_PAYOUT_LEDGER_MIGRATION_PATH=/u);
  assert.match(step(restoreName), /ORDER_SELLER_PAYOUT_LEDGER_MIGRATION_PATH=/u);
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(firstHistoricalGuard));
  assert.ok(workflow.indexOf(firstHistoricalGuard) < workflow.indexOf(predecessorReplay));
  assert.ok(workflow.indexOf(predecessorReplay) < workflow.indexOf(restoreName));
});

test("User Clerk lifecycle sync is isolated around historical grant auditors", () => {
  const isolateName =
    "Isolate User Clerk lifecycle sync until historical release guards pass";
  const firstHistoricalGuard =
    "Verify compatible Order checkout receipt authority release";
  const predecessorReplay =
    "Prepare SellerProfile public predecessor schema for historical audit replay";
  const restoreName =
    "Restore User Clerk lifecycle sync after historical release guards";
  assert.match(step(isolateName), new RegExp(userClerkLifecycleSyncMigration));
  assert.match(step(restoreName), new RegExp(userClerkLifecycleSyncMigration));
  assert.match(step(isolateName), /USER_CLERK_LIFECYCLE_SYNC_MIGRATION_PATH=/u);
  assert.match(step(restoreName), /USER_CLERK_LIFECYCLE_SYNC_MIGRATION_PATH=/u);
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(firstHistoricalGuard));
  assert.ok(workflow.indexOf(firstHistoricalGuard) < workflow.indexOf(predecessorReplay));
  assert.ok(workflow.indexOf(predecessorReplay) < workflow.indexOf(restoreName));
});

test("featured-listing correction stays readable across historical Order release guards", () => {
  const isolateName =
    "Temporarily isolate Listing domain from historical Order release guards";
  const testsName = "Tests";
  const restoreName =
    "Restore Listing domain after historical Order release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  assert.match(
    isolate,
    new RegExp(listingDomainFeaturedEligibilityCorrectionMigration),
  );
  assert.match(
    isolate,
    /SELLER_FEATURED_LISTING_ELIGIBILITY_MIGRATION_PATH=/u,
  );
  assert.match(
    restore,
    new RegExp(listingDomainFeaturedEligibilityCorrectionMigration),
  );
  assert.match(
    restore,
    /SELLER_FEATURED_LISTING_ELIGIBILITY_MIGRATION_PATH=/u,
  );
  assert.match(isolate, new RegExp(directMessageEmailOutboxMigration));
  assert.match(isolate, /DIRECT_MESSAGE_EMAIL_OUTBOX_MIGRATION_PATH=/u);
  assert.match(restore, new RegExp(directMessageEmailOutboxMigration));
  assert.match(restore, /DIRECT_MESSAGE_EMAIL_OUTBOX_MIGRATION_PATH=/u);
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(testsName));
  assert.ok(workflow.indexOf(testsName) < workflow.indexOf(restoreName));
});

test("Commission domain preparation and activation are isolated and restored together", () => {
  const isolateName =
    "Isolate Commission domain source packages until historical release guards pass";
  const predecessorReplay =
    "Prepare SellerProfile public predecessor schema for historical audit replay";
  const restoreName =
    "Restore Commission domain source packages after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  for (const migration of [
    commissionDomainPreparationMigration,
    commissionDomainActivationMigration,
  ]) {
    assert.match(isolate, new RegExp(migration));
    assert.match(restore, new RegExp(migration));
  }
  assert.match(isolate, /COMMISSION_DOMAIN_PREPARATION_MIGRATION_PATH/u);
  assert.match(isolate, /COMMISSION_DOMAIN_RLS_ACTIVATION_MIGRATION_PATH/u);
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(predecessorReplay));
  assert.ok(workflow.indexOf(predecessorReplay) < workflow.indexOf(restoreName));
});

test("service and reference least privilege is proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify service and reference least-privilege source package";
  const isolateName = "Isolate service and reference least-privilege migration until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore service and reference least-privilege migration after historical release guards";
  const verify = step(verifyName);
  const isolate = step(isolateName);
  const restore = step(restoreName);
  assert.match(
    verify,
    /DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR: \$\{\{ runner\.temp \}\}\/database-full-chain-source\/migrations/u,
  );
  assert.match(isolate, new RegExp(serviceReferenceLeastPrivilegeMigration));
  assert.match(restore, new RegExp(serviceReferenceLeastPrivilegeMigration));
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("email service least privilege is proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify email service least-privilege source package";
  const isolateName = "Isolate email service least-privilege migration until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore email service least-privilege migration after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  assert.match(isolate, new RegExp(emailServiceLeastPrivilegeMigration));
  assert.match(
    isolate,
    new RegExp(emailServiceLeastPrivilegeActivationMigration),
  );
  assert.match(
    isolate,
    /EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION_PATH/u,
  );
  assert.match(restore, new RegExp(emailServiceLeastPrivilegeMigration));
  assert.match(
    restore,
    new RegExp(emailServiceLeastPrivilegeActivationMigration),
  );
  assert.match(
    restore,
    /EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION_PATH=/u,
  );
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("final Production build applies email service after its required email corrections", () => {
  const finalBuild = step(
    "Apply complete public SellerProfile chain for final Production build",
  );
  const fullChain = finalBuild.indexOf(
    "node tools/database-full-chain/apply-ci-chain.mjs",
  );
  const emailServiceHold = finalBuild.indexOf(
    'mv "prisma/migrations/$email_service_migration" "$holding/migrations/$email_service_migration"',
  );
  const emailServiceActivationHold = finalBuild.indexOf(
    'mv "prisma/migrations/$email_service_activation_migration" "$holding/migrations/$email_service_activation_migration"',
  );
  const directMessageEmailOutboxHold = finalBuild.indexOf(
    '"prisma/migrations/$direct_message_email_outbox_migration"',
  );
  const lockOrderRestore = finalBuild.lastIndexOf(
    '"$holding/migrations/$lock_order_correction_migration"',
  );
  const emailServiceRestore = finalBuild.lastIndexOf(
    '"$holding/migrations/$email_service_migration"',
  );
  const emailServiceActivationRestore = finalBuild.lastIndexOf(
    '"$holding/migrations/$email_service_activation_migration"',
  );
  const caseCorrectionRestore = finalBuild.lastIndexOf(
    '"$case_holding/migration"',
  );
  const directMessageEmailOutboxRestore = finalBuild.lastIndexOf(
    '"$holding/migrations/$direct_message_email_outbox_migration"',
  );

  assert.ok(emailServiceHold >= 0);
  assert.ok(emailServiceActivationHold >= 0);
  assert.ok(directMessageEmailOutboxHold >= 0);
  assert.ok(emailServiceHold < fullChain);
  assert.ok(emailServiceActivationHold < fullChain);
  assert.ok(directMessageEmailOutboxHold < fullChain);
  assert.ok(lockOrderRestore < emailServiceRestore);
  assert.ok(emailServiceRestore < emailServiceActivationRestore);
  assert.ok(emailServiceActivationRestore < caseCorrectionRestore);
  assert.ok(caseCorrectionRestore < directMessageEmailOutboxRestore);
  assert.ok(
    finalBuild.indexOf('rmdir "$holding/migrations" "$holding"')
      > directMessageEmailOutboxRestore,
  );
  assert.match(
    finalBuild.slice(emailServiceRestore),
    /npx prisma migrate deploy[\s\S]*npm run audit:db-grants/,
  );
  assert.match(
    finalBuild.slice(emailServiceActivationRestore),
    /npx prisma migrate deploy[\s\S]*npm run audit:db-grants/,
  );
  assert.match(
    finalBuild.slice(directMessageEmailOutboxRestore),
    /npx prisma migrate deploy[\s\S]*npm run audit:db-grants/,
  );
});

test("final Production build applies Clerk lifecycle sync after AdminAuditLog", () => {
  const finalBuild = step(
    "Apply complete public SellerProfile chain for final Production build",
  );
  const fullChain = finalBuild.indexOf(
    "node tools/database-full-chain/apply-ci-chain.mjs",
  );
  const clerkHold = finalBuild.indexOf(
    '"prisma/migrations/$user_clerk_lifecycle_sync_migration"',
  );
  const clerkRewind = finalBuild.indexOf(
    "DO $grainline_preflight_user_clerk_lifecycle_rewind$",
  );
  const firstAudit = finalBuild.indexOf("npm run audit:db-grants");
  const adminAuditActivationRestore = finalBuild.lastIndexOf(
    '"$holding/migrations/$admin_audit_log_activation_migration"',
  );
  const directMessageEmailOutboxRestore = finalBuild.lastIndexOf(
    '"$holding/migrations/$direct_message_email_outbox_migration"',
  );
  const clerkRestore = finalBuild.lastIndexOf(
    '"$holding/migrations/$user_clerk_lifecycle_sync_migration"',
  );
  const finalStaffConvergence = finalBuild.lastIndexOf(
    "--file=scripts/provision-order-staff-read-role.sql",
  );

  assert.ok(clerkHold >= 0);
  assert.ok(fullChain < clerkHold);
  assert.ok(clerkHold < clerkRewind);
  assert.ok(clerkRewind < firstAudit);
  assert.match(
    finalBuild.slice(clerkRewind, firstAudit),
    /DROP FUNCTION[\s\S]*DROP TABLE public\."UserClerkLifecycleSync";[\s\S]*DELETE FROM public\."_prisma_migrations"/u,
  );
  assert.ok(adminAuditActivationRestore < directMessageEmailOutboxRestore);
  assert.ok(directMessageEmailOutboxRestore < clerkRestore);
  assert.ok(clerkRestore < finalStaffConvergence);
  assert.ok(
    finalBuild.indexOf('rmdir "$holding/migrations" "$holding"') > clerkRestore,
  );
  assert.match(
    finalBuild.slice(clerkRestore),
    /npx prisma migrate deploy[\s\S]*provision-order-staff-read-role\.sql[\s\S]*npm run audit:db-grants/,
  );
});

test("Favorite preparation and activation are proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify Favorite source packages";
  const isolateName = "Isolate Favorite source packages until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore Favorite source packages after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  assert.match(isolate, new RegExp(favoritePreparationMigration));
  assert.match(isolate, new RegExp(favoriteActivationMigration));
  assert.match(restore, new RegExp(favoritePreparationMigration));
  assert.match(restore, new RegExp(favoriteActivationMigration));
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("Follow preparation and activation are proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify Follow source packages";
  const isolateName = "Isolate Follow source packages until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore Follow source packages after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  assert.match(isolate, new RegExp(followPreparationMigration));
  assert.match(isolate, new RegExp(followActivationMigration));
  assert.match(restore, new RegExp(followPreparationMigration));
  assert.match(restore, new RegExp(followActivationMigration));
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("ReviewVote preparation is proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify ReviewVote source packages";
  const isolateName = "Isolate ReviewVote source packages until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore ReviewVote source packages after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  for (const migration of reviewVoteCandidateMigrations) {
    assert.match(isolate, new RegExp(migration));
    assert.match(restore, new RegExp(migration));
  }
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("AdminAuditLog candidates are proved, isolated, and restored around historical guards", () => {
  const verifyName = "Verify AdminAuditLog source packages";
  const isolateName = "Isolate AdminAuditLog candidates until historical release guards pass";
  const checkoutReceipt = "Verify compatible Order checkout receipt authority release";
  const restoreName = "Restore AdminAuditLog candidates after historical release guards";
  const isolate = step(isolateName);
  const restore = step(restoreName);
  for (const migration of adminAuditLogCandidateMigrations) {
    assert.match(isolate, new RegExp(migration));
    assert.match(restore, new RegExp(migration));
  }
  assert.ok(workflow.indexOf(verifyName) < workflow.indexOf(isolateName));
  assert.ok(workflow.indexOf(isolateName) < workflow.indexOf(checkoutReceipt));
  assert.ok(workflow.indexOf(checkoutReceipt) < workflow.indexOf(restoreName));
});

test("actual isolation and restoration scripts preserve source bytes while staging the follower catalog", () => {
  const temporary = mkdtempSync(path.join(tmpdir(), "grainline-user-ci-staging-"));
  const root = path.join(temporary, "checkout");
  const holding = path.join(temporary, "runner");
  try {
    execFileSync("git", ["clone", "--quiet", "--shared", "--no-checkout", process.cwd(), root], { env: { PATH: process.env.PATH } });
    mkdirSync(holding);
    mkdirSync(path.join(root, "tests"));
    mkdirSync(path.join(root, "tests", "helpers"));
    cpSync(
      "tests/helpers/listing-domain-preparation-migration-path.mjs",
      path.join(root, "tests", "helpers", "listing-domain-preparation-migration-path.mjs"),
    );
    mkdirSync(path.join(root, "docs"));
    cpSync("scripts", path.join(root, "scripts"), { recursive: true });
    symlinkSync(path.join(process.cwd(), "node_modules"), path.join(root, "node_modules"), "dir");
    cpSync("prisma", path.join(root, "prisma"), { recursive: true });
    const shipping = [
      ["20261231100000_prepare_order_label_dispatch_journal", "5b3d8a7eba111f00a0e58a12365b0bb5232c28340080fcfd12d0ecea0c28fd97"],
      ["20261231110000_prepare_order_label_quote_snapshot", "710107b671534cebdfc5fb74f54919e4d7e58f1f19bd94cf7f78e51aaa7c3907"],
      ["20261231113000_retain_featured_listing_choices", "105cadca93e48fd2a5f4ad2de4b79f0b5bc96c40787e840713390b6de06b06c6"],
      ["20261231114500_correct_direct_message_email_recipient_throttle", "3713eb53e4ef8c2cc4e97f21fa6caca0b9490b6a126c12e3088820556bb21c5e"],
      ["20261231115000_prepare_review_reply_preferences", "45d67981c486783fd16fd97f83d29bdf4a1d0d79b408db9cdc901d1d9e837ef0"],
      ["20261231115100_enable_review_reply_notice", "d66d601bd17c814436a1c9a4fe84e2a1fa039ab89370a55d1b1af053efa2afc2"],
      ["20261231115200_isolate_internal_support_exports", "549901a5ee5dabee02c9db6b5a50b78f6c30a8cadbf7b6194810e13f965ff048"],
      ["20261231115300_read_staff_support_ticket", "8b049fb37c1be8a17ede5ea5d38c98d89874cceb9c58eb5dae05ff1b447a6f5c"],
      ["20261231115400_shortcut_empty_refund_history", "f3b7255dd16bfef52c409328eefacf0e8941302028f42eacd68bd3757f0e2ac7"],
    ];
    const shippingPaths = shipping.map(([name]) => `prisma/migrations/${name}/migration.sql`);
    const localShipping = shippingPaths.map(file => existsSync(path.join(root, file)));
    if (!localShipping.every(Boolean)) {
      assert.ok(localShipping.every(value => !value), "shipping sources must be isolated as one set");
      const held = process.env.HELD_SHIPPING_MIGRATIONS_DIR;
      assert.ok(held, "missing isolated shipping sources");
      for (const [name] of shipping) {
        cpSync(path.join(held, name), path.join(root, "prisma/migrations", name), { recursive: true });
      }
    }
    const stockMigration = "20261228010000_correct_catalog_in_stock_availability";
    const stockPath = path.join(root, "prisma/migrations", stockMigration, "migration.sql");
    const stockBytes = existsSync(stockPath) ? readFileSync(stockPath) : null;
    const shopRemoval = "20261230120000_correct_shop_update_removal";
    const refundHistory = "20261230123000_prepare_order_refund_history_readers";
    const refundHistoryPath = `prisma/migrations/${refundHistory}/migration.sql`;
    const refundHistoryHash = "8e4259365df668b2597974886aa917512867798790db047e58cf6144456e7dde";
    const lateReadProjectionPaths = [
      shopRemoval,
      refundHistory,
      "20261222010000_prepare_admin_seller_timeline",
      "20261222020000_prepare_admin_marketplace_activity",
      "20261212020000_correct_seller_refund_queue",
      "20261212010000_prepare_usability_read_projections",
    ].map((migration) => `prisma/migrations/${migration}/migration.sql`);
    const lateReadProjectionPresence = lateReadProjectionPaths.map((relative) => existsSync(path.dirname(path.join(root, relative))));
    assert.ok(
      lateReadProjectionPresence.every(Boolean)
        || lateReadProjectionPresence.every((present) => !present),
      "late read projections must be wholly present or already isolated",
    );
    const lateReadProjectionsPresent = lateReadProjectionPresence.every(Boolean);
    for (const file of [
      "db-defense-in-depth-plan.md",
      "rls-feasibility-plan.md",
      "runbook.md",
      "launch-checklist.md",
    ]) {
      cpSync(`docs/${file}`, path.join(root, "docs", file));
    }
    cpSync(".env.example", path.join(root, ".env.example"));
    cpSync("package.json", path.join(root, "package.json"));
    for (const migration of accountDeletionSuccessorMigrations) {
      const target = path.join(root, "prisma", "migrations", migration);
      if (!existsSync(target)) {
        cpSync(accountDeletionSuccessorMigrationPath(migration), target, { recursive: true });
      }
    }
    const repairTarget = path.join(
      root,
      "prisma",
      "migrations",
      accountDeletionPostRetirementRepair,
    );
    if (!existsSync(repairTarget)) {
      cpSync(accountDeletionPostRetirementRepairPath(), repairTarget, { recursive: true });
    }
    const blockedCheckoutRefundWitnessTarget = path.join(
      root,
      "prisma",
      "migrations",
      blockedCheckoutRefundWitness,
    );
    if (!existsSync(blockedCheckoutRefundWitnessTarget)) {
      cpSync(
        blockedCheckoutRefundWitnessSourcePath(),
        blockedCheckoutRefundWitnessTarget,
        { recursive: true },
      );
    }
    for (const migration of supportRequestCandidateMigrations) {
      const target = path.join(root, "prisma", "migrations", migration);
      if (!existsSync(target)) {
        cpSync(supportRequestCandidateMigrationPath(migration), target, { recursive: true });
      }
    }
    for (const file of heldTests) {
      cpSync(accumulatedUserTestPath(file), path.join(root, "tests", file));
    }
    for (const file of accountDeletionSuccessorTests) {
      cpSync(accountDeletionSuccessorTestPath(file), path.join(root, "tests", file));
    }
    for (const file of supportRequestCandidateTests) {
      cpSync(supportRequestPreparationTestPath(file), path.join(root, "tests", file));
    }
    for (const migration of ownerTableCandidateMigrations) {
      cpSync(
        ownerTableCandidateMigrationPath(migration),
        path.join(root, "prisma", "migrations", migration),
        { recursive: true },
      );
    }
    for (const file of ownerTableCandidateTests) {
      cpSync(ownerTableCandidateTestPath(file), path.join(root, "tests", file));
    }
    const emailDeliveryLedgerTarget = path.join(
      root,
      "prisma",
      "migrations",
      emailDeliveryLedgerCandidateMigration,
    );
    if (!existsSync(emailDeliveryLedgerTarget)) {
      cpSync(
        emailDeliveryLedgerCandidateMigrationSourcePath(),
        emailDeliveryLedgerTarget,
        { recursive: true },
      );
    }
    for (const file of emailDeliveryLedgerCandidateTests) {
      cpSync(
        emailDeliveryLedgerCandidateTestPath(file),
        path.join(root, "tests", file),
      );
    }
    const emailProviderDeletionFenceTarget = path.join(
      root,
      "prisma",
      "migrations",
      emailProviderDeletionFenceMigration,
    );
    if (!existsSync(emailProviderDeletionFenceTarget)) {
      cpSync(
        emailProviderDeletionFenceMigrationSourcePath(),
        emailProviderDeletionFenceTarget,
        { recursive: true },
      );
    }
    const emailProviderEligibilityFenceTarget = path.join(
      root,
      "prisma",
      "migrations",
      emailProviderEligibilityFenceMigration,
    );
    if (!existsSync(emailProviderEligibilityFenceTarget)) {
      cpSync(
        emailProviderEligibilityFenceMigrationSourcePath(),
        emailProviderEligibilityFenceTarget,
        { recursive: true },
      );
    }
    const emailOutboxContractCorrectionTarget = path.join(
      root,
      "prisma",
      "migrations",
      emailOutboxContractCorrectionMigration,
    );
    if (!existsSync(emailOutboxContractCorrectionTarget)) {
      cpSync(
        emailOutboxContractCorrectionMigrationSourcePath(),
        emailOutboxContractCorrectionTarget,
        { recursive: true },
      );
    }
    const emailEligibilityLockOrderCorrectionTarget = path.join(
      root,
      "prisma",
      "migrations",
      emailEligibilityLockOrderCorrectionMigration,
    );
    if (!existsSync(emailEligibilityLockOrderCorrectionTarget)) {
      cpSync(
        emailEligibilityLockOrderCorrectionMigrationSourcePath(),
        emailEligibilityLockOrderCorrectionTarget,
        { recursive: true },
      );
    }
    const stockNotificationPreparationTarget = path.join(
      root,
      "prisma",
      "migrations",
      stockNotificationPreparationMigration,
    );
    if (!existsSync(stockNotificationPreparationTarget)) {
      cpSync(
        stockNotificationPreparationMigrationSourcePath(),
        stockNotificationPreparationTarget,
        { recursive: true },
      );
    }
    const blockPreparationTarget = path.join(
      root,
      "prisma",
      "migrations",
      blockPreparationMigration,
    );
    if (!existsSync(blockPreparationTarget)) {
      cpSync(
        blockPreparationMigrationSourcePath(),
        blockPreparationTarget,
        { recursive: true },
      );
    }
    const blockActivationTarget = path.join(
      root,
      "prisma",
      "migrations",
      blockActivationMigration,
    );
    if (!existsSync(blockActivationTarget)) {
      cpSync(
        privateTableCandidateMigrationSourcePath(
          blockActivationMigration,
          "BLOCK_RLS_ACTIVATION_MIGRATION_PATH",
        ),
        blockActivationTarget,
        { recursive: true },
      );
    }
    const userReportPreparationTarget = path.join(
      root,
      "prisma",
      "migrations",
      userReportPreparationMigration,
    );
    if (!existsSync(userReportPreparationTarget)) {
      cpSync(
        userReportPreparationMigrationSourcePath(),
        userReportPreparationTarget,
        { recursive: true },
      );
    }
    const userReportActivationTarget = path.join(
      root,
      "prisma",
      "migrations",
      userReportActivationMigration,
    );
    if (!existsSync(userReportActivationTarget)) {
      cpSync(
        privateTableCandidateMigrationSourcePath(
          userReportActivationMigration,
          "USER_REPORT_RLS_ACTIVATION_MIGRATION_PATH",
        ),
        userReportActivationTarget,
        { recursive: true },
      );
    }
    const sellerFaqPreparationTarget = path.join(
      root,
      "prisma",
      "migrations",
      sellerFaqPreparationMigration,
    );
    if (!existsSync(sellerFaqPreparationTarget)) {
      cpSync(
        sellerFaqPreparationMigrationSourcePath(),
        sellerFaqPreparationTarget,
        { recursive: true },
      );
    }
    const sellerFaqActivationTarget = path.join(
      root,
      "prisma",
      "migrations",
      sellerFaqActivationMigration,
    );
    if (!existsSync(sellerFaqActivationTarget)) {
      cpSync(
        privateTableCandidateMigrationSourcePath(
          sellerFaqActivationMigration,
          "SELLER_FAQ_RLS_ACTIVATION_MIGRATION_PATH",
        ),
        sellerFaqActivationTarget,
        { recursive: true },
      );
    }
    const commissionDomainPreparationTarget = path.join(
      root,
      "prisma",
      "migrations",
      commissionDomainPreparationMigration,
    );
    if (!existsSync(commissionDomainPreparationTarget)) {
      cpSync(
        commissionDomainPreparationMigrationSourcePath(),
        commissionDomainPreparationTarget,
        { recursive: true },
      );
    }
    const commissionDomainActivationTarget = path.join(
      root,
      "prisma",
      "migrations",
      commissionDomainActivationMigration,
    );
    if (!existsSync(commissionDomainActivationTarget)) {
      cpSync(
        privateTableCandidateMigrationSourcePath(
          commissionDomainActivationMigration,
          "COMMISSION_DOMAIN_RLS_ACTIVATION_MIGRATION_PATH",
        ),
        commissionDomainActivationTarget,
        { recursive: true },
      );
    }
    for (const [migration, envName] of [
      [
        adminAuditLogCandidateMigrations[0],
        "ADMIN_AUDIT_LOG_PREPARATION_MIGRATION_PATH",
      ],
      [
        adminAuditLogCandidateMigrations[1],
        "ADMIN_AUDIT_LOG_RLS_ACTIVATION_MIGRATION_PATH",
      ],
    ]) {
      const target = path.join(root, "prisma", "migrations", migration);
      if (!existsSync(target)) {
        cpSync(
          privateTableCandidateMigrationSourcePath(migration, envName),
          target,
          { recursive: true },
        );
      }
    }
    const favoritePreparationTarget = path.join(
      root,
      "prisma",
      "migrations",
      favoritePreparationMigration,
    );
    if (!existsSync(favoritePreparationTarget)) {
      cpSync(
        favoritePreparationMigrationSourcePath(),
        favoritePreparationTarget,
        { recursive: true },
      );
    }
    const followPreparationTarget = path.join(
      root,
      "prisma",
      "migrations",
      followPreparationMigration,
    );
    if (!existsSync(followPreparationTarget)) {
      cpSync(
        followCandidateMigrationSourcePath(followPreparationMigration),
        followPreparationTarget,
        { recursive: true },
      );
    }
    const reviewVotePreparationTarget = path.join(
      root,
      "prisma",
      "migrations",
      reviewVotePreparationMigration,
    );
    if (!existsSync(reviewVotePreparationTarget)) {
      cpSync(
        reviewVotePreparationMigrationSourcePath(),
        reviewVotePreparationTarget,
        { recursive: true },
      );
    }
    const reviewVoteActivationTarget = path.join(
      root,
      "prisma",
      "migrations",
      reviewVoteActivationMigration,
    );
    if (!existsSync(reviewVoteActivationTarget)) {
      cpSync(
        reviewVoteActivationMigrationSourcePath(),
        reviewVoteActivationTarget,
        { recursive: true },
      );
    }
    for (const migration of [
      makerVerificationPreparationMigration,
      makerVerificationActivationMigration,
    ]) {
      const target = path.join(root, "prisma", "migrations", migration);
      if (!existsSync(target)) {
        cpSync(
          makerVerificationMigrationSourcePath(migration),
          target,
          { recursive: true },
        );
      }
    }
    const serviceReferenceLeastPrivilegeTarget = path.join(
      root,
      "prisma",
      "migrations",
      serviceReferenceLeastPrivilegeMigration,
    );
    if (!existsSync(serviceReferenceLeastPrivilegeTarget)) {
      cpSync(
        serviceReferenceLeastPrivilegeMigrationSourcePath(),
        serviceReferenceLeastPrivilegeTarget,
        { recursive: true },
      );
    }
    const emailServiceLeastPrivilegeTarget = path.join(
      root,
      "prisma",
      "migrations",
      emailServiceLeastPrivilegeMigration,
    );
    if (!existsSync(emailServiceLeastPrivilegeTarget)) {
      cpSync(
        emailServiceLeastPrivilegeMigrationSourcePath(),
        emailServiceLeastPrivilegeTarget,
        { recursive: true },
      );
    }
    const emailServiceLeastPrivilegeActivationTarget = path.join(
      root,
      "prisma",
      "migrations",
      emailServiceLeastPrivilegeActivationMigration,
    );
    if (!existsSync(emailServiceLeastPrivilegeActivationTarget)) {
      cpSync(
        emailServiceLeastPrivilegeActivationMigrationSourcePath(),
        emailServiceLeastPrivilegeActivationTarget,
        { recursive: true },
      );
    }
    const favoriteActivationTarget = path.join(
      root,
      "prisma",
      "migrations",
      favoriteActivationMigration,
    );
    if (!existsSync(favoriteActivationTarget)) {
      cpSync(
        favoriteActivationMigrationSourcePath(),
        favoriteActivationTarget,
        { recursive: true },
      );
    }
    const followActivationTarget = path.join(
      root,
      "prisma",
      "migrations",
      followActivationMigration,
    );
    if (!existsSync(followActivationTarget)) {
      cpSync(
        followCandidateMigrationSourcePath(followActivationMigration),
        followActivationTarget,
        { recursive: true },
      );
    }
    const heldPaths = [...heldMigrations.map((migration) => `prisma/migrations/${migration}/migration.sql`), ...heldTests.map((file) => `tests/${file}`)];
    const sellerProfilePrivateBoundaryPaths = sellerProfilePrivateBoundaryMigrations.map(
      (migration) => `prisma/migrations/${migration}/migration.sql`,
    );
    const postRetirementRepairPath =
      `prisma/migrations/${accountDeletionPostRetirementRepair}/migration.sql`;
    const blockedCheckoutRefundWitnessPath =
      `prisma/migrations/${blockedCheckoutRefundWitness}/migration.sql`;
    const supportRequestCandidatePaths = supportRequestCandidateMigrations.map(
      (migration) => `prisma/migrations/${migration}/migration.sql`,
    );
    const ownerTableCandidatePaths = ownerTableCandidateMigrations.map(
      (migration) => `prisma/migrations/${migration}/migration.sql`,
    );
    const emailDeliveryLedgerCandidatePath =
      `prisma/migrations/${emailDeliveryLedgerCandidateMigration}/migration.sql`;
    const emailProviderDeletionFencePath =
      `prisma/migrations/${emailProviderDeletionFenceMigration}/migration.sql`;
    const emailProviderEligibilityFencePath =
      `prisma/migrations/${emailProviderEligibilityFenceMigration}/migration.sql`;
    const emailOutboxContractCorrectionPath =
      `prisma/migrations/${emailOutboxContractCorrectionMigration}/migration.sql`;
    const emailEligibilityLockOrderCorrectionPath =
      `prisma/migrations/${emailEligibilityLockOrderCorrectionMigration}/migration.sql`;
    const stockNotificationPreparationPath =
      `prisma/migrations/${stockNotificationPreparationMigration}/migration.sql`;
    const blockPreparationPath =
      `prisma/migrations/${blockPreparationMigration}/migration.sql`;
    const blockActivationPath =
      `prisma/migrations/${blockActivationMigration}/migration.sql`;
    const userReportPreparationPath =
      `prisma/migrations/${userReportPreparationMigration}/migration.sql`;
    const userReportActivationPath =
      `prisma/migrations/${userReportActivationMigration}/migration.sql`;
    const sellerFaqPreparationPath =
      `prisma/migrations/${sellerFaqPreparationMigration}/migration.sql`;
    const sellerFaqActivationPath =
      `prisma/migrations/${sellerFaqActivationMigration}/migration.sql`;
    const listingDomainCandidatePaths = [
      listingDomainPreparationMigration,
      listingDomainActivationMigration,
      listingDomainFeaturedEligibilityCorrectionMigration,
      directMessageEmailOutboxMigration,
    ].map((migration) => `prisma/migrations/${migration}/migration.sql`).filter(
      (relative) => existsSync(path.join(root, relative)),
    );
    const userClerkLifecycleSyncPath =
      `prisma/migrations/${userClerkLifecycleSyncMigration}/migration.sql`;
    const commissionDomainCandidatePaths = [
      commissionDomainPreparationMigration,
      commissionDomainActivationMigration,
    ].map((migration) => `prisma/migrations/${migration}/migration.sql`);
    const adminAuditLogCandidatePaths = adminAuditLogCandidateMigrations.map(
      (migration) => `prisma/migrations/${migration}/migration.sql`,
    );
    const serviceReferenceLeastPrivilegePath =
      `prisma/migrations/${serviceReferenceLeastPrivilegeMigration}/migration.sql`;
    const emailServiceLeastPrivilegePath =
      `prisma/migrations/${emailServiceLeastPrivilegeMigration}/migration.sql`;
    const emailServiceLeastPrivilegeActivationPath =
      `prisma/migrations/${emailServiceLeastPrivilegeActivationMigration}/migration.sql`;
    const favoritePreparationPath =
      `prisma/migrations/${favoritePreparationMigration}/migration.sql`;
    const followPreparationPath =
      `prisma/migrations/${followPreparationMigration}/migration.sql`;
    const reviewVotePreparationPath =
      `prisma/migrations/${reviewVotePreparationMigration}/migration.sql`;
    const makerVerificationCandidatePaths = [
      makerVerificationPreparationMigration,
      makerVerificationActivationMigration,
    ].map((migration) => `prisma/migrations/${migration}/migration.sql`);
    const favoriteActivationPath =
      `prisma/migrations/${favoriteActivationMigration}/migration.sql`;
    const followActivationPath =
      `prisma/migrations/${followActivationMigration}/migration.sql`;
    const privateMessageAttachmentPath =
      "prisma/migrations/20261208010000_prepare_private_message_attachments/migration.sql";
    const privateMessageAttachmentsPresent = existsSync(path.join(root, privateMessageAttachmentPath));
    const sellerListPrivacyPath =
      `prisma/migrations/${sellerListPrivacyMigration}/migration.sql`;
    const sellerListPrivacyPresent = existsSync(path.join(root, sellerListPrivacyPath));
    const trackedPaths = [
      ...(privateMessageAttachmentsPresent ? [privateMessageAttachmentPath] : []),
      ...(lateReadProjectionsPresent ? lateReadProjectionPaths : []),
      ...shippingPaths,
      ...(sellerListPrivacyPresent ? [sellerListPrivacyPath] : []),
      ...heldPaths,
      ...sellerProfilePrivateBoundaryPaths,
      postRetirementRepairPath,
      blockedCheckoutRefundWitnessPath,
      ...supportRequestCandidatePaths,
      ...supportRequestCandidateTests.map((file) => `tests/${file}`),
      ...ownerTableCandidatePaths,
      ...ownerTableCandidateTests.map((file) => `tests/${file}`),
      emailDeliveryLedgerCandidatePath,
      ...emailDeliveryLedgerCandidateTests.map((file) => `tests/${file}`),
      emailProviderDeletionFencePath,
      emailProviderEligibilityFencePath,
      emailOutboxContractCorrectionPath,
      emailEligibilityLockOrderCorrectionPath,
      stockNotificationPreparationPath,
      blockPreparationPath,
      blockActivationPath,
      userReportPreparationPath,
      userReportActivationPath,
      sellerFaqPreparationPath,
      sellerFaqActivationPath,
      ...listingDomainCandidatePaths,
      userClerkLifecycleSyncPath,
      ...commissionDomainCandidatePaths,
      ...adminAuditLogCandidatePaths,
      serviceReferenceLeastPrivilegePath,
      emailServiceLeastPrivilegePath,
      emailServiceLeastPrivilegeActivationPath,
      favoritePreparationPath,
      followPreparationPath,
      reviewVotePreparationPath,
      ...makerVerificationCandidatePaths,
      favoriteActivationPath,
      followActivationPath,
      "prisma/schema.prisma",
      staffScript,
      grantAuditScript,
      runtimeProvisionScript,
    ];
    const hash = (relative) => createHash("sha256").update(readFileSync(path.join(root, relative))).digest("hex");
    const original = trackedPaths.map(hash);
    const catalogPath = "tests/user-authority-catalog.test.mjs";
    const catalogIndex = trackedPaths.indexOf(catalogPath);
    const scriptEnv = {
      PATH: process.env.PATH,
      RUNNER_TEMP: holding,
      GITHUB_ENV: path.join(holding, "github-env"),
    };
    for (const [name, expected] of shipping) {
      const source = `prisma/migrations/${name}/migration.sql`;
      assert.equal(hash(source), expected);
      const copy = path.join(holding, "database-full-chain-source/migrations", name);
      mkdirSync(copy, { recursive: true });
      cpSync(path.join(root, source), path.join(copy, "migration.sql"));
    }
    execFileSync("bash", ["-c", bashBody("Hold later shipping migrations during historical replay")], { cwd: root, env: scriptEnv });
    const recorded = readFileSync(scriptEnv.GITHUB_ENV, "utf8").match(/^HELD_SHIPPING_MIGRATIONS_DIR=(.+)$/mu);
    assert.ok(recorded && recorded[1].startsWith(holding + path.sep));
    scriptEnv.HELD_SHIPPING_MIGRATIONS_DIR = recorded[1];
    for (const [name, expected] of shipping) {
      assert.equal(existsSync(path.join(root, "prisma/migrations", name)), false);
      const held = path.join(recorded[1], name, "migration.sql");
      assert.equal(createHash("sha256").update(readFileSync(held)).digest("hex"), expected);
    }
    const sellerPublicTestHolding = path.join(
      holding,
      "seller-profile-public-candidate",
      "tests",
    );
    mkdirSync(sellerPublicTestHolding, { recursive: true });
    cpSync(
      path.join(root, "tests", "db-grant-inventory.test.mjs"),
      path.join(sellerPublicTestHolding, "db-grant-inventory.test.mjs"),
    );
    rmSync(path.join(root, "tests", "db-grant-inventory.test.mjs"));
    if (sellerListPrivacyPresent) {
      execFileSync("bash", ["-c", bashBody("Isolate seller-list privacy successor from historical release guards")], { cwd: root, env: scriptEnv });
    }
    if (privateMessageAttachmentsPresent) {
      execFileSync("bash", ["-c", bashBody("Isolate private message attachments from historical release guards")], { cwd: root, env: scriptEnv });
    }
    execFileSync("bash", ["-c", bashBody("Isolate email eligibility lock-order correction until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate email outbox contract correction until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate email provider/eligibility fence until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate email provider/account-deletion fence until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate SavedBlogPost RLS candidate until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate email delivery-ledger preparation until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate SupportRequest candidate until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate StockNotification preparation until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate Favorite source packages until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate Follow source packages until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate ReviewVote source packages until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate MakerVerification candidates until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate Block source packages until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate UserReport source packages until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate SellerFaq source packages until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate Listing domain source packages until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate Order seller payout ledger until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate User Clerk lifecycle sync until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate Commission domain source packages until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate AdminAuditLog candidates until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate service and reference least-privilege migration until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate email service least-privilege migration until historical release guards pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate AccountDeletionSideEffect claim-fence until its predecessors pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate post-retirement account-deletion repair until all predecessors pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate accumulated User access until its predecessors pass")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate SellerProfile private-boundary migration from historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Isolate blocked-checkout refund witness until immutable refund repair passes")], { cwd: root, env: scriptEnv });
    if (stockBytes) {
      const snapshot = path.join(holding, "database-full-chain-source/migrations", stockMigration);
      mkdirSync(snapshot, { recursive: true });
      cpSync(stockPath, path.join(snapshot, "migration.sql"));
      execFileSync("bash", ["-c", bashBody("Isolate catalog stock correction from historical release guards")], { cwd: root, env: scriptEnv });
      assert.equal(existsSync(stockPath), false);
      assert.deepEqual(readFileSync(path.join(holding, "catalog-in-stock/migration.sql")), stockBytes);
    }
    if (lateReadProjectionsPresent) {
      const snapshot = path.join(holding, "database-full-chain-source/migrations", refundHistory);
      mkdirSync(snapshot, { recursive: true });
      assert.equal(hash(refundHistoryPath), refundHistoryHash);
      cpSync(path.join(root, refundHistoryPath), path.join(snapshot, "migration.sql"));
      execFileSync("bash", ["-c", bashBody("Isolate usability read projections from historical release guards")], { cwd: root, env: scriptEnv });
      assert.equal(existsSync(path.dirname(path.join(root, refundHistoryPath))), false);
      assert.equal(hash("../runner/order-refund-history/migration.sql"), refundHistoryHash);
      assert.equal(existsSync(path.join(root, "prisma/migrations", shopRemoval)), false,
        "the shop removal successor must be isolated");
      assert.equal(hash("../runner/shop-update-removal/migration.sql"),
        "bed6510fe73a95357a993dca15eea6fa10ed65f23d9698ef15a36e36d3ab97eb");
    }
    if (sellerListPrivacyPresent) {
      assert.equal(existsSync(path.join(root, sellerListPrivacyPath)), false);
    }
    if (lateReadProjectionsPresent) {
      assert.ok(lateReadProjectionPaths.every((relative) => !existsSync(path.join(root, relative))));
    }
    assert.ok(heldPaths.every((relative) => !existsSync(path.join(root, relative))));
    assert.ok(sellerProfilePrivateBoundaryPaths.every((relative) => !existsSync(path.join(root, relative))));
    assert.equal(existsSync(path.join(root, postRetirementRepairPath)), false);
    assert.equal(existsSync(path.join(root, blockedCheckoutRefundWitnessPath)), false);
    assert.equal(
      existsSync(path.join(root, "prisma", "migrations", orderSellerPayoutLedgerMigration)),
      false,
    );
    assert.equal(
      existsSync(path.join(root, "prisma", "migrations", userClerkLifecycleSyncMigration)),
      false,
    );
    assert.ok(supportRequestCandidatePaths.every(
      (relative) => !existsSync(path.join(root, relative)),
    ));
    assert.ok(supportRequestCandidateTests.every(
      (file) => !existsSync(path.join(root, "tests", file)),
    ));
    assert.ok(ownerTableCandidatePaths.every(
      (relative) => !existsSync(path.join(root, relative)),
    ));
    assert.ok(ownerTableCandidateTests.every(
      (file) => !existsSync(path.join(root, "tests", file)),
    ));
    assert.equal(existsSync(path.join(root, emailDeliveryLedgerCandidatePath)), false);
    assert.equal(existsSync(path.join(root, emailProviderDeletionFencePath)), false);
    assert.equal(existsSync(path.join(root, emailProviderEligibilityFencePath)), false);
    assert.equal(existsSync(path.join(root, emailOutboxContractCorrectionPath)), false);
    assert.equal(existsSync(path.join(root, emailEligibilityLockOrderCorrectionPath)), false);
    assert.equal(existsSync(path.join(root, stockNotificationPreparationPath)), false);
    assert.equal(existsSync(path.join(root, blockPreparationPath)), false);
    assert.equal(existsSync(path.join(root, blockActivationPath)), false);
    assert.equal(existsSync(path.join(root, userReportPreparationPath)), false);
    assert.equal(existsSync(path.join(root, userReportActivationPath)), false);
    assert.equal(existsSync(path.join(root, sellerFaqPreparationPath)), false);
    assert.equal(existsSync(path.join(root, sellerFaqActivationPath)), false);
    assert.ok(listingDomainCandidatePaths.every(
      (relative) => !existsSync(path.join(root, relative)),
    ));
    assert.ok(commissionDomainCandidatePaths.every(
      (relative) => !existsSync(path.join(root, relative)),
    ));
    assert.ok(adminAuditLogCandidatePaths.every(
      (relative) => !existsSync(path.join(root, relative)),
    ));
    assert.equal(existsSync(path.join(root, serviceReferenceLeastPrivilegePath)), false);
    assert.equal(existsSync(path.join(root, emailServiceLeastPrivilegePath)), false);
    assert.equal(
      existsSync(path.join(root, emailServiceLeastPrivilegeActivationPath)),
      false,
    );
    assert.equal(existsSync(path.join(root, favoritePreparationPath)), false);
    assert.equal(existsSync(path.join(root, followPreparationPath)), false);
    assert.equal(existsSync(path.join(root, reviewVotePreparationPath)), false);
    assert.ok(makerVerificationCandidatePaths.every(
      (relative) => !existsSync(path.join(root, relative)),
    ));
    assert.equal(existsSync(path.join(root, favoriteActivationPath)), false);
    assert.equal(existsSync(path.join(root, followActivationPath)), false);
    assert.ok(emailDeliveryLedgerCandidateTests.every(
      (file) => !existsSync(path.join(root, "tests", file)),
    ));
    const historicalStaff = readFileSync(path.join(root, staffScript), "utf8");
    assert.doesNotMatch(historicalStaff, /grainline_user_staff_/);
    assert.equal(execFileSync("git", ["hash-object", staffScript], { cwd: root, env: { PATH: process.env.PATH }, encoding: "utf8" }).trim(), historicalStaffBlob);
    const heldFunctions = USER_AUTHORITY_GROUPS
      .filter(({ migration }) => migrations.includes(migration) &&
        migration !== "20261007155000_correct_user_clerk_identity_placeholder")
      .flatMap(({ functions }) => functions.map(({ name }) => name));
    const historical = deriveGrantInventory(root);
    assert.deepEqual(
      heldFunctions.filter((name) => historical.functions.includes(name)),
      [],
    );
    mkdirSync(path.join(holding, "user-staff-admin-labels"));
    mkdirSync(path.join(holding, "user-follower-authority"));
    execFileSync("bash", ["-c", bashBody("Prepare SellerProfile public predecessor schema for historical audit replay")], { cwd: root, env: scriptEnv });
    execFileSync(
      path.join(holding, "seller-profile-public-candidate", "with-predecessor-schema.sh"),
      [
        "bash",
        "-c",
        'test "$(git hash-object prisma/schema.prisma)" = 8a28e26d614771b9ce0a2febf8bc8a717b3ed1b9',
      ],
      { cwd: root, env: scriptEnv },
    );
    assert.equal(hash("prisma/schema.prisma"), original[trackedPaths.indexOf("prisma/schema.prisma")]);
    execFileSync("bash", ["-c", bashBody("Restore accumulated User access source package")], { cwd: root, env: scriptEnv });
    assert.equal(
      execFileSync("git", ["hash-object", staffScript], { cwd: root, env: { PATH: process.env.PATH }, encoding: "utf8" }).trim(),
      sellerProfilePredecessorStaffBlob,
    );
    assert.equal(
      execFileSync("git", ["hash-object", grantAuditScript], { cwd: root, env: { PATH: process.env.PATH }, encoding: "utf8" }).trim(),
      sellerProfilePredecessorGrantAuditBlob,
    );
    assert.equal(
      execFileSync("git", ["hash-object", runtimeProvisionScript], { cwd: root, env: { PATH: process.env.PATH }, encoding: "utf8" }).trim(),
      sellerProfilePredecessorRuntimeProvisionBlob,
    );
    assert.ok(existsSync(path.join(holding, "seller-profile-private-boundary", "provision-order-staff-read-role.sql")));
    assert.ok(existsSync(path.join(holding, "seller-profile-private-boundary", "audit-runtime-db-grants.mjs")));
    assert.ok(existsSync(path.join(holding, "seller-profile-private-boundary", "provision-runtime-db-role.sql")));
    assert.equal(existsSync(path.join(root, `prisma/migrations/${enableMigration}`)), false);
    assert.equal(existsSync(path.join(root, `prisma/migrations/${forceMigration}`)), false);
    execFileSync("bash", ["-c", bashBody("Restore User policyless ENABLE source package")], { cwd: root, env: scriptEnv });
    assert.equal(existsSync(path.join(root, `prisma/migrations/${forceMigration}`)), false);
    execFileSync(process.execPath, ["--test", "tests/db-grant-inventory.test.mjs"], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        LISTING_DOMAIN_PREPARATION_MIGRATION_PATH: path.join(
          holding,
          "listing-domain",
          "migrations",
          listingDomainPreparationMigration,
          "migration.sql",
        ),
      },
      stdio: "pipe",
    });
    execFileSync("bash", ["-c", bashBody("Restore User policyless FORCE source package")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore SellerProfile private-boundary migration after all predecessors")], { cwd: root, env: scriptEnv });
    assert.equal(existsSync(path.join(root, postRetirementRepairPath)), false);
    execFileSync("bash", ["-c", bashBody("Restore post-retirement account-deletion repair after all predecessors")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore blocked-checkout refund witness after immutable refund repair")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore SupportRequest candidate after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore StockNotification preparation after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore Favorite source packages after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore Follow source packages after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore ReviewVote source packages after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore MakerVerification candidates after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore Block source packages after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore UserReport source packages after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore SellerFaq source packages after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore Listing domain source packages after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore Order seller payout ledger after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore User Clerk lifecycle sync after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore Commission domain source packages after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore AdminAuditLog candidates after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore service and reference least-privilege migration after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore email service least-privilege migration after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore SavedBlogPost RLS candidate after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore email delivery-ledger preparation after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore email provider/account-deletion fence after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore email provider/eligibility fence after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore email outbox contract correction after historical release guards")], { cwd: root, env: scriptEnv });
    execFileSync("bash", ["-c", bashBody("Restore email eligibility lock-order correction after historical release guards")], { cwd: root, env: scriptEnv });
    if (lateReadProjectionsPresent) {
      execFileSync("bash", ["-c", bashBody("Restore usability read projections after historical release guards")], { cwd: root, env: scriptEnv });
      assert.equal(hash(refundHistoryPath), refundHistoryHash);
      assert.equal(existsSync(path.join(holding, "order-refund-history")), false);
      assert.equal(hash(`prisma/migrations/${shopRemoval}/migration.sql`),
        "bed6510fe73a95357a993dca15eea6fa10ed65f23d9698ef15a36e36d3ab97eb");
    }
    if (stockBytes) {
      execFileSync("bash", ["-c", bashBody("Restore catalog stock correction after historical release guards")], { cwd: root, env: scriptEnv });
      assert.deepEqual(readFileSync(stockPath), stockBytes);
      assert.equal(existsSync(path.join(holding, "catalog-in-stock")), false);
    }
    if (privateMessageAttachmentsPresent) {
      execFileSync("bash", ["-c", bashBody("Restore private message attachments after historical release guards")], { cwd: root, env: scriptEnv });
    }
    if (sellerListPrivacyPresent) {
      execFileSync("bash", ["-c", bashBody("Restore seller-list privacy successor after historical release guards")], { cwd: root, env: scriptEnv });
    }
    execFileSync("bash", ["-c", bashBody("Restore shipping migration sources after historical replay")], { cwd: root, env: scriptEnv });
    for (const [name] of shipping) {
      assert.equal(existsSync(path.join(scriptEnv.HELD_SHIPPING_MIGRATIONS_DIR, name)), false);
    }
    for (const [index, relative] of trackedPaths.entries()) {
      if (relative !== catalogPath) assert.equal(hash(relative), original[index], relative);
    }
    assert.equal(
      execFileSync("git", ["hash-object", catalogPath], { cwd: root, env: { PATH: process.env.PATH }, encoding: "utf8" }).trim(),
      "ac17d95ad53501515550b2bb967eb5a149f094d9",
    );
    assert.equal(
      createHash("sha256").update(readFileSync(path.join(holding, "user-staff-admin-labels", "user-authority-catalog-test"))).digest("hex"),
      original[catalogIndex],
    );
    assert.equal(
      execFileSync("git", ["hash-object", path.join(holding, "user-follower-authority", "user-authority-catalog-test")], { cwd: root, env: { PATH: process.env.PATH }, encoding: "utf8" }).trim(),
      historicalStaffCatalogBlob,
    );
    assert.match(readFileSync(path.join(root, staffScript), "utf8"), /grainline_user_staff_directory_page/);
    const restored = deriveGrantInventory(root);
    assert.ok(heldFunctions.every((name) => restored.functions.includes(name)));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
