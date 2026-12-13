#!/usr/bin/env node

import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";

import {
  privateTableFunctionExecuteRoles,
  privateTablePreparationReleaseIds,
  verifyPrivateTablePreparationSource,
} from "./private-table-preparation-catalog.mjs";
import {
  verifyPrivateTableRlsActivationSource,
} from "./private-table-rls-activation-catalog.mjs";
import {
  assertVercelRuntimeDatabaseIsolation,
} from "./guard-runtime-db-env.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import {
  reviewedUserClerkLifecycleSource,
} from "./user-clerk-lifecycle-production-inspect.mjs";

const { Client } = pg;
export const PRIVATE_TABLE_RUNTIME_READINESS_RELEASE_SELECTIONS = Object.freeze([
  "owner_social_verification_v1",
  "block_report_seller_faq_v1",
  "listing_domain_v1",
  "admin_audit_log_v1",
]);
const MIGRATION_PATH_ENV_BY_RELEASE = Object.freeze({
  favorite_v1: "FAVORITE_PREPARATION_MIGRATION_PATH",
  follow_v1: "FOLLOW_PREPARATION_MIGRATION_PATH",
  review_vote_v1: "REVIEW_VOTE_PREPARATION_MIGRATION_PATH",
  maker_verification_v1: "MAKER_VERIFICATION_PREPARATION_MIGRATION_PATH",
  block_v1: "BLOCK_PREPARATION_MIGRATION_PATH",
  user_report_v1: "USER_REPORT_PREPARATION_MIGRATION_PATH",
  seller_faq_v1: "SELLER_FAQ_PREPARATION_MIGRATION_PATH",
  listing_domain_v1: "LISTING_DOMAIN_PREPARATION_MIGRATION_PATH",
  admin_audit_log_v1: "ADMIN_AUDIT_LOG_PREPARATION_MIGRATION_PATH",
});

export function privateTableRuntimeReadinessMigrationOverride(
  releaseId,
  env = process.env,
) {
  const envName = MIGRATION_PATH_ENV_BY_RELEASE[releaseId];
  const configured = envName ? env[envName] : undefined;
  if (!configured) return undefined;
  return configured.endsWith("/migration.sql")
    ? configured
    : `${configured}/migration.sql`;
}

function sourceSha256(source) {
  return createHash("sha256").update(source, "utf8").digest("hex");
}

export function privateTableRuntimeReadinessFunctionsForSelections(
  releaseSelections,
) {
  const latestByRoleAndIdentity = new Map();
  for (const selection of releaseSelections) {
    for (const releaseId of privateTablePreparationReleaseIds(selection)) {
      const verified = verifyPrivateTablePreparationSource(
        releaseId,
        process.cwd(),
        privateTableRuntimeReadinessMigrationOverride(releaseId),
      );
      const activated = releaseId === "admin_audit_log_v1"
        ? verifyPrivateTableRlsActivationSource(releaseId, process.cwd())
        : undefined;
      for (const entry of verified.release.functions) {
        for (const executeRole of privateTableFunctionExecuteRoles(entry)) {
          if (executeRole !== "runtime" && executeRole !== "staff") continue;
          const preparationSourceSha256 = sourceSha256(
            verified.functionSources.get(entry.name),
          );
          const activatedSource = activated?.activeFunctionSources.get(entry.name);
          const sourceSha256s = Object.freeze([
            ...new Set([
              preparationSourceSha256,
              ...(activatedSource === undefined
                ? []
                : [sourceSha256(activatedSource)]),
            ]),
          ]);
          const readiness = Object.freeze({
            identity: `${entry.name}(${entry.arguments})`,
            executeRole,
            sourceSha256: preparationSourceSha256,
            sourceSha256s,
            sourceSha256ByGeneration: activatedSource === undefined
              ? undefined
              : Object.freeze({
                preparation: preparationSourceSha256,
                activated: sourceSha256(activatedSource),
              }),
          });
          latestByRoleAndIdentity.set(
            `${readiness.executeRole}\u0000${readiness.identity}`,
            readiness,
          );
        }
      }
    }
  }
  return Object.freeze([...latestByRoleAndIdentity.values()]);
}

// The historical replay moves this file aside before running the app tests.
// Keep Vercel on the canonical file. Both paths verify the same reviewed SHA.
export function clerkReadinessReplayPath(env = process.env) {
  if (env.GITHUB_ACTIONS !== "true" || env.VERCEL || env.VERCEL_ENV
    || !env.RUNNER_TEMP || !isAbsolute(env.RUNNER_TEMP)) return undefined;
  const held = join(env.RUNNER_TEMP, "user-clerk-lifecycle-sync", "migration", "migration.sql");
  return env.USER_CLERK_LIFECYCLE_SYNC_MIGRATION_PATH === held ? held : undefined;
}

const userClerkLifecycleSource = reviewedUserClerkLifecycleSource(process.cwd(), clerkReadinessReplayPath());
export const USER_CLERK_LIFECYCLE_RUNTIME_READINESS_FUNCTIONS = Object.freeze(
  userClerkLifecycleSource.functions.map((entry) => Object.freeze({
    identity: entry.signature.replace(/^public\./u, ""),
    executeRole: entry.role,
    sourceSha256: entry.sourceSha256,
    sourceSha256s: Object.freeze([entry.sourceSha256]),
  })),
);

export const PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS = Object.freeze(
  [
    ...privateTableRuntimeReadinessFunctionsForSelections(
      PRIVATE_TABLE_RUNTIME_READINESS_RELEASE_SELECTIONS,
    ),
    ...USER_CLERK_LIFECYCLE_RUNTIME_READINESS_FUNCTIONS,
  ],
);

const stopped = () => new Error(
  "private-table runtime readiness gate stopped; preparation is absent or authority drifted",
);

export function collectPrivateTableRuntimeReadinessIssues(
  rows,
  expectedFunctions,
  expectedRole,
) {
  const issues = [];
  const values = Array.isArray(rows) ? rows : [];
  const expectedByIdentity = new Map(
    expectedFunctions.map((entry) => [entry.identity, entry]),
  );
  const observedGenerations = new Set();
  if (values.length !== expectedFunctions.length) {
    issues.push("private-table function inventory is not exact");
  }
  for (const row of values) {
    const identity = String(row?.function_identity ?? "");
    const expected = expectedByIdentity.get(identity);
    if (!expected) {
      issues.push("unexpected private-table function identity");
      continue;
    }
    expectedByIdentity.delete(identity);
    if (
      row?.current_user_name !== expectedRole
      || row?.session_user_name !== expectedRole
      || row?.database_name !== "neondb"
      || row?.read_only !== true
    ) {
      issues.push(`${identity} database identity drifted`);
    }
    if (row?.function_exists !== true || row?.function_execute !== true) {
      issues.push(`${identity} is absent or not executable`);
    }
    const observedSourceSha256 = typeof row?.source === "string"
      ? sourceSha256(row.source)
      : undefined;
    if (observedSourceSha256 === undefined
      || !(expected.sourceSha256s ?? [expected.sourceSha256]).includes(
        observedSourceSha256,
      )) {
      issues.push(`${identity} body drifted`);
    } else if (expected.sourceSha256ByGeneration !== undefined) {
      if (observedSourceSha256 === expected.sourceSha256ByGeneration.preparation) {
        observedGenerations.add("preparation");
      }
      if (observedSourceSha256 === expected.sourceSha256ByGeneration.activated) {
        observedGenerations.add("activated");
      }
    }
  }
  if (observedGenerations.size > 1) {
    issues.push("AdminAuditLog function body generation is not coherent");
  }
  for (const identity of expectedByIdentity.keys()) {
    issues.push(`missing required function ${identity}`);
  }
  return [...new Set(issues)];
}

async function inspectRole({
  ClientImpl,
  connectionString,
  expectedFunctions,
  expectedRole,
  applicationName,
}) {
  if (expectedFunctions.length === 0) return;
  const client = new ClientImpl({
    connectionString,
    ...postgresChannelBindingClientOptions(new URL(connectionString)),
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
    query_timeout: 20_000,
    application_name: applicationName,
  });
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await client.query(`
      WITH expected(function_identity) AS (
        SELECT pg_catalog.unnest($1::text[])
      )
      SELECT expected.function_identity,
             current_user::text AS current_user_name,
             session_user::text AS session_user_name,
             current_database()::text AS database_name,
             pg_catalog.current_setting('transaction_read_only') = 'on' AS read_only,
             procedure.oid IS NOT NULL AS function_exists,
             COALESCE(pg_catalog.has_function_privilege(
               current_user,
               procedure.oid,
               'EXECUTE'
             ), false) AS function_execute,
             procedure.prosrc AS source
        FROM expected
        LEFT JOIN pg_catalog.pg_proc AS procedure
          ON procedure.oid = pg_catalog.to_regprocedure(expected.function_identity)
       ORDER BY expected.function_identity
    `, [expectedFunctions.map((entry) => entry.identity)]);
    if (
      collectPrivateTableRuntimeReadinessIssues(
        result.rows,
        expectedFunctions,
        expectedRole,
      ).length > 0
    ) {
      throw stopped();
    }
    await client.query("COMMIT");
  } catch {
    try { await client.query("ROLLBACK"); } catch { /* preserve bounded failure */ }
    throw stopped();
  } finally {
    try { await client.end(); } catch { /* connection is already unusable */ }
  }
}

export async function verifyPrivateTableRuntimeReadiness({
  env = process.env,
  ClientImpl = Client,
} = {}) {
  if (env.VERCEL !== "1" || env.VERCEL_ENV !== "production") {
    return Object.freeze({ enforced: false, environment: env.VERCEL_ENV ?? null });
  }
  assertVercelRuntimeDatabaseIsolation(env, {
    requireOrderStaffReadDatabase: true,
  });
  const runtimeFunctions = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(
    (entry) => entry.executeRole === "runtime",
  );
  const staffFunctions = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(
    (entry) => entry.executeRole === "staff",
  );
  await inspectRole({
    ClientImpl,
    connectionString: env.DATABASE_URL,
    expectedFunctions: runtimeFunctions,
    expectedRole: "grainline_app_runtime",
    applicationName: "grainline-private-table-runtime-readiness",
  });
  await inspectRole({
    ClientImpl,
    connectionString: env.ORDER_STAFF_READ_DATABASE_URL,
    expectedFunctions: staffFunctions,
    expectedRole: "grainline_staff_read_runtime",
    applicationName: "grainline-private-table-staff-readiness",
  });
  return Object.freeze({
    enforced: true,
    environment: "production",
    releaseSelections: PRIVATE_TABLE_RUNTIME_READINESS_RELEASE_SELECTIONS,
    runtimeFunctionCount: runtimeFunctions.length,
    staffFunctionCount: staffFunctions.length,
    readOnly: true,
  });
}

async function main() {
  try {
    process.stdout.write(`${JSON.stringify(
      await verifyPrivateTableRuntimeReadiness(),
    )}\n`);
  } catch {
    process.stderr.write(`${stopped().message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
