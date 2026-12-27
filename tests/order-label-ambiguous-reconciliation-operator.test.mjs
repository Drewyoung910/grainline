import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { settleLabelClawback } from "../src/lib/labelClawbackProvider.ts";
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

  it("recovers the same decimal cents that were quoted", () => {
    const rate = { ...transaction().rate, amount: "1.00500" };
    const result = validateOrderLabelProviderTransaction(transaction({ rate }), rate, { ...claim(), amountCents: 101 }, false);
    assert.equal(result.amountCents, 101);
  });

  it("uses the quoted half-up cents and rejects a neighboring amount or hidden sub-cent cost", () => {
    for (const amount of ["1.005", 1.005]) {
      const rate = { ...transaction().rate, amount };
      const accepted = validateOrderLabelProviderTransaction(transaction({ rate }), rate, { ...claim(), amountCents: 101 }, false);
      assert.equal(accepted.amountCents, 101);
      assert.throws(() => validateOrderLabelProviderTransaction(transaction({ rate }), rate, { ...claim(), amountCents: 100 }, false));
    }
    for (const amount of ["0.001", -0.001, null, "not-a-price", "5000.01"]) {
      const rate = { ...transaction().rate, amount };
      assert.throws(() => validateOrderLabelProviderTransaction(transaction({ rate }), rate, { ...claim(), amountCents: 0 }, false));
    }
  });

  for (const status of ["SUCCESS", "ERROR"]) {
    it("declines conflicting partial rate evidence before acting on " + status, async () => {
      const parsed = config(path.join(os.tmpdir(), "order-label-evidence"));
      for (const fields of [{ amount: "6.00" }, { currency: "CAD" }, { test: true }]) {
        const events = [];
        const tx = transaction({
          status, rate: { object_id: RATE_ID, ...fields },
          ...(status === "ERROR" ? { label_url: null, tracking_number: null } : {}),
        });
        await assert.rejects(runOrderLabelAmbiguousReconciliation(parsed, {
          ownerClient: fakeOwnerClient(claim(), events),
          appDependencies: appDependencies({ outcome: "recorded", clawbackStatus: "NOT_REQUIRED" }, events),
          fetchImpl: async (url) => url.includes("/rates/")
            ? jsonResponse(transaction().rate)
            : jsonResponse({ count: 1, next: null, results: [tx] }),
          stripeClient: {},
        }), /rate/);
        assert.deepEqual(events, []);
      }
    });
  }

  it("retains the strict provider amount syntax for supplied rates", () => {
    for (const amount of ["4.75 ", " 4.75", "4.75\n"]) {
      const rate = { ...transaction().rate, amount };
      assert.throws(() => validateOrderLabelProviderTransaction(transaction({ rate }), rate, claim(), false), /rate/);
    }
  });

  it("lets the exact carrier lookup fill omitted fields on a consistent rate", async () => {
    const parsed = config(path.join(os.tmpdir(), "order-label-evidence"));
    for (const rate of [RATE_ID, "/rates/" + RATE_ID, "https://api.goshippo.com/rates/" + RATE_ID + "/",
      { object_id: RATE_ID, provider: "UPS", currency: "usd", test: false }]) {
      const result = await scanOrderLabelProviderTransactions(claim(), parsed, async (url) => url.includes("/rates/")
        ? jsonResponse(transaction().rate)
        : jsonResponse({ count: 1, next: null, results: [transaction({ rate })] }));
      assert.equal(result.kind, "provider_success");
      assert.equal(result.amountCents, 475);
    }
  });

  it("validates source-derived provider identity, mode, money and artifacts", () => {
    const accepted = validateOrderLabelProviderTransaction(
      transaction(),
      transaction().rate,
      claim(),
      false,
    );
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
      results: [],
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

  it("never releases an ERROR carrying a label or tracking evidence", async () => {
    const parsed = config(path.join(os.tmpdir(), "order-label-evidence"), {
      ORDER_LABEL_AMBIGUOUS_RECONCILIATION_TRANSACTION_ID: "shippo-transaction-1",
    });
    for (const fields of [
      { tracking_number: "tracking-1", label_url: null },
      { tracking_number: null, label_url: "https://labels.example.test/label.pdf" },
      { tracking_number: "tracking-1", label_url: "https://labels.example.test/label.pdf" },
    ]) {
      const calls = [];
      await assert.rejects(runOrderLabelAmbiguousReconciliation(parsed, {
        appDependencies: {},
        fetchImpl: async () => jsonResponse({
          count: 1, next: null, results: [transaction({ status: "ERROR", ...fields })],
        }),
        ownerClient: fakeOwnerClient(claim(), calls),
        stripeClient: {},
      }), /conflicting purchase evidence/);
      assert.equal(calls.length, 0);
    }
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
            return { object: "transfer_reversal", id: "trr_one", amount: input.amount, currency: "usd", transfer,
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
    const sequence = [];
    const restarted = await runOrderLabelAmbiguousReconciliation(
      config(directory),
      {
        appDependencies: appDependencies(
          { ...baseRecorded, clawbackStatus: "RETRY_PENDING" },
          restartEvents,
        ),
        fetchImpl: async (url) => {
          sequence.push("scan");
          assert.match(url, /transactions\/\?rate=shippo-rate-1/);
          return jsonResponse({ count: 1, next: null, results: [transaction()] });
        },
        ownerClient: {
          async query(sql) {
            assert.match(sql, /ambiguous_claim_read/);
            sequence.push("read");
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
    assert.equal(restarted.evidence.productionChanged, false);
    assert.deepEqual(restartEvents, []);
    assert.deepEqual(sequence, ["read", "scan", "read"]);
  });

  it("rechecks a recorded retry-pending purchase after the scan and never writes on changed evidence", async () => {
    const initial = {
      ...claim(), outcome: "recorded", clawbackStatus: "RETRY_PENDING",
      clawbackGeneration: 2, stripeTransferId: "transfer-1", transactionId: "shippo-transaction-1",
    };
    const parsed = config(path.join(os.tmpdir(), "order-label-evidence"));
    for (const changed of [
      { outcome: "ready" }, { sellerActorUserId: "seller-2" }, { amountCents: 500 },
      { currency: "eur" }, { stripeTransferId: "transfer-2" }, { transactionId: "txn-2" },
      { rateObjectId: "rate-2" }, { clawbackGeneration: 3 }, { clawbackStatus: "RETRYING" },
      { clawbackStatus: "REVERSED" }, { claimGeneration: 8 }, { orderId: "order-2" },
    ]) {
      const events = [];
      await assert.rejects(runOrderLabelAmbiguousReconciliation(parsed, {
        appDependencies: appDependencies(initial, events),
        ownerClient: {
          async query(sql) {
            assert.match(sql, /ambiguous_claim_read/);
            events.push("read");
            return { rows: [{ result: events.length === 1 ? initial : { ...initial, ...changed } }] };
          },
        },
        fetchImpl: async () => {
          events.push("scan");
          return jsonResponse({ count: 1, next: null, results: [transaction()] });
        },
        stripeClient: {},
      }), /claim changed|claim evidence is invalid/);
      assert.deepEqual(events, ["read", "scan", "read"]);
    }
  });

  it("retains the existing inline recovery for an actively retrying recorded label", async () => {
    const recorded = {
      ...claim(), outcome: "recorded", clawbackStatus: "RETRYING", clawbackGeneration: 2,
      stripeTransferId: "transfer-1", transactionId: "shippo-transaction-1",
      labelPurchasedAt: new Date().toISOString(),
    };
    const events = [];
    const result = await runOrderLabelAmbiguousReconciliation(config(path.join(os.tmpdir(), "order-label-evidence")), {
      appDependencies: appDependencies(recorded, events),
      ownerClient: { query: async () => ({ rows: [{ result: recorded }] }) },
      fetchImpl: async () => jsonResponse({ count: 1, next: null, results: [transaction()] }),
      stripeClient: { transfers: { async createReversal(transfer, input, options) {
        assert.equal(options.idempotencyKey, "label-cost:order-1:shippo-transaction-1:475");
        return { object: "transfer_reversal", id: "trr_one", amount: input.amount, currency: "usd", transfer,
          metadata: input.metadata, created: Math.floor(Date.now() / 1000), source_refund: null };
      } } },
    });
    assert.equal(result.outcome.clawbackStatus, "REVERSED");
    assert.deepEqual(events.map(event => event.type), ["provider", "clawback"]);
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
          assert.equal(lstatSync(next).mode & 0o077, 0);
          assert.equal(JSON.parse(readFileSync(next, "utf8")).claimIdSha256, sha256(id));
          assert.throws(() => writeOrderLabelAmbiguousEvidence(next, { status: "duplicate" }), /not fresh/);
          assert.throws(() => parse(id, next), /not fresh/);
        }
      }
      const reserved = file(CLAIM_ID, 3);
      writeOrderLabelAmbiguousEvidence(reserved + ".next", { status: "unfinished" });
      const upper = file(CLAIM_ID, 999999);
      assert.equal(parse(CLAIM_ID, upper).evidencePath, upper);
      for (const wrong of [
        original, reserved, file(another, 4), file(CLAIM_ID, "../3"), file(CLAIM_ID, 0),
        file(CLAIM_ID, "01"), file(CLAIM_ID, 1000000), path.join(dir, "other", path.basename(upper)),
        upper.replace(COMMIT, "b".repeat(40)), upper.replace("-7-", "-8-"),
      ]) {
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
