import "server-only";
import { packageStage } from "@/lib/packageStage.mjs";
import { prisma } from "@/lib/db";

// One alert can involve several checks. Never add these into an incident total.
// The three scan limits match /api/cron/ops-health. At the limit we only know a floor.
type EmailSignal = "overdue" | "stopped" | "webhook";
const checks: ReadonlyArray<readonly [string, string, number?, EmailSignal?]> = [
  ["paymentsAndPostageModeMismatchCount", "Stripe and Shippo in different modes, so labels are paused"],
  ["savedSearchRlsCanaryIssueCount", "Saved search access check failures"],
  ["orderAmbiguousRefundCount", "Refunds awaiting reconciliation"],
  ["orderStaleRefundClaimCount", "Delayed refund or case claims"],
  ["orderRecentPayoutFailureCount", "Payout failures updated in the last 24 hours"],
  ["orderManualReviewLabelClawbackCount", "Label purchases or costs needing review"],
  ["orderOverdueLabelClawbackRetryCount", "Delayed label cost retries"],
  ["orderStaleCheckoutReservationCount", "Stalled checkout holds"],
  ["orderAgingReviewNeededCount", "Orders over 24 hours old needing review"],
  ["orderDisputeRecoveryManualReviewCount", "Dispute recoveries needing review"],
  ["orderDisputeRecoveryOverdueRetryCount", "Overdue dispute retries"],
  ["accountDeletionSideEffectFailureCount", "Failed or delayed account deletion tasks"],
  ["overdueSupportRequestCount", "Overdue support requests at check time"],
  ["stripeWebhookFailureCount", "Stripe events needing attention"],
  ["clerkWebhookFailureCount", "Clerk events needing attention"],
  ["resendWebhookFailureCount", "Resend events needing attention", undefined, "webhook"],
  ["staleEmailOutboxCount", "Email jobs flagged by the 30-minute delay check", undefined, "overdue"],
  ["deadEmailOutboxCount", "Unacknowledged emails with automatic retries stopped", undefined, "stopped"],
  ["failedCronRunCount", "Failed jobs started in the last 24 hours", 25],
  ["partialFailureCronRunCount", "Jobs reporting partial failures in the last 24 hours", 50],
  ["staleRunningCronRunCount", "Jobs running for over 30 minutes", 25],
];

type CheckRow = {
  startedAt: Date;
  completedAt: Date | null;
  status: string;
  ok: boolean | null;
  counts: Record<string, number> | null;
};

type CheckIssue = {
  label: string;
  count: number;
  capped: boolean;
  href?: string;
  emailSignal?: EmailSignal;
};

export type OpsSnapshot =
  | { state: "unavailable" }
  | { state: "stale" | "running" | "delayed" | "failed"; started: number }
  | { state: "complete"; started: number; issues: CheckIssue[] };

function describe(row: CheckRow | undefined, now: number): OpsSnapshot {
  const unknown = { state: "unavailable" } as const;
  if (!row) return unknown;
  const started = row.startedAt.getTime();
  if (!Number.isFinite(started) || started > now) return unknown;
  // Hourly at :20 UTC, with the monitor's five-minute arrival margin.
  const hour = 3600000;
  const expectedStart = Math.floor((now - 25 * 60000) / hour) * hour + 20 * 60000;
  if (started < expectedStart) return { state: "stale", started };
  if (row.status === "FAILED") return { state: "failed", started };
  if (row.status === "RUNNING" && row.completedAt === null) {
    return { state: now - started > 60000 ? "delayed" : "running", started };
  }
  const completed = row.completedAt?.getTime();
  if (row.status !== "COMPLETED" || completed === undefined || !Number.isFinite(completed)
      || completed < started || completed > now || !row.counts) return unknown;
  const issues = [];
  for (const [key, label, cap, emailSignal] of checks) {
    const count = row.counts[key];
    if (!Number.isSafeInteger(count) || count < 0 || (cap !== undefined && count > cap)) return unknown;
    if (count) issues.push({
      label, count, capped: count === cap,
      ...(emailSignal ? { emailSignal } : {}),
      ...(packageStage.PACKAGE_FULFILLMENT === true && key === "orderManualReviewLabelClawbackCount"
        ? { href: "/admin/orders?filter=labels" } : {}),
    });
  }
  if (row.ok !== (issues.length === 0)) return unknown;
  return { state: "complete", started, issues };
}

// Only call after requireAdminPageAccess("ADMIN"). No work on public or checkout paths.
// Select latest *attempt* even if it failed. Never fetch error messages or raw result JSON.
export async function readOpsSnapshot(): Promise<OpsSnapshot> {
  try {
    const rows = await prisma.$queryRaw<CheckRow[]>`
      SELECT "startedAt" AT TIME ZONE 'UTC' AS "startedAt",
        "completedAt" AT TIME ZONE 'UTC' AS "completedAt", status,
        CASE WHEN status = 'COMPLETED' AND jsonb_typeof(result->'ok') = 'boolean'
             THEN (result->>'ok')::boolean END AS ok,
        CASE WHEN status = 'COMPLETED' AND jsonb_typeof(result) = 'object' THEN (
          SELECT jsonb_object_agg(key, value) FROM jsonb_each(result)
          WHERE key = ANY(${checks.map(([key]) => key)}::text[]) AND jsonb_typeof(value) = 'number'
        ) END AS counts
      FROM public."CronRun" WHERE "jobName" = 'ops-health'
      ORDER BY "CronRun"."startedAt" DESC LIMIT 1
    `;
    return describe(rows[0], Date.now());
  } catch {
    return { state: "unavailable" };
  }
}
