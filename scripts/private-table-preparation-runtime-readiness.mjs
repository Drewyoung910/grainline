#!/usr/bin/env node

import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { packageStage } from "../src/lib/packageStage.mjs";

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
              ...(entry.sourceSha256s ?? [preparationSourceSha256]),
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

export const PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS = Object.freeze(
  privateTableRuntimeReadinessFunctionsForSelections(
    PRIVATE_TABLE_RUNTIME_READINESS_RELEASE_SELECTIONS,
  ),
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

// Use the same compiled stage as checkout. Inspect through both real logins
// inside their existing read-only transactions, without reading order data.
export async function verifyPackageReadiness(client, owner, stage = packageStage) {
  if (stage.PACKAGE_FULFILLMENT === false) return;
  if (stage.PACKAGE_FULFILLMENT !== true || typeof stage.PER_UNIT_SHIPPING !== "boolean") throw stopped();
  // Keep readers available during a pause. New unit quotes require the
  // postage holds on seller and Case claims and the provider retry check.
  if (stage.PER_UNIT_SHIPPING) {
    const guards = await client.query(String.raw`
      SELECT count(*)=4 AND bool_and(proowner=$1::regrole AND
        has_function_privilege(oid,'EXECUTE')=(current_user='grainline_app_runtime'))
        AND encode(sha256(convert_to(string_agg(pg_get_functiondef(oid), E'
'
          ORDER BY proname COLLATE "C"), 'UTF8')), 'hex') =
          '638d4270622bcdcd9bce8b943a438619dd4d7fa4994899b9ee7b78d8959b8242' AS ready
      FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
        ('grainline_seller_refund_preflight','grainline_seller_refund_claim',
         'grainline_case_staff_resolution_prepare','grainline_refund_create_allowed')
    `, [owner]);
    if (guards.rows.length !== 1 || guards.rows[0].ready !== true) throw stopped();
  }
  const result = await client.query(String.raw`
    WITH routines AS (
      SELECT p.oid, p.proname, p.proowner,
        CASE WHEN p.proname IN ('grainline_order_staff_packages','grainline_order_staff_package_void') THEN 'grainline_staff_read_runtime'
             WHEN p.proname IN ('grainline_package_seed','grainline_package_sync','grainline_next_package','grainline_order_label_ambiguous_release')
               THEN 'owner-only'
             ELSE 'grainline_app_runtime' END AS allowed
      FROM pg_catalog.pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN
        ('grainline_order_label_ambiguous_release','grainline_order_label_clawback_claim_batch','grainline_order_seller_label_download',
         'grainline_order_seller_label_preflight','grainline_order_seller_label_quote_replace',
         'grainline_order_seller_label_claim','grainline_order_seller_label_provider_record',
         'grainline_order_seller_fulfillment_transition','grainline_case_open','grainline_order_buyer_detail_v4',
         'grainline_package_seed','grainline_package_sync','grainline_next_package','grainline_order_packages',
         'grainline_order_package_download','grainline_order_staff_packages','grainline_order_staff_package_void','grainline_order_package_ship')
    )
    SELECT c.relowner=$1::regrole AND c.relrowsecurity AND c.relforcerowsecurity
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid=c.oid)
      AND NOT has_table_privilege(c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND NOT has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
      AND (SELECT count(*)=18 AND bool_and(proowner=c.relowner AND
             has_function_privilege(oid,'EXECUTE')=(allowed=current_user::text))
           AND encode(sha256(convert_to(string_agg(pg_get_functiondef(oid), E'\n'
               ORDER BY proname COLLATE "C"), 'UTF8')), 'hex') =
             '66ee76dae663e0cecece0bf92cd90c34edaf129d42a51a41d75f61a5fae5b1f9'
           FROM routines)
      AND (SELECT count(*)=2 FROM pg_catalog.pg_trigger t
           JOIN routines r ON t.tgfoid=r.oid AND t.tgname=r.proname
           WHERE t.tgenabled='O' AND t.tgqual IS NULL AND t.tgnargs=0 AND (
             (t.tgname='grainline_package_seed' AND t.tgrelid='public."OrderItem"'::regclass
               AND t.tgtype=5 AND cardinality(t.tgattr)=0)
             OR (t.tgname='grainline_package_sync' AND t.tgrelid='public."Order"'::regclass
               AND t.tgtype=17 AND ARRAY(SELECT attname::text FROM pg_catalog.pg_attribute
                 WHERE attrelid=t.tgrelid AND attnum=ANY(t.tgattr) ORDER BY attname)
                 = ARRAY['labelClawbackReversalId','labelStatus','shippoRateObjectId'])
           )) AS ready
    FROM pg_catalog.pg_class c WHERE c.oid=to_regclass('public."OrderPackage"')
  `, [owner]);
  if (result.rows.length !== 1 || result.rows[0].ready !== true) throw stopped();
}

// These callers are present even when the package quotation switch is off.
// Pin the staged PostgreSQL 17 definitions and both login boundaries together.
export async function verifyRefundReadiness(client, owner) {
  const result = await client.query(`
    WITH routines AS (
      SELECT oid, proname, proowner,
        CASE WHEN proname IN ('grainline_order_staff_review_version','grainline_order_staff_review_reason',
             'grainline_order_staff_mark_reviewed_v2') THEN 'grainline_staff_read_runtime'
          WHEN proname IN ('grainline_order_staff_mark_reviewed','grainline_refund_needs_review',
             'grainline_refund_warning','grainline_order_seller_list_group','grainline_notification_create_core',
             'grainline_blocked_checkout_refund_claim','grainline_blocked_checkout_refund_record_core') THEN 'owner-only'
          ELSE 'grainline_app_runtime' END AS allowed
      FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (
        'grainline_blocked_checkout_refund_claim',
        'grainline_blocked_checkout_refund_record_core',
        'grainline_case_staff_resolution_finalize',
        'grainline_case_staff_resolution_prepare',
        'grainline_case_staff_resolution_provider_record',
        'grainline_case_staff_resolution_provider_recover',
        'grainline_case_staff_resolution_provider_recovery_load',
        'grainline_case_staff_resolution_provider_recovery_record',
        'grainline_case_staff_resolution_recovery_finalize',
        'grainline_notification_create_core',
        'grainline_order_payment_buyer_refund_outcomes',
        'grainline_order_payment_seller_refund_outcomes',
        'grainline_order_payment_signed_dispute_apply',
        'grainline_order_payment_signed_refund_apply',
        'grainline_order_refund_claim_mark_ambiguous',
        'grainline_order_refund_observe',
        'grainline_order_refund_reconcile',
        'grainline_order_seller_list_group',
        'grainline_order_staff_mark_reviewed',
        'grainline_order_staff_mark_reviewed_v2',
        'grainline_order_staff_review_reason',
        'grainline_order_staff_review_version',
        'grainline_refund_create_allowed',
        'grainline_refund_inspection_begin',
        'grainline_refund_inspection_finish',
        'grainline_refund_needs_review',
        'grainline_refund_warning',
        'grainline_seller_refund_claim',
        'grainline_seller_refund_preflight',
        'grainline_seller_refund_record',
        'grainline_stripe_checkout_refund_review'
      )
    )
    SELECT count(*)=31 AND bool_and(proowner=$1::regrole AND
        has_function_privilege(oid,'EXECUTE')=(current_user=allowed))
      AND encode(sha256(convert_to(string_agg(pg_get_functiondef(oid), chr(10)
          ORDER BY proname COLLATE "C"),'UTF8')),'hex') =
          '7b4bf2b0c63fef2908792146fa20997d95430a72e1bb5ea9580a7cdde02af216'
      AND (SELECT count(*)=2 AND bool_and(relowner=$1::regrole AND relrowsecurity AND relforcerowsecurity
             AND NOT has_table_privilege(oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             AND NOT has_any_column_privilege(oid,'SELECT,INSERT,UPDATE,REFERENCES'))
           FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace
             AND relname IN ('RefundInspection','RefundObservation')) AS ready
    FROM routines
  `, [owner]);
  if (result.rows.length !== 1 || result.rows[0].ready !== true) throw stopped();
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
    await verifyRefundReadiness(client, "neondb_owner");
    await verifyPackageReadiness(client, "neondb_owner");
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
