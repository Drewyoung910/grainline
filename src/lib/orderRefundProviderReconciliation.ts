import { createHash } from "node:crypto";
import type Stripe from "stripe";
import { canonicalRefund, scanRefundProvider, type RefundProviderClient } from "./refundProviderScan.ts";
import {
  createMarketplaceRefund,
  StripeRefundEvidenceError,
  type OrderRefundClaimProviderMetadata,
} from "./marketplaceRefunds.ts";
import type { OrderRefundClaim } from "./orderRefundClaimAuthority.ts";
import { isDefinitiveStripeRefundRejection } from "./stripeRefundProviderErrors.ts";

type RefundClockClient = Pick<import("@prisma/client").PrismaClient, "$queryRaw">;

const SAFE_IDEMPOTENCY_RETRY_MS = 23 * 60 * 60 * 1000;

export class OrderRefundProviderReconciliationRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrderRefundProviderReconciliationRequiredError";
  }
}

export function isOrderRefundProviderReconciliationRequiredError(
  error: unknown,
): error is OrderRefundProviderReconciliationRequiredError {
  return error instanceof OrderRefundProviderReconciliationRequiredError;
}

export type OrderRefundProviderDisposition =
  | "ABSENT"
  | "USABLE_REFUND"
  | "TERMINAL_NO_EFFECT";

export type OrderRefundProviderInspection = {
  disposition: OrderRefundProviderDisposition;
  inspectedAtSeconds: number;
  providerEvidenceSha256: string;
  // Same canonical evidence without the scan clock, only for a second staff check.
  reviewDigest?: string;
  providerResult: {
    primaryRefundId: string;
    refundIds: string[];
    refundStatuses: Array<string | null>;
    accountingEvidence: {
      transferReversalId: string | null;
      transferReversalAmountCents: number | null;
    };
  } | null;
};

function claimMetadata(claim: OrderRefundClaim) {
  return {
    claimId: claim.claimId,
    claimGeneration: claim.claimGeneration,
    source: claim.source,
  } satisfies OrderRefundClaimProviderMetadata;
}

function metadataMatchesClaim(
  metadata: Stripe.Metadata | null,
  claim: OrderRefundClaim,
) {
  return Boolean(
    metadata
      && metadata.grainline_refund_claim_id === claim.claimId
      && metadata.grainline_refund_claim_generation
        === claim.claimGeneration.toString()
      && metadata.grainline_refund_claim_source === claim.source
      && metadata.grainline_refund_idempotency_scope
        === claim.idempotencyScope,
  );
}

function providerEvidenceSha256(input: {
  claim: OrderRefundClaim;
  inspectedAtSeconds: number;
  scannedPageCount: number;
  scannedObjectCount: number;
  scannedRefunds: Stripe.Refund[];
  retrievedMatch: Stripe.Refund | null;
}) {
  const canonical = {
    claimId: input.claim.claimId,
    claimGeneration: input.claim.claimGeneration.toString(),
    idempotencyScope: input.claim.idempotencyScope,
    inspectedAtSeconds: input.inspectedAtSeconds,
    scanComplete: true,
    scannedPageCount: input.scannedPageCount,
    scannedObjectCount: input.scannedObjectCount,
    scannedRefunds: input.scannedRefunds
      .map(canonicalRefund)
      .sort((a, b) => a.id.localeCompare(b.id)),
    retrievedMatch: input.retrievedMatch
      ? canonicalRefund(input.retrievedMatch)
      : null,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function providerResult(refund: Stripe.Refund) {
  const reversal = refund.transfer_reversal;
  return {
    primaryRefundId: refund.id,
    refundIds: [refund.id],
    refundStatuses: [refund.status ?? null],
    accountingEvidence: {
      transferReversalId:
        typeof reversal === "string" ? reversal : reversal?.id ?? null,
      transferReversalAmountCents:
        typeof reversal === "object" && reversal ? reversal.amount : null,
    },
  };
}

export async function inspectOrderRefundProviderEffect(
  claim: OrderRefundClaim,
  options: {
    client?: RefundProviderClient;
    forStaffReview?: boolean;
    conflictClient?: RefundClockClient;
    now?: Date;
    providerAuthorizedAtSeconds: number;
  },
): Promise<OrderRefundProviderInspection> {
  if (
    !Number.isSafeInteger(options.providerAuthorizedAtSeconds)
    || options.providerAuthorizedAtSeconds < 1
  ) {
    throw new TypeError("Order refund provider inspection requires the database provider clock");
  }
  const { conflictClient } = options;
  const client = options.client ?? (await import("@/lib/stripe")).stripe.refunds;
  const inspectedAtSeconds = Math.floor(
    (options.now ?? new Date()).getTime() / 1000,
  );
  const scan = await scanRefundProvider(
    client,
    claim,
    options.providerAuthorizedAtSeconds,
    metadata => metadataMatchesClaim(metadata, claim),
    OrderRefundProviderReconciliationRequiredError,
    false,
    conflictClient ? async () => conflictClient
      : options.client ? undefined : async () => (await import("@/lib/db")).prisma,
  );
  const digest = providerEvidenceSha256({ claim, inspectedAtSeconds, ...scan });
  const reviewDigest = options.forStaffReview
    ? providerEvidenceSha256({ claim, inspectedAtSeconds: 0, ...scan })
    : undefined;
  const retrieved = scan.retrievedMatch;
  if (!retrieved) {
    return {
      disposition: "ABSENT",
      inspectedAtSeconds,
      providerEvidenceSha256: digest,
      ...(reviewDigest && { reviewDigest }),
      providerResult: null,
    };
  }
  if (retrieved.status === "failed" || retrieved.status === "canceled") {
    return {
      disposition: "TERMINAL_NO_EFFECT",
      inspectedAtSeconds,
      providerEvidenceSha256: digest,
      ...(reviewDigest && { reviewDigest }),
      providerResult: null,
    };
  }
  if (
    retrieved.status !== null
    && !["pending", "requires_action", "succeeded"].includes(
      retrieved.status,
    )
  ) {
    throw new OrderRefundProviderReconciliationRequiredError(
      "Stripe refund claim has an unsupported provider status",
    );
  }
  return {
    disposition: "USABLE_REFUND",
    inspectedAtSeconds,
    providerEvidenceSha256: digest,
    ...(reviewDigest && { reviewDigest }),
    providerResult: providerResult(retrieved),
  };
}

async function activeClaimProviderAuthorizedAt(
  claim: OrderRefundClaim,
  forCreation = false,
  client?: RefundClockClient,
  reconciliationId?: string,
) {
  const prisma = client ?? (await import("@/lib/db")).prisma;
  const rows = await prisma.$queryRaw<Array<{
    provider_authorized_at: Date;
    creation_allowed: boolean;
  }>>`
    SELECT provider_authorized_at, CASE WHEN ${forCreation}::boolean
      THEN public.grainline_refund_create_allowed(
        ${claim.claimId}::text, ${claim.idempotencyScope}::text, ${reconciliationId ?? null}::text
      )
      ELSE false END AS creation_allowed
      FROM public.grainline_order_refund_claim_provider_clock(
        ${claim.claimId},
        ${claim.claimGeneration},
        ${claim.source},
        ${claim.sourceId},
        ${claim.sourceGeneration},
        ${claim.idempotencyScope}
      )
  `;
  if (
    rows.length !== 1
    || !(rows[0]?.provider_authorized_at instanceof Date)
    || Number.isNaN(rows[0].provider_authorized_at.getTime())
  ) {
    throw new Error("Order refund claim provider clock is no longer active");
  }
  if (forCreation && rows[0].creation_allowed !== true) {
    throw new OrderRefundProviderReconciliationRequiredError(
      "Payment evidence changed. Review the original claim before issuing a refund.",
    );
  }
  return rows[0].provider_authorized_at;
}

export async function resolveOrderRefundProviderOutcome(
  claim: OrderRefundClaim,
  options: {
    createRefund?: typeof createMarketplaceRefund;
    clockClient?: RefundClockClient;
    reconciliationId?: string;
  } = {},
) {
  if (claim.action === "replay") {
    const authorizedAt = await activeClaimProviderAuthorizedAt(claim, false, options.clockClient);
    const inspection = await inspectOrderRefundProviderEffect(claim, {
      providerAuthorizedAtSeconds: Math.floor(authorizedAt.getTime() / 1000),
      conflictClient: options.clockClient,
    });
    if (inspection.disposition === "USABLE_REFUND") {
      return inspection.providerResult!;
    }
    if (inspection.disposition === "TERMINAL_NO_EFFECT") {
      throw new OrderRefundProviderReconciliationRequiredError(
        "Stripe refund claim ended without a usable refund; staff reconciliation is required",
      );
    }
    if (Date.now() - authorizedAt.getTime() >= SAFE_IDEMPOTENCY_RETRY_MS) {
      throw new OrderRefundProviderReconciliationRequiredError(
        "Stripe refund claim exceeded the safe idempotency retry window; staff reconciliation is required",
      );
    }
  }

  // The provider scan may have raced a signed update. Only a create needs
  // this second read. Recording a discovered refund stays possible.
  const current = await activeClaimProviderAuthorizedAt(claim, true, options.clockClient, options.reconciliationId);
  if (Date.now() - current.getTime() >= SAFE_IDEMPOTENCY_RETRY_MS) {
    throw new OrderRefundProviderReconciliationRequiredError("Refund authorization expired before creation");
  }
  try {
    return await (options.createRefund ?? createMarketplaceRefund)({
      paymentIntentId: claim.paymentIntentId,
      currency: claim.currency,
      resolution: "FULL",
      amountCents: claim.refundAmountCents,
      itemsSubtotalCents: claim.itemsSubtotalCents,
      shippingAmountCents: claim.shippingAmountCents,
      giftWrappingPriceCents: claim.giftWrappingPriceCents,
      taxAmountCents: claim.taxAmountCents,
      canReverseTransfer: claim.canReverseTransfer,
      idempotencyKeyBase: claim.idempotencyScope,
      claimMetadata: claimMetadata(claim),
    });
  } catch (error) {
    if (error instanceof StripeRefundEvidenceError) {
      throw new OrderRefundProviderReconciliationRequiredError(
        "Refund response requires reconciliation before another attempt",
      );
    }
    if (isDefinitiveStripeRefundRejection(error)) {
      throw new OrderRefundProviderReconciliationRequiredError(
        "Stripe definitively rejected the refund request; staff reconciliation is required",
      );
    }
    throw error;
  }
}
