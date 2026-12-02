import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  buildEvidence,
  inspectPayoutHolds,
  parseConfig,
} from "../scripts/stripe-payout-hold-readiness.mjs";

function account(id, overrides = {}) {
  return {
    id,
    controller: {
      stripe_dashboard: { type: "express" },
      fees: { payer: "application" },
      losses: { payments: "application" },
    },
    ...overrides,
  };
}

function stripeFixture(accounts, intervals) {
  return {
    accounts: {
      list() {
        return {
          async autoPagingToArray() {
            return accounts;
          },
        };
      },
    },
    balanceSettings: {
      async retrieve(_params, options) {
        return {
          payments: { payouts: { schedule: { interval: intervals.get(options.stripeAccount) } } },
        };
      },
    },
  };
}

describe("Stripe payout-hold readiness proof", () => {
  it("requires an explicit read-only live configuration and repository-local artifact", () => {
    assert.throws(() => parseConfig({}), /CONFIRM=read-only/);
    assert.throws(
      () => parseConfig({
        STRIPE_PAYOUT_HOLD_PROOF_CONFIRM: "read-only",
        STRIPE_PAYOUT_HOLD_PROOF_EVIDENCE_PATH: "../outside.json",
        STRIPE_SECRET_KEY: "sk_live_fixture",
      }),
      /must stay inside the repository/,
    );
    const config = parseConfig({
      STRIPE_PAYOUT_HOLD_PROOF_CONFIRM: "read-only",
      STRIPE_PAYOUT_HOLD_PROOF_EVIDENCE_PATH: "payout-hold.json",
      STRIPE_SECRET_KEY: "sk_live_fixture",
    });
    assert.equal(config.mode, "live");
    assert.equal(path.basename(config.evidencePath), "payout-hold.json");
  });

  it("allows test inspection only through the explicit dry-run flag", () => {
    assert.throws(
      () => parseConfig({
        STRIPE_PAYOUT_HOLD_PROOF_CONFIRM: "read-only",
        STRIPE_PAYOUT_HOLD_PROOF_EVIDENCE_PATH: "payout-hold.json",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      }),
      /must be a live key/,
    );
    const config = parseConfig({
      STRIPE_PAYOUT_HOLD_PROOF_ALLOW_TEST_MODE: "true",
      STRIPE_PAYOUT_HOLD_PROOF_CONFIRM: "read-only",
      STRIPE_PAYOUT_HOLD_PROOF_EVIDENCE_PATH: "payout-hold.json",
      STRIPE_SECRET_KEY: "sk_test_fixture",
    });
    assert.equal(config.mode, "test-dry-run");
  });

  it("checks only application-liable Express accounts without writing Stripe", async () => {
    const accounts = [
      account("acct_manual"),
      account("acct_daily"),
      account("acct_standard", { controller: { stripe_dashboard: { type: "full" } } }),
    ];
    const intervals = new Map([
      ["acct_manual", "manual"],
      ["acct_daily", "daily"],
    ]);
    const inspection = await inspectPayoutHolds({ stripe: stripeFixture(accounts, intervals) });
    assert.equal(inspection.accountCount, 2);
    assert.equal(inspection.manualAccountCount, 1);
    assert.equal(inspection.nonManualAccountCount, 1);
    assert.equal(inspection.nonManualAccounts[0].interval, "daily");
    assert.match(inspection.nonManualAccounts[0].accountDigest, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(inspection), /acct_daily/);
  });

  it("fails closed instead of silently truncating a large account inventory", async () => {
    const tooMany = Array.from({ length: 1_001 }, (_, index) => account(`acct_${index}`));
    await assert.rejects(
      inspectPayoutHolds({ stripe: stripeFixture(tooMany, new Map()) }),
      /exceeds the 1000-account proof bound/,
    );
  });

  it("fails the machine result on a non-manual account and preserves the dashboard gate", () => {
    const payload = buildEvidence({
      config: { mode: "live" },
      inspection: {
        accountCount: 1,
        manualAccountCount: 0,
        nonManualAccountCount: 1,
        nonManualAccounts: [{ accountDigest: "a".repeat(64), interval: "daily", manual: false }],
      },
      error: null,
      startedAt: "2026-12-02T00:00:00.000Z",
      completedAt: "2026-12-02T00:00:01.000Z",
    });
    assert.equal(payload.status, "failed");
    assert.equal(payload.readOnly, true);
    assert.equal(payload.checks.sellerInitiatedPayoutControls.status, "manual-evidence-required");
  });

  it("records the bounded architecture and no mutation command", () => {
    const doc = fs.readFileSync("docs/launch-money-lifecycle-design-20261202.md", "utf8");
    const script = fs.readFileSync("scripts/stripe-payout-hold-readiness.mjs", "utf8");
    assert.match(doc, /Keep Grainline's existing destination-charge model/);
    assert.match(doc, /manual payout schedule/);
    assert.match(doc, /Express sellers cannot initiate manual or instant payouts/);
    assert.match(doc, /one payable per seller at a\s+time, oldest eligible first/);
    assert.match(doc, /Two had a manual payout schedule and\s+seven still had the daily default/);
    assert.doesNotMatch(script, /balanceSettings\.update|payouts\.create|transfers\.create/);
    assert.doesNotMatch(script, /POST|DELETE|PATCH/);
  });
});
