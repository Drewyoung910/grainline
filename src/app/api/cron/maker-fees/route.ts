import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { verifyCronRequest } from "@/lib/cronAuth";
import { withSentryCronMonitor } from "@/lib/cronMonitor";
import { beginCronRun, completeCronRun, failCronRun, skippedCronRunResponse } from "@/lib/cronRun";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { claimMakerFee, makerFeeStore } from "@/lib/makerFeeAuthority";
import { settleMakerFee, type MakerFeeStripeClient } from "@/lib/makerFeeProvider";
import { stripe } from "@/lib/stripe";

export const runtime = "nodejs";
export const maxDuration = 60;

const RUN_BUDGET_MS = 30_000;
const MAX_ORDERS = 25;

async function collectMakerFees() {
  const deadline = Date.now() + RUN_BUDGET_MS;
  const result = { ok: true, scanned: 0, taken: 0, failed: 0, manualReview: 0, other: 0 };
  // Claim one at a time so a slow Stripe call never strands a batch.
  while (result.scanned < MAX_ORDERS && Date.now() < deadline) {
    const claim = await claimMakerFee();
    if (!claim) break;
    result.scanned += 1;
    const { outcome, failure } = await settleMakerFee(claim, stripe as unknown as MakerFeeStripeClient, makerFeeStore);
    if (outcome === "TAKEN") result.taken += 1;
    else if (outcome === "RETRY") result.failed += 1;
    else if (outcome === "MANUAL_REVIEW") result.manualReview += 1;
    else result.other += 1;
    if (failure || outcome === "MANUAL_REVIEW") {
      Sentry.captureMessage("Maker fee deduction unconfirmed", {
        level: "warning",
        tags: { source: "cron_maker_fees" },
        extra: { orderId: claim.orderId, attempts: claim.attempts, outcome, errorName: failure instanceof Error ? failure.name : null },
      });
    }
  }
  return result;
}

export async function GET(request: NextRequest) {
  if (!verifyCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  }

  return withSentryCronMonitor("maker-fees", { value: "*/10 * * * *", maxRuntimeMinutes: 1 }, async () => {
    const cronRun = await beginCronRun("maker-fees", new Date().toISOString().slice(0, 15));
    if (!cronRun.acquired) return NextResponse.json(skippedCronRunResponse(cronRun));

    try {
      const result = await collectMakerFees();
      await completeCronRun(cronRun, result);
      return NextResponse.json(result);
    } catch (error) {
      await failCronRun(cronRun, error);
      Sentry.captureException(error, { tags: { source: "cron_maker_fees" } });
      return NextResponse.json({ error: "Maker fee collection failed" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
    }
  });
}
