#!/usr/bin/env node
// Reuse the read-projection release for one forward-only correction.
// Keep the five installed reads intact and verify the seller setup routines.
import assert from "node:assert/strict";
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
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";

export const MIGRATION = "20261212030000_correct_seller_delivery_readiness";
export const MIGRATION_SHA256 = "8b92b90d25a399c3bfdc02e4cb3ff0b34f274a9b6bf1cb9eb7e1874360086469";
export const EXPECTED_SOURCE_COUNT = 471;
// Reviewed later releases that must stay pending and untouched here.
export const HELD_MIGRATIONS = Object.freeze([
  "20261130010000_correct_pending_order_case_eligibility",
  "20261201010000_correct_seller_featured_listing_eligibility",
  "20261202010000_prepare_order_seller_payout_ledger",
  "20261202020000_prepare_user_clerk_lifecycle_sync",
]);
const PREDECESSOR = "20261212010000_prepare_usability_read_projections";
const REFUND = "20261212020000_correct_seller_refund_queue";
const ONBOARDING = "20261015010000_retire_seller_profile_private_predecessor";
const SUMMARY = "20261020180000_prepare_seller_profile_owner_onboarding_state";
// Delivery and the staged shipping sequence share this exact reviewed tree.
// Pin every directory name and SQL checksum, including held migrations.
const SOURCE_SET_SHA256 = "b4df872948c18c59054e8fe940a3829494762aa7b7f0c64523ba12be050f4a9b";

export function usabilitySources(root = process.cwd(), migrationRoot) {
  const artifacts = listMigrationArtifacts(root, { migrationRoot });
  assert.equal(artifacts.length, EXPECTED_SOURCE_COUNT, "reviewed migration source set changed");
  const digest = sha256(JSON.stringify(artifacts.map(a => [a.name, a.checksum]).sort()));
  assert.equal(digest, SOURCE_SET_SHA256, "reviewed migration checksums changed");
  const sources = new Map(artifacts.map(a => [a.name, a]));
  assert.equal(sources.get(MIGRATION)?.checksum, MIGRATION_SHA256, "delivery checksum mismatch");
  for (const name of HELD_MIGRATIONS) assert.ok(sources.has(name), `held source missing: ${name}`);
  return sources;
}

export function assertUsabilityLedger(rows, sources, { historicalNumericGuard = true } = {}) {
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
    // This includes the private-message release: every earlier reviewed
    // release must already be live exactly once.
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

export function expectedUsabilityRoutines(sources, state) {
  assert.ok(state === "pending" || state === "applied");
  const routine = (name, args, source, {
    runtime, definer = true, volatility = "v", parallel = "u", language = "plpgsql",
  }) => ({
    name,
    signature: `public.${name}(${args})`,
    source_sha256: routineSource(sources, source, name),
    language_name: language,
    security_definer: definer,
    runtime_execute: runtime,
    volatility,
    parallel_safety: parallel,
  });
  const applied = state === "applied";
  return [
    routine("grainline_seller_owner_onboarding_complete", "text,text", applied ? MIGRATION : ONBOARDING,
      { runtime: true }),
    routine("grainline_seller_owner_onboarding_state", "text", applied ? MIGRATION : SUMMARY,
      { runtime: true, volatility: "s" }),
    ...(applied ? [routine("grainline_seller_owner_delivery_state", "text", MIGRATION,
      { runtime: true, language: "sql", volatility: "s" })] : []),
    routine("grainline_case_staff_queue", "text,text,integer,integer", PREDECESSOR, { runtime: true }),
    routine("grainline_order_seller_list_group", "text", REFUND,
      { runtime: false, volatility: "s", parallel: "s", language: "sql" }),
    routine("grainline_order_seller_group_counts", "text", PREDECESSOR,
      { runtime: true, volatility: "s", parallel: "s" }),
    routine("grainline_order_seller_group_page", "text,text,integer,bigint,text,boolean", PREDECESSOR,
      { runtime: true, volatility: "s", parallel: "s" }),
    routine("grainline_notification_filtered_page", "text,text,integer,integer", PREDECESSOR,
      { runtime: true, definer: false }),
  ];
}

export function assertUsabilityCatalog(catalog, sources, state, owner = "neondb_owner") {
  const expected = expectedUsabilityRoutines(sources, state);
  assert.equal(catalog.length, expected.length, "routine missing or unexpected overload present");
  for (const wanted of expected) {
    const matches = catalog.filter((row) => row.signature === wanted.signature);
    assert.equal(matches.length, 1, `routine identity drift: ${wanted.name}`);
    const actual = matches[0];
    for (const key of Object.keys(wanted)) assert.equal(actual[key], wanted[key], `routine ${key} drift: ${wanted.name}`);
    assert.equal(actual.owner_name, owner, `routine owner drift: ${wanted.name}`);
    if (wanted.name.startsWith("grainline_seller_owner_")) {
      assert.equal(actual.staff_execute, false, "unexpected staff access to seller setup");
      assert.equal(actual.unexpected_execute, false, "unexpected seller setup execute grant");
      if (wanted.name === "grainline_seller_owner_onboarding_state") {
        assert.equal(actual.result_type,
          'TABLE("sellerProfileId" text, "userId" text, "displayName" text, bio text, tagline text, ' +
          '"avatarImageUrl" text, "yearsInBusiness" integer, city text, state text, "returnPolicy" text, ' +
          '"shippingPolicy" text, "acceptsCustomOrders" boolean, "chargesEnabled" boolean, ' +
          '"totalListingCount" bigint, "latestListingId" text, "latestListingTitle" text, "latestListingStatus" text)');
      } else if (wanted.name === "grainline_seller_owner_delivery_state") {
        assert.equal(actual.result_type, 'TABLE("deliveryReady" boolean, "hasListing" boolean, "hasPublicStock" boolean)');
      } else if (wanted.name === "grainline_seller_owner_onboarding_complete") {
        assert.equal(actual.result_type, "boolean");
      }
    }
    assert.equal(actual.function_kind, "f");
    assert.equal(actual.leakproof, false);
    assert.deepEqual(actual.config, ["search_path=pg_catalog"]);
    assert.equal(actual.public_execute, false, `routine PUBLIC execute drift: ${wanted.name}`);
  }
}

const ROUTINE_NAMES = [
  "grainline_seller_owner_onboarding_complete",
  "grainline_seller_owner_onboarding_state",
  "grainline_seller_owner_delivery_state",
  "grainline_case_staff_queue",
  "grainline_order_seller_list_group",
  "grainline_order_seller_group_counts",
  "grainline_order_seller_group_page",
  "grainline_notification_filtered_page",
];

export async function inspectUsabilityRelease(client, { root = process.cwd(), stage,
  owner = "neondb_owner", historicalNumericGuard = true } = {}) {
  assert.ok(stage === "preflight" || stage === "postflight");
  const sources = usabilitySources(root);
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
    const result = assertUsabilityLedger(ledger, sources, { historicalNumericGuard });
    if (stage === "postflight") assert.equal(result.state, "applied");
    const catalog = (await client.query(`SELECT p.proname::text AS name,
      ('public.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')')::text AS signature,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex') AS source_sha256,
      pg_catalog.pg_get_userbyid(p.proowner)::text AS owner_name,
      pg_catalog.has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE') AS staff_execute,
      EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
        WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner
          AND (a.grantee <> 'grainline_app_runtime'::regrole OR a.is_grantable)) AS unexpected_execute,
      pg_catalog.pg_get_function_result(p.oid) AS result_type,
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
    assertUsabilityCatalog(catalog, sources, result.state, owner);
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
    application_name: "grainline-usability-read-projections-release" });
  try {
    await client.connect();
    const result = await inspectUsabilityRelease(client, { stage }).catch((error) => {
      if (error instanceof assert.AssertionError) error.reportableInspection = true;
      throw error;
    });
    assert.match(process.env.GITHUB_RUN_ID ?? "", /^[1-9][0-9]*$/);
    const artifact = path.join(process.env.RUNNER_TEMP,
      `usability-read-projections-${stage}-${process.env.GITHUB_RUN_ID}.json`);
    writeFileSync(artifact, JSON.stringify({ ...result, stage,
      releaseCommit: config.releaseCommit, migration: MIGRATION, migrationSha256: MIGRATION_SHA256 }, null, 2),
    { mode: 0o600, flag: "wx" });
    if (stage === "preflight") appendFileSync(process.env.GITHUB_OUTPUT, `state=${result.state}\n`);
    process.stdout.write(`Usability read projections ${stage} accepted: ${result.state}; ${result.pending.length} pending.\n`);
  } finally { await client.end(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    process.stderr.write("Usability read projections release inspection stopped; exact scope or catalog drifted.\n");
    const reason = inspectionFailureReason(error);
    if (reason) process.stderr.write(`Failed check: ${reason}\n`);
    process.exitCode = 1;
  });
}
