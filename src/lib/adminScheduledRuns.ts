import "server-only";
import { prisma } from "@/lib/db";

const emailFields = ["picked", "sent", "failed", "capped", "deferred", "skipped", "rejected"] as const;
const checkoutFields = ["scanned", "paidWithoutOrder", "manualReview", "completedUnpaid", "failed"] as const;
const casesFields = ["stalePendingClosed", "abandonedEscalated", "staleDiscussionEscalated"] as const;
const connectFields = ["scanned", "refreshed", "changed", "disabled", "skippedUnsupported", "failed"] as const;
const common = ["scanned", "failed", "manualReview", "skipped"] as const;
const postage = [...common, "attempted", "reversed"] as const;
const disputes = [...common, "finalized"] as const;

function minuteWindow(now: number, job: string, minutes: number, size: number, fields: readonly string[]) {
  const slot = minutes * 60_000;
  const end = Math.floor((now - 60_000) / slot) * slot;
  const start = end - size * slot;
  // The dispute worker labels each half-hour bucket :05 or :35.
  const offset = job === "order-dispute-recovery" ? 5 * 60_000 : 0;
  const ids = Array.from({ length: size }, (_, i) =>
    job + ":" + new Date(start + i * slot + offset).toISOString().slice(0, 16));
  return { job, start, end, slot, ids, fields };
}

function caseWindow(now: number) {
  // The 08:10 UTC worker claims the entire hour. Allow a minute to finish.
  const day = 86_400_000;
  const latest = Math.floor((now - (9 * 60 + 1) * 60_000) / day) * day;
  const start = latest - 6 * day;
  const ids = Array.from({ length: 7 }, (_, i) =>
    "case-auto-close:" + new Date(start + i * day).toISOString().slice(0, 10) + "T08");
  return { job: "case-auto-close", start, latest, ids, fields: [...casesFields, "partialIssueCount"] };
}

type Run = { slot: number; state: string | null; counts: Record<string, number> | null };
type Schedule = { job: string; ids: string[]; fields: readonly string[] };

// One snapshot, 212 fixed keys. The position routes each result back to its
// own report. Never select raw job results, IDs or another job's fields.
async function readRuns(windows: readonly Schedule[], now: number) {
  // A join on per-job arrays alone can scan all retained history. Supply
  // one independent primary-key restriction, then route matching rows.
  const ids = windows.flatMap(w => w.ids);
  const requests = windows.map(({ job, ids, fields }, group_index) => ({ job, ids, fields, group_index }));
  return prisma.$queryRaw<(Run & { group_index: number })[]>`
    SELECT w.group_index, array_position(w.ids, r.id::text) - 1 AS slot,
      CASE WHEN status = 'RUNNING' AND "completedAt" IS NULL THEN status
                WHEN status IN ('FAILED', 'COMPLETED') THEN status END AS state,
      CASE WHEN status = 'COMPLETED' AND "completedAt" >= "startedAt"
                AND "completedAt" <= (${new Date(now)}::timestamptz AT TIME ZONE 'UTC')
                AND jsonb_typeof(result) = 'object' THEN (
        SELECT jsonb_object_agg(key, value) FROM jsonb_each(result)
        WHERE key = ANY(w.fields) AND jsonb_typeof(value) = 'number'
      ) END AS counts
    FROM jsonb_to_recordset(${JSON.stringify(requests)}::jsonb)
      AS w(group_index integer, job text, ids text[], fields text[])
    JOIN public."CronRun" r ON r."jobName" = w.job
    WHERE r.id = ANY(${ids}::text[])
      AND r.id = r."jobName" || ':' || r.bucket
  `;
}

function scheduledCounts(
  runs: Run[], size: number, fields: readonly string[], limit: number,
  reconciles: (counts: Record<string, number>) => boolean,
) {
  const seen = new Set<number>();
  const valid: { slot: number; counts: Record<string, number> }[] = [];
  let failed = 0, unfinished = 0, unusable = 0;
  for (const { slot, state, counts } of runs) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= size || seen.has(slot)) return null;
    seen.add(slot);
    if (state === "FAILED") failed++;
    else if (state === "RUNNING") unfinished++;
    else if (state === "COMPLETED" && counts &&
        fields.every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0 && counts[key] <= limit) &&
        reconciles(counts)) valid.push({ slot, counts });
    else unusable++;
  }
  return { valid, coverage: { completed: valid.length, failed, unfinished, unusable, missing: size - runs.length } };
}

function emailReport(runs: Run[], window: ReturnType<typeof minuteWindow>) {
  const { start, end } = window;
  const result = scheduledCounts(runs, window.ids.length, emailFields, 50,
    c => c.rejected === 0 && c.picked === c.sent + c.failed + c.capped + c.deferred + c.skipped);
  if (!result) return null;
  const totals = { picked: 0, sent: 0, failed: 0, capped: 0, deferred: 0, skipped: 0 };
  let runsWithDeferrals = 0;
  for (const { counts } of result.valid) {
    // Deferrals move the retry date forward, so overdue checks can stay
    // clear. Count distinct affected runs without tracking individual jobs.
    if (counts.deferred > 0) runsWithDeferrals++;
    for (const key of emailFields) {
      if (key !== "rejected") totals[key] += counts[key];
    }
  }
  return { start, end, ...result.coverage, runsWithDeferrals,
    totals: result.coverage.completed ? totals : null };
}

function checkoutReport(runs: Run[], window: ReturnType<typeof minuteWindow>) {
  const { start, end, slot } = window;
  const result = scheduledCounts(runs, window.ids.length, checkoutFields, 50,
    c => c.paidWithoutOrder === c.manualReview && c.paidWithoutOrder + c.completedUnpaid <= c.scanned && c.failed <= c.scanned);
  if (!result) return null;
  let busy = 0, paid = 0, unpaid = 0, errors = 0, limited = 0, timedOut = 0;
  let latestPaid: number | null = null;
  let latestUnverified: number | null = null;
  let errorChecksCovered = 0, unverified = 0;
  for (const { counts, slot: index } of result.valid) {
    if (counts.scanned) busy++;
    if (counts.scanned === 50) limited++;
    // A deadline skips a claim before finalization. These claims cannot
    // overlap an observed payment, completed session or finalizer error.
    // Count positive evidence only, so older jobs can still report payments.
    if (Number.isSafeInteger(counts.budgetSkipped) && counts.budgetSkipped > 0 &&
        Number.isSafeInteger(counts.repairFailed) && counts.repairFailed >= 0 &&
        counts.budgetSkipped + counts.repairFailed <= counts.failed &&
        counts.budgetSkipped + counts.repairFailed + counts.paidWithoutOrder + counts.completedUnpaid <= counts.scanned) {
      timedOut++;
    }
    if (counts.paidWithoutOrder) {
      paid++;
      latestPaid = Math.max(latestPaid ?? start, start + index * slot);
    }
    // Older summaries do not distinguish these failures. A missing or
    // inconsistent detail must never hide a confirmed missing-order warning.
    const uncertain = counts.paidCheckFailed;
    if (counts.failed > 0 && Number.isSafeInteger(uncertain) && uncertain >= 0 &&
        Number.isSafeInteger(counts.repairFailed) && uncertain <= counts.repairFailed &&
        counts.repairFailed <= counts.failed &&
        counts.repairFailed + counts.paidWithoutOrder + counts.completedUnpaid <= counts.scanned) {
      errorChecksCovered++;
      if (uncertain) {
        unverified++;
        latestUnverified = Math.max(latestUnverified ?? start, start + index * slot);
      }
    }
    if (counts.completedUnpaid) unpaid++;
    if (counts.failed) errors++;
  }
  return { start, end, ...result.coverage,
    busy, paid, unpaid, errors, limited, timedOut, latestPaid,
    paidChecks: errorChecksCovered ? { covered: errorChecksCovered, unverified, latestUnverified } : null };
}

function casesReport(runs: Run[], window: ReturnType<typeof caseWindow>) {
  const { start, latest } = window;
  const result = scheduledCounts(runs, window.ids.length, casesFields, 500,
    () => true);
  if (!result) return null;
  let limited = 0, noticeRuns = 0, noticeIssues = 0;
  const totals = { resolved: 0, responseDue: 0, inactive: 0 };
  for (const { counts } of result.valid) {
    if (casesFields.some(key => counts[key] === 500)) limited++;
    totals.resolved += counts.stalePendingClosed;
    totals.responseDue += counts.abandonedEscalated;
    totals.inactive += counts.staleDiscussionEscalated;
    // Older runs recorded transitions but could not measure notice failures.
    const issues = counts.partialIssueCount;
    if (Number.isSafeInteger(issues) && issues >= 0 &&
        issues <= counts.stalePendingClosed + counts.abandonedEscalated + counts.staleDiscussionEscalated) {
      noticeRuns++;
      noticeIssues += issues;
    }
  }
  return { start, latest, ...result.coverage, limited, noticeRuns, noticeIssues: noticeRuns ? noticeIssues : null,
    totals: result.coverage.completed ? totals : null };
}

function recoveryReport(runs: Run[], window: ReturnType<typeof minuteWindow>) {
  const { start, end, job } = window;
  // Both workers claim at most ten items. Review is a subset of failures.
  // A skipped claim may have moved money even without local confirmation.
  const result = job === "label-clawback-retry"
    ? scheduledCounts(runs, window.ids.length, postage, 10, c =>
        c.scanned === c.attempted && c.scanned === c.reversed + c.failed + c.skipped && c.manualReview <= c.failed)
    : scheduledCounts(runs, window.ids.length, disputes, 10, c =>
        c.scanned === c.finalized + c.failed + c.skipped && c.manualReview <= c.failed);
  if (!result) return null;
  const totals = { attempted: 0, finalized: 0, failed: 0, manualReview: 0, skipped: 0 };
  for (const { counts } of result.valid) {
    totals.attempted += counts.scanned;
    totals.finalized += counts.scanned - counts.failed - counts.skipped;
    totals.failed += counts.failed;
    totals.manualReview += counts.manualReview;
    totals.skipped += counts.skipped;
  }
  return { start, end, ...result.coverage,
    totals: result.coverage.completed ? totals : null };
}

function connectWindow(now: number) {
  // Scheduled at :17 every six hours. The claim uses the entire UTC hour.
  const interval = 6 * 3600000;
  const start = Math.floor((now - 61 * 60000) / interval) * interval;
  const job = "stripe-connect-reconcile";
  return { job, start, ids: [job + ":" + new Date(start).toISOString().slice(0, 13)], fields: connectFields };
}

function connectReport(runs: Run[], start: number) {
  // Only current numeric summaries qualify. Older failure lists stay in SQL.
  const result = scheduledCounts(runs, 1, connectFields, 2147483647, c =>
    c.scanned === c.refreshed + c.skippedUnsupported + c.failed &&
    c.changed <= c.refreshed && c.disabled <= c.refreshed);
  if (!result) return null;
  return { start, ...result.coverage, counts: result.valid[0]?.counts ?? null };
}

export async function readScheduledReports() {
  const now = Date.now();
  const windows = [
    minuteWindow(now, "email-outbox", 5, 12, emailFields),
    caseWindow(now),
    minuteWindow(now, "checkout-stock-reservations", 15, 96, [...checkoutFields, "paidCheckFailed", "repairFailed", "budgetSkipped"]),
    minuteWindow(now, "label-clawback-retry", 30, 48, postage),
    minuteWindow(now, "order-dispute-recovery", 30, 48, disputes),
    connectWindow(now),
  ] as const;
  const unavailable = { batches: null, caseBatches: null, checks: null, retries: null, disputes: null, connect: null };
  try {
    const runs = await readRuns(windows, now);
    const groups = windows.map((): Run[] => []);
    for (const run of runs) {
      if (!Number.isInteger(run.group_index) || !groups[run.group_index]) return unavailable;
      groups[run.group_index].push(run);
    }
    return {
      batches: emailReport(groups[0], windows[0]),
      caseBatches: casesReport(groups[1], windows[1]),
      checks: checkoutReport(groups[2], windows[2]),
      retries: recoveryReport(groups[3], windows[3]),
      disputes: recoveryReport(groups[4], windows[4]),
      connect: connectReport(groups[5], windows[5].start),
    };
  } catch {
    return unavailable;
  }
}

export type ScheduledReports = Awaited<ReturnType<typeof readScheduledReports>>;
