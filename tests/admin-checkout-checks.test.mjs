import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as policy from "../src/lib/checkoutStockReservationRepairState.ts";
import { PGlite } from "@electric-sql/pglite";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const db = new PGlite();
after(() => db.close());
await db.exec(`
  CREATE TABLE "CronRun" (id text PRIMARY KEY, "jobName" text, bucket text, status text,
    result jsonb, "startedAt" timestamp, "completedAt" timestamp);
`);
let projected;
let reads = 0;
const scheduled = loadWithStubs("src/lib/adminScheduledRuns.ts", {
  "@/lib/db": { prisma: { async $queryRaw(strings, ...values) {
    reads++;
    const query = strings.reduce((sql, part, i) => sql + "$" + i + part);
    projected = (await db.query(query, values)).rows;
    return projected;
  } } },
});
const readCheckoutChecks = async () => (await scheduled.readScheduledReports()).checks;
const slot = 900_000;
const end = Date.UTC(2027, 0, 1, 0, 15);
const start = end - 96 * slot;
const job = "checkout-stock-reservations";
const quiet = { scanned: 0, paidWithoutOrder: 0, manualReview: 0, failed: 0, completedUnpaid: 0 };
async function add(i, result, state = "COMPLETED", name = job, elapsed = 500) {
  const at = new Date(start + i * slot);
  const bucket = at.toISOString().slice(0, 16);
  await db.query('INSERT INTO "CronRun" VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [name + ":" + bucket, name, bucket, state, JSON.stringify(result), at.toISOString(),
      elapsed === null ? null : new Date(at.getTime() + elapsed).toISOString()]);
}

test("actual scheduled job keys and results count each check once across retries and the UTC year boundary", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: end - 1 });
  const warning = { ...quiet, scanned: 50, paidWithoutOrder: 4, manualReview: 4, completedUnpaid: 2, failed: 1 };
  // Exercise the actual repair counters and the route that saves them.
  // One more paid reservation already has an order at finalization.
  const restore = loadWithStubs("src/lib/checkoutStockRestore.ts", {
    "@/lib/concurrency": await import("../src/lib/concurrency.ts"),
    "@/lib/checkoutStockReservationRepairState": policy,
    "@/lib/checkoutStockReservationAuthority": {
      claimStaleCheckoutStockReservations: async take => {
        assert.equal(take, 50);
        return ["paid", "settled", "unpaid", "error", "unverified"].map(reservationId => ({
          reservationId, stripeSessionId: "cs_test_" + reservationId, repairGeneration: 2n,
        }));
      },
      finalizeCheckoutStockReservationRepair: async ({ reservationId }) => {
        if (reservationId === "unverified") throw new Error("private database reply");
        return { result: reservationId === "settled" ? "completed" : "deferred" };
      },
    },
    "@/lib/stripe": { stripe: { checkout: { sessions: { retrieve: async id => {
      const reservationId = id.slice("cs_test_".length);
      if (reservationId === "error") throw new Error("private-session");
      return { id, mode: "payment", livemode: false, metadata: { checkoutReservationId: reservationId },
        payment_status: reservationId === "unpaid" ? "unpaid" : "paid", status: "complete" };
    } } } } },
  });
  const route = loadWithStubs("src/app/api/cron/checkout-stock-reservations/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (name, schedule, run) => {
      assert.equal(name, job);
      assert.equal(schedule.value, "*/15 * * * *");
      return run();
    } },
    "@/lib/cronRun": {
      beginCronRun: (name, key) => ({ acquired: true, name, key }),
      completeCronRun: ({ name, key }, result) => {
        assert.equal(name, job);
        assert.equal(key, "2027-01-01T00:00");
        return add(95, result);
      },
      failCronRun: (_, error) => { throw error; },
    },
    "@/lib/checkoutStockRestore": {
      ...restore,
      pruneTerminalCheckoutStockReservations: async () => ({ privateId: 456789 }),
    },
  });
  const res = await route.GET({});
  assert.equal(res.status, 200);
  const summary = await res.json();
  assert.equal(summary.paidWithoutOrder, 1);
  assert.equal(summary.completedUnpaid, 1);
  assert.equal(summary.failed, 2);
  assert.equal(summary.paidCheckFailed, 1);
  await add(0, { ...warning, failed: 0 });
  await add(1, { scanned: 1, skipped: 1, errors: ["private-session"] });
  await add(2, warning, "FAILED");
  await add(3, warning, "RUNNING", job, null);
  await add(4, quiet);
  await add(5, warning, "COMPLETED", "other-job");
  await add(96, warning);
  t.mock.timers.tick(60000);
  assert.equal((await readCheckoutChecks()).paid, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(await readCheckoutChecks(), { start, end, latestFailedRun: start + 2 * slot, completed: 3, freshness: { latest: "reported", trailingGaps: 0 }, failed: 1, unfinished: 1, missing: 90,
    unusable: 1, busy: 2, limited: 1, timedOut: 0, paid: 2, unpaid: 2, errors: 1, latestRepairError: end - slot, latestMissingPaymentDetail: null, latestPaid: end - slot,
    causes: { covered: 1, retrieveFailed: 1, expireFailed: 0, unknownState: 0, repairFailed: 1, budgetSkipped: 0 },
    paidChecks: { covered: 1, unverified: 1, latestUnverified: end - slot } });
  assert.doesNotMatch(JSON.stringify(projected), /private|456789|errors|checkout-stock|terminalPrune/);
  assert.ok(projected.filter(row => row.state !== "COMPLETED").every(row => row.counts === null));
});

test("scheduled postage retries reconcile worker output across the UTC day boundary", async t => {
  const now = Date.UTC(2027, 0, 1, 0, 0);
  t.mock.timers.enable({ apis: ["Date"], now: now - 1 });
  await db.exec('TRUNCATE "CronRun"');
  const name = "label-clawback-retry";
  const claims = ["finalized", "recorded_failure", "stale_claim", "recorded_failure"];
  const retry = loadWithStubs("src/lib/labelClawbackRetry.ts", {
    "@/lib/orderLabelAuthority": { claimLabelClawbackBatch: () => claims.length ? [claims.shift()] : [] },
    "@/lib/labelClawbackProvider": { settleLabelClawback: outcome => ({
      providerFailed: outcome === "recorded_failure",
      finalized: { outcome, clawbackStatus: claims.length === 0 ? "MANUAL_REVIEW" : "RETRY" },
    }) },
  });
  let saved;
  const route = loadWithStubs("src/app/api/cron/label-clawback-retry/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (_, schedule, run) => {
      const actual = JSON.parse(readFileSync("vercel.json", "utf8")).crons.find(x => x.path === "/api/cron/" + name);
      assert.equal(actual.schedule, "*/30 * * * *");
      assert.equal(schedule.value, actual.schedule);
      return run();
    } },
    "@/lib/labelClawbackRetry": retry,
    "@/lib/cronRun": {
      beginCronRun: (job, bucket) => ({ acquired: true, job, bucket }),
      completeCronRun: (run, counts) => { saved = { ...run, counts }; },
      failCronRun: (_, error) => { throw error; },
    },
  });
  assert.equal((await route.GET({})).status, 200);
  assert.equal(saved.job, name);
  assert.equal(saved.bucket, "2026-12-31T23:30");
  const last = (now - 1800000 - start) / slot;
  await add(last, { ...saved.counts, private: "message", orderId: 123456789 }, "COMPLETED", name);
  t.mock.timers.tick(60000);
  assert.equal(((await scheduled.readScheduledReports()).retries).missing, 48);
  t.mock.timers.tick(1);
  const bad = [{ manualReview: 3 }, { skipped: 0 }, { reversed: 0.5 }, { attempted: 3 },
    { scanned: 11, attempted: 11, reversed: 8 }, { failed: "2" }, { attempted: null }];
  for (const [i, patch] of bad.entries()) await add(last - 2 * (i + 1), { ...saved.counts, ...patch }, "COMPLETED", name);
  await add(last - 94, saved.counts, "FAILED", name);
  await add(last - 96, saved.counts, "COMPLETED", name);
  assert.deepEqual((await scheduled.readScheduledReports()).retries, {
    start: now - 86400000, end: now, latestFailedRun: now - 86400000, completed: 1, freshness: { latest: "reported", trailingGaps: 0 }, failed: 1, unfinished: 0, missing: 39, unusable: 7,
    latestOtherFailure: now - 30 * 60_000, latestReview: now - 30 * 60_000,
    latestUnconfirmed: now - 30 * 60_000,
    totals: { attempted: 4, finalized: 1, failed: 2, manualReview: 1, skipped: 1 },
  });
  assert.doesNotMatch(JSON.stringify(projected), /orderId|123456789|private|message|clawback/);
});

test("actual dispute worker summaries use :05/:35 keys and count manual review only within failures", async t => {
  const midnight = Date.UTC(2027, 0, 1);
  t.mock.timers.enable({ apis: ["Date"], now: midnight - 1 });
  await db.exec('TRUNCATE "CronRun"');
  const name = "order-dispute-recovery";
  const claims = ["finalized", "recorded_failure", "stale", "recorded_failure"];
  const retry = loadWithStubs("src/lib/orderDisputeRecoveryRetry.ts", {
    "@/lib/orderDisputeRecoveryAuthority": { claimOrderDisputeRecoveryBatch: () => claims.length ? [claims.shift()] : [] },
    "@/lib/orderDisputeRecoveryProvider": {
      disputeRecoveryErrorSummary: () => "private",
      settleOrderDisputeRecovery: outcome => ({
        providerFailed: outcome === "recorded_failure",
        finalized: { outcome, status: claims.length === 0 ? "MANUAL_REVIEW" : "RETRY" },
      }),
    },
  });
  let saved;
  const route = loadWithStubs("src/app/api/cron/order-dispute-recovery/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (_, schedule, run) => {
      const actual = JSON.parse(readFileSync("vercel.json", "utf8")).crons.find(x => x.path === "/api/cron/" + name);
      assert.equal(actual.schedule, "5,35 * * * *");
      assert.equal(schedule.value, actual.schedule);
      return run();
    } },
    "@/lib/orderDisputeRecoveryRetry": retry,
    "@/lib/cronRun": {
      beginCronRun: (job, bucket) => ({ acquired: true, job, bucket }),
      completeCronRun: (run, counts) => { saved = { ...run, counts }; },
      failCronRun: (_, error) => { throw error; },
    },
  });
  assert.equal((await route.GET({})).status, 200);
  assert.equal(saved.job, name);
  assert.equal(saved.bucket, "2026-12-31T23:35");
  const store = async (key, summary) => {
    const at = Date.parse(key + ":00Z");
    await db.query('INSERT INTO "CronRun" VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [name + ":" + key, name, key, "COMPLETED", JSON.stringify(summary), new Date(at), new Date(at + 500)]);
  };
  await store(saved.bucket, { ...saved.counts, recoveryId: 123456789, error: "private" });
  t.mock.timers.tick(60000);
  assert.equal(((await scheduled.readScheduledReports()).disputes).missing, 48);
  t.mock.timers.tick(1);
  await store("2026-12-31T00:05", { scanned: 2, finalized: 2, failed: 0, manualReview: 0, skipped: 0 });
  await store("2026-12-30T23:35", saved.counts);
  await store("2026-12-31T23:30", saved.counts);
  const bad = [{ finalized: 2 }, { manualReview: 3 }, { scanned: 11, finalized: 8 },
    { finalized: undefined, reversed: 1 }, { skipped: -1, finalized: 3 }];
  for (const [i, patch] of bad.entries()) await store("2026-12-31T1" + i + ":05", { ...saved.counts, ...patch });
  assert.deepEqual((await scheduled.readScheduledReports()).disputes, {
    start: midnight - 86400000, end: midnight, latestFailedRun: null, completed: 2, freshness: { latest: "reported", trailingGaps: 0 }, failed: 0, unfinished: 0, missing: 41, unusable: 5,
    latestOtherFailure: midnight - 25 * 60_000, latestReview: midnight - 25 * 60_000,
    latestUnconfirmed: midnight - 25 * 60_000,
    totals: { attempted: 6, finalized: 3, failed: 2, manualReview: 1, skipped: 1 },
  });
  await store("2026-12-31T23:05", { scanned: 1, finalized: 0, failed: 1, manualReview: 1, skipped: 0 });
  await db.query(`DELETE FROM "CronRun" WHERE id = $1`, [name + ":" + saved.bucket]);
  const earlier = (await scheduled.readScheduledReports()).disputes;
  await db.query('UPDATE "CronRun" SET status = $1 WHERE id = $2', ["FAILED", name + ":2026-12-31T23:05"]);
  assert.equal((await scheduled.readScheduledReports()).disputes.latestFailedRun, midnight - 55 * 60_000);
  assert.equal(earlier.latestReview, midnight - 55 * 60_000);
  assert.equal(earlier.latestUnconfirmed, null);
  assert.equal(earlier.latestOtherFailure, null);
  await store("2026-12-31T21:35", { scanned: 1, finalized: 0, failed: 1, manualReview: 0, skipped: 0 });
  await store("2026-12-31T22:05", { scanned: 1, finalized: 1, failed: 0, manualReview: 0, skipped: 0 });
  const mixed = (await scheduled.readScheduledReports()).disputes;
  assert.equal(mixed.latestOtherFailure, midnight - 145 * 60_000);
  assert.equal(mixed.latestFailedRun, midnight - 55 * 60_000);
  assert.equal(earlier.freshness.trailingGaps, 1);
  assert.doesNotMatch(JSON.stringify(projected), /private|recoveryId|123456789|dispute|reversed/);
});

test("one snapshot isolates job fields and invalid results across simultaneous windows", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1, 0, 1) });
  await db.exec('TRUNCATE "CronRun"');
  const last = (Date.UTC(2026, 11, 31, 23, 30) - start) / slot;
  await add(last, { ...quiet, scanned: 1, paidWithoutOrder: 1, manualReview: 1, reversed: 12345 });
  await add(last, { scanned: 1, attempted: 1, reversed: 1, failed: 0, manualReview: 0, skipped: 0,
    paidWithoutOrder: 54321 }, "COMPLETED", "label-clawback-retry");
  await add(last, { ...quiet, picked: 1, sent: "invalid" }, "COMPLETED", "email-outbox");
  reads = 0;
  const snapshot = await scheduled.readScheduledReports();
  assert.equal(reads, 1);
  assert.equal(snapshot.checks.paid, 1);
  assert.equal(snapshot.retries.totals.finalized, 1);
  assert.equal(snapshot.retries.latestUnconfirmed, null);
  assert.equal(snapshot.retries.latestReview, null);
  assert.equal(snapshot.batches.unusable, 1);
  assert.equal(snapshot.batches.totals, null);
  assert.equal(snapshot.caseBatches.missing, 7);
  assert.equal(snapshot.disputes.missing, 48);
  assert.equal(projected.length, 3);
  assert.doesNotMatch(JSON.stringify(projected), /12345|54321|invalid/);
});

test("Connect checks separate unavailable from disabled and only store aggregate results", async t => {
  const at = Date.UTC(2027, 0, 1, 6, 17);
  t.mock.timers.enable({ apis: ["Date"], now: at });
  await db.exec('TRUNCATE "CronRun"');
  const name = "stripe-connect-reconcile";
  const schedule = JSON.parse(readFileSync("vercel.json", "utf8")).crons.find(x => x.path === "/api/cron/" + name);
  const sellers = ["enabled", "disabled", "unsupported", "unknown", "missing", "wrong", "unlinked"].map(id => ({
    id, stripeAccountId: "acct_" + id, stripeAccountVersion: id === "unsupported" ? "old" : "v2",
  }));
  const logged = [];
  const updated = [];
  const mirror = loadWithStubs("src/lib/stripeWebhookMirror.ts", {
    "@/lib/db": { prisma: { $transaction: async run => run({}) } },
    "@/lib/sellerStripePrivateAccess": {
      sellerStripeMirrorState: id => id === "acct_unlinked" ? null : {
        id: id.slice(5), stripeAccountId: id, ownerAccountActive: true, chargesEnabled: true,
      },
      updateSellerStripeChargesEnabled: (_, id, account, enabled) => updated.push([id, account, enabled]),
    },
  });
  const worker = loadWithStubs("src/lib/stripeConnectReconcile.ts", {
    "@/lib/concurrency": loadWithStubs("src/lib/concurrency.ts"),
    "@/lib/cronBatchState": loadWithStubs("src/lib/cronBatchState.ts"),
    "@/lib/stripeConnectV2": loadWithStubs("src/lib/stripeConnectV2State.ts"),
    "@/lib/stripeWebhookMirror": mirror,
    "@/lib/sellerStripePrivateAccess": { sellerStripeReconciliationPage: () => sellers },
    "@/lib/serverErrorLogger": { logServerError: error => logged.push(error) },
    "@/lib/stripe": { stripe: { accounts: { retrieve(id) {
      if (id === "acct_unknown") throw new Error("private provider message");
      if (id === "acct_missing") return { id };
      if (id === "acct_wrong") return { id: "acct_disabled", charges_enabled: false };
      return { id, charges_enabled: id !== "acct_disabled" };
    } } } },
  });
  let saved;
  const route = loadWithStubs("src/app/api/cron/stripe-connect-reconcile/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (_, options, run) => {
      assert.equal(options.value, "17 */6 * * *");
      assert.equal(schedule.schedule, options.value);
      return run();
    } },
    "@/lib/stripeConnectReconcile": worker,
    "@/lib/cronRun": {
      beginCronRun: jobName => ({ acquired: true, jobName }),
      completeCronRun: (_, result) => { saved = result; },
      failCronRun: (_, error) => { throw error; },
    },
  });
  assert.equal((await route.GET({})).status, 200);
  assert.deepEqual(updated, [["disabled", "acct_disabled", false]]);
  assert.equal(logged.length, 4);
  const counts = { scanned: 7, refreshed: 2, changed: 1, disabled: 1, skippedUnsupported: 1, failed: 4 };
  assert.deepEqual(saved, { ...counts, ok: true, pagesFetched: 1 });
  const { cronRunPartialIssueSummary } = await import("../src/lib/cronRunPartialIssues.ts");
  assert.equal(cronRunPartialIssueSummary(saved, name).count, 4);
  const key = "2027-01-01T06";
  await db.query('INSERT INTO "CronRun" VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [name + ":" + key, name, key, "COMPLETED", JSON.stringify(saved), new Date(at), new Date(at + 500)]);
  t.mock.timers.setTime(Date.UTC(2027, 0, 1, 7, 0, 59, 999));
  assert.equal((await scheduled.readScheduledReports()).connect.missing, 1);
  t.mock.timers.tick(1);
  assert.deepEqual((await scheduled.readScheduledReports()).connect.counts, counts);
  for (const bad of [{ failed: undefined, failures: [{ sellerProfileId: "secret" }] },
    { changed: 3 }, { disabled: 3 }, { failed: 0 }, { scanned: "7" }]) {
    await db.query('UPDATE "CronRun" SET result=$1', [JSON.stringify({ ...saved, ...bad })]);
    const report = (await scheduled.readScheduledReports()).connect;
    assert.equal(report.unusable, 1);
    assert.equal(report.counts, null);
    assert.doesNotMatch(JSON.stringify(projected), /secret|failures|sellerProfileId/);
  }
});

test("invalid slot positions cannot double count a run", async () => {
  for (const slots of [[0, 0], [-1], [48], [0.5], [null]]) {
    const reader = loadWithStubs("src/lib/adminScheduledRuns.ts", {
      "@/lib/db": { prisma: { $queryRaw: async () => slots.map(slot => ({ group_index: 3, slot, state: "FAILED" })) } },
    });
    const report = await reader.readScheduledReports();
    assert.equal(report.retries, null);
    assert.equal(report.checks.missing, 96);
  }
});

test("unconfirmed checks preserve confirmed alerts and distinguish unmeasured history from zero", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: end + 60000 });
  await db.exec('TRUNCATE "CronRun"');
  const warning = { ...quiet, scanned: 3, paidWithoutOrder: 1, manualReview: 1, failed: 2, repairFailed: 2 };
  for (const [i, value] of [undefined, "1", -1, 0.5, 3].entries()) {
    await add(i, { ...warning, paidCheckFailed: value });
  }
  await add(5, { ...warning, paidCheckFailed: 1, repairFailed: 0 });
  await add(6, { ...warning, scanned: 2, paidCheckFailed: 1 });
  await add(7, { ...warning, paidCheckFailed: 1, repairFailed: 3 });
  const old = await readCheckoutChecks();
  assert.equal(old.paidChecks, null);
  assert.equal(old.latestMissingPaymentDetail, start + 7 * slot);
  assert.equal(old.paid, 8);
  assert.equal(old.errors, 8);
  await add(8, { ...warning, paidCheckFailed: 0 });
  assert.deepEqual((await readCheckoutChecks()).paidChecks, { covered: 1, unverified: 0, latestUnverified: null });
  await add(9, { ...warning, paidCheckFailed: 2 });
  await add(11, { ...warning, paidCheckFailed: 1 });
  const mixed = await readCheckoutChecks();
  assert.equal(mixed.paid, 11);
  assert.equal(mixed.errors, 11);
  assert.equal(mixed.latestMissingPaymentDetail, start + 7 * slot);
  assert.equal(mixed.latestRepairError, start + 11 * slot);
  assert.deepEqual(mixed.paidChecks, { covered: 3, unverified: 2, latestUnverified: start + 11 * slot });
});

test("count interrupted windows once without losing payment warnings or treating old data as proof", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: end + 60_000 });
  await db.exec('TRUNCATE "CronRun"');
  const warning = { ...quiet, scanned: 4, paidWithoutOrder: 1, manualReview: 1, failed: 3,
    repairFailed: 1, paidCheckFailed: 1 };
  for (const [i, budgetSkipped] of [2, 3, 4, -1, 1.5, "1", undefined, 0].entries()) {
    await add(i, { ...warning, budgetSkipped });
  }
  await add(8, { ...warning, failed: 2, budgetSkipped: 2, repairFailed: 0, paidCheckFailed: 0 });
  await add(9, { ...warning, failed: 1, budgetSkipped: 2, repairFailed: 0, paidCheckFailed: 0 });
  await add(10, { ...warning, completedUnpaid: 1, budgetSkipped: 2 });
  const report = await readCheckoutChecks();
  assert.equal(report.timedOut, 2);
  assert.equal(report.paid, 11);
  assert.equal(report.errors, 11);
  assert.equal(report.paidChecks.unverified, 9);
});

test("repair causes require a complete partition without suppressing payment alerts", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: end + 60_000 });
  await db.exec('TRUNCATE "CronRun"');
  const warning = { ...quiet, scanned: 7, paidWithoutOrder: 1, manualReview: 1, failed: 6,
    retrieveFailed: 2, expireFailed: 1, unknownState: 1, repairFailed: 1, budgetSkipped: 1, paidCheckFailed: 1 };
  const invalid = [{ expireFailed: undefined }, { unknownState: "1" }, { retrieveFailed: 1 },
    { scanned: 6 }, { retrieveFailed: -1, unknownState: 4 }, { unknownState: 1.5, expireFailed: 0.5 }];
  for (const [i, detail] of invalid.entries()) await add(i, { ...warning, ...detail });
  const old = await readCheckoutChecks();
  assert.equal(old.causes, null);
  assert.equal(old.paid, invalid.length);
  await add(12, warning);
  await add(13, { ...warning, retrieveFailed: 6, expireFailed: 0, unknownState: 0,
    repairFailed: 0, budgetSkipped: 0, paidCheckFailed: 0 });
  const report = await readCheckoutChecks();
  assert.equal(report.errors, 8);
  assert.equal(report.latestPaid, start + 13 * slot);
  assert.deepEqual(report.causes, { covered: 2, retrieveFailed: 2, expireFailed: 1,
    unknownState: 1, repairFailed: 1, budgetSkipped: 1 });
});

test("unavailable, malformed, empty and idle windows stay distinct", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: end + 60000 });
  await db.exec('TRUNCATE "CronRun"');
  assert.equal((await readCheckoutChecks()).missing, 96);
  const bad = [{ scanned: "1" }, { scanned: 51 }, { scanned: 0.5 }, { manualReview: 1 }, { failed: -1 },
    { failed: 1 }, { scanned: 1, paidWithoutOrder: 1, manualReview: 1, completedUnpaid: 1 }];
  for (const [i, row] of bad.entries()) await add(i, { ...quiet, ...row });
  await add(8, quiet, "COMPLETED", job, -1);
  await add(9, quiet, "COMPLETED", job, 100 * slot);
  await add(10, quiet);
  const report = await readCheckoutChecks();
  assert.equal(report.completed, 1);
  assert.equal(report.unusable, bad.length + 2);
  assert.equal(report.latestRepairError, null);
  assert.equal(report.latestPaid, null);
  assert.equal(report.busy, 0);
  await db.exec('DROP TABLE "CronRun"');
  assert.deepEqual(await scheduled.readScheduledReports(), {
    batches: null, caseBatches: null, checks: null, retries: null, disputes: null, connect: null,
  });
});
