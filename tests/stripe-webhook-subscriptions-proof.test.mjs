import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertExactSnapshotEvents,
  buildEvidencePayload,
  parseConfig,
} from "../scripts/stripe-webhook-subscriptions-proof.mjs";

const REPOSITORY_ROOT = fileURLToPath(new URL("..", import.meta.url));

function source(path) {
  return readFileSync(path, "utf8");
}

describe("Stripe webhook subscriptions proof harness", () => {
  it("is wired as an explicit confirm-gated launch evidence command", () => {
    const pkg = JSON.parse(source("package.json"));
    const script = source("scripts/stripe-webhook-subscriptions-proof.mjs");

    assert.equal(pkg.scripts["audit:stripe-webhooks"], "node scripts/stripe-webhook-subscriptions-proof.mjs");
    assert.match(script, /const CONFIRMATION_VALUE = "live-read"/);
    assert.match(script, /STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_CONFIRM=\$\{CONFIRMATION_VALUE\} is required/);
    assert.match(script, /STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_EVIDENCE_PATH/);
    assert.match(script, /STRIPE_SECRET_KEY must be a live sk_live_ key for launch evidence/);
    assert.match(script, /REQUIRED_HOST = "thegrainline\.com"/);
  });

  it("requires live confirmation, HTTPS production URL, live key, and in-repo evidence path", () => {
    assert.throws(
      () => parseConfig({ STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_EVIDENCE_PATH: "stripe-webhooks.json" }),
      /STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_CONFIRM=live-read is required/,
    );
    assert.throws(
      () =>
        parseConfig({
          STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_CONFIRM: "live-read",
          STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_EVIDENCE_PATH: "stripe-webhooks.json",
          STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_APP_URL: "http://thegrainline.com",
          STRIPE_SECRET_KEY: "sk_live_test",
        }),
      /must be HTTPS/,
    );
    assert.throws(
      () =>
        parseConfig({
          STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_CONFIRM: "live-read",
          STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_EVIDENCE_PATH: "stripe-webhooks.json",
          STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_APP_URL: "https://example.com",
          STRIPE_SECRET_KEY: "sk_live_test",
        }),
      /must target thegrainline\.com/,
    );
    assert.throws(
      () =>
        parseConfig({
          STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_CONFIRM: "live-read",
          STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_EVIDENCE_PATH: "../stripe-webhooks.json",
          STRIPE_SECRET_KEY: "sk_live_test",
        }),
      /must stay inside the repository/,
    );
    assert.throws(
      () =>
        parseConfig({
          STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_CONFIRM: "live-read",
          STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_EVIDENCE_PATH: "stripe-webhooks.json",
          STRIPE_SECRET_KEY: "sk_test_test",
        }),
      /must be a live sk_live_/,
    );

    const config = parseConfig({
      STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_CONFIRM: "live-read",
      STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_EVIDENCE_PATH: "stripe-webhooks.json",
      STRIPE_SECRET_KEY: "sk_live_test",
    });

    assert.equal(config.appUrl.origin, "https://thegrainline.com");
    assert.equal(config.mode, "live");
    assert.equal(
      config.evidencePath,
      resolve(REPOSITORY_ROOT, "stripe-webhooks.json"),
    );

    const dryRun = parseConfig({
      STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_CONFIRM: "live-read",
      STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_EVIDENCE_PATH: "stripe-webhooks.json",
      STRIPE_SECRET_KEY: "sk_test_test",
      STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_ALLOW_TEST_MODE: "1",
    });
    assert.equal(dryRun.mode, "test-dry-run");
  });

  it("checks exact platform snapshot and classic Connect payout sets", () => {
    const script = source("scripts/stripe-webhook-subscriptions-proof.mjs");

    for (const eventType of [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.expired",
      "checkout.session.async_payment_failed",
      "charge.refunded",
      "charge.dispute.created",
      "charge.dispute.updated",
      "charge.dispute.closed",
      "charge.dispute.funds_withdrawn",
      "charge.dispute.funds_reinstated",
      "payout.failed",
    ]) {
      assert.match(script, new RegExp(eventType.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }

    assert.match(script, /assertExactSnapshotEvents/);
    assert.match(script, /EXPECTED_CONNECT_PAYOUT_EVENTS = \["payout\.failed"\]/);
    assert.match(script, /assertExactConnectPayoutEvents/);
    assert.match(script, /snapshot webhook endpoint subscribes to wildcard events/);
    assert.match(script, /classic Connect payout webhook endpoint subscribes to wildcard events/);
    assert.match(script, /snapshot webhook events mismatch/);
    assert.match(script, /missing=\$\{diff\.missing\.join/);
    assert.match(script, /extra=\$\{diff\.extra\.join/);
    assert.doesNotMatch(script, /payment_intent\.\*/);
  });

  it("uses the v2 event destination API for Connect thin account notifications", () => {
    const script = source("scripts/stripe-webhook-subscriptions-proof.mjs");

    assert.match(script, /stripe\.webhookEndpoints\.list/);
    assert.match(script, /stripe\.v2\.core\.eventDestinations\.list/);
    assert.match(script, /include: \["webhook_endpoint\.url"\]/);
    assert.match(script, /destination\.event_payload !== "thin"/);
    assert.match(script, /CONNECT_V2_ACCOUNT_EVENT_PREFIX = "v2\.core\.account"/);
    assert.ok(script.includes('event.startsWith(`${CONNECT_V2_ACCOUNT_EVENT_PREFIX}.`)'));
    assert.ok(script.includes('event.startsWith(`${CONNECT_V2_ACCOUNT_EVENT_PREFIX}[`)'));
    assert.match(script, /Connect v2 event destination has non-account events/);
    assert.match(script, /Connect v2 event destination subscribes to wildcard events/);
  });

  it("records all three destination checks even when a provider check fails", () => {
    const script = source("scripts/stripe-webhook-subscriptions-proof.mjs");

    assert.match(script, /async function collectProviderCheck/);
    assert.match(script, /name: "legacy-snapshot-webhook-subscription"/);
    assert.match(script, /name: "classic-connect-payout-webhook-subscription"/);
    assert.match(script, /name: "connect-v2-thin-event-destination"/);
    assert.match(script, /checks\.push\(\{ name, status: "failed" \}\)/);
    assert.match(script, /if \(issues\.length > 0\) status = "failed"/);
  });

  it("requires both refund update events at launch, separately from charge totals", () => {
    const evidence = buildEvidencePayload({ checks: [], issues: [], status: "failed" });
    const events = evidence.expected.snapshotEvents;
    for (const type of ["refund.failed", "refund.updated", "charge.refunded"]) {
      assert.ok(events.includes(type), type);
    }
    const old = JSON.parse(source("archive/stripe-webhook-subscriptions-test-20260810-b9444e34.json"));
    const previous = old.checks[0].enabledEvents;
    assert.throws(() => assertExactSnapshotEvents({ enabled_events: previous }), /missing=refund.failed,refund.updated/);
    assert.deepEqual(assertExactSnapshotEvents({ enabled_events: [...previous, "refund.failed", "refund.updated"] }),
      [...events].sort());
    for (const type of ["refund.failed", "refund.updated"]) {
      assert.throws(() => assertExactSnapshotEvents({ enabled_events: events.filter(e => e !== type) }), /missing=refund/);
      assert.throws(() => assertExactSnapshotEvents({ enabled_events: [...events, type] }), /Invalid/);
    }
    assert.ok(!events.includes("charge.refund.updated"));
    assert.deepEqual(evidence.expected.connectPayoutEvents, ["payout.failed"]);
  });

  it("retains the exact failed compatible-production provider inventory", () => {
    const evidence = JSON.parse(source(
      "archive/stripe-webhook-subscriptions-compatible-production-20260808.json",
    ));
    const serialized = JSON.stringify(evidence);

    assert.equal(evidence.status, "failed");
    assert.equal(evidence.mode, "test-dry-run");
    assert.equal(evidence.commitSha, "423d3c1f670a2a4e84dc275eb2c6a4c20234a1f1");
    assert.deepEqual(
      evidence.checks.map(({ name, status }) => ({ name, status })),
      [
        { name: "legacy-snapshot-webhook-subscription", status: "failed" },
        { name: "connect-v2-thin-event-destination", status: "failed" },
      ],
    );
    assert.match(serialized, /missing=account\.application\.deauthorized/);
    assert.match(serialized, /extra=charge\.succeeded/);
    assert.match(serialized, /v2\.core\.account_person\.created/);
    assert.doesNotMatch(serialized, /\b(?:sk_(?:live|test)|whsec)_/);
  });

  it("retains the corrected exact three-surface test-mode provider inventory", () => {
    const evidenceSource = source(
      "archive/stripe-webhook-subscriptions-test-20260810-b9444e34.json",
    );
    const evidence = JSON.parse(evidenceSource);

    assert.equal(evidence.status, "passed");
    assert.equal(evidence.mode, "test-dry-run");
    assert.equal(evidence.commitSha, "b9444e3488db9276c0d9f895043fe1fc32c850d1");
    assert.equal(evidence.ciRunId, "31366490630");
    assert.deepEqual(
      evidence.checks.map(({ name, status }) => ({ name, status })),
      [
        { name: "legacy-snapshot-webhook-subscription", status: "passed" },
        { name: "classic-connect-payout-webhook-subscription", status: "passed" },
        { name: "connect-v2-thin-event-destination", status: "passed" },
      ],
    );
    assert.equal(evidence.checks[0].enabledEvents.length, 10);
    assert.deepEqual(evidence.checks[1].enabledEvents, ["payout.failed"]);
    assert.equal(evidence.checks[2].enabledEvents.length, 12);
    assert.equal(evidence.checks[2].eventPayload, "thin");
    assert.deepEqual(evidence.checks[2].eventsFrom, ["other_accounts"]);
    assert.deepEqual(evidence.issues, []);
    assert.doesNotMatch(evidenceSource, /\b(?:sk_(?:live|test)|rk_(?:live|test)|whsec)_/);
  });

  it("retains the successful fresh-bucket expanded ops-health result", () => {
    const evidence = JSON.parse(source(
      "archive/stripe-webhook-ops-health-compatible-production-20260809.json",
    ));

    assert.equal(evidence.status, "passed");
    assert.equal(evidence.commitSha, "423d3c1f670a2a4e84dc275eb2c6a4c20234a1f1");
    assert.equal(evidence.deploymentId, "dpl_67W8RkxzdQwbNTy3rmsEL6WK42D3");
    assert.equal(evidence.response.httpStatus, 200);
    assert.equal(evidence.response.ok, true);
    assert.equal(evidence.response.skipped, false);
    for (const key of [
      "stripeWebhookFailureCount",
      "stripeWebhookFailedLeaseCount",
      "stripeWebhookReleasedLeaseCount",
      "stripeWebhookStaleLeaseCount",
    ]) assert.equal(evidence.response[key], 0);
    assert.equal(evidence.response.savedSearchRlsCanaryStatus, "healthy");
    assert.equal(evidence.boundaries.migrationsRun, false);
    assert.equal(evidence.boundaries.rlsChanged, false);
    assert.equal(evidence.boundaries.grantsChanged, false);
    assert.equal(evidence.boundaries.providerStateChanged, false);
    assert.equal(evidence.boundaries.cleanupRun, false);
    assert.equal(evidence.boundaries.cronRunRecorded, true);
  });

  it("retains the post-Connect fresh aggregate health acceptance", () => {
    const evidence = JSON.parse(source(
      "archive/stripe-webhook-ops-health-connect-acceptance-20260810-b9444e34.json",
    ));

    assert.equal(evidence.status, "passed");
    assert.equal(evidence.commitSha, "b9444e3488db9276c0d9f895043fe1fc32c850d1");
    assert.equal(evidence.ciRunId, "31366490630");
    assert.equal(evidence.deploymentId, "dpl_CasoctMLsvfcA1Vj2JJcNUFzXQXP");
    assert.equal(evidence.response.httpStatus, 200);
    assert.equal(evidence.response.ok, true);
    assert.equal(evidence.response.skipped, false);
    assert.equal(evidence.response.savedSearchRlsCanaryStatus, "healthy");
    for (const [key, value] of Object.entries(evidence.response)) {
      if (key.endsWith("Count")) assert.equal(value, 0, key);
    }
    assert.equal(evidence.boundaries.migrationsRun, false);
    assert.equal(evidence.boundaries.deploymentRun, false);
    assert.equal(evidence.boundaries.rlsChanged, false);
    assert.equal(evidence.boundaries.grantsChanged, false);
    assert.equal(evidence.boundaries.providerStateChanged, false);
    assert.equal(evidence.boundaries.cleanupRun, false);
    assert.equal(evidence.boundaries.cronRunRecorded, true);
  });

  it("keeps signing-secret matching as separate provider/deploy evidence", () => {
    const script = source("scripts/stripe-webhook-subscriptions-proof.mjs");
    const launch = source("docs/launch-checklist.md");
    const runbook = source("docs/runbook.md");
    const backlog = source("docs/deferred-launch-backlog.md");

    assert.match(script, /Stripe does not return webhook signing secrets after creation/);
    assert.match(launch, /npm run audit:stripe-webhooks/);
    assert.match(launch, /separate signing-secret matching evidence/);
    assert.match(runbook, /does not prove\s+deployed `STRIPE_WEBHOOK_SECRET`,\s+`STRIPE_CONNECT_WEBHOOK_SECRET`\s+or\s+`STRIPE_V2_WEBHOOK_SECRET` values/);
    assert.match(backlog, /`npm run audit:stripe-webhooks`/);
  });

  it("redacts retained evidence issues", () => {
    const payload = buildEvidencePayload({
      checks: [],
      config: { appUrl: new URL("https://thegrainline.com"), mode: "live" },
      issues: [
        'STRIPE_SECRET_KEY="sk_live_secret"',
        "STRIPE_WEBHOOK_SECRET=whsec_secret",
        "STRIPE_CONNECT_WEBHOOK_SECRET=whsec_connect_secret",
        "Authorization: Bearer secret-token-value",
        "https://user:secret@api.stripe.com/v1/webhook_endpoints",
      ],
      startedAt: "2026-07-10T00:00:00.000Z",
      completedAt: "2026-07-10T00:00:01.000Z",
      status: "failed",
    });
    const serialized = JSON.stringify(payload);

    assert.match(serialized, /\[redacted-stripe-webhook-proof-env\]/);
    assert.match(serialized, /Bearer \[redacted-token\]/);
    assert.doesNotMatch(serialized, /sk_live_secret/);
    assert.doesNotMatch(serialized, /whsec_secret/);
    assert.doesNotMatch(serialized, /whsec_connect_secret/);
    assert.doesNotMatch(serialized, /secret-token-value/);
    assert.doesNotMatch(serialized, /user:secret/);
  });
});
