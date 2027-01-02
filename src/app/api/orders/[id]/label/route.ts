import { auth } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import { HTTP_STATUS } from "@/lib/httpStatus";
import {
  labelClawbackErrorMessage,
} from "@/lib/labelClawbackState";
import { settleLabelClawback } from "@/lib/labelClawbackProvider";
import { finalizeSellerLabelProviderResult } from "@/lib/orderLabelFinalization";
import {
  claimSellerLabelPurchase,
  finalizeLabelClawback,
  isValidProviderLabelUrl,
  replaceSellerLabelQuote,
  sellerLabelDownload,
  sellerLabelPreflight,
  type FixedLabelRate,
  type OrderLabelConflictReason,
} from "@/lib/orderLabelAuthority";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import {
  labelDownloadRatelimit,
  labelPurchaseRatelimit,
  labelRequestRatelimit,
  rateLimitResponse,
  safeRateLimit,
} from "@/lib/ratelimit";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readOptionalBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { logServerError } from "@/lib/serverErrorLogger";
import {
  classifyShippoTransactionStatus,
  normalizeShippoRateCurrency,
  shippoCredentialTestMode,
  shippoRequest,
  shippoRatesMultiPiece,
} from "@/lib/shippo";
import {
  consistentShippoRate,
  isDefinitiveLabelRejection,
  matchesShippoRateId,
  providerTrackingNumber,
  type ShippoRateEvidence,
} from "@/lib/shippoRateEvidence";
import {
  isShippoObjectId,
  isPickupRateObjectId,
  isQuoteOnlyRateObjectId,
  MAX_PROVIDER_SHIPPING_CENTS,
  safeProviderShippingCents,
} from "@/lib/shippingQuoteState";
import { stripe } from "@/lib/stripe";

const LabelSchema = z.object({
  // A newer picker needs a quote receipt. Never strip its intent and replace rates on rollback.
  requestRates: z.never().optional(),
  review: z.never().optional(),
  rateObjectId: z.string().min(1).max(255).optional().nullable(),
});

export const runtime = "nodejs";
export const maxDuration = 60;

type ShippoTransaction = {
  metadata?: string | null;
  test?: boolean | null;
  status?: string | null;
  object_id?: string | null;
  label_url?: string | null;
  tracking_number?: string | null;
  rate?: string | ShippoRateEvidence | null;
};

const LABEL_PURCHASE_BODY_MAX_BYTES = 16 * 1024;

function isPurchasableRateObjectId(value: string | null | undefined): value is string {
  return Boolean(
    value && value !== "fallback" && !isPickupRateObjectId(value) && !isQuoteOnlyRateObjectId(value),
  );
}

function prioritizeAndTrim(rates: FixedLabelRate[], max = 4): FixedLabelRate[] {
  const scored = rates.map((rate) => {
    const isUps = (rate.carrier || "").toLowerCase().includes("ups");
    const isGround = (rate.service || "").toLowerCase().includes("ground")
      || rate.label.toLowerCase().includes("ground");
    return { ...rate, boost: isUps && isGround ? 1 : 0 };
  });
  scored.sort((left, right) =>
    right.boost - left.boost
    || left.amountCents - right.amountCents
    || (left.estDays ?? 999) - (right.estDays ?? 999));
  const seen = new Set<string>();
  const selected: FixedLabelRate[] = [];
  for (const { boost: _boost, ...rate } of scored) {
    const key = `${(rate.carrier || "").toLowerCase()}|${(rate.service || rate.label).toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(rate);
    if (selected.length >= max) break;
  }
  return selected;
}

function conflictResponse(reason: OrderLabelConflictReason) {
  switch (reason) {
    case "refunded":
      return privateJson(
        { error: "Label purchase is blocked by the refund status. Check the order before buying postage or shipping." },
        { status: HTTP_STATUS.CONFLICT },
      );
    case "unpaid":
      return privateJson({ error: "Order state changed. Refresh and try again." }, { status: HTTP_STATUS.CONFLICT });
    case "state_changed":
      return privateJson({ error: "This order changed. Check its status before buying postage. If a purchase is unclear, contact support first." }, { status: HTTP_STATUS.CONFLICT });
    case "label_purchased":
      return privateJson({ error: "A label was already purchased for this order. Check the order status and don’t buy another label." }, { status: HTTP_STATUS.CONFLICT });
    case "open_dispute":
      return privateJson({ error: "You can’t buy a label for this order. Contact support to check for a bank inquiry or dispute." }, { status: HTTP_STATUS.CONFLICT });
    case "active_case":
      return privateJson({ error: "Resolve the active case before purchasing a label." }, { status: HTTP_STATUS.CONFLICT });
    case "seller_deauthorized":
      return privateJson({ error: "Restore this shop's payout authorization before purchasing a label." }, { status: HTTP_STATUS.CONFLICT });
    case "stale_claim":
    case "label_claim_active":
      return privateJson({
        code: "LABEL_PURCHASE_UNCONFIRMED",
        error: "We can’t confirm this label purchase. To avoid paying twice, don’t buy another label. Contact support, choose “Order” and include your full order ID.",
      }, { status: HTTP_STATUS.CONFLICT });
    case "address_missing":
      return privateJson({ error: "The shipping address, ship-from address, or sender phone is incomplete." }, { status: HTTP_STATUS.CONFLICT });
    case "package_missing":
      return privateJson({ error: "Package dimensions and weight are required before purchasing a label." }, { status: HTTP_STATUS.CONFLICT });
    case "rate_required":
    case "rate_expired":
      return privateJson({ error: "Shipping rate expired. Request a current quote." }, { status: HTTP_STATUS.CONFLICT });
    case "label_unavailable":
      return privateJson({ error: "The label is unavailable." }, { status: HTTP_STATUS.NOT_FOUND });
  }
}

async function currentShippoRate(
  expected: { rateObjectId: string; amountCents: number; currency: string },
  transactionRate: ShippoTransaction["rate"],
  requireCarrier: boolean,
) {
  const testMode = shippoCredentialTestMode();
  if (!matchesShippoRateId(transactionRate, expected.rateObjectId)) return null;
  const embedded = typeof transactionRate === "object" ? transactionRate : null;
  if (embedded) {
    if (!consistentShippoRate(embedded, expected, testMode)) return null;
    if (embedded.amount != null && embedded.currency && (!requireCarrier || embedded.provider)) {
      return embedded;
    }
  }
  const evidence = await shippoRequest<ShippoRateEvidence>(
    `/rates/${encodeURIComponent(expected.rateObjectId)}`,
  );
  return consistentShippoRate(evidence, expected, testMode, embedded?.provider) ? evidence : null;
}

async function loadActorByClerkId(clerkId: string) {
  try {
    return await ensureUserByClerkId(clerkId);
  } catch (error) {
    if (isAccountAccessError(error)) return error;
    throw error;
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
    if (crossOriginRejection) return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });

    const { userId: clerkId } = await auth();
    if (!clerkId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
    const actor = await loadActorByClerkId(clerkId);
    if (isAccountAccessError(actor)) {
      return privateJson({ error: actor.message, code: actor.code }, { status: actor.status });
    }
    // Every request, including ones the preflight refuses. A purchase also
    // spends a token from the purchase limit just before the claim.
    const requestLimit = await safeRateLimit(labelRequestRatelimit, actor.id);
    if (!requestLimit.success) {
      return privateResponse(rateLimitResponse(requestLimit.reset, "Too many label requests."));
    }

    const { id: orderId } = await params;
    let payload: z.infer<typeof LabelSchema>;
    try {
      payload = LabelSchema.parse(
        await readOptionalBoundedJson(req, LABEL_PURCHASE_BODY_MAX_BYTES, {}),
      );
    } catch (error) {
      if (isRequestBodyTooLargeError(error)) {
        return privateJson({ error: "Request body too large" }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE });
      }
      if (isInvalidJsonBodyError(error)) {
        return privateJson({ error: "Invalid JSON" }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (error instanceof z.ZodError) {
        return privateJson({ error: "Invalid input", details: error.issues }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      throw error;
    }

    const preflight = await sellerLabelPreflight({ actorUserId: actor.id, orderId });
    if (preflight.outcome === "unauthorized") {
      return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    }
    if (preflight.outcome === "conflict") return conflictResponse(preflight.reason);

    const selectedRateId = payload.rateObjectId ?? null;
    // After a rejection the stored rate ID can refer to a different price
    // than the checkout amount. Only buy an explicitly selected quote.
    if (!selectedRateId) {
      const { rates, shipmentId } = await shippoRatesMultiPiece({
        from: {
          ...preflight.shipFrom,
          name: preflight.shipFrom.name ?? undefined,
          street2: preflight.shipFrom.street2 ?? undefined,
        },
        to: {
          ...preflight.shipTo,
          name: preflight.shipTo.name ?? undefined,
          street2: preflight.shipTo.street2 ?? undefined,
        },
        parcels: [{
          weight: { value: preflight.packageWeightGrams, unit: "g" },
          length: String(preflight.packageLengthCm),
          width: String(preflight.packageWidthCm),
          height: String(preflight.packageHeightCm),
        }],
      });
      const fixedRates = prioritizeAndTrim(rates.flatMap((rate) => {
        const normalizedCurrency = normalizeShippoRateCurrency(rate.currency);
        if (!isPurchasableRateObjectId(rate.objectId)
          || normalizedCurrency !== preflight.currency
          || !Number.isSafeInteger(rate.amount)
          || rate.amount < 0 || rate.amount > MAX_PROVIDER_SHIPPING_CENTS) return [];
        return [{
          objectId: rate.objectId,
          amountCents: rate.amount,
          currency: normalizedCurrency,
          label: `${rate.provider ?? "Carrier"} ${rate.servicelevel_name ?? "service"}`.trim(),
          carrier: rate.provider ?? null,
          service: rate.servicelevel_name ?? null,
          estDays: rate.est_days ?? null,
        } satisfies FixedLabelRate];
      }));
      if (!shipmentId || fixedRates.length === 0) {
        return privateJson({
          code: "LABEL_RATES_UNAVAILABLE", orderId, error: "No current shipping label rates are available.",
        }, { status: HTTP_STATUS.BAD_GATEWAY });
      }
      const stored = await replaceSellerLabelQuote({
        actorUserId: actor.id, orderId, shipmentId, rates: fixedRates,
      });
      if (stored.outcome === "unauthorized") return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
      if (stored.outcome === "conflict") return conflictResponse(stored.reason);
      return privateJson({ requiresRateSelection: true, rates: fixedRates }, { status: 202 });
    }

    const purchaseLimit = await safeRateLimit(labelPurchaseRatelimit, actor.id);
    if (!purchaseLimit.success) {
      return privateResponse(rateLimitResponse(purchaseLimit.reset, "Too many label purchase attempts."));
    }
    // Check local configuration before reserving a rate. Once a claim commits,
    // even a lost reply must be reconciled before another purchase.
    try {
      shippoCredentialTestMode();
    } catch {
      logServerError(new Error("Shippo mode unavailable"), { source: "label_purchase_route" });
      return privateJson(
        { code: "LABEL_PURCHASE_UNAVAILABLE", orderId, error: "Label purchases are unavailable. Contact support." },
        { status: HTTP_STATUS.SERVICE_UNAVAILABLE },
      );
    }
    const claim = await claimSellerLabelPurchase({
      actorUserId: actor.id, orderId, rateObjectId: selectedRateId,
    });
    if (claim.outcome === "unauthorized") return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    if (claim.outcome === "conflict") return conflictResponse(claim.reason);

    let transaction: ShippoTransaction;
    try {
      transaction = await shippoRequest<ShippoTransaction>("/transactions/", {
        method: "POST",
        body: JSON.stringify({
          rate: claim.rateObjectId,
          label_file_type: "PDF",
          async: false,
          metadata: claim.claimId,
        }),
      });
    } catch (error) {
      await finalizeSellerLabelProviderResult({
        actorUserId: actor.id, orderId, claimId: claim.claimId,
        claimGeneration: claim.claimGeneration, outcome: "AMBIGUOUS",
        errorSummary: labelClawbackErrorMessage(error),
      });
      Sentry.captureException(error, {
        level: "warning", tags: { source: "shippo_label_purchase_ambiguous" },
        extra: { orderId, claimId: claim.claimId },
      });
      return privateJson({ error: "Shippo label status is unclear. Support must reconcile it before retrying." }, { status: HTTP_STATUS.BAD_GATEWAY });
    }

    const testMode = shippoCredentialTestMode();
    if (!transaction
      || transaction.test !== testMode
      || (transaction.status === "ERROR" && (
        !isDefinitiveLabelRejection(transaction, claim)
        || (typeof transaction.rate === "object" && !consistentShippoRate(transaction.rate, claim, testMode))
      ))
      || transaction.metadata !== claim.claimId
      || !isShippoObjectId(transaction.object_id)
      || !matchesShippoRateId(transaction.rate, claim.rateObjectId)) {
      const modeError = new TypeError(
        "Shippo label result did not match the configured mode or claim",
      );
      await finalizeSellerLabelProviderResult({
        actorUserId: actor.id, orderId, claimId: claim.claimId,
        claimGeneration: claim.claimGeneration, outcome: "AMBIGUOUS",
        errorSummary: labelClawbackErrorMessage(modeError),
      });
      Sentry.captureException(modeError, {
        tags: { source: "shippo_label_mode_mismatch" },
        extra: { orderId, claimId: claim.claimId },
      });
      return privateJson({ error: "Shippo label status is unclear. Support must reconcile it before retrying." }, { status: HTTP_STATUS.BAD_GATEWAY });
    }

    const providerOutcome = classifyShippoTransactionStatus(transaction.status);
    if (providerOutcome !== "SUCCESS") {
      const providerRecord = await finalizeSellerLabelProviderResult({
        actorUserId: actor.id, orderId, claimId: claim.claimId,
        claimGeneration: claim.claimGeneration, outcome: providerOutcome,
        transactionId: providerOutcome === "REJECTED" ? transaction.object_id : null,
        errorSummary: providerOutcome === "REJECTED"
          ? "Carrier rejected this label"
          : "Carrier returned an unresolved transaction",
      });
      if (providerOutcome === "AMBIGUOUS") {
        const statusError = new TypeError(
          "Shippo label returned a nonterminal or unknown transaction status",
        );
        Sentry.captureException(statusError, {
          level: "warning",
          tags: { source: "shippo_label_nonterminal_status" },
          extra: { orderId, claimId: claim.claimId, status: transaction.status ?? null },
        });
        return privateJson(
          { error: "Shippo label status is unclear. Support must reconcile it before retrying." },
          { status: HTTP_STATUS.BAD_GATEWAY },
        );
      }
      if (providerOutcome === "REJECTED" && providerRecord.outcome === "released" && providerRecord.orderId === orderId) {
        return privateJson(
          {
            code: "LABEL_DECLINED", orderId,
            error: "The carrier declined this label. Check the order before requesting fresh rates.",
          },
          { status: HTTP_STATUS.BAD_GATEWAY },
        );
      }
      Sentry.captureException(new Error("Could not confirm rejected label release"), {
        level: "warning",
        tags: { source: "shippo_label_rejection_record" },
        extra: { orderId, claimId: claim.claimId, outcome: providerRecord.outcome },
      });
      return privateJson(
        { error: "Shippo label status is unclear. Support must reconcile it before retrying." },
        { status: HTTP_STATUS.BAD_GATEWAY },
      );
    }

    let recorded;
    try {
      const rate = await currentShippoRate(claim, transaction.rate, true);
      if (!rate) throw new TypeError("Shippo transaction did not verify the fixed rate");
      const amountCents = safeProviderShippingCents(rate.amount);
      const normalizedCurrency = rate.currency == null
        ? null
        : normalizeShippoRateCurrency(rate.currency);
      const transactionId = transaction.object_id;
      const labelUrl = transaction.label_url;
      const carrier = rate.provider?.trim() || null;
      if (!transactionId || !isValidProviderLabelUrl(labelUrl)
        || !carrier || amountCents !== claim.amountCents
        || normalizedCurrency !== claim.currency) {
        throw new TypeError("Shippo label result did not match the fixed claim");
      }
      recorded = await finalizeSellerLabelProviderResult({
        actorUserId: actor.id, orderId, claimId: claim.claimId,
        claimGeneration: claim.claimGeneration, outcome: "SUCCESS",
        transactionId, labelUrl, rateObjectId: claim.rateObjectId,
        amountCents, currency: normalizedCurrency,
        carrier,
        trackingNumber: providerTrackingNumber(transaction.tracking_number),
      });
      if (recorded.outcome !== "recorded") {
        throw new TypeError("Recorded Order label changed state unexpectedly");
      }
    } catch (error) {
      await finalizeSellerLabelProviderResult({
        actorUserId: actor.id, orderId, claimId: claim.claimId,
        claimGeneration: claim.claimGeneration, outcome: "AMBIGUOUS",
        errorSummary: labelClawbackErrorMessage(error),
      }).catch((recordError) => Sentry.captureException(recordError, {
        tags: { source: "shippo_label_ambiguous_record_failed" }, extra: { orderId, claimId: claim.claimId },
      }));
      Sentry.captureException(error, {
        tags: { source: "shippo_label_success_validation" }, extra: { orderId, claimId: claim.claimId },
      });
      return privateJson({ error: "Shippo returned a label that could not be verified. Support must reconcile it." }, { status: HTTP_STATUS.BAD_GATEWAY });
    }

    // Once committed, the label stays purchased even if the postage deduction
    // needs reconciliation. Never send a second result to the label recorder.
    if (recorded.clawbackStatus === "RETRYING" && recorded.stripeTransferId) {
      try {
        const { finalized, providerFailed, errorSummary } = await settleLabelClawback(
          { ...recorded, stripeTransferId: recorded.stripeTransferId }, stripe, finalizeLabelClawback,
        );
        if (providerFailed) {
          Sentry.captureException(new Error(errorSummary), {
            tags: { source: "label_cost_clawback" }, extra: { orderId, claimId: recorded.claimId },
          });
        }
        if (finalized.outcome !== "finalized" && finalized.outcome !== "recorded_failure") {
          throw new Error("Label reversal acknowledgement changed claim state");
        }
      } catch {
        Sentry.captureException(new Error("Could not confirm the postage deduction record"), {
          tags: { source: "label_cost_clawback_acknowledgement" }, extra: { orderId, claimId: recorded.claimId },
        });
      }
    }

    return privateJson({ ok: true, order: {
      id: recorded.orderId, labelStatus: "PURCHASED",
      labelCarrier: recorded.carrier, labelTrackingNumber: recorded.trackingNumber,
      labelPurchasedAt: recorded.labelPurchasedAt,
      fulfillmentStatus: recorded.fulfillmentStatus,
    } });
  } catch (error) {
    logServerError(error, { source: "label_purchase_route" });
    return privateJson({ error: "Server error" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
  }
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { userId: clerkId } = await auth();
    if (!clerkId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
    const actor = await loadActorByClerkId(clerkId);
    if (isAccountAccessError(actor)) {
      return privateJson({ error: actor.message, code: actor.code }, { status: actor.status });
    }
    const { success, reset } = await safeRateLimit(labelDownloadRatelimit, actor.id);
    if (!success) return privateResponse(rateLimitResponse(reset, "Too many label downloads."));

    const { id: orderId } = await params;
    const selection = { actorUserId: actor.id, orderId };
    const proof = await sellerLabelDownload(selection);
    if (proof.outcome === "unauthorized") return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    if (proof.outcome === "conflict") return conflictResponse(proof.reason);

    const transaction = await shippoRequest<ShippoTransaction>(
      `/transactions/${encodeURIComponent(proof.transactionId)}`,
    );
    const unavailable = () => privateJson(
      { error: "The label could not be verified with Shippo." },
      { status: HTTP_STATUS.BAD_GATEWAY },
    );
    if (transaction.status !== "SUCCESS"
      || transaction.test !== shippoCredentialTestMode()
      || transaction.object_id !== proof.transactionId
      || !isValidProviderLabelUrl(transaction.label_url)) {
      return unavailable();
    }
    const rate = await currentShippoRate(proof, transaction.rate, false);
    if (!rate) return unavailable();
    const normalizedCurrency = rate.currency == null
      ? null
      : normalizeShippoRateCurrency(rate.currency);
    if (safeProviderShippingCents(rate.amount) !== proof.amountCents
      || normalizedCurrency !== proof.currency) {
      return unavailable();
    }
    // A refund, void or privacy purge may commit during either carrier read.
    const current = await sellerLabelDownload(selection);
    if (current.outcome !== "ready" || current.orderId !== proof.orderId
      || current.transactionId !== proof.transactionId || current.rateObjectId !== proof.rateObjectId
      || current.amountCents !== proof.amountCents || current.currency !== proof.currency) {
      return conflictResponse("label_unavailable");
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: transaction.label_url,
        "Cache-Control": "private, no-store, max-age=0",
        Pragma: "no-cache",
      },
    });
  } catch (error) {
    logServerError(error, { source: "label_download_route" });
    return privateJson({ error: "Server error" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
  }
}
