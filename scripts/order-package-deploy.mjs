import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { parseProductionMigrationEnvironment, runProductionMigrationPreflight } from "./guard-production-migration-runner.mjs";
import { postgresChannelBindingClientOptions } from "./postgres-url-safety.mjs";
import { CASE_MIGRATION, PACKAGE_MIGRATION, inspectPackageRelease } from "./order-package-release.mjs";

// The disposable PG17 rehearsal uses this same deploy path with its own local connection.
export async function deployReviewedTarget(client, directUrl, root, temp, requested, record) {
  const destination = mkdtempSync(join(temp, "order-release-"));
  const before = await inspectPackageRelease(client, root, destination, requested);
  record("before", before);
  if (before.target !== null) {
    assert.equal(before.target, requested);
    const manifest = new URL(import.meta.resolve("prisma/package.json"));
    const cli = fileURLToPath(new URL(JSON.parse(readFileSync(manifest, "utf8")).bin.prisma, manifest));
    execFileSync(process.execPath, [cli, "migrate", "deploy", "--schema", join(destination, "prisma/schema.prisma")], {
      cwd: root, timeout: 180000, stdio: "pipe",
      env: { PATH: process.env.PATH, HOME: destination, DIRECT_URL: directUrl,
        CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1" },
    });
  }
  const after = await inspectPackageRelease(client, root, mkdtempSync(join(temp, "order-check-")), requested);
  assert.equal(after.target, null);
  assert.equal(after.checksum, before.checksum);
  record("after", after);
  return destination;
}

async function main() {
  const config = parseProductionMigrationEnvironment();
  const { RUNNER_TEMP: temp, SHIPPING_TARGET: requested, SHIPPING_CONFIRMATION: confirmation,
    GITHUB_WORKFLOW_REF: workflow, GITHUB_RUN_ATTEMPT: attempt } = process.env;
  assert.equal(workflow, "Drewyoung910/grainline/.github/workflows/order-package-production.yml@refs/heads/main");
  assert.equal(attempt, "1");
  assert.ok([CASE_MIGRATION, PACKAGE_MIGRATION].includes(requested));
  assert.equal(confirmation, `apply-${requested}`);
  await runProductionMigrationPreflight(config);
  const client = new pg.Client({ connectionString: config.directUrl,
    ...postgresChannelBindingClientOptions(new URL(config.directUrl)),
    ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000, query_timeout: 20000,
    application_name: "grainline-order-package-release" });
  const record = (phase, report) => writeFileSync(join(temp, `shipping-${phase}.json`),
    JSON.stringify({ commit: config.releaseCommit, requested, phase, report }), { flag: "wx", mode: 0o600 });
  let phase = "connect";
  try {
    await client.connect();
    phase = "inspection";
    await deployReviewedTarget(client, config.directUrl, process.cwd(), temp, requested, (step, report) => {
      record(step, report);
      phase = step === "before" ? "deploy-or-verification" : "complete";
    });
  } catch {
    record("failure", { phase });
    throw new Error("Shipping release stopped");
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("Shipping release stopped. Inspect the ledger and sanitized evidence before retrying.");
    process.exitCode = 1;
  });
}
