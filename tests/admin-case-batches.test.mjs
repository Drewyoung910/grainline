import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function runBatch(sizes, { email, notify } = {}) {
  const sent = [];
  let saved;
  const route = loadWithStubs("src/app/api/cron/case-auto-close/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (_, schedule, run) => {
      assert.equal(schedule.value, "10 8 * * *");
      return run();
    } },
    "@/lib/cronRun": {
      beginCronRun: job => ({ acquired: true, job }),
      completeCronRun: (run, counts) => { saved = { ...run, counts }; },
      failCronRun: (_, error) => { throw error; },
    },
    "@/lib/caseCronTransitionAuthority": { runCaseCronTransitionBatch: async ({ family, limit }) => {
      assert.equal(limit, 100);
      const n = Math.min(sizes[family], limit);
      sizes[family] -= n;
      return Array.from({ length: n }, (_, i) => ({
        caseId: family + i, auditLogId: "private", sellerUserId: "seller", buyerUserId: "buyer",
      }));
    } },
    "@/lib/concurrency": loadWithStubs("src/lib/concurrency.ts"),
    "@/lib/caseEmail": { sendCaseUpdateEmail: async options => { sent.push(options); return email ? email(options) : { id: "queued" }; } },
    "@/lib/notifications": { createNotification: notify ?? (async () => ({ id: "created" })) },
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { CASE_SYSTEM_ACTION: "case_system_action" } },
  });
  const response = await route.GET({});
  assert.equal(response.status, 200);
  assert.equal(saved.job, "case-auto-close");
  assert.deepEqual(await response.json(), saved.counts);
  assert.equal(sent.length, 2 * (saved.counts.stalePendingClosed + saved.counts.abandonedEscalated +
    saved.counts.staleDiscussionEscalated));
  return saved.counts;
}

const db = new PGlite();
after(() => db.close());
await db.exec(`
  CREATE TABLE "CronRun" (id text PRIMARY KEY, "jobName" text, bucket text, status text,
    result jsonb, "startedAt" timestamp, "completedAt" timestamp);
`);
let projected;
const scheduled = loadWithStubs("src/lib/adminScheduledRuns.ts", {
  "@/lib/db": { prisma: { async $queryRaw(strings, ...values) {
    const sql = strings.reduce((text, part, i) => text + "$" + i + part);
    projected = (await db.query(sql, values)).rows;
    return projected;
  } } },
});
const readCaseBatches = async () => (await scheduled.readScheduledReports()).caseBatches;
const day = 86_400_000;
const latest = Date.UTC(2027, 0, 2);
const boundary = latest + (9 * 60 + 1) * 60000;
const zero = { stalePendingClosed: 0, abandonedEscalated: 0, staleDiscussionEscalated: 0 };

async function add(daysAgo, result, status = "COMPLETED", hour = 8, elapsed = 1000, job = "case-auto-close") {
  const at = new Date(latest - day * daysAgo + (hour * 60 + 10) * 60000);
  const bucket = at.toISOString().slice(0, 13);
  await db.query('INSERT INTO "CronRun" VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [job + ":" + bucket, job, bucket, status, JSON.stringify(result), at.toISOString(),
      elapsed === null ? null : new Date(at.getTime() + elapsed).toISOString()]);
}

test("daily case summary excludes both kinds of escalation from closed", async () => {
  const summary = await runBatch({ PENDING_CLOSE_EXPIRED: 1, OPEN_RESPONSE_DUE: 2, STALE_DISCUSSION: 3 });
  assert.equal(summary.closed, 1);
  assert.equal(summary.abandonedEscalated, 2);
  assert.equal(summary.staleDiscussionEscalated, 3);
  const onlyReview = await runBatch({ PENDING_CLOSE_EXPIRED: 0, OPEN_RESPONSE_DUE: 101, STALE_DISCUSSION: 2 });
  assert.equal(onlyReview.closed, 0);
  assert.equal(onlyReview.abandonedEscalated, 101);
});

test("scheduled UTC week reads only disjoint outcomes, including historical summaries", async t => {
  const schedule = JSON.parse(readFileSync("vercel.json", "utf8")).crons;
  assert.equal(schedule.find(r => r.path === "/api/cron/case-auto-close").schedule, "10 8 * * *");
  t.mock.timers.enable({ apis: ["Date"], now: boundary - 1 });
  const actual = await runBatch({ PENDING_CLOSE_EXPIRED: 1, OPEN_RESPONSE_DUE: 2, STALE_DISCUSSION: 3 });
  await add(0, actual);
  await add(1, { ...actual, partialIssueCount: 2, closed: 6, error: "private", buyerId: 123456789 });
  await add(2, { ...actual, error: "private" }, "FAILED");
  await add(3, actual, "RUNNING", 8, null);
  await add(4, actual, "COMPLETED", 10);
  await add(5, actual, "COMPLETED", 8, 500, "other");
  await add(6, { ...zero, abandonedEscalated: 500, staleDiscussionEscalated: 500 });
  await add(7, { ...zero, stalePendingClosed: 50 });
  assert.equal((await readCaseBatches()).totals.resolved, 51);
  t.mock.timers.setTime(boundary);
  assert.deepEqual(await readCaseBatches(), {
    start: latest - 6 * day, latest, latestFailedRun: latest - 2 * day + 490 * 60000, completed: 3, freshness: { latest: "reported", trailingGaps: 0 }, failed: 1, unfinished: 1, unusable: 0, missing: 2, limited: 1,
    noticeRuns: 2, noticeIssues: 2,
    totals: { resolved: 2, responseDue: 504, inactive: 506 },
  });
  assert.doesNotMatch(JSON.stringify(projected), /closed|error|private|buyerId|123456789|case-auto-close/);
  assert.ok(projected.filter(row => row.state !== "COMPLETED").every(row => row.counts === null));
});

test("no runs, a completed idle run and unreliable results are distinct", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: boundary });
  await db.exec('TRUNCATE "CronRun"');
  assert.equal((await readCaseBatches()).totals, null);
  await add(0, zero);
  assert.deepEqual((await readCaseBatches()).totals, { resolved: 0, responseDue: 0, inactive: 0 });
  for (const bad of [null, [], { closed: 3 }, { ...zero, abandonedEscalated: "1" },
    { ...zero, staleDiscussionEscalated: -1 }, { ...zero, abandonedEscalated: 501 },
    { ...zero, stalePendingClosed: 1.5 }]) {
    await db.exec('TRUNCATE "CronRun"');
    await add(1, bad);
    await add(0, { ...zero, abandonedEscalated: 500 });
    const partial = await readCaseBatches();
    assert.equal(partial.completed, 1);
    assert.equal(partial.limited, 1);
    assert.deepEqual(partial.totals, { resolved: 0, responseDue: 500, inactive: 0 });
    assert.equal(partial.unusable, 1);
  }
  for (const [state, elapsed] of [["COMPLETED", -1], ["COMPLETED", null], ["COMPLETED", day],
    ["RUNNING", 500], ["UNKNOWN", 500]]) {
    await db.exec('TRUNCATE "CronRun"');
    await add(0, zero, state, 8, elapsed);
    const invalid = await readCaseBatches();
    assert.equal(invalid.unusable, 1);
    assert.equal(invalid.totals, null);
  }
  await db.exec('BEGIN; DROP TABLE "CronRun"');
  try {
    assert.equal(await readCaseBatches(), null);
  } finally {
    await db.exec("ROLLBACK");
  }
});

test("case notice failures count once per transition without changing delivered work or case totals", async () => {
  const notifications = [];
  const result = await runBatch({ PENDING_CLOSE_EXPIRED: 1, OPEN_RESPONSE_DUE: 1, STALE_DISCUSSION: 1 }, {
    email: async ({ caseId }) => caseId.startsWith("PENDING") ? undefined : null,
    notify: async ({ dedupScope }) => {
      notifications.push(dedupScope);
      if (dedupScope.startsWith("OPEN")) throw new Error("offline");
      return dedupScope.startsWith("PENDING") ? undefined : null;
    },
  });
  assert.equal(notifications.length, 6);
  assert.equal(result.partialIssueCount, 2);
  assert.equal(result.closed, 1);
  assert.equal(result.abandonedEscalated, 1);
  assert.equal(result.staleDiscussionEscalated, 1);
  const { cronRunPartialIssueSummary } = await import("../src/lib/cronRunPartialIssues.ts");
  assert.equal(cronRunPartialIssueSummary(result, "case-auto-close").count, 2);
});

test("unmeasured and impossible notice counts preserve transition history without reporting zero errors", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: boundary });
  await db.exec('TRUNCATE "CronRun"');
  for (const [day, partialIssueCount] of [undefined, 2, -1, 0.1, "0"].entries()) {
    await add(day, { ...zero, abandonedEscalated: 1, partialIssueCount });
  }
  const report = await readCaseBatches();
  assert.equal(report.totals.responseDue, 5);
  assert.equal(report.noticeIssues, null);
  assert.equal(report.noticeRuns, 0);
  await add(5, { ...zero, partialIssueCount: 0 });
  assert.equal((await readCaseBatches()).noticeIssues, 0);
  await add(6, { stalePendingClosed: 400, abandonedEscalated: 400, staleDiscussionEscalated: 400, partialIssueCount: 1200 });
  assert.equal((await readCaseBatches()).noticeIssues, 1200);
  assert.equal((await readCaseBatches()).limited, 0);
});
