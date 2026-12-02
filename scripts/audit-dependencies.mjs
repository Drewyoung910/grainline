#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const BLOCKING_SEVERITIES = new Set(["high", "critical"]);

function runAudit(extraArgs = []) {
  const result = spawnSync("npm", ["audit", "--json", ...extraArgs], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });

  if (result.error) {
    throw result.error;
  }

  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    throw new Error(
      `npm audit did not return valid JSON (exit ${result.status ?? "unknown"}): ${result.stderr.trim()}`,
    );
  }

  if (result.status !== 0 && !report.vulnerabilities) {
    throw new Error(
      `npm audit failed without a vulnerability report (exit ${result.status}): ${result.stderr.trim()}`,
    );
  }

  return report;
}

function blockingEntries(report) {
  return Object.entries(report.vulnerabilities ?? {}).filter(([, vulnerability]) =>
    BLOCKING_SEVERITIES.has(vulnerability.severity),
  );
}

export function partitionFullBlockingEntries(report) {
  return Object.freeze({
    blocking: Object.freeze(blockingEntries(report)),
    excepted: Object.freeze([]),
  });
}

export function main() {
  const productionReport = runAudit(["--omit=dev"]);
  const production = partitionFullBlockingEntries(productionReport);
  if (production.blocking.length > 0) {
    throw new Error(
      `Production dependency audit failed: ${production.blocking.map(([name]) => name).join(", ")}`,
    );
  }

  const fullReport = runAudit();
  const full = partitionFullBlockingEntries(fullReport);
  if (full.blocking.length > 0) {
    throw new Error(
      `Full dependency audit failed: ${full.blocking.map(([name]) => name).join(", ")}`,
    );
  }
  console.log("Production dependency audit: no high or critical vulnerabilities.");
  console.log("Full dependency audit: no high or critical vulnerabilities.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
