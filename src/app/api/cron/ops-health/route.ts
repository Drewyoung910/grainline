import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { verifyCronRequest } from "@/lib/cronAuth";
import { withSentryCronMonitor } from "@/lib/cronMonitor";
import { beginCronRun, completeCronRun, failCronRun, skippedCronRunResponse } from "@/lib/cronRun";
import { prisma } from "@/lib/db";
import { stripeWebhookHealthSummary } from "@/lib/stripeWebhookMaintenance";
import { clerkWebhookHealthSummary } from "@/lib/clerkWebhookMaintenance";
import {
  ACCOUNT_DELETION_SIDE_EFFECT_STALE_PROCESSING_MS,
  ACCOUNT_DELETION_SIDE_EFFECT_STATUS,
} from "@/lib/accountDeletionSideEffects";
import { getAccountDeletionSideEffectClient } from "@/lib/accountDeletionSideEffectDb";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { cronRunPartialIssueSummary, recentCronRunsWithPartialIssues } from "@/lib/cronRunPartialIssues";
import { inspectOwnerSavedSearchCanary } from "@/lib/savedSearchOwnerAccess";
import { runSavedSearchRlsCanary } from "@/lib/savedSearchRlsCanary";
import { orderOpsHealthSummary } from "@/lib/orderOpsHealth";
import { orderDisputeRecoveryHealthSummary } from "@/lib/orderDisputeRecoveryAuthority";
import { overdueSupportRequestCount as readOverdueSupportRequestCount } from "@/lib/supportRequestAccess";
import { emailServiceOpsHealth } from "@/lib/emailServiceAccess";
import { userClerkLifecycleHealthSummary } from "@/lib/userClerkLifecycleSync";

export const runtime = "nodejs";
export const maxDuration = 60;

const FAILED_CRON_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const STALE_CRON_RUNNING_MS = 30 * 60 * 1000;
const STALE_EMAIL_OUTBOX_MS = 30 * 60 * 1000;
const STALE_SVIX_WEBHOOK_PROCESSING_MS = 5 * 60 * 1000;
const STALE_USER_CLERK_LIFECYCLE_MS = 5 * 60 * 1000;
const RECENT_COMPLETED_CRON_RUN_SCAN_LIMIT = 50;

export async function GET(request: Request) {
  if (!verifyCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  }

  return withSentryCronMonitor("ops-health", { value: "20 * * * *", maxRuntimeMinutes: 1 }, async () => {
    const cronRun = await beginCronRun("ops-health");
    if (!cronRun.acquired) return NextResponse.json(skippedCronRunResponse(cronRun));

    try {
      const now = new Date();
      const failedCronSince = new Date(now.getTime() - FAILED_CRON_LOOKBACK_MS);
      const staleCronRunningBefore = new Date(now.getTime() - STALE_CRON_RUNNING_MS);
      const staleEmailBefore = new Date(now.getTime() - STALE_EMAIL_OUTBOX_MS);
      const staleSvixWebhookBefore = new Date(now.getTime() - STALE_SVIX_WEBHOOK_PROCESSING_MS);
      const staleUserClerkLifecycleBefore = new Date(
        now.getTime() - STALE_USER_CLERK_LIFECYCLE_MS,
      );
      const staleAccountDeletionSideEffectBefore = new Date(now.getTime() - ACCOUNT_DELETION_SIDE_EFFECT_STALE_PROCESSING_MS);

      const [
        failedCronRuns,
        staleRunningCronRuns,
        recentCompletedCronRuns,
        emailServiceHealth,
        overdueSupportRequestCount,
        stripeWebhookHealth,
        clerkWebhookHealth,
        accountDeletionSideEffectFailureCount,
        orderHealth,
        orderDisputeRecoveryHealth,
        userClerkLifecycleHealth,
        savedSearchRlsCanary,
      ] = await Promise.all([
        prisma.cronRun.findMany({
          where: {
            status: "FAILED",
            startedAt: { gte: failedCronSince },
            jobName: { not: "ops-health" },
          },
          orderBy: { startedAt: "desc" },
          take: 25,
          select: { id: true, jobName: true, bucket: true, startedAt: true },
        }),
        prisma.cronRun.findMany({
          where: {
            status: "RUNNING",
            startedAt: { lt: staleCronRunningBefore },
            jobName: { not: "ops-health" },
          },
          orderBy: { startedAt: "asc" },
          take: 25,
          select: { id: true, jobName: true, bucket: true, startedAt: true },
        }),
        recentCronRunsWithPartialIssues(prisma, failedCronSince, RECENT_COMPLETED_CRON_RUN_SCAN_LIMIT),
        emailServiceOpsHealth(prisma, {
          staleEmailBefore,
          staleSvixBefore: staleSvixWebhookBefore,
        }),
        readOverdueSupportRequestCount(),
        stripeWebhookHealthSummary(),
        clerkWebhookHealthSummary(),
        getAccountDeletionSideEffectClient().accountDeletionSideEffect.count({
          where: {
            OR: [
              {
                status: ACCOUNT_DELETION_SIDE_EFFECT_STATUS.FAILED,
                lastError: { not: null },
              },
              {
                status: ACCOUNT_DELETION_SIDE_EFFECT_STATUS.PENDING,
                updatedAt: { lt: staleAccountDeletionSideEffectBefore },
              },
              {
                status: ACCOUNT_DELETION_SIDE_EFFECT_STATUS.PROCESSING,
                OR: [
                  {
                    processingStartedAt: {
                      lt: staleAccountDeletionSideEffectBefore,
                    },
                  },
                  {
                    processingStartedAt: null,
                    updatedAt: { lt: staleAccountDeletionSideEffectBefore },
                  },
                ],
              },
            ],
          },
        }),
        orderOpsHealthSummary(),
        orderDisputeRecoveryHealthSummary(),
        userClerkLifecycleHealthSummary(staleUserClerkLifecycleBefore),
        runSavedSearchRlsCanary(process.env, ({ userId, searchId }) =>
          inspectOwnerSavedSearchCanary(userId, searchId, prisma),
        ),
      ]);

      const partialFailureCronRuns = recentCompletedCronRuns
        .map((run) => {
          const summary = cronRunPartialIssueSummary(run.result, run.jobName, run.legacyLengths);
          return {
            id: run.id,
            jobName: run.jobName,
            bucket: run.bucket,
            startedAt: run.startedAt,
            partialIssueCount: summary.count,
            partialIssueKeys: summary.keys,
          };
        })
        .filter((run) => run.partialIssueCount > 0);
      const partialCronRunIssueCount = partialFailureCronRuns.reduce(
        (total, run) => total + run.partialIssueCount,
        0,
      );

      const issues = {
        failedCronRunCount: failedCronRuns.length,
        staleRunningCronRunCount: staleRunningCronRuns.length,
        partialFailureCronRunCount: partialFailureCronRuns.length,
        partialCronRunIssueCount,
        staleEmailOutboxCount: emailServiceHealth.staleEmailCount,
        deadEmailOutboxCount: emailServiceHealth.deadEmailCount,
        overdueSupportRequestCount,
        stripeWebhookFailureCount: stripeWebhookHealth.issueCount,
        stripeWebhookFailedLeaseCount: stripeWebhookHealth.failedCount,
        stripeWebhookReleasedLeaseCount: stripeWebhookHealth.releasedCount,
        stripeWebhookStaleLeaseCount: stripeWebhookHealth.staleCount,
        resendWebhookFailureCount: emailServiceHealth.stalledResendCount,
        clerkWebhookFailureCount: clerkWebhookHealth.issueCount,
        clerkWebhookFailedLeaseCount: clerkWebhookHealth.failedCount,
        clerkWebhookReleasedLeaseCount: clerkWebhookHealth.releasedCount,
        clerkWebhookStaleLeaseCount: clerkWebhookHealth.staleCount,
        accountDeletionSideEffectFailureCount,
        orderOpsHealthIssueCount: orderHealth.issueCount,
        orderAmbiguousRefundCount: orderHealth.ambiguousRefundCount,
        orderStaleRefundClaimCount: orderHealth.staleRefundClaimCount,
        orderManualReviewLabelClawbackCount: orderHealth.manualReviewLabelClawbackCount,
        orderOverdueLabelClawbackRetryCount: orderHealth.overdueLabelClawbackRetryCount,
        orderAgingReviewNeededCount: orderHealth.agingReviewNeededCount,
        orderStaleCheckoutReservationCount: orderHealth.staleCheckoutReservationCount,
        orderRecentPayoutFailureCount: orderHealth.recentPayoutFailureCount,
        orderDisputeRecoveryIssueCount:
          orderDisputeRecoveryHealth.manualReviewCount
          + orderDisputeRecoveryHealth.overdueRetryCount,
        orderDisputeRecoveryManualReviewCount:
          orderDisputeRecoveryHealth.manualReviewCount,
        orderDisputeRecoveryOverdueRetryCount:
          orderDisputeRecoveryHealth.overdueRetryCount,
        userClerkLifecycleStaleClaimCount:
          userClerkLifecycleHealth.staleClaimCount,
        userClerkLifecycleOverdueRetryCount:
          userClerkLifecycleHealth.overdueRetryCount,
        savedSearchRlsCanaryIssueCount: savedSearchRlsCanary.issueCount,
      };

      if (
        issues.failedCronRunCount > 0 ||
        issues.staleRunningCronRunCount > 0 ||
        issues.partialFailureCronRunCount > 0 ||
        issues.partialCronRunIssueCount > 0 ||
        issues.staleEmailOutboxCount > 0 ||
        issues.deadEmailOutboxCount > 0 ||
        issues.overdueSupportRequestCount > 0 ||
        issues.stripeWebhookFailureCount > 0 ||
        issues.resendWebhookFailureCount > 0 ||
        issues.clerkWebhookFailureCount > 0 ||
        issues.accountDeletionSideEffectFailureCount > 0 ||
        issues.orderOpsHealthIssueCount > 0 ||
        issues.orderDisputeRecoveryIssueCount > 0 ||
        issues.userClerkLifecycleStaleClaimCount > 0 ||
        issues.userClerkLifecycleOverdueRetryCount > 0 ||
        issues.savedSearchRlsCanaryIssueCount > 0
      ) {
        Sentry.captureMessage("Ops health check found actionable issues", {
          level: "warning",
          tags: { source: "cron_ops_health" },
          extra: {
            ...issues,
            savedSearchRlsCanaryStatus: savedSearchRlsCanary.status,
            failedCronRuns: failedCronRuns.map((run) => ({
              id: run.id,
              jobName: run.jobName,
              bucket: run.bucket,
              startedAt: run.startedAt.toISOString(),
            })),
            staleRunningCronRuns: staleRunningCronRuns.map((run) => ({
              id: run.id,
              jobName: run.jobName,
              bucket: run.bucket,
              startedAt: run.startedAt.toISOString(),
            })),
            partialFailureCronRuns: partialFailureCronRuns.map((run) => ({
              id: run.id,
              jobName: run.jobName,
              bucket: run.bucket,
              startedAt: run.startedAt.toISOString(),
              partialIssueCount: run.partialIssueCount,
              partialIssueKeys: run.partialIssueKeys,
            })),
          },
        });
      }

      const response = {
        ok: Object.values(issues).every((count) => count === 0),
        ...issues,
        savedSearchRlsCanaryStatus: savedSearchRlsCanary.status,
      };
      await completeCronRun(cronRun, response);
      return NextResponse.json(response, {
        status: response.ok ? HTTP_STATUS.OK : HTTP_STATUS.SERVICE_UNAVAILABLE,
      });
    } catch (error) {
      await failCronRun(cronRun, error);
      Sentry.captureException(error, { tags: { source: "cron_ops_health" } });
      return NextResponse.json({ error: "Ops health check failed" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
    }
  });
}
