import { NextResponse } from "next/server";
import { verifyCronRequest } from "@/lib/cronAuth";
import { createNotification } from "@/lib/notifications";
import { sendCaseUpdateEmail } from "@/lib/caseEmail";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import { withSentryCronMonitor } from "@/lib/cronMonitor";
import {
  beginCronRun,
  completeCronRun,
  failCronRun,
  skippedCronRunResponse,
} from "@/lib/cronRun";
import { mapWithConcurrency } from "@/lib/concurrency";
import { logServerError } from "@/lib/serverErrorLogger";
import { HTTP_STATUS } from "@/lib/httpStatus";
import {
  runCaseCronTransitionBatch,
  type CaseCronTransitionResult,
} from "@/lib/caseCronTransitionAuthority";

export const runtime = "nodejs";
export const maxDuration = 60;
const CASE_AUTO_CLOSE_BATCH_SIZE = 100;
const CASE_AUTO_CLOSE_MAX_BATCHES = 5;
const CASE_AUTO_CLOSE_REPLAY_CONCURRENCY = 5;

// Queued rather than sent here: the outbox worker delivers them, so a large batch
// stays inside this cron's time budget.
function queueCaseCronEmails(
  row: CaseCronTransitionResult,
  templateName: "case_message" | "case_resolved",
  heading: string,
  messages: { buyer: string; seller: string },
) {
  return [
    ...(row.buyerUserId ? [{ userId: row.buyerUserId, side: "BUYER" as const, message: messages.buyer }] : []),
    { userId: row.sellerUserId, side: "SELLER" as const, message: messages.seller },
  ].map(({ userId, side, message }) => () => sendCaseUpdateEmail({
    caseId: row.caseId,
    orderId: row.orderId,
    userId,
    side,
    dedupKey: `case-cron:${row.auditLogId}:${userId}`,
    templateName,
    heading,
    message,
    sendNow: false,
  }));
}

// Count affected transitions once across both channels and both participants.
// The transition is already committed. Never repeat it to retry a notice.
async function noticesFailed(notices: Array<() => Promise<unknown>>) {
  const outcomes = await mapWithConcurrency(notices, 4, send => send());
  return outcomes.some(result => result.status === "rejected" || result.value === undefined);
}

async function countNoticeFailures(
  rows: CaseCronTransitionResult[],
  replay: (row: CaseCronTransitionResult) => Promise<boolean>,
) {
  const outcomes = await mapWithConcurrency(rows, CASE_AUTO_CLOSE_REPLAY_CONCURRENCY, replay);
  return outcomes.filter(result => result.status === "rejected" || result.value).length;
}

async function replayPendingCloseNotifications(
  row: CaseCronTransitionResult,
) {
  const closedMessage = "This case was closed automatically after the resolution window expired.";
  const notifications: Array<() => Promise<unknown>> = queueCaseCronEmails(
    row,
    "case_resolved",
    "Your case is closed",
    { buyer: closedMessage, seller: closedMessage },
  );
  if (row.buyerUserId) {
    notifications.push(() => createNotification({
      userId: row.buyerUserId!,
      type: "CASE_RESOLVED",
      title: "Case closed",
      body:
        "This case was closed automatically after the resolution window expired.",
      link: `/dashboard/orders/${row.orderId}`,
      dedupScope: row.caseId,
      sourceType: NOTIFICATION_SOURCE_TYPES.CASE_SYSTEM_ACTION,
      sourceId: row.auditLogId,
    }));
  }
  notifications.push(() => createNotification({
    userId: row.sellerUserId,
    type: "CASE_RESOLVED",
    title: "Case closed",
    body:
      "This case was closed automatically after the resolution window expired.",
    link: `/dashboard/sales/${row.orderId}`,
    dedupScope: row.caseId,
    sourceType: NOTIFICATION_SOURCE_TYPES.CASE_SYSTEM_ACTION,
    sourceId: row.auditLogId,
  }));
  return noticesFailed(notifications);
}

async function replayOpenEscalationNotifications(
  row: CaseCronTransitionResult,
) {
  const notifications: Array<() => Promise<unknown>> = queueCaseCronEmails(
    row,
    "case_message",
    "Grainline staff are reviewing your case",
    {
      buyer: "The maker did not respond in time, so Grainline staff will review this case. We'll email you with the decision.",
      seller: "This case went to Grainline staff because the 48-hour response window ended. We'll email you with the decision.",
    },
  );
  if (row.buyerUserId) {
    notifications.push(() => createNotification({
      userId: row.buyerUserId!,
      type: "CASE_MESSAGE",
      title: "Case under review",
      body:
        "The seller did not respond in time, so Grainline staff will review this case.",
      link: `/dashboard/orders/${row.orderId}`,
      dedupScope: row.caseId,
      sourceType: NOTIFICATION_SOURCE_TYPES.CASE_SYSTEM_ACTION,
      sourceId: row.auditLogId,
    }));
  }
  notifications.push(() => createNotification({
    userId: row.sellerUserId,
    type: "CASE_MESSAGE",
    title: "Case escalated",
    body:
      "This case was escalated to Grainline staff because the response window expired.",
    link: `/dashboard/sales/${row.orderId}`,
    dedupScope: row.caseId,
    sourceType: NOTIFICATION_SOURCE_TYPES.CASE_SYSTEM_ACTION,
    sourceId: row.auditLogId,
  }));
  return noticesFailed(notifications);
}

async function replayStaleDiscussionNotifications(
  row: CaseCronTransitionResult,
) {
  const staleMessage = "This case has been inactive, so Grainline staff will review it. We'll email you with the decision.";
  const notifications: Array<() => Promise<unknown>> = queueCaseCronEmails(
    row,
    "case_message",
    "Grainline staff are reviewing your case",
    { buyer: staleMessage, seller: staleMessage },
  );
  if (row.buyerUserId) {
    notifications.push(() => createNotification({
      userId: row.buyerUserId!,
      type: "CASE_MESSAGE",
      title: "Case under review",
      body: "This case has been inactive, so Grainline staff will review it.",
      link: `/dashboard/orders/${row.orderId}`,
      dedupScope: row.caseId,
      sourceType: NOTIFICATION_SOURCE_TYPES.CASE_SYSTEM_ACTION,
      sourceId: row.auditLogId,
    }));
  }
  notifications.push(() => createNotification({
    userId: row.sellerUserId,
    type: "CASE_MESSAGE",
    title: "Case escalated",
    body:
      "This case was escalated to Grainline staff after the discussion stalled.",
    link: `/dashboard/sales/${row.orderId}`,
    dedupScope: row.caseId,
    sourceType: NOTIFICATION_SOURCE_TYPES.CASE_SYSTEM_ACTION,
    sourceId: row.auditLogId,
  }));
  return noticesFailed(notifications);
}

export async function GET(req: Request) {
  if (!verifyCronRequest(req)) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: HTTP_STATUS.UNAUTHORIZED },
    );
  }

  return withSentryCronMonitor(
    "case-auto-close",
    { value: "10 8 * * *", maxRuntimeMinutes: 1 },
    async () => {
      const cronRun = await beginCronRun("case-auto-close");
      if (!cronRun.acquired) {
        return NextResponse.json(skippedCronRunResponse(cronRun));
      }

      try {
        let partialIssueCount = 0;
        let stalePendingClose = 0;
        let stalePendingClosed = 0;
        let abandonedOpen = 0;
        let abandonedEscalated = 0;
        let staleDiscussion = 0;
        let staleDiscussionEscalated = 0;
        let stalePendingCloseBatches = 0;
        let abandonedOpenBatches = 0;
        let staleDiscussionBatches = 0;
        let stalePendingCloseHasMore = false;
        let abandonedOpenHasMore = false;
        let staleDiscussionHasMore = false;

        for (
          let batch = 0;
          batch < CASE_AUTO_CLOSE_MAX_BATCHES;
          batch++
        ) {
          const rows = await runCaseCronTransitionBatch({
            family: "PENDING_CLOSE_EXPIRED",
            limit: CASE_AUTO_CLOSE_BATCH_SIZE,
          });
          if (rows.length === 0) break;
          stalePendingCloseBatches++;
          stalePendingClose += rows.length;
          stalePendingClosed += rows.length;
          partialIssueCount += await countNoticeFailures(rows, replayPendingCloseNotifications);
          if (rows.length < CASE_AUTO_CLOSE_BATCH_SIZE) break;
          if (batch === CASE_AUTO_CLOSE_MAX_BATCHES - 1) {
            stalePendingCloseHasMore = true;
          }
        }

        for (
          let batch = 0;
          batch < CASE_AUTO_CLOSE_MAX_BATCHES;
          batch++
        ) {
          const rows = await runCaseCronTransitionBatch({
            family: "OPEN_RESPONSE_DUE",
            limit: CASE_AUTO_CLOSE_BATCH_SIZE,
          });
          if (rows.length === 0) break;
          abandonedOpenBatches++;
          abandonedOpen += rows.length;
          abandonedEscalated += rows.length;
          partialIssueCount += await countNoticeFailures(rows, replayOpenEscalationNotifications);
          if (rows.length < CASE_AUTO_CLOSE_BATCH_SIZE) break;
          if (batch === CASE_AUTO_CLOSE_MAX_BATCHES - 1) {
            abandonedOpenHasMore = true;
          }
        }

        for (
          let batch = 0;
          batch < CASE_AUTO_CLOSE_MAX_BATCHES;
          batch++
        ) {
          const rows = await runCaseCronTransitionBatch({
            family: "STALE_DISCUSSION",
            limit: CASE_AUTO_CLOSE_BATCH_SIZE,
          });
          if (rows.length === 0) break;
          staleDiscussionBatches++;
          staleDiscussion += rows.length;
          staleDiscussionEscalated += rows.length;
          partialIssueCount += await countNoticeFailures(rows, replayStaleDiscussionNotifications);
          if (rows.length < CASE_AUTO_CLOSE_BATCH_SIZE) break;
          if (batch === CASE_AUTO_CLOSE_MAX_BATCHES - 1) {
            staleDiscussionHasMore = true;
          }
        }

        const response = {
          // Both escalation paths move to UNDER_REVIEW and remain active.
          closed: stalePendingClosed,
          stalePendingClose,
          stalePendingClosed,
          abandonedOpen,
          abandonedEscalated,
          staleDiscussion,
          staleDiscussionEscalated,
          stalePendingCloseBatches,
          abandonedOpenBatches,
          staleDiscussionBatches,
          stalePendingCloseHasMore,
          abandonedOpenHasMore,
          staleDiscussionHasMore,
          partialIssueCount,
        };
        await completeCronRun(cronRun, response);
        return NextResponse.json(response);
      } catch (error) {
        await failCronRun(cronRun, error);
        logServerError(error, { source: "cron_case_auto_close" });
        return NextResponse.json(
          { error: "Internal server error" },
          { status: HTTP_STATUS.INTERNAL_SERVER_ERROR },
        );
      }
    },
  );
}
