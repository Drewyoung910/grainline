import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { parseProductionMigrationEnvironment, runProductionMigrationPreflight } from "./guard-production-migration-runner.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import { labelSources, LABEL_STEPS } from "./order-label-rollout-stage.mjs";
import { shopPauseActive } from "./shop-update-removal-pause.mjs";
import { readLabelSnapshot, compareLabelSnapshots } from "./order-label-rollout-posture.mjs";

// This release only prepares private storage. A later writer change must
// independently prove sender retirement and a locked, empty queue.
export function labelApproval(env, release) {
  assert.match(release, /^(?!0{40}$)[a-f0-9]{40}$/u);
  assert.equal(env.RELEASE_COMMIT, release);
  const step = LABEL_STEPS.at(-1);
  assert.ok(step.applied === 474 || step.applied === 475);
  assert.equal(env.LABEL_TARGET, step.name);
  assert.equal(env.SENDERS_RETIRED, undefined);
  assert.equal(env.RETIREMENT_SHA256, undefined);
  return { target: step.name, retirement: null };
}

export function compareLabelReceipts(before, after) {
  compareLabelSnapshots(before.snapshot, after.snapshot);
  for (const receipt of [before, after]) {
    assert.equal(receipt.target, LABEL_STEPS.at(-1).name);
    assert.equal(receipt.snapshot.ledger.target, receipt.target);
    assert.equal(receipt.retirement, null);
    assert.equal(receipt.drain, null);
  }
  assert.deepEqual(before, { ...after, snapshot: before.snapshot });
}

async function inspect(stage) {
  assert.ok(stage === "preflight" || stage === "postflight");
  const sources = labelSources();
  const config = parseProductionMigrationEnvironment();
  const approval = labelApproval(process.env, config.releaseCommit);
  const runId = process.env.GITHUB_RUN_ID;
  const attempt = process.env.GITHUB_RUN_ATTEMPT;
  assert.match(runId, /^[1-9][0-9]*$/u);
  assert.match(attempt, /^[1-9][0-9]*$/u);
  const file = name => join(process.env.RUNNER_TEMP, "order-label-rollout-" + name + ".json");
  await runProductionMigrationPreflight(config);
  const client = new pg.Client({
    connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000,
    statement_timeout: 15000, query_timeout: 20000, application_name: "grainline-order-label-inspection",
  });
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL search_path = pg_catalog");
    const { rows } = await client.query("SELECT current_user AS actor, session_user AS login," +
      " current_database() AS db, current_setting('server_version_num')::int / 10000 AS major");
    assert.deepEqual(rows, [{ actor: "neondb_owner", login: "neondb_owner", db: "neondb", major: 17 }]);
    assert.equal(await shopPauseActive(client, config.releaseCommit), false);
    const snapshot = await readLabelSnapshot(client, sources, approval.target);
    await client.query("COMMIT");
    const receipt = { ...approval, snapshot, drain: null, release: config.releaseCommit, runId, attempt };
    if (stage === "postflight") compareLabelReceipts(JSON.parse(readFileSync(file("preflight"), "utf8")), receipt);
    writeFileSync(file(stage), JSON.stringify(receipt), { mode: 0o600, flag: "wx" });
    if (stage === "preflight") {
      appendFileSync(process.env.GITHUB_OUTPUT,
        "state=" + snapshot.ledger.state + "\ninstalled=" + snapshot.ledger.applied + "\n");
    }
    console.log("Order label source, ledger and catalog verified");
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  inspect(process.argv[2]).catch(() => {
    process.stderr.write("Label inspection stopped. Keep senders paused and review the installed state.\n");
    process.exitCode = 1;
  });
}
