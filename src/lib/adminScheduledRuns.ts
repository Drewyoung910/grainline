import "server-only";
import { prisma } from "@/lib/db";

const minutes = { "email-outbox": 5, "checkout-stock-reservations": 15, "label-clawback-retry": 30, "order-dispute-recovery": 30 };
type Job = keyof typeof minutes | "case-auto-close";

// These workers claim a UTC minute bucket and have a one-minute budget.
export function minuteWindow(job: keyof typeof minutes, size: number) {
  const now = Date.now();
  const slot = minutes[job] * 60_000;
  const end = Math.floor((now - 60_000) / slot) * slot;
  const start = end - size * slot;
  // The dispute worker uses :05 and :35 as keys throughout each half hour.
  // Keep the coverage boundary at :00/:30 even for a late invocation.
  const offset = job === "order-dispute-recovery" ? 5 * 60_000 : 0;
  const ids = Array.from({ length: size }, (_, i) =>
    job + ":" + new Date(start + i * slot + offset).toISOString().slice(0, 16));
  return { job, now, start, end, slot, ids };
}

type Run<Key extends string> = { slot: number; state: string | null; counts: Record<Key, number> | null };

// Only return the scheduled position and reviewed numeric fields. Older
// summaries can include identifiers and provider errors alongside counts.
function readScheduledRuns<Key extends string>(
  job: Job, ids: string[], fields: readonly Key[], now: number,
) {
  return prisma.$queryRaw<Run<Key>[]>`
    SELECT array_position(${ids}::text[], id) - 1 AS slot,
      CASE WHEN status = 'RUNNING' AND "completedAt" IS NULL THEN status
                WHEN status IN ('FAILED', 'COMPLETED') THEN status END AS state,
      CASE WHEN status = 'COMPLETED' AND "completedAt" >= "startedAt"
                AND "completedAt" <= (${new Date(now)}::timestamptz AT TIME ZONE 'UTC')
                AND jsonb_typeof(result) = 'object' THEN (
        SELECT jsonb_object_agg(key, value) FROM jsonb_each(result)
        WHERE key = ANY(${fields}::text[]) AND jsonb_typeof(value) = 'number'
      ) END AS counts
    FROM public."CronRun"
    WHERE id = ANY(${ids}::text[]) AND "jobName" = ${job}::text
      AND id = "jobName" || ':' || bucket
  `;
}

// Keep coverage independent of job-specific totals. Validate each summary
// before including it, so one legacy record cannot mask another run's alert.
export async function scheduledCounts<Key extends string>(
  window: { job: Job; ids: string[]; now: number },
  fields: readonly Key[],
  limit: number,
  reconciles: (counts: Record<Key, number>) => boolean,
) {
  const { job, ids, now } = window;
  const runs = await readScheduledRuns(job, ids, fields, now);
  const seen = new Set<number>();
  const valid: { slot: number; counts: Record<Key, number> }[] = [];
  let failed = 0, unfinished = 0, unusable = 0;
  for (const { slot, state, counts } of runs) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= ids.length || seen.has(slot)) return null;
    seen.add(slot);
    if (state === "FAILED") failed++;
    else if (state === "RUNNING") unfinished++;
    else if (state === "COMPLETED" && counts &&
        fields.every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0 && counts[key] <= limit) &&
        reconciles(counts)) valid.push({ slot, counts });
    else unusable++;
  }
  return { valid, coverage: { completed: valid.length, failed, unfinished, unusable, missing: ids.length - runs.length } };
}
