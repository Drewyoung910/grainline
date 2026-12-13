import type Stripe from "stripe";
import { refundMatchesPayment } from "./marketplaceRefunds.ts";

const MAX_REFUND_SCAN_PAGES = 20;
const PAGE_SIZE = 100;

type RefundListPage = {
  data: Stripe.Refund[];
  has_more: boolean;
};

export type RefundProviderClient = {
  list(params: Stripe.RefundListParams): Promise<RefundListPage>;
  retrieve(
    id: string,
    params: Stripe.RefundRetrieveParams,
  ): Promise<Stripe.Refund>;
};

function refundPaymentIntentId(refund: Stripe.Refund) {
  return typeof refund.payment_intent === "string"
    ? refund.payment_intent
    : refund.payment_intent?.id ?? null;
}

function chargeId(refund: Stripe.Refund) {
  return typeof refund.charge === "string" ? refund.charge : refund.charge?.id ?? null;
}

export function canonicalRefund(refund: Stripe.Refund) {
  return {
    id: refund.id,
    created: refund.created,
    amount: refund.amount,
    currency: refund.currency,
    paymentIntent: refundPaymentIntentId(refund),
    charge: chargeId(refund),
    status: refund.status ?? null,
    metadata: {
      claimId: refund.metadata?.grainline_refund_claim_id ?? null,
      claimGeneration:
        refund.metadata?.grainline_refund_claim_generation ?? null,
      claimSource: refund.metadata?.grainline_refund_claim_source ?? null,
      idempotencyScope:
        refund.metadata?.grainline_refund_idempotency_scope ?? null,
      component: refund.metadata?.grainline_refund_component ?? null,
    },
    transferReversal: typeof refund.transfer_reversal === "string"
      ? { id: refund.transfer_reversal, amount: null }
      : {
          id: refund.transfer_reversal?.id ?? null,
          amount: refund.transfer_reversal?.amount ?? null,
        },
    sourceTransferReversal: typeof refund.source_transfer_reversal === "string"
      ? { id: refund.source_transfer_reversal, amount: null }
      : {
          id: refund.source_transfer_reversal?.id ?? null,
          amount: refund.source_transfer_reversal?.amount ?? null,
        },
  };
}

type ScanClaim = {
  claimId: string;
  idempotencyScope: string;
  paymentIntentId: string;
  refundAmountCents: number;
  currency: string;
  itemsSubtotalCents: number;
  shippingAmountCents: number;
  giftWrappingPriceCents: number | null;
  canReverseTransfer: boolean;
};

function consistentReversal(
  before: Stripe.Refund["transfer_reversal"],
  after: Stripe.Refund["transfer_reversal"],
) {
  if (!before) return true;
  const id = typeof before === "string" ? before : before.id;
  if (!after || !id || (typeof after === "string" ? after : after.id) !== id) return false;
  return typeof before === "string" || (typeof after === "object" && before.amount === after.amount);
}

function possibleEffect(refund: Stripe.Refund) {
  return (refund?.status !== "failed" && refund?.status !== "canceled")
    || refund.transfer_reversal != null || refund.source_transfer_reversal != null
    || refund.failure_balance_transaction != null || refund.failure_reason != null;
}

// Both absence and presence can authorize a money action. A partial response
// cannot prove either. Keep network errors distinct from contradictory evidence.
export async function scanRefundProvider(
  client: RefundProviderClient,
  claim: ScanClaim,
  providerAuthorizedAtSeconds: number,
  matchesMetadata: (metadata: Stripe.Metadata | null) => boolean,
  Required: new (message: string) => Error,
  partialCase = false,
  conflictClient?: () => Promise<Pick<import("@prisma/client").PrismaClient, "$queryRaw">>,
) {
  let sawEvidence = false;
  try {
    return await readRefunds(client, claim, providerAuthorizedAtSeconds, matchesMetadata,
      Required, partialCase, () => { sawEvidence = true; });
  } catch (error) {
    // No rows on an unavailable connection is not evidence of a refund.
    // Once we have seen an effect, even a later network failure must not
    // allow a different worker to treat an empty response as clearance.
    if (!conflictClient || !sawEvidence) throw error;
    try {
      const db = await conflictClient();
      const persist = () => db.$queryRaw<Array<{ held: boolean }>>`
        SELECT public.grainline_refund_inspection_conflict(${claim.claimId}, ${claim.idempotencyScope}) AS held`;
      // A commit can succeed even when its reply is lost. This writes only
      // the same claim-bound hold, never another provider request.
      const rows = await persist().catch(() => persist());
      if (rows.length !== 1 || rows[0]?.held !== true) throw new Error("Inactive refund claim");
    } catch {
      // Routes may handle the reconciliation error without logging it. Keep
      // claim, payment and database details out of the operational signal.
      console.error("[refund_inspection_hold_unconfirmed] Manual verification required");
      throw new Required("Unable to confirm the refund inspection hold. Manual verification required.");
    }
    if (error instanceof Required) throw error;
    throw new Required("Stripe refund history could not be fully verified");
  }
}

async function readRefunds(
  client: RefundProviderClient,
  claim: ScanClaim,
  providerAuthorizedAtSeconds: number,
  matchesMetadata: (metadata: Stripe.Metadata | null) => boolean,
  Required: new (message: string) => Error,
  partialCase: boolean,
  markEvidence: () => void,
) {
  const scannedRefunds: Stripe.Refund[] = [];
  const matches: Stripe.Refund[] = [];
  const seen = new Set<string>();
  let startingAfter: string | undefined;
  let scannedPageCount = 0;
  const earliest = providerAuthorizedAtSeconds - 5 * 60;
  const caseClaim = claim.idempotencyScope.startsWith("case-resolve:");
  const sellerAmount = claim.itemsSubtotalCents + claim.shippingAmountCents
    + (claim.giftWrappingPriceCents ?? 0);
  const component = !claim.canReverseTransfer ? "platform"
    : partialCase ? "seller" : sellerAmount === 0 ? "tax-only" : "full";

  function validateRow(refund: Stripe.Refund) {
    if (
      !refund || refund.object !== "refund"
      || typeof refund.id !== "string" || !/^re_[a-zA-Z0-9]{1,217}$/.test(refund.id)
      || refundPaymentIntentId(refund) !== claim.paymentIntentId
      || (refund.charge != null && !/^ch_[A-Za-z0-9]{1,252}$/.test(chargeId(refund) ?? ""))
      || !Number.isSafeInteger(refund.amount) || refund.amount < 1
      || typeof refund.currency !== "string" || refund.currency.toLowerCase() !== claim.currency
      || !Number.isSafeInteger(refund.created) || refund.created < 1
    ) throw new Required("Stripe refund evidence drifted from the payment");
  }

  function validateMatch(refund: Stripe.Refund) {
    // A returned balance or a refund on another account needs a separate
    // accounting check. Neither is proof that no provider action occurred.
    if ((refund.status === "failed" || refund.status === "canceled") && refund.transfer_reversal) {
      throw new Required("Stripe terminal refund retains transfer-reversal evidence");
    }
    if (refund.failure_balance_transaction != null || refund.failure_reason != null
      || refund.source_transfer_reversal != null) {
      throw new Required("Stripe refund requires balance or account reconciliation");
    }
    if (refund.status !== null
      && !["failed", "canceled", "succeeded", "pending", "requires_action"].includes(refund.status)) {
      throw new Required("Unsupported Stripe refund status during inspection");
    }
    if (
      !matchesMetadata(refund.metadata)
      || !refundMatchesPayment(refund, {
        paymentIntentId: claim.paymentIntentId,
        amountCents: claim.refundAmountCents,
        currency: claim.currency,
      })
      || refund.created < earliest
      || refund.metadata?.grainline_refund_component !== component
    ) throw new Required("Stripe refund evidence drifted from PostgreSQL authority");
  }

  for (;;) {
    const page = await client.list({
      payment_intent: claim.paymentIntentId,
      limit: PAGE_SIZE,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    scannedPageCount += 1;
    if (!Array.isArray(page?.data)) throw new Required("Incomplete Stripe refund page");
    if (typeof page.has_more !== "boolean" || page.data.length > PAGE_SIZE) {
      if (page.data.length) markEvidence();
      throw new Required("Incomplete Stripe refund page");
    }
    for (const refund of page.data) {
      // A clean, unrelated failed attempt alone should not leave a permanent
      // hold when the next page times out. Validation still rejects bad rows.
      if (possibleEffect(refund)) markEvidence();
      scannedRefunds.push(refund);
      validateRow(refund);
      if (seen.has(refund.id)) throw new Required("Repeated Stripe refund during pagination");
      seen.add(refund.id);
      if (refund.metadata?.grainline_refund_claim_id === claim.claimId
        || refund.metadata?.grainline_refund_idempotency_scope === claim.idempotencyScope) {
        validateMatch(refund);
        matches.push(refund);
      } else {
        // A separate refund can cover some or all of the same purchase.
        // Neither its age nor a different amount proves it had no effect.
        // Keep the stricter legacy rule for same-amount attempts in this window.
        if (refund.amount === claim.refundAmountCents && refund.created >= earliest) {
          throw new Required(caseClaim
            ? "Stripe returned a plausible untagged Case refund"
            : "Stripe returned a plausible untagged refund");
        }
        if (possibleEffect(refund)) {
          throw new Required("Another refund on this payment needs reconciliation");
        }
      }
    }
    if (!page.has_more) break;
    const last = page.data.at(-1);
    if (!last || scannedPageCount >= MAX_REFUND_SCAN_PAGES) {
      throw new Required("Stripe refund inspection exceeded its bounded scan");
    }
    startingAfter = last.id;
  }
  if (matches.length > 1) throw new Required("Stripe returned multiple refunds for one claim");
  const evidence = { scannedPageCount, scannedObjectCount: scannedRefunds.length, scannedRefunds };
  const listed = matches[0];
  if (!listed) return { ...evidence, retrievedMatch: null };

  const retrieved = await client.retrieve(listed.id, { expand: ["transfer_reversal"] });
  if (possibleEffect(retrieved)) markEvidence();
  validateRow(retrieved);
  validateMatch(retrieved);
  if (listed.id !== retrieved.id || listed.created !== retrieved.created
    || chargeId(listed) !== chargeId(retrieved)) {
    throw new Required("Stripe refund evidence drifted between listing and retrieval");
  }
  // Only allow progress from an unsettled state. A later failure can be
  // genuine, but the two snapshots cannot authorize a claim release.
  if (listed.status !== retrieved.status && (
    listed.status === "succeeded" || listed.status === "failed" || listed.status === "canceled"
    || retrieved.status === "failed" || retrieved.status === "canceled" || retrieved.status === null
  )) throw new Required("Conflicting Stripe refund statuses during inspection");
  if (!consistentReversal(listed.transfer_reversal, retrieved.transfer_reversal)) {
    throw new Required("Stripe transfer reversal evidence changed during inspection");
  }
  return { ...evidence, retrievedMatch: retrieved };
}
