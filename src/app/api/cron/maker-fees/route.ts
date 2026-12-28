import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { verifyCronRequest } from "@/lib/cronAuth";
import { withSentryCronMonitor } from "@/lib/cronMonitor";
import { beginCronRun, completeCronRun, failCronRun, skippedCronRunResponse } from "@/lib/cronRun";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { claimMakerBalance, makerBalancePaymentStore, makerBalanceStore, staleMakerBalancePayment } from "@/lib/makerBalanceAuthority";
import { collectMakerBalance, type MakerBalanceStripeClient } from "@/lib/makerBalanceCollection";
import { reconcileMakerBalancePayment, type MakerBalancePaymentStripeClient } from "@/lib/makerBalancePayment";
import { claimMakerFee, makerFeeStore } from "@/lib/makerFeeAuthority";
import { settleMakerFee, type MakerFeeStripeClient } from "@/lib/makerFeeProvider";
import { stripe } from "@/lib/stripe";

export const runtime = "nodejs";
export const maxDuration = 60;

// Both steps share one clock. The last claim can still need about 20 seconds.
const FEES_UNTIL_MS = 25_000;
const BALANCES_UNTIL_MS = 38_000;
const PAYMENTS_UNTIL_MS = 40_000;
const MAX_PAYMENTS = 5;
const MAX_ORDERS = 25;

// Pay now pages whose webhook never came. Each check moves to the back of the line.
async function repairMakerBalancePayments(deadline: number) {
  const result = { scanned: 0, settled: 0, failed: 0 };
  while (result.scanned < MAX_PAYMENTS && Date.now() < deadline) {
    const payment = await staleMakerBalancePayment();
    if (!payment) break;
    result.scanned += 1;
    try {
      const { settled } = await reconcileMakerBalancePayment(
        payment, stripe as unknown as MakerBalancePaymentStripeClient, makerBalancePaymentStore,
      );
      if (settled) result.settled += 1;
    } catch (error) {
      result.failed += 1;
      Sentry.captureMessage("Maker balance payment could not be checked", {
        level: "warning",
        tags: { source: "cron_maker_balance_payments" },
        extra: { paymentId: payment.id, errorName: error instanceof Error ? error.name : null },
      });
    }
  }
  return result;
}

// Older debts, paid from sales whose own fees are settled.
async function collectMakerBalances(deadline: number) {
  const result = { scanned: 0, taken: 0, released: 0, failed: 0, other: 0 };
  while (result.scanned < MAX_ORDERS && Date.now() < deadline) {
    const claim = await claimMakerBalance();
    if (!claim) break;
    result.scanned += 1;
    const { outcome, failure } = await collectMakerBalance(claim, stripe as unknown as MakerBalanceStripeClient, makerBalanceStore);
    if (outcome === "TAKEN") result.taken += 1;
    else if (outcome === "RELEASED") result.released += 1;
    else if (outcome === "RETRY") result.failed += 1;
    else result.other += 1;
    // A saved amount let go after a day means Stripe never confirmed it. Staff should check.
    if (failure || (outcome === "RELEASED" && claim.savedCents !== null)) {
      Sentry.captureMessage("Maker debt was not collected", {
        level: "warning",
        tags: { source: "cron_maker_balances" },
        extra: { orderId: claim.orderId, attempts: claim.attempts, outcome, errorName: failure instanceof Error ? failure.name : null },
      });
    }
  }
  return result;
}

async function collectMakerFees(deadline: number) {
  const result = { ok: true, scanned: 0, taken: 0, owed: 0, failed: 0, manualReview: 0, other: 0 };
  // Claim one at a time so a slow Stripe call never strands a batch.
  while (result.scanned < MAX_ORDERS && Date.now() < deadline) {
    const claim = await claimMakerFee();
    if (!claim) break;
    result.scanned += 1;
    const { outcome, failure } = await settleMakerFee(claim, stripe as unknown as MakerFeeStripeClient, makerFeeStore);
    // The debt covers it either way. Staff check Stripe once if it was ever asked,
    // and cancel the debt if the deduction did go through.
    const unconfirmed = outcome === "OWED" && !claim.refunded;
    if (outcome === "TAKEN") result.taken += 1;
    else if (outcome === "RETRY") result.failed += 1;
    else if (unconfirmed) result.manualReview += 1;
    else if (outcome === "OWED") result.owed += 1;
    else result.other += 1;
    if (failure || unconfirmed) {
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
    const startedAt = Date.now();
    const cronRun = await beginCronRun("maker-fees", new Date().toISOString().slice(0, 15));
    if (!cronRun.acquired) return NextResponse.json(skippedCronRunResponse(cronRun));

    try {
      const fees = await collectMakerFees(startedAt + FEES_UNTIL_MS);
      const balances = await collectMakerBalances(startedAt + BALANCES_UNTIL_MS);
      const payments = await repairMakerBalancePayments(startedAt + PAYMENTS_UNTIL_MS);
      // Health checks read the top-level failure count.
      const result = { ...fees, failed: fees.failed + balances.failed + payments.failed, balances, payments };
      await completeCronRun(cronRun, result);
      return NextResponse.json(result);
    } catch (error) {
      await failCronRun(cronRun, error);
      Sentry.captureException(error, { tags: { source: "cron_maker_fees" } });
      return NextResponse.json({ error: "Maker fee collection failed" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
    }
  });
}
