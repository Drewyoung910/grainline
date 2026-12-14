import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const { recentCronRunsWithPartialIssues, cronRunPartialIssueSummary } = await import("../src/lib/cronRunPartialIssues.ts");

const db = new PGlite();
after(() => db.close());
await db.exec(`
  CREATE TABLE "CronRun" (
    "id" varchar(160) PRIMARY KEY,
    "jobName" varchar(100) NOT NULL,
    "bucket" varchar(32) NOT NULL,
    "status" varchar(32) NOT NULL,
    "result" jsonb,
    "startedAt" timestamp(3) NOT NULL
  );
`);

// A Prisma-shaped $queryRaw over PGlite: tagged-template values become $1, $2, ...
const client = {
  async $queryRaw(strings, ...values) {
    const text = strings.reduce((sql, part, i) => sql + "$" + i + part);
    return (await db.query(text, values)).rows;
  },
};

const now = Date.now();
const hoursAgo = (h) => new Date(now - h * 3600000).toISOString();
async function run(id, hours, result, status = "COMPLETED", jobName = "email-outbox") {
  await db.query(
    'INSERT INTO "CronRun" ("id","jobName","bucket","status","result","startedAt") VALUES ($1,$2,\'b\',$3,$4,$5)',
    [id, jobName, status, result === undefined ? null : JSON.stringify(result), hoursAgo(hours)],
  );
}

describe("ops-health partial-issue scan", () => {
  it("finds a partial failure from 20 hours ago behind hundreds of clean runs", async () => {
    await run("old_partial", 20, { processed: 3, failures: [{ id: "x" }] });
    for (let i = 0; i < 300; i++) await run(`clean_${i}`, i * 0.05, { processed: 1, failed: 0, failures: [] });
    await run("numeric", 5, { failed: 2 });
    await run("too_old", 30, { failures: [{ id: "y" }] });
    await run("still_running", 1, { failures: [{ id: "z" }] }, "RUNNING");
    await run("self", 1, { failures: [{ id: "z" }] }, "COMPLETED", "ops-health");
    await run("odd_shapes", 2, { errors: "not-array", failed: true, manualReview: "3" });
    await run("scalar", 2, 7);
    await run("no_result", 2, undefined);

    const rows = await recentCronRunsWithPartialIssues(client, new Date(now - 24 * 3600000), 50);
    assert.deepEqual(rows.map((row) => row.id).sort(), ["numeric", "old_partial"]);
  });
});

it("flags a completed prune with failed refund-lock cleanup, without counting incomplete batches", async () => {
  await db.exec('TRUNCATE "CronRun"');
  const prune = async () => ({ count: 0, complete: false, cutoff: new Date(now) });
  let saved;
  const route = loadWithStubs("src/app/api/cron/notification-prune/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (_job, _config, fn) => fn() },
    "@/lib/cronRun": {
      beginCronRun: () => ({ acquired: true }),
      completeCronRun: (_, result) => { saved = result; },
      failCronRun: (_, error) => { throw error; },
    },
    "@/lib/cronBatchState": { runBoundedDeletionBatches: prune },
    "@/lib/orderLegacyRefundLockAuthority": { pruneLegacyRefundLocks: async () => { throw new Error("offline"); } },
    "@/lib/emailOutboxRetention": { pruneEmailOutboxRetention: prune },
    "@/lib/webhookEventRetention": { pruneWebhookEventRetention: prune },
    "@/lib/supportRequestRetention": { pruneClosedSupportRequests: prune },
    "@/lib/newsletterRetention": { pruneExpiredUnconfirmedNewsletterRows: prune },
  });
  await route.GET(new Request("https://example.test/api/cron/notification-prune"));
  assert.equal(saved.staleRefundLocksReleaseFailed, true);
  for (const flag of [true, false, "true", 1, null]) {
    await run(`prune-${typeof flag}-${flag}`, 1, { ...saved, staleRefundLocksReleaseFailed: flag },
      "COMPLETED", "notification-prune");
  }
  await run("other-job", 1, saved, "COMPLETED", "other");
  const issues = await recentCronRunsWithPartialIssues(client, new Date(now - 2 * 3600000), 50);
  assert.deepEqual(issues.map(r => r.id), ["prune-boolean-true"]);
  assert.deepEqual(cronRunPartialIssueSummary(saved, "notification-prune"),
    { count: 1, keys: ["staleRefundLocksReleaseFailed"] });
  assert.equal(cronRunPartialIssueSummary(saved, "other").count, 0);
});

for (const job of ["label-clawback-retry", "order-dispute-recovery"]) {
  it(`${job} counts a failed item sent to manual review once`, async () => {
    const claim = async () => [{ attemptCount: 1 }];
    const settle = async () => ({
      providerFailed: true, providerError: new Error("provider unavailable"),
      finalized: { outcome: "recorded_failure", status: "MANUAL_REVIEW", clawbackStatus: "MANUAL_REVIEW" },
    });
    const worker = job === "label-clawback-retry"
      ? loadWithStubs("src/lib/labelClawbackRetry.ts", {
        "@/lib/orderLabelAuthority": { claimLabelClawbackBatch: claim },
        "@/lib/labelClawbackProvider": { settleLabelClawback: settle },
      }).processLabelClawbackRetryBatch
      : loadWithStubs("src/lib/orderDisputeRecoveryRetry.ts", {
        "@/lib/orderDisputeRecoveryAuthority": { claimOrderDisputeRecoveryBatch: claim },
        "@/lib/orderDisputeRecoveryProvider": { settleOrderDisputeRecovery: settle, disputeRecoveryErrorSummary: () => "failed" },
      }).processOrderDisputeRecoveryBatch;
    const result = await worker({ take: 1 });
    assert.equal(result.failed, 1);
    assert.equal(result.manualReview, 1);
    assert.deepEqual(cronRunPartialIssueSummary(result, job), { count: 1, keys: ["failed", "manualReview"] });
    assert.equal(cronRunPartialIssueSummary({ failed: 3, manualReview: 1 }, job).count, 3);
    assert.equal(cronRunPartialIssueSummary({ manualReview: 1 }, job).count, 1);
    assert.equal(cronRunPartialIssueSummary(result, "checkout-stock-reservations").count, 2);
  });
}

it("projects only counts from mixed historical failures before applying the run cap", async () => {
  await db.exec('TRUNCATE "CronRun"');
  const legacy = { failures: [{ requestId: "private" }], errors: [{ sellerId: "private" }, {}],
    failed: 2, manualReview: 1, ignored: "private", legacyLengths: { failures: 77 } };
  await run("legacy", 2, legacy, "COMPLETED", "label-clawback-retry");
  await run("clean", 1, { failed: 0, errors: [] });
  await run("older", 3, { failed: 4 });
  const rows = await recentCronRunsWithPartialIssues(client, new Date(now - 86400000), 1);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.id, "legacy");
  assert.deepEqual(row.result, { failed: 2, manualReview: 1 });
  assert.deepEqual(row.legacyLengths, { failures: 1, errors: 2 });
  assert.deepEqual(cronRunPartialIssueSummary(row.result, row.jobName, row.legacyLengths),
    { count: 5, keys: ["failures", "errors", "failed", "manualReview"] });
  assert.doesNotMatch(JSON.stringify(rows), /private/);
});

async function executeJob(job, dependencies) {
  let saved;
  const route = loadWithStubs("src/app/api/cron/" + job + "/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (_, __, fn) => fn() },
    "@/lib/cronRun": {
      beginCronRun: () => ({ acquired: true }),
      completeCronRun: (_, result) => { saved = result; },
      failCronRun: (_, error) => { throw error; },
    },
    ...dependencies,
  });
  const response = await route.GET(new Request("https://example.org/"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), saved);
  await db.exec('TRUNCATE "CronRun"');
  await run(job, 1, saved, "COMPLETED", job);
  const rows = await recentCronRunsWithPartialIssues(client, new Date(now - 86400000), 50);
  assert.deepEqual(rows.map(row => row.result), [{ failed: saved.failed }]);
  return saved;
}

it("counts affected expired requests once, keeps notifying other recipients and accepts intentional skips", async () => {
  const attempts = [];
  const notifications = loadWithStubs("src/lib/notifications.ts", {
    "node:crypto": { randomUUID: () => "id" },
    "@/lib/notificationPayload": { limitNotificationText: value => value },
    "@/lib/notificationServiceAccess": {
      createNotificationServiceRow: async ({ userId }) => {
        attempts.push(userId);
        if (userId.startsWith("failed")) throw new Error("offline");
        return userId === "skipped" ? null : "created";
      },
    },
  });
  const result = await executeJob("commission-expire", {
    "@/lib/notifications": notifications,
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { COMMISSION_REQUEST: "request" } },
    "@/lib/concurrency": loadWithStubs("src/lib/concurrency.ts"),
    "@/lib/sanitize": { truncateText: text => text },
    "@/lib/commissionRequestAccess": { expireCommissionRequestBatch: async () => [
      { requestId: "a", buyerUserId: "failedBuyer", sellerUserIds: ["failedSeller", "other"] },
      { requestId: "b", buyerUserId: "ok", sellerUserIds: ["failedSeller2"] },
      { requestId: "c", buyerUserId: "skipped", sellerUserIds: [] },
    ] },
  });
  assert.deepEqual(attempts.sort(), ["failedBuyer", "failedSeller", "failedSeller2", "ok", "other", "skipped"]);
  assert.deepEqual(result, { ok: true, expired: 3, checked: 3, batches: 1, hasMore: false, failed: 2 });
});

it("reports Guild calculation and cleanup failures without certifying retention or returning seller IDs", async () => {
  const result = await executeJob("guild-metrics", {
    "@/lib/metrics": {
      calculateSellerMetrics: async () => { throw new Error("private"); },
      listingViewDailyRetentionCutoff: () => new Date(now),
    },
    "@/lib/cronBatchState": {
      runCronCursorPages: ({ processPage }) => processPage([{ id: "private" }]),
      runBoundedDeletionBatches: async () => { throw new Error("offline"); },
    },
  });
  assert.equal(result.failed, 2);
  assert.equal(result.processed, 0);
  assert.equal(result.deletedViewRowsComplete, false);
  assert.equal(result.deletedProfileViewRowsComplete, false);
  assert.doesNotMatch(JSON.stringify(result), /private|errors/);
});
