import {
  MAKER_FEE_REVERSAL_REASON, MakerFeeError, makerFeeQuote,
  type MakerFeeQuote, type MakerFeeSession, type MakerFeeSource,
} from "./makerFeeState.ts";

export type MakerFeeClaim = MakerFeeSource & {
  orderId: string;
  generation: number;
  attempts: number;
  transferId: string;
  /** Saved before the first Stripe request. Later attempts must reuse it. */
  savedQuote: MakerFeeQuote | null;
};
export type MakerFeeOutcome = "TAKEN" | "RETRY" | "NOT_APPLICABLE" | "SKIPPED" | "MANUAL_REVIEW";

type Options = { timeout: number; maxNetworkRetries: number; idempotencyKey?: string };
type Reversal = {
  id: string; amount: number; currency: string;
  metadata: Record<string, string> | null;
  source_refund?: string | { id: string } | null;
};
export type MakerFeeStripeClient = {
  checkout: { sessions: { retrieve: (id: string, params: { expand: string[] }, options: Options) => Promise<unknown> } };
  transfers: {
    listReversals: (id: string, params: { limit: number }, options: Options) => Promise<{ data: Reversal[]; has_more: boolean }>;
    createReversal: (id: string, params: { amount: number; metadata: Record<string, string> }, options: Options) => Promise<Reversal>;
  };
};
export type MakerFeeStore = {
  saveQuote: (claim: MakerFeeClaim, quote: MakerFeeQuote) => Promise<boolean>;
  finish: (claim: MakerFeeClaim, outcome: MakerFeeOutcome, reversalId: string | null, error: string | null) => Promise<string>;
};

const MAX_ATTEMPTS = 6;
const SAME_KEY_ATTEMPTS = 3;
const options = (idempotencyKey?: string): Options => ({
  timeout: 5_000, maxNetworkRetries: 0, ...(idempotencyKey ? { idempotencyKey } : {}),
});

type Deduction = Pick<MakerFeeClaim, "orderId" | "transferId" | "currency" | "attempts">;

function checkedReversal(reversal: Reversal, claim: Deduction, amount: number) {
  if (!/^trr_[A-Za-z0-9]+$/.test(reversal.id) || reversal.amount !== amount
    || reversal.currency !== claim.currency || reversal.source_refund != null) {
    throw new MakerFeeError("Stripe's fee deduction does not match the saved amount.");
  }
  return reversal.id;
}

/**
 * Takes one amount from one order's transfer, at most once. The caller saves
 * the amount first. Null means Stripe kept refusing and nothing was taken.
 */
export async function deductOnce(stripe: MakerFeeStripeClient, claim: Deduction, { amount, reason, key }: {
  amount: number; reason: string; key: string;
}) {
  // A lost reply may hide a deduction that worked. Look before making one.
  const listed = await stripe.transfers.listReversals(claim.transferId, { limit: 100 }, options());
  if (listed.has_more) throw new MakerFeeError("This transfer has too many reversals to check.");
  const matches = listed.data.filter((item) => item.metadata?.orderId === claim.orderId && item.metadata.reason === reason);
  if (matches.length > 1) throw new MakerFeeError("Stripe shows this deduction more than once for this order.");
  if (matches[0]) return checkedReversal(matches[0], claim, amount);
  if (claim.attempts > MAX_ATTEMPTS) return null;

  // Stripe answers a used key with its first reply, even a failure, for a day
  // or more. Attempts are ten minutes apart, so by now the list above has
  // settled that nothing went through, and a fresh key can really try again.
  const suffix = claim.attempts > SAME_KEY_ATTEMPTS ? ":again" : "";
  const created = await stripe.transfers.createReversal(claim.transferId, {
    amount, metadata: { orderId: claim.orderId, reason },
  }, options(`${key}:${claim.orderId}${suffix}`));
  return checkedReversal(created, claim, amount);
}

async function takeFee(claim: MakerFeeClaim, stripe: MakerFeeStripeClient, store: MakerFeeStore): Promise<{
  outcome: MakerFeeOutcome; reversalId: string | null; error: string | null;
}> {
  let quote = claim.savedQuote;
  if (!quote) {
    const session = await stripe.checkout.sessions.retrieve(claim.sessionId, {
      expand: ["total_details.breakdown", "payment_intent.latest_charge.balance_transaction"],
    }, options()) as MakerFeeSession;
    quote = makerFeeQuote(session, claim);
    if (!quote) return { outcome: "NOT_APPLICABLE", reversalId: null, error: null };
    if (!await store.saveQuote(claim, quote)) {
      throw new MakerFeeError("Another worker took over this fee.");
    }
  }

  const amount = quote.cardFeeCents + quote.taxFeeCents;
  const reversalId = await deductOnce(stripe, claim, { amount, reason: MAKER_FEE_REVERSAL_REASON, key: "maker-fee" });
  if (reversalId) return { outcome: "TAKEN", reversalId, error: null };
  return { outcome: "MANUAL_REVIEW", reversalId: null, error: "Stripe refused the fee deduction repeatedly." };
}

/** Takes one claimed fee. Money moves only after the amounts are saved. */
export async function settleMakerFee(claim: MakerFeeClaim, stripe: MakerFeeStripeClient, store: MakerFeeStore) {
  let failure: unknown = null;
  let result: Awaited<ReturnType<typeof takeFee>>;
  try {
    result = await takeFee(claim, stripe, store);
  } catch (error) {
    failure = error;
    // Only our own wording is saved. Stripe's text can carry private details.
    result = { outcome: "RETRY", reversalId: null,
      error: error instanceof MakerFeeError ? error.message : "Stripe or the database did not answer." };
  }
  // If this write fails, the claim expires and the next attempt finds the deduction.
  const recorded = await store.finish(claim, result.outcome, result.reversalId, result.error);
  return { outcome: recorded, failure };
}
