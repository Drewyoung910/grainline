import { isCheckoutSessionId } from "./checkoutSessionHandle.ts";
import { DEFAULT_CURRENCY } from "./money.ts";

// Marks a Stripe checkout as a maker paying their own debt. The order webhook
// must never treat it as a sale, and it never carries buyer or seller IDs.
export const MAKER_BALANCE_PAYMENT_KEY = "makerBalancePaymentId";
// Stripe refuses card payments under 50 cents.
export const MIN_BALANCE_PAYMENT_CENTS = 50;

export type MakerBalancePayment = {
  id: string;
  amountCents: number;
  currency: string;
  createdAt: Date;
  /** Null until Stripe's page is saved. The maker never gets the link before that. */
  sessionId: string | null;
};
export type MakerBalancePaymentOutcome = "PAID" | "EXPIRED";

type Session = {
  id: string; url?: string | null; status?: string | null; payment_status?: string | null; mode?: string | null;
  amount_total?: number | null; currency?: string | null; metadata?: Record<string, string> | null;
  payment_intent?: string | { id: string } | null;
};
type Options = { timeout: number; maxNetworkRetries: number; idempotencyKey?: string };
export type MakerBalancePaymentStripeClient = { checkout: { sessions: {
  create: (params: Record<string, unknown>, options: Options) => Promise<Session>;
  retrieve: (id: string, params: object, options: Options) => Promise<Session>;
} } };
export type MakerBalancePaymentStore = {
  /** Holds the whole unpaid debt, or returns the maker's open payment. */
  start: (actorUserId: string) => Promise<MakerBalancePayment | null>;
  bind: (paymentId: string, sessionId: string) => Promise<boolean>;
  finish: (paymentId: string, sessionId: string, outcome: MakerBalancePaymentOutcome,
    amountCents: number, paymentIntentId: string | null) => Promise<string>;
};

export class MakerBalancePaymentError extends Error {}

const options = (idempotencyKey?: string): Options => ({
  timeout: 10_000, maxNetworkRetries: 0, ...(idempotencyKey ? { idempotencyKey } : {}),
});

export function makerBalancePaymentId(metadata: Record<string, string> | null | undefined) {
  const id = metadata?.[MAKER_BALANCE_PAYMENT_KEY];
  if (id === undefined) return null;
  if (!/^[A-Za-z0-9._:-]{1,191}$/.test(id)) throw new MakerBalancePaymentError("The balance payment marker is invalid.");
  return id;
}

/** What a finished Stripe page proves. Null while it can still be paid. */
export function makerBalancePaymentResult(session: Session): {
  outcome: MakerBalancePaymentOutcome; amountCents: number; paymentIntentId: string | null;
} | null {
  if (!isCheckoutSessionId(session.id) || session.mode !== "payment"
    || !Number.isSafeInteger(session.amount_total) || session.amount_total! < 1 || session.currency !== DEFAULT_CURRENCY) {
    throw new MakerBalancePaymentError("Stripe's payment does not match a balance payment.");
  }
  const amountCents = session.amount_total!;
  if (session.payment_status === "paid" && session.status === "complete") {
    const intent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
    if (!intent || !/^pi_[A-Za-z0-9]+$/.test(intent)) throw new MakerBalancePaymentError("Stripe's payment has no reference.");
    return { outcome: "PAID", amountCents, paymentIntentId: intent };
  }
  if (session.payment_status === "unpaid" && session.status === "expired") {
    return { outcome: "EXPIRED", amountCents, paymentIntentId: null };
  }
  if (session.payment_status === "unpaid" && (session.status === "open" || session.status === "complete")) return null;
  throw new MakerBalancePaymentError("Stripe's payment state is not recognized.");
}

/** Records a finished payment. Used by the webhook and by the repair below. */
export async function settleMakerBalancePayment(session: Session, store: Pick<MakerBalancePaymentStore, "finish">) {
  const paymentId = makerBalancePaymentId(session.metadata);
  if (!paymentId) throw new MakerBalancePaymentError("This is not a balance payment.");
  const result = makerBalancePaymentResult(session);
  if (!result) return null;
  return store.finish(paymentId, session.id, result.outcome, result.amountCents, result.paymentIntentId);
}

/** Checks one saved payment against Stripe, for a webhook that never came. */
export async function reconcileMakerBalancePayment(
  payment: MakerBalancePayment & { sessionId: string }, stripe: MakerBalancePaymentStripeClient,
  store: Pick<MakerBalancePaymentStore, "finish">,
): Promise<{ settled: true } | { settled: false; url: string | null }> {
  const session = await stripe.checkout.sessions.retrieve(payment.sessionId, {}, options());
  if (session.id !== payment.sessionId || makerBalancePaymentId(session.metadata) !== payment.id
    || session.amount_total !== payment.amountCents) {
    throw new MakerBalancePaymentError("Stripe's payment does not match the saved one.");
  }
  if (await settleMakerBalancePayment(session, store)) return { settled: true };
  return { settled: false, url: session.status === "open" ? session.url ?? null : null };
}

/** The Stripe page where a maker pays what they owe. Null when nothing can be paid. */
export async function startMakerBalancePayment(
  actorUserId: string, appUrl: string, stripe: MakerBalancePaymentStripeClient, store: MakerBalancePaymentStore,
) {
  // An older page may have just been paid or expired. Settle it, then ask once more.
  for (let tries = 0; tries < 2; tries += 1) {
    const payment = await store.start(actorUserId);
    if (!payment) return null;
    if (payment.sessionId) {
      const found = await reconcileMakerBalancePayment({ ...payment, sessionId: payment.sessionId }, stripe, store);
      if (found.settled) continue;
      if (!found.url) throw new MakerBalancePaymentError("That payment is still processing.");
      return found.url;
    }
    // Everything here comes from the saved row, so a double click gets the same page.
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [{ quantity: 1, price_data: { currency: payment.currency, unit_amount: payment.amountCents,
        product_data: { name: "Grainline balance", description: "Stripe costs from refunds and chargebacks" } } }],
      metadata: { [MAKER_BALANCE_PAYMENT_KEY]: payment.id },
      payment_intent_data: { metadata: { [MAKER_BALANCE_PAYMENT_KEY]: payment.id } },
      success_url: `${appUrl}/dashboard/balance?paid=1`,
      cancel_url: `${appUrl}/dashboard/balance`,
      expires_at: Math.floor(payment.createdAt.getTime() / 1000) + 45 * 60,
    }, options(`maker-balance-payment:${payment.id}`));
    if (!isCheckoutSessionId(session.id) || !session.url || session.amount_total !== payment.amountCents
      || !await store.bind(payment.id, session.id)) {
      throw new MakerBalancePaymentError("Could not save the payment page.");
    }
    return session.url;
  }
  return null;
}
