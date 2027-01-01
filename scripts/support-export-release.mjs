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
import { readSupportExport, compareSupportExport, successor } from "./support-export-posture.mjs";
import { supportExportSources, supportExportStage } from "./support-export-stage.mjs";
import { shopPauseActive } from "./shop-update-removal-pause.mjs";

// Digest of the independently reviewed, successful notice postflight snapshot.
// Never source it from workflow input or the database under inspection.
const approvedNoticeSnapshot = "916dd45dccec6711b5ad5d436a748e3b56fc9930e9307bc2c3e6f72c232a5d82";

export function verifyPredecessor() {
  assert.match(approvedNoticeSnapshot, /^(?!0{64}$)[a-f0-9]{64}$/u);
  return approvedNoticeSnapshot;
}

export function validateRelease(env, release) {
  assert.match(release, /^(?!0{40}$)[a-f0-9]{40}$/u);
  assert.equal(env.RELEASE_COMMIT, release);
  assert.equal(env.GITHUB_SHA, release);
  assert.equal(env.PRODUCTION_MIGRATION_RELEASE_COMMIT, release);
  assert.equal(env.GITHUB_RUN_ATTEMPT, "1");
  assert.match(env.GITHUB_RUN_ID, /^[1-9][0-9]*$/u);
  assert.equal(env.SUPPORT_EXPORT_TARGET, successor);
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
  if (staged) supportExportStage("verify", process.cwd(), process.env.RUNNER_TEMP);
  else supportExportSources();
}

export function checkEnvelope(env, receipt) {
  validateRelease(env, env.RELEASE_COMMIT);
  assert.deepEqual(receipt, {
    target: successor,
    release: env.RELEASE_COMMIT,
    runId: env.GITHUB_RUN_ID,
    attempt: "1",
    snapshot: receipt.snapshot,
  });
  assert.ok(receipt.snapshot && receipt.snapshot.target === successor);
}

async function inspect(stage) {
  assert.ok(stage === "preflight" || stage === "postflight");
  const expected = verifyPredecessor();
  const sources = supportExportSources();
  const config = parseProductionMigrationEnvironment();
  validateRelease(process.env, config.releaseCommit);
  const runId = process.env.GITHUB_RUN_ID;
  const attempt = process.env.GITHUB_RUN_ATTEMPT;
  const file = (name) => join(process.env.RUNNER_TEMP, "support-export-" + name + ".json");
  await runProductionMigrationPreflight(config);
  const client = new pg.Client({
    connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 10000,
    statement_timeout: 15000,
    query_timeout: 20000,
    application_name: "grainline-support-export-inspection",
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
    const phase = stage === "preflight" ? "before" : "after";
    const snapshot = await readSupportExport(client, sources, process.cwd(), phase, expected);
    await client.query("COMMIT");
    const receipt = { target: successor, snapshot, release: config.releaseCommit, runId, attempt };
    checkEnvelope(process.env, receipt);
    if (stage === "postflight") {
      const before = JSON.parse(readFileSync(file("preflight"), "utf8"));
      checkEnvelope(process.env, before);
      compareSupportExport(before.snapshot, receipt.snapshot, expected);
    }
    writeFileSync(file(stage), JSON.stringify(receipt), { mode: 0o600, flag: "wx" });
    console.log("Support export sources, installed history and permissions verified");
  } finally {
    await client.end();
  }
}

async function main(command) {
  if (command === "checkout" || command === "staged") return bind(command === "staged");
  if (["stage", "target", "restore"].includes(command)) {
    bindRelease();
    return supportExportStage(command, process.cwd(), process.env.RUNNER_TEMP);
  }
  return inspect(command);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv[2]).catch(() => {
    process.stderr.write(
      "Support export release stopped. Verify receipts and the installed state before proceeding.\n",
    );
    process.exitCode = 1;
  });
}
