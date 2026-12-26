import type Stripe from "stripe";

const MAX_REFUND_SCAN_PAGES = 20;
const PAGE_SIZE = 100;

export type RefundProviderClient = {
  list(params: Stripe.RefundListParams): Promise<{ data: Stripe.Refund[]; has_more: boolean }>;
  retrieve(id: string, params: Stripe.RefundRetrieveParams): Promise<Stripe.Refund>;
};

export function refundPaymentIntentId(refund: Stripe.Refund) {
  return typeof refund.payment_intent === "string"
    ? refund.payment_intent
    : refund.payment_intent?.id ?? null;
}

type PaymentRef = string | { id: string } | null;

// A pending effect may gain evidence. An already observed charge or
// reversal must not change or disappear, including on terminal reads.
function retainsReference(before: PaymentRef, after: PaymentRef) {
  if (before == null) return true;
  const id = typeof before === "string" ? before : before.id;
  return typeof id === "string" && id.length > 0 &&
    id === (typeof after === "string" ? after : after?.id);
}

function retainsReversal(before: Stripe.Refund["transfer_reversal"], after: Stripe.Refund["transfer_reversal"]) {
  if (!retainsReference(before, after)) return false;
  if (before == null || typeof before === "string") return true;
  return after != null && typeof after !== "string" &&
    before.amount === after.amount && before.currency === after.currency;
}

// ABSENT can authorize a new provider request. Only an explicitly complete
// scan for this payment can establish absence. Transport errors propagate
// unchanged so a temporary outage stays retryable.
export async function scanRefundProvider(input: {
  client: RefundProviderClient;
  claimId: string;
  idempotencyScope: string;
  paymentIntentId: string;
  currency: string;
  refundAmountCents: number;
  providerAuthorizedAtSeconds: number;
  matchesClaim: (metadata: Stripe.Metadata | null) => boolean;
  validateMatch: (refund: Stripe.Refund) => void;
  reconciliationError: new (message: string) => Error;
  label: "refund" | "Case refund";
}) {
  const { client, paymentIntentId, reconciliationError: Reconcile, label } = input;
  const scannedRefunds: Stripe.Refund[] = [];
  const seen = new Set<string>();
  let match: Stripe.Refund | undefined;
  let scannedPageCount = 0;
  let startingAfter: string | undefined;

  for (;;) {
    if (scannedPageCount >= MAX_REFUND_SCAN_PAGES) {
      throw new Reconcile(`Stripe ${label} inspection exceeded its bounded scan`);
    }
    const page = await client.list({
      payment_intent: paymentIntentId,
      limit: PAGE_SIZE,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    scannedPageCount++;
    if (!Array.isArray(page?.data) || page.data.length > PAGE_SIZE ||
        typeof page.has_more !== "boolean" || (page.has_more && !page.data.length)) {
      throw new Reconcile(`Incomplete Stripe ${label} scan`);
    }
    for (const refund of page.data) {
      if (refund?.object !== "refund" || typeof refund.id !== "string" ||
          !refund.id.trim() || seen.has(refund.id) ||
          refundPaymentIntentId(refund) !== paymentIntentId ||
          typeof refund.currency !== "string" || refund.currency.toLowerCase() !== input.currency ||
          !Number.isSafeInteger(refund.amount) || refund.amount <= 0 ||
          !Number.isSafeInteger(refund.created) || refund.created <= 0) {
        throw new Reconcile(`Invalid or repeated evidence in Stripe ${label} scan`);
      }
      seen.add(refund.id);
      scannedRefunds.push(refund);
      if (input.matchesClaim(refund.metadata)) {
        if (match) throw new Reconcile("Stripe returned multiple refunds for one claim");
        input.validateMatch(refund);
        match = refund;
      } else if (refund.metadata?.grainline_refund_claim_id === input.claimId ||
                 refund.metadata?.grainline_refund_idempotency_scope === input.idempotencyScope) {
        throw new Reconcile(`Stripe ${label} claim evidence drifted`);
      } else if (
        refund.amount === input.refundAmountCents &&
        refund.created >= input.providerAuthorizedAtSeconds - 5 * 60
      ) {
        throw new Reconcile(`Stripe returned a plausible untagged ${label} in the claim window`);
      }
    }
    if (!page.has_more) break;
    startingAfter = page.data.at(-1)!.id;
  }

  const scan = { scannedPageCount, scannedObjectCount: scannedRefunds.length, scannedRefunds };
  if (!match) return { ...scan, retrievedMatch: null };

  const retrieved = await client.retrieve(match.id, { expand: ["transfer_reversal"] });
  // Status and reversal details may advance between reads. The refund
  // identity, creation time and claim component must stay the same.
  if (retrieved?.object !== "refund" || retrieved.id !== match.id ||
      retrieved.created !== match.created || typeof retrieved.currency !== "string" ||
      !retainsReference(match.charge, retrieved.charge) ||
      !retainsReversal(match.transfer_reversal, retrieved.transfer_reversal) ||
      !retainsReversal(match.source_transfer_reversal, retrieved.source_transfer_reversal) ||
      retrieved.metadata?.grainline_refund_component !== match.metadata?.grainline_refund_component) {
    throw new Reconcile(`Stripe ${label} evidence drifted between list and retrieval`);
  }
  input.validateMatch(retrieved);
  return { ...scan, retrievedMatch: retrieved };
}
