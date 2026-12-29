import assert from "node:assert/strict";
import { appendFileSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { assertReviewedPeerMigrationLedger } from "./order-refund-immutable-event-production-ledger.mjs";
import {
  parseProductionMigrationEnvironment, runProductionMigrationPreflight,
  readProductionMigrationDatabaseState, assertProductionMigrationDatabaseState,
  readProductionMigrationGitState, assertProductionMigrationGitState,
} from "./guard-production-migration-runner.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";

export const HELD = Object.freeze([
  "20261130010000_correct_pending_order_case_eligibility",
  "20261201010000_correct_seller_featured_listing_eligibility",
  "20261202010000_prepare_order_seller_payout_ledger",
  "20261202020000_prepare_user_clerk_lifecycle_sync",
]);
export const TARGET = "20261228010000_correct_catalog_in_stock_availability";
const MANIFEST = "62ee30a9020b5a42f3081b15d736d4270997992339f5d6d599fffbb19283e75b";
const bodies = {
  pending: "bae736a139612caab90ea864c1928a5c26deacbc0663795cace1b4fdcc3c146b",
  applied: "7004118e6df26f5a2844440171f60920c951bb666e41a3e867474140387685ea",
};

export function verifyStockSources(files) {
  assert.equal(files.length, 473);
  assert.equal(files.at(-1).name, TARGET);
  assert.equal(sha256(files.map(f => f.name + " " + f.checksum + "\n").join("")), MANIFEST);
  return new Map(files.map(f => [f.name, f.checksum]));
}

export function stockSources() {
  const base = path.resolve("prisma/migrations");
  const sources = verifyStockSources(listMigrationArtifacts(process.cwd()));
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (entry.name === "migration_lock.toml" && entry.isFile()) continue;
    assert.ok(entry.isDirectory() && sources.has(entry.name));
    assert.ok(lstatSync(path.join(base, entry.name, "migration.sql")).isFile());
  }
  return sources;
}

export function assertStockHistory(rows, sources) {
  const attempts = new Map();
  for (const row of rows) {
    const name = row.migration_name;
    if (!sources.has(name)) {
      // Only a terminal, rolled-back zero-step attempt can lack a source file.
      assert.ok(row.finished_at === null && row.rolled_back_at != null && row.applied_steps_count === 0);
      continue;
    }
    assert.ok(!HELD.includes(name), "a separate held migration has an attempt");
    if (!attempts.has(name)) attempts.set(name, []);
    attempts.get(name).push(row);
  }
  for (const [name, checksum] of sources) {
    if (name === TARGET || HELD.includes(name)) continue;
    assertReviewedPeerMigrationLedger({
      migrationName: name, repositoryChecksum: checksum, rows: attempts.get(name) ?? [],
    });
  }
  const target = attempts.get(TARGET);
  if (!target) return "pending";
  assert.equal(target.length, 1);
  assert.equal(target[0].checksum, sources.get(TARGET));
  assert.ok(target[0].finished_at && target[0].rolled_back_at === null && target[0].applied_steps_count === 1);
  return "applied";
}

// The receipt covers metadata only. The sole approved change is the function body.
export const STOCK_POSTURE_SQL = `
  WITH protected_tables AS (
    SELECT c.oid, c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity,
      (SELECT jsonb_agg(to_jsonb(pol) ORDER BY pol.oid)
       FROM pg_catalog.pg_policy pol WHERE pol.polrelid = c.oid) AS policies,
      (SELECT jsonb_agg(jsonb_build_array(a.attnum, a.attacl) ORDER BY a.attnum)
       FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0) AS columns
    FROM pg_catalog.pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
      AND c.relname IN ('Listing','ListingVariantGroup','ListingVariantOption','Photo')
  )
  SELECT encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body,
    p.oid = pg_catalog.to_regprocedure('public.grainline_listing_public_catalog_page(jsonb,integer,integer)')
      AND pg_catalog.pg_get_userbyid(p.proowner) = current_user
      AND p.prokind = 'f' AND p.prosecdef AND p.provolatile = 's' AND p.proparallel = 'u'
      AND p.proretset AND p.prorettype = 'record'::regtype AND l.lanname = 'plpgsql'
      AND NOT p.proleakproof AND NOT p.proisstrict AND p.pronargdefaults = 0
      AND p.proconfig = ARRAY['search_path=pg_catalog']::text[]
      AND p.proargnames = ARRAY['p_filter','p_offset','p_limit','totalCount','listings','categoryCounts']
      AND p.proallargtypes = ARRAY[3802,23,23,20,3802,3802]::oid[]
      AND p.proargmodes::text = '{i,i,i,t,t,t}' AS identity_ok,
    has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
      AND (SELECT array_agg(a.grantee ORDER BY a.grantee) FROM
        aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee <> p.proowner) = ARRAY['grainline_app_runtime'::regrole::oid]
      AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee <> p.proowner
        AND (a.grantor <> p.proowner OR a.is_grantable OR a.privilege_type <> 'EXECUTE')) AS access_ok,
    (SELECT count(*)::int FROM protected_tables WHERE relrowsecurity AND relforcerowsecurity) AS forced,
    encode(sha256(convert_to(jsonb_build_array(p.oid, p.proowner, p.proacl,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) FROM protected_tables t))::text,'UTF8')),'hex') AS posture
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'grainline_listing_public_catalog_page'`;

export function assertStockCatalog(rows, state) {
  assert.ok(state === "pending" || state === "applied");
  assert.equal(rows.length, 1);
  const entry = rows[0];
  assert.equal(entry.body, bodies[state]);
  assert.equal(entry.identity_ok, true);
  assert.equal(entry.access_ok, true);
  assert.equal(entry.forced, 4);
  assert.match(entry.posture, /^[a-f0-9]{64}$/u);
  return entry.posture;
}

// This path returns a review result only. The normal deployment entry point
// continues to refuse unfinished, marked and duplicate stock attempts.
function checkedReceipt(evidence, runId, release) {
  const { prior, started, ended, digest, artifactId } = evidence;
  assert.match(runId, /^[1-9][0-9]*$/u);
  assert.equal(evidence.runId, runId);
  assert.equal(prior.runId, runId);
  assert.equal(prior.release, release);
  assert.equal(prior.state, "pending");
  assert.equal(prior.target, TARGET);
  assert.equal(prior.manifest, MANIFEST);
  assert.match(prior.posture, /^[0-9a-f]{64}$/u);
  assert.ok(Number.isSafeInteger(artifactId) && artifactId > 0);
  assert.match(digest, /^sha256:[0-9a-f]{64}$/u);
  assert.ok(Date.parse(started) <= Date.parse(ended));
  return prior;
}

export function reviewStockInterruption({ sources, rows, catalog, incomplete, evidence, runId, release }) {
  const prior = checkedReceipt(evidence, runId, release);
  const attempts = rows.filter(r => r.migration_name === TARGET);
  const peers = rows.filter(r => r.migration_name !== TARGET);
  assert.equal(assertStockHistory(peers, sources), "pending");
  assert.ok(attempts.length <= 2);
  for (const row of attempts) {
    assert.equal(row.checksum, sources.get(TARGET));
    assert.ok(typeof row.id === "string" && row.id.length > 0);
    assert.ok(Number.isFinite(row.started_at?.getTime()));
  }
  const original = attempts.find(r => r.finished_at === null) ?? attempts[0];
  const retry = attempts.find(r => r !== original);
  if (original) {
    // Actions timestamps have second precision. Refuse attempts outside the original step.
    assert.ok(original.started_at.getTime() >= Date.parse(evidence.started));
    assert.ok(original.started_at.getTime() < Date.parse(evidence.ended) + 1000);
  }
  const finish = (state, body, count) => {
    assert.equal(incomplete, count);
    assert.equal(assertStockCatalog(catalog, body), prior.posture);
    return { state, release, runId, artifactId: evidence.artifactId, digest: evidence.digest,
      attemptDigest: original ? sha256(original.id + " " + original.started_at.toISOString()) : null,
      // Preserve the original identity across reviews. Track the observed outcome
      // separately, independent of row order and without exporting raw IDs.
      historyDigest: sha256(JSON.stringify([original, retry].filter(Boolean).map(row => [
        row.id, row.started_at, row.finished_at, row.rolled_back_at, row.applied_steps_count,
      ]))),
    };
  };
  if (!original) return finish("no-attempt", "pending", 0);
  if (original.finished_at !== null) {
    assert.equal(assertStockHistory(rows, sources), "applied");
    assert.ok(original.finished_at.getTime() >= original.started_at.getTime());
    return finish("one-success-verify-only", "applied", 0);
  }
  assert.equal(original.applied_steps_count, 0);
  if (original.rolled_back_at === null) {
    assert.equal(attempts.length, 1);
    // A missing Prisma finish can follow a committed SQL transaction.
    // Only the original function may be reported as needing rollback evidence.
    return finish("unfinished-needs-rollback-evidence", "pending", 1);
  }
  const rolled = original.rolled_back_at.getTime();
  assert.ok(rolled >= original.started_at.getTime());
  if (attempts.length === 1) return finish("rollback-marked-review-only", "pending", 0);
  assert.notEqual(retry.id, original.id);
  assert.ok(retry.started_at.getTime() >= rolled);
  assert.ok(retry.finished_at.getTime() >= retry.started_at.getTime());
  assert.equal(assertStockHistory([...peers, retry], sources), "applied");
  return finish("retry-recorded-review-only", "applied", 0);
}

async function readSnapshot(config) {
  const db = new pg.Client({
    connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000,
    statement_timeout: 15000, query_timeout: 20000, application_name: "grainline-catalog-stock-inspection",
  });
  try {
    await db.connect();
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await db.query("SET LOCAL search_path = pg_catalog");
    const { rows } = await db.query(`SELECT current_user AS actor, session_user AS login,
      current_database() AS db, current_setting('transaction_read_only') AS mode,
      current_setting('server_version_num')::int / 10000 AS major`);
    assert.deepEqual(rows, [{ actor: "neondb_owner", login: "neondb_owner", db: "neondb", mode: "on", major: 17 }]);
    const ledger = await db.query(`SELECT id, migration_name, checksum, started_at, finished_at, rolled_back_at,
      applied_steps_count FROM public._prisma_migrations`);
    const catalog = (await db.query(STOCK_POSTURE_SQL)).rows;
    await db.query("COMMIT");
    return { rows: ledger.rows, catalog };
  } finally { await db.end(); }
}

async function main(stage) {
  assert.ok(["preflight", "postflight", "interruption"].includes(stage));
  const sources = stockSources();
  const config = parseProductionMigrationEnvironment();
  const release = config.releaseCommit;
  const file = name => path.join(process.env.RUNNER_TEMP, "catalog-stock-" + name + ".json");
  if (stage === "interruption") {
    const runId = process.env.INTERRUPTED_RUN_ID;
    const evidence = JSON.parse(readFileSync(path.join(process.env.RUNNER_TEMP, "original-preflight.json"), "utf8"));
    checkedReceipt(evidence, runId, release);
    assertProductionMigrationGitState(readProductionMigrationGitState(), release);
    const base = await readProductionMigrationDatabaseState(config.directUrl);
    const snapshot = await readSnapshot(config);
    const incomplete = snapshot.rows.filter(r => r.finished_at === null && r.rolled_back_at === null).length;
    assert.equal(base.incompleteMigrationCount, incomplete);
    const result = reviewStockInterruption({ ...snapshot, sources, incomplete, evidence, runId, release });
    // As in UserEmailAddress recovery, exclude only the single independently
    // verified failed attempt from the normal zero-incomplete requirement.
    const expected = result.state === "unfinished-needs-rollback-evidence" ? 1 : 0;
    assertProductionMigrationDatabaseState({ ...base, incompleteMigrationCount: incomplete - expected });
    writeFileSync(file(stage), JSON.stringify(result), { mode: 0o600, flag: "wx" });
    return;
  }

  await runProductionMigrationPreflight(config);
  const { rows, catalog } = await readSnapshot(config);
  const state = assertStockHistory(rows, sources);
  const posture = assertStockCatalog(catalog, state);
  const runId = process.env.GITHUB_RUN_ID;
  assert.match(runId, /^[1-9][0-9]*$/u);
  if (stage === "postflight") {
    const prior = JSON.parse(readFileSync(file("preflight"), "utf8"));
    assert.equal(state, "applied");
    assert.ok(prior.state === "pending" || prior.state === "applied");
    assert.equal(prior.target, TARGET);
    assert.equal(prior.manifest, MANIFEST);
    assert.equal(prior.release, release);
    assert.equal(prior.runId, runId);
    assert.equal(prior.posture, posture);
  }
  writeFileSync(file(stage), JSON.stringify({ state, posture, release, manifest: MANIFEST, target: TARGET, runId }),
    { mode: 0o600, flag: "wx" });
  if (stage === "preflight") appendFileSync(process.env.GITHUB_OUTPUT, "state=" + state + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv[2]).catch(() => {
    process.stderr.write("Catalog stock inspection stopped. Check the release, history and catalog before retrying.\n");
    process.exitCode = 1;
  });
}
