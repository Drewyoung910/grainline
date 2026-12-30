import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { parseProductionMigrationEnvironment, runProductionMigrationPreflight } from "./guard-production-migration-runner.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import { supportSources, SUPPORT_MANIFEST, SUPPORT_TARGET } from "./support-provider-deletion-stage.mjs";
import { shopPauseActive } from "./shop-update-removal-pause.mjs";
import { readSupportSnapshot, compareSupportReceipts } from "./support-provider-deletion-posture.mjs";

async function inspect(stage) {
  assert.ok(stage === "preflight" || stage === "postflight");
  const sources = supportSources();
  console.log("Support source inventory verified");
  const config = parseProductionMigrationEnvironment();
  const runId = process.env.GITHUB_RUN_ID;
  assert.match(runId, /^[1-9][0-9]*$/u);
  const file = name => join(process.env.RUNNER_TEMP, "support-provider-deletion-" + name + ".json");
  await runProductionMigrationPreflight(config);
  const client = new pg.Client({
    connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000,
    statement_timeout: 15000, query_timeout: 20000, application_name: "grainline-support-deletion-inspection",
  });
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL search_path = pg_catalog");
    const { rows } = await client.query("SELECT current_user AS actor, session_user AS login," +
      " current_database() AS db, current_setting('server_version_num')::int / 10000 AS major");
    assert.deepEqual(rows, [{ actor: "neondb_owner", login: "neondb_owner", db: "neondb", major: 17 }]);
    console.log("Support inspection identity verified");
    // Only the original shop release can restore staff removal.
    assert.equal(await shopPauseActive(client, config.releaseCommit), false,
      "Finish the shop release and resume staff removal before correcting support requests");
    const snapshot = await readSupportSnapshot(client, sources);
    await client.query("COMMIT");
    console.log("Support ledger and catalog verified");
    const receipt = { ...snapshot, release: config.releaseCommit, runId, target: SUPPORT_TARGET, manifest: SUPPORT_MANIFEST };
    if (stage === "postflight") compareSupportReceipts(JSON.parse(readFileSync(file("preflight"), "utf8")), receipt);
    writeFileSync(file(stage), JSON.stringify(receipt), { mode: 0o600, flag: "wx" });
    if (stage === "preflight") appendFileSync(process.env.GITHUB_OUTPUT, "state=" + receipt.state + "\n");
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  inspect(process.argv[2]).catch(() => {
    process.stderr.write("Support inspection stopped. Preserve the run evidence and review the installed state.\n");
    process.exitCode = 1;
  });
}
