import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { parseProductionMigrationEnvironment, runProductionMigrationPreflight } from "./guard-production-migration-runner.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import { caseSources, readCaseLedger, MANIFEST, TARGET } from "./pending-order-case-ledger.mjs";
import { readCasePosture } from "./pending-order-case-posture.mjs";

export async function readCaseSnapshot(client, sources) {
  const ledger = await readCaseLedger(client, sources);
  console.info("Case migration history verified.");
  const posture = await readCasePosture(client, ledger.state);
  console.info("Case function and permissions verified.");
  return { ...ledger, posture };
}

export function compareCaseReceipts(before, after) {
  assert.equal(after.state, "applied");
  assert.equal(after.applied, 471);
  assert.match(after.targetHistory, /^[0-9a-f]{64}$/u);
  for (const key of ["posture", "peerHistory"]) assert.match(after[key], /^[0-9a-f]{64}$/u);
  // On a restart even the Case row must be identical. For a fresh deployment
  // only the transition from 470 to 471 and the one new row are allowed.
  const prior = before.state === "pending"
    ? { ...after, state: "pending", applied: 470, targetHistory: null }
    : after;
  assert.deepEqual(before, prior);
}

async function inspect(stage) {
  assert.ok(stage === "preflight" || stage === "postflight");
  const sources = caseSources();
  const config = parseProductionMigrationEnvironment();
  const runId = process.env.GITHUB_RUN_ID;
  assert.match(runId, /^[1-9][0-9]*$/u);
  const file = name => join(process.env.RUNNER_TEMP, "pending-order-case-" + name + ".json");
  await runProductionMigrationPreflight(config);
  console.info("Case release and database preflight passed.");
  const client = new pg.Client({
    connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000,
    statement_timeout: 15000, query_timeout: 20000, application_name: "grainline-pending-case-inspection",
  });
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL search_path = pg_catalog");
    const { rows } = await client.query("SELECT current_user AS actor, session_user AS login," +
      " current_database() AS db, current_setting('server_version_num')::int / 10000 AS major");
    assert.deepEqual(rows, [{ actor: "neondb_owner", login: "neondb_owner", db: "neondb", major: 17 }]);
    console.info("Case database session verified.");
    const snapshot = await readCaseSnapshot(client, sources);
    await client.query("COMMIT");
    const receipt = { ...snapshot, release: config.releaseCommit, runId, target: TARGET, manifest: MANIFEST };
    if (stage === "postflight") compareCaseReceipts(JSON.parse(readFileSync(file("preflight"), "utf8")), receipt);
    writeFileSync(file(stage), JSON.stringify(receipt), { mode: 0o600, flag: "wx" });
    if (stage === "preflight") appendFileSync(process.env.GITHUB_OUTPUT, "state=" + receipt.state + "\n");
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  inspect(process.argv[2]).catch(() => {
    process.stderr.write("Case inspection stopped. Preserve the run evidence and review the installed state.\n");
    process.exitCode = 1;
  });
}
