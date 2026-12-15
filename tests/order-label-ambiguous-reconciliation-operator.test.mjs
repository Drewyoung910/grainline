import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { settleLabelClawback } from "../src/lib/labelClawbackProvider.ts";
import * as operator from "../scripts/order-label-ambiguous-reconciliation-operator.mjs";
import {
  ORDER_LABEL_AMBIGUOUS_RECONCILIATION_CONFIRMATION,
  assertOrderLabelAmbiguousReconciliationGitState,
  parseOrderLabelAmbiguousReconciliationConfig,
  runOrderLabelAmbiguousReconciliation,
  sanitizeOrderLabelReconciliationError,
  scanOrderLabelProviderTransactions,
  validateOrderLabelProviderTransaction,
  writeOrderLabelAmbiguousEvidence,
} from "../scripts/order-label-ambiguous-reconciliation-operator.mjs";

const COMMIT = "a".repeat(40);
const CLAIM_ID = `order-label-claim:${randomUUID()}`;
const RATE_ID = "shippo-rate-1";
const OWNER_URL = "postgresql://neondb_owner:owner-password@ep-plain-river-aaqg8gj4.westus3.azure.neon.tech:5432/neondb?sslmode=verify-full";
const RUNTIME_URL = "postgresql://grainline_app_runtime:runtime-password@ep-plain-river-aaqg8gj4-pooler.westus3.azure.neon.tech:5432/neondb?sslmode=verify-full";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function baseEnv(directory) {
  return {
    DATABASE_URL: RUNTIME_URL,
    DIRECT_URL: OWNER_URL,
    MIGRATION_DB_ROLE: "neondb_owner",
    ORDER_LABEL_AMBIGUOUS_RECONCILIATION_CLAIM_GENERATION: "7",
    ORDER_LABEL_AMBIGUOUS_RECONCILIATION_CLAIM_ID: CLAIM_ID,
    ORDER_LABEL_AMBIGUOUS_RECONCILIATION_CONFIRM:
      ORDER_LABEL_AMBIGUOUS_RECONCILIATION_CONFIRMATION,
    ORDER_LABEL_AMBIGUOUS_RECONCILIATION_EVIDENCE_PATH: path.join(
      directory,
      `order-label-ambiguous-reconciliation-${COMMIT}-7.json`,
    ),
    ORDER_LABEL_AMBIGUOUS_RECONCILIATION_EXPECTED_COMMIT: COMMIT,
    ORDER_LABEL_AMBIGUOUS_RECONCILIATION_ORDER_ID: "order-1",
    ORDER_LABEL_AMBIGUOUS_RECONCILIATION_STAFF_USER_ID: "staff-1",
    PRODUCTION_MIGRATION_DIRECT_URL_SHA256: sha256(OWNER_URL),
    RUNTIME_DB_ROLE: "grainline_app_runtime",
    SHIPPO_API_KEY: "shippo_live_secret",
    STRIPE_SECRET_KEY: "sk_live_secret",
  };
}

function config(directory, overrides = {}) {
  return parseOrderLabelAmbiguousReconciliationConfig(
    { ...baseEnv(directory), ...overrides },
    { evidenceDirectory: directory, evidenceExists: () => false },
  );
}

function claim(startedAt = Date.now() - 2 * 60 * 60 * 1000) {
  return {
    amountCents: 475,
    claimGeneration: 7,
    claimId: CLAIM_ID,
    claimStartedAtEpochMillis: startedAt,
    currency: "usd",
    orderId: "order-1",
    rateObjectId: RATE_ID,
    sellerActorUserId: "seller-user-1",
  };
}

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
    status: 200,
  });
}

function transaction(overrides = {}) {
  return {
    label_url: "https://labels.example.test/label.pdf",
    metadata: CLAIM_ID,
    object_id: "shippo-transaction-1",
    rate: {
      amount: "4.75",
      currency: "USD",
      object_id: RATE_ID,
      provider: "UPS",
    },
    status: "SUCCESS",
    test: false,
    tracking_number: "tracking-1",
    ...overrides,
  };
}

function fakeOwnerClient(claimValue, calls) {
  return {
    async query(sql, params) {
      if (sql.includes("ambiguous_claim_read")) {
        return { rows: [{ result: { ...claimValue, outcome: "ready" } }] };
      }
      if (sql.includes("ambiguous_release")) {
        calls.push({ params, sql });
        return { rows: [{ result: { outcome: "released", orderId: "order-1" } }] };
      }
      throw new Error("unexpected owner query");
    },
  };
}

function appDependencies(recorded, events) {
  return {
    async finalizeLabelClawback(input) {
      events.push({ input, type: "clawback" });
      return input.outcome === "SUCCESS"
        ? { outcome: "finalized" }
        : { clawbackStatus: "RETRY_PENDING", outcome: "recorded_failure" };
    },
    async finalizeSellerLabelProviderResult(input) {
      events.push({ input, type: "provider" });
      return recorded;
    },
    settleLabelClawback,
  };
}

describe("Order label ambiguous reconciliation operator", () => {
  it("pins exact production identities, modes, evidence and git state", () => {
    const directory = path.join(os.tmpdir(), "order-label-evidence");
    const parsed = config(directory);
    assert.equal(parsed.shippoTestMode, false);
    assert.equal(parsed.claimGeneration, 7);
    assert.deepEqual(
      assertOrderLabelAmbiguousReconciliationGitState(
        { head: COMMIT, status: "" },
        COMMIT,
      ),
      { clean: true, head: COMMIT },
    );
    assert.throws(
      () => config(directory, { STRIPE_SECRET_KEY: "sk_test_secret" }),
      /credential modes do not match/,
    );
    assert.throws(
      () => config(directory, { DATABASE_URL: OWNER_URL }),
      /database roles or production target drifted/,
    );
    assert.throws(
      () => assertOrderLabelAmbiguousReconciliationGitState(
        { head: COMMIT, status: " M file" },
        COMMIT,
      ),
      /exact clean reviewed commit/,
    );
  });

  it("refuses to reconcile partial evidence against a conflicting rate", () => {
    for (const rate of [
      "/unrelated/" + RATE_ID, "https://unrelated.example/rates/" + RATE_ID,
      { object_id: RATE_ID, amount: "61" }, { object_id: RATE_ID, currency: "CAD" },
      { object_id: RATE_ID, test: true }, { object_id: RATE_ID, provider: "USPS" },
    ]) {
      assert.throws(() => validateOrderLabelProviderTransaction(
        transaction({ rate }), transaction().rate, claim(), false,
      ), /rate/);
    }
    assert.throws(() => validateOrderLabelProviderTransaction(
      transaction({ rate: RATE_ID }), { ...transaction().rate, test: true }, claim(), false,
    ), /rate/);
  });

  it("validates source-derived provider identity, mode, money and artifacts", () => {
    const accepted = validateOrderLabelProviderTransaction(
      transaction(),
      transaction().rate,
      claim(),
      false,
    );
    const unicode = { ...transaction().rate, provider: "🪵".repeat(100) };
    assert.equal(validateOrderLabelProviderTransaction(
      transaction({ rate: unicode }), unicode, claim(), false,
    ).carrier, unicode.provider);
    assert.throws(() => validateOrderLabelProviderTransaction(
      transaction({ status: "ERROR", rate: { ...unicode, test: true } }), null, claim(), false,
    ), /rate/);
    assert.equal(accepted.amountCents, 475);
    assert.equal(accepted.kind, "provider_success");
    assert.equal(
      validateOrderLabelProviderTransaction(
        transaction({ status: "ERROR", label_url: null, tracking_number: null }),
        null,
        claim(),
        false,
      ).kind,
      "provider_error",
    );
    for (const [overrides, pattern] of [
      [{ metadata: "wrong" }, /metadata/],
      [{ metadata: null }, /metadata/],
      [{ object_id: ".." }, /transaction id/],
      [{ tracking_number: { value: "carrier" } }, /tracking/],
      [{ tracking_number: "bad\0number" }, /tracking/],
      [{ tracking_number: "x".repeat(101) }, /tracking/],
      [{ test: true }, /mode/],
      [{ rate: { ...transaction().rate, object_id: "wrong" } }, /rate/],
      [{ status: "QUEUED" }, /terminal/],
      [{ label_url: "http://unsafe.test/label" }, /success evidence/],
    ]) {
      assert.throws(
        () => validateOrderLabelProviderTransaction(
          transaction(overrides),
          transaction(overrides).rate,
          claim(),
          false,
        ),
        pattern,
      );
    }
    assert.throws(
      () => validateOrderLabelProviderTransaction(
        transaction(),
        { ...transaction().rate, amount: "47.50" },
        claim(),
        false,
      ),
      /success evidence/,
    );
  });

  it("exhaustively paginates only the exact rate scope and rejects duplicate matches", async () => {
    const directory = path.join(os.tmpdir(), "order-label-evidence");
    const parsed = config(directory);
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      if (calls.length === 1) {
        return jsonResponse({
          count: 2,
          next: `${"https://api.goshippo.com/transactions/"}?rate=${RATE_ID}&results=100&page=2`,
          results: [transaction({ metadata: "other-claim", object_id: "tx-other" })],
        });
      }
      return jsonResponse({
        count: 2,
        next: null,
        results: [transaction()],
      });
    };
    const result = await scanOrderLabelProviderTransactions(claim(), parsed, fetchImpl);
    assert.equal(result.kind, "provider_success");
    assert.equal(calls.length, 2);

    const duplicateFetch = async () => jsonResponse({
      count: 2,
      next: null,
      results: [transaction(), transaction({ object_id: "shippo-transaction-2" })],
    });
    await assert.rejects(
      scanOrderLabelProviderTransactions(claim(), parsed, duplicateFetch),
      /multiple transactions/,
    );

    const requested = config(directory, {
      ORDER_LABEL_AMBIGUOUS_RECONCILIATION_TRANSACTION_ID: "shippo-transaction-1",
    });
    await assert.rejects(
      scanOrderLabelProviderTransactions(claim(), requested, duplicateFetch),
      /multiple transactions/,
    );
    await assert.rejects(
      scanOrderLabelProviderTransactions(
        claim(),
        requested,
        async () => jsonResponse({
          count: 1,
          next: null,
          results: [transaction({ object_id: "shippo-transaction-other" })],
        }),
      ),
      /not the unique exact-claim match/,
    );

    const escapedFetch = async () => jsonResponse({
      count: 1,
      next: "https://evil.example/transactions/?rate=shippo-rate-1&results=100&page=2",
      results: [transaction({ metadata: "other-claim" })],
    });
    await assert.rejects(
      scanOrderLabelProviderTransactions(claim(), parsed, escapedFetch),
      /escaped the exact reviewed scope/,
    );

    const truncatedFetch = async () => jsonResponse({
      count: 2,
      next: null,
      results: [transaction({ metadata: "other-claim" })],
    });
    await assert.rejects(
      scanOrderLabelProviderTransactions(claim(), parsed, truncatedFetch),
      /incomplete or overlong/,
    );

    const repeatedFetch = async () => jsonResponse({
      count: 2,
      next: null,
      results: [
        transaction({ metadata: "other-1" }),
        transaction({ metadata: "other-2" }),
      ],
    });
    await assert.rejects(
      scanOrderLabelProviderTransactions(claim(), parsed, repeatedFetch),
      /repeated a transaction identity/,
    );
  });

  it("refuses repeated page controls and contradictory same-rate purchases before releasing postage", async () => {
    const cfg = config(os.tmpdir());
    const rejection = transaction({ status: "ERROR", label_url: null, tracking_number: null });
    const calls = [];
    for (const extra of ["&page=3", "&rate=other", "&results=1"]) {
      await assert.rejects(scanOrderLabelProviderTransactions(claim(), cfg, async () => jsonResponse({
        count: 2, results: [rejection],
        next: "https://api.goshippo.com/transactions/?page=2&rate=" + RATE_ID + "&results=100" + extra,
      })), /escaped the exact reviewed scope/);
    }
    for (const metadata of [null, "another-claim"]) {
      await assert.rejects(runOrderLabelAmbiguousReconciliation(cfg, {
        appDependencies: {}, ownerClient: fakeOwnerClient(claim(), calls), stripeClient: {},
        fetchImpl: async () => jsonResponse({ count: 2, next: null, results: [
          rejection, transaction({ object_id: "other", metadata }),
        ] }),
      }), /conflicting purchase evidence/);
    }
    assert.deepEqual(calls, []);
  });

  it("refuses partial evidence, stalled pagination and more than a page of carrier identities", async () => {
    const calls = [];
    const rejection = transaction({ status: "ERROR", label_url: null, tracking_number: null });
    const next = `https://api.goshippo.com/transactions/?page=2&rate=${RATE_ID}&results=100`;
    const results = Array.from({ length: 101 }, (_, i) => i === 0 ? rejection
      : { ...rejection, object_id: "other-" + i, metadata: null });
    for (const [payload, status, pattern] of [
      [{ count: 1, results: [rejection], next: null }, 206, /HTTP 206/],
      [{ count: 101, results, next: null }, 200, /page shape/],
      [{ count: 1, results: [], next }, 200, /page shape/],
    ]) {
      await assert.rejects(runOrderLabelAmbiguousReconciliation(config(os.tmpdir()), {
        ownerClient: fakeOwnerClient(claim(), calls),
        fetchImpl: async () => Response.json(payload, { status }),
      }), pattern);
    }
    assert.deepEqual(calls, []);
  });

  it("keeps absent provider evidence fenced and releases only exact ERROR", async () => {
    const directory = path.join(os.tmpdir(), "order-label-evidence");
    const releaseCalls = [];
    const parsed = config(directory);
    const noMatchFetch = async () => jsonResponse({ count: 0, next: null, results: [] });
    const oldClaim = claim();
    const noMatch = await runOrderLabelAmbiguousReconciliation(parsed, {
      appDependencies: {},
      fetchImpl: noMatchFetch,
      ownerClient: fakeOwnerClient(oldClaim, releaseCalls),
      stripeClient: {},
    });
    assert.equal(noMatch.outcome.status, "provider-escalation-required");
    assert.equal(noMatch.outcome.productionChanged, false);
    assert.equal(noMatch.outcome.databaseOutcome, "not_released");
    assert.equal(releaseCalls.length, 0);

    const errorReleaseCalls = [];
    const exactConfig = config(directory, {
      ORDER_LABEL_AMBIGUOUS_RECONCILIATION_TRANSACTION_ID: "shippo-transaction-1",
    });
    for (const evidence of [{ label_url: null }, { tracking_number: null }, { tracking_number: 1, label_url: null }]) {
      await assert.rejects(runOrderLabelAmbiguousReconciliation(exactConfig, {
        appDependencies: {},
        fetchImpl: async () => jsonResponse({
          count: 1, next: null, results: [transaction({ status: "ERROR", ...evidence })],
        }),
        ownerClient: fakeOwnerClient(oldClaim, errorReleaseCalls),
        stripeClient: {},
      }), /conflicting purchase evidence/);
      assert.equal(errorReleaseCalls.length, 0);
    }
    const errorResult = await runOrderLabelAmbiguousReconciliation(exactConfig, {
      appDependencies: {},
      fetchImpl: async () => jsonResponse({
        count: 1,
        next: null,
        results: [transaction({ status: "ERROR", label_url: null, tracking_number: null })],
      }),
      ownerClient: fakeOwnerClient(oldClaim, errorReleaseCalls),
      stripeClient: {},
    });
    assert.equal(errorResult.outcome.status, "released-provider-error");
    assert.equal(errorReleaseCalls[0].params[4], "PROVIDER_ERROR");

    const recovered = await runOrderLabelAmbiguousReconciliation(exactConfig, {
      appDependencies: {},
      fetchImpl: async () => { throw new Error("provider must not be called"); },
      ownerClient: {
        async query() {
          return { rows: [{ result: {
            auditLogId: "order-label-ambiguous-release-1",
            claimGeneration: 7,
            claimId: CLAIM_ID,
            orderId: "order-1",
            outcome: "released",
            providerScanSha256: "b".repeat(64),
            resolution: "PROVIDER_ERROR",
          } }] };
        },
      },
      stripeClient: {},
    });
    assert.equal(recovered.outcome.status, "already-released");
    assert.equal(recovered.outcome.productionChanged, false);
  });

  it("rejects malformed stored evidence before contacting the carrier", async () => {
    for (const patch of [{ amountCents: null }, { rateObjectId: null }, { sellerActorUserId: false },
      { claimGeneration: "7" }, { claimStartedAtEpochMillis: true }]) {
      await assert.rejects(runOrderLabelAmbiguousReconciliation(config(os.tmpdir()), {
        ownerClient: fakeOwnerClient({ ...claim(), ...patch }, []), appDependencies: {}, stripeClient: {},
        fetchImpl: async () => assert.fail("invalid claim reached carrier"),
      }), /claim evidence is invalid/);
    }
  });

  it("records one exact success and converges or defers its Stripe clawback", async () => {
    const directory = path.join(os.tmpdir(), "order-label-evidence");
    const parsed = config(directory, {
      ORDER_LABEL_AMBIGUOUS_RECONCILIATION_TRANSACTION_ID: "shippo-transaction-1",
    });
    const baseRecorded = {
      amountCents: 475,
      auditLogId: "audit-1",
      buyerEmail: null,
      buyerName: null,
      buyerUserId: "buyer-1",
      carrier: "UPS",
      claimGeneration: 7,
      claimId: CLAIM_ID,
      clawbackGeneration: 2,
      clawbackStatus: "RETRYING",
      currency: "usd",
      estimatedDeliveryDate: null,
      fulfillmentStatus: "SHIPPED",
      labelPurchasedAt: new Date().toISOString(),
      orderId: "order-1",
      outcome: "recorded",
      rateObjectId: RATE_ID,
      stripeTransferId: "transfer-1",
      trackingNumber: "tracking-1",
      transactionId: "shippo-transaction-1",
    };
    for (const patch of [{ orderId: "another" }, { claimId: "other" }, { claimGeneration: 8 },
      { rateObjectId: "other" }, { transactionId: "other" }, { amountCents: 476 }, { currency: "cad" }]) {
      await assert.rejects(runOrderLabelAmbiguousReconciliation(parsed, {
        appDependencies: { ...appDependencies({ ...baseRecorded, ...patch }, []),
          settleLabelClawback: async () => assert.fail("mismatched record reached deduction") },
        ownerClient: fakeOwnerClient(claim(), []), stripeClient: {},
        fetchImpl: async () => jsonResponse({ count: 1, next: null, results: [transaction()] }),
      }), /not recorded against the ambiguous claim/);
    }
    const successEvents = [];
    const success = await runOrderLabelAmbiguousReconciliation(parsed, {
      appDependencies: appDependencies(baseRecorded, successEvents),
      fetchImpl: async () => jsonResponse({
        count: 1,
        next: null,
        results: [transaction()],
      }),
      ownerClient: fakeOwnerClient(claim(), []),
      stripeClient: {
        transfers: {
          async listReversals() { return { data: [], has_more: false }; },
          async createReversal(transfer, input, options) {
            assert.equal(options.idempotencyKey, "label-cost:order-1:shippo-transaction-1:475");
            assert.equal(input.metadata.reason, "label_cost_deduction");
            return { id: "trr_one", amount: input.amount, currency: "usd", transfer,
              metadata: input.metadata, created: Math.floor(Date.now() / 1000), source_refund: null };
          },
        },
      },
    });
    assert.equal(success.outcome.status, "recorded-and-finalized");
    assert.equal(success.outcome.clawbackStatus, "REVERSED");
    assert.equal(successEvents.filter((event) => event.type === "provider").length, 1);
    assert.equal(successEvents.at(-1).input.outcome, "SUCCESS");

    const failureEvents = [];
    const deferred = await runOrderLabelAmbiguousReconciliation(parsed, {
      appDependencies: appDependencies(baseRecorded, failureEvents),
      fetchImpl: async () => jsonResponse({
        count: 1,
        next: null,
        results: [transaction()],
      }),
      ownerClient: fakeOwnerClient(claim(), []),
      stripeClient: {
        transfers: {
          async listReversals() { return { data: [], has_more: false }; },
          async createReversal() { throw new Error("bounded Stripe failure"); },
        },
      },
    });
    assert.equal(deferred.outcome.status, "recorded-with-clawback-follow-up");
    assert.equal(deferred.outcome.clawbackStatus, "RETRY_PENDING");
    assert.equal(failureEvents.at(-1).input.outcome, "FAILED");

    const restartEvents = [];
    const restarted = await runOrderLabelAmbiguousReconciliation(
      config(directory),
      {
        appDependencies: appDependencies(
          { ...baseRecorded, clawbackStatus: "RETRY_PENDING" },
          restartEvents,
        ),
        fetchImpl: async (url) => {
          assert.match(url, /transactions\/\?rate=shippo-rate-1/);
          return jsonResponse({ count: 1, next: null, results: [transaction()] });
        },
        ownerClient: {
          async query() {
            return { rows: [{ result: {
              ...claim(),
              claimStartedAtEpochMillis: undefined,
              clawbackGeneration: 2,
              clawbackStatus: "RETRY_PENDING",
              outcome: "recorded",
              stripeTransferId: "transfer-1",
              transactionId: "shippo-transaction-1",
            } }] };
          },
        },
        stripeClient: { transfers: { async createReversal() {
          throw new Error("retry-pending rows must stay with the batch worker");
        } } },
      },
    );
    assert.equal(restarted.outcome.status, "recorded-with-clawback-follow-up");
    assert.equal(restarted.outcome.clawbackStatus, "RETRY_PENDING");
    assert.equal(restarted.outcome.productionChanged, false);
    assert.deepEqual(restartEvents, [], "recorded purchases must stay with the existing deduction worker");
  });

  it("retains the initial check and later attempts for different claims on the same commit", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "order-label-recheck-"));
    const parse = (id, file) => parseOrderLabelAmbiguousReconciliationConfig({
      ...baseEnv(dir),
      ORDER_LABEL_AMBIGUOUS_RECONCILIATION_CLAIM_ID: id,
      ORDER_LABEL_AMBIGUOUS_RECONCILIATION_EVIDENCE_PATH: file,
    }, { evidenceDirectory: dir });
    try {
      const original = config(dir).evidencePath;
      writeOrderLabelAmbiguousEvidence(original, { status: "provider-escalation-required" });
      const another = `order-label-claim:${randomUUID()}`;
      const file = (id, attempt) => original.replace(/\.json$/, "-" + sha256(id) + "-" + attempt + ".json");
      for (const id of [CLAIM_ID, another]) {
        for (const attempt of [1, 2]) {
          const next = parse(id, file(id, attempt)).evidencePath;
          writeOrderLabelAmbiguousEvidence(next, { claimIdSha256: sha256(id) });
          assert.throws(() => parse(id, next), /not fresh/);
        }
      }
      for (const wrong of [original, file(another, 3), file(CLAIM_ID, "../3"), file(CLAIM_ID, 0)]) {
        assert.throws(() => parse(CLAIM_ID, wrong), /not fresh/);
      }
      assert.equal(JSON.parse(readFileSync(original, "utf8")).status, "provider-escalation-required");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("writes only private sanitized evidence", () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "order-label-reconciliation-"));
    try {
      const evidencePath = path.join(directory, "evidence.json");
      writeOrderLabelAmbiguousEvidence(evidencePath, {
        claimIdSha256: sha256(CLAIM_ID),
        status: "provider-escalation-required",
      });
      assert.equal(lstatSync(evidencePath).mode & 0o077, 0);
      assert.doesNotMatch(readFileSync(evidencePath, "utf8"), /order-label-claim:/);
      assert.throws(
        () => writeOrderLabelAmbiguousEvidence(path.join(directory, "unsafe.json"), {
          claimId: CLAIM_ID,
        }),
        /sensitive raw identity/,
      );
      assert.equal(
        sanitizeOrderLabelReconciliationError(
          new Error(`failed ${OWNER_URL} ${CLAIM_ID} shippo_live_secret`),
        ),
        "failed [redacted-database-url] [redacted-claim-id] [redacted-provider-secret]",
      );
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});

describe("Handoff from the staff order queue to the protected label operator", () => {
  const prefix = "ORDER_LABEL_AMBIGUOUS_RECONCILIATION_";
  function inspectEnv(directory) {
    const env = baseEnv(directory);
    for (const key of ["DATABASE_URL", "RUNTIME_DB_ROLE", "SHIPPO_API_KEY", "STRIPE_SECRET_KEY",
      prefix + "CLAIM_GENERATION", prefix + "CLAIM_ID", prefix + "EVIDENCE_PATH"]) delete env[key];
    env[prefix + "CONFIRM"] = "inspect-one-order-label-claim-read-only";
    env[prefix + "ATTEMPT"] = "1";
    return env;
  }

  function reviewingClient(current, calls = []) {
    return {
      async query(sql, params) {
        calls.push({ sql, params });
        if (/^(BEGIN|SET LOCAL|ROLLBACK)/.test(sql)) return { rows: [] };
        assert.match(sql, /grainline_order_label_ambiguous_claim_read/);
        return { rows: [{ result: current() }] };
      },
    };
  }

  it("needs only the reviewed owner target and exact order, staff and clean commit inputs for inspection", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "label-inspect-"));
    try {
      const env = inspectEnv(directory);
      const parse = patch => operator.parseOrderLabelInspectionConfig({ ...env, ...patch }, { evidenceDirectory: directory });
      assert.throws(() => parseOrderLabelAmbiguousReconciliationConfig(env), /confirmation/);
      for (const [key, value] of Object.entries({
        CLAIM_ID, CLAIM_GENERATION: "7", REVIEW_SHA256: "b".repeat(64), TRANSACTION_ID: "txn",
        CONFIRM: ORDER_LABEL_AMBIGUOUS_RECONCILIATION_CONFIRMATION, EVIDENCE_PATH: "/tmp/file",
        ORDER_ID: "x".repeat(192), STAFF_USER_ID: "x".repeat(129), EXPECTED_COMMIT: "main",
      })) assert.throws(() => parse({ [prefix + key]: value }));
      for (const attempt of ["0", "01", "1/2", "1000000"]) assert.throws(() => parse({ [prefix + "ATTEMPT"]: attempt }));
      assert.throws(() => parse({ DIRECT_URL: RUNTIME_URL }), /digest/);
      assert.throws(() => parse({ MIGRATION_DB_ROLE: "wrong" }), /roles/);
      const cfg = parse({});
      const calls = [];
      const ready = { ...claim(), outcome: "ready" };
      const client = reviewingClient(() => ready, calls);
      await assert.rejects(runOrderLabelAmbiguousReconciliation(cfg, { ownerClient: client }), /identity/);
      assert.equal(calls.length, 0);
      const report = await operator.inspectOrderLabelClaim(client, cfg);
      assert.match(calls[0].sql, /^BEGIN .*READ ONLY/);
      assert.deepEqual(calls.find(c => c.params)?.params, ["staff-1", "order-1"]);
      assert.equal(calls.at(-1).sql, "ROLLBACK");
      assert.equal(report.claimGeneration, 7);
      assert.equal(report.claimIdSha256, sha256(CLAIM_ID));
      assert.equal(report.amountCents, 475);
      assert.equal(report.productionChanged, false);
      assert.match(report.reviewSha256, /^[a-f0-9]{64}$/);
      writeOrderLabelAmbiguousEvidence(cfg.evidencePath, report);
      assert.equal(lstatSync(cfg.evidencePath).mode & 0o777, 0o600);
      const contents = cfg.evidencePath + readFileSync(cfg.evidencePath, "utf8");
      for (const raw of [OWNER_URL, CLAIM_ID, "staff-1", "order-1", RATE_ID, ready.sellerActorUserId]) {
        assert.ok(!contents.includes(raw));
      }
      assert.throws(() => parse({}), /fresh/);
      assert.notEqual(parse({ [prefix + "ATTEMPT"]: "2" }).evidencePath, cfg.evidencePath);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("fails closed on stale, inaccessible, malformed or completed claims and always ends the read transaction", async () => {
    const cfg = config(os.tmpdir());
    for (const row of [null, ...[{ outcome: "conflict" }, { outcome: "released" }, { outcome: "recorded" },
      { claimId: "missing" }, { orderId: "another" }, { claimGeneration: 0 }, { claimGeneration: 1e18 },
      { currency: "USD" }].map(patch => ({ ...claim(), outcome: "ready", ...patch }))]) {
      const calls = [];
      await assert.rejects(operator.inspectOrderLabelClaim(reviewingClient(() => row, calls), cfg));
      assert.equal(calls.at(-1)?.sql, "ROLLBACK");
    }
  });

  it("pins the reviewed purchase across separate invocations and rechecks before writing", async () => {
    const directory = os.tmpdir();
    const row = { ...claim(), outcome: "ready" };
    let current = row;
    const ownerClient = reviewingClient(() => current);
    const report = await operator.inspectOrderLabelClaim(ownerClient, config(directory));
    const inputs = {
      [prefix + "CLAIM_ID"]: undefined,
      [prefix + "REVIEW_SHA256"]: report.reviewSha256,
      [prefix + "EVIDENCE_PATH"]: path.join(directory,
        `order-label-ambiguous-reconciliation-${COMMIT}-7-${report.reviewSha256}-1.json`),
    };
    for (const patch of [{ CLAIM_ID }, { REVIEW_SHA256: "bad" }, { ATTEMPT: "1" },
      { EVIDENCE_PATH: baseEnv(directory)[prefix + "EVIDENCE_PATH"] }]) {
      const [key, value] = Object.entries(patch)[0];
      assert.throws(() => config(directory, { ...inputs, [prefix + key]: value }));
    }
    const reviewed = config(directory, inputs);
    let scans = 0;
    const run = (patch = {}, results = []) => runOrderLabelAmbiguousReconciliation({ ...reviewed, ...patch }, {
      ownerClient,
      fetchImpl: async () => {
        scans++;
        if (results.length) current = null;
        return jsonResponse({ count: results.length, results, next: null });
      },
      appDependencies: { finalizeSellerLabelProviderResult: async () => assert.fail("stale write") },
    });
    for (const patch of [{ claimGeneration: 8 }, { staffUserId: "changed" }, { expectedCommit: "c".repeat(40) }]) {
      await assert.rejects(run(patch), /review/i);
    }
    for (const patch of [{ claimId: "order-label-claim:" + randomUUID() }, { amountCents: 476 },
      { currency: "cad" }, { sellerActorUserId: "changed" }, { claimStartedAtEpochMillis: Date.now() },
      { rateObjectId: "new-rate" }, { claimGeneration: 8 }]) {
      current = { ...row, ...patch };
      await assert.rejects(run(), /review/i);
    }
    assert.equal(scans, 0);
    current = row;
    const result = await run();
    assert.equal(result.outcome.status, "provider-escalation-required");
    assert.equal(result.evidence.reviewSha256, report.reviewSha256);
    await assert.rejects(run({}, [transaction()]), /not available|changed/);
    assert.equal(scans, 2);
  });
});
