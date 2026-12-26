import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const db = new PGlite();
after(() => db.close());
await db.exec(`
  CREATE TABLE "CronRun" (id text PRIMARY KEY, "jobName" text, bucket text, status text,
    result jsonb, "startedAt" timestamp, "completedAt" timestamp);
`);
let projected;
const scheduled = loadWithStubs("src/lib/adminScheduledRuns.ts", {
  "@/lib/db": { prisma: { async $queryRaw(strings, ...values) {
    const query = strings.reduce((sql, part, i) => sql + "$" + i + part);
    projected = (await db.query(query, values)).rows;
    return projected;
  } } },
});
const readEmailBatches = async () => (await scheduled.readScheduledReports()).batches;
const minute = 60000;
const start = Date.UTC(2026, 11, 12, 23, 30);
const end = start + 60 * minute;
const zero = { picked: 0, sent: 0, failed: 0, capped: 0, deferred: 0, skipped: 0, rejected: 0 };
async function add(i, result, state = "COMPLETED", job = "email-outbox", elapsed = 500) {
  const at = new Date(start + i * 5 * minute);
  const bucket = at.toISOString().slice(0, 16);
  await db.query('INSERT INTO "CronRun" VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [job + ":" + bucket, job, bucket, state, JSON.stringify(result), at.toISOString(),
      elapsed === null ? null : new Date(at.getTime() + elapsed).toISOString()]);
}

test("the real scheduled batch and UTC key round-trip without disclosing errors or mail details", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: start + 42000 });
  const jobs = ["sent", "failed", "unclaimed", "capped", "deferred", "sent"];
  const batch = loadWithStubs("src/lib/emailOutbox.ts", {
    "@/lib/concurrency": loadWithStubs("src/lib/concurrency.ts"),
    "@/lib/ratelimit": { redis: { createScript: () => ({}) } },
    "@/lib/emailOutboxAccess": { claimEmailOutboxBatch: async limit => {
      assert.equal(limit, 50);
      return jobs.map(outcome => ({ outcome, recipientEmail: "private@example.test" }));
    } },
    "@/lib/emailOutboxWorker": { processClaimedEmailOutboxJob: async claim => claim.outcome },
  });
  let saved;
  const route = loadWithStubs("src/app/api/cron/email-outbox/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (_, schedule, run) => {
      assert.equal(schedule.value, "*/5 * * * *");
      return run();
    } },
    "@/lib/emailOutbox": batch,
    "@/lib/cronRun": {
      beginCronRun: (job, bucket) => ({ acquired: true, job, bucket }),
      completeCronRun: (run, counts) => { saved = { ...run, counts }; },
      failCronRun: (_, error) => { throw error; },
    },
  });
  assert.equal((await route.GET({})).status, 200);
  assert.equal(saved.job, "email-outbox");
  assert.equal(saved.bucket, "2026-12-12T23:30");
  await add(0, { ...saved.counts, extra: "private", subject: "private", customerId: 98765432 });
  await add(-1, { ...zero, picked: 1, sent: 1 });
  await add(1, { ...saved.counts, error: "private" }, "FAILED");
  await add(2, { error: "private" }, "RUNNING", "email-outbox", null);
  await add(3, saved.counts, "COMPLETED", "other");
  await add(11, { ...zero, picked: 50, sent: 50 });
  await add(12, { ...zero, picked: 4, failed: 4 });
  t.mock.timers.setTime(end + minute - 1);
  assert.equal((await readEmailBatches()).totals.sent, 3);
  t.mock.timers.setTime(end + minute);
  assert.deepEqual(await readEmailBatches(), {
    start, end, completed: 2, freshness: { latest: "reported", trailingGaps: 0 }, failed: 1, unfinished: 1, unusable: 0, missing: 8, runsWithDeferrals: 1,
    runsWithQuotaHolds: 1, consecutiveFull: 1, batchLimit: 50,
    latestFailedRun: start + 5 * minute, latestFailedAttempt: start,
    totals: { picked: 56, sent: 52, failed: 1, skipped: 1, capped: 1, deferred: 1 },
  });
  assert.doesNotMatch(JSON.stringify(projected), /private|subject|customerId|98765432|email-outbox|error/);
  assert.ok(projected.filter(row => row.state !== "COMPLETED").every(row => row.counts === null));
  await add(4, { ...zero, picked: 10, capped: 10 });
  const held = await readEmailBatches();
  assert.equal(held.runsWithDeferrals, 1);
  assert.equal(held.runsWithQuotaHolds, 2);
  await add(5, { ...zero, picked: 10, deferred: 10 });
  assert.equal((await readEmailBatches()).runsWithDeferrals, 2);
});

test("a later idle batch cannot erase either kind of email failure", async t => {
  t.mock.method(Date, "now", () => end + minute);
  await db.exec('TRUNCATE "CronRun"');
  await add(10, { ...zero, picked: 2, failed: 1, sent: 1 });
  await add(8, { ...zero, picked: 2, sent: 2 }, "FAILED");
  await add(1, zero, "FAILED");
  await add(2, { ...zero, picked: 2, failed: 2 });
  await add(9, { ...zero, failed: 1 });
  await add(11, zero);
  const report = await readEmailBatches();
  assert.equal(report.latestFailedRun, start + 40 * minute);
  assert.equal(report.latestFailedAttempt, start + 50 * minute);
  assert.equal(report.totals.sent, 1);
  assert.equal(report.totals.failed, 3);
  assert.equal(report.unusable, 1);
  assert.equal(report.freshness.trailingGaps, 0);
});

test("only contiguous full batches through the last slot indicate current pressure", async t => {
  t.mock.method(Date, "now", () => end + minute);
  await db.exec('TRUNCATE "CronRun"');
  const full = { ...zero, picked: 50, capped: 50 };
  for (const i of [10, 7, 8]) await add(i, full);
  assert.equal((await readEmailBatches()).consecutiveFull, 0);
  await add(11, { ...zero, picked: 50, sent: 50 });
  assert.equal((await readEmailBatches()).consecutiveFull, 2);
  for (const [state, result] of [["FAILED", full], ["COMPLETED", { ...full, sent: 1 }],
    ["COMPLETED", { ...zero, picked: 49, sent: 49 }]]) {
    await add(9, result, state);
    const report = await readEmailBatches();
    assert.equal(report.consecutiveFull, 2);
    assert.equal(report.runsWithQuotaHolds, 3);
    await db.query('DELETE FROM "CronRun" WHERE bucket=$1', ["2026-12-13T00:15"]);
  }
  await add(9, full);
  assert.equal((await readEmailBatches()).consecutiveFull, 5);
});

test("only a reconciled completed result can mean zero work", async t => {
  t.mock.method(Date, "now", () => end + minute);
  await db.exec('TRUNCATE "CronRun"');
  const missing = await readEmailBatches();
  assert.deepEqual(missing.freshness, { latest: "missing", trailingGaps: 12 });
  assert.equal(missing.missing, 12);
  assert.equal(missing.totals, null);
  for (let i = 0; i < 12; i++) await add(i, zero);
  const idle = await readEmailBatches();
  assert.equal(idle.completed, 12);
  assert.equal(idle.totals.picked, 0);
  await db.query('UPDATE "CronRun" SET result=$1 WHERE bucket IN ($2, $3)',
    [JSON.stringify({ ...zero, picked: 2, deferred: 2 }), "2026-12-12T23:35", "2026-12-12T23:40"]);
  for (const result of [null, [], { ...zero, sent: "0" }, { ...zero, rejected: 1 },
    { ...zero, picked: 1 }, { ...zero, skipped: -1, capped: 1 },
    { ...zero, sent: 1.5, picked: 1.5 }, { ...zero, picked: 51, deferred: 51 },
    { ...zero, failed: null }, { ...zero, capped: undefined }]) {
    await db.query('UPDATE "CronRun" SET result=$1 WHERE bucket=$2', [JSON.stringify(result), "2026-12-12T23:30"]);
    const partial = await readEmailBatches();
    assert.deepEqual(partial.freshness, { latest: "reported", trailingGaps: 0 });
    assert.equal(partial.completed, 11);
    assert.equal(partial.unusable, 1);
    assert.equal(partial.runsWithDeferrals, 2);
    assert.deepEqual(partial.totals, { ...idle.totals, picked: 4, deferred: 4 });
  }
  await db.exec('TRUNCATE "CronRun"');
  for (const [state, elapsed] of [["COMPLETED", -1], ["COMPLETED", null],
    ["COMPLETED", 90 * minute], ["RUNNING", 1], ["UNKNOWN", 1]]) {
    await add(1, zero, state, "email-outbox", elapsed);
    const invalid = await readEmailBatches();
    assert.equal(invalid.unusable, 1);
    assert.equal(invalid.totals, null);
    await db.exec('TRUNCATE "CronRun"');
  }
  // Insert out of order to separate recency from the order of SQL results.
  await add(8, zero);
  await add(3, zero);
  await add(10, zero, "FAILED");
  assert.deepEqual((await readEmailBatches()).freshness, { latest: "missing", trailingGaps: 3 });
  for (const [state, elapsed, latest] of [["RUNNING", null, "unfinished"], ["FAILED", 1, "failed"],
    ["COMPLETED", -1, "unusable"], ["COMPLETED", 1, "reported"]]) {
    await add(11, zero, state, "email-outbox", elapsed);
    assert.deepEqual((await readEmailBatches()).freshness, { latest, trailingGaps: latest === "reported" ? 0 : 3 });
    await db.query('DELETE FROM "CronRun" WHERE bucket=$1', ["2026-12-13T00:25"]);
  }
  await db.exec('DROP TABLE "CronRun"');
  assert.equal(await readEmailBatches(), null);
});
