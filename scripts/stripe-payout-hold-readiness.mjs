#!/usr/bin/env node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Stripe from "stripe";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIRMATION_VALUE = "read-only";
const STRIPE_API_VERSION = "2026-02-25.clover";
const MAX_ACCOUNTS = 1_000;
const SECRET_PATTERN = /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]+\b/g;
const STRIPE_OBJECT_ID_PATTERN = /\b(?:acct|po|tr|trr|evt|pmt)_[A-Za-z0-9_]+\b/g;
const ENV_ASSIGNMENT_PATTERN =
  /["']?\b(?:STRIPE_SECRET_KEY|STRIPE_PAYOUT_HOLD_PROOF_[A-Z0-9_]+)\b["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;

function redact(value) {
  return String(value ?? "")
    .replace(ENV_ASSIGNMENT_PATTERN, "[redacted-payout-hold-env]")
    .replace(SECRET_PATTERN, "[redacted-stripe-secret]")
    .replace(STRIPE_OBJECT_ID_PATTERN, "[redacted-stripe-object]");
}

function safeError(error) {
  return redact(error instanceof Error ? error.message || error.name : error);
}

function required(env, name) {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function evidencePath(env) {
  const raw = required(env, "STRIPE_PAYOUT_HOLD_PROOF_EVIDENCE_PATH");
  if (raw.includes("\0")) throw new Error("evidence path must not contain null bytes");
  const resolved = path.resolve(ROOT_DIR, raw);
  if (resolved !== ROOT_DIR && !resolved.startsWith(`${ROOT_DIR}${path.sep}`)) {
    throw new Error("STRIPE_PAYOUT_HOLD_PROOF_EVIDENCE_PATH must stay inside the repository");
  }
  return resolved;
}

function stripeMode(env, secretKey) {
  if (secretKey.startsWith("sk_live_")) return "live";
  if (secretKey.startsWith("sk_test_") && env.STRIPE_PAYOUT_HOLD_PROOF_ALLOW_TEST_MODE === "true") {
    return "test-dry-run";
  }
  throw new Error("STRIPE_SECRET_KEY must be a live key for launch evidence");
}

export function parseConfig(env = process.env) {
  if (env.STRIPE_PAYOUT_HOLD_PROOF_CONFIRM !== CONFIRMATION_VALUE) {
    throw new Error(`STRIPE_PAYOUT_HOLD_PROOF_CONFIRM=${CONFIRMATION_VALUE} is required`);
  }
  const secretKey = required(env, "STRIPE_SECRET_KEY");
  return {
    evidencePath: evidencePath(env),
    mode: stripeMode(env, secretKey),
    secretKey,
  };
}

function accountDigest(accountId) {
  return createHash("sha256").update(`grainline-payout-hold:${accountId}`, "utf8").digest("hex");
}

function isApplicationLiableExpressAccount(account) {
  return account?.controller?.stripe_dashboard?.type === "express"
    && account?.controller?.fees?.payer === "application"
    && account?.controller?.losses?.payments === "application";
}

async function listAllAccounts(stripe) {
  const request = stripe.accounts.list({ limit: 100 });
  if (typeof request.autoPagingToArray === "function") {
    const rows = await request.autoPagingToArray({ limit: MAX_ACCOUNTS + 1 });
    if (rows.length > MAX_ACCOUNTS) {
      throw new Error(`Stripe account inventory exceeds the ${MAX_ACCOUNTS}-account proof bound`);
    }
    return rows;
  }
  const rows = [];
  for await (const account of request) {
    rows.push(account);
    if (rows.length > MAX_ACCOUNTS) {
      throw new Error(`Stripe account inventory exceeds the ${MAX_ACCOUNTS}-account proof bound`);
    }
  }
  return rows;
}

function manualSchedule(settings) {
  return settings?.payments?.payouts?.schedule?.interval === "manual";
}

export async function inspectPayoutHolds({ stripe }) {
  const accounts = (await listAllAccounts(stripe)).filter(isApplicationLiableExpressAccount);
  const results = [];
  for (const account of accounts) {
    const settings = await stripe.balanceSettings.retrieve({}, { stripeAccount: account.id });
    results.push({
      accountDigest: accountDigest(account.id),
      interval: settings?.payments?.payouts?.schedule?.interval ?? null,
      manual: manualSchedule(settings),
    });
  }
  const nonManual = results.filter((row) => !row.manual);
  return {
    accountCount: results.length,
    manualAccountCount: results.length - nonManual.length,
    nonManualAccountCount: nonManual.length,
    nonManualAccounts: nonManual,
  };
}

function gitHead() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT_DIR, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

export function buildEvidence({ config, inspection, error, startedAt, completedAt }) {
  const issues = [];
  if (error) issues.push(safeError(error));
  if (inspection?.nonManualAccountCount > 0) {
    issues.push(`${inspection.nonManualAccountCount} application-liable Express account(s) are not manual`);
  }
  return {
    status: issues.length === 0 ? "passed" : "failed",
    generatedAt: completedAt,
    startedAt,
    completedAt,
    commitSha: process.env.STRIPE_PAYOUT_HOLD_PROOF_COMMIT_SHA || process.env.GITHUB_SHA || gitHead(),
    ciRunId: process.env.STRIPE_PAYOUT_HOLD_PROOF_CI_RUN_ID || process.env.GITHUB_RUN_ID || null,
    mode: config?.mode ?? null,
    readOnly: true,
    checks: {
      applicationLiableExpressAccounts: inspection ?? null,
      sellerInitiatedPayoutControls: {
        status: "manual-evidence-required",
        reason: "Stripe does not expose this platform Dashboard control through the inspected account balance settings API.",
      },
    },
    issues,
  };
}

function writeEvidence(targetPath, payload) {
  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  chmodSync(targetPath, 0o600);
}

export async function main(env = process.env, deps = {}) {
  const startedAt = new Date().toISOString();
  let config;
  let inspection;
  let error;
  try {
    config = parseConfig(env);
    const stripe = deps.stripe ?? new Stripe(config.secretKey, { apiVersion: STRIPE_API_VERSION });
    inspection = await inspectPayoutHolds({ stripe });
  } catch (caught) {
    error = caught;
  }
  const completedAt = new Date().toISOString();
  const payload = buildEvidence({ config, inspection, error, startedAt, completedAt });
  if (config?.evidencePath) writeEvidence(config.evidencePath, payload);
  if (payload.status !== "passed") throw new Error(payload.issues.join("; ") || "Stripe payout-hold proof failed");
  return payload;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main()
    .then((payload) => {
      console.log(JSON.stringify({
        status: payload.status,
        mode: payload.mode,
        accountCount: payload.checks.applicationLiableExpressAccounts.accountCount,
        manualAccountCount: payload.checks.applicationLiableExpressAccounts.manualAccountCount,
        sellerInitiatedPayoutControls: payload.checks.sellerInitiatedPayoutControls.status,
      }));
    })
    .catch((error) => {
      console.error(safeError(error));
      process.exitCode = 1;
    });
}
