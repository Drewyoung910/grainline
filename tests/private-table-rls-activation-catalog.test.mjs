import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  PRIVATE_TABLE_RLS_ACTIVATION_CONFIRMATION,
  privateTablePreparationMigrationOverride,
  privateTableRlsActivation,
  privateTableRlsActivationLaterPendingMigrations,
  privateTableRlsActivationLaterSourceMigrations,
  privateTableRlsActivationMigrationOverride,
  privateTableRlsActivationReleaseIds,
  verifyPrivateTableRlsActivationSource,
} from "../scripts/private-table-rls-activation-catalog.mjs";
import {
  assertReviewedMigrationTail,
} from "../scripts/assert-reviewed-migration-tail.mjs";

const releaseId = "maker_verification_v1";
const release = privateTableRlsActivation(releaseId);
const verified = verifyPrivateTableRlsActivationSource(releaseId);

function reviewedMigrationTailOptions(env) {
  const migrationsDir = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR
    ?.trim();
  return migrationsDir ? { env, migrationsDir } : { env };
}

test("catalog byte-seals the combined policyless activation and rollback", () => {
  assert.equal(
    PRIVATE_TABLE_RLS_ACTIVATION_CONFIRMATION,
    "activate-reviewed-private-table-rls",
  );
  assert.equal(release.table, "MakerVerification");
  assert.equal(
    release.minimumCompatibleAppCommit,
    "0c0e9e67081c2ad7b27d97bc3f5956ecd2090549",
  );
  assert.equal(release.preparation.table, release.table);
  assert.equal(release.mode, "policyless_combined_enable_force");
  assert.deepEqual(release.policies, []);
  assert.deepEqual(release.predecessorRuntimePrivileges, [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
  ]);
  assert.deepEqual(release.activatedRuntimePrivileges, []);
  assert.deepEqual(release.activatedStaffPrivileges, []);
  assert.deepEqual(release.activatedPublicPrivileges, []);
  assert.equal(verified.migrationDigest, release.migrationSha256);
  assert.equal(verified.rollbackDigest, release.rollbackSha256);
  assert.throws(
    () => verifyPrivateTableRlsActivationSource("unreviewed_release"),
    /release id is not reviewed/u,
  );
});

test("catalog orders and byte-seals the owner social verification activation batch", () => {
  const releaseIds = privateTableRlsActivationReleaseIds(
    "owner_social_verification_v1",
  );
  assert.deepEqual(releaseIds, [
    "favorite_v1",
    "follow_v1",
    "review_vote_v1",
    "maker_verification_v1",
  ]);
  const releases = releaseIds.map((id) => privateTableRlsActivation(id));
  assert.deepEqual(releases.map((entry) => entry.table), [
    "Favorite",
    "Follow",
    "ReviewVote",
    "MakerVerification",
  ]);
  assert.deepEqual(releases.map((entry) => entry.policies.length), [2, 0, 1, 0]);
  assert.deepEqual(releases.map((entry) => entry.activatedRuntimePrivileges), [
    ["SELECT", "DELETE"],
    [],
    ["SELECT"],
    [],
  ]);
  assert.deepEqual(releases[1]?.functionChanges.retained, [
    {
      name: "grainline_user_follower_notification_page",
      arguments: "text, text, integer",
      sourceMd5: "471b1caf9907d6d370ec1cb8ea5aa718",
      securityDefiner: true,
      predecessorExecuteRole: "runtime",
      activatedExecuteRole: "none",
    },
  ]);
  for (const id of releaseIds) {
    const entry = verifyPrivateTableRlsActivationSource(id);
    assert.equal(entry.migrationDigest, entry.release.migrationSha256);
    assert.equal(entry.rollbackDigest, entry.release.rollbackSha256);
  }
});

test("catalog pins the exact reviewed suffix after the block/report/FAQ batch", () => {
  assert.deepEqual(
    privateTableRlsActivationLaterPendingMigrations(
      "block_report_seller_faq_v1",
    ),
    [
      "20261101020000_narrow_service_reference_runtime_privileges",
      "20261101080000_prepare_email_service_least_privilege",
    ],
  );
  assert.deepEqual(
    privateTableRlsActivationLaterPendingMigrations("favorite_v1"),
    [],
  );
});

test("AdminAuditLog separates later repository sources from later pending migrations", () => {
  const laterSources = [
    "20261102050000_prepare_listing_domain_authorities",
    "20261102060000_activate_listing_domain_rls",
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
  ];
  assert.deepEqual(
    privateTableRlsActivationLaterSourceMigrations("admin_audit_log_v1"),
    laterSources,
  );
  assert.deepEqual(
    privateTableRlsActivationLaterPendingMigrations("admin_audit_log_v1"),
    [],
  );
  assert.deepEqual(
    assertReviewedMigrationTail(reviewedMigrationTailOptions({
      REVIEWED_RELEASE_MIGRATIONS:
        "20261102020000_activate_admin_audit_log_rls",
      REVIEWED_LATER_MIGRATION_SOURCES: laterSources.join(","),
    })),
    { releaseMigrationCount: 1, laterMigrationCount: laterSources.length },
  );
  const cliEnvironment = {
    ...process.env,
    PRIVATE_TABLE_RLS_ACTIVATION_RELEASE_ID: "admin_audit_log_v1",
  };
  assert.equal(
    execFileSync(
      process.execPath,
      ["scripts/private-table-rls-activation-catalog.mjs", "--later-source-migrations"],
      { encoding: "utf8", env: cliEnvironment },
    ),
    `${laterSources.join("\n")}\n`,
  );
  assert.equal(
    execFileSync(
      process.execPath,
      ["scripts/private-table-rls-activation-catalog.mjs", "--later-pending-migrations"],
      { encoding: "utf8", env: cliEnvironment },
    ),
    "",
  );
});

test("Commission activation treats later corrections as source-only tail", () => {
  assert.deepEqual(
    privateTableRlsActivationLaterSourceMigrations("commission_domain_v1"),
    [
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
    ],
  );
  assert.deepEqual(
    privateTableRlsActivationLaterPendingMigrations("commission_domain_v1"),
    [],
  );
});

test("every dispatch selection pins its exact current repository source tail", () => {
  for (const selectionId of [
    "favorite_v1",
    "follow_v1",
    "review_vote_v1",
    "maker_verification_v1",
    "admin_audit_log_v1",
    "owner_social_verification_v1",
    "block_report_seller_faq_v1",
    "listing_domain_v1",
    "commission_domain_v1",
  ]) {
    const releaseMigrations = privateTableRlsActivationReleaseIds(selectionId)
      .map((id) => privateTableRlsActivation(id).migration);
    const laterSources = privateTableRlsActivationLaterSourceMigrations(
      selectionId,
    );
    assert.doesNotThrow(
      () => assertReviewedMigrationTail(reviewedMigrationTailOptions({
        REVIEWED_RELEASE_MIGRATIONS: releaseMigrations.join(","),
        REVIEWED_LATER_MIGRATION_SOURCES: laterSources.join(","),
      })),
      selectionId,
    );
  }
});

test("Listing activation pins an ancestral compatible application", () => {
  const listing = privateTableRlsActivation("listing_domain_v1");
  assert.equal(
    listing.minimumCompatibleAppCommit,
    "5a10c0df3282ec400ca6785922aceab11d4e7ed9",
  );
  assert.doesNotThrow(() => execFileSync(
    "git",
    [
      "merge-base",
      "--is-ancestor",
      listing.minimumCompatibleAppCommit,
      "HEAD",
    ],
    { stdio: "pipe" },
  ));
});

test("Commission activation binds both tables and exact predecessor retirements", () => {
  const commission = privateTableRlsActivation("commission_domain_v1");
  const source = verifyPrivateTableRlsActivationSource("commission_domain_v1");
  assert.deepEqual(commission.tables, ["CommissionRequest", "CommissionInterest"]);
  assert.equal(commission.mode, "policyless_domain_combined_enable_force");
  assert.deepEqual(commission.policies, []);
  assert.deepEqual(
    commission.functionChanges.retained.map((entry) => ({
      identity: `${entry.name}(${entry.arguments.replace(/,\s+/gu, ",")})`,
      before: entry.predecessorExecuteRole,
      after: entry.activatedExecuteRole,
    })),
    [
      {
        identity: "grainline_message_create_commission_interest(text,text,text,text,text)",
        before: "runtime",
        after: "none",
      },
      {
        identity: "grainline_direct_upload_sync_commission_request(text,text)",
        before: "runtime",
        after: "none",
      },
      {
        identity: "grainline_seller_service_commission_interest_targets(text,integer)",
        before: "runtime",
        after: "none",
      },
    ],
  );
  assert.equal(source.migrationDigest, commission.migrationSha256);
  assert.equal(source.rollbackDigest, commission.rollbackSha256);
});

test("catalog byte-seals AdminAuditLog and every FORCE-crossing authority", () => {
  const audit = privateTableRlsActivation("admin_audit_log_v1");
  const source = verifyPrivateTableRlsActivationSource("admin_audit_log_v1");
  assert.equal(audit.table, "AdminAuditLog");
  assert.equal(audit.mode, "policyless_combined_enable_force");
  assert.equal(
    audit.minimumCompatibleAppCommit,
    "0350b1c47e884b6da900136c81c05a4d7bb49435",
  );
  assert.equal(audit.preparation.functions.length, 16);
  assert.equal(audit.preparation.retainedFunctions.length, 23);
  assert.deepEqual(
    audit.reviewedSuccessorFunctions.map((entry) => entry.name),
    [
      "grainline_seller_staff_listing_review_transition",
      "grainline_seller_staff_listing_remove_transition",
      "grainline_seller_staff_listing_undo_transition",
    ],
  );
  assert.deepEqual(audit.activatedRuntimePrivileges, []);
  assert.deepEqual(audit.activatedStaffPrivileges, []);
  assert.deepEqual(audit.activatedAccountDeletionPrivileges, []);
  assert.equal(audit.companionAuthority.table, "AccountDeletionSideEffect");
  assert.deepEqual(audit.companionAuthority.predecessorPrivileges, [
    "SELECT", "INSERT", "UPDATE", "DELETE",
  ]);
  assert.deepEqual(audit.companionAuthority.activatedPrivileges, [
    "SELECT", "INSERT", "DELETE",
  ]);
  assert.deepEqual(
    audit.companionAuthority.activatedPolicies.map((policy) => policy.command),
    ["r", "a", "d"],
  );
  assert.deepEqual(
    audit.functionChanges.inPlaceReplacements.map((entry) => entry.name),
    [
      "grainline_account_deletion_side_effect_complete",
      "grainline_admin_audit_account_deletion_candidates",
      "grainline_admin_audit_account_deletion_redaction_plans_enqueue",
      "grainline_admin_audit_account_deletion_redaction_apply",
    ],
  );
  const completion = audit.functionChanges.inPlaceReplacements[0];
  assert.deepEqual(completion.executeRoles, ["account_deletion"]);
  assert.equal(
    completion.predecessorMigrationPathEnv,
    "ACCOUNT_DELETION_CLAIM_FENCE_PREPARATION_MIGRATION_PATH",
  );
  assert.match(completion.predecessorMigrationSha256, /^[0-9a-f]{64}$/u);
  assert.match(completion.predecessorSourceSha256, /^[0-9a-f]{64}$/u);
  assert.equal(
    source.inPlacePredecessorSources.has(completion.name),
    true,
  );
  assert.equal(source.activeFunctionSources.has(completion.name), true);
  assert.equal(source.migrationDigest, audit.migrationSha256);
  assert.equal(source.rollbackDigest, audit.rollbackSha256);
});

test("AdminAuditLog source verification follows staged paths outside the checkout", () => {
  const audit = verifyPrivateTableRlsActivationSource("admin_audit_log_v1");
  const completion = audit.release.functionChanges.inPlaceReplacements[0];
  const predecessorPath = path.resolve(
    process.env[completion.predecessorMigrationPathEnv]?.trim()
      || completion.predecessorMigrationPath,
  );
  const isolatedRoot = mkdtempSync(
    path.join(tmpdir(), "grainline-admin-audit-staged-"),
  );
  const isolatedRollbackPath = path.join(
    isolatedRoot,
    audit.release.rollbackPath,
  );
  const staged = {
    ADMIN_AUDIT_LOG_PREPARATION_MIGRATION_PATH:
      audit.preparation.migrationPath,
    ADMIN_AUDIT_LOG_RLS_ACTIVATION_MIGRATION_PATH:
      audit.migrationPath,
    ACCOUNT_DELETION_CLAIM_FENCE_PREPARATION_MIGRATION_PATH:
      predecessorPath,
  };
  const previous = new Map();

  try {
    mkdirSync(path.dirname(isolatedRollbackPath), { recursive: true });
    copyFileSync(audit.rollbackPath, isolatedRollbackPath);
    for (const [name, value] of Object.entries(staged)) {
      previous.set(name, process.env[name]);
      process.env[name] = value;
    }

    const isolated = verifyPrivateTableRlsActivationSource(
      "admin_audit_log_v1",
      isolatedRoot,
    );
    assert.equal(
      isolated.preparation.migrationPath,
      staged.ADMIN_AUDIT_LOG_PREPARATION_MIGRATION_PATH,
    );
    assert.equal(
      isolated.migrationPath,
      staged.ADMIN_AUDIT_LOG_RLS_ACTIVATION_MIGRATION_PATH,
    );
    assert.equal(
      isolated.inPlacePredecessorSources.get(completion.name),
      audit.inPlacePredecessorSources.get(completion.name),
    );
  } finally {
    for (const name of Object.keys(staged)) {
      const value = previous.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(isolatedRoot, { recursive: true, force: true });
  }
});

test("batch source verification prefers each release's staged paths", () => {
  const sourceByRelease = Object.fromEntries(
    privateTableRlsActivationReleaseIds("owner_social_verification_v1")
      .map((id) => [id, verifyPrivateTableRlsActivationSource(id)]),
  );
  const previous = new Map();
  const staged = {
    FAVORITE_PREPARATION_MIGRATION_PATH:
      sourceByRelease.favorite_v1.preparation.migrationPath,
    FAVORITE_RLS_ACTIVATION_MIGRATION_PATH:
      sourceByRelease.favorite_v1.migrationPath,
    FOLLOW_PREPARATION_MIGRATION_PATH:
      sourceByRelease.follow_v1.preparation.migrationPath,
    FOLLOW_RLS_ACTIVATION_MIGRATION_PATH:
      sourceByRelease.follow_v1.migrationPath,
    REVIEW_VOTE_PREPARATION_MIGRATION_PATH:
      sourceByRelease.review_vote_v1.preparation.migrationPath,
    REVIEW_VOTE_RLS_ACTIVATION_MIGRATION_PATH:
      sourceByRelease.review_vote_v1.migrationPath,
    MAKER_VERIFICATION_PREPARATION_MIGRATION_PATH:
      sourceByRelease.maker_verification_v1.preparation.migrationPath,
    MAKER_VERIFICATION_ACTIVATION_MIGRATION_PATH:
      sourceByRelease.maker_verification_v1.migrationPath,
    PRIVATE_TABLE_PREPARATION_MIGRATION_PATH:
      sourceByRelease.maker_verification_v1.preparation.migrationPath,
    PRIVATE_TABLE_RLS_ACTIVATION_MIGRATION_PATH:
      sourceByRelease.maker_verification_v1.migrationPath,
  };

  try {
    for (const [name, value] of Object.entries(staged)) {
      previous.set(name, process.env[name]);
      process.env[name] = value;
    }
    for (const id of privateTableRlsActivationReleaseIds(
      "owner_social_verification_v1",
    )) {
      const entry = verifyPrivateTableRlsActivationSource(id);
      assert.equal(entry.migrationDigest, entry.release.migrationSha256);
      assert.equal(
        entry.preparation.digest,
        entry.preparation.release.migrationSha256,
      );
    }
    assert.equal(
      privateTablePreparationMigrationOverride("favorite_v1"),
      staged.FAVORITE_PREPARATION_MIGRATION_PATH,
    );
    assert.equal(
      privateTableRlsActivationMigrationOverride("review_vote_v1"),
      staged.REVIEW_VOTE_RLS_ACTIVATION_MIGRATION_PATH,
    );
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("catalog binds all prepared operations into the activation preflight", () => {
  const activation = readFileSync(verified.migrationPath, "utf8");
  assert.equal(release.preparation.functions.length, 13);
  for (const entry of release.preparation.functions) {
    const argumentsLiteral = entry.arguments.replace(/,\s+/gu, ",");
    assert.match(
      activation,
      new RegExp(
        `'public\\.${entry.name}\\(${argumentsLiteral.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\)'::pg_catalog\\.regprocedure`,
        "u",
      ),
    );
  }
  assert.match(activation, /current_user <> session_user/u);
  assert.match(activation, /role_state\.rolinherit/u);
  assert.match(activation, /owner_role\.rolsuper OR owner_role\.rolbypassrls/u);
});

test("activation and rollback retain one-table, no-policy boundaries", () => {
  const activation = readFileSync(verified.migrationPath, "utf8");
  const rollback = readFileSync(verified.rollbackPath, "utf8");
  assert.deepEqual(
    [...activation.matchAll(/\b(?:ALTER|LOCK)\s+TABLE\s+public\."([^"]+)"/gu)]
      .map((match) => match[1]),
    ["MakerVerification", "MakerVerification", "MakerVerification"],
  );
  assert.deepEqual(
    [...rollback.matchAll(/\b(?:ALTER|LOCK)\s+TABLE\s+public\."([^"]+)"/gu)]
      .map((match) => match[1]),
    ["MakerVerification", "MakerVerification", "MakerVerification"],
  );
  assert.doesNotMatch(activation, /CREATE\s+POLICY/iu);
  assert.doesNotMatch(rollback, /CREATE\s+POLICY/iu);
  assert.doesNotMatch(activation, /DROP\s+(?:TABLE|COLUMN|FUNCTION|TRIGGER)/iu);
  assert.doesNotMatch(rollback, /DROP\s+(?:TABLE|COLUMN|FUNCTION|TRIGGER)/iu);
});

test("catalog verifies isolated migration candidates through generic path overrides", () => {
  const isolatedRoot = mkdtempSync(
    path.join(tmpdir(), "grainline-private-table-activation-"),
  );
  const rollbackPath = path.join(isolatedRoot, release.rollbackPath);
  const previousPreparationPath =
    process.env.PRIVATE_TABLE_PREPARATION_MIGRATION_PATH;
  const previousActivationPath =
    process.env.PRIVATE_TABLE_RLS_ACTIVATION_MIGRATION_PATH;
  const previousMakerPreparationPath =
    process.env.MAKER_VERIFICATION_PREPARATION_MIGRATION_PATH;
  const previousMakerActivationPath =
    process.env.MAKER_VERIFICATION_ACTIVATION_MIGRATION_PATH;

  try {
    mkdirSync(path.dirname(rollbackPath), { recursive: true });
    copyFileSync(verified.rollbackPath, rollbackPath);
    delete process.env.MAKER_VERIFICATION_PREPARATION_MIGRATION_PATH;
    delete process.env.MAKER_VERIFICATION_ACTIVATION_MIGRATION_PATH;
    process.env.PRIVATE_TABLE_PREPARATION_MIGRATION_PATH =
      verified.preparation.migrationPath;
    process.env.PRIVATE_TABLE_RLS_ACTIVATION_MIGRATION_PATH =
      verified.migrationPath;

    const isolated = verifyPrivateTableRlsActivationSource(
      releaseId,
      isolatedRoot,
    );
    assert.equal(
      isolated.preparation.migrationPath,
      verified.preparation.migrationPath,
    );
    assert.equal(isolated.migrationPath, verified.migrationPath);
  } finally {
    if (previousPreparationPath === undefined) {
      delete process.env.PRIVATE_TABLE_PREPARATION_MIGRATION_PATH;
    } else {
      process.env.PRIVATE_TABLE_PREPARATION_MIGRATION_PATH =
        previousPreparationPath;
    }
    if (previousActivationPath === undefined) {
      delete process.env.PRIVATE_TABLE_RLS_ACTIVATION_MIGRATION_PATH;
    } else {
      process.env.PRIVATE_TABLE_RLS_ACTIVATION_MIGRATION_PATH =
        previousActivationPath;
    }
    if (previousMakerPreparationPath === undefined) {
      delete process.env.MAKER_VERIFICATION_PREPARATION_MIGRATION_PATH;
    } else {
      process.env.MAKER_VERIFICATION_PREPARATION_MIGRATION_PATH =
        previousMakerPreparationPath;
    }
    if (previousMakerActivationPath === undefined) {
      delete process.env.MAKER_VERIFICATION_ACTIVATION_MIGRATION_PATH;
    } else {
      process.env.MAKER_VERIFICATION_ACTIVATION_MIGRATION_PATH =
        previousMakerActivationPath;
    }
    rmSync(isolatedRoot, { recursive: true, force: true });
  }
});
