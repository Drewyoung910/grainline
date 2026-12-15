import { createHash } from "node:crypto";
import type Stripe from "stripe";
import { refundBelongsToPayment, refundMatchesAmountAndReversal } from "./marketplaceRefunds.ts";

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

// Only a complete terminal row can be ignored. The original balance
// transaction and the failure credit are different pieces of evidence.
// A missing required field is not an explicit null from the provider.
function terminal(refund: Stripe.Refund) {
  return refund?.status === "failed" || refund?.status === "canceled";
}

function possibleEffect(refund: Stripe.Refund) {
  return !terminal(refund) || refund.balance_transaction !== null
    || refund.transfer_reversal !== null || refund.source_transfer_reversal !== null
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
  const db = await conflictClient?.();
  let ticket: string | undefined;
  let mode: "initial" | "held" | "locked" | "recheck" = "initial";
  let expectedDigest: string | undefined;
  if (db) {
    const rows = await db.$queryRaw<Array<{ ticket: string | null }>>`
      SELECT public.grainline_refund_inspection_begin(${claim.claimId}, ${claim.idempotencyScope}) AS ticket`;
    const key = rows[0]?.ticket;
    if (rows.length !== 1 || typeof key !== "string") throw new Required("Inactive refund inspection");
    // Never mark another worker's in-progress claim ambiguous on contention.
    if (key === "busy") throw new Error("Refund inspection is already in progress");
    const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
    const parts = key.split(":");
    ticket = parts.pop();
    if (!ticket || !uuid.test(ticket)) throw new Required("Invalid refund inspection");
    if (parts.length === 1 && parts[0] === "held") {
      mode = "held";
    } else if (parts.length === 2 && (parts[0] === "recheck" || parts[0] === "locked")
      && /^[a-f0-9]{64}$/.test(parts[1])) {
      mode = parts[0];
      expectedDigest = parts[1];
    } else if (parts.length) throw new Required("Invalid refund inspection");
  }

  async function finish(conflict: boolean, discovered: string | null = null) {
    // A repeat read can finish cleanly only with the exact original ID.
    // An incomplete response or lost connection leaves the saved stop intact.
    if (!db || !ticket) return;
    if (!conflict && mode !== "initial" && (mode !== "recheck" || !discovered)) return;
    try {
      const persist = () => db.$queryRaw<Array<{ finished: boolean }>>`
        SELECT public.grainline_refund_inspection_finish(
          ${claim.claimId}, ${claim.idempotencyScope}, ${ticket}::uuid, ${conflict}, ${discovered}::text
        ) AS finished`;
      // Only replay an idempotent hold. An unconfirmed clean completion
      // never lets this worker continue to a money action.
      const rows = await persist().catch(error => {
        if (conflict) return persist();
        throw error;
      });
      if (rows.length !== 1 || rows[0]?.finished !== true) throw new Error("Inactive inspection");
    } catch {
      console.error("[refund_inspection_hold_unconfirmed] Manual verification required");
      throw new Required("Unable to confirm the refund inspection hold. Manual verification required.");
    }
  }

  let sawEvidence = false;
  let scan;
  try {
    scan = await readRefunds(client, claim, providerAuthorizedAtSeconds, matchesMetadata,
      Required, partialCase, () => { sawEvidence = true; });
  } catch (error) {
    await finish(sawEvidence);
    if (!db || !sawEvidence || error instanceof Required) throw error;
    throw new Required("Stripe refund history could not be fully verified");
  }
  const match = scan.retrievedMatch;
  const discovered = match && possibleEffect(match) ? match.id : null;
  if (mode !== "initial") {
    if (!discovered) {
      // A completed scan cannot erase an earlier discovery.
      if (mode === "recheck") await finish(true);
      throw new Required("An earlier inspection needs manual reconciliation");
    }
    const digest = createHash("sha256").update(claim.claimId + ":" + discovered).digest("hex");
    if (expectedDigest && expectedDigest !== digest) {
      await finish(true);
      throw new Required("Discovered refund differs from the earlier inspection");
    }
  }
  await finish(false, discovered);
  return scan;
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

  const tagged = (refund: Stripe.Refund) =>
    refund.metadata?.grainline_refund_claim_id === claim.claimId
    || refund.metadata?.grainline_refund_idempotency_scope === claim.idempotencyScope;
  const plausible = (refund: Stripe.Refund) =>
    refund.amount === claim.refundAmountCents && refund.created >= earliest;

  function validateRow(refund: Stripe.Refund) {
    if (!refundBelongsToPayment(refund, claim)) {
      throw new Required("Stripe refund evidence drifted from the payment");
    }
  }

  function validateMatch(refund: Stripe.Refund) {
    // A returned balance or a refund on another account needs a separate
    // accounting check. Neither is proof that no provider action occurred.
    if (terminal(refund) && refund.transfer_reversal) {
      throw new Required("Stripe terminal refund retains transfer-reversal evidence");
    }
    if ((terminal(refund) && possibleEffect(refund))
      || refund.failure_balance_transaction != null || refund.failure_reason != null
      || refund.source_transfer_reversal != null) {
      throw new Required("Stripe refund requires balance or account reconciliation");
    }
    if (refund.status !== null
      && !["failed", "canceled", "succeeded", "pending", "requires_action"].includes(refund.status)) {
      throw new Required("Unsupported Stripe refund status during inspection");
    }
    if (
      !matchesMetadata(refund.metadata)
      || !refundMatchesAmountAndReversal(refund, claim.refundAmountCents)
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
    // Remember the entire page before validation can stop at a different
    // row. Even an apparently clean terminal match still needs retrieval.
    // If that read fails or contradicts this one, retain the hold.
    if (page.data.some(row => possibleEffect(row) || tagged(row) || plausible(row))) markEvidence();
    if (startingAfter && !page.data.length) {
      throw new Required("Stripe refund history ended before the promised page");
    }
    for (const refund of page.data) {
      scannedRefunds.push(refund);
      validateRow(refund);
      if (seen.has(refund.id)) throw new Required("Repeated Stripe refund during pagination");
      seen.add(refund.id);
      if (tagged(refund)) {
        validateMatch(refund);
        matches.push(refund);
      } else {
        // A separate refund can cover some or all of the same purchase.
        // Neither its age nor a different amount proves it had no effect.
        // Keep the stricter legacy rule for same-amount attempts in this window.
        if (plausible(refund)) {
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
