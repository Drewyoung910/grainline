#!/usr/bin/env node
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

export const MIGRATION = "20261201020000_enqueue_direct_message_email_outbox";
export const MIGRATION_SHA256 = "b38fd4e618ff03bd4b85540e319d43c2e9d94d7652f7adea8d17a37d5244bfc7";
export const HELD_MIGRATIONS = Object.freeze([
  "20261130010000_correct_pending_order_case_eligibility",
  "20261201010000_correct_seller_featured_listing_eligibility",
  "20261202010000_prepare_order_seller_payout_ledger",
  "20261202020000_prepare_user_clerk_lifecycle_sync",
]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const PREPARATION = "20260726022500_prepare_conversation_message_authority";
const EMAIL_LEDGER = "20261025010000_prepare_email_delivery_ledger";
const EMAIL_CORRECTION = "20261027020000_correct_email_outbox_contracts";
const SOURCE_PINS = new Map([
  [MIGRATION, MIGRATION_SHA256],
  [PREPARATION, "eba8daf4228efd0d13c35a8a99b68167fa879b11791f3059efbaa7599c793b98"],
  [EMAIL_LEDGER, "4d30e75337b9713bca643b4b4c5db1a247e913995448ea89e09929e4fba0405d"],
  [EMAIL_CORRECTION, "b4b036b2a405be02706bf3506efdd29798851abe02a87d72ff3e78d1e4cc24d1"],
]);

export function messageEmailSources(root = process.cwd()) {
  const artifacts = listMigrationArtifacts(root);
  assert.equal(artifacts.length, 467, "reviewed migration source set changed");
  const sources = new Map(artifacts.map((artifact) => [artifact.name, artifact]));
  for (const [name, checksum] of SOURCE_PINS) {
    assert.equal(sources.get(name)?.checksum, checksum, `sealed source drift: ${name}`);
  }
  for (const name of HELD_MIGRATIONS) assert.ok(sources.has(name));
  return sources;
}

export function assertMessageEmailLedger(rows, sources, { historicalNumericGuard = true } = {}) {
  const byName = new Map();
  for (const row of rows) {
    if (!sources.has(row.migration_name)) {
      // A rolled-back zero-step attempt left no schema behind (for example a
      // migration later renamed). Anything else outside the source tree stops
      // the release and names itself.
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

export function expectedMessageEmailRoutines(sources, state) {
  assert.ok(state === "pending" || state === "applied");
  const routine = (name, args, source, { definer = true, runtime = true } = {}) => {
    const sql = sources.get(source)?.sql;
    const tag = `$${name}$`;
    assert.equal(sql?.split(tag).length, 3, `routine source boundary drift: ${name}`);
    return {
      name, signature: `public.${name}(${args})`,
      source_sha256: sha256(sql.split(tag)[1]),
      security_definer: definer, runtime_execute: runtime,
      volatility: definer ? "v" : "i", parallel_safety: definer ? "u" : "s",
    };
  };
  return [
    routine("grainline_message_send_ordinary", "text,text,text,text,text,text", PREPARATION),
    routine("grainline_email_outbox_enqueue_legacy", "text,text,text,text,text,integer,text,text,text,text,text", EMAIL_CORRECTION),
    routine("grainline_email_outbox_effective_lane", "text,text", state === "applied" ? MIGRATION : EMAIL_LEDGER,
      { definer: false, runtime: false }),
    ...(state === "applied" ? [routine("grainline_conversation_enqueue_message_email", "text,text,text,text,text,text", MIGRATION)] : []),
  ];
}

export function assertMessageEmailCatalog(catalog, sources, state, owner = "neondb_owner") {
  const expected = expectedMessageEmailRoutines(sources, state);
  assert.equal(catalog.length, expected.length, "routine missing or unexpected overload present");
  for (const wanted of expected) {
    const matches = catalog.filter((row) => row.signature === wanted.signature);
    assert.equal(matches.length, 1, `routine identity drift: ${wanted.name}`);
    const actual = matches[0];
    for (const key of Object.keys(wanted)) assert.equal(actual[key], wanted[key], `routine ${key} drift: ${wanted.name}`);
    assert.equal(actual.owner_name, owner);
    assert.equal(actual.language_name, "plpgsql");
    assert.equal(actual.function_kind, "f");
    assert.equal(actual.leakproof, false);
    assert.deepEqual(actual.config, ["search_path=pg_catalog"]);
    assert.equal(actual.invalid_acl_count, 0, `routine ACL drift: ${wanted.name}`);
  }
}

export async function inspectMessageEmailRelease(client, { root = process.cwd(), stage,
  owner = "neondb_owner", historicalNumericGuard = true } = {}) {
  assert.ok(stage === "preflight" || stage === "postflight");
  const sources = messageEmailSources(root);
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
    const result = assertMessageEmailLedger(ledger, sources, { historicalNumericGuard });
    if (stage === "postflight") assert.equal(result.state, "applied");
    const names = [...expectedMessageEmailRoutines(sources, "applied")].map((row) => row.name);
    const catalog = (await client.query(`SELECT p.proname::text AS name,
      ('public.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')')::text AS signature,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex') AS source_sha256,
      pg_catalog.pg_get_userbyid(p.proowner)::text AS owner_name,
      l.lanname::text AS language_name, p.prokind::text AS function_kind,
      p.prosecdef AS security_definer, p.provolatile::text AS volatility,
      p.proparallel::text AS parallel_safety, p.proleakproof AS leakproof, p.proconfig AS config,
      pg_catalog.has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE') AS runtime_execute,
      (SELECT count(*)::int FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
        WHERE a.grantee <> p.proowner AND NOT (
          a.grantee = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname='grainline_app_runtime')
          AND p.proname <> 'grainline_email_outbox_effective_lane'
          AND a.privilege_type='EXECUTE' AND NOT a.is_grantable AND a.grantor=p.proowner
        )) AS invalid_acl_count
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
      JOIN pg_catalog.pg_language l ON l.oid=p.prolang
      WHERE n.nspname='public' AND p.proname=ANY($1::text[])`, [names])).rows;
    // oidvectortypes inserts spaces after commas; normalize representation only.
    for (const row of catalog) row.signature = row.signature.replaceAll(", ", ",");
    assertMessageEmailCatalog(catalog, sources, result.state, owner);
    await client.query("ROLLBACK");
    return { ...result, routineCount: catalog.length, containsRowData: false, productionChanged: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

// The failed assertion names the drifted check (a migration name, routine name,
// role name, version or checksum). Strip anything URL-shaped and keep it short.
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
    application_name: "grainline-direct-message-email-release" });
  try {
    await client.connect();
    const result = await inspectMessageEmailRelease(client, { stage }).catch((error) => {
      // Only checks made against the already-open read-only transaction may
      // explain themselves; environment and connection errors stay generic.
      if (error instanceof assert.AssertionError) error.reportableInspection = true;
      throw error;
    });
    assert.match(process.env.GITHUB_RUN_ID ?? "", /^[1-9][0-9]*$/);
    const artifact = path.join(process.env.RUNNER_TEMP,
      `direct-message-email-${stage}-${process.env.GITHUB_RUN_ID}.json`);
    writeFileSync(artifact, JSON.stringify({ ...result, stage,
      releaseCommit: config.releaseCommit, migration: MIGRATION, migrationSha256: MIGRATION_SHA256 }, null, 2),
    { mode: 0o600, flag: "wx" });
    if (stage === "preflight") appendFileSync(process.env.GITHUB_OUTPUT, `state=${result.state}\n`);
    process.stdout.write(`Direct-message email ${stage} accepted: ${result.state}; ${result.pending.length} pending.\n`);
  } finally { await client.end(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    process.stderr.write("Direct-message email release inspection stopped; exact scope or catalog drifted.\n");
    const reason = inspectionFailureReason(error);
    if (reason) process.stderr.write(`Failed check: ${reason}\n`);
    process.exitCode = 1;
  });
}
