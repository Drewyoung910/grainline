#!/usr/bin/env node

import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import pg from "pg";

import {
  STAFF_TICKET_INSPECTION,
  STAFF_TICKET_BODY,
  STAFF_TICKET_IDENTITY,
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
          // Builds of this successor must follow the reviewed database correction.
          // Runtime never needs permission to read the migration ledger.
          const requiredSourceSha256 = entry.correction === undefined
            ? preparationSourceSha256
            : entry.sourceSha256s[1];
          const activatedSource = activated?.activeFunctionSources.get(entry.name);
          const sourceSha256s = Object.freeze([
            ...new Set([
              requiredSourceSha256,
              ...(activatedSource === undefined
                ? []
                : [sourceSha256(activatedSource)]),
            ]),
          ]);
          const readiness = Object.freeze({
            identity: `${entry.name}(${entry.arguments})`,
            executeRole,
            sourceSha256: requiredSourceSha256,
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

// Pin installed corrections for current builds. Keep historical preparation
// and activation catalogs exact for their original inspections.
const replyValidator = "public.grainline_notification_preferences_valid(jsonb)";
const replyWriter = "public.grainline_user_owner_notification_preference_update(text, text, boolean)";

// The private core can be observed in pg_proc but must never be executable by the app.
const replyCore = Object.freeze({
  identity: 'public.grainline_notification_create_core(text, text, public."NotificationType", text, text, text)',
  sourceSha256: "dd491449529ead63191dc3a84cf41c4d5fdce8956d5140fa263e557af3a2e40e",
});

function currentRuntimeReadiness() {
  const entries = [...privateTableRuntimeReadinessFunctionsForSelections(
    PRIVATE_TABLE_RUNTIME_READINESS_RELEASE_SELECTIONS,
  )];
  const audit = "grainline_admin_audit_append(text, text, text, text, text, jsonb)";
  const cancel = "grainline_email_outbox_cancel_seller_broadcast(text)";
  const index = entries.findIndex((entry) => entry.identity === audit);
  if (
    entries[index]?.executeRole !== "runtime"
    || entries[index].sourceSha256 !== "fa6a7a107def4c7bb173b3fa82b7aa8c81fb201160e56886af1774f52d0ed5f5"
    || entries.some((entry) => entry.identity === cancel)
  ) throw new Error("shop removal runtime predecessor drifted");
  const required = (identity, sourceSha256) => Object.freeze({
    identity, executeRole: "runtime", sourceSha256,
    sourceSha256s: Object.freeze([sourceSha256]),
  });
  entries[index] = required(audit, "980d7fdc34d77223fbbb901278cf5ee76f67171e2636607a82843b6e0a8c9615");
  entries.push(required(cancel, "0427afb517b9ecabbeb93059b4fc723da59384bfe0c5df374badcc1089645eb5"));

  const featured = "grainline_seller_owner_featured_listing_toggle(text, text)";
  const writer = entries.findIndex((entry) => entry.identity === featured);
  if (
    entries[writer]?.executeRole !== "runtime"
    || entries[writer].sourceSha256 !== "43a52b3b7126fef70af88ea8401006c51bffb79acb31eddda97c847517fa8617"
  ) throw new Error("featured listing runtime predecessor drifted");
  entries[writer] = required(featured, "eaf645fa096f119924effdc7629775af1943cb41b10db099bb23c172568c7d10");

  entries.push(
    required(STAFF_TICKET_IDENTITY, STAFF_TICKET_BODY),
    required(
      "public.grainline_support_request_owner_export()",
      "02eb3d5841eee8aa0907b3d3b75dd36c29b34929e2d5841ca28912e584edf859",
    ),
    required(
      'public.grainline_notification_create_social_event(text, text, public."NotificationType", text, text, text)',
      "049eafda86793350f31b89ff9af1259f0ca0b3e3b4c6de187c4838013dd89a21",
    ),
    required(replyValidator, "5824b1c2f200ef968bbd0fffc739362b539a2b30878195545d5511b59336c2f9"),
    required(replyWriter, "51e8cfc87b3db2e84bf088f0eb7739120390165cefe90a9178e44644b2c4f873"),
  );
  return Object.freeze(entries);
}

export const PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS = currentRuntimeReadiness();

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
    if (identity === replyCore.identity) {
      if (row?.function_exists !== true || row?.function_execute !== false) {
        issues.push("review reply core is absent or not private");
      }
    } else if (row?.function_exists !== true || row?.function_execute !== true) {
      issues.push(`${identity} is absent or not executable`);
    }
    if (identity === replyValidator && row?.reply_enum !== true) {
      issues.push("review reply notification type is absent");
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
             procedure.oid IS NOT NULL AND (
               expected.function_identity <> '${STAFF_TICKET_IDENTITY}'
               OR ((${STAFF_TICKET_INSPECTION}) AND EXISTS (
                 SELECT FROM pg_catalog.aclexplode(procedure.proacl) a
                  WHERE a.grantee = current_user::pg_catalog.regrole
               ))
             ) AS function_exists,
             pg_catalog.has_function_privilege(
               current_user,
               procedure.oid,
               'EXECUTE'
             ) AS function_execute,
             EXISTS (
               SELECT 1 FROM pg_catalog.pg_enum
                WHERE enumtypid = 'public."NotificationType"'::pg_catalog.regtype
                  AND enumlabel = 'REVIEW_REPLY'
             ) AS reply_enum,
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
    expectedFunctions: [...runtimeFunctions, replyCore],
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
