import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import yaml from "js-yaml";
import { listingDomainPreparationMigrationPath } from "./helpers/listing-domain-preparation-migration-path.mjs";

import {
  PRIVATE_TABLE_PREPARATION_CONFIRMATION,
  functionSourceFromMigration,
  privateTablePreparation,
  privateTablePreparationLaterPendingMigrations,
  privateTablePreparationReleaseIds,
  verifyPrivateTablePreparationSource,
} from "../scripts/private-table-preparation-catalog.mjs";
import {
  REVIEWED_MANUALLY_APPLIED_MIGRATIONS,
  isReviewedSuccessfulMigration,
} from "../scripts/reviewed-manually-applied-migrations.mjs";
import {
  inspectPrivateTablePreparationProduction,
  preparationMarkersAreAbsent,
} from "../scripts/private-table-preparation-production-inspect.mjs";

const releaseId = "support_request_v1";
const release = privateTablePreparation(releaseId);
const verified = verifyPrivateTablePreparationSource(releaseId);
const workflow = readFileSync(
  ".github/workflows/private-table-preparation-production.yml",
  "utf8",
);
const parsed = yaml.load(workflow, { schema: yaml.JSON_SCHEMA });
const bindingScript = parsed.jobs.prepare.steps.find(
  (step) => step.name === "Bind preparation to exact main and every exact-main push workflow",
).with.script;
const ownerWriteBindingScript = parsed.jobs.prepare.steps.find(
  (step) => step.name === "Reconfirm exact main at the owner-write boundary",
).with.script;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function exactPushRuns(sha, conclusion = "success") {
  return [
    [201, "CI", ".github/workflows/ci.yml"],
    [202, "Conversation and Message RLS FORCE Proof", ".github/workflows/conversation-message-force-proof.yml"],
    [203, "Notification RLS FORCE Proof", ".github/workflows/notification-rls-ephemeral-proof.yml"],
    [204, "Account deletion worker bootstrap proof", ".github/workflows/account-deletion-worker-bootstrap-proof.yml"],
    [205, "Order staff bootstrap proof", ".github/workflows/order-staff-bootstrap-proof.yml"],
    [206, "Order paid repair lock proof", ".github/workflows/order-paid-repair-lock-proof.yml"],
    [207, "Order account deletion concurrency proof", ".github/workflows/order-account-deletion-concurrency-proof.yml"],
  ].map(([id, name, path]) => ({
    id,
    name,
    path,
    event: "push",
    head_branch: "main",
    head_sha: sha,
    status: "completed",
    conclusion: path === ".github/workflows/order-staff-bootstrap-proof.yml"
      ? conclusion
      : "success",
  }));
}

async function runBinding(auxiliaryConclusion = "success") {
  const sha = "a".repeat(40);
  const listWorkflowRunsForRepo = () => {};
  const github = {
    rest: {
      repos: { getBranch: async () => ({ data: { commit: { sha } } }) },
      actions: {
        getWorkflowRun: async () => ({ data: {
          name: "CI",
          path: ".github/workflows/ci.yml",
          event: "push",
          head_branch: "main",
          head_sha: sha,
          status: "completed",
          conclusion: "success",
        } }),
        listWorkflowRunsForRepo,
      },
    },
    paginate: async (method) => {
      assert.equal(method, listWorkflowRunsForRepo);
      return exactPushRuns(sha, auxiliaryConclusion);
    },
  };
  await new AsyncFunction("github", "context", "process", bindingScript)(
    github,
    { sha, repo: { owner: "test", repo: "grainline" } },
    { env: { REVIEWED_RELEASE_COMMIT: sha, REVIEWED_MAIN_CI_RUN_ID: "101" } },
  );
}

async function runOwnerWriteBinding(mainSha = "a".repeat(40)) {
  const sha = "a".repeat(40);
  const github = {
    rest: {
      repos: { getBranch: async () => ({ data: { commit: { sha: mainSha } } }) },
    },
  };
  return new AsyncFunction(
    "github",
    "context",
    "process",
    ownerWriteBindingScript,
  )(github, { repo: { owner: "owner", repo: "repo" }, sha }, {
    env: { REVIEWED_RELEASE_COMMIT: sha },
  });
}

function acceptedMigration(candidateRelease = release) {
  return {
    migration_name: candidateRelease.migration,
    checksum: candidateRelease.migrationSha256,
    finished_at: "2026-10-23T12:00:00.000Z",
    rolled_back_at: null,
    applied_steps_count: 1,
  };
}

function fakeClientClass({
  ledgerApplied,
  schemaApplied,
  partial = false,
  candidateRelease = release,
  candidateVerified = verified,
}) {
  return class FakeClient {
    async connect() {}
    async end() {}

    async query(statement, parameters = []) {
      const sql = String(statement);
      if (/^(?:BEGIN|COMMIT|ROLLBACK)/u.test(sql.trim())) return { rows: [] };
      if (sql.includes("current_database() AS database_name")) {
        const tables = Array.isArray(parameters[0])
          ? parameters[0]
          : [String(parameters[0] ?? `public."${candidateRelease.table}"`)
            .match(/"([^"]+)"$/u)?.[1] ?? candidateRelease.table];
        return { rows: tables.map((table) => ({
          table_name: table,
          database_name: "grainline",
          current_user_name: "neondb_owner",
          session_user_name: "neondb_owner",
          table_owner_name: "neondb_owner",
          owner_bypasses_rls: true,
          rls_enabled: false,
          rls_forced: false,
          table_acl: "{neondb_owner=arwdDxt/neondb_owner,grainline_app_runtime=arwd/neondb_owner}",
          policy_count: 0,
          runtime_select: true,
          runtime_insert: true,
          runtime_update: true,
          runtime_delete: true,
          staff_select: false,
          public_select: false,
        })) };
      }
      if (sql.includes("FROM public._prisma_migrations")) {
        return { rows: ledgerApplied ? [acceptedMigration(candidateRelease)] : [] };
      }
      if (sql.includes("AS columns") && sql.includes("AS functions")) {
        return { rows: [{
          columns: schemaApplied ? candidateRelease.addedColumns.length : 0,
          functions: schemaApplied
            ? candidateRelease.functions.filter(
                (entry) => entry.predecessorSourceSha256 === undefined,
              ).length - (partial ? 1 : 0)
            : 0,
          constraints: schemaApplied
            ? (candidateRelease.addedConstraints ?? []).length
            : 0,
        }] };
      }
      if (sql.includes("pg_catalog.format_type")) {
        return { rows: candidateRelease.addedColumns.map((column) => ({ ...column })) };
      }
      if (sql.includes("procedure.prosrc AS source")) {
        return { rows: candidateRelease.functions
          .map((entry) => ({
            function_name: entry.name,
            identity_arguments: entry.arguments,
            owner_name: "neondb_owner",
            owner_bypasses_rls: true,
            security_definer: entry.securityDefiner ?? true,
            volatility: entry.volatility ?? "v",
            configuration: ["search_path=pg_catalog"],
            source: candidateVerified.functionSources.get(entry.name),
            runtime_execute: true,
            staff_execute: false,
            account_deletion_execute: (entry.executeRoles ?? [entry.executeRole ?? "runtime"])
              .includes("account_deletion"),
            public_execute: false,
          }))
          .sort((left, right) => (
            left.function_name.localeCompare(right.function_name)
            || left.identity_arguments.localeCompare(right.identity_arguments)
          )) };
      }
      throw new Error(`unexpected query: ${sql.slice(0, 100)}`);
    }
  };
}

function environment(directory, phase, previousPath, candidateReleaseId = releaseId) {
  return {
    DIRECT_URL: "postgresql://example.invalid/grainline",
    PRIVATE_TABLE_PREPARATION_RELEASE_ID: candidateReleaseId,
    PRIVATE_TABLE_PREPARATION_PHASE: phase,
    PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH: join(directory, `${phase}.json`),
    PRIVATE_TABLE_PREPARATION_PREVIOUS_EVIDENCE_PATH: previousPath,
    PRODUCTION_MIGRATION_RELEASE_COMMIT: "a".repeat(40),
  };
}

test("catalog admits only byte-sealed, additive reviewed preparations", () => {
  assert.equal(verified.digest, release.migrationSha256);
  assert.equal(verified.functionSources.size, 9);
  assert.equal(
    verifyPrivateTablePreparationSource(
      releaseId,
      process.cwd(),
      verified.migrationPath,
    ).digest,
    release.migrationSha256,
  );
  assert.throws(
    () => verifyPrivateTablePreparationSource("unreviewed_release"),
    /release id is not reviewed/u,
  );
  const sql = readFileSync(verified.migrationPath, "utf8");
  assert.doesNotMatch(sql, /ENABLE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /FORCE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /DROP\s+COLUMN/iu);
});

test("Favorite preparation is byte-sealed and remains compatible", () => {
  const favorite = verifyPrivateTablePreparationSource("favorite_v1");
  assert.equal(favorite.release.table, "Favorite");
  assert.equal(favorite.functionSources.size, 8);
  assert.deepEqual(favorite.release.addedColumns, []);
  const sql = readFileSync(favorite.migrationPath, "utf8");
  assert.match(sql, /SET LOCAL lock_timeout = '5s'/u);
  assert.match(sql, /SET LOCAL statement_timeout = '60s'/u);
  assert.match(sql, /ADD COLUMN "favoriteCount" integer NOT NULL DEFAULT 0/u);
  assert.match(sql, /Favorite_count_after_insert/u);
  assert.match(sql, /Favorite_update_forbidden/u);
  assert.match(
    sql,
    /CREATE FUNCTION public\.grainline_listing_favorite_count_guard\(\)[\s\S]*SECURITY INVOKER[\s\S]*IF NOT EXISTS[\s\S]*role_state\.rolsuper OR role_state\.rolbypassrls[\s\S]*Listing favorite-count projection is database-managed/u,
  );
  assert.match(
    sql,
    /CREATE TRIGGER "Listing_favoriteCount_guard"[\s\S]*BEFORE INSERT OR UPDATE OF "favoriteCount" ON public\."Listing"[\s\S]*grainline_listing_favorite_count_guard\(\)/u,
  );
  assert.match(
    sql,
    /trigger_state\.tgattr::smallint\[\][\s\S]*ARRAY\['favoriteCount'\]::text\[\]/u,
  );
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION public\.grainline_listing_favorite_count_guard\(\)[\s\S]*FROM PUBLIC, grainline_app_runtime/u,
  );
  assert.doesNotMatch(sql, /grainline_favorite_block_cleanup/u);
  assert.match(
    sql,
    /CREATE FUNCTION public\.grainline_favorite_owner_add[\s\S]*FOR SHARE OF seller;[\s\S]*FOR NO KEY UPDATE;[\s\S]*INSERT INTO public\."Favorite"/u,
  );
  for (const functionName of [
    "grainline_favorite_owner_remove",
    "grainline_favorite_owner_delete_all",
    "grainline_favorite_seller_listing_cleanup",
    "grainline_favorite_admin_listing_cleanup",
  ]) {
    assert.match(
      sql,
      new RegExp(
        `CREATE FUNCTION public\\.${functionName}[\\s\\S]*?FOR NO KEY UPDATE;[\\s\\S]*?DELETE FROM public\\.\"Favorite\"`,
        "u",
      ),
    );
  }
  const adminRemoval = readFileSync(
    "src/app/api/admin/listings/[id]/route.ts",
    "utf8",
  );
  const listingPreparation = readFileSync(listingDomainPreparationMigrationPath(), "utf8");
  assert.match(adminRemoval, /sellerProfileStaffListingRemovalTransition\(/u);
  assert.match(
    listingPreparation,
    /grainline_seller_staff_listing_remove_transition[\s\S]*FOR UPDATE;[\s\S]*UPDATE public\."Listing"[\s\S]*grainline_favorite_admin_listing_cleanup/u,
    "admin removal must hide and lock the Listing before Favorite cleanup in one transition",
  );
  assert.ok(
    sql.indexOf('LOCK TABLE public."Listing" IN SHARE ROW EXCLUSIVE MODE')
      < sql.indexOf('LOCK TABLE public."Favorite" IN SHARE ROW EXCLUSIVE MODE'),
    "Favorite preparation must follow the predecessor listing-delete lock order",
  );
  assert.doesNotMatch(sql, /ENABLE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /FORCE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /REVOKE[\s\S]{0,500}\bON\s+TABLE/iu);
});

test("Follow preparation is byte-sealed and remains compatible", () => {
  const follow = verifyPrivateTablePreparationSource("follow_v1");
  assert.equal(follow.release.table, "Follow");
  assert.equal(follow.functionSources.size, 6);
  assert.deepEqual(follow.release.addedColumns, []);
  const sql = readFileSync(follow.migrationPath, "utf8");
  assert.match(sql, /grainline_follow_account_deletion_cleanup/u);
  assert.match(sql, /grainline_follow_source_notification_page/u);
  assert.match(sql, /p_source_type = 'followed_maker_new_listing'/u);
  assert.match(sql, /p_source_type NOT IN \([\s\S]*'followed_maker_new_blog'/u);
  assert.match(sql, /effect\."claimGeneration" = p_claim_generation/u);
  assert.match(sql, /relationship\."createdAt" DESC, relationship\.id DESC/u);
  assert.doesNotMatch(sql, /ENABLE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /FORCE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /REVOKE[\s\S]{0,500}\bON\s+TABLE/iu);
});

test("ReviewVote preparation is byte-sealed and remains compatible", () => {
  const reviewVote = verifyPrivateTablePreparationSource("review_vote_v1");
  assert.equal(reviewVote.release.table, "ReviewVote");
  assert.equal(reviewVote.functionSources.size, 3);
  assert.deepEqual(reviewVote.release.addedColumns, []);
  const sql = readFileSync(reviewVote.migrationPath, "utf8");
  assert.match(sql, /grainline_review_vote_owner_toggle/u);
  assert.match(sql, /grainline_review_vote_insert_guard/u);
  assert.match(sql, /grainline_review_vote_delete_lock_guard/u);
  assert.match(sql, /grainline_review_vote_update_forbidden/u);
  assert.match(sql, /SET LOCAL lock_timeout = '5s'/u);
  assert.match(sql, /SET LOCAL statement_timeout = '60s'/u);
  assert.doesNotMatch(sql, /ENABLE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /FORCE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /REVOKE[\s\S]{0,500}\bON\s+TABLE/iu);
});

test("Commission domain preparation is byte-sealed and remains compatible", () => {
  const commission = verifyPrivateTablePreparationSource("commission_domain_v1");
  assert.equal(commission.release.table, "CommissionRequest");
  assert.deepEqual(commission.release.additionalTables, ["CommissionInterest"]);
  assert.equal(commission.functionSources.size, 22);
  assert.deepEqual(commission.release.addedColumns, []);
  const sql = readFileSync(commission.migrationPath, "utf8");
  assert.match(sql, /grainline_commission_request_public_page/u);
  assert.match(sql, /grainline_commission_interest_actor_create/u);
  assert.match(sql, /grainline_commission_request_owner_transition/u);
  assert.match(sql, /grainline_commission_account_deletion_prepare/u);
  assert.match(sql, /grainline_commission_request_staff_ban_close/u);
  assert.match(sql, /grainline_commission_request_service_expire_batch/u);
  assert.match(sql, /Commission owner-interest predecessor authority drifted/u);
  assert.match(sql, /SET LOCAL lock_timeout = '5s'/u);
  assert.match(sql, /SET LOCAL statement_timeout = '60s'/u);
  assert.doesNotMatch(sql, /ENABLE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /FORCE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /REVOKE[\s\S]{0,500}\bON\s+TABLE/iu);
});

test("Listing preparation pins every reviewed featured-toggle generation", () => {
  const listing = verifyPrivateTablePreparationSource("listing_domain_v1");
  const featuredToggle = listing.release.functions.find((entry) => (
    entry.name === "grainline_seller_owner_featured_listing_toggle"
  ));
  assert.ok(featuredToggle);
  assert.deepEqual(featuredToggle?.sourceSha256s, [
    "43a52b3b7126fef70af88ea8401006c51bffb79acb31eddda97c847517fa8617",
    "e0cb4aaf6a8e4ae73d0b43c4e033f45387261a51489c00d2ca89e2079ea064d5",
  ]);
  assert.equal(
    createHash("sha256")
      .update(listing.functionSources.get(featuredToggle.name), "utf8")
      .digest("hex"),
    featuredToggle.sourceSha256s[0],
  );
});

test("email service preparation is byte-sealed and remains compatible", () => {
  const emailService = verifyPrivateTablePreparationSource("email_service_v1");
  assert.equal(emailService.release.table, "EmailOutbox");
  assert.equal(emailService.functionSources.size, 21);
  assert.deepEqual(emailService.release.addedColumns, []);
  const sql = readFileSync(emailService.migrationPath, "utf8");
  assert.match(sql, /grainline_email_service_owner_export/u);
  assert.match(sql, /grainline_email_service_account_deletion_apply/u);
  assert.match(sql, /grainline_resend_webhook_event_reserve/u);
  assert.match(sql, /grainline_email_outbox_begin_provider_attempt/u);
  const providerAttempt = emailService.release.functions.find(
    (entry) => entry.name === "grainline_email_outbox_begin_provider_attempt",
  );
  assert.ok(providerAttempt?.predecessorSourceSha256);
  const predecessorSql = readFileSync(
    "prisma/migrations/20261025020000_fence_email_provider_and_account_deletion/migration.sql",
    "utf8",
  );
  const predecessorSource = functionSourceFromMigration(
    predecessorSql,
    providerAttempt.name,
  );
  assert.equal(
    createHash("sha256").update(predecessorSource, "utf8").digest("hex"),
    providerAttempt.predecessorSourceSha256,
  );
  assert.doesNotMatch(sql, /ENABLE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /FORCE\s+ROW\s+LEVEL\s+SECURITY/iu);
  assert.doesNotMatch(sql, /REVOKE[\s\S]{0,500}\bON\s+TABLE/iu);
});

test("owner social and verification preparation batch is exact and ordered", () => {
  const releaseIds = privateTablePreparationReleaseIds(
    "owner_social_verification_v1",
  );
  assert.deepEqual(releaseIds, [
    "favorite_v1",
    "follow_v1",
    "review_vote_v1",
    "maker_verification_v1",
  ]);
  assert.deepEqual(
    releaseIds.map((releaseId) => privateTablePreparation(releaseId).migration),
    [
      "20261028010000_prepare_favorite_authorities",
      "20261028020000_prepare_follow_authorities",
      "20261028030000_prepare_review_vote_authorities",
      "20261028040000_prepare_maker_verification_authorities",
    ],
  );
});

test("Block, UserReport, and SellerFaq preparation batch is exact and ordered", () => {
  const releaseIds = privateTablePreparationReleaseIds(
    "block_report_seller_faq_v1",
  );
  assert.deepEqual(releaseIds, [
    "block_v1",
    "user_report_v1",
    "seller_faq_v1",
  ]);
  assert.deepEqual(
    releaseIds.map((releaseId) => privateTablePreparation(releaseId).migration),
    [
      "20261030010000_prepare_block_authorities",
      "20261030020000_prepare_user_report_authorities",
      "20261030030000_prepare_seller_faq_authorities",
    ],
  );
});

test("AdminAuditLog preparation seals new and retained authorities", () => {
  const candidate = privateTablePreparation("admin_audit_log_v1");
  const verifiedCandidate = verifyPrivateTablePreparationSource(
    "admin_audit_log_v1",
  );
  assert.equal(candidate.table, "AdminAuditLog");
  assert.equal(candidate.functions.length, 16);
  assert.equal(candidate.retainedFunctions.length, 23);
  assert.equal(candidate.addedIndexes.length, 2);
  assert.equal(candidate.addedTriggers.length, 1);
  assert.equal(verifiedCandidate.functionSources.size, 16);
  assert.equal(verifiedCandidate.digest, candidate.migrationSha256);
  const caseOpen = candidate.retainedFunctions.find((entry) => (
    entry.name === "grainline_case_open"
      && entry.arguments === "text, text, text, text"
  ));
  assert.deepEqual(caseOpen?.sourceSha256s, [
    "601c16ca75b6da9d251b88d81c83e69df0568d0f56ffea870122e1c5be0f4e31",
    "929928090f5b50b718cd4e09f2d8f0ffab72343ba5b5d0c971e9a7110be063d2",
  ]);
  const listingReviewSuccessor = candidate.retainedFunctions.find((entry) => (
    entry.name === "grainline_seller_staff_listing_review_transition"
      && entry.arguments ===
        "text, text, text, text, timestamp without time zone"
  ));
  assert.ok(listingReviewSuccessor);
  const listingPreparation = readFileSync(
    listingDomainPreparationMigrationPath(),
    "utf8",
  );
  assert.equal(
    createHash("sha256").update(functionSourceFromMigration(
      listingPreparation,
      listingReviewSuccessor.name,
    ), "utf8").digest("hex"),
    listingReviewSuccessor.sourceSha256,
  );
  assert.deepEqual(
    candidate.functions
      .filter((entry) => entry.executeRole === "account_deletion")
      .map((entry) => entry.name),
    [
      "grainline_admin_audit_account_deletion_redaction_apply",
      "grainline_admin_audit_account_deletion_legacy_redaction_apply",
    ],
  );
  assert.deepEqual(
    candidate.functions.find(
      (entry) => entry.name === "grainline_admin_audit_redact_deleted_references",
    ).executeRoles,
    [],
  );
  assert.deepEqual(
    candidate.functions.find(
      (entry) => entry.name === "grainline_admin_audit_insert_write_fence",
    ).executeRoles,
    [],
  );
});

test("pending preparation accepts clean index and trigger marker families", () => {
  assert.equal(preparationMarkersAreAbsent({
    columns: 0,
    functions: 0,
    constraints: 0,
    indexes: 0,
    triggers: 0,
  }), true);
  assert.equal(preparationMarkersAreAbsent({
    columns: 0,
    functions: 0,
    constraints: 0,
    indexes: 1,
    triggers: 0,
  }), false);
});

test("inspector proves pending and applied states without recording row data", async () => {
  const directory = mkdtempSync(join(tmpdir(), "private-table-preparation-"));
  try {
    const pendingEnv = environment(directory, "preflight");
    const pending = await inspectPrivateTablePreparationProduction(
      pendingEnv,
      { Client: fakeClientClass({ ledgerApplied: false, schemaApplied: false }) },
    );
    assert.equal(pending.state, "pending");
    assert.equal(pending.containsRowData, false);
    assert.equal(statSync(pendingEnv.PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH).mode & 0o777, 0o600);

    const preAppliedEnv = {
      ...environment(directory, "preflight"),
      PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH: join(directory, "applied-preflight.json"),
    };
    const preApplied = await inspectPrivateTablePreparationProduction(
      preAppliedEnv,
      { Client: fakeClientClass({ ledgerApplied: true, schemaApplied: true }) },
    );
    assert.equal(preApplied.state, "applied");
    assert.equal(preApplied.catalog.functions.length, 9);

    const postEnv = environment(
      directory,
      "postflight",
      preAppliedEnv.PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH,
    );
    const post = await inspectPrivateTablePreparationProduction(
      postEnv,
      { Client: fakeClientClass({ ledgerApplied: true, schemaApplied: true }) },
    );
    assert.equal(post.state, "applied");
    assert.deepEqual(post.posture, preApplied.posture);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("inspector binds every table in a coupled preparation", async () => {
  const directory = mkdtempSync(join(tmpdir(), "private-table-commission-preparation-"));
  const commissionReleaseId = "commission_domain_v1";
  const commissionRelease = privateTablePreparation(commissionReleaseId);
  const commissionVerified = verifyPrivateTablePreparationSource(commissionReleaseId);
  try {
    const commissionEnv = environment(
      directory,
      "preflight",
      undefined,
      commissionReleaseId,
    );
    const evidence = await inspectPrivateTablePreparationProduction(
      commissionEnv,
      {
        Client: fakeClientClass({
          ledgerApplied: true,
          schemaApplied: true,
          candidateRelease: commissionRelease,
          candidateVerified: commissionVerified,
        }),
      },
    );
    assert.equal(evidence.state, "applied");
    assert.deepEqual(evidence.tables, ["CommissionRequest", "CommissionInterest"]);
    assert.deepEqual(
      Object.keys(evidence.tablePostures).sort(),
      ["CommissionInterest", "CommissionRequest"],
    );
    assert.deepEqual(
      evidence.tablePostures.CommissionRequest,
      evidence.tablePostures.CommissionInterest,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("inspector admits only an exact applied-but-unrecorded preparation", async () => {
  const directory = mkdtempSync(join(tmpdir(), "private-table-preparation-restart-"));
  try {
    const restartEnv = environment(directory, "preflight");
    const restart = await inspectPrivateTablePreparationProduction(
      restartEnv,
      { Client: fakeClientClass({ ledgerApplied: false, schemaApplied: true }) },
    );
    assert.equal(restart.state, "applied_unrecorded");
    assert.equal(restart.catalog.functions.length, release.functions.length);

    await assert.rejects(
      inspectPrivateTablePreparationProduction(
        {
          ...environment(directory, "preflight"),
          PRIVATE_TABLE_PREPARATION_EVIDENCE_PATH: join(directory, "partial.json"),
        },
        {
          Client: fakeClientClass({
            ledgerApplied: false,
            schemaApplied: true,
            partial: true,
          }),
        },
      ),
      /partially applied/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("all generic preparation releases admit only their exact manual ledger row", () => {
  for (const releaseId of [
    "support_request_v1",
    "stock_notification_v1",
    "favorite_v1",
    "follow_v1",
    "review_vote_v1",
    "maker_verification_v1",
    "block_v1",
    "user_report_v1",
    "seller_faq_v1",
    "email_service_v1",
    "commission_domain_v1",
    "admin_audit_log_v1",
  ]) {
    const candidate = privateTablePreparation(releaseId);
    assert.equal(
      REVIEWED_MANUALLY_APPLIED_MIGRATIONS.get(candidate.migration),
      candidate.migrationSha256,
    );
    assert.equal(isReviewedSuccessfulMigration({
      migration_name: candidate.migration,
      checksum: candidate.migrationSha256,
      finished_at: new Date("2026-10-28T00:00:00Z"),
      rolled_back_at: null,
      applied_steps_count: 0,
    }), true);
  }
});

test("preparations preserve only their reviewed later pending migrations", () => {
  assert.deepEqual(
    privateTablePreparationLaterPendingMigrations("admin_audit_log_v1"),
    ["20261102020000_activate_admin_audit_log_rls"],
  );
  assert.deepEqual(
    privateTablePreparationLaterPendingMigrations("email_service_v1"),
    ["20261102050000_prepare_listing_domain_authorities"],
  );
  assert.deepEqual(
    privateTablePreparationLaterPendingMigrations("listing_domain_v1"),
    [],
  );
});

test("Production workflow is exact-main bound and fails on another red push workflow", async () => {
  assert.ok(parsed.on.workflow_dispatch);
  assert.deepEqual(
    parsed.on.workflow_dispatch.inputs.release_id.options,
    [
      "support_request_v1",
      "stock_notification_v1",
      "favorite_v1",
      "follow_v1",
      "review_vote_v1",
      "maker_verification_v1",
      "email_service_v1",
      "commission_domain_v1",
      "admin_audit_log_v1",
      "owner_social_verification_v1",
      "block_report_seller_faq_v1",
      "listing_domain_v1",
    ],
  );
  assert.equal(parsed.concurrency.group, "production-database-migrations");
  assert.match(workflow, new RegExp(PRIVATE_TABLE_PREPARATION_CONFIRMATION, "u"));
  assert.match(workflow, /private-table-preparation-catalog\.mjs --release-ids/u);
  assert.match(workflow, /private-table-preparation-catalog\.mjs --migrations/u);
  assert.match(workflow, /private-table-preparation-catalog\.mjs --tests/u);
  assert.match(workflow, /--later-pending-migrations/u);
  assert.match(workflow, /tests\/block-preparation-production\.test\.mjs/u);
  assert.match(workflow, /tests\/stock-notification-preparation-production\.test\.mjs/u);
  await assert.doesNotReject(runBinding());
  await assert.rejects(runBinding("failure"), /push workflows are not all green/u);
  await assert.doesNotReject(runOwnerWriteBinding());
  await assert.rejects(
    runOwnerWriteBinding("b".repeat(40)),
    /main advanced before owner write/u,
  );
});

test("Production workflow keeps preparation additive, restart-safe, and sole-pending", () => {
  assert.match(workflow, /guard-production-migration-runner\.mjs/u);
  assert.match(workflow, /assert-reviewed-pending-migrations\.mjs/u);
  assert.doesNotMatch(workflow, /npx prisma migrate deploy/u);
  assert.match(workflow, /psql "\$DIRECT_URL"/u);
  assert.match(workflow, /npx prisma migrate resolve --applied "\$migration"/u);
  assert.match(workflow, /pending\|applied_unrecorded\) pending\+=\("\$migration"\)/u);
  assert.match(workflow, /\[ "\$state" = pending \] \|\| \[ "\$state" = applied_unrecorded \]/u);
  assert.match(workflow, /private-table-preparation-state\.tsv/u);
  assert.match(workflow, /PRIVATE_TABLE_PREPARATION_PHASE=postflight/u);
  assert.match(workflow, /steps\.preflight\.outputs\.expected_pending/u);
  assert.match(workflow, /steps\.preflight\.outputs\.later_pending/u);
  assert.match(workflow, /audit:db-grants -- --require-direct-url/u);
  assert.doesNotMatch(workflow, /vercel\s+(?:deploy|alias|promote)/iu);
  const sourceCheck = workflow.indexOf("Verify reviewed preparation source before owner access");
  const boundary = workflow.indexOf("Verify owner connection boundary");
  const preflight = workflow.indexOf("Inspect restart-safe preparation state");
  const ownerWriteBinding = workflow.indexOf("Reconfirm exact main at the owner-write boundary");
  const apply = workflow.indexOf("Apply reviewed preparation transactions outside Prisma's ledger");
  const record = workflow.indexOf("Record the committed preparations in Prisma's ledger");
  const postflight = workflow.indexOf("Read back exact compatible preparation catalogs");
  assert.ok(sourceCheck >= 0 && sourceCheck < boundary && boundary < preflight);
  assert.ok(
    preflight < ownerWriteBinding
      && ownerWriteBinding < apply
      && apply < record
      && record < postflight,
  );
});
