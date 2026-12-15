import type Stripe from "stripe";
import { calculateCheckoutAmounts } from "./checkoutAmounts.ts";

type RefundResolution = "FULL" | "PARTIAL" | "REFUND_FULL" | "REFUND_PARTIAL";
type CreatedRefund = Pick<Stripe.Refund,
  "id" | "object" | "created" | "status" | "payment_intent" | "currency" | "amount" | "transfer_reversal"
> & Partial<Pick<Stripe.Refund, "charge" | "metadata" | "failure_balance_transaction" | "failure_reason" | "source_transfer_reversal">>;
type RefundCreator = (
  params: Stripe.RefundCreateParams,
  requestOptions: { idempotencyKey: string },
) => Promise<CreatedRefund>;

type MarketplaceRefundOptions = {
  paymentIntentId: string;
  currency?: string;
  resolution: RefundResolution;
  amountCents: number;
  itemsSubtotalCents: number;
  shippingAmountCents: number;
  giftWrappingPriceCents: number | null;
  taxAmountCents: number;
  canReverseTransfer: boolean;
  idempotencyKeyBase: string;
  claimMetadata?: RefundClaimProviderMetadata;
  reason?: Stripe.RefundCreateParams.Reason;
};

export type OrderRefundClaimProviderMetadata = {
  claimId: string;
  claimGeneration: bigint;
  source: "SELLER" | "BLOCKED_CHECKOUT";
};

export type CaseRefundClaimProviderMetadata = {
  claimId: string;
  source: "CASE";
};

export type RefundClaimProviderMetadata =
  | OrderRefundClaimProviderMetadata
  | CaseRefundClaimProviderMetadata;

type RefundIdempotencyScope =
  | "seller-refund"
  | "case-resolve"
  | "blocked-checkout-refund";

const REFUND_IDEMPOTENCY_BASE_PATTERN =
  /^(?:seller-refund|case-resolve|blocked-checkout-refund):[A-Za-z0-9_-]+:(?:FULL|PARTIAL|REFUND_FULL|REFUND_PARTIAL):[1-9]\d*$/;

export function refundIdempotencyKeyBase({
  scope,
  id,
  resolution,
  amountCents,
}: {
  scope: RefundIdempotencyScope;
  id: string;
  resolution: RefundResolution;
  amountCents: number;
}) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error("Refund idempotency amount must be a positive integer.");
  }
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new Error("Refund idempotency id contains unsupported characters.");
  }
  return `${scope}:${id}:${resolution}:${amountCents}`;
}

function assertRefundIdempotencyKeyBase(
  value: string,
  opts: Pick<MarketplaceRefundOptions, "resolution" | "amountCents">,
) {
  if (!REFUND_IDEMPOTENCY_BASE_PATTERN.test(value)) {
    throw new Error(
      "Refund idempotency key base must include scope, id, resolution, and positive amount.",
    );
  }
  if (!value.endsWith(`:${opts.resolution}:${opts.amountCents}`)) {
    throw new Error(
      "Refund idempotency key base must match the refund resolution and amount.",
    );
  }
}

function refundClaimMetadata(
  opts: MarketplaceRefundOptions,
  component: string,
): Stripe.MetadataParam | undefined {
  const claim = opts.claimMetadata;
  if (!claim) return undefined;
  const expectedScope = claim.source === "SELLER"
    ? "seller-refund"
    : claim.source === "BLOCKED_CHECKOUT"
      ? "blocked-checkout-refund"
      : "case-resolve";
  const expectedIdPattern = claim.source === "CASE"
    ? /^case_resolution_claim_[0-9a-f-]{36}$/
    : /^order_refund_claim_[0-9a-f-]{36}$/;
  const claimGeneration = claim.source === "CASE"
    ? 1n
    : claim.claimGeneration;
  if (
    !expectedIdPattern.test(claim.claimId)
    || claimGeneration < 1n
    || !opts.idempotencyKeyBase.startsWith(
      `${expectedScope}:${claim.claimId}:`,
    )
  ) {
    throw new Error("Refund claim provider metadata is inconsistent.");
  }
  return {
    grainline_refund_claim_id: claim.claimId,
    grainline_refund_claim_generation: claimGeneration.toString(),
    grainline_refund_claim_source: claim.source,
    grainline_refund_idempotency_scope: opts.idempotencyKeyBase,
    grainline_refund_component: component,
  };
}

// Keep a provider response needing review distinct from a dropped connection.
export class StripeRefundEvidenceError extends Error {}
export class StripeRefundTerminalStatusError extends StripeRefundEvidenceError {}

// Every listed refund must belong to the payment, even rows that are
// unrelated to the current claim. Only an exact match can be recorded.
export function refundBelongsToPayment(
  refund: CreatedRefund,
  expected: { paymentIntentId: string; currency?: string },
) {
  const intent = refund?.payment_intent;
  const charge = refund?.charge;
  const chargeId = typeof charge === "string" ? charge : charge?.id;
  return refund?.object === "refund"
    && typeof refund.id === "string" && /^re_[a-zA-Z0-9]{1,217}$/.test(refund.id)
    && (typeof intent === "string" ? intent : intent?.id) === expected.paymentIntentId
    && (charge == null || (typeof chargeId === "string" && /^ch_[A-Za-z0-9]{1,252}$/.test(chargeId)))
    && Number.isSafeInteger(refund.created) && refund.created > 0
    && Number.isSafeInteger(refund.amount) && refund.amount > 0
    && typeof refund.currency === "string" && /^[a-zA-Z]{3}$/.test(refund.currency)
    && (expected.currency === undefined || refund.currency.toLowerCase() === expected.currency);
}

// A transfer can be returned as an ID or expanded. Never infer its amount.
export function refundMatchesAmountAndReversal(refund: CreatedRefund, amountCents: number) {
  const reversal = refund.transfer_reversal;
  const reversalId = typeof reversal === "string" ? reversal : reversal?.id;
  if (refund.amount !== amountCents
    || (reversal != null && (typeof reversalId !== "string" || !/^trr_[a-zA-Z0-9]{1,216}$/.test(reversalId)))
  ) return false;
  if (reversal == null || typeof reversal === "string") return true;
  const source = reversal.source_refund;
  return Number.isSafeInteger(reversal.amount)
    && reversal.amount >= 0 && reversal.amount <= amountCents
    && reversal.currency === refund.currency
    && (source == null || (typeof source === "string" ? source : source.id) === refund.id);
}

function assertCreatedRefundUsable(refund: CreatedRefund, opts: MarketplaceRefundOptions) {
  if (!refundBelongsToPayment(refund, opts) || !refundMatchesAmountAndReversal(refund, opts.amountCents)) {
    throw new StripeRefundEvidenceError("Stripe returned inconsistent refund evidence.");
  }
  if (refund.status === "failed" || refund.status === "canceled") {
    throw new StripeRefundTerminalStatusError(
      `Stripe refund ${refund.id} returned ${refund.status} status.`,
    );
  }
  if (refund.failure_balance_transaction != null || refund.failure_reason != null
    || refund.source_transfer_reversal != null) {
    throw new StripeRefundEvidenceError("Stripe refund requires balance or account reconciliation.");
  }
  if (refund.status !== null && !["pending", "requires_action", "succeeded"].includes(refund.status)) {
    throw new StripeRefundEvidenceError("Stripe returned an unsupported refund status.");
  }
}

export function refundNeedsManualFollowUp(refund: CreatedRefund) {
  return refund.status !== "succeeded";
}

function transferReversalEvidence({
  refund,
  expectedTransferReversal,
  buyerRefundAmountCents,
  chargeAmountCents,
  originalTransferAmountCents,
}: {
  refund: CreatedRefund;
  expectedTransferReversal: boolean;
  buyerRefundAmountCents: number;
  chargeAmountCents: number;
  originalTransferAmountCents: number;
}) {
  const reversal = refund.transfer_reversal ?? null;
  const transferReversalId =
    typeof reversal === "string" ? reversal : reversal?.id ?? null;
  const transferReversalAmountCents =
    typeof reversal === "object" && reversal ? reversal.amount : null;

  return {
    buyerRefundAmountCents,
    chargeAmountCents,
    originalTransferAmountCents,
    expectedTransferReversal,
    transferReversalId,
    transferReversalAmountCents,
    platformFundedRefundCents:
      transferReversalAmountCents == null
        ? expectedTransferReversal
          ? null
          : buyerRefundAmountCents
        : Math.max(0, buyerRefundAmountCents - transferReversalAmountCents),
  };
}

export async function createMarketplaceRefundWithCreator(
  opts: MarketplaceRefundOptions,
  createStripeRefund: RefundCreator,
) {
  if (opts.amountCents <= 0) {
    throw new Error("Refund amount must be positive.");
  }

  const sellerPortionCents = Math.max(
    0,
    opts.itemsSubtotalCents +
      opts.shippingAmountCents +
      (opts.giftWrappingPriceCents ?? 0),
  );
  const taxAmountCents = Math.max(0, opts.taxAmountCents);
  const maxRefundCents = sellerPortionCents + taxAmountCents;
  const originalTransferAmountCents = calculateCheckoutAmounts({
    itemsSubtotalCents: opts.itemsSubtotalCents,
    shippingAmountCents: opts.shippingAmountCents,
    giftWrapCents: opts.giftWrappingPriceCents ?? 0,
  }).sellerTransferAmountCents;
  const isFullRefund =
    opts.resolution === "FULL" || opts.resolution === "REFUND_FULL";
  if (opts.amountCents > maxRefundCents) {
    throw new Error("Refund amount exceeds order total.");
  }
  assertRefundIdempotencyKeyBase(opts.idempotencyKeyBase, opts);

  const createRefund = async (
    params: Stripe.RefundCreateParams,
    suffix: string,
  ) => {
    const metadata = refundClaimMetadata(opts, suffix);
    const refund = await createStripeRefund(
      metadata ? { ...params, metadata } : params,
      {
        idempotencyKey: `${opts.idempotencyKeyBase}:${suffix}`,
      },
    );
    assertCreatedRefundUsable(refund, opts);
    if (metadata && Object.entries(metadata).some(([key, value]) => refund.metadata?.[key] !== value)) {
      throw new StripeRefundEvidenceError("Refund response does not match the authorized claim.");
    }
    return refund;
  };

  if (!opts.canReverseTransfer) {
    const refund = await createRefund(
      {
        payment_intent: opts.paymentIntentId,
        amount: opts.amountCents,
        ...(opts.reason ? { reason: opts.reason } : {}),
      },
      "platform",
    );
    return {
      primaryRefundId: refund.id,
      refundIds: [refund.id],
      refundStatuses: [refund.status ?? null],
      requiresManualFollowUp: refundNeedsManualFollowUp(refund),
      sellerPortionCents: 0,
      taxAmountCents,
      accountingEvidence: transferReversalEvidence({
        refund,
        expectedTransferReversal: false,
        buyerRefundAmountCents: opts.amountCents,
        chargeAmountCents: maxRefundCents,
        originalTransferAmountCents,
      }),
      requiresManualTransferReconciliation: true,
      usedPlatformOnly: true,
    };
  }

  if (isFullRefund && sellerPortionCents === 0) {
    const refund = await createRefund(
      {
        payment_intent: opts.paymentIntentId,
        amount: opts.amountCents,
        ...(opts.reason ? { reason: opts.reason } : {}),
      },
      "tax-only",
    );

    return {
      primaryRefundId: refund.id,
      refundIds: [refund.id],
      refundStatuses: [refund.status ?? null],
      requiresManualFollowUp: refundNeedsManualFollowUp(refund),
      sellerPortionCents: 0,
      taxAmountCents,
      accountingEvidence: transferReversalEvidence({
        refund,
        expectedTransferReversal: false,
        buyerRefundAmountCents: opts.amountCents,
        chargeAmountCents: maxRefundCents,
        originalTransferAmountCents,
      }),
      requiresManualTransferReconciliation: false,
      usedPlatformOnly: true,
    };
  }

  if (isFullRefund) {
    const refund = await createRefund(
      {
        payment_intent: opts.paymentIntentId,
        amount: opts.amountCents,
        reverse_transfer: true,
        expand: ["transfer_reversal"],
        ...(opts.reason ? { reason: opts.reason } : {}),
      },
      "full",
    );

    return {
      primaryRefundId: refund.id,
      refundIds: [refund.id],
      refundStatuses: [refund.status ?? null],
      requiresManualFollowUp: refundNeedsManualFollowUp(refund),
      sellerPortionCents,
      taxAmountCents,
      accountingEvidence: transferReversalEvidence({
        refund,
        expectedTransferReversal: true,
        buyerRefundAmountCents: opts.amountCents,
        chargeAmountCents: maxRefundCents,
        originalTransferAmountCents,
      }),
      requiresManualTransferReconciliation: false,
      usedPlatformOnly: false,
    };
  }

  const refund = await createRefund(
    {
      payment_intent: opts.paymentIntentId,
      amount: opts.amountCents,
      reverse_transfer: true,
      expand: ["transfer_reversal"],
      ...(opts.reason ? { reason: opts.reason } : {}),
    },
    "seller",
  );

  return {
    primaryRefundId: refund.id,
    refundIds: [refund.id],
    refundStatuses: [refund.status ?? null],
    requiresManualFollowUp: refundNeedsManualFollowUp(refund),
    sellerPortionCents: opts.amountCents,
    taxAmountCents: 0,
    accountingEvidence: transferReversalEvidence({
      refund,
      expectedTransferReversal: true,
      buyerRefundAmountCents: opts.amountCents,
      chargeAmountCents: maxRefundCents,
      originalTransferAmountCents,
    }),
    requiresManualTransferReconciliation: false,
    usedPlatformOnly: false,
  };
}

export async function createMarketplaceRefund(opts: MarketplaceRefundOptions) {
  const { stripe } = await import("@/lib/stripe");
  return createMarketplaceRefundWithCreator(opts, (params, requestOptions) =>
    stripe.refunds.create(params, requestOptions),
  );
}
