import { PACKAGE_FULFILLMENT } from "@/lib/shipping-token";
import { auth } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import { prisma } from "@/lib/db";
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
import { consistentShippoRate, isDefinitiveLabelRejection, matchesShippoRateId, providerTrackingNumber, type ShippoRateEvidence } from "@/lib/shippoRateEvidence";
import { sanitizeShippoProviderErrorBody } from "@/lib/shippoErrorSanitize";
import {
  classifyShippoTransactionStatus,
  normalizeShippoRateCurrency,
  shippoCredentialTestMode,
  shippoRequest,
  shippoRatesMultiPiece,
} from "@/lib/shippo";
import {
  isPickupRateObjectId,
  isShippoObjectId,
  isQuoteOnlyRateObjectId,
  MAX_PROVIDER_SHIPPING_CENTS,
  safeProviderShippingCents,
} from "@/lib/shippingQuoteState";
import { stripe } from "@/lib/stripe";

const LabelSchema = z.object({
  packageId: z.uuid().optional(),
  // Display preference only. Never use this to authorize or price a purchase.
  preferredService: z.string().max(400).optional(),
  rateObjectId: z.string().min(1).max(255).optional().nullable(),
  expectedAmountCents: z.number().int().min(0).max(MAX_PROVIDER_SHIPPING_CENTS).optional(),
});

class LabelPriceChanged extends Error {}

export const runtime = "nodejs";
export const maxDuration = 60;

type ShippoTransaction = {
  metadata?: string | null;
  test?: boolean | null;
  status?: string | null;
  messages?: { text?: string | null }[];
  object_id?: string | null;
  label_url?: string | null;
  tracking_number?: string | null;
  rate?: string | ShippoRateEvidence | null;
};

const LABEL_PURCHASE_BODY_MAX_BYTES = 16 * 1024;

function isPurchasableRateObjectId(value: string | null | undefined): value is string {
  return Boolean(
    isShippoObjectId(value) && value !== "fallback" && !isPickupRateObjectId(value) && !isQuoteOnlyRateObjectId(value),
  );
}

function prioritizeAndTrim(rates: FixedLabelRate[], preferredService?: string): FixedLabelRate[] {
  const max = 4;
  const sorted = [...rates].sort((left, right) =>
    left.amountCents - right.amountCents
    || (left.estDays ?? 999) - (right.estDays ?? 999));
  const seen = new Set<string>();
  const selected: FixedLabelRate[] = [];
  for (const rate of sorted) {
    const key = `${(rate.carrier || "").toLowerCase()}|${(rate.service || rate.label).toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (selected.length < max) {
      selected.push(rate);
      if (selected.length === max && (!preferredService || selected.some(choice => choice.label === preferredService))) break;
    } else if (rate.label === preferredService) {
      // Preserve the three cheapest services and the existing four-rate limit.
      selected[max - 1] = rate;
      break;
    }
  }
  return selected;
}

function conflictResponse(reason: OrderLabelConflictReason) {
  switch (reason) {
    case "refunded":
      return privateJson({ error: "A refund is holding this shipment." }, { status: HTTP_STATUS.CONFLICT });
    case "unpaid":
    case "state_changed":
      return privateJson({ error: "Order state changed. Refresh and try again." }, { status: HTTP_STATUS.CONFLICT });
    case "label_purchased":
      return privateJson({ checkLabelStatus: true, alreadyPurchased: true, error: "A label has already been purchased. Refresh the order to download it." }, { status: HTTP_STATUS.CONFLICT });
    case "open_dispute":
      return privateJson({ error: "Resolve the open payment dispute before purchasing a label." }, { status: HTTP_STATUS.CONFLICT });
    case "active_case":
      return privateJson({ error: "Resolve the active case before purchasing a label." }, { status: HTTP_STATUS.CONFLICT });
    case "seller_deauthorized":
      return privateJson({ error: "Restore this shop's payout authorization before purchasing a label." }, { status: HTTP_STATUS.CONFLICT });
    case "label_claim_active":
      return privateJson({ checkLabelStatus: true, error: "This label purchase is already being reconciled. Contact support before retrying." }, { status: HTTP_STATUS.CONFLICT });
    case "address_missing":
      return privateJson({ canRequote: true, error: "The shipping address, ship-from address, or sender phone is incomplete." }, { status: HTTP_STATUS.CONFLICT });
    case "package_missing":
      return privateJson({ canRequote: true, error: "Package dimensions and weight are required before purchasing a label." }, { status: HTTP_STATUS.CONFLICT });
    case "rate_required":
    case "rate_expired":
      return privateJson({ canRequote: true, error: "Shipping rate expired. Request a current quote." }, { status: HTTP_STATUS.CONFLICT });
    case "stale_claim":
      return privateJson({ checkLabelStatus: true, error: "The label purchase changed. Refresh the order to check it." }, { status: HTTP_STATUS.CONFLICT });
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
    if (embedded.amount != null && embedded.currency && (!requireCarrier || embedded.provider)) return embedded;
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

    if (payload.packageId && PACKAGE_FULFILLMENT !== true) return conflictResponse("state_changed");
    const preflight = await sellerLabelPreflight({ actorUserId: actor.id, orderId });
    if (preflight.outcome === "unauthorized") {
      return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    }
    if (preflight.outcome === "conflict") return conflictResponse(preflight.reason);

    if (preflight.packageId !== payload.packageId) return conflictResponse("state_changed");
    const selectedRateId = payload.rateObjectId ?? null;
    // After a rejected purchase the stored ID can belong to the seller's
    // last label while the order amount still belongs to the buyer's quote.
    // Only an explicit selection can claim a priced, unexpired label rate.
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
      }), payload.preferredService);
      if (!shipmentId || fixedRates.length === 0) {
        return privateJson({ error: "No current shipping label rates are available." }, { status: HTTP_STATUS.BAD_GATEWAY });
      }
      const stored = await replaceSellerLabelQuote({
        actorUserId: actor.id, orderId, shipmentId,
        rates: preflight.packageId ? fixedRates.map(rate => ({ ...rate, packageId: preflight.packageId })) : fixedRates,
      });
      if (stored.outcome === "unauthorized") return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
      if (stored.outcome === "conflict") return conflictResponse(stored.reason);
      return privateJson({
        requiresRateSelection: true,
        orderId, packageId: preflight.packageId ?? null,
        rates: fixedRates,
        parcel: {
          source: preflight.packageSource,
          weightGrams: preflight.packageWeightGrams,
          lengthCm: preflight.packageLengthCm,
          widthCm: preflight.packageWidthCm,
          heightCm: preflight.packageHeightCm,
        },
      }, { status: 202 });
    }

    if (!isPurchasableRateObjectId(selectedRateId)) {
      return privateJson({ error: "Invalid label rate. Get fresh rates and choose again." }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    const { expectedAmountCents } = payload;
    if (expectedAmountCents === undefined) {
      return privateJson({ error: "Reload this page to review the current label price before purchasing." }, { status: HTTP_STATUS.CONFLICT });
    }
    const purchaseLimit = await safeRateLimit(labelPurchaseRatelimit, actor.id);
    if (!purchaseLimit.success) {
      return privateResponse(rateLimitResponse(purchaseLimit.reset, "Too many label purchase attempts."));
    }
    // A configuration error must stop before the durable claim or carrier call.
    const testMode = shippoCredentialTestMode();
    // A second tab can replace the quote. Check the locked price before
    // committing PROVIDER_PENDING. Shippo must stay outside this transaction.
    const claim = await prisma.$transaction(async tx => {
      const result = await claimSellerLabelPurchase({
        actorUserId: actor.id, orderId, rateObjectId: selectedRateId,
      }, tx);
      if (result.outcome === "claimed" && (result.amountCents !== expectedAmountCents ||
        result.currency !== preflight.currency)) {
        throw new LabelPriceChanged();
      }
      return result;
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
      return privateJson({ checkLabelStatus: true, error: "Shippo label status is unclear. Support must reconcile it before retrying." }, { status: HTTP_STATUS.BAD_GATEWAY });
    }

    // Match the same claim and transaction identity required by recovery.
    // An unbound receipt cannot authorize a deduction or unlock another buy.
    if (!transaction || transaction.test !== testMode
      || (transaction.status === "ERROR" && !isDefinitiveLabelRejection(transaction, claim))
      || transaction.metadata !== claim.claimId || !isShippoObjectId(transaction.object_id)
      || (typeof transaction.rate === "string" && !matchesShippoRateId(transaction.rate, claim.rateObjectId))
      || (transaction.rate != null && typeof transaction.rate !== "string"
        && !consistentShippoRate(transaction.rate, claim, transaction.test))) {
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
      return privateJson({ checkLabelStatus: true, error: "Shippo label status is unclear. Support must reconcile it before retrying." }, { status: HTTP_STATUS.BAD_GATEWAY });
    }

    const providerOutcome = classifyShippoTransactionStatus(transaction.status);
    if (providerOutcome !== "SUCCESS") {
      const providerMessage = Array.isArray(transaction.messages)
        ? transaction.messages.flatMap(message => typeof message?.text === "string" ? [message.text] : []).join("; ")
        : "";
      const settlement = await finalizeSellerLabelProviderResult({
        actorUserId: actor.id, orderId, claimId: claim.claimId,
        claimGeneration: claim.claimGeneration, outcome: providerOutcome,
        errorSummary: providerOutcome === "AMBIGUOUS"
          ? "Shippo transaction status unclear" : "Shippo rejected label purchase",
      });
      if (providerOutcome === "AMBIGUOUS" || settlement.outcome !== "released") {
        const statusError = new TypeError(
          "Label purchase did not reach a confirmed release",
        );
        Sentry.captureException(statusError, {
          level: "warning",
          tags: { source: "shippo_label_nonterminal_status" },
          extra: { orderId, claimId: claim.claimId },
        });
        return privateJson(
          { checkLabelStatus: true, error: "Shippo label status is unclear. Support must reconcile it before retrying." },
          { status: HTTP_STATUS.BAD_GATEWAY },
        );
      }
      const detail = sanitizeShippoProviderErrorBody(
        providerMessage || "provider rejected the transaction",
      );
      return privateJson({ rejected: true, orderId, packageId: preflight.packageId ?? null, error: `Shippo label purchase failed: ${detail}` }, { status: HTTP_STATUS.BAD_GATEWAY });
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
      const labelUrl = transaction.label_url?.trim() || null;
      const carrier = rate.provider?.trim() || null;
      if (!isValidProviderLabelUrl(labelUrl)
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
      return privateJson({ checkLabelStatus: true, error: "Shippo returned a label that could not be verified. Support must reconcile it." }, { status: HTTP_STATUS.BAD_GATEWAY });
    }

    // The purchase is durable. A lost Stripe acknowledgement belongs to
    // the existing deduction worker, never to the Shippo purchase claim.
    if (recorded.clawbackStatus === "RETRYING" && recorded.stripeTransferId) {
      let followUp = false;
      try {
        const { finalized, providerFailed } = await settleLabelClawback(
          { ...recorded, stripeTransferId: recorded.stripeTransferId }, stripe, finalizeLabelClawback,
        );
        followUp = providerFailed || finalized.outcome !== "finalized";
      } catch {
        followUp = true;
      }
      if (followUp) {
        try {
          logServerError(new Error("Postage deduction needs follow-up"), {
            source: "label_cost_clawback", extra: { orderId, claimId: recorded.claimId },
          });
        } catch {
          // The durable claim remains recoverable even if reporting is down.
        }
      }
    }

    return privateJson({ ok: true, packageId: preflight.packageId ?? null, order: {
      id: recorded.orderId, labelStatus: "PURCHASED",
      labelCarrier: recorded.carrier, labelTrackingNumber: recorded.trackingNumber,
      labelPurchasedAt: recorded.labelPurchasedAt,
      fulfillmentStatus: recorded.fulfillmentStatus,
    } });
  } catch (error) {
    if (error instanceof LabelPriceChanged) {
      return privateJson({ canRequote: true, error: "The label price changed. Get fresh rates and choose again." }, { status: HTTP_STATUS.CONFLICT });
    }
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
    const requested = new URL(_req.url).searchParams.getAll("package");
    const parcel = requested[0];
    if (requested.length && (PACKAGE_FULFILLMENT !== true || requested.length !== 1 || !z.uuid().safeParse(parcel).success)) {
      return conflictResponse("label_unavailable");
    }
    const selection = { actorUserId: actor.id, orderId, ...(parcel ? { packageId: parcel } : {}) };
    const proof = await sellerLabelDownload(selection);
    if (proof.outcome === "unauthorized") return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    if (proof.outcome === "conflict") return conflictResponse(proof.reason);

    if (!isShippoObjectId(proof.transactionId) || !isShippoObjectId(proof.rateObjectId)) {
      return conflictResponse("label_unavailable");
    }
    const transaction = await shippoRequest<ShippoTransaction>(
      `/transactions/${encodeURIComponent(proof.transactionId)}`,
    );
    const unavailable = () => privateJson(
      { error: "The label could not be verified with Shippo." }, { status: HTTP_STATUS.BAD_GATEWAY },
    );
    if (transaction?.status !== "SUCCESS"
      || transaction.test !== shippoCredentialTestMode()
      || transaction.object_id !== proof.transactionId
      || !isValidProviderLabelUrl(transaction.label_url)) return unavailable();
    const rate = await currentShippoRate(proof, transaction.rate, false);
    if (!rate) return unavailable();
    const normalizedCurrency = rate.currency == null
      ? null
      : normalizeShippoRateCurrency(rate.currency);
    if (safeProviderShippingCents(rate.amount) !== proof.amountCents
      || normalizedCurrency !== proof.currency) return unavailable();
    // A void or retention purge can commit during either provider lookup.
    // Re-read the same selection without holding a database lock over HTTP.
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
