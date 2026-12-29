import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  privateTableRlsActivation,
  verifyPrivateTableRlsActivationSource,
} from "../scripts/private-table-rls-activation-catalog.mjs";
import {
  functionSourceFromMigration,
  privateTableFunctionExecuteRoles,
} from "../scripts/private-table-preparation-catalog.mjs";
import {
  assertCompanionAuthority,
  assertPrivateTableRlsActivationFunctionBoundary,
  inspectPrivateTableRlsActivationProduction,
} from "../scripts/private-table-rls-activation-production-inspect.mjs";
import {
  isReviewedSuccessfulMigration,
  REVIEWED_MANUALLY_APPLIED_MIGRATIONS,
} from "../scripts/reviewed-manually-applied-migrations.mjs";

const releaseId = "maker_verification_v1";
const release = privateTableRlsActivation(releaseId);
const verified = verifyPrivateTableRlsActivationSource(releaseId);
const userAccumulatedAccessMigrationsDir =
  process.env.USER_ACCUMULATED_ACCESS_MIGRATIONS_DIR || "prisma/migrations";
const conversationAuthorityMigration = readFileSync(
  join(
    userAccumulatedAccessMigrationsDir,
    "20261007160000_converge_user_cross_domain_authorities",
    "migration.sql",
  ),
  "utf8",
);
const initialConversationAuthorityMigration = readFileSync(
  "prisma/migrations/20260726022500_prepare_conversation_message_authority/migration.sql",
  "utf8",
);
const retainedSourceByName = new Map([
  [
    "grainline_conversation_inbox",
    functionSourceFromMigration(
      conversationAuthorityMigration,
      "grainline_conversation_inbox",
    ),
  ],
  [
    "grainline_message_unread_count",
    functionSourceFromMigration(
      initialConversationAuthorityMigration,
      "grainline_message_unread_count",
    ),
  ],
]);

function migrationRow(entry, appliedStepsCount = 1) {
  return {
    migration_name: entry.migration,
    checksum: entry.migrationSha256,
    finished_at: "2026-10-28T12:00:00.000Z",
    rolled_back_at: null,
    applied_steps_count: appliedStepsCount,
  };
}

function tableRow(
  active,
  overrides = {},
  selectedRelease = release,
  tableName = selectedRelease.table,
) {
  const privileges = active
    ? selectedRelease.activatedRuntimePrivileges
    : selectedRelease.predecessorRuntimePrivileges;
  const activeColumns = selectedRelease.activatedRuntimeColumns?.[tableName] ?? [];
  return {
    database_name: "grainline",
    current_user_name: "neondb_owner",
    session_user_name: "neondb_owner",
    table_name: tableName,
    table_owner_name: "neondb_owner",
    owner_bypasses_rls: true,
    rls_enabled: active,
    rls_forced: active,
    policy_count: active
      ? selectedRelease.policies.filter(
        (policy) => (policy.table ?? selectedRelease.table) === tableName,
      ).length
      : 0,
    runtime_select: privileges.includes("SELECT"),
    runtime_insert: privileges.includes("INSERT"),
    runtime_update: privileges.includes("UPDATE"),
    runtime_delete: privileges.includes("DELETE"),
    runtime_truncate: false,
    runtime_references: false,
    runtime_trigger: false,
    staff_select: false,
    staff_insert: false,
    staff_update: false,
    staff_delete: false,
    staff_truncate: false,
    staff_references: false,
    staff_trigger: false,
    account_deletion_select: false,
    account_deletion_insert: false,
    account_deletion_update: false,
    account_deletion_delete: false,
    account_deletion_truncate: false,
    account_deletion_references: false,
    account_deletion_trigger: false,
    public_select: false,
    public_insert: false,
    public_update: false,
    public_delete: false,
    public_truncate: false,
    public_references: false,
    public_trigger: false,
    runtime_any_column: privileges.some((privilege) => (
      ["SELECT", "INSERT", "UPDATE", "REFERENCES"].includes(privilege)
    )) || activeColumns.length > 0,
    staff_any_column: false,
    account_deletion_any_column: false,
    public_any_column: false,
    non_owner_table_acl_count: privileges.length,
    non_owner_column_acl_count: active ? activeColumns.length : 0,
    ...overrides,
  };
}

function companionTableRow(active, authority, overrides = {}) {
  const privileges = active
    ? authority.activatedPrivileges
    : authority.predecessorPrivileges;
  const policies = active
    ? authority.activatedPolicies
    : authority.predecessorPolicies;
  return {
    ...tableRow(false, {}, release, authority.table),
    table_name: authority.table,
    rls_enabled: true,
    rls_forced: true,
    policy_count: policies.length,
    runtime_select: false,
    runtime_insert: false,
    runtime_update: false,
    runtime_delete: false,
    account_deletion_select: privileges.includes("SELECT"),
    account_deletion_insert: privileges.includes("INSERT"),
    account_deletion_update: privileges.includes("UPDATE"),
    account_deletion_delete: privileges.includes("DELETE"),
    account_deletion_any_column: true,
    runtime_any_column: false,
    non_owner_table_acl_count: privileges.length,
    non_owner_column_acl_count: 0,
    ...overrides,
  };
}

function roleRows() {
  return [
    "grainline_account_deletion_runtime",
    "grainline_app_runtime",
    "grainline_staff_read_runtime",
  ].map((rolname) => ({
    rolname,
    rolsuper: false,
    rolinherit: false,
    rolcanlogin: true,
    rolcreatedb: false,
    rolcreaterole: false,
    rolreplication: false,
    rolbypassrls: false,
  }));
}

function policyRows(selectedRelease) {
  return selectedRelease.policies.map((policy) => ({
    table_name: policy.table ?? selectedRelease.table,
    name: policy.name,
    command: policy.command,
    permissive: policy.permissive,
    roles: [...policy.roles],
    using: policy.using,
    with_check: policy.withCheck,
  }));
}

function companionPolicyRows(selectedRelease, active) {
  const authority = selectedRelease.companionAuthority;
  if (authority === undefined) return [];
  return (active ? authority.activatedPolicies : authority.predecessorPolicies)
    .map((policy) => ({
      table_name: authority.table,
      name: policy.name,
      command: policy.command,
      permissive: policy.permissive,
      roles: [...policy.roles],
      using: policy.using,
      with_check: policy.withCheck,
    }));
}

function functionRows(selectedRelease = release, selectedVerified = verified, active = false) {
  const retainedSourceFiles = {
    grainline_message_create_commission_interest:
      "prisma/migrations/20260726022500_prepare_conversation_message_authority/migration.sql",
    grainline_direct_upload_sync_commission_request:
      "prisma/migrations/20260726185500_prepare_direct_upload_public_references/migration.sql",
    grainline_seller_service_commission_interest_targets:
      "prisma/migrations/20261020235500_prepare_seller_profile_commission_interest_residual_authorities/migration.sql",
  };
  const entries = selectedRelease.preparation.functions.map((entry) => ({
    name: entry.name,
    arguments: entry.arguments,
    executeRoles: privateTableFunctionExecuteRoles(entry),
    securityDefiner: entry.securityDefiner ?? true,
    volatility: entry.volatility ?? "v",
    source: selectedVerified.preparation.functionSources.get(entry.name),
  }));
  for (const retained of selectedRelease.functionChanges.retained) {
    const sourceFile = retainedSourceFiles[retained.name];
    entries.push({
      name: retained.name,
      arguments: retained.arguments,
      executeRoles: [active
        ? retained.activatedExecuteRole
        : retained.predecessorExecuteRole].filter((role) => role !== "none"),
      securityDefiner: retained.securityDefiner,
      source: sourceFile
        ? functionSourceFromMigration(readFileSync(sourceFile, "utf8"), retained.name)
        : retainedSourceByName.get(retained.name) ?? "retained source",
    });
  }
  for (const replacement of (
    selectedRelease.functionChanges.inPlaceReplacements ?? []
  )) {
    if (entries.some((entry) => (
      entry.name === replacement.name && entry.arguments === replacement.arguments
    ))) continue;
    const source = selectedVerified.inPlacePredecessorSources?.get(replacement.name);
    assert.equal(
      typeof source,
      "string",
      `${replacement.name} external predecessor fixture is absent`,
    );
    entries.push({
      name: replacement.name,
      arguments: replacement.arguments,
      executeRoles: [...replacement.executeRoles],
      securityDefiner: replacement.securityDefiner,
      volatility: replacement.volatility,
      source,
    });
  }
  if (active) {
    for (const replacement of selectedRelease.functionChanges.replacements) {
      const index = entries.findIndex((entry) => (
        entry.name === replacement.name && entry.arguments === replacement.arguments
      ));
      const predecessor = entries.splice(index, 1)[0];
      entries.push({
        ...predecessor,
        name: replacement.compatibilityName,
        executeRoles: [],
      });
      entries.push({
        name: replacement.name,
        arguments: replacement.arguments,
        executeRoles: predecessor.executeRoles,
        source: selectedVerified.activeFunctionSources.get(replacement.name),
      });
    }
    for (const replacement of (
      selectedRelease.functionChanges.inPlaceReplacements ?? []
    )) {
      const index = entries.findIndex((entry) => (
        entry.name === replacement.name
        && entry.arguments === replacement.arguments
      ));
      assert.notEqual(index, -1, `${replacement.name} predecessor fixture is absent`);
      entries[index] = {
        ...entries[index],
        source: selectedVerified.activeFunctionSources.get(replacement.name),
      };
    }
    for (const addition of selectedRelease.functionChanges.additions) {
      entries.push({
        name: addition.name,
        arguments: addition.arguments,
        executeRoles: addition.executeRole === "none" ? [] : [addition.executeRole],
        securityDefiner: addition.securityDefiner ?? true,
        volatility: addition.volatility,
        source: selectedVerified.activeFunctionSources.get(addition.name),
      });
    }
  }
  return entries
    .map((entry) => ({
      function_name: entry.name,
      identity_arguments: entry.arguments,
      owner_name: "neondb_owner",
      owner_bypasses_rls: true,
      security_definer: entry.securityDefiner ?? true,
      volatility: entry.volatility ?? "v",
      configuration: ["search_path=pg_catalog"],
      source: entry.source,
      runtime_execute: entry.executeRoles.includes("runtime"),
      staff_execute: entry.executeRoles.includes("staff"),
      account_deletion_execute: entry.executeRoles.includes("account_deletion"),
      public_execute: false,
      unexpected_execute_roles: [],
    }))
    .sort((left, right) => (
      left.function_name.localeCompare(right.function_name)
      || left.identity_arguments.localeCompare(right.identity_arguments)
    ));
}

function fakeClientClass({
  active,
  recorded = active,
  tableOverrides = {},
  roleOverrides = {},
  selectedRelease = release,
  selectedVerified = verified,
  policyRows: policyRowOverrides,
  functionOverrides = {},
  functionSourceOverrides = {},
  correctionRows = [],
}) {
  return class FakeClient {
    async connect() {}
    async end() {}

    async query(statement) {
      const sql = String(statement);
      if (/^(?:BEGIN|COMMIT|ROLLBACK)/u.test(sql.trim())) return { rows: [] };
      if (sql.includes("current_database() AS database_name")) {
        const selectedTables = selectedRelease.tables ?? [selectedRelease.table];
        const inspectedTables = selectedRelease.companionAuthority === undefined
          ? selectedTables
          : [...selectedTables, selectedRelease.companionAuthority.table];
        return {
          rows: inspectedTables.map((tableName) => (
            tableName === selectedRelease.companionAuthority?.table
              ? companionTableRow(
                active,
                selectedRelease.companionAuthority,
                tableOverrides[tableName] ?? {},
              )
              : tableRow(
                active,
                tableOverrides[tableName] ?? tableOverrides,
                selectedRelease,
                tableName,
              )
          )),
        };
      }
      if (sql.includes("rolname, rolsuper, rolinherit")) {
        return {
          rows: roleRows().map((row) => (
            row.rolname === roleOverrides.rolname
              ? { ...row, ...roleOverrides }
              : row
          )),
        };
      }
      if (sql.includes("FROM public._prisma_migrations")) {
        return {
          rows: [
            migrationRow(selectedRelease.preparation),
            ...(recorded ? [migrationRow(selectedRelease, 0)] : []),
            ...correctionRows,
          ],
        };
      }
      if (sql.includes("FROM pg_catalog.pg_policy AS policy")) {
        return {
          rows: policyRowOverrides ?? [
            ...(active ? policyRows(selectedRelease) : []),
            ...companionPolicyRows(selectedRelease, active),
          ],
        };
      }
      if (sql.includes("procedure.prosrc AS source")) {
        return {
          rows: functionRows(selectedRelease, selectedVerified, active).map((row) => ({
            ...row,
            ...functionOverrides,
            ...(functionSourceOverrides[row.function_name] === undefined
              ? {}
              : { source: functionSourceOverrides[row.function_name] }),
          })),
        };
      }
      throw new Error(`unexpected query: ${sql.slice(0, 120)}`);
    }
  };
}

function environment(directory, phase, previousPath, selectedReleaseId = releaseId) {
  return {
    DIRECT_URL: "postgresql://example.invalid/grainline",
    PRIVATE_TABLE_RLS_ACTIVATION_RELEASE_ID: selectedReleaseId,
    PRIVATE_TABLE_RLS_ACTIVATION_PHASE: phase,
    PRIVATE_TABLE_RLS_ACTIVATION_EVIDENCE_PATH: join(directory, `${phase}.json`),
    PRIVATE_TABLE_RLS_ACTIVATION_PREVIOUS_EVIDENCE_PATH: previousPath,
    PRODUCTION_MIGRATION_RELEASE_COMMIT: "a".repeat(40),
  };
}

test("inspector proves ready and active states without row data", async () => {
  const directory = mkdtempSync(join(tmpdir(), "private-table-rls-activation-"));
  try {
    const preEnv = environment(directory, "preflight");
    const ready = await inspectPrivateTableRlsActivationProduction(
      preEnv,
      { Client: fakeClientClass({ active: false }) },
    );
    assert.equal(ready.state, "ready");
    assert.equal(ready.containsRowData, false);
    assert.equal(ready.posture.runtimeSelect, true);
    assert.equal(ready.posture.rlsEnabled, false);
    assert.equal(statSync(preEnv.PRIVATE_TABLE_RLS_ACTIVATION_EVIDENCE_PATH).mode & 0o777, 0o600);

    const postEnv = environment(
      directory,
      "postflight",
      preEnv.PRIVATE_TABLE_RLS_ACTIVATION_EVIDENCE_PATH,
    );
    const active = await inspectPrivateTableRlsActivationProduction(
      postEnv,
      { Client: fakeClientClass({ active: true }) },
    );
    assert.equal(active.state, "active");
    assert.equal(active.posture.rlsEnabled, true);
    assert.equal(active.posture.rlsForced, true);
    assert.equal(active.posture.policyCount, 0);
    assert.equal(active.posture.nonOwnerTableAclCount, 0);
    assert.equal(active.functions.length, 13);
    assert.equal(active.functions.filter((entry) => entry.staffExecute).length, 7);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("AdminAuditLog companion authority accepts only exact predecessor or activation", () => {
  const selectedRelease = privateTableRlsActivation("admin_audit_log_v1");
  const authority = selectedRelease.companionAuthority;
  const posture = (active) => {
    const privileges = active
      ? authority.activatedPrivileges
      : authority.predecessorPrivileges;
    return {
      rlsEnabled: true,
      rlsForced: true,
      policyCount: active ? 3 : 1,
      runtimeSelect: false,
      runtimeInsert: false,
      runtimeUpdate: false,
      runtimeDelete: false,
      runtimeTruncate: false,
      runtimeReferences: false,
      runtimeTrigger: false,
      staffSelect: false,
      staffInsert: false,
      staffUpdate: false,
      staffDelete: false,
      staffTruncate: false,
      staffReferences: false,
      staffTrigger: false,
      accountDeletionSelect: true,
      accountDeletionInsert: true,
      accountDeletionUpdate: privileges.includes("UPDATE"),
      accountDeletionDelete: true,
      accountDeletionTruncate: false,
      accountDeletionReferences: false,
      accountDeletionTrigger: false,
      publicSelect: false,
      publicInsert: false,
      publicUpdate: false,
      publicDelete: false,
      publicTruncate: false,
      publicReferences: false,
      publicTrigger: false,
      runtimeAnyColumn: false,
      staffAnyColumn: false,
      accountDeletionAnyColumn: true,
      publicAnyColumn: false,
      nonOwnerTableAclCount: privileges.length,
      nonOwnerColumnAclCount: 0,
    };
  };

  assert.doesNotThrow(() => assertCompanionAuthority(
    posture(false),
    companionPolicyRows(selectedRelease, false),
    authority,
    false,
  ));
  assert.doesNotThrow(() => assertCompanionAuthority(
    posture(true),
    companionPolicyRows(selectedRelease, true),
    authority,
    true,
  ));
  assert.throws(() => assertCompanionAuthority(
    { ...posture(true), accountDeletionUpdate: true },
    companionPolicyRows(selectedRelease, true),
    authority,
    true,
  ), /accountDeletionUpdate drifted/u);
});

test("inspector proves exact owner policies and ReviewVote function transitions", async () => {
  for (const selectedReleaseId of ["favorite_v1", "review_vote_v1"]) {
    const selectedRelease = privateTableRlsActivation(selectedReleaseId);
    const selectedVerified = verifyPrivateTableRlsActivationSource(selectedReleaseId);
    const directory = mkdtempSync(join(tmpdir(), `private-table-${selectedReleaseId}-`));
    try {
      const preEnv = environment(directory, "preflight", undefined, selectedReleaseId);
      await inspectPrivateTableRlsActivationProduction(
        preEnv,
        {
          Client: fakeClientClass({
            active: false,
            selectedRelease,
            selectedVerified,
          }),
        },
      );
      const postEnv = environment(
        directory,
        "postflight",
        preEnv.PRIVATE_TABLE_RLS_ACTIVATION_EVIDENCE_PATH,
        selectedReleaseId,
      );
      const active = await inspectPrivateTableRlsActivationProduction(
        postEnv,
        {
          Client: fakeClientClass({
            active: true,
            selectedRelease,
            selectedVerified,
            policyRows: policyRows(selectedRelease),
          }),
        },
      );
      assert.equal(active.state, "active");
      assert.equal(active.policies.length, selectedRelease.policies.length);
      assert.equal(
        active.functions.length,
	        selectedRelease.preparation.functions.length
	          + selectedRelease.functionChanges.retained.length
	          + selectedRelease.functionChanges.replacements.length
	          + selectedRelease.functionChanges.additions.length,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("inspector proves the four-table Listing catalog as one activation", async () => {
  const selectedReleaseId = "listing_domain_v1";
  const selectedRelease = privateTableRlsActivation(selectedReleaseId);
  const selectedVerified = verifyPrivateTableRlsActivationSource(selectedReleaseId);
  const featuredToggleName = "grainline_seller_owner_featured_listing_toggle";
  const featuredToggleSuccessorSource = functionSourceFromMigration(
    readFileSync(
      "prisma/migrations/20261201010000_correct_seller_featured_listing_eligibility/migration.sql",
      "utf8",
    ),
    featuredToggleName,
  );
  const directory = mkdtempSync(join(tmpdir(), "listing-domain-activation-"));
  try {
    const preEnv = environment(directory, "preflight", undefined, selectedReleaseId);
    const ready = await inspectPrivateTableRlsActivationProduction(
      preEnv,
      {
        Client: fakeClientClass({
          active: false,
          selectedRelease,
          selectedVerified,
        }),
      },
    );
    assert.equal(ready.state, "ready");
    assert.deepEqual(ready.tables, selectedRelease.tables);

    const postEnv = environment(
      directory,
      "postflight",
      preEnv.PRIVATE_TABLE_RLS_ACTIVATION_EVIDENCE_PATH,
      selectedReleaseId,
    );
    const active = await inspectPrivateTableRlsActivationProduction(
      postEnv,
      {
        Client: fakeClientClass({
          active: true,
          selectedRelease,
          selectedVerified,
          policyRows: policyRows(selectedRelease),
          functionSourceOverrides: {
            [featuredToggleName]: featuredToggleSuccessorSource,
          },
        }),
      },
    );
    assert.equal(active.state, "active");
    assert.equal(
      active.functions.find((entry) => entry.name === featuredToggleName)?.sourceSha256,
      "e0cb4aaf6a8e4ae73d0b43c4e033f45387261a51489c00d2ca89e2079ea064d5",
    );
    assert.equal(Object.keys(active.postures).length, 4);
    assert.equal(active.policies.length, 4);
    for (const tableName of selectedRelease.tables) {
      assert.equal(active.postures[tableName].rlsEnabled, true);
      assert.equal(active.postures[tableName].rlsForced, true);
      assert.equal(
        active.postures[tableName].nonOwnerColumnAclCount,
        selectedRelease.activatedRuntimeColumns[tableName].length,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("inspector proves the two-table Commission domain as one activation", async () => {
  const selectedReleaseId = "commission_domain_v1";
  const selectedRelease = privateTableRlsActivation(selectedReleaseId);
  const selectedVerified = verifyPrivateTableRlsActivationSource(selectedReleaseId);
  const directory = mkdtempSync(join(tmpdir(), "commission-domain-activation-"));
  try {
    const preEnv = environment(directory, "preflight", undefined, selectedReleaseId);
    const ready = await inspectPrivateTableRlsActivationProduction(
      preEnv,
      { Client: fakeClientClass({ active: false, selectedRelease, selectedVerified }) },
    );
    assert.equal(ready.state, "ready");
    assert.deepEqual(ready.tables, selectedRelease.tables);

    const postEnv = environment(
      directory,
      "postflight",
      preEnv.PRIVATE_TABLE_RLS_ACTIVATION_EVIDENCE_PATH,
      selectedReleaseId,
    );
    const active = await inspectPrivateTableRlsActivationProduction(
      postEnv,
      { Client: fakeClientClass({ active: true, selectedRelease, selectedVerified }) },
    );
    assert.equal(active.state, "active");
    assert.equal(Object.keys(active.postures).length, 2);
    assert.equal(active.policies.length, 0);
    for (const tableName of selectedRelease.tables) {
      assert.equal(active.postures[tableName].rlsEnabled, true);
      assert.equal(active.postures[tableName].rlsForced, true);
      assert.equal(active.postures[tableName].nonOwnerTableAclCount, 0);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("inspector rejects partial activation and elevated runtime roles", async () => {
  const firstDirectory = mkdtempSync(join(tmpdir(), "private-table-rls-partial-"));
  const secondDirectory = mkdtempSync(join(tmpdir(), "private-table-rls-role-"));
  try {
    await assert.rejects(
      inspectPrivateTableRlsActivationProduction(
        environment(firstDirectory, "preflight"),
        {
          Client: fakeClientClass({
            active: true,
            tableOverrides: { rls_forced: false },
          }),
        },
      ),
      /RLS is not forced/u,
    );
    await assert.rejects(
      inspectPrivateTableRlsActivationProduction(
        environment(secondDirectory, "preflight"),
        {
          Client: fakeClientClass({
            active: false,
            roleOverrides: {
              rolname: "grainline_app_runtime",
              rolinherit: true,
            },
          }),
        },
      ),
      /grainline_app_runtime inherits privileges/u,
    );
  } finally {
    rmSync(firstDirectory, { recursive: true, force: true });
    rmSync(secondDirectory, { recursive: true, force: true });
  }
});

test("inspector detects committed activation before Prisma ledger recovery", async () => {
  const directory = mkdtempSync(join(tmpdir(), "private-table-rls-unrecorded-"));
  try {
    const evidence = await inspectPrivateTableRlsActivationProduction(
      environment(directory, "preflight"),
      { Client: fakeClientClass({ active: true, recorded: false }) },
    );
    assert.equal(evidence.state, "active_unrecorded");
    assert.equal(
      REVIEWED_MANUALLY_APPLIED_MIGRATIONS.get(release.migration),
      release.migrationSha256,
    );
    assert.equal(isReviewedSuccessfulMigration(migrationRow(release, 0)), true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("inspector rejects direct authority after activation", async () => {
  const directory = mkdtempSync(join(tmpdir(), "private-table-rls-authority-"));
  try {
    await assert.rejects(
      inspectPrivateTableRlsActivationProduction(
        environment(directory, "preflight"),
        {
          Client: fakeClientClass({
            active: true,
            tableOverrides: {
              staff_select: true,
              non_owner_table_acl_count: 1,
            },
          }),
        },
      ),
      /staffSelect drifted/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("activation inspector rejects EXECUTE granted to an unexpected role", async () => {
  const directory = mkdtempSync(join(tmpdir(), "private-table-rls-function-acl-"));
  try {
    await assert.rejects(
      inspectPrivateTableRlsActivationProduction(
        environment(directory, "preflight"),
        {
          Client: fakeClientClass({
            active: false,
            functionOverrides: { unexpected_execute_roles: ["unreviewed_service"] },
          }),
        },
      ),
      /grants EXECUTE to an unexpected role/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("inspector rejects a stray non-owner table grant after activation", async () => {
  const directory = mkdtempSync(join(tmpdir(), "private-table-rls-deletion-authority-"));
  try {
    await assert.rejects(
      inspectPrivateTableRlsActivationProduction(
        environment(directory, "preflight"),
        {
          Client: fakeClientClass({
            active: true,
            tableOverrides: {
              non_owner_table_acl_count: 1,
            },
          }),
        },
      ),
      /non-owner table ACL drifted/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("inspector rejects account-deletion direct table authority", async () => {
  const directory = mkdtempSync(join(tmpdir(), "private-table-rls-deletion-authority-"));
  try {
    await assert.rejects(
      inspectPrivateTableRlsActivationProduction(
        environment(directory, "preflight"),
        {
          Client: fakeClientClass({
            active: true,
            tableOverrides: {
              account_deletion_select: true,
              account_deletion_any_column: true,
              non_owner_table_acl_count: 1,
            },
          }),
        },
      ),
      /accountDeletionSelect drifted/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("inspector resolves reviewed function identities without absorbing unrelated overloads", () => {
  const inspector = readFileSync(
    "scripts/private-table-rls-activation-production-inspect.mjs",
    "utf8",
  );

  assert.match(inspector, /pg_catalog\.to_regprocedure\(expected\.identity\)/u);
  assert.doesNotMatch(inspector, /procedure\.proname = ANY\(\$1::text\[\]\)/u);
  assert.match(
    inspector,
    /verified\.release\.reviewedSuccessorFunctions \?\? \[\]/u,
  );
  assert.match(inspector, /existing\.optional = true/u);
  assert.match(
    inspector,
    /entry\.optional !== true[\s\S]*"function count drifted"/u,
  );
  assert.match(
    inspector,
    /entry\.optional !== true\)\.length,[\s\S]*"reviewed function is absent"/u,
  );
});

test("activation function boundary permits only new reviewed successors", () => {
  const required = Object.freeze({
    name: "grainline_required",
    arguments: "text",
    sourceSha256: "required",
  });
  const existingSuccessor = Object.freeze({
    name: "grainline_successor",
    arguments: "text",
    sourceSha256: "existing",
  });
  const newSuccessor = Object.freeze({
    name: "grainline_successor",
    arguments: "text, text",
    sourceSha256: "new",
  });
  const selectedRelease = {
    reviewedSuccessorFunctions: [
      { name: existingSuccessor.name, arguments: existingSuccessor.arguments },
      { name: newSuccessor.name, arguments: newSuccessor.arguments },
    ],
  };

  assert.doesNotThrow(() => {
    assertPrivateTableRlsActivationFunctionBoundary(
      [required, existingSuccessor],
      [required, existingSuccessor, newSuccessor],
      selectedRelease,
    );
  });
  assert.throws(
    () => assertPrivateTableRlsActivationFunctionBoundary(
      [required, existingSuccessor],
      [{ ...required, sourceSha256: "drifted" }, existingSuccessor, newSuccessor],
      selectedRelease,
    ),
    /function boundary changed during activation/u,
  );
  assert.throws(
    () => assertPrivateTableRlsActivationFunctionBoundary(
      [required, existingSuccessor],
      [required, newSuccessor],
      selectedRelease,
    ),
    /reviewed successor function boundary changed during activation/u,
  );
});

test("activation function boundary permits only exact reviewed retained generations", () => {
  const adminRelease = privateTableRlsActivation("admin_audit_log_v1");
  const predecessor = Object.freeze({
    name: "grainline_case_open",
    arguments: "text, text, text, text",
    owner: "database_owner",
    securityDefiner: true,
    configuration: ["search_path=pg_catalog"],
    runtimeExecute: true,
    staffExecute: false,
    accountDeletionExecute: false,
    publicExecute: false,
    unexpectedExecuteRoles: [],
    sourceSha256:
      "601c16ca75b6da9d251b88d81c83e69df0568d0f56ffea870122e1c5be0f4e31",
  });
  const successor = Object.freeze({
    ...predecessor,
    sourceSha256:
      "929928090f5b50b718cd4e09f2d8f0ffab72343ba5b5d0c971e9a7110be063d2",
  });

  assert.doesNotThrow(() => {
    assertPrivateTableRlsActivationFunctionBoundary(
      [predecessor],
      [successor],
      adminRelease,
    );
  });
  assert.throws(
    () => assertPrivateTableRlsActivationFunctionBoundary(
      [predecessor],
      [{ ...successor, sourceSha256: "a".repeat(64) }],
      adminRelease,
    ),
    /body is not a reviewed generation/u,
  );
  assert.throws(
    () => assertPrivateTableRlsActivationFunctionBoundary(
      [predecessor],
      [{ ...successor, runtimeExecute: false }],
      adminRelease,
    ),
    /function boundary changed during activation/u,
  );
});

test("activation function boundary permits reviewed preparation-function generations", () => {
  const listingRelease = privateTableRlsActivation("listing_domain_v1");
  const predecessor = Object.freeze({
    name: "grainline_seller_owner_featured_listing_toggle",
    arguments: "text, text",
    owner: "database_owner",
    securityDefiner: true,
    configuration: ["search_path=pg_catalog"],
    runtimeExecute: true,
    staffExecute: false,
    accountDeletionExecute: false,
    publicExecute: false,
    unexpectedExecuteRoles: [],
    sourceSha256:
      "43a52b3b7126fef70af88ea8401006c51bffb79acb31eddda97c847517fa8617",
  });
  const successor = Object.freeze({
    ...predecessor,
    sourceSha256:
      "e0cb4aaf6a8e4ae73d0b43c4e033f45387261a51489c00d2ca89e2079ea064d5",
  });

  assert.doesNotThrow(() => {
    assertPrivateTableRlsActivationFunctionBoundary(
      [predecessor],
      [successor],
      listingRelease,
    );
  });
  assert.throws(
    () => assertPrivateTableRlsActivationFunctionBoundary(
      [predecessor],
      [{ ...successor, sourceSha256: "a".repeat(64) }],
      listingRelease,
    ),
    /body is not a reviewed generation/u,
  );
});

test("Listing catalog accepts only the body corresponding to the stock correction ledger", async () => {
  const selectedReleaseId = "listing_domain_v1";
  const selectedRelease = privateTableRlsActivation(selectedReleaseId);
  const selectedVerified = verifyPrivateTableRlsActivationSource(selectedReleaseId);
  const name = "grainline_listing_public_catalog_page";
  const entry = selectedVerified.preparation.release.functions.find((item) => item.name === name);
  const migration = entry.correction;
  const sql = readFileSync(
    process.env.CATALOG_IN_STOCK_MIGRATION_PATH || `prisma/migrations/${migration.migration}/migration.sql`,
    "utf8",
  );
  const source = functionSourceFromMigration(sql, name);
  const applied = migrationRow(migration);
  const directory = mkdtempSync(join(tmpdir(), "catalog-stock-"));
  async function inspect(correctionRows, body, active = true) {
    const env = environment(directory, "preflight", undefined, selectedReleaseId);
    return inspectPrivateTableRlsActivationProduction(env, {
      Client: fakeClientClass({
        active, selectedRelease, selectedVerified, correctionRows,
        functionSourceOverrides: { [name]: body },
      }),
    });
  }
  try {
    await assert.rejects(inspect([], source), /body drifted/u);
    await assert.rejects(inspect([applied], undefined), /body drifted/u);
    await assert.rejects(inspect([applied], source + " "), /body drifted/u);
    await assert.rejects(inspect([applied], source, false), /cannot precede activation/u);
    await assert.rejects(inspect([applied, applied], source), /duplicate successful rows/u);
    await assert.rejects(inspect([{ ...applied, checksum: "0".repeat(64) }], source), /checksum drifted/u);
    await assert.rejects(inspect([{ ...applied, finished_at: null }], source), /unresolved attempt/u);
    await assert.rejects(inspect([migrationRow(migration, 0)], source), /unresolved attempt/u);
    assert.equal((await inspect([applied], source)).state, "active");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
