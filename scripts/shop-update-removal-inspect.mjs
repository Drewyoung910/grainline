import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { parseProductionMigrationEnvironment, runProductionMigrationPreflight } from "./guard-production-migration-runner.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import { shopSources, SHOP_MANIFEST, SHOP_TARGET } from "./pending-order-case-ledger.mjs";
import { readShopSnapshot, compareShopReceipts } from "./shop-update-removal-posture.mjs";
import { changeShopPause, shopPauseActive } from "./shop-update-removal-pause.mjs";

async function inspect(stage) {
  assert.ok(stage === "preflight" || stage === "postflight" || stage === "transition");
  const sources = shopSources();
  const config = parseProductionMigrationEnvironment();
  const runId = process.env.GITHUB_RUN_ID;
  assert.match(runId, /^[1-9][0-9]*$/u);
  const file = name => join(process.env.RUNNER_TEMP, "shop-update-removal-" + name + ".json");
  await runProductionMigrationPreflight(config);
  const client = new pg.Client({
    connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000,
    statement_timeout: 15000, query_timeout: 20000, application_name: "grainline-shop-update-inspection",
  });
  try {
    await client.connect();
    async function inspectInstalled() {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL search_path = pg_catalog");
      const { rows } = await client.query("SELECT current_user AS actor, session_user AS login," +
        " current_database() AS db, current_setting('server_version_num')::int / 10000 AS major");
      assert.deepEqual(rows, [{ actor: "neondb_owner", login: "neondb_owner", db: "neondb", major: 17 }]);
      const snapshot = await readShopSnapshot(client, sources);
      if (stage !== "transition") {
        assert.equal(await shopPauseActive(client, config.releaseCommit), true,
          "Pause staff shop removal on the reviewed main release before applying");
      }
      await client.query("COMMIT");
      return snapshot;
    }
    const snapshot = await inspectInstalled();
    if (stage === "transition") {
      const change = await changeShopPause(client, config.releaseCommit, snapshot.state, process.env.SHOP_TRANSITION);
      assert.deepEqual(await inspectInstalled(), snapshot);
      assert.equal(await shopPauseActive(client, config.releaseCommit), change.active);
      writeFileSync(file(stage), JSON.stringify({
        ...snapshot, release: config.releaseCommit, runId, target: SHOP_TARGET, manifest: SHOP_MANIFEST,
        operation: process.env.SHOP_TRANSITION, ...change,
      }), { mode: 0o600, flag: "wx" });
      return;
    }
    const receipt = { ...snapshot, release: config.releaseCommit, runId, target: SHOP_TARGET, manifest: SHOP_MANIFEST };
    if (stage === "postflight") compareShopReceipts(JSON.parse(readFileSync(file("preflight"), "utf8")), receipt);
    writeFileSync(file(stage), JSON.stringify(receipt), { mode: 0o600, flag: "wx" });
    if (stage === "preflight") appendFileSync(process.env.GITHUB_OUTPUT, "state=" + receipt.state + "\n");
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  inspect(process.argv[2]).catch(() => {
    process.stderr.write("Shop inspection stopped. Preserve the run evidence and review the installed state.\n");
    process.exitCode = 1;
  });
}
