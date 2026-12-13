import "server-only";
import { prisma } from "@/lib/db";

const day = 86_400_000;
// Older summaries included both escalation paths in "closed". Use only the
// three disjoint transition counts from the actual database batches.
const fields = ["stalePendingClosed", "abandonedEscalated", "staleDiscussionEscalated"] as const;
type Run = { state: string | null; counts: Record<typeof fields[number], number> | null };

export async function readCaseBatches() {
  const now = Date.now();
  // The 08:10 UTC schedule uses the entire 08 hour as its claim key.
  // Allow a late claim plus the worker's one-minute execution budget.
  const latest = Math.floor((now - (9 * 60 + 1) * 60_000) / day) * day;
  const start = latest - 6 * day;
  const ids = Array.from({ length: 7 }, (_, i) =>
    "case-auto-close:" + new Date(start + i * day).toISOString().slice(0, 10) + "T08");
  try {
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
      WHERE id = ANY(${ids}::text[]) AND "jobName" = 'case-auto-close'
        AND id = 'case-auto-close:' || bucket
    `;
    if (runs.length > ids.length) return null;
    let completed = 0, failed = 0, unfinished = 0, limited = 0;
    const totals = { resolved: 0, responseDue: 0, inactive: 0 };
    for (const { state, counts } of runs) {
      if (state === "FAILED") { failed++; continue; }
      if (state === "RUNNING") { unfinished++; continue; }
      // Each path processes at most five batches of 100. Reaching the cap
      // warrants checking the queue but does not prove a backlog remains.
      if (state !== "COMPLETED" || !counts ||
          fields.some(key => !Number.isSafeInteger(counts[key]) || counts[key] < 0 || counts[key] > 500)) {
        return null;
      }
      if (fields.some(key => counts[key] === 500)) limited++;
      completed++;
      totals.resolved += counts.stalePendingClosed;
      totals.responseDue += counts.abandonedEscalated;
      totals.inactive += counts.staleDiscussionEscalated;
    }
    return { start, latest, completed, failed, unfinished, limited, missing: ids.length - runs.length,
      totals: completed ? totals : null };
  } catch {
    return null;
  }
}
