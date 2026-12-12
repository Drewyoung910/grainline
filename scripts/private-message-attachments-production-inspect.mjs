#!/usr/bin/env node
// Read-only preflight and postflight for the private message image release.
// It pins the ledger (only this migration may move), the exact function
// bodies and runtime EXECUTE flags, and the new table's at-birth FORCE RLS
// with no policies and no direct grants. The global grant audit, run by the
// workflow after the apply, covers every other role and object.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import {
  parseProductionMigrationEnvironment,
  runProductionMigrationPreflight,
} from "./guard-production-migration-runner.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import { isReviewedSuccessfulMigration } from "./reviewed-manually-applied-migrations.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION,
  SCHEMA_NUMERIC_GUARDS_CURRENT_SHA256,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256,
} from "./order-refund-immutable-event-production-ledger.mjs";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";

export const MIGRATION = "20261208010000_prepare_private_message_attachments";
export const MIGRATION_SHA256 = "bfdc8e15bf04dee9dc6fcf983926bd761c87977b46451ccf655235960b7c2147";
export const EXPECTED_SOURCE_COUNT = 468;
// Reviewed later releases that must stay pending and untouched here.
export const HELD_MIGRATIONS = Object.freeze([
  "20261130010000_correct_pending_order_case_eligibility",
  "20261201010000_correct_seller_featured_listing_eligibility",
  "20261202010000_prepare_order_seller_payout_ledger",
  "20261202020000_prepare_user_clerk_lifecycle_sync",
]);
const MESSAGE_EMAIL = "20261201020000_enqueue_direct_message_email_outbox";
const DIRECT_UPLOAD = "20260726185000_prepare_direct_upload_authority";
const SOURCE_PINS = new Map([
  [MIGRATION, MIGRATION_SHA256],
  [MESSAGE_EMAIL, "b38fd4e618ff03bd4b85540e319d43c2e9d94d7652f7adea8d17a37d5244bfc7"],
  [DIRECT_UPLOAD, "27fc1b3ad0d90212cd31d855bc61cfb20d4590839c40be0b33b65cf4446a13f7"],
]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

export function privateMessageSources(root = process.cwd()) {
  const artifacts = listMigrationArtifacts(root);
  assert.equal(artifacts.length, EXPECTED_SOURCE_COUNT, "reviewed migration source set changed");
  const sources = new Map(artifacts.map((artifact) => [artifact.name, artifact]));
  for (const [name, checksum] of SOURCE_PINS) {
    assert.equal(sources.get(name)?.checksum, checksum, `sealed source drift: ${name}`);
  }
  for (const name of HELD_MIGRATIONS) assert.ok(sources.has(name), `held source missing: ${name}`);
  return sources;
}

export function assertPrivateMessageLedger(rows, sources, { historicalNumericGuard = true } = {}) {
  const byName = new Map();
  for (const row of rows) {
    if (!sources.has(row.migration_name)) {
      // A rolled-back zero-step attempt under a name no longer in source left
      // no schema behind. Anything else stops the release and names itself.
      const terminalRolledBackAttempt = row.finished_at === null
        && row.rolled_back_at != null
        && Number(row.applied_steps_count) === 0;
      assert.ok(terminalRolledBackAttempt, `ledger-only migration found: ${row.migration_name}`);
      continue;
    }
    const named = byName.get(row.migration_name) ?? [];
    named.push(row);
    byName.set(row.migration_name, named);
  }
  for (const name of HELD_MIGRATIONS) {
    assert.equal((byName.get(name) ?? []).length, 0, `unrelated release state changed: ${name}`);
  }
  const candidate = byName.get(MIGRATION) ?? [];
  assert.ok(candidate.length <= 1, "target migration attempts require separate reconciliation");
  if (candidate.length === 1) {
    assert.equal(candidate[0].checksum, MIGRATION_SHA256);
    assert.ok(candidate[0].finished_at);
    assert.equal(candidate[0].rolled_back_at, null);
    assert.equal(Number(candidate[0].applied_steps_count), 1, "target requires Prisma-executed ledger");
  }
  for (const [name, source] of sources) {
    if (name === MIGRATION || HELD_MIGRATIONS.includes(name)) continue;
    const named = byName.get(name) ?? [];
    const successful = named.filter(isReviewedSuccessfulMigration);
    // This includes the message-email repair: it must be live first, because
    // this migration replaces one of its functions.
    assert.equal(successful.length, 1, `peer migration is not applied exactly once: ${name}`);
    let checksum = source.checksum;
    if (name === SCHEMA_NUMERIC_GUARDS_MIGRATION) {
      assert.equal(source.checksum, SCHEMA_NUMERIC_GUARDS_CURRENT_SHA256);
      if (historicalNumericGuard) checksum = SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256;
    }
    assert.equal(successful[0].checksum, checksum, `peer checksum drift: ${name}`);
    assert.ok(named.filter((row) => row !== successful[0]).every((row) =>
      row.finished_at === null && row.rolled_back_at != null && Number(row.applied_steps_count) === 0
    ), `unresolved peer migration attempt: ${name}`);
  }
  const state = candidate.length === 0 ? "pending" : "applied";
  return Object.freeze({
    state,
    sourceCount: sources.size,
    appliedCount: sources.size - HELD_MIGRATIONS.length - (state === "pending" ? 1 : 0),
    pending: [...HELD_MIGRATIONS, ...(state === "pending" ? [MIGRATION] : [])].sort(),
  });
}

function routineSource(sources, sourceName, name) {
  const sql = sources.get(sourceName)?.sql;
  const tag = `$${name}$`;
  assert.equal(sql?.split(tag).length, 3, `routine source boundary drift: ${name}`);
  return sha256(sql.split(tag)[1]);
}

export function expectedPrivateMessageRoutines(sources, state) {
  assert.ok(state === "pending" || state === "applied");
  const routine = (name, args, source, { runtime, volatility = "v", language = "plpgsql" }) => ({
    name,
    signature: `public.${name}(${args})`,
    source_sha256: routineSource(sources, source, name),
    language_name: language,
    security_definer: true,
    runtime_execute: runtime,
    volatility,
    parallel_safety: "u",
  });
  const applied = state === "applied";
  return [
    routine("grainline_conversation_enqueue_message_email", "text,text,text,text,text,text",
      applied ? MIGRATION : MESSAGE_EMAIL, { runtime: true }),
    // Withheld from the runtime until its private Message consumer exists.
    routine("grainline_direct_upload_record_private_message", "text,text,text,text,integer",
      DIRECT_UPLOAD, { runtime: applied, language: "sql" }),
    ...(applied ? [
      routine("grainline_message_attachment_send", "text,text,text,text,text", MIGRATION, { runtime: true }),
      routine("grainline_message_attachment_metadata", "text,text,text[]", MIGRATION, { runtime: true, volatility: "s" }),
      routine("grainline_message_attachment_read", "text,text,text", MIGRATION, { runtime: true, volatility: "s" }),
      routine("grainline_message_attachment_release", "", MIGRATION, { runtime: false }),
      routine("grainline_message_attachment_redact", "", MIGRATION, { runtime: false }),
    ] : []),
  ];
}

export function assertPrivateMessageCatalog(catalog, table, sources, state, owner = "neondb_owner") {
  const expected = expectedPrivateMessageRoutines(sources, state);
  assert.equal(catalog.length, expected.length, "routine missing or unexpected overload present");
  for (const wanted of expected) {
    const matches = catalog.filter((row) => row.signature === wanted.signature);
    assert.equal(matches.length, 1, `routine identity drift: ${wanted.name}`);
    const actual = matches[0];
    for (const key of Object.keys(wanted)) assert.equal(actual[key], wanted[key], `routine ${key} drift: ${wanted.name}`);
    assert.equal(actual.owner_name, owner, `routine owner drift: ${wanted.name}`);
    assert.equal(actual.function_kind, "f");
    assert.equal(actual.leakproof, false);
    assert.deepEqual(actual.config, ["search_path=pg_catalog"]);
    assert.equal(actual.public_execute, false, `routine PUBLIC execute drift: ${wanted.name}`);
  }
  if (state === "pending") {
    assert.equal(table, null, "MessageAttachment exists before its release");
    return;
  }
  assert.ok(table, "MessageAttachment missing after release");
  assert.equal(table.owner_name, owner, "MessageAttachment owner drift");
  assert.equal(table.row_security, true, "MessageAttachment RLS is not enabled");
  assert.equal(table.force_row_security, true, "MessageAttachment RLS is not forced");
  assert.equal(table.policy_count, 0, "MessageAttachment has policies");
  assert.equal(table.non_owner_grant_count, 0, "MessageAttachment has direct grants");
  assert.equal(table.trigger_count, 1, "MessageAttachment release trigger missing");
  assert.equal(table.message_redact_trigger_count, 1, "Message redact trigger missing");
}

const ROUTINE_NAMES = [
  "grainline_conversation_enqueue_message_email",
  "grainline_direct_upload_record_private_message",
  "grainline_message_attachment_send",
  "grainline_message_attachment_metadata",
  "grainline_message_attachment_read",
  "grainline_message_attachment_release",
  "grainline_message_attachment_redact",
];

export async function inspectPrivateMessageRelease(client, { root = process.cwd(), stage,
  owner = "neondb_owner", historicalNumericGuard = true } = {}) {
  assert.ok(stage === "preflight" || stage === "postflight");
  const sources = privateMessageSources(root);
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await client.query("SET LOCAL statement_timeout = '15s'; SET LOCAL lock_timeout = '5s'");
    const identity = (await client.query(`SELECT current_user::text AS actor,
      session_user::text AS session_actor, current_setting('server_version_num')::int AS version,
      current_setting('transaction_read_only') AS read_only`)).rows[0];
    assert.equal(identity.actor, owner);
    assert.equal(identity.session_actor, owner);
    assert.equal(Math.floor(identity.version / 10000), 17);
    assert.equal(identity.read_only, "on");
    const ledger = (await client.query(`SELECT migration_name, checksum, finished_at,
      rolled_back_at, applied_steps_count FROM public._prisma_migrations ORDER BY migration_name, started_at`)).rows;
    const result = assertPrivateMessageLedger(ledger, sources, { historicalNumericGuard });
    if (stage === "postflight") assert.equal(result.state, "applied");
    const catalog = (await client.query(`SELECT p.proname::text AS name,
      ('public.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')')::text AS signature,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex') AS source_sha256,
      pg_catalog.pg_get_userbyid(p.proowner)::text AS owner_name,
      l.lanname::text AS language_name, p.prokind::text AS function_kind,
      p.prosecdef AS security_definer, p.provolatile::text AS volatility,
      p.proparallel::text AS parallel_safety, p.proleakproof AS leakproof, p.proconfig AS config,
      pg_catalog.has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE') AS runtime_execute,
      EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
      JOIN pg_catalog.pg_language l ON l.oid=p.prolang
      WHERE n.nspname='public' AND p.proname=ANY($1::text[])`, [ROUTINE_NAMES])).rows;
    for (const row of catalog) row.signature = row.signature.replaceAll(", ", ",");
    const table = (await client.query(`SELECT pg_catalog.pg_get_userbyid(c.relowner)::text AS owner_name,
      c.relrowsecurity AS row_security, c.relforcerowsecurity AS force_row_security,
      (SELECT count(*)::int FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid) AS policy_count,
      (SELECT count(*)::int FROM pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a
        WHERE a.grantee <> c.relowner) AS non_owner_grant_count,
      (SELECT count(*)::int FROM pg_catalog.pg_trigger t
        WHERE t.tgrelid = c.oid AND NOT t.tgisinternal AND t.tgname = 'grainline_message_attachment_release') AS trigger_count,
      (SELECT count(*)::int FROM pg_catalog.pg_trigger t
        WHERE t.tgrelid = 'public."Message"'::regclass AND NOT t.tgisinternal
          AND t.tgname = 'grainline_message_attachment_redact') AS message_redact_trigger_count
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'MessageAttachment' AND c.relkind = 'r'`)).rows[0] ?? null;
    assertPrivateMessageCatalog(catalog, table, sources, result.state, owner);
    await client.query("ROLLBACK");
    return { ...result, routineCount: catalog.length, containsRowData: false, productionChanged: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

// The failed assertion names the drifted check. Strip anything URL-shaped.
export function inspectionFailureReason(error) {
  if (!error?.reportableInspection || !(error instanceof assert.AssertionError)) return null;
  const oneLine = String(error.message ?? "").replace(/\s+/gu, " ").trim();
  return oneLine.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/giu, "[redacted-url]").slice(0, 300) || null;
}

async function main() {
  const stage = process.argv[2];
  assert.ok(stage === "preflight" || stage === "postflight");
  const config = parseProductionMigrationEnvironment();
  await runProductionMigrationPreflight(config);
  const client = new pg.Client({ connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000,
    statement_timeout: 15000, query_timeout: 20000,
    application_name: "grainline-private-message-attachments-release" });
  try {
    await client.connect();
    const result = await inspectPrivateMessageRelease(client, { stage }).catch((error) => {
      if (error instanceof assert.AssertionError) error.reportableInspection = true;
      throw error;
    });
    assert.match(process.env.GITHUB_RUN_ID ?? "", /^[1-9][0-9]*$/);
    const artifact = path.join(process.env.RUNNER_TEMP,
      `private-message-attachments-${stage}-${process.env.GITHUB_RUN_ID}.json`);
    writeFileSync(artifact, JSON.stringify({ ...result, stage,
      releaseCommit: config.releaseCommit, migration: MIGRATION, migrationSha256: MIGRATION_SHA256 }, null, 2),
    { mode: 0o600, flag: "wx" });
    if (stage === "preflight") appendFileSync(process.env.GITHUB_OUTPUT, `state=${result.state}\n`);
    process.stdout.write(`Private message attachments ${stage} accepted: ${result.state}; ${result.pending.length} pending.\n`);
  } finally { await client.end(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    process.stderr.write("Private message attachments release inspection stopped; exact scope or catalog drifted.\n");
    const reason = inspectionFailureReason(error);
    if (reason) process.stderr.write(`Failed check: ${reason}\n`);
    process.exitCode = 1;
  });
}
