export const CRON_RUN_PARTIAL_ISSUE_KEYS = ["failures", "errors"] as const;
export const CRON_RUN_PARTIAL_ISSUE_NUMERIC_KEYS = ["failed", "manualReview", "partialIssueCount"] as const;

export type CronRunPartialIssueSummary = {
  count: number;
  keys: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cronRunPartialIssueSummary(result: unknown, jobName?: string): CronRunPartialIssueSummary {
  if (!isRecord(result)) return { count: 0, keys: [] };

  let count = 0;
  const keys: string[] = [];

  for (const key of CRON_RUN_PARTIAL_ISSUE_KEYS) {
    const value = result[key];
    if (!Array.isArray(value) || value.length === 0) continue;
    count += value.length;
    keys.push(key);
  }
  for (const key of CRON_RUN_PARTIAL_ISSUE_NUMERIC_KEYS) {
    const value = result[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
    // For these two jobs manualReview is a subset of failed. Keep both
    // labels but count the union. Checkout repair uses independent outcomes.
    const subset = key === "manualReview"
      && (jobName === "label-clawback-retry" || jobName === "order-dispute-recovery")
      && typeof result.failed === "number" && Number.isFinite(result.failed) && result.failed > 0
      ? Math.trunc(result.failed) : 0;
    count += Math.max(0, Math.trunc(value) - subset);
    keys.push(key);
  }

  if (jobName === "notification-prune" && result.staleRefundLocksReleaseFailed === true) {
    count++;
    keys.push("staleRefundLocksReleaseFailed");
  }
  return { count, keys };
}

export type CronRunPartialIssueRow = {
  id: string;
  jobName: string;
  bucket: string;
  startedAt: Date;
  result: unknown;
};

type CronRunQueryClient = {
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
};

// Filter before limiting. Otherwise 288 clean outbox runs a day can hide
// an older partial failure, including a failed legacy refund-lock cleanup.
export function recentCronRunsWithPartialIssues(
  client: CronRunQueryClient,
  since: Date,
  limit: number,
): Promise<CronRunPartialIssueRow[]> {
  return client.$queryRaw<CronRunPartialIssueRow[]>`
    SELECT "id", "jobName", "bucket", "startedAt", "result"
    FROM "CronRun"
    WHERE "status" = 'COMPLETED'
      AND "startedAt" >= ${since}
      AND "jobName" <> 'ops-health'
      AND CASE WHEN jsonb_typeof("result") = 'object' THEN EXISTS (
        SELECT 1 FROM jsonb_each("result") AS entry(key, value)
        WHERE (entry.key = ANY(${[...CRON_RUN_PARTIAL_ISSUE_KEYS]}::text[])
            AND jsonb_typeof(entry.value) = 'array' AND entry.value <> '[]'::jsonb)
          OR ("jobName" = 'notification-prune' AND entry.key = 'staleRefundLocksReleaseFailed'
            AND entry.value = 'true'::jsonb)
          OR (entry.key = ANY(${[...CRON_RUN_PARTIAL_ISSUE_NUMERIC_KEYS]}::text[])
            AND jsonb_typeof(entry.value) = 'number' AND entry.value >= '1'::jsonb)
      ) ELSE false END
    ORDER BY "startedAt" DESC, "id" DESC
    LIMIT ${limit}
  `;
}
