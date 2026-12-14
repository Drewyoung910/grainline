export const CRON_RUN_PARTIAL_ISSUE_KEYS = ["failures", "errors"] as const;
export const CRON_RUN_PARTIAL_ISSUE_NUMERIC_KEYS = ["failed", "manualReview", "partialIssueCount"] as const;

export type CronRunPartialIssueSummary = {
  count: number;
  keys: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cronRunPartialIssueSummary(result: unknown, jobName?: string, legacyLengths?: Record<string, number> | null): CronRunPartialIssueSummary {
  if (!isRecord(result)) return { count: 0, keys: [] };

  let count = 0;
  const keys: string[] = [];

  for (const key of CRON_RUN_PARTIAL_ISSUE_KEYS) {
    const value = result[key];
    const length = legacyLengths?.[key] ?? (Array.isArray(value) ? value.length : 0);
    if (!Number.isSafeInteger(length) || length <= 0) continue;
    count += length;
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
  legacyLengths: Record<string, number> | null;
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
    SELECT r.id, r."jobName", r.bucket, r."startedAt", issues.result, issues."legacyLengths"
    FROM public."CronRun" r
    CROSS JOIN LATERAL (
      -- Never transfer legacy seller/request lists or unrelated result fields.
      SELECT COALESCE(jsonb_object_agg(key, value) FILTER (WHERE kind <> 'array'), '{}'::jsonb) AS result,
        jsonb_object_agg(key, jsonb_array_length(value)) FILTER (WHERE kind = 'array') AS "legacyLengths"
      FROM (
        SELECT key, value, jsonb_typeof(value) AS kind
        FROM jsonb_each(CASE WHEN jsonb_typeof(r.result) = 'object' THEN r.result ELSE '{}'::jsonb END)
      ) entries
      WHERE (key = ANY(${[...CRON_RUN_PARTIAL_ISSUE_KEYS]}::text[]) AND kind = 'array' AND value <> '[]'::jsonb)
         OR (r."jobName" = 'notification-prune' AND key = 'staleRefundLocksReleaseFailed' AND value = 'true'::jsonb)
         OR (key = ANY(${[...CRON_RUN_PARTIAL_ISSUE_NUMERIC_KEYS]}::text[]) AND kind = 'number' AND value >= '1'::jsonb)
      HAVING count(*) > 0
    ) issues
    WHERE r.status = 'COMPLETED'
      AND r."startedAt" >= ${since}
      AND r."jobName" <> 'ops-health'
    ORDER BY r."startedAt" DESC, r.id DESC
    LIMIT ${limit}
  `;
}
