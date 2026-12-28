// Checkouts created under these fee terms carry this marker in their Stripe
// metadata. Orders without it were sold under the old terms and pay nothing.
export const MAKER_FEE_POLICY = "actual-stripe-cost-1";
export const MAKER_FEE_REVERSAL_REASON = "stripe_fees";

// Stripe's published price for tax calculated by Checkout.
const STRIPE_TAX_FEE_RATE = 0.005;
const NOT_REGISTERED_REASONS = new Set(["not_collecting", "not_supported"]);

type TaxLine = { taxability_reason?: string | null };
type FeeDetail = { description?: string | null; amount: number };

export type MakerFeeSession = {
  id: string;
  currency: string | null;
  amount_total: number | null;
  payment_status: string;
  metadata: Record<string, string> | null;
  total_details?: { breakdown?: { taxes?: TaxLine[] | null } | null } | null;
  payment_intent?: string | null | {
    latest_charge?: string | null | {
      id: string;
      balance_transaction?: string | null | {
        amount: number;
        currency: string;
        fee: number;
        fee_details?: FeeDetail[] | null;
      };
    };
  };
};

export type MakerFeeSource = {
  sessionId: string;
  chargeId: string;
  currency: string;
  chargedTotalCents: number | null;
};

export type MakerFeeQuote = { cardFeeCents: number; taxFeeCents: number };

export class MakerFeeError extends Error {}

/** Null means the order was sold under the old terms. */
export function makerFeeQuote(session: MakerFeeSession, source: MakerFeeSource): MakerFeeQuote | null {
  if (session.id !== source.sessionId) throw new MakerFeeError("Stripe returned a different checkout.");
  if (session.metadata?.makerFeePolicy !== MAKER_FEE_POLICY) return null;

  const charge = typeof session.payment_intent === "object" ? session.payment_intent?.latest_charge : null;
  const entry = typeof charge === "object" ? charge?.balance_transaction : null;
  if (!charge || typeof charge !== "object" || !entry || typeof entry !== "object") {
    throw new MakerFeeError("Stripe has not posted this charge's fee yet.");
  }
  if (
    session.payment_status !== "paid"
    || charge.id !== source.chargeId
    || entry.currency !== source.currency
    || session.currency !== source.currency
    || entry.amount !== session.amount_total
    || (source.chargedTotalCents !== null && entry.amount !== source.chargedTotalCents)
  ) {
    throw new MakerFeeError("Stripe's charge does not match this order.");
  }
  if (!Number.isSafeInteger(entry.fee) || entry.fee <= 0) {
    throw new MakerFeeError("Stripe's fee for this charge is invalid.");
  }

  const taxes = session.total_details?.breakdown?.taxes;
  if (!Array.isArray(taxes)) throw new MakerFeeError("Stripe's tax details are missing.");
  // If Stripe ever puts the tax charge inside the card entry, count it once.
  const included = entry.fee_details?.some((detail) => /automatic tax/i.test(detail.description ?? "")) ?? false;
  const registered = taxes.some((line) => !NOT_REGISTERED_REASONS.has(line.taxability_reason ?? ""));
  return {
    cardFeeCents: entry.fee,
    taxFeeCents: registered && !included ? Math.round(entry.amount * STRIPE_TAX_FEE_RATE) : 0,
  };
}
