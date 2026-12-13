"use server";

import { auth } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { adminPinExpiredActionState } from "@/lib/adminPinApi";
import { compareRefundCharge } from "@/lib/refundChargeComparison";
import { userClerkGate } from "@/lib/userIdentityAccess";
import {
  ADMIN_PIN_COOKIE_NAME,
  verifyAdminPinCookieValue,
} from "@/lib/adminPin";
import { adminActionRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { sanitizeText } from "@/lib/sanitize";
import { logServerError } from "@/lib/serverErrorLogger";
import {
  chooseOrderRefundReconciliationAction,
  isStaleBlockedCheckoutRefundReconciliation,
  markOrderRefundClaimAmbiguous,
  orderRefundReconciliationCommitted,
  prepareOrderRefundReconciliation,
  reconcileOrderRefundClaim,
} from "@/lib/orderRefundReconciliationAuthority";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import {
  inspectOrderRefundProviderEffect,
  isOrderRefundProviderReconciliationRequiredError,
  resolveOrderRefundProviderOutcome,
} from "@/lib/orderRefundProviderReconciliation";
import { orderRefundProviderEvidence } from "@/lib/orderRefundRecordAuthority";
import {
  finalizeBlockedCheckoutOrderRefund,
  finalizeSellerOrderRefund,
} from "@/lib/orderRefundFinalization";
import {
  revalidateFeaturedMakerCaches,
  revalidateListingSearchCaches,
} from "@/lib/searchCache";

export type RefundReconciliationActionState = {
  ok: boolean;
  error?: string;
  message?: string;
  matchVersion?: string;
  interrupted?: boolean;
};

const REASON_MIN_CHARS = 10;
const REASON_MAX_CHARS = 1_000;

async function requirePinnedAdmin() {
  const { userId, sessionId } = await auth();
  if (!userId || !sessionId) throw new Error("Unauthorized");
  const { success } = await safeRateLimit(adminActionRatelimit, userId);
  if (!success) throw new Error("Rate limited");
  const cookieStore = await cookies();
  const pinVerified = await verifyAdminPinCookieValue(
    cookieStore.get(ADMIN_PIN_COOKIE_NAME)?.value,
    userId,
    sessionId,
  );
  if (!pinVerified) throw new Error("Admin PIN required");
  const admin = await userClerkGate(prisma, userId);
  if (
    !admin
    || admin.role !== "ADMIN"
    || admin.banned
    || admin.deletedAt
  ) {
    throw new Error("Forbidden");
  }
  return admin;
}

const comparisonMessages = {
  consistent: "The refund IDs, amounts and statuses agree at this check. Settlement still needs separate verification.",
  incomplete: "There is not enough verified history to compare this payment. Check the full charge in Stripe.",
  dispute: "Check the dispute history in Stripe before considering any further refund.",
  credit: "The returned funds could not be verified. Check Stripe’s balance transactions.",
  reversal: "The transfer reversals need a separate accounting review in Stripe.",
  failed: "Stripe reports a failed or canceled refund. Check returned funds and seller transfers before taking any action.",
  pending: "A refund is pending or requires action. Check its current status in Stripe.",
  updated: "The refund was recorded as pending. Stripe and a refund update now report success. The order stays on hold. Check all warnings, seller transfers and settlement before taking action.",
  difference: "The refund records disagree. Compare each refund with the charge in Stripe.",
  changed: "The evidence changed during comparison. Reload the order and check again.",
};

// Compare again on submission. Never use previous action state, browser
// amounts or provider references as evidence.
export async function inspectClosedRefund(
  orderId: string, _previous: unknown, form?: FormData,
): Promise<RefundReconciliationActionState> {
  try {
    const admin = await requirePinnedAdmin();
    if (process.env.ADMIN_REFUND_COMPARISON !== "test"
      || !/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY ?? "")
      || typeof orderId !== "string" || !/^[A-Za-z0-9._:-]{1,191}$/.test(orderId)) {
      return { ok: false, error: "Refund comparison is unavailable." };
    }
    const recording = form?.has("matchVersion");
    const seen = form?.get("matchVersion");
    if (recording && (typeof seen !== "string" || !/^[a-f0-9]{64}$/.test(seen)
      || form?.get("confirmed") !== "yes" || form.getAll("confirmed").length !== 1
      || form.getAll("matchVersion").length !== 1)) {
      return { ok: false, error: "Compare the test refunds and confirm your review first." };
    }
    const { stripe } = await import("@/lib/stripe");
    const client = getOrderStaffReadClient();
    const result = await compareRefundCharge(client, stripe, admin.id, orderId);
    if (typeof result === "string") {
      return { ok: !recording, message: comparisonMessages[result] };
    }
    const interrupted = "interrupted" in result && result.interrupted;
    if (!recording) {
      const amount = (result.cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
      if (interrupted) {
        return {
          ok: true, matchVersion: result.version, interrupted: true,
          message: `One full test refund of ${amount} matches the interrupted check. Verify seller transfers separately in Stripe.`,
        };
      }
      return {
        ok: true, matchVersion: result.version,
        message: `${result.count} test refunds totaling ${amount} match. Check the payment timeline and any other order warnings.`,
      };
    }
    if (result.version !== seen) return { ok: false, error: comparisonMessages.changed };
    if (interrupted && (form?.get("transfers") !== "checked" || form.getAll("transfers").length !== 1)) {
      return { ok: false, error: "Check the seller transfer history before recording this match." };
    }
    const rows = await client.$queryRaw<Array<{ result: string }>>`
      SELECT public.grainline_order_staff_match_test_refunds(
        ${admin.id}::text, ${orderId}::text, ${result.version}::text
      ) AS result
    `;
    if (rows.length !== 1 || !["recorded", "already_recorded"].includes(rows[0]?.result)) {
      return { ok: false, error: comparisonMessages.changed };
    }
    revalidatePath(`/admin/orders/${orderId}`);
    revalidatePath("/admin/audit");
    if (interrupted) {
      return { ok: true, message: "Match recorded. The inspection stays on hold until you separately mark this order reviewed." };
    }
    return { ok: true, message: "Match recorded. Check other warnings before closing the order review." };
  } catch (error) {
    // Provider errors can contain identifiers and request details.
    return adminPinExpiredActionState(error)
      ?? { ok: false, error: "Could not verify the refund. The review remains open." };
  }
}

async function finalizePreparedRefund(
  orderId: string,
  claim: NonNullable<Awaited<ReturnType<typeof prepareOrderRefundReconciliation>>>,
  reconciliationId: string,
  evidence: ReturnType<typeof orderRefundProviderEvidence>,
) {
  const finalize = () => claim.source === "SELLER"
    ? finalizeSellerOrderRefund({
        actorUserId: claim.sourceId,
        orderId,
        claim,
        evidence,
      })
    : finalizeBlockedCheckoutOrderRefund({
        orderId,
        claim,
        evidence,
        reconciliationId,
      });

  try {
    return await finalize();
  } catch (firstError) {
    const state = getPrismaRawSqlState(firstError);
    if (state === "G1301" || isStaleBlockedCheckoutRefundReconciliation(claim.source, state)) {
      throw firstError;
    }
    logServerError(firstError, {
      source: "admin_order_refund_reconciliation_finalize_retry",
      extra: { orderId, claimSource: claim.source },
    });
    return finalize();
  }
}

export async function reconcileAmbiguousOrderRefund(
  orderId: string,
  _previousState: unknown,
  formData: FormData,
): Promise<RefundReconciliationActionState> {
  let preparedClaim: Awaited<ReturnType<
    typeof prepareOrderRefundReconciliation
  >> = null;
  let phase: "prepare" | "inspect" | "validate" | "decide" | "record" | "complete" = "prepare";
  try {
    const admin = await requirePinnedAdmin();
    const reason = sanitizeText(String(formData.get("reason") ?? ""));
    if (reason.length < REASON_MIN_CHARS) {
      return {
        ok: false,
        error: `Enter at least ${REASON_MIN_CHARS} characters explaining the reconciliation.`,
      };
    }
    if (reason.length > REASON_MAX_CHARS) {
      return {
        ok: false,
        error: `Reconciliation reasons are limited to ${REASON_MAX_CHARS.toLocaleString("en-US")} characters.`,
      };
    }

    preparedClaim = await prepareOrderRefundReconciliation({
      actorUserId: admin.id,
      orderId,
    });
    if (!preparedClaim) {
      return {
        ok: false,
        error: "This order no longer has an active refund claim to reconcile.",
      };
    }

    phase = "inspect";
    const inspection = await inspectOrderRefundProviderEffect(preparedClaim, {
      providerAuthorizedAtSeconds:
        preparedClaim.providerAuthorizedAtSeconds,
    });
    phase = "validate";
    const decision = chooseOrderRefundReconciliationAction(
      preparedClaim,
      inspection,
    );
    if (!decision.action) {
      const waitUntil = decision.waitUntilSeconds
        ? new Date(decision.waitUntilSeconds * 1000).toLocaleString("en-US", { timeZone: "UTC", timeZoneName: "short" })
        : "the provider safety window closes";
      return {
        ok: false,
        error:
          `Stripe has no usable refund to record, but the safe release window is still open. Try again after ${waitUntil}.`,
      };
    }

    // Only an explicit retry can call the create-capable resolver. A second
    // empty scan must never turn permission to record into a new request.
    const inspectedEvidence = inspection.providerResult
      ? orderRefundProviderEvidence(inspection.providerResult)
      : null;
    if ((decision.action === "CONFIRMED_PROVIDER_EFFECT") !== Boolean(inspectedEvidence)) {
      throw new Error("Refund decision does not match the inspected evidence");
    }
    // A rejected or unconfirmed decision cannot authorize changing a different
    // worker's pending claim. Only the request that won may run the next step.
    phase = "decide";
    const reconciled = await reconcileOrderRefundClaim({
      actorUserId: admin.id,
      claim: preparedClaim,
      action: decision.action,
      reason,
      inspection,
    });

    if (reconciled.action === "replay") {
      return { ok: false, error: "This decision was already recorded. Refresh the order to check its status." };
    }
    if (decision.action === "CONFIRMED_NO_PROVIDER_EFFECT") {
      phase = "complete";
      revalidatePath(`/admin/orders/${orderId}`);
      revalidatePath("/admin/flagged");
      revalidatePath("/admin/orders");
      return {
        ok: true,
        message:
          "Stripe was inspected and no effective refund was found. The exact claim was released with immutable audit evidence.",
      };
    }

    phase = "record";
    const evidence = decision.action === "RETRY_EXISTING_SCOPE"
      ? orderRefundProviderEvidence(await resolveOrderRefundProviderOutcome(preparedClaim, {
          reconciliationId: reconciled.reconciliationId,
        }))
      : inspectedEvidence;
    if (!evidence) throw new Error("Missing inspected refund");
    const finalized = await finalizePreparedRefund(
      orderId,
      preparedClaim,
      reconciled.reconciliationId,
      evidence,
    );
    phase = "complete";
    if (finalized.restoredActiveListingCount > 0) {
      revalidateListingSearchCaches();
      revalidateFeaturedMakerCaches();
    }
    revalidatePath(`/admin/orders/${orderId}`);
    revalidatePath("/admin/flagged");
    revalidatePath("/admin/orders");
    return {
      ok: true,
      message: decision.action === "CONFIRMED_PROVIDER_EFFECT"
        ? "The exact existing Stripe refund was verified and recorded without creating another refund."
        : "The refund was recorded after checking the original retry scope.",
    };
  } catch (error) {
    if (preparedClaim && getPrismaRawSqlState(error) === "G1301") {
      return {
        ok: false,
        error: "Payment evidence changed. Do not retry or release this refund. Compare Stripe with the payment timeline.",
      };
    }
    if (
      preparedClaim
      && isStaleBlockedCheckoutRefundReconciliation(
        preparedClaim.source,
        getPrismaRawSqlState(error),
      )
    ) {
      logServerError(error, {
        source: "admin_order_refund_reconciliation_stale",
        extra: { orderId, claimSource: preparedClaim.source },
      });
      return {
        ok: false,
        error:
          "The checkout refund changed while reconciliation was being recorded. Refresh and run reconciliation again so the current claim is prepared before Stripe is inspected.",
      };
    }
    if (phase === "complete") {
      logServerError(new Error("Refund view refresh failed"), { source: "admin_refund_refresh" });
      return { ok: true, message: "The decision was recorded. Refresh the order to see the current payment status." };
    }
    if (phase === "inspect" && !isOrderRefundProviderReconciliationRequiredError(error)) {
      // A read outage does not establish a conflicting payment. A different
      // worker may still be recording the authorized request.
      logServerError(new Error("Refund inspection unavailable"), { source: "admin_refund_inspection" });
      return { ok: false, error: "Could not inspect the refund. Refresh the order and check again before retrying." };
    }
    if (phase === "decide") {
      if (getPrismaRawSqlState(error) === "G1302") {
        return {
          ok: false,
          error: "A refund operation is already in progress or was recently authorized. Refresh the order and check again in 15 minutes if still pending.",
        };
      }
      logServerError(new Error("Refund decision unconfirmed"), {
        source: "admin_order_refund_decision_unconfirmed",
        extra: { claimSource: preparedClaim?.source ?? null, sqlState: getPrismaRawSqlState(error) },
      });
      return { ok: false, error: "Could not confirm the decision. Refresh the order and check the payment timeline before retrying." };
    }
    if (preparedClaim) {
      // An authorized decision already put this order under review. Its
      // response may arrive after another decision or even after commit.
      // Never clear a pending lock on the strength of a lost response.
      if (phase !== "record") {
        try {
          await markOrderRefundClaimAmbiguous({
            claim: preparedClaim,
            reason: "ADMIN_RECONCILIATION_INTERRUPTED",
          });
        } catch (markError) {
          logServerError(markError, {
            source: "admin_order_refund_reconciliation_ambiguous_record",
            extra: { orderId, claimSource: preparedClaim.source },
          });
        }
      }
      let completed = false;
      try {
        completed = await orderRefundReconciliationCommitted({
          orderId,
          claimId: preparedClaim.claimId,
          claimGeneration: preparedClaim.claimGeneration,
        });
      } catch {
        logServerError(new Error("Refund commit check unavailable"), {
          source: "admin_order_refund_commit_check",
        });
      }
      if (completed) {
        try {
          revalidatePath(`/admin/orders/${orderId}`);
        } catch {
          logServerError(new Error("Refund view refresh failed"), { source: "admin_refund_refresh" });
        }
        return {
          ok: true,
          message: "The refund record committed. Refresh the order to see its current payment status.",
        };
      }
    }
    if (isOrderRefundProviderReconciliationRequiredError(error)) {
      logServerError(new Error("Refund requires payment review"), {
        source: "admin_order_refund_reconciliation",
        extra: { claimSource: preparedClaim?.source ?? null },
      });
      return {
        ok: false,
        error: "Do not retry this refund. Compare all refunds and transfer reversals in Stripe with the order’s payment timeline first.",
      };
    }
    logServerError(error, {
      source: "admin_order_refund_reconciliation",
      extra: { orderId, claimSource: preparedClaim?.source ?? null },
    });
    return {
      ok: false,
      error:
        "Reconciliation was interrupted. Refresh the order and check the payment timeline before taking further action.",
    };
  }
}
