#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import {
  parseProductionMigrationEnvironment,
  runProductionMigrationPreflight,
} from "./guard-production-migration-runner.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { assertReviewedPeerMigrationLedger } from "./order-refund-immutable-event-production-ledger.mjs";
import { functionSourceFromMigration } from "./private-table-preparation-catalog.mjs";

export const USER_CLERK_LIFECYCLE_MIGRATION =
  "20261202020000_prepare_user_clerk_lifecycle_sync";
export const USER_CLERK_LIFECYCLE_MIGRATION_SHA256 =
  "c996412d85aba4adfee64f9593caa9f0ce6766c8aff6be5cb6b3013934bb5932";
export const USER_CLERK_LIFECYCLE_EARLIER_PENDING = Object.freeze([
  "20261130010000_correct_pending_order_case_eligibility",
  "20261201010000_correct_seller_featured_listing_eligibility",
  "20261202010000_prepare_order_seller_payout_ledger",
]);

// The direct-message email repair is released first (Production messaging
// needs its function), so this release requires it already applied rather
// than pending. Its own workflow keeps this migration pending.
export const USER_CLERK_LIFECYCLE_APPLIED_PREDECESSOR =
  "20261201020000_enqueue_direct_message_email_outbox";

const TABLE = "UserClerkLifecycleSync";
const OWNER = "neondb_owner";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

const FUNCTION_SPECS = Object.freeze([
  Object.freeze({
    name: "grainline_user_clerk_lifecycle_enqueue",
    args: "text,text,text,boolean",
    role: "runtime",
    volatility: "v",
  }),
  Object.freeze({
    name: "grainline_user_clerk_lifecycle_unban_convergence_enqueue",
    args: "text,text",
    role: "runtime",
    volatility: "v",
  }),
  Object.freeze({
    name: "grainline_user_clerk_lifecycle_repair_enqueue",
    args: "text,text",
    role: "staff",
    volatility: "v",
  }),
  Object.freeze({
    name: "grainline_user_clerk_lifecycle_claim",
    args: "text",
    role: "staff",
    volatility: "v",
  }),
  Object.freeze({
    name: "grainline_user_clerk_lifecycle_complete",
    args: "text,bigint,uuid",
    role: "staff",
    volatility: "v",
  }),
  Object.freeze({
    name: "grainline_user_clerk_lifecycle_fail",
    args: "text,bigint,uuid,text",
    role: "staff",
    volatility: "v",
  }),
  Object.freeze({
    name: "grainline_user_clerk_lifecycle_health",
    args: "timestamp without time zone",
    role: "staff",
    volatility: "s",
  }),
]);

const EXPECTED_COLUMNS = Object.freeze([
  ["userId", "character varying", "NO", 191, null],
  ["desiredBanned", "boolean", "NO", null, null],
  ["desiredGeneration", "bigint", "NO", null, "1"],
  ["appliedGeneration", "bigint", "NO", null, "0"],
  ["appliedBanned", "boolean", "YES", null, null],
  ["sourceAuditLogId", "character varying", "NO", 191, null],
  ["claimGeneration", "bigint", "YES", null, null],
  ["claimDesiredBanned", "boolean", "YES", null, null],
  ["claimSourceAuditLogId", "character varying", "YES", 191, null],
  ["claimToken", "uuid", "YES", null, null],
  ["attemptCount", "integer", "NO", null, "0"],
  ["processingStartedAt", "timestamp without time zone", "YES", 3, null],
  ["nextAttemptAt", "timestamp without time zone", "YES", 3, null],
  ["appliedAt", "timestamp without time zone", "YES", 3, null],
  ["lastError", "character varying", "YES", 1000, null],
  ["createdAt", "timestamp without time zone", "NO", 3, "CURRENT_TIMESTAMP"],
  ["updatedAt", "timestamp without time zone", "NO", 3, "CURRENT_TIMESTAMP"],
]);

// PostgreSQL's deparsed definitions on the two supported major versions.
// A restart after a committed transaction must not accept a weaker constraint
// just because its name matches the reviewed one.
const EXPECTED_CONSTRAINTS = Object.freeze([
  ["UserClerkLifecycleSync_applied_check", 'CHECK (((("appliedGeneration" = 0) AND ("appliedBanned" IS NULL) AND ("appliedAt" IS NULL)) OR (("appliedGeneration" >= 1) AND ("appliedBanned" IS NOT NULL) AND ("appliedAt" IS NOT NULL))))'],
  ["UserClerkLifecycleSync_claim_check", 'CHECK (((("claimGeneration" IS NULL) AND ("claimDesiredBanned" IS NULL) AND ("claimSourceAuditLogId" IS NULL) AND ("claimToken" IS NULL) AND ("processingStartedAt" IS NULL)) OR (("claimGeneration" IS NOT NULL) AND (("claimGeneration" >= 1) AND ("claimGeneration" <= "desiredGeneration")) AND ("claimDesiredBanned" IS NOT NULL) AND ("claimSourceAuditLogId" IS NOT NULL) AND ("claimToken" IS NOT NULL) AND ("processingStartedAt" IS NOT NULL))))'],
  ["UserClerkLifecycleSync_generation_check", 'CHECK ((("desiredGeneration" >= 1) AND (("appliedGeneration" >= 0) AND ("appliedGeneration" <= "desiredGeneration")) AND ("attemptCount" >= 0)))'],
  ["UserClerkLifecycleSync_pkey", 'PRIMARY KEY ("userId")'],
  ["UserClerkLifecycleSync_userId_fkey", 'FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE'],
]);

const EXPECTED_INDEXES = Object.freeze([
  ["UserClerkLifecycleSync_pending_idx", false, false, ["nextAttemptAt", "desiredGeneration", "appliedGeneration"], true],
  ["UserClerkLifecycleSync_pkey", true, true, ["userId"], true],
  ["UserClerkLifecycleSync_processingStartedAt_idx", false, false, ["processingStartedAt"], true],
  ["UserClerkLifecycleSync_sourceAuditLogId_idx", false, false, ["sourceAuditLogId"], true],
]);

export function reviewedUserClerkLifecycleSource(
  root = process.cwd(),
  migrationPath = path.join(
    root,
    "prisma/migrations",
    USER_CLERK_LIFECYCLE_MIGRATION,
    "migration.sql",
  ),
) {
  const bytes = readFileSync(migrationPath);
  assert.equal(sha256(bytes), USER_CLERK_LIFECYCLE_MIGRATION_SHA256);
  const sql = bytes.toString("utf8");
  const functions = FUNCTION_SPECS.map((spec) => Object.freeze({
    ...spec,
    signature: `public.${spec.name}(${spec.args})`,
    sourceSha256: sha256(functionSourceFromMigration(sql, spec.name)),
  }));
  return Object.freeze({ migrationPath, sql, functions: Object.freeze(functions) });
}

export function userClerkLifecycleExpectedPending(state) {
  assert.ok(["pending", "applied_unrecorded", "applied"].includes(state));
  return Object.freeze([
    ...USER_CLERK_LIFECYCLE_EARLIER_PENDING,
    ...((state === "pending" || state === "applied_unrecorded")
      ? [USER_CLERK_LIFECYCLE_MIGRATION]
      : []),
  ]);
}

// Check the full ledger in the same snapshot as the catalog, including on
// restart. The generic pending-name guard alone cannot detect changed bytes.
export function userClerkLifecycleTargetRows(rows, artifacts) {
  const peers = new Map(artifacts.map(({ name, checksum }) => [name, { checksum, rows: [] }]));
  const target = peers.get(USER_CLERK_LIFECYCLE_MIGRATION);
  assert.equal(target?.checksum, USER_CLERK_LIFECYCLE_MIGRATION_SHA256);
  assert.ok(peers.has(USER_CLERK_LIFECYCLE_APPLIED_PREDECESSOR));
  for (const held of USER_CLERK_LIFECYCLE_EARLIER_PENDING) assert.ok(peers.has(held));
  for (const row of rows) {
    const name = row.migration_name;
    assert.ok(!USER_CLERK_LIFECYCLE_EARLIER_PENDING.includes(name), "held migration changed");
    const peer = peers.get(name);
    if (peer) peer.rows.push(row);
    else assert.ok(row.finished_at === null && row.rolled_back_at != null
      && row.applied_steps_count === 0, "unexpected migration in ledger");
  }
  for (const [name, peer] of peers) {
    if (peer === target || USER_CLERK_LIFECYCLE_EARLIER_PENDING.includes(name)) continue;
    assertReviewedPeerMigrationLedger({
      migrationName: name, repositoryChecksum: peer.checksum, rows: peer.rows,
    });
  }
  return target.rows;
}

export function classifyUserClerkLifecycleState({ ledgerRows, catalogPresent }) {
  assert.ok(Array.isArray(ledgerRows));
  assert.ok(ledgerRows.length <= 1, "target migration has multiple ledger attempts");
  if (ledgerRows.length === 0) {
    return catalogPresent ? "applied_unrecorded" : "pending";
  }
  const row = ledgerRows[0];
  assert.equal(row.migration_name, USER_CLERK_LIFECYCLE_MIGRATION);
  assert.equal(row.checksum, USER_CLERK_LIFECYCLE_MIGRATION_SHA256);
  assert.ok(row.finished_at, "target migration is not finished");
  assert.equal(row.rolled_back_at, null, "target migration was rolled back");
  assert.equal(row.applied_steps_count, 0, "target must use reviewed psql plus migrate resolve");
  assert.equal(catalogPresent, true, "migration ledger exists without its catalog");
  return "applied";
}

export function assertUserClerkLifecycleCatalog(snapshot, source, owner = OWNER) {
  assert.equal(snapshot.table.owner, owner);
  assert.equal(snapshot.table.relkind, "r");
  assert.equal(snapshot.table.rlsEnabled, true);
  assert.equal(snapshot.table.rlsForced, true);
  assert.equal(snapshot.table.policyCount, 0);
  assert.equal(snapshot.table.triggerCount, 0);
  assert.equal(snapshot.table.invalidAclCount, 0);
  assert.equal(snapshot.table.publicSelect, false);
  assert.equal(snapshot.table.publicInsert, false);
  assert.equal(snapshot.table.publicUpdate, false);
  assert.equal(snapshot.table.publicDelete, false);
  assert.equal(snapshot.table.runtimeSelect, false);
  assert.equal(snapshot.table.runtimeInsert, false);
  assert.equal(snapshot.table.runtimeUpdate, false);
  assert.equal(snapshot.table.runtimeDelete, false);
  assert.equal(snapshot.table.staffSelect, false);
  assert.equal(snapshot.table.staffInsert, false);
  assert.equal(snapshot.table.staffUpdate, false);
  assert.equal(snapshot.table.staffDelete, false);
  assert.deepEqual(snapshot.columns, EXPECTED_COLUMNS);
  assert.deepEqual(snapshot.constraints, EXPECTED_CONSTRAINTS);
  assert.deepEqual(snapshot.indexes, EXPECTED_INDEXES);
  assert.equal(snapshot.functions.length, source.functions.length);
  for (const expected of source.functions) {
    const matches = snapshot.functions.filter((row) => row.signature === expected.signature);
    assert.equal(matches.length, 1, `function identity drift: ${expected.name}`);
    const actual = matches[0];
    assert.equal(actual.sourceSha256, expected.sourceSha256, `function source drift: ${expected.name}`);
    assert.equal(actual.owner, owner);
    assert.equal(actual.language, "plpgsql");
    assert.equal(actual.kind, "f");
    assert.equal(actual.securityDefiner, true);
    assert.equal(actual.volatility, expected.volatility);
    assert.equal(actual.parallelSafety, "u");
    assert.equal(actual.leakproof, false);
    assert.deepEqual(actual.config, ["search_path=pg_catalog"]);
    assert.equal(actual.publicExecute, false);
    assert.equal(actual.runtimeExecute, expected.role === "runtime");
    assert.equal(actual.staffExecute, expected.role === "staff");
    assert.equal(actual.invalidAclCount, 0);
  }
}

export async function readUserClerkLifecycleCatalog(client, source) {
  const table = (await client.query(`
    SELECT owner.rolname::text AS owner,
           target.relkind::text AS relkind,
           target.relrowsecurity AS rls_enabled,
           target.relforcerowsecurity AS rls_forced,
           (SELECT pg_catalog.count(*)::integer FROM pg_catalog.pg_policy policy
             WHERE policy.polrelid = target.oid) AS policy_count,
           (SELECT pg_catalog.count(*)::integer FROM pg_catalog.pg_trigger trigger
             WHERE trigger.tgrelid = target.oid AND NOT trigger.tgisinternal) AS trigger_count,
           (SELECT pg_catalog.count(*)::integer FROM pg_catalog.pg_attribute a
             WHERE a.attrelid = target.oid AND a.attacl IS NOT NULL) +
           (SELECT pg_catalog.count(*)::integer
              FROM pg_catalog.aclexplode(
                COALESCE(target.relacl, pg_catalog.acldefault('r', target.relowner))
              ) acl
             WHERE acl.grantee <> target.relowner) AS invalid_acl_count,
           pg_catalog.has_table_privilege('public', target.oid, 'SELECT') AS public_select,
           pg_catalog.has_table_privilege('public', target.oid, 'INSERT') AS public_insert,
           pg_catalog.has_table_privilege('public', target.oid, 'UPDATE') AS public_update,
           pg_catalog.has_table_privilege('public', target.oid, 'DELETE') AS public_delete,
           pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'SELECT') AS runtime_select,
           pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'INSERT') AS runtime_insert,
           pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'UPDATE') AS runtime_update,
           pg_catalog.has_table_privilege('grainline_app_runtime', target.oid, 'DELETE') AS runtime_delete,
           pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'SELECT') AS staff_select,
           pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'INSERT') AS staff_insert,
           pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'UPDATE') AS staff_update,
           pg_catalog.has_table_privilege('grainline_staff_read_runtime', target.oid, 'DELETE') AS staff_delete
      FROM pg_catalog.pg_class target
      JOIN pg_catalog.pg_roles owner ON owner.oid = target.relowner
     WHERE target.oid = pg_catalog.to_regclass('public."UserClerkLifecycleSync"')
  `)).rows[0];
  assert.ok(table, "User Clerk lifecycle table is absent");

  const columns = (await client.query(`
    SELECT column_name, data_type, is_nullable, character_maximum_length::integer,
           datetime_precision, column_default
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1
     ORDER BY ordinal_position
  `, [TABLE])).rows.map((row) => [
    row.column_name,
    row.data_type,
    row.is_nullable,
    row.character_maximum_length ?? row.datetime_precision,
    row.column_default,
  ]);
  const constraints = (await client.query(`
    SELECT conname::text AS name, pg_catalog.pg_get_constraintdef(oid) AS definition
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public."UserClerkLifecycleSync"'::pg_catalog.regclass
     ORDER BY conname
  `)).rows.map((row) => [row.name, row.definition]);
  const indexes = (await client.query(`
    SELECT index_class.relname::text AS index_name,
           pg_catalog.bool_and(table_index.indisvalid AND table_index.indisready
             AND table_index.indpred IS NULL AND table_index.indexprs IS NULL) AS usable,
           table_index.indisunique AS is_unique,
           table_index.indisprimary AS is_primary,
           pg_catalog.array_agg(attribute.attname::text ORDER BY index_key.ordinality) AS columns
      FROM pg_catalog.pg_index AS table_index
      JOIN pg_catalog.pg_class index_class ON index_class.oid = table_index.indexrelid
      CROSS JOIN LATERAL pg_catalog.unnest(table_index.indkey)
        WITH ORDINALITY AS index_key(attnum, ordinality)
      JOIN pg_catalog.pg_attribute attribute
        ON attribute.attrelid = table_index.indrelid AND attribute.attnum = index_key.attnum
     WHERE table_index.indrelid = 'public."UserClerkLifecycleSync"'::pg_catalog.regclass
     GROUP BY index_class.relname, table_index.indisunique, table_index.indisprimary
     ORDER BY index_class.relname
  `)).rows.map((row) => [row.index_name, row.is_unique, row.is_primary, row.columns, row.usable]);
  const names = source.functions.map((entry) => entry.name);
  const functions = (await client.query(`
    SELECT ('public.' || routine.proname || '(' || pg_catalog.oidvectortypes(routine.proargtypes) || ')')::text AS signature,
           pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(routine.prosrc, 'UTF8')), 'hex') AS source_sha256,
           pg_catalog.pg_get_userbyid(routine.proowner)::text AS owner,
           language.lanname::text AS language,
           routine.prokind::text AS kind,
           routine.prosecdef AS security_definer,
           routine.provolatile::text AS volatility,
           routine.proparallel::text AS parallel_safety,
           routine.proleakproof AS leakproof,
           routine.proconfig AS config,
           pg_catalog.has_function_privilege('public', routine.oid, 'EXECUTE') AS public_execute,
           pg_catalog.has_function_privilege('grainline_app_runtime', routine.oid, 'EXECUTE') AS runtime_execute,
           pg_catalog.has_function_privilege('grainline_staff_read_runtime', routine.oid, 'EXECUTE') AS staff_execute,
           (SELECT pg_catalog.count(*)::integer
              FROM pg_catalog.aclexplode(
                COALESCE(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
              ) acl
             WHERE acl.grantee <> routine.proowner
               AND NOT (
                 acl.grantee = ANY(ARRAY[
                   (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'grainline_app_runtime'),
                   (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'grainline_staff_read_runtime')
                 ])
                 AND acl.privilege_type = 'EXECUTE'
                 AND acl.is_grantable = false
                 AND acl.grantor = routine.proowner
               )) AS invalid_acl_count
      FROM pg_catalog.pg_proc routine
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid = routine.pronamespace
      JOIN pg_catalog.pg_language language ON language.oid = routine.prolang
     WHERE namespace.nspname = 'public' AND routine.proname = ANY($1::text[])
     ORDER BY routine.proname, routine.proargtypes::text
  `, [names])).rows.map((row) => ({
    signature: row.signature.replaceAll(", ", ","),
    sourceSha256: row.source_sha256,
    owner: row.owner,
    language: row.language,
    kind: row.kind,
    securityDefiner: row.security_definer,
    volatility: row.volatility,
    parallelSafety: row.parallel_safety,
    leakproof: row.leakproof,
    config: row.config,
    publicExecute: row.public_execute,
    runtimeExecute: row.runtime_execute,
    staffExecute: row.staff_execute,
    invalidAclCount: row.invalid_acl_count,
  }));
  return {
    table: {
      owner: table.owner,
      relkind: table.relkind,
      rlsEnabled: table.rls_enabled,
      rlsForced: table.rls_forced,
      policyCount: table.policy_count,
      triggerCount: table.trigger_count,
      invalidAclCount: table.invalid_acl_count,
      publicSelect: table.public_select,
      publicInsert: table.public_insert,
      publicUpdate: table.public_update,
      publicDelete: table.public_delete,
      runtimeSelect: table.runtime_select,
      runtimeInsert: table.runtime_insert,
      runtimeUpdate: table.runtime_update,
      runtimeDelete: table.runtime_delete,
      staffSelect: table.staff_select,
      staffInsert: table.staff_insert,
      staffUpdate: table.staff_update,
      staffDelete: table.staff_delete,
    },
    columns,
    constraints,
    indexes,
    functions,
  };
}

export async function inspectUserClerkLifecycleRelease(
  client,
  { root = process.cwd(), stage } = {},
) {
  assert.ok(stage === "preflight" || stage === "postflight");
  const source = reviewedUserClerkLifecycleSource(root);
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await client.query("SET LOCAL search_path = pg_catalog, public");
    await client.query("SET LOCAL statement_timeout = '15s'; SET LOCAL lock_timeout = '5s'");
    const identity = (await client.query(`
      SELECT current_user::text AS actor,
             session_user::text AS session_actor,
             current_setting('server_version_num')::integer AS version,
             current_setting('transaction_read_only') AS read_only
    `)).rows[0];
    assert.equal(identity.actor, OWNER);
    assert.equal(identity.session_actor, OWNER);
    assert.equal(Math.floor(identity.version / 10000), 17);
    assert.equal(identity.read_only, "on");
    const ledger = (await client.query(`
      SELECT migration_name, checksum, finished_at, rolled_back_at,
             applied_steps_count::integer AS applied_steps_count
        FROM public._prisma_migrations
    `)).rows;
    const ledgerRows = userClerkLifecycleTargetRows(ledger, listMigrationArtifacts(root));
    const tableExists = (await client.query(`
      SELECT pg_catalog.to_regclass('public."UserClerkLifecycleSync"') IS NOT NULL AS present
    `)).rows[0].present;
    const routineCount = Number((await client.query(`
      SELECT pg_catalog.count(*) AS count
        FROM pg_catalog.pg_proc routine
        JOIN pg_catalog.pg_namespace namespace ON namespace.oid = routine.pronamespace
       WHERE namespace.nspname = 'public'
         AND routine.proname = ANY($1::text[])
    `, [source.functions.map((entry) => entry.name)])).rows[0].count);
    const catalogPresent = tableExists && routineCount === source.functions.length;
    assert.equal(
      (tableExists ? 1 : 0) + routineCount === 0 || catalogPresent,
      true,
      "User Clerk lifecycle catalog is partially applied",
    );
    const state = classifyUserClerkLifecycleState({ ledgerRows, catalogPresent });
    if (stage === "postflight") assert.equal(state, "applied");
    if (catalogPresent) {
      const snapshot = await readUserClerkLifecycleCatalog(client, source);
      assertUserClerkLifecycleCatalog(snapshot, source);
    }
    await client.query("ROLLBACK");
    return Object.freeze({
      state,
      pending: userClerkLifecycleExpectedPending(state),
      tablePresent: tableExists,
      functionCount: routineCount,
      containsRowData: false,
      appliedMigrationCount: ledger.filter((row) => row.finished_at && !row.rolled_back_at).length,
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

async function main() {
  const stage = process.argv[2];
  assert.ok(stage === "preflight" || stage === "postflight");
  const config = parseProductionMigrationEnvironment();
  await runProductionMigrationPreflight(config);
  const client = new pg.Client({
    connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
    query_timeout: 20_000,
    application_name: "grainline-user-clerk-lifecycle-release",
  });
  try {
    await client.connect();
    const result = await inspectUserClerkLifecycleRelease(client, { stage });
    assert.match(process.env.GITHUB_RUN_ID ?? "", /^[1-9][0-9]*$/u);
    const evidencePath = path.join(
      process.env.RUNNER_TEMP,
      `user-clerk-lifecycle-${stage}-${process.env.GITHUB_RUN_ID}.json`,
    );
    writeFileSync(evidencePath, JSON.stringify({
      ...result,
      stage,
      releaseCommit: config.releaseCommit,
      migration: USER_CLERK_LIFECYCLE_MIGRATION,
      migrationSha256: USER_CLERK_LIFECYCLE_MIGRATION_SHA256,
    }, null, 2), { mode: 0o600, flag: "wx" });
    if (stage === "preflight") {
      appendFileSync(process.env.GITHUB_OUTPUT, `state=${result.state}\n`);
      appendFileSync(process.env.GITHUB_OUTPUT, `expected_pending=${result.pending.join(",")}\n`);
    }
    process.stdout.write(`User Clerk lifecycle ${stage} accepted: ${result.state}.\n`);
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch(() => {
    process.stderr.write(
      "User Clerk lifecycle release inspection stopped; exact scope or catalog drifted.\n",
    );
    process.exitCode = 1;
  });
}
