#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import pg from "pg";

import {
  privateTableRlsActivation,
  verifyPrivateTableRlsActivationSource,
} from "./private-table-rls-activation-catalog.mjs";
import {
  privateTableFunctionExecuteRoles,
  privateTablePreparation,
} from "./private-table-preparation-catalog.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import {
  isReviewedSuccessfulMigration,
} from "./reviewed-manually-applied-migrations.mjs";

const PHASES = new Set(["preflight", "postflight"]);
const COMMIT = /^[0-9a-f]{40}$/u;
const TABLE_PRIVILEGES = Object.freeze([
  "Select",
  "Insert",
  "Update",
  "Delete",
  "Truncate",
  "References",
  "Trigger",
]);

function required(env, name) {
  const value = env[name];
  if (typeof value !== "string" || value === "" || value !== value.trim()) {
    throw new Error(`${name} is required without surrounding whitespace`);
  }
  return value;
}

function successfulMigration(rows, entry) {
  const attempts = rows.filter((row) => row.migration_name === entry.migration);
  for (const row of attempts) {
    assert.equal(row.checksum, entry.migrationSha256, `${entry.migration} checksum drifted`);
  }
  const successes = attempts.filter(isReviewedSuccessfulMigration);
  assert.ok(successes.length <= 1, `${entry.migration} has duplicate successful rows`);
  for (const row of attempts) {
    if (!successes.includes(row)) {
      assert.notEqual(row.rolled_back_at, null, `${entry.migration} has an unresolved attempt`);
    }
  }
  return successes.length === 1;
}

function postureFromRow(row) {
  return Object.freeze({
    rlsEnabled: row.rls_enabled,
    rlsForced: row.rls_forced,
    policyCount: row.policy_count,
    ...Object.fromEntries(
      ["runtime", "staff", "accountDeletion", "public"].flatMap((role) =>
        TABLE_PRIVILEGES.map((privilege) => [
          `${role}${privilege}`,
          row[`${role === "accountDeletion" ? "account_deletion" : role}_${privilege.toLowerCase()}`],
        ])),
    ),
    runtimeAnyColumn: row.runtime_any_column,
    staffAnyColumn: row.staff_any_column,
    accountDeletionAnyColumn: row.account_deletion_any_column,
    publicAnyColumn: row.public_any_column,
    nonOwnerTableAclCount: row.non_owner_table_acl_count,
    nonOwnerColumnAclCount: row.non_owner_column_acl_count,
  });
}

function hasPrivilege(privileges, privilege) {
  return privileges.includes(privilege.toUpperCase());
}

function assertRolePrivileges(posture, role, expectedPrivileges) {
  for (const privilege of TABLE_PRIVILEGES) {
    assert.equal(
      posture[`${role}${privilege}`],
      hasPrivilege(expectedPrivileges, privilege),
      `${role}${privilege} drifted`,
    );
  }
}

function assertReadyPosture(posture, release) {
  const expected = release.preparation.expectedPredecessorPosture;
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(posture[key], value, `${key} drifted before activation`);
  }
  for (const role of ["staff", "accountDeletion", "public"]) {
    for (const privilege of TABLE_PRIVILEGES) {
      assert.equal(posture[`${role}${privilege}`], false, `${role}${privilege} drifted`);
    }
  }
  for (const privilege of ["Truncate", "References", "Trigger"]) {
    assert.equal(posture[`runtime${privilege}`], false, `runtime${privilege} drifted`);
  }
  assert.equal(posture.runtimeAnyColumn, true, "runtime predecessor column authority drifted");
  assert.equal(posture.staffAnyColumn, false, "staff predecessor column authority drifted");
  assert.equal(
    posture.accountDeletionAnyColumn,
    false,
    "account-deletion predecessor column authority drifted",
  );
  assert.equal(posture.publicAnyColumn, false, "PUBLIC predecessor column authority drifted");
  assert.equal(
    posture.nonOwnerTableAclCount,
    release.predecessorRuntimePrivileges.length,
    "table ACL drifted before activation",
  );
  assert.equal(posture.nonOwnerColumnAclCount, 0, "column ACL drifted before activation");
}

function releaseTables(release) {
  return release.tables ?? [release.table];
}

function assertActivePosture(posture, release, tableName) {
  assert.equal(posture.rlsEnabled, true, "RLS is not enabled");
  assert.equal(posture.rlsForced, true, "RLS is not forced");
  assert.equal(
    posture.policyCount,
    release.policies.filter(
      (policy) => (policy.table ?? release.table) === tableName,
    ).length,
    "policy count drifted",
  );
  assertRolePrivileges(posture, "runtime", release.activatedRuntimePrivileges);
  assertRolePrivileges(posture, "staff", release.activatedStaffPrivileges);
  assertRolePrivileges(
    posture,
    "accountDeletion",
    release.activatedAccountDeletionPrivileges ?? [],
  );
  assertRolePrivileges(posture, "public", release.activatedPublicPrivileges);
  assert.equal(
    posture.runtimeAnyColumn,
    release.activatedRuntimePrivileges.some((privilege) => (
      ["SELECT", "INSERT", "UPDATE", "REFERENCES"].includes(privilege)
    )) || (release.activatedRuntimeColumns?.[tableName]?.length ?? 0) > 0,
    "runtime column authority drifted",
  );
  assert.equal(posture.staffAnyColumn, false, "staff column authority remains");
  assert.equal(
    posture.accountDeletionAnyColumn,
    false,
    "account-deletion column authority remains",
  );
  assert.equal(posture.publicAnyColumn, false, "PUBLIC column authority remains");
  assert.equal(
    posture.nonOwnerTableAclCount,
    release.activatedRuntimePrivileges.length
      + release.activatedStaffPrivileges.length
      + (release.activatedAccountDeletionPrivileges ?? []).length
      + release.activatedPublicPrivileges.length,
    "non-owner table ACL drifted",
  );
  assert.equal(
    posture.nonOwnerColumnAclCount,
    release.activatedRuntimeColumns?.[tableName]?.length ?? 0,
    "non-owner column ACL count drifted",
  );
}

function assertPolicySet(rows, expected) {
  assert.equal(rows.length, expected.length, "policy row count drifted");
  const expectedByName = new Map(expected.map((policy) => [policy.name, policy]));
  for (const row of rows) {
    const policy = expectedByName.get(row.name);
    assert.ok(policy, `unexpected policy ${row.name}`);
    assert.equal(row.command, policy.command, `${row.name} command drifted`);
    assert.equal(row.permissive, policy.permissive, `${row.name} permissiveness drifted`);
    assert.deepEqual(row.roles, policy.roles, `${row.name} roles drifted`);
    assert.equal(row.using, policy.using, `${row.name} USING drifted`);
    assert.equal(row.with_check, policy.withCheck, `${row.name} WITH CHECK drifted`);
    expectedByName.delete(row.name);
  }
  assert.equal(expectedByName.size, 0, "reviewed policy is absent");
}

function assertPolicies(rows, release, active, tableName) {
  assertPolicySet(
    rows,
    active
      ? release.policies.filter(
        (policy) => (policy.table ?? release.table) === tableName,
      )
      : [],
  );
}

export function assertCompanionAuthority(posture, policyRows, authority, active) {
  const expectedPrivileges = active
    ? authority.activatedPrivileges
    : authority.predecessorPrivileges;
  const expectedPolicies = active
    ? authority.activatedPolicies
    : authority.predecessorPolicies;
  assert.equal(posture.rlsEnabled, true, "companion RLS is not enabled");
  assert.equal(posture.rlsForced, true, "companion RLS is not forced");
  assert.equal(posture.policyCount, expectedPolicies.length, "companion policy count drifted");
  assertRolePrivileges(posture, "runtime", []);
  assertRolePrivileges(posture, "staff", []);
  assertRolePrivileges(posture, "accountDeletion", expectedPrivileges);
  assertRolePrivileges(posture, "public", []);
  assert.equal(posture.runtimeAnyColumn, false, "companion runtime column authority remains");
  assert.equal(posture.staffAnyColumn, false, "companion staff column authority remains");
  assert.equal(
    posture.accountDeletionAnyColumn,
    true,
    "companion account-deletion column authority is absent",
  );
  assert.equal(posture.publicAnyColumn, false, "companion PUBLIC column authority remains");
  assert.equal(
    posture.nonOwnerTableAclCount,
    expectedPrivileges.length,
    "companion non-owner table ACL drifted",
  );
  assert.equal(posture.nonOwnerColumnAclCount, 0, "companion column ACL drifted");
  assertPolicySet(policyRows, expectedPolicies);
}

function assertRestrictedRole(row, name) {
  assert.ok(row, `${name} role is absent`);
  assert.equal(row.rolname, name, `${name} role name drifted`);
  assert.equal(row.rolsuper, false, `${name} is superuser`);
  assert.equal(row.rolinherit, false, `${name} inherits privileges`);
  assert.equal(row.rolcanlogin, true, `${name} cannot log in`);
  assert.equal(row.rolcreatedb, false, `${name} can create databases`);
  assert.equal(row.rolcreaterole, false, `${name} can create roles`);
  assert.equal(row.rolreplication, false, `${name} can replicate`);
  assert.equal(row.rolbypassrls, false, `${name} bypasses RLS`);
}

function expectedFunctions(verified, active, ledger) {
  const entries = verified.preparation.release.functions.map((entry) => {
    const source = verified.preparation.functionSources.get(entry.name);
    // A historical comparison can span a correction. Each snapshot must still
    // match the single exact generation established by its own migration ledger.
    let allowed = entry.sourceSha256s;
    if (entry.correction !== undefined) {
      assert.equal(allowed.length, 2);
      const corrected = successfulMigration(ledger, entry.correction);
      if (corrected) assert.equal(active, true, "correction requires active RLS");
      allowed = [allowed[corrected ? 1 : 0]];
    }
    return {
      name: entry.name,
      arguments: entry.arguments,
      executeRoles: privateTableFunctionExecuteRoles(entry),
      securityDefiner: entry.securityDefiner ?? true,
      volatility: entry.volatility,
      ...(entry.sourceSha256s === undefined
        ? { source }
        : {
            sourceSha256: createHash("sha256").update(source, "utf8").digest("hex"),
            sourceSha256s: allowed,
          }),
    };
  });
  for (const entry of verified.preparation.release.retainedFunctions ?? []) {
    entries.push({
      name: entry.name,
      arguments: entry.arguments,
      executeRoles: privateTableFunctionExecuteRoles(entry),
      securityDefiner: entry.securityDefiner ?? true,
      volatility: entry.volatility,
      sourceSha256: entry.sourceSha256,
      sourceSha256s: entry.sourceSha256s,
    });
  }
  const entryByIdentity = new Map(entries.map((entry) => [
    `${entry.name}(${entry.arguments})`,
    entry,
  ]));
  for (const replacement of (
    verified.release.functionChanges.inPlaceReplacements ?? []
  )) {
    const identity = `${replacement.name}(${replacement.arguments})`;
    if (entryByIdentity.has(identity)) continue;
    const predecessor = {
      name: replacement.name,
      arguments: replacement.arguments,
      executeRoles: [...replacement.executeRoles],
      securityDefiner: replacement.securityDefiner,
      volatility: replacement.volatility,
      source: verified.inPlacePredecessorSources.get(replacement.name),
    };
    assert.equal(
      typeof predecessor.source,
      "string",
      `${replacement.name} external predecessor is absent`,
    );
    entries.push(predecessor);
    entryByIdentity.set(identity, predecessor);
  }
  for (const successor of verified.release.reviewedSuccessorFunctions ?? []) {
    const identity = `${successor.name}(${successor.arguments})`;
    const existing = entryByIdentity.get(identity);
    if (existing) {
      existing.optional = true;
      continue;
    }
    const optional = {
      name: successor.name,
      arguments: successor.arguments,
      executeRoles: privateTableFunctionExecuteRoles(successor),
      securityDefiner: successor.securityDefiner,
      volatility: successor.volatility,
      sourceMd5: successor.sourceMd5,
      optional: true,
    };
    entries.push(optional);
    entryByIdentity.set(identity, optional);
  }
  for (const retained of verified.release.functionChanges.retained) {
    entries.push({
      name: retained.name,
      arguments: retained.arguments,
      executeRoles: [active
        ? retained.activatedExecuteRole
        : retained.predecessorExecuteRole].filter((role) => role !== "none"),
      securityDefiner: retained.securityDefiner,
      sourceMd5: retained.sourceMd5,
    });
  }
  if (active) {
    for (const replacement of verified.release.functionChanges.replacements) {
      const predecessorIndex = entries.findIndex((entry) => (
        entry.name === replacement.name && entry.arguments === replacement.arguments
      ));
      assert.notEqual(predecessorIndex, -1, `${replacement.name} predecessor is absent`);
      const predecessor = entries.splice(predecessorIndex, 1)[0];
      entries.push({
        ...predecessor,
        name: replacement.compatibilityName,
        executeRoles: [],
      });
      entries.push({
        name: replacement.name,
        arguments: replacement.arguments,
        executeRoles: predecessor.executeRoles,
        source: verified.activeFunctionSources.get(replacement.name),
      });
    }
    for (const replacement of (
      verified.release.functionChanges.inPlaceReplacements ?? []
    )) {
      const index = entries.findIndex((entry) => (
        entry.name === replacement.name
        && entry.arguments === replacement.arguments
      ));
      assert.notEqual(index, -1, `${replacement.name} predecessor is absent`);
      entries[index] = {
        ...entries[index],
        source: verified.activeFunctionSources.get(replacement.name),
        sourceMd5: undefined,
        sourceSha256: undefined,
      };
    }
    for (const addition of verified.release.functionChanges.additions) {
      entries.push({
        name: addition.name,
        arguments: addition.arguments,
        executeRoles: addition.executeRole === "none" ? [] : [addition.executeRole],
        securityDefiner: addition.securityDefiner ?? true,
        volatility: addition.volatility,
        source: verified.activeFunctionSources.get(addition.name),
      });
    }
  }
  return entries;
}

function functionEvidenceIdentity(entry) {
  return `${entry.name}(${entry.arguments})`;
}

export function assertPrivateTableRlsActivationFunctionBoundary(
  previousFunctions,
  currentFunctions,
  release,
) {
  const acceptedSources = new Map(
    (release.preparationReleaseId === undefined
      ? []
      : [
          ...privateTablePreparation(release.preparationReleaseId).functions,
          ...(privateTablePreparation(release.preparationReleaseId).retainedFunctions ?? []),
        ])
      .filter((entry) => entry.sourceSha256s !== undefined)
      .map((entry) => [
        functionEvidenceIdentity(entry),
        entry.sourceSha256s,
      ]),
  );
  const optionalIdentities = new Set(
    (release.reviewedSuccessorFunctions ?? []).map(functionEvidenceIdentity),
  );
  const isOptional = (entry) => optionalIdentities.has(functionEvidenceIdentity(entry));
  const normalizeAcceptedSource = (entry) => {
    const accepted = acceptedSources.get(functionEvidenceIdentity(entry));
    if (accepted === undefined) return entry;
    assert.equal(
      accepted.includes(entry.sourceSha256),
      true,
      `${functionEvidenceIdentity(entry)} body is not a reviewed generation`,
    );
    return { ...entry, sourceSha256: accepted[0] };
  };
  assert.deepEqual(
    previousFunctions
      .filter((entry) => !isOptional(entry))
      .map(normalizeAcceptedSource),
    currentFunctions
      .filter((entry) => !isOptional(entry))
      .map(normalizeAcceptedSource),
    "function boundary changed during activation",
  );

  const currentByIdentity = new Map(
    currentFunctions.map((entry) => [functionEvidenceIdentity(entry), entry]),
  );
  for (const previous of previousFunctions.filter(isOptional)) {
    assert.deepEqual(
      currentByIdentity.get(functionEvidenceIdentity(previous)),
      previous,
      "reviewed successor function boundary changed during activation",
    );
  }
}

async function readFunctions(client, verified, tableOwner, active, ledger) {
  const expectedEntries = expectedFunctions(verified, active, ledger);
  const identities = expectedEntries.map((entry) => (
    `public.${entry.name}(${entry.arguments})`
  ));
  const rows = (await client.query(`
    WITH expected(identity) AS (
      SELECT pg_catalog.unnest($1::text[])
    )
    SELECT procedure.proname AS function_name,
           pg_catalog.oidvectortypes(procedure.proargtypes)::text AS identity_arguments,
           owner.rolname AS owner_name,
           owner.rolsuper OR owner.rolbypassrls AS owner_bypasses_rls,
           procedure.prosecdef AS security_definer,
           procedure.provolatile AS volatility,
           procedure.proconfig AS configuration,
           procedure.prosrc AS source,
           pg_catalog.has_function_privilege(
             'grainline_app_runtime', procedure.oid, 'EXECUTE'
           ) AS runtime_execute,
           pg_catalog.has_function_privilege(
             'grainline_staff_read_runtime', procedure.oid, 'EXECUTE'
           ) AS staff_execute,
           pg_catalog.has_function_privilege(
             'grainline_account_deletion_runtime', procedure.oid, 'EXECUTE'
           ) AS account_deletion_execute,
           pg_catalog.has_function_privilege(0, procedure.oid, 'EXECUTE')
             AS public_execute,
           ARRAY(
             SELECT DISTINCT privilege_role.rolname
               FROM pg_catalog.aclexplode(
                 COALESCE(
                   procedure.proacl,
                   pg_catalog.acldefault('f', procedure.proowner)
                 )
               ) AS acl
               JOIN pg_catalog.pg_roles AS privilege_role
                 ON privilege_role.oid = acl.grantee
              WHERE acl.privilege_type = 'EXECUTE'
                AND acl.grantee <> procedure.proowner
                AND acl.grantee <> 0
                AND privilege_role.rolname NOT IN (
                  'grainline_app_runtime',
                  'grainline_staff_read_runtime',
                  'grainline_account_deletion_runtime'
                )
              ORDER BY privilege_role.rolname
           )::text[] AS unexpected_execute_roles
      FROM expected
      JOIN pg_catalog.pg_proc AS procedure
        ON procedure.oid = pg_catalog.to_regprocedure(expected.identity)
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = procedure.pronamespace
      JOIN pg_catalog.pg_roles AS owner ON owner.oid = procedure.proowner
     WHERE namespace.nspname = 'public'
     ORDER BY procedure.proname, identity_arguments
  `, [identities])).rows;
  const requiredFunctionCount = expectedEntries.filter(
    (entry) => entry.optional !== true,
  ).length;
  assert.ok(
    rows.length >= requiredFunctionCount && rows.length <= expectedEntries.length,
    "function count drifted",
  );
  const expected = new Map(expectedEntries.map((entry) => [
    `${entry.name}(${entry.arguments})`,
    entry,
  ]));
  for (const row of rows) {
    const identity = `${row.function_name}(${row.identity_arguments})`;
    const entry = expected.get(identity);
    assert.ok(entry, `unexpected function overload ${identity}`);
    assert.equal(row.owner_name, tableOwner, `${identity} owner drifted`);
    assert.equal(row.owner_bypasses_rls, true, `${identity} owner cannot bypass RLS`);
    assert.equal(
      row.security_definer,
      entry.securityDefiner ?? true,
      `${identity} security mode drifted`,
    );
    if (entry.volatility !== undefined) {
      assert.equal(row.volatility, entry.volatility, `${identity} volatility drifted`);
    }
    assert.deepEqual(row.configuration, ["search_path=pg_catalog"], `${identity} search_path drifted`);
    assert.equal(
      row.runtime_execute,
      entry.executeRoles.includes("runtime"),
      `${identity} runtime EXECUTE drifted`,
    );
    assert.equal(
      row.staff_execute,
      entry.executeRoles.includes("staff"),
      `${identity} staff EXECUTE drifted`,
    );
    assert.equal(
      row.account_deletion_execute,
      entry.executeRoles.includes("account_deletion"),
      `${identity} account-deletion EXECUTE drifted`,
    );
    assert.equal(row.public_execute, false, `${identity} PUBLIC EXECUTE is present`);
    assert.deepEqual(
      row.unexpected_execute_roles,
      [],
      `${identity} grants EXECUTE to an unexpected role`,
    );
    if (entry.source !== undefined) {
      assert.equal(row.source, entry.source, `${identity} body drifted`);
    } else if (entry.sourceMd5 !== undefined) {
      assert.equal(
        createHash("md5").update(row.source, "utf8").digest("hex"),
        entry.sourceMd5,
        `${identity} body drifted`,
      );
    } else {
      assert.equal(
        (entry.sourceSha256s ?? [entry.sourceSha256]).includes(
          createHash("sha256").update(row.source, "utf8").digest("hex"),
        ),
        true,
        `${identity} body drifted`,
      );
    }
    expected.delete(identity);
  }
  assert.equal(
    [...expected.values()].filter((entry) => entry.optional !== true).length,
    0,
    "reviewed function is absent",
  );
  return rows.map((row) => Object.freeze({
    name: row.function_name,
    arguments: row.identity_arguments,
    owner: row.owner_name,
    securityDefiner: row.security_definer,
    configuration: row.configuration,
    runtimeExecute: row.runtime_execute,
    staffExecute: row.staff_execute,
    accountDeletionExecute: row.account_deletion_execute,
    publicExecute: row.public_execute,
    unexpectedExecuteRoles: row.unexpected_execute_roles,
    sourceSha256: createHash("sha256").update(row.source, "utf8").digest("hex"),
  }));
}

export async function inspectPrivateTableRlsActivationProduction(
  env = process.env,
  { Client = pg.Client, rootDir = process.cwd() } = {},
) {
  const directUrl = required(env, "DIRECT_URL");
  const releaseId = required(env, "PRIVATE_TABLE_RLS_ACTIVATION_RELEASE_ID");
  const phase = required(env, "PRIVATE_TABLE_RLS_ACTIVATION_PHASE");
  const evidencePath = required(env, "PRIVATE_TABLE_RLS_ACTIVATION_EVIDENCE_PATH");
  const releaseCommit = required(env, "PRODUCTION_MIGRATION_RELEASE_COMMIT");
  if (!PHASES.has(phase)) throw new Error("activation phase is invalid");
  if (!COMMIT.test(releaseCommit)) throw new Error("release commit is invalid");

  const verified = verifyPrivateTableRlsActivationSource(releaseId, rootDir);
  const release = privateTableRlsActivation(releaseId);
  const parsed = new URL(directUrl);
  const client = new Client({
    connectionString: directUrl,
    ...postgresChannelBindingClientOptions(parsed),
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 10_000,
    statement_timeout: 20_000,
    query_timeout: 25_000,
    application_name: "grainline-private-table-rls-activation-inspect",
  });
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const tables = releaseTables(release);
    const companionAuthority = release.companionAuthority;
    const inspectedTables = companionAuthority === undefined
      ? tables
      : [...tables, companionAuthority.table];
    const rows = (await client.query(`
      SELECT pg_catalog.current_database() AS database_name,
             current_user AS current_user_name,
             session_user AS session_user_name,
             target.relname AS table_name,
             owner.rolname AS table_owner_name,
             owner.rolsuper OR owner.rolbypassrls AS owner_bypasses_rls,
             target.relrowsecurity AS rls_enabled,
             target.relforcerowsecurity AS rls_forced,
             (SELECT pg_catalog.count(*)::integer
                FROM pg_catalog.pg_policy AS policy
               WHERE policy.polrelid = target.oid) AS policy_count,
             pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'SELECT') AS runtime_select,
             pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'INSERT') AS runtime_insert,
             pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'UPDATE') AS runtime_update,
             pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'DELETE') AS runtime_delete,
             pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'TRUNCATE') AS runtime_truncate,
             pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'REFERENCES') AS runtime_references,
             pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'TRIGGER') AS runtime_trigger,
             pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'SELECT') AS staff_select,
             pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'INSERT') AS staff_insert,
             pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'UPDATE') AS staff_update,
             pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'DELETE') AS staff_delete,
             pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'TRUNCATE') AS staff_truncate,
             pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'REFERENCES') AS staff_references,
             pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'TRIGGER') AS staff_trigger,
             pg_catalog.has_table_privilege('grainline_account_deletion_runtime', target.oid, 'SELECT') AS account_deletion_select,
             pg_catalog.has_table_privilege('grainline_account_deletion_runtime', target.oid, 'INSERT') AS account_deletion_insert,
             pg_catalog.has_table_privilege('grainline_account_deletion_runtime', target.oid, 'UPDATE') AS account_deletion_update,
             pg_catalog.has_table_privilege('grainline_account_deletion_runtime', target.oid, 'DELETE') AS account_deletion_delete,
             pg_catalog.has_table_privilege('grainline_account_deletion_runtime', target.oid, 'TRUNCATE') AS account_deletion_truncate,
             pg_catalog.has_table_privilege('grainline_account_deletion_runtime', target.oid, 'REFERENCES') AS account_deletion_references,
             pg_catalog.has_table_privilege('grainline_account_deletion_runtime', target.oid, 'TRIGGER') AS account_deletion_trigger,
             pg_catalog.has_table_privilege(0, target.oid, 'SELECT') AS public_select,
             pg_catalog.has_table_privilege(0, target.oid, 'INSERT') AS public_insert,
             pg_catalog.has_table_privilege(0, target.oid, 'UPDATE') AS public_update,
             pg_catalog.has_table_privilege(0, target.oid, 'DELETE') AS public_delete,
             pg_catalog.has_table_privilege(0, target.oid, 'TRUNCATE') AS public_truncate,
             pg_catalog.has_table_privilege(0, target.oid, 'REFERENCES') AS public_references,
             pg_catalog.has_table_privilege(0, target.oid, 'TRIGGER') AS public_trigger,
             pg_catalog.has_any_column_privilege(
               'grainline_app_runtime', target.oid, 'SELECT,INSERT,UPDATE,REFERENCES'
             ) AS runtime_any_column,
             pg_catalog.has_any_column_privilege(
               'grainline_staff_read_runtime', target.oid, 'SELECT,INSERT,UPDATE,REFERENCES'
             ) AS staff_any_column,
             pg_catalog.has_any_column_privilege(
               'grainline_account_deletion_runtime', target.oid, 'SELECT,INSERT,UPDATE,REFERENCES'
             ) AS account_deletion_any_column,
             pg_catalog.has_any_column_privilege(
               0, target.oid, 'SELECT,INSERT,UPDATE,REFERENCES'
             ) AS public_any_column,
             (SELECT pg_catalog.count(*)::integer
                FROM pg_catalog.aclexplode(
                  COALESCE(target.relacl, pg_catalog.acldefault('r', target.relowner))
                ) AS acl
               WHERE acl.grantee <> target.relowner) AS non_owner_table_acl_count,
             (SELECT pg_catalog.count(*)::integer
                FROM pg_catalog.pg_attribute AS attribute
                CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS acl
               WHERE attribute.attrelid = target.oid
                 AND attribute.attnum > 0
                 AND NOT attribute.attisdropped
                 AND acl.grantee <> target.relowner) AS non_owner_column_acl_count
        FROM pg_catalog.pg_class AS target
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid = target.relnamespace
        JOIN pg_catalog.pg_roles AS owner ON owner.oid = target.relowner
       WHERE namespace.nspname = 'public'
         AND target.relname = ANY($1::text[])
         AND target.relkind = 'r'
       ORDER BY target.relname
    `, [inspectedTables])).rows;
    assert.equal(rows.length, inspectedTables.length, "reviewed table set is incomplete");
    const rowByTable = new Map(
      rows.map((row) => [row.table_name ?? release.table, row]),
    );
    for (const table of inspectedTables) {
      const row = rowByTable.get(table);
      assert.ok(row, `${table} is absent`);
      assert.equal(row.current_user_name, row.session_user_name, "owner session is indirect");
      assert.equal(row.current_user_name, row.table_owner_name, `${table} session is not table owner`);
      assert.equal(row.owner_bypasses_rls, true, `${table} owner cannot bypass FORCE`);
    }
    const primaryRow = rowByTable.get(release.table);

    const roles = (await client.query(`
      SELECT rolname, rolsuper, rolinherit, rolcanlogin, rolcreatedb,
             rolcreaterole, rolreplication, rolbypassrls
        FROM pg_catalog.pg_roles
       WHERE rolname = ANY($1::text[])
       ORDER BY rolname
    `, [[
      "grainline_account_deletion_runtime",
      "grainline_app_runtime",
      "grainline_staff_read_runtime",
    ]])).rows;
    assert.equal(roles.length, 3, "restricted role count drifted");
    assertRestrictedRole(
      roles.find((entry) => entry.rolname === "grainline_app_runtime"),
      "grainline_app_runtime",
    );
    assertRestrictedRole(
      roles.find((entry) => entry.rolname === "grainline_staff_read_runtime"),
      "grainline_staff_read_runtime",
    );
    assertRestrictedRole(
      roles.find((entry) => entry.rolname === "grainline_account_deletion_runtime"),
      "grainline_account_deletion_runtime",
    );

    const policies = (await client.query(`
      SELECT target.relname AS table_name,
             policy.polname AS name,
             policy.polcmd AS command,
             policy.polpermissive AS permissive,
             ARRAY(
               SELECT CASE
                        WHEN role_oid = 0 THEN 'PUBLIC'
                        ELSE pg_catalog.pg_get_userbyid(role_oid)
                      END
                 FROM pg_catalog.unnest(policy.polroles) AS role_oid
                ORDER BY 1
             )::text[] AS roles,
             pg_catalog.pg_get_expr(policy.polqual, policy.polrelid, false) AS "using",
             pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid, false) AS with_check
        FROM pg_catalog.pg_policy AS policy
        JOIN pg_catalog.pg_class AS target ON target.oid = policy.polrelid
        JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = target.relnamespace
       WHERE namespace.nspname = 'public'
         AND target.relname = ANY($1::text[])
       ORDER BY target.relname, policy.polname
    `, [inspectedTables])).rows;

    const corrections = verified.preparation.release.functions
      .filter((entry) => entry.correction !== undefined)
      .map((entry) => entry.correction.migration);
    const ledger = (await client.query(`
      SELECT migration_name, checksum, finished_at, rolled_back_at,
             applied_steps_count::integer AS applied_steps_count
        FROM public._prisma_migrations
       WHERE migration_name = ANY($1::text[])
       ORDER BY migration_name, started_at
    `, [[release.preparation.migration, release.migration, ...corrections]])).rows;
    assert.equal(
      successfulMigration(ledger, release.preparation),
      true,
      "compatible preparation is not applied",
    );
    const recorded = successfulMigration(ledger, release);
    if (!recorded) {
      assert.equal(
        ledger.some((row) => corrections.includes(row.migration_name)),
        false,
        "correction cannot precede activation",
      );
    }
    const postures = Object.fromEntries(
      tables.map((table) => [table, postureFromRow(rowByTable.get(table))]),
    );
    const companionPosture = companionAuthority === undefined
      ? undefined
      : postureFromRow(rowByTable.get(companionAuthority.table));
    const companionPolicies = companionAuthority === undefined
      ? []
      : policies.filter((policy) => policy.table_name === companionAuthority.table);
    let activeCatalog = false;
    try {
      for (const table of tables) {
        assertActivePosture(postures[table], release, table);
        assertPolicies(
          policies.filter(
            (policy) => (policy.table_name ?? release.table) === table,
          ),
          release,
          true,
          table,
        );
      }
      if (companionAuthority !== undefined) {
        assertCompanionAuthority(
          companionPosture,
          companionPolicies,
          companionAuthority,
          true,
        );
      }
      activeCatalog = true;
    } catch (activeError) {
      try {
        for (const table of tables) {
          assertReadyPosture(postures[table], release);
          assertPolicies(
            policies.filter(
              (policy) => (policy.table_name ?? release.table) === table,
            ),
            release,
            false,
            table,
          );
        }
        if (companionAuthority !== undefined) {
          assertCompanionAuthority(
            companionPosture,
            companionPolicies,
            companionAuthority,
            false,
          );
        }
      } catch {
        throw activeError;
      }
    }
    if (recorded) assert.equal(activeCatalog, true, "recorded activation has predecessor posture");
    const state = recorded
      ? "active"
      : activeCatalog
        ? "active_unrecorded"
        : "ready";
    if (phase === "postflight") assert.equal(state, "active", "activation is not applied");

    const functions = await readFunctions(
      client,
      verified,
      primaryRow.table_owner_name,
      activeCatalog,
      ledger,
    );
    await client.query("COMMIT");
    const evidence = Object.freeze({
      releaseId,
      releaseCommit,
      phase,
      state,
      preparationMigration: release.preparation.migration,
      activationMigration: release.migration,
      activationMigrationSha256: verified.migrationDigest,
      rollbackSha256: verified.rollbackDigest,
      databaseName: primaryRow.database_name,
      migrationRole: primaryRow.current_user_name,
      table: release.table,
      tables,
      roles: roles.map((entry) => Object.freeze({ ...entry })),
      posture: postures[release.table],
      postures,
      policies: policies.map((entry) => Object.freeze({ ...entry })),
      companionAuthority: companionAuthority === undefined
        ? null
        : Object.freeze({
          table: companionAuthority.table,
          posture: companionPosture,
          policies: companionPolicies.map((entry) => Object.freeze({ ...entry })),
        }),
      functions,
      productionChanged: false,
      containsRowData: false,
    });
    const previousPath = env.PRIVATE_TABLE_RLS_ACTIVATION_PREVIOUS_EVIDENCE_PATH?.trim();
    if (phase === "postflight") {
      if (!previousPath) throw new Error("previous activation evidence is required");
      const previous = JSON.parse(readFileSync(previousPath, "utf8"));
      assert.equal(previous.releaseId, evidence.releaseId, "release evidence drifted");
      assert.equal(previous.releaseCommit, evidence.releaseCommit, "commit evidence drifted");
      assert.equal(previous.activationMigration, evidence.activationMigration, "migration evidence drifted");
      assert.equal(
        ["ready", "active_unrecorded", "active"].includes(previous.state),
        true,
      );
      assert.deepEqual(previous.roles, evidence.roles, "restricted roles changed during activation");
      const changes = release.functionChanges;
      if (
        changes.retained.length === 0
        && changes.replacements.length === 0
        && (changes.inPlaceReplacements ?? []).length === 0
        && changes.additions.length === 0
      ) {
        assertPrivateTableRlsActivationFunctionBoundary(
          previous.functions,
          evidence.functions,
          release,
        );
      }
    }
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    return evidence;
  } finally {
    try { await client.query("ROLLBACK"); } catch {}
    try { await client.end(); } catch {}
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  inspectPrivateTableRlsActivationProduction()
    .then((evidence) => process.stdout.write(`${evidence.state}\n`))
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
