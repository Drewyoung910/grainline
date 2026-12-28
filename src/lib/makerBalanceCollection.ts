import {
  deductOnce, type MakerFeeStripeClient,
} from "./makerFeeProvider.ts";
import { MakerFeeError } from "./makerFeeState.ts";

export const MAKER_BALANCE_REVERSAL_REASON = "maker_balance";

export type MakerBalanceClaim = {
  orderId: string;
  generation: number;
  attempts: number;
  transferId: string;
  currency: string;
  /** Held for this sale by the claim, so another sale cannot pay the same debt. */
  reservedCents: number;
  /** Saved before the first Stripe request. Later attempts must reuse it. */
  savedCents: number | null;
  /** Time since that save, by the database clock. Null until it is saved. */
  savedAgeMs: number | null;
};
// RELEASED means nothing was taken. The debt stays and the next sale pays it.
export type MakerBalanceOutcome = "TAKEN" | "RETRY" | "RELEASED";

type Transfer = { id: string; amount: number; amount_reversed: number; currency: string };
export type MakerBalanceStripeClient = MakerFeeStripeClient & {
  transfers: { retrieve: (id: string, params: object, options: { timeout: number; maxNetworkRetries: number }) => Promise<Transfer> };
};
export type MakerBalanceStore = {
  saveAmount: (claim: MakerBalanceClaim, cents: number) => Promise<boolean>;
  finish: (claim: MakerBalanceClaim, outcome: MakerBalanceOutcome, reversalId: string | null, error: string | null) => Promise<string>;
};

async function collect(claim: MakerBalanceClaim, stripe: MakerBalanceStripeClient, store: MakerBalanceStore): Promise<{
  outcome: MakerBalanceOutcome; reversalId: string | null; error: string | null;
}> {
  let amount = claim.savedCents;
  if (amount === null) {
    // A label or refund may have used some of this sale since it was claimed.
    const transfer = await stripe.transfers.retrieve(claim.transferId, {}, { timeout: 5_000, maxNetworkRetries: 0 });
    const left = transfer.amount - transfer.amount_reversed;
    if (transfer.id !== claim.transferId || transfer.currency !== claim.currency || !Number.isSafeInteger(left) || left < 0) {
      throw new MakerFeeError("Stripe's transfer does not match this order.");
    }
    amount = Math.min(claim.reservedCents, left);
    if (amount === 0) return { outcome: "RELEASED", reversalId: null, error: null };
  }
  const confirmed = amount;
  const reversalId = await deductOnce(stripe, claim, {
    amount: confirmed, reason: MAKER_BALANCE_REVERSAL_REASON, key: "maker-balance",
    save: () => store.saveAmount(claim, confirmed),
  });
  if (reversalId) return { outcome: "TAKEN", reversalId, error: null };
  return { outcome: "RELEASED", reversalId: null, error: "Stripe shows no payment a day after it was requested." };
}

/** Pays a maker's debt from one claimed sale. */
export async function collectMakerBalance(claim: MakerBalanceClaim, stripe: MakerBalanceStripeClient, store: MakerBalanceStore) {
  let failure: unknown = null;
  let result: Awaited<ReturnType<typeof collect>>;
  try {
    result = await collect(claim, stripe, store);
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
