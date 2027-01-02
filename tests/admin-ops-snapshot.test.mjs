import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const db = new PGlite();
after(() => db.close());
await db.exec(`
  CREATE TABLE "CronRun" ("jobName" text, status text, result jsonb, "startedAt" timestamp, "completedAt" timestamp)
`);
const start = Date.UTC(2026, 11, 12, 23, 20);
const minute = 60000;
const rows = [];
const { readOpsSnapshot } = loadWithStubs("src/lib/adminOpsSnapshot.ts", {
  "@/lib/packageStage.mjs": { packageStage: { PACKAGE_FULFILLMENT: true } },
  "@/lib/db": { prisma: { async $queryRaw(strings, ...values) {
    const sql = strings.reduce((text, part, i) => text + "$" + i + part);
    const response = await db.query(sql, values);
    rows.push(response.rows);
    return response.rows;
  } } },
});
async function add(result, { job = "ops-health", status = "COMPLETED", at = start,
  end = status === "RUNNING" ? null : at + 500 } = {}) {
  await db.query('INSERT INTO "CronRun" VALUES ($1, $2, $3, $4, $5)',
    [job, status, JSON.stringify(result), new Date(at).toISOString(), end === null ? null : new Date(end).toISOString()]);
}

// Execute the producer with synthetic dependencies. A completed check can return HTTP 503.
async function produce(problem, emailCheck, diagnostics) {
  const runs = Array.from({ length: 60 }, (_, i) => ({
    id: String(i), startedAt: new Date(start),
    ...i % 2 === 0
      ? { jobName: "notification-prune", result: { staleRefundLocksReleaseFailed: true } }
      : { jobName: "label-clawback-retry", result: { failed: 1, manualReview: 1 } },
  }));
  const lease = { issueCount: 0, failedCount: 0, releasedCount: 0, staleCount: 0 };
  let saved;
  const route = loadWithStubs("src/app/api/cron/ops-health/route.ts", {
    "next/server": { NextResponse: Response },
    "@sentry/nextjs": { captureMessage: (_, options) => diagnostics?.warnings.push(options) },
    "@/lib/httpStatus": { HTTP_STATUS: { OK: 200, SERVICE_UNAVAILABLE: 503, INTERNAL_SERVER_ERROR: 500 } },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (_, config, run) => {
      assert.deepEqual(config, { value: "20 * * * *", maxRuntimeMinutes: 1 });
      return run();
    } },
    "@/lib/cronRun": {
      beginCronRun: () => ({ acquired: true }),
      completeCronRun: (_, result) => { saved = result; },
      failCronRun: (_, error) => { throw error; },
    },
    "@/lib/db": { prisma: { cronRun: { findMany: options => {
      if (diagnostics) return diagnostics.read(options);
      return problem ? runs.slice(0, options.take) : [];
    } } } },
    "@/lib/cronRunPartialIssues": {
      ...loadWithStubs("src/lib/cronRunPartialIssues.ts"),
      recentCronRunsWithPartialIssues: (_, __, limit) => problem ? runs.slice(0, limit) : [],
    },
    "@/lib/emailServiceAccess": { emailServiceOpsHealth: emailCheck ?? (() => ({
      staleEmailCount: 0, deadEmailCount: problem ? 2 : 0, stalledResendCount: 0,
    })) },
    "@/lib/supportRequestAccess": { overdueSupportRequestCount: () => 0 },
    "@/lib/stripeWebhookMaintenance": { stripeWebhookHealthSummary: () => lease },
    "@/lib/clerkWebhookMaintenance": { clerkWebhookHealthSummary: () => lease },
    "@/lib/accountDeletionSideEffects": { ACCOUNT_DELETION_SIDE_EFFECT_STALE_PROCESSING_MS: 60000,
      ACCOUNT_DELETION_SIDE_EFFECT_STATUS: { FAILED: "FAILED", PENDING: "PENDING", PROCESSING: "PROCESSING" } },
    "@/lib/accountDeletionSideEffectDb": { getAccountDeletionSideEffectClient: () => ({
      accountDeletionSideEffect: { count: () => 0 },
    }) },
    "@/lib/orderOpsHealth": { orderOpsHealthSummary: () => ({
      issueCount: problem ? 2 : 0, ambiguousRefundCount: problem ? 1 : 0, staleRefundClaimCount: 0,
      manualReviewLabelClawbackCount: problem ? 1 : 0, overdueLabelClawbackRetryCount: 0, agingReviewNeededCount: 0,
      staleCheckoutReservationCount: 0, recentPayoutFailureCount: 0,
    }) },
    "@/lib/orderDisputeRecoveryAuthority": { orderDisputeRecoveryHealthSummary: () => ({
      manualReviewCount: 0, overdueRetryCount: 0,
    }) },
    "@/lib/savedSearchRlsCanary": { runSavedSearchRlsCanary: () => ({ status: "healthy", issueCount: 0 }) },
  });
  const response = await route.GET(new Request("https://example.test/api/cron/ops-health"));
  assert.equal(response.status, problem || emailCheck || diagnostics ? 503 : 200);
  assert.equal(saved.partialFailureCronRunCount, problem ? 50 : 0);
  assert.equal(saved.partialCronRunIssueCount, problem ? 50 : 0);
  return saved;
}

test("restricted projection matches the job and does not return raw diagnostic fields", async t => {
  t.mock.method(Date, "now", () => start + minute);
  assert.deepEqual(await readOpsSnapshot(), { state: "unavailable" });
  const clean = await produce(false);
  await add(clean);
  await add({ error: "private" }, { job: "unrelated", at: start + 1000 });
  assert.deepEqual(await readOpsSnapshot(), { state: "complete", started: start, issues: [] });
  const result = await produce(true);
  await add({ ...result, savedSearchRlsCanaryStatus: "private", error: "private", customerId: 343434 },
    { at: start + 2000 });
  const snapshot = await readOpsSnapshot();
  assert.equal(snapshot.state, "complete");
  assert.equal(snapshot.issues.length, 6);
  assert.deepEqual(snapshot.issues.flatMap(issue => issue.href ?? []), ["/admin/orders?filter=review"]);
  assert.ok(snapshot.issues.some(x => /Label purchases or costs/.test(x.label) && x.count === 1));
  assert.deepEqual(snapshot.issues.filter(x => x.capped).map(x => x.count).sort(), [25, 25, 50]);
  assert.ok(snapshot.issues.some(x => /Refunds/.test(x.label) && x.count === 1));
  assert.ok(snapshot.issues.some(x => /emails/.test(x.label) && x.count === 2 && x.emailSignal === "stopped"));
  await add({ ...clean, ok: false, resendWebhookFailureCount: 3 }, { at: start + 2500 });
  assert.deepEqual((await readOpsSnapshot()).issues, [
    { label: "Resend events needing attention", count: 3, capped: false, emailSignal: "webhook" },
  ]);
  assert.equal(rows.at(-1).length, 1);
  assert.doesNotMatch(JSON.stringify(rows), /private|343434|customerId|CanaryStatus|jobName/);
  await add({ error: "private" }, { at: start + 3000, status: "FAILED" });
  assert.equal((await readOpsSnapshot()).state, "failed");
  assert.equal(rows.at(-1)[0].counts, null);
  assert.doesNotMatch(JSON.stringify(rows.at(-1)), /private/);
});

test("UTC rollover, missed runs, active runs and overdue checks are distinct", async t => {
  await db.exec('TRUNCATE "CronRun"');
  const now = t.mock.method(Date, "now", () => start + 65 * minute - 1);
  await add(await produce(false));
  assert.equal((await readOpsSnapshot()).state, "complete");
  now.mock.mockImplementation(() => start + 65 * minute);
  assert.equal((await readOpsSnapshot()).state, "stale");
  const at = start + 65 * minute;
  await add(null, { at, status: "RUNNING" });
  assert.equal((await readOpsSnapshot()).state, "running");
  now.mock.mockImplementation(() => at + minute + 1);
  assert.equal((await readOpsSnapshot()).state, "delayed");
});

test("missing, malformed, contradictory, future and unreadable snapshots cannot look clean", async t => {
  const clean = await produce(false);
  t.mock.method(Date, "now", () => start + minute);
  for (const [result, options] of [
    [null], [[]], ["private"], [{ ok: true }], [{ ...clean, ok: false }], [{ ...clean, ok: "true" }],
    [{ ...clean, failedCronRunCount: 1 }], [{ ...clean, ok: false, failedCronRunCount: 26 }],
    [clean, { at: start + 2 * minute }], [clean, { end: start - 1 }], [clean, { end: null }],
    [clean, { status: "other" }], [clean, { end: start + 2 * minute }],
    ...["2", -1, 1.2, 2 ** 54, null].map(value => [{ ...clean, ok: false, deadEmailOutboxCount: value }]),
  ]) {
    await db.exec('TRUNCATE "CronRun"');
    await add(result, options);
    assert.deepEqual(await readOpsSnapshot(), { state: "unavailable" });
  }
  const unavailable = loadWithStubs("src/lib/adminOpsSnapshot.ts", {
    "@/lib/db": { prisma: { $queryRaw: async () => { throw new Error("private"); } } },
  });
  assert.deepEqual(await unavailable.readOpsSnapshot(), { state: "unavailable" });
});

test("old stalled runs stay visible without hiding a newly stalled job or an independent failure", async () => {
  const old = Array.from({ length: 26 }, (_, i) => ({
    id: "old-" + i, startedAt: new Date(Date.now() - (3000 + i) * minute), jobName: "slow", bucket: String(i),
  }));
  const fresh = { id: "latest", startedAt: new Date(Date.now() - 45 * minute), jobName: "stock", bucket: "new" };
  async function check(stalled, failed = false) {
    const warnings = [];
    const saved = await produce(false, undefined, { warnings, read({ where, orderBy, take }) {
      assert.equal(where.jobName.not, "ops-health");
      if (where.status === "FAILED") return failed ? [fresh] : [];
      assert.equal(where.status, "RUNNING");
      const direction = orderBy.startedAt === "desc" ? -1 : 1;
      return stalled.filter(run => run.startedAt < where.startedAt.lt
        && (!where.startedAt.gte || run.startedAt >= where.startedAt.gte))
        .sort((a, b) => direction * (a.startedAt - b.startedAt)).slice(0, take);
    } });
    assert.equal(saved.ok, false);
    assert.equal(saved.staleRunningCronRunCount, 25);
    assert.equal(warnings.length, 1);
    assert.ok(!JSON.stringify(saved).includes("old-"));
    return warnings[0];
  }
  const backlog = await check(old);
  const newer = await check([...old, fresh]);
  const failure = await check(old, true);
  assert.equal(newer.extra.staleRunningCronRuns[0].id, fresh.id);
  assert.deepEqual(backlog.fingerprint, ["cron_ops_health", "older_stalled_jobs"]);
  assert.equal(newer.fingerprint, undefined);
  assert.equal(failure.fingerprint, undefined);
  assert.equal(failure.extra.failedCronRunCount, 1);
});
