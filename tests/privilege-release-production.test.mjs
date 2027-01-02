import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import yaml from "js-yaml";

import {
  privilegeRelease,
  verifyPrivilegeReleaseSource,
} from "../scripts/privilege-release-catalog.mjs";
import {
  verifyPrivateTablePreparationSource,
} from "../scripts/private-table-preparation-catalog.mjs";
import {
  classifyPrivilegeReleaseFunctions,
  inspectPrivilegeReleaseProduction,
} from "../scripts/privilege-release-production-inspect.mjs";
import {
  collectReviewedMigrationTailIssues,
} from "../scripts/assert-reviewed-migration-tail.mjs";

const releaseId = "service_reference_v1";
const release = privilegeRelease(releaseId);
const rootDir = join(import.meta.dirname, "..");
const stagedMigrationPath =
  process.env.SERVICE_REFERENCE_LEAST_PRIVILEGE_MIGRATION_PATH?.trim() ?? "";
const migrationPath = stagedMigrationPath !== ""
  ? stagedMigrationPath
  : join(rootDir, "prisma", "migrations", release.migration, "migration.sql");
const stagedEmailPreparationMigrationPath =
  process.env.EMAIL_SERVICE_LEAST_PRIVILEGE_MIGRATION_PATH?.trim() ?? "";
const workflowPath = join(
  rootDir,
  ".github",
  "workflows",
  "privilege-release-production.yml",
);

function tableRows(posture, partial = false) {
  return Object.entries(release.tables)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([table, successor], index) => ({
      table_name: table,
      database_name: "grainline",
      current_user_name: "neondb_owner",
      session_user_name: "neondb_owner",
      table_owner_name: "neondb_owner",
      owner_bypasses_rls: true,
      rls_enabled: false,
      rls_forced: false,
      policy_count: 0,
      runtime_privileges: posture === "predecessor" || (partial && index === 0)
        ? ["DELETE", "INSERT", "SELECT", "UPDATE"]
        : successor,
      public_privileges: [],
      staff_privileges: [],
      runtime_grant_options: [],
      staff_grant_options: [],
      runtime_column_privileges: [],
      staff_column_privileges: [],
    }));
}

function fakeClientClass({ posture, recorded = false, partial = false }) {
  return class FakeClient {
    async connect() {}
    async end() {}

    async query(statement, parameters) {
      const sql = String(statement).trim();
      if (/^(?:BEGIN|COMMIT|ROLLBACK)/u.test(sql)) return { rows: [] };
      if (sql.includes("FROM pg_catalog.pg_class AS target")) {
        assert.deepEqual(parameters, [Object.keys(release.tables).sort()]);
        assert.match(
          sql,
          /pg_catalog\.aclexplode\(attribute\.attacl\)/u,
          "column ACL inspection must pass NULL through instead of constructing a zero-dimensional empty ACL array",
        );
        assert.doesNotMatch(
          sql,
          /pg_catalog\.aclexplode\(coalesce\(\s*attribute\.attacl/u,
          "PostgreSQL rejects zero-dimensional arrays passed to aclexplode",
        );
        return { rows: tableRows(posture, partial) };
      }
      if (sql.includes("FROM public._prisma_migrations")) {
        assert.deepEqual(parameters, [release.migration]);
        return { rows: recorded ? [{
          migration_name: release.migration,
          checksum: release.migrationSha256,
          finished_at: new Date("2026-11-01T12:00:00.000Z"),
          rolled_back_at: null,
          applied_steps_count: 0,
        }] : [] };
      }
      throw new Error(`unexpected query: ${sql.slice(0, 120)}`);
    }
  };
}

function environment(directory, phase, previousPath) {
  return {
    DIRECT_URL: "postgresql://owner:password@example.invalid:5432/grainline?sslmode=verify-full&channel_binding=require",
    PRIVILEGE_RELEASE_ID: releaseId,
    PRIVILEGE_RELEASE_PHASE: phase,
    PRIVILEGE_RELEASE_EVIDENCE_PATH: join(directory, `${phase}.json`),
    PRIVILEGE_RELEASE_PREVIOUS_EVIDENCE_PATH: previousPath,
    PRODUCTION_MIGRATION_RELEASE_COMMIT: "c".repeat(40),
  };
}

async function inspect(directory, phase, clientOptions, previousPath) {
  return inspectPrivilegeReleaseProduction(
    environment(directory, phase, previousPath),
    {
      Client: fakeClientClass(clientOptions),
      rootDir,
      migrationPath,
    },
  );
}

test("catalog byte-seals the reviewed reusable privilege release", () => {
  assert.ok(isAbsolute(migrationPath));
  const verified = verifyPrivilegeReleaseSource(releaseId, rootDir, migrationPath);
  assert.equal(verified.digest, release.migrationSha256);
  assert.deepEqual(release.sourceTests, [
    "tests/service-reference-least-privilege.test.mjs",
  ]);
  assert.deepEqual(release.laterPendingMigrations, [
    "20261101080000_prepare_email_service_least_privilege",
  ]);
  assert.deepEqual(release.laterSourceMigrations, [
    "20261101080000_prepare_email_service_least_privilege",
    "20261101090000_activate_email_service_least_privilege",
    "20261102010000_prepare_admin_audit_log_authorities",
    "20261102020000_activate_admin_audit_log_rls",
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
  ]);
  assert.equal(
    release.minimumCompatibleAppCommit,
    "b56e226d327347fe155aa07ded0bde999ca929be",
  );
  assert.deepEqual(release.tables, {
    FoundingMakerGrant: ["SELECT"],
    Metro: ["INSERT", "SELECT", "UPDATE"],
    SiteConfig: ["SELECT"],
    SiteMetricsSnapshot: ["INSERT", "SELECT", "UPDATE"],
    SystemAuditLog: ["INSERT", "SELECT"],
  });
  assert.throws(() => privilegeRelease("unreviewed"), /release id is not reviewed/u);
});

test("catalog byte-seals the reviewed email-service activation boundary", () => {
  const emailRelease = privilegeRelease("email_service_v1");
  const stagedMigrationPath =
    process.env.EMAIL_SERVICE_LEAST_PRIVILEGE_ACTIVATION_MIGRATION_PATH;
  const verified = verifyPrivilegeReleaseSource(
    "email_service_v1",
    rootDir,
    stagedMigrationPath || undefined,
  );
  assert.equal(verified.digest, emailRelease.migrationSha256);
  assert.equal(verified.rollbackDigest, emailRelease.rollback.sha256);
  assert.equal(
    emailRelease.preparationMigration.name,
    "20261101080000_prepare_email_service_least_privilege",
  );
  assert.equal(
    emailRelease.preparationMigration.sha256,
    "0cf146d85e0fd79a1c7849e27e4a909564b35447ee23573de42e79066b621695",
  );
  assert.equal(
    emailRelease.minimumCompatibleAppCommit,
    "d6e576aff2838df4c773119ad63252ba1c63d232",
  );
  assert.deepEqual(emailRelease.emptyTables, ["EmailFailureCount"]);
  assert.deepEqual(emailRelease.laterPendingMigrations, []);
  assert.deepEqual(emailRelease.laterSourceMigrations, [
    "20261102010000_prepare_admin_audit_log_authorities",
    "20261102020000_activate_admin_audit_log_rls",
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
  ]);
  assert.deepEqual(emailRelease.ownerOnlyFunctions, [
    "public.grainline_account_deletion_email_key_core(text)",
  ]);
  assert.deepEqual(emailRelease.predecessorRuntimeFunctions ?? [], []);
  assert.deepEqual(Object.keys(emailRelease.functions).sort(), [
    "public.grainline_email_account_deletion_suppression_clear(text)",
    "public.grainline_email_hard_suppression_apply(text,text,\"EmailSuppressionReason\",text,text,jsonb)",
    "public.grainline_email_one_click_suppression_clear(text)",
    "public.grainline_email_outbox_account_deletion_fence(text,text[])",
    "public.grainline_email_outbox_begin_provider_attempt(text,bigint,uuid)",
    "public.grainline_email_outbox_cancel_seller_broadcast(text)",
    "public.grainline_email_outbox_claim_batch(integer)",
    "public.grainline_email_outbox_claim_one(text)",
    "public.grainline_email_outbox_complete(text,bigint,uuid,text)",
    "public.grainline_email_outbox_defer(text,bigint,uuid,text)",
    "public.grainline_email_outbox_enqueue_legacy(text,text,text,text,text,integer,text,text,text,text,text)",
    "public.grainline_email_outbox_fail(text,bigint,uuid,text,text)",
    "public.grainline_email_outbox_redact_deleted_seller(text)",
    "public.grainline_email_outbox_retention_delete_batch(timestamp without time zone,timestamp without time zone,integer)",
    "public.grainline_email_outbox_skip(text,bigint,uuid,text)",
    "public.grainline_email_service_account_deletion_apply(text,bigint,uuid)",
    "public.grainline_email_service_ops_health(timestamp without time zone,timestamp without time zone)",
    "public.grainline_email_service_owner_export()",
    "public.grainline_email_suppression_exists(text,text)",
    "public.grainline_email_unsubscribe_apply(text,jsonb)",
    "public.grainline_newsletter_confirm(text,timestamp without time zone)",
    "public.grainline_newsletter_confirmation_valid(text,timestamp without time zone)",
    "public.grainline_newsletter_expired_unconfirmed_delete_batch(timestamp without time zone,integer)",
    "public.grainline_newsletter_signup_release(text,text)",
    "public.grainline_newsletter_signup_reserve(text,text,text,timestamp without time zone,timestamp without time zone,timestamp without time zone)",
    "public.grainline_newsletter_token_superseded(text,timestamp without time zone)",
    "public.grainline_resend_webhook_event_complete(text,bigint,uuid,timestamp without time zone)",
    "public.grainline_resend_webhook_event_fail(text,bigint,uuid,text,timestamp without time zone)",
    "public.grainline_resend_webhook_event_reserve(text,text,timestamp without time zone,timestamp without time zone,uuid)",
    "public.grainline_resend_webhook_event_retention_delete_batch(timestamp without time zone,integer)",
  ]);
  assert.deepEqual(emailRelease.tables, {
    EmailFailureCount: [],
    EmailOutbox: [],
    EmailSuppression: [],
    NewsletterSubscriber: [],
    ResendWebhookEvent: [],
  });
});

test("email activation separates reviewed source tail from pending migrations", () => {
  const emailRelease = privilegeRelease("email_service_v1");
  const preservedMigrationsDirectory =
    process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR?.trim() ?? "";
  const migrationsDirectory = preservedMigrationsDirectory !== ""
    ? preservedMigrationsDirectory
    : join(rootDir, "prisma", "migrations");
  const directoryNames = readdirSync(migrationsDirectory, {
    withFileTypes: true,
  }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.deepEqual(collectReviewedMigrationTailIssues({
    directoryNames,
    releaseMigrations: [emailRelease.migration],
    laterPendingMigrations: emailRelease.laterSourceMigrations,
  }), []);
  assert.deepEqual(emailRelease.laterPendingMigrations, []);
});

test("email activation pins every function body installed by its preparation", () => {
  const emailRelease = privilegeRelease("email_service_v1");
  const preparation = verifyPrivateTablePreparationSource(
    "email_service_v1",
    rootDir,
    stagedEmailPreparationMigrationPath || undefined,
  );
  assert.equal(
    emailRelease.preparationMigration.sha256,
    preparation.release.migrationSha256,
    "activation preparation ledger pin drifted from the reviewed source package",
  );
  for (const entry of preparation.release.functions) {
    const argumentsSql = entry.arguments.replace(/,\s+/gu, ",");
    const signature = `public.${entry.name}(${argumentsSql})`;
    const source = preparation.functionSources.get(entry.name);
    assert.equal(typeof source, "string", `${signature} preparation source is missing`);
    assert.equal(
      createHash("sha256").update(source).digest("hex"),
      emailRelease.functions[signature],
      `${signature} activation source pin drifted from preparation`,
    );
  }
});

test("production inspector distinguishes transitional and owner-only functions", () => {
  const inspectorSource = readFileSync(
    join(rootDir, "scripts", "privilege-release-production-inspect.mjs"),
    "utf8",
  );
  assert.match(
    inspectorSource,
    /ORDER BY expected\.signature COLLATE "C"/u,
    "function evidence order must not depend on the Production database collation",
  );
  const source = "BEGIN RETURN 1; END";
  const digest = createHash("sha256").update(source).digest("hex");
  const mockRelease = {
    functions: {
      "public.retained()": digest,
    },
    predecessorRuntimeFunctions: ["public.compat(text)"],
    ownerOnlyFunctions: ["public.owner_only(text)"],
  };
  const row = (signature, runtimeExecute) => ({
    signature,
    exists: true,
    source,
    security_definer: true,
    configuration: ["search_path=pg_catalog"],
    owner_bypasses_rls: true,
    public_execute: false,
    runtime_execute: runtimeExecute,
  });
  const predecessorRows = [
    row("public.retained()", true),
    row("public.compat(text)", true),
    row("public.owner_only(text)", false),
  ];
  const predecessor = classifyPrivilegeReleaseFunctions(
    predecessorRows,
    mockRelease,
    "predecessor",
  );
  assert.equal(predecessor[0].predecessorOnly, true);
  assert.equal(predecessor[0].runtimeExecute, true);
  assert.equal(
    predecessor.find((entry) => entry.signature === "public.owner_only(text)")?.ownerOnly,
    true,
  );

  const successorRows = [
    row("public.compat(text)", false),
    row("public.owner_only(text)", false),
    row("public.retained()", true),
  ];
  const successor = classifyPrivilegeReleaseFunctions(
    successorRows,
    mockRelease,
    "successor",
  );
  assert.equal(successor[0].predecessorOnly, true);
  assert.equal(successor[0].runtimeExecute, false);
  assert.throws(
    () => classifyPrivilegeReleaseFunctions(
      predecessorRows,
      mockRelease,
      "successor",
    ),
    /public\.compat\(text\) runtime EXECUTE drifted/u,
  );
  assert.throws(
    () => classifyPrivilegeReleaseFunctions(
      predecessorRows.map((entry) => entry.signature === "public.owner_only(text)"
        ? { ...entry, runtime_execute: true }
        : entry),
      mockRelease,
      "predecessor",
    ),
    /public\.owner_only\(text\) runtime EXECUTE drifted/u,
  );
});

test("production inspector recognizes all three restart-safe release states", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grainline-privilege-release-"));
  try {
    const pending = await inspect(directory, "preflight", {
      posture: "predecessor",
    });
    assert.equal(pending.state, "pending");
    assert.equal(pending.catalog.posture, "predecessor");
    assert.equal(statSync(join(directory, "preflight.json")).mode & 0o777, 0o600);

    rmSync(join(directory, "preflight.json"));
    const unrecorded = await inspect(directory, "preflight", {
      posture: "successor",
    });
    assert.equal(unrecorded.state, "applied_unrecorded");

    rmSync(join(directory, "preflight.json"));
    const applied = await inspect(directory, "preflight", {
      posture: "successor",
      recorded: true,
    });
    assert.equal(applied.state, "applied");
    const postflight = await inspect(
      directory,
      "postflight",
      { posture: "successor", recorded: true },
      join(directory, "preflight.json"),
    );
    assert.equal(postflight.state, "applied");
    const evidence = JSON.parse(readFileSync(join(directory, "postflight.json"), "utf8"));
    assert.equal(evidence.containsRowData, false);
    assert.equal(evidence.productionChanged, false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("production inspector rejects partial privileges and false ledger claims", async () => {
  const partialDirectory = mkdtempSync(join(tmpdir(), "grainline-privilege-partial-"));
  const ledgerDirectory = mkdtempSync(join(tmpdir(), "grainline-privilege-ledger-"));
  try {
    await assert.rejects(
      inspect(partialDirectory, "preflight", {
        posture: "successor",
        partial: true,
      }),
      /privilege release is partially applied/u,
    );
    await assert.rejects(
      inspect(ledgerDirectory, "preflight", {
        posture: "predecessor",
        recorded: true,
      }),
      /applied release posture drifted/u,
    );
  } finally {
    rmSync(partialDirectory, { recursive: true, force: true });
    rmSync(ledgerDirectory, { recursive: true, force: true });
  }
});

test("workflow is exact-main, serialized, restart-safe, and evidence preserving", () => {
  const source = readFileSync(workflowPath, "utf8");
  const parsed = yaml.load(source, { schema: yaml.JSON_SCHEMA });
  assert.equal(parsed.concurrency.group, "production-database-migrations");
  assert.equal(parsed.concurrency["cancel-in-progress"], false);
  assert.deepEqual(
    parsed.on.workflow_dispatch.inputs.release_id.options,
    ["email_service_v1", releaseId],
  );
  assert.match(source, /github\.ref == 'refs\/heads\/main'/u);
  assert.match(source, /main\.commit\.sha !== sha/u);
  assert.match(source, /Exact-main push workflows are not all green/u);
  assert.match(source, /Compatible app predates the reviewed privilege minimum/u);
  assert.match(source, /Compatible app commit is not an ancestor of privilege release/u);
  assert.match(source, /Compatible app does not succeed the reviewed predecessor/u);
  assert.match(source, /verify-order-email-free-deployment-surface\.mjs/u);
  assert.match(source, /guard-production-migration-runner\.mjs/u);
  assert.match(source, /assert-reviewed-pending-migrations\.mjs/u);
  assert.match(source, /assert-reviewed-migration-tail\.mjs/u);
  assert.match(source, /--later-source-migrations/u);
  assert.match(source, /REVIEWED_LATER_MIGRATION_SOURCES/u);
  assert.match(source, /--later-pending-migrations/u);
  assert.match(source, /steps\.preflight\.outputs\.expected_pending/u);
  assert.match(source, /steps\.preflight\.outputs\.later_pending/u);
  assert.match(
    source,
    /if \[ "\$\{#later_pending\[@\]\}" -gt 0 \]; then/u,
  );
  assert.match(source, /steps\.preflight\.outputs\.state == 'pending'/u);
  assert.match(source, /steps\.preflight\.outputs\.state != 'applied'/u);
  assert.match(source, /prisma migrate resolve --applied/u);
  assert.match(source, /audit:db-grants -- --require-direct-url/u);
  assert.match(source, /if: always\(\)[\s\S]*if-no-files-found: error/u);
  for (const match of source.matchAll(/^\s*uses:\s*([^\s#]+)/gmu)) {
    assert.match(match[1], /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/u);
  }
});
