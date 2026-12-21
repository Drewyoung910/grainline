import type Stripe from "stripe";
import { calculateCheckoutAmounts } from "./checkoutAmounts.ts";

type RefundResolution = "FULL" | "PARTIAL" | "REFUND_FULL" | "REFUND_PARTIAL";
type CreatedRefund = Pick<Stripe.Refund, "id" | "status"> & {
  transfer_reversal?: Stripe.Refund["transfer_reversal"];
};
type RefundCreator = (
  params: Stripe.RefundCreateParams,
  requestOptions: { idempotencyKey: string },
) => Promise<CreatedRefund>;

type MarketplaceRefundOptions = {
  paymentIntentId: string;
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

// Stripe answered, and the refund did not happen. Unlike a dropped connection,
// retrying the same request cannot change that.
export class StripeRefundTerminalStatusError extends Error {}

function assertCreatedRefundUsable(refund: CreatedRefund) {
  if (refund.status === "failed" || refund.status === "canceled") {
    throw new StripeRefundTerminalStatusError(
      `Stripe refund ${refund.id} returned ${refund.status} status.`,
    );
  }
}

function refundNeedsManualFollowUp(refund: CreatedRefund) {
  return refund.status === "pending" || refund.status === "requires_action";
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

// These names are part of the Stripe idempotency key and the persisted
// evidence. Creation and recovery must derive them from the same inputs.
export function marketplaceRefundPlan(
  opts: Pick<MarketplaceRefundOptions, "itemsSubtotalCents" | "shippingAmountCents" |
    "giftWrappingPriceCents" | "canReverseTransfer">,
  resolution: RefundResolution,
) {
  const sellerPortionCents = Math.max(
    0,
    opts.itemsSubtotalCents +
      opts.shippingAmountCents +
      (opts.giftWrappingPriceCents ?? 0),
  );
  const isFullRefund = resolution === "FULL" || resolution === "REFUND_FULL";
  const component = !opts.canReverseTransfer ? "platform"
    : !isFullRefund ? "seller"
    : sellerPortionCents === 0 ? "tax-only" : "full";
  return { component, sellerPortionCents };
}

export async function createMarketplaceRefundWithCreator(
  opts: MarketplaceRefundOptions,
  createStripeRefund: RefundCreator,
) {
  if (opts.amountCents <= 0) {
    throw new Error("Refund amount must be positive.");
  }

  const { component, sellerPortionCents } = marketplaceRefundPlan(opts, opts.resolution);
  const taxAmountCents = Math.max(0, opts.taxAmountCents);
  const maxRefundCents = sellerPortionCents + taxAmountCents;
  const originalTransferAmountCents = calculateCheckoutAmounts({
    itemsSubtotalCents: opts.itemsSubtotalCents,
    shippingAmountCents: opts.shippingAmountCents,
    giftWrapCents: opts.giftWrappingPriceCents ?? 0,
  }).sellerTransferAmountCents;
  if (opts.amountCents > maxRefundCents) {
    throw new Error("Refund amount exceeds order total.");
  }
  assertRefundIdempotencyKeyBase(opts.idempotencyKeyBase, opts);

  const reverse = component === "full" || component === "seller";
  const metadata = refundClaimMetadata(opts, component);
  const refund = await createStripeRefund({
    payment_intent: opts.paymentIntentId,
    amount: opts.amountCents,
    ...(reverse ? { reverse_transfer: true, expand: ["transfer_reversal"] } : {}),
    ...(opts.reason ? { reason: opts.reason } : {}),
    ...(metadata ? { metadata } : {}),
  }, {
    idempotencyKey: `${opts.idempotencyKeyBase}:${component}`,
  });
  assertCreatedRefundUsable(refund);

  return {
    primaryRefundId: refund.id,
    refundIds: [refund.id],
    refundStatuses: [refund.status ?? null],
    requiresManualFollowUp: refundNeedsManualFollowUp(refund),
    sellerPortionCents: component === "seller" ? opts.amountCents : reverse ? sellerPortionCents : 0,
    taxAmountCents: component === "seller" ? 0 : taxAmountCents,
    accountingEvidence: transferReversalEvidence({
      refund,
      expectedTransferReversal: reverse,
      buyerRefundAmountCents: opts.amountCents,
      chargeAmountCents: maxRefundCents,
      originalTransferAmountCents,
    }),
    // A partial seller refund does not itself prove the exact transfer amount
    // that should have been reversed. Keep it visible for reconciliation until
    // the provider evidence is compared with an independently derived amount.
    requiresManualTransferReconciliation:
      component === "platform" || component === "seller",
    usedPlatformOnly: !reverse,
  };
}

export async function createMarketplaceRefund(opts: MarketplaceRefundOptions) {
  const { stripe } = await import("@/lib/stripe");
  return createMarketplaceRefundWithCreator(opts, (params, requestOptions) =>
    stripe.refunds.create(params, requestOptions),
  );
}
