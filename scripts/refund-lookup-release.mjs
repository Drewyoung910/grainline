import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import {
  parseProductionMigrationEnvironment,
  runProductionMigrationPreflight,
} from "./guard-production-migration-runner.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import { execFileSync } from "node:child_process";
import { HELD } from "./pending-order-case-ledger.mjs";
import { inspectLookup, compareLookup, lookupName as successor } from "./refund-lookup-posture.mjs";
import { beforeLookup } from "./refund-lookup-preflight.mjs";
import { verifyPredecessor as verifiedSupport } from "./staff-ticket-release.mjs";
import { lookupSources, stageLookup } from "./refund-lookup-stage.mjs";
import { shopPauseActive } from "./shop-update-removal-pause.mjs";

// Digest of the independently reviewed, successful staff ticket postflight snapshot.
// Never source it from workflow input or the database under inspection.
const approvedTicketSnapshot = "8cee3a7b515983af8f090736a96ae43adcbf25b8bf953630216b9d64a88fc2ff";

export function verifyPredecessor(...supplied) {
  assert.equal(supplied.length, 0);
  assert.match(approvedTicketSnapshot, /^(?!0{64}$)[a-f0-9]{64}$/u);
  return approvedTicketSnapshot;
}

export function validateRelease(env, release) {
  assert.match(release, /^(?!0{40}$)[a-f0-9]{40}$/u);
  assert.equal(env.RELEASE_COMMIT, release);
  assert.equal(env.GITHUB_SHA, release);
  assert.equal(env.PRODUCTION_MIGRATION_RELEASE_COMMIT, release);
  assert.equal(env.GITHUB_RUN_ATTEMPT, "1");
  assert.match(env.GITHUB_RUN_ID, /^[1-9][0-9]*$/u);
  assert.equal(env.REFUND_LOOKUP_TARGET, successor);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

function bindRelease() {
  verifyPredecessor();
  validateRelease(process.env, git("rev-parse", "HEAD").trim());
}

function bind(staged) {
  bindRelease();
  const changes = git("status", "--porcelain=v1", "-z", "--untracked-files=all").split("\0").filter(Boolean);
  const missing = staged ? HELD.map((n) => " D prisma/migrations/" + n + "/migration.sql") : [];
  assert.deepEqual(changes.sort(), missing.sort());
  if (staged) stageLookup("verify", process.cwd(), process.env.RUNNER_TEMP);
  else lookupSources();
}

export function checkEnvelope(env, receipt, phase, predecessor) {
  validateRelease(env, env.RELEASE_COMMIT);
  assert.deepEqual(receipt, {
    target: successor,
    release: env.RELEASE_COMMIT,
    runId: env.GITHUB_RUN_ID,
    attempt: "1",
    snapshot: receipt.snapshot,
  });
  const hash = /^(?!0{64}$)[a-f0-9]{64}$/u;
  assert.match(predecessor, hash);
  assert.ok(phase === "before" || phase === "after");
  const { observation } = receipt.snapshot;
  assert.deepEqual(receipt.snapshot, { target: successor, predecessor, observation });
  const { oid, body, parent, catalog, prior } = observation;
  assert.match(oid, /^[1-9][0-9]*$/u);
  for (const value of [body, parent, catalog, prior]) assert.match(value, hash);
  const recorded = phase === "before" ? null : observation.receipt;
  if (phase === "after") assert.match(recorded, hash);
  assert.deepEqual(observation, { oid, phase, body, parent, receipt: recorded, catalog, prior });
}

async function inspect(stage) {
  assert.ok(stage === "preflight" || stage === "postflight");
  const expected = verifyPredecessor();
  const sources = lookupSources();
  const config = parseProductionMigrationEnvironment();
  validateRelease(process.env, config.releaseCommit);
  const runId = process.env.GITHUB_RUN_ID;
  const attempt = process.env.GITHUB_RUN_ATTEMPT;
  const file = (name) => join(process.env.RUNNER_TEMP, "refund-lookup-" + name + ".json");
  await runProductionMigrationPreflight(config);
  const client = new pg.Client({
    connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 10000,
    statement_timeout: 15000,
    query_timeout: 20000,
    application_name: "grainline-refund-lookup-inspection",
  });
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL search_path = pg_catalog");
    const { rows } = await client.query(
      "SELECT current_user AS actor, session_user AS login," +
        " current_database() AS db, current_setting('server_version_num')::int / 10000 AS major",
    );
    assert.deepEqual(rows, [{ actor: "neondb_owner", login: "neondb_owner", db: "neondb", major: 17 }]);
    assert.equal(await shopPauseActive(client, config.releaseCommit), false);
    const observation = stage === "preflight"
      ? await beforeLookup(client, sources, process.cwd(), expected, verifiedSupport())
      : await inspectLookup(client, "after");
    const snapshot = { target: successor, predecessor: expected, observation };
    await client.query("COMMIT");
    const receipt = { target: successor, snapshot, release: config.releaseCommit, runId, attempt };
    checkEnvelope(process.env, receipt, stage === "preflight" ? "before" : "after", expected);
    if (stage === "postflight") {
      const before = JSON.parse(readFileSync(file("preflight"), "utf8"));
      checkEnvelope(process.env, before, "before", expected);
      compareLookup(before.snapshot.observation, observation);
    }
    writeFileSync(file(stage), JSON.stringify(receipt), { mode: 0o600, flag: "wx" });
    console.log("Refund lookup sources, installed history and permissions verified");
  } finally {
    await client.end();
  }
}

async function main(command) {
  if (command === "checkout" || command === "staged") return bind(command === "staged");
  if (["stage", "target", "restore"].includes(command)) {
    bindRelease();
    return stageLookup(command, process.cwd(), process.env.RUNNER_TEMP);
  }
  return inspect(command);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv[2]).catch(() => {
    process.stderr.write(
      "Refund lookup release stopped. Verify receipts and the installed state before proceeding.\n",
    );
    process.exitCode = 1;
  });
}
