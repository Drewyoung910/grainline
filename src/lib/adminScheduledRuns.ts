import "server-only";
import { prisma } from "@/lib/db";

type Job = "email-outbox" | "case-auto-close" | "checkout-stock-reservations";
type Run<Key extends string> = { slot: number; state: string | null; counts: Record<Key, number> | null };

// Only return the scheduled position and reviewed numeric fields. Older
// summaries can include identifiers and provider errors alongside counts.
export function readScheduledRuns<Key extends string>(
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
