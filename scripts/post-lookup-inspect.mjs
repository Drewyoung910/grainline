import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { parseProductionMigrationEnvironment, runProductionMigrationPreflight } from "./guard-production-migration-runner.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import { inventoryLedger, inventoryAttempts } from "./refund-inventory-posture.mjs";
import { inspectLookup, lookupChecksum, lookupName } from "./refund-lookup-posture.mjs";
import { validateRelease, verifyPredecessor as ticketDigest } from "./refund-lookup-release.mjs";
import { lookupSources } from "./refund-lookup-stage.mjs";
import { shopPauseActive } from "./shop-update-removal-pause.mjs";
import { checkedPrefix, readStaffTicket } from "./staff-ticket-posture.mjs";
import { verifyPredecessor as supportDigest } from "./staff-ticket-release.mjs";

// Set only after independent review of the successful lookup postflight.
const approvedLookupSnapshot = "18cdd0e7673d13957c2c1d37b4da73c88daed65a18c6d0524a03ed631ed121d3";
const hash = /^(?!0{64}$)[a-f0-9]{64}$/u;

function digest(value) {
  const ordered = JSON.stringify(value, (_, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v);
  return createHash("sha256").update(ordered).digest("hex");
}

// Export only fingerprints. An independent reader must reconstruct the candidate
// from the earlier staff receipt and compare the entire object before approval.
export function summarize(view) {
  const owner = view.predecessor;
  const notice = owner.predecessor;
  const preferences = notice.predecessor;
  const labels = preferences.predecessor.predecessor;
  const fields = {
    owner: owner.reader.preserved,
    notice: notice.preserved,
    preferences: preferences.preserved,
    labels: labels.preserved,
    installed: labels.snapshot.installed,
    retained: labels.snapshot.retained,
  };
  for (const value of Object.values(fields)) assert.match(value, hash);
  return { fields, candidate: digest(view) };
}

export async function collect(client, sources, root, pins) {
  for (const key of ["support", "ticket", "lookup"]) assert.match(pins[key], hash);
  assert.equal(sources.size, 485);
  assert.deepEqual([...sources].at(-1), [lookupName, lookupChecksum]);
  const older = new Map(sources);
  older.delete(lookupName);
  checkedPrefix(older);
  const observation = await inspectLookup(client, "after");
  const parent = { target: lookupName, predecessor: pins.ticket, observation };
  assert.equal(digest(parent), pins.lookup, "lookup receipt mismatch");
  const checked = inventoryAttempts((await client.query(inventoryLedger)).rows, "before");
  const receipt = checked.previous.find(row => row.migration_name === lookupName).tuple_hash;
  assert.equal(observation.receipt, receipt);
  let reads = 0;
  const view = await readStaffTicket({
    query(text, ...args) {
      if (text !== inventoryLedger) return client.query(text, ...args);
      assert.equal(++reads, 1);
      assert.equal(args.length, 0);
      return { rows: checked.previous.filter(row => row.migration_name !== lookupName) };
    },
  }, older, root, "after", pins.support, { lookup: receipt, inventory: undefined });
  assert.equal(reads, 1);
  assert.equal(view.receipt, observation.parent);
  return { ticket: pins.ticket, lookup: pins.lookup, ...summarize(view) };
}

async function main() {
  assert.equal(process.argv.length, 2);
  const pins = { support: supportDigest(), ticket: ticketDigest(), lookup: approvedLookupSnapshot };
  assert.match(pins.lookup, hash);
  const config = parseProductionMigrationEnvironment();
  const release = config.releaseCommit;
  validateRelease(process.env, release);
  const sources = lookupSources();
  await runProductionMigrationPreflight(config);
  const client = new pg.Client({
    connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 10000,
    statement_timeout: 15000,
    query_timeout: 20000,
    application_name: "grainline-post-lookup-inspection",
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
    assert.equal(await shopPauseActive(client, release), false);
    const evidence = await collect(client, sources, process.cwd(), pins);
    await client.query("ROLLBACK");
    const report = { release, runId: process.env.GITHUB_RUN_ID, attempt: "1", ...evidence };
    writeFileSync(join(process.env.RUNNER_TEMP, "post-lookup-review.json"), JSON.stringify(report), {
      flag: "wx", mode: 0o600,
    });
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch(() => {
    process.stderr.write("Post-lookup inspection stopped before producing verified evidence.\n");
    process.exitCode = 1;
  });
}
