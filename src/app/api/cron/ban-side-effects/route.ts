import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { verifyCronRequest } from "@/lib/cronAuth";
import { withSentryCronMonitor } from "@/lib/cronMonitor";
import { beginCronRun, completeCronRun, failCronRun, skippedCronRunResponse } from "@/lib/cronRun";
import { processBanUserExternalSideEffectRepairBatch } from "@/lib/banSideEffectRepair";
import { processUserClerkLifecycleSyncBatch } from "@/lib/userClerkLifecycleSync";
import { HTTP_STATUS } from "@/lib/httpStatus";

export const runtime = "nodejs";
export const maxDuration = 60;

function halfHourBucket(date = new Date()) {
  const minute = date.getUTCMinutes() < 30 ? "00" : "30";
  return `${date.toISOString().slice(0, 14)}${minute}`;
}

export async function GET(request: NextRequest) {
  if (!verifyCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  }

  return withSentryCronMonitor("ban-side-effects", { value: "20,50 * * * *", maxRuntimeMinutes: 1 }, async () => {
    const cronRun = await beginCronRun("ban-side-effects", halfHourBucket());
    if (!cronRun.acquired) return NextResponse.json(skippedCronRunResponse(cronRun));

    try {
      const lifecycle = await processUserClerkLifecycleSyncBatch({ take: 20 });
      const legacy = await processBanUserExternalSideEffectRepairBatch({ take: 20 });
      // Keep a top-level issue count for the shared 24-hour partial-failure
      // scanner. The nested payload retains per-worker diagnostics, while the
      // additive aggregate preserves the predecessor cron's monitoring shape.
      const failed = lifecycle.failed + legacy.failed;
      const result = { lifecycle, legacy, failed };
      await completeCronRun(cronRun, result);
      return NextResponse.json(result);
    } catch (error) {
      await failCronRun(cronRun, error);
      Sentry.captureException(error, { tags: { source: "cron_ban_side_effects" } });
      return NextResponse.json({ error: "Ban side-effect repair failed" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
    }
  });
}
