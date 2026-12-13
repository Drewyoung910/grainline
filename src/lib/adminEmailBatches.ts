import "server-only";
import { prisma } from "@/lib/db";

const slot = 5 * 60_000;
const fields = ["picked", "sent", "failed", "capped", "deferred", "skipped", "rejected"] as const;
type Counts = Record<typeof fields[number], number>;
type Run = { state: string | null; counts: Counts | null };

// Match the scheduled worker's UTC keys. Allow the entire five-minute
// window for a late start and another minute for the batch to finish.
export async function readEmailBatches() {
  const now = Date.now();
  const end = Math.floor((now - 60_000) / slot) * slot;
  const start = end - 12 * slot;
  const ids = Array.from({ length: 12 }, (_, i) =>
    "email-outbox:" + new Date(start + i * slot).toISOString().slice(0, 16));
  try {
    // Only scheduled summaries. Never project error text, job IDs or mail records.
    const runs = await prisma.$queryRaw<Run[]>`
      SELECT CASE WHEN status = 'RUNNING' AND "completedAt" IS NULL THEN status
                  WHEN status IN ('FAILED', 'COMPLETED') THEN status END AS state,
        CASE WHEN status = 'COMPLETED' AND "completedAt" >= "startedAt"
                  AND "completedAt" <= (${new Date(now)}::timestamptz AT TIME ZONE 'UTC')
                  AND jsonb_typeof(result) = 'object' THEN (
          SELECT jsonb_object_agg(key, value) FROM jsonb_each(result)
          WHERE key = ANY(${fields}::text[]) AND jsonb_typeof(value) = 'number'
        ) END AS counts
      FROM public."CronRun"
      WHERE id = ANY(${ids}::text[]) AND "jobName" = 'email-outbox'
        AND id = 'email-outbox:' || bucket
    `;
    if (runs.length > ids.length) return null;
    const totals = { picked: 0, sent: 0, failed: 0, capped: 0, deferred: 0, skipped: 0 };
    let completed = 0, failed = 0, unfinished = 0, runsWithDeferrals = 0;
    for (const { state, counts } of runs) {
      if (state === "FAILED") { failed++; continue; }
      if (state === "RUNNING") { unfinished++; continue; }
      // A rejected claim fails the entire cron run, so its results are unknown.
      if (state !== "COMPLETED" || !counts || counts.rejected !== 0 ||
          fields.some(key => !Number.isSafeInteger(counts[key]) || counts[key] < 0 || counts[key] > 50) ||
          counts.picked !== counts.sent + counts.failed + counts.capped + counts.deferred + counts.skipped) {
        return null;
      }
      // Deferrals move the retry date forward, so overdue checks can stay
      // clear. Count distinct affected runs without tracking individual jobs.
      if (counts.deferred > 0) runsWithDeferrals++;
      completed++;
      for (const key of fields) {
        if (key !== "rejected") totals[key] += counts[key];
      }
    }
    return { start, end, completed, failed, unfinished, runsWithDeferrals, missing: ids.length - runs.length,
      totals: completed ? totals : null };
  } catch {
    return null;
  }
}
