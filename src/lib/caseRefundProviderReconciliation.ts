import { createHash } from "node:crypto";
import type Stripe from "stripe";
import { canonicalRefund, scanRefundProvider, type RefundProviderClient } from "./refundProviderScan.ts";
import type {
  PreparedCaseStaffResolution,
} from "./caseStaffResolutionAuthority.ts";
import { createMarketplaceRefund, refundNeedsManualFollowUp, StripeRefundEvidenceError } from "./marketplaceRefunds.ts";
import { isDefinitiveStripeRefundRejection } from "./stripeRefundProviderErrors.ts";

type RefundClockClient = Pick<import("@prisma/client").PrismaClient, "$queryRaw">;

const SAFE_IDEMPOTENCY_RETRY_MS = 23 * 60 * 60 * 1000;

export class CaseRefundProviderReconciliationRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CaseRefundProviderReconciliationRequiredError";
  }
}

export function isCaseRefundProviderReconciliationRequiredError(
  error: unknown,
): error is CaseRefundProviderReconciliationRequiredError {
  return error instanceof CaseRefundProviderReconciliationRequiredError;
}

export type CaseRefundProviderDisposition =
  | "ABSENT"
  | "USABLE_REFUND"
  | "TERMINAL_NO_EFFECT";

export type CaseRefundProviderResult = {
  primaryRefundId: string;
  refundIds: string[];
  refundStatuses: Array<string | null>;
  accountingEvidence: {
    transferReversalId: string | null;
    transferReversalAmountCents: number | null;
  };
  requiresManualTransferReconciliation: boolean;
  requiresManualFollowUp: boolean;
};

export type CaseRefundProviderInspection = {
  disposition: CaseRefundProviderDisposition;
  inspectedAtSeconds: number;
  providerEvidenceSha256: string;
  providerResult: CaseRefundProviderResult | null;
};

function requireRefundPrepared(
  prepared: PreparedCaseStaffResolution,
): asserts prepared is PreparedCaseStaffResolution & {
  resolution: "REFUND_FULL" | "REFUND_PARTIAL";
  refundAmountCents: number;
  idempotencyScope: string;
  paymentIntentId: string;
} {
  if (
    (prepared.resolution !== "REFUND_FULL"
      && prepared.resolution !== "REFUND_PARTIAL")
    || prepared.refundAmountCents === null
    || prepared.idempotencyScope === null
    || prepared.paymentIntentId === null
  ) {
    throw new TypeError("Case refund provider claim is incomplete");
  }
}

function metadataMatchesClaim(
  metadata: Stripe.Metadata | null,
  prepared: PreparedCaseStaffResolution,
) {
  return Boolean(
    metadata
      && metadata.grainline_refund_claim_id === prepared.claimId
      && metadata.grainline_refund_claim_generation === "1"
      && metadata.grainline_refund_claim_source === "CASE"
      && metadata.grainline_refund_idempotency_scope
        === prepared.idempotencyScope,
  );
}

function providerEvidenceSha256(input: {
  prepared: PreparedCaseStaffResolution;
  inspectedAtSeconds: number;
  scannedPageCount: number;
  scannedObjectCount: number;
  scannedRefunds: Stripe.Refund[];
  retrievedMatch: Stripe.Refund | null;
}) {
  const canonical = {
    claimId: input.prepared.claimId,
    caseId: input.prepared.caseId,
    orderId: input.prepared.orderId,
    idempotencyScope: input.prepared.idempotencyScope,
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

function providerResult(refund: Stripe.Refund): CaseRefundProviderResult {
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
    requiresManualTransferReconciliation:
      refund.metadata?.grainline_refund_component === "platform",
    requiresManualFollowUp: refundNeedsManualFollowUp(refund),
  };
}

export async function inspectCaseRefundProviderEffect(
  prepared: PreparedCaseStaffResolution,
  options: {
    client?: RefundProviderClient;
    conflictClient?: RefundClockClient;
    now?: Date;
    providerAuthorizedAtSeconds: number;
  },
): Promise<CaseRefundProviderInspection> {
  requireRefundPrepared(prepared);
  if (
    !Number.isSafeInteger(options.providerAuthorizedAtSeconds)
    || options.providerAuthorizedAtSeconds < 1
  ) {
    throw new TypeError(
      "Case refund provider inspection requires the database provider clock",
    );
  }
  const { conflictClient } = options;
  const client = options.client ?? (await import("@/lib/stripe")).stripe.refunds;
  const inspectedAtSeconds = Math.floor(
    (options.now ?? new Date()).getTime() / 1000,
  );
  const scan = await scanRefundProvider(
    client,
    prepared,
    options.providerAuthorizedAtSeconds,
    metadata => metadataMatchesClaim(metadata, prepared),
    CaseRefundProviderReconciliationRequiredError,
    prepared.resolution === "REFUND_PARTIAL",
    conflictClient ? async () => conflictClient
      : options.client ? undefined : async () => (await import("@/lib/db")).prisma,
  );
  const digest = providerEvidenceSha256({ prepared, inspectedAtSeconds, ...scan });
  const retrieved = scan.retrievedMatch;
  if (!retrieved) {
    return {
      disposition: "ABSENT",
      inspectedAtSeconds,
      providerEvidenceSha256: digest,
      providerResult: null,
    };
  }
  if (retrieved.status === "failed" || retrieved.status === "canceled") {
    return {
      disposition: "TERMINAL_NO_EFFECT",
      inspectedAtSeconds,
      providerEvidenceSha256: digest,
      providerResult: null,
    };
  }
  if (
    retrieved.status !== null
    && !["pending", "requires_action", "succeeded"].includes(retrieved.status)
  ) {
    throw new CaseRefundProviderReconciliationRequiredError(
      "Stripe Case refund has an unsupported provider status",
    );
  }
  return {
    disposition: "USABLE_REFUND",
    inspectedAtSeconds,
    providerEvidenceSha256: digest,
    providerResult: providerResult(retrieved),
  };
}

async function activeCaseProviderAuthorizedAt(
  actorUserId: string,
  prepared: PreparedCaseStaffResolution,
  forCreation = false,
  client?: RefundClockClient,
) {
  const prisma = client ?? (await import("@/lib/db")).prisma;
  const rows = await prisma.$queryRaw<Array<{
    provider_authorized_at: Date;
    creation_allowed: boolean;
  }>>`
    SELECT provider_authorized_at, CASE WHEN ${forCreation}::boolean
      THEN public.grainline_refund_create_allowed(${prepared.claimId}::text, ${prepared.idempotencyScope}::text)
      ELSE false END AS creation_allowed
      FROM public.grainline_case_staff_resolution_provider_clock(
        ${actorUserId},
        ${prepared.claimId},
        ${prepared.caseId},
        ${prepared.orderId},
        ${prepared.idempotencyScope}
      )
  `;
  if (
    rows.length !== 1
    || !(rows[0]?.provider_authorized_at instanceof Date)
    || Number.isNaN(rows[0].provider_authorized_at.getTime())
  ) {
    throw new Error("Case refund claim provider clock is no longer active");
  }
  if (forCreation && rows[0].creation_allowed !== true) {
    throw new CaseRefundProviderReconciliationRequiredError(
      "Payment evidence changed. Review the original claim before issuing a refund.",
    );
  }
  return rows[0].provider_authorized_at;
}

async function recoverProviderClaim(
  actorUserId: string,
  prepared: PreparedCaseStaffResolution,
  recovery: {
    action: "RETRY_EXISTING_SCOPE" | "RECORD_DISCOVERED_EFFECT";
    inspectedAtSeconds: number;
    providerEvidenceSha256: string;
  },
) {
  const { recoverCaseStaffResolutionProvider } = await import(
    "./caseStaffResolutionAuthority.ts"
  );
  return recoverCaseStaffResolutionProvider(
    actorUserId,
    prepared,
    recovery,
  );
}

export async function resolveCaseRefundProviderOutcome(
  actorUserId: string,
  preparedInput: PreparedCaseStaffResolution,
  options: {
    existingOnly?: boolean;
    createRefund?: typeof createMarketplaceRefund;
    clockClient?: RefundClockClient;
  } = {},
) {
  requireRefundPrepared(preparedInput);
  let prepared: PreparedCaseStaffResolution = preparedInput;

  if (
    prepared.action === "replay"
    || prepared.action === "recovery_required"
    || prepared.action === "recovered"
  ) {
    const authorizedAt = await activeCaseProviderAuthorizedAt(
      actorUserId, prepared, false, options.clockClient,
    );
    const inspection = await inspectCaseRefundProviderEffect(prepared, {
      providerAuthorizedAtSeconds: Math.floor(authorizedAt.getTime() / 1000),
      conflictClient: options.clockClient,
    });

    if (inspection.disposition === "TERMINAL_NO_EFFECT") {
      throw new CaseRefundProviderReconciliationRequiredError(
        "Stripe Case refund ended without a usable refund",
      );
    }

    if (inspection.disposition === "USABLE_REFUND") {
      if (
        prepared.status === "RECONCILIATION_REQUIRED"
        || prepared.action === "recovery_required"
      ) {
        prepared = await recoverProviderClaim(
          actorUserId,
          prepared,
          {
            action: "RECORD_DISCOVERED_EFFECT",
            inspectedAtSeconds: inspection.inspectedAtSeconds,
            providerEvidenceSha256: inspection.providerEvidenceSha256,
          },
        );
        requireRefundPrepared(prepared);
      }
      return { prepared, providerResult: inspection.providerResult! };
    }

    // An explicit check may record a discovered effect, never authorize a retry.
    if (options.existingOnly) return null;

    if (
      prepared.action === "recovered"
      && prepared.providerRecoveryAction === "RECORD_DISCOVERED_EFFECT"
    ) {
      throw new CaseRefundProviderReconciliationRequiredError(
        "Previously discovered Case refund evidence is no longer visible",
      );
    }

    if (Date.now() - authorizedAt.getTime() >= SAFE_IDEMPOTENCY_RETRY_MS) {
      throw new CaseRefundProviderReconciliationRequiredError(
        "Case refund claim exceeded the safe idempotency retry window",
      );
    }
    if (
      prepared.status === "RECONCILIATION_REQUIRED"
      || prepared.action === "recovery_required"
    ) {
      prepared = await recoverProviderClaim(
        actorUserId,
        prepared,
        {
          action: "RETRY_EXISTING_SCOPE",
          inspectedAtSeconds: inspection.inspectedAtSeconds,
          providerEvidenceSha256: inspection.providerEvidenceSha256,
        },
      );
      requireRefundPrepared(prepared);
    }
  }

  if (options.existingOnly) return null;
  requireRefundPrepared(prepared);
  // The provider scan may have raced a signed update. Only a create needs
  // this second read. Recording a discovered refund stays possible.
  const current = await activeCaseProviderAuthorizedAt(actorUserId, prepared, true, options.clockClient);
  if (Date.now() - current.getTime() >= SAFE_IDEMPOTENCY_RETRY_MS) {
    throw new CaseRefundProviderReconciliationRequiredError("Refund authorization expired before creation");
  }
  let providerResult;
  try {
    providerResult = await (options.createRefund ?? createMarketplaceRefund)({
      paymentIntentId: prepared.paymentIntentId,
      currency: prepared.currency,
      resolution: prepared.resolution,
      amountCents: prepared.refundAmountCents,
      itemsSubtotalCents: prepared.itemsSubtotalCents,
      shippingAmountCents: prepared.shippingAmountCents,
      giftWrappingPriceCents: prepared.giftWrappingPriceCents,
      taxAmountCents: prepared.taxAmountCents,
      canReverseTransfer: prepared.canReverseTransfer,
      idempotencyKeyBase: prepared.idempotencyScope,
      claimMetadata: { claimId: prepared.claimId, source: "CASE" },
      reason: "requested_by_customer",
    });
  } catch (error) {
    if (error instanceof StripeRefundEvidenceError) {
      throw new CaseRefundProviderReconciliationRequiredError(
        "Refund response requires reconciliation before another attempt",
      );
    }
    if (isDefinitiveStripeRefundRejection(error)) {
      throw new CaseRefundProviderReconciliationRequiredError(
        "Stripe definitively rejected the Case refund request; administrator reconciliation is required",
      );
    }
    throw error;
  }
  return { prepared, providerResult };
}
