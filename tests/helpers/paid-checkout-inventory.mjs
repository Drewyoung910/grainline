// Local Stripe-shaped responses. No SDK connection or credentials.
export const start = 1_785_000_000;
export function session(id, patch = {}) {
  const key = id.slice(3);
  const { amount_total: amount = 12999, currency = "usd" } = patch;
  const charge = {
    id: "ch_" + key, object: "charge", livemode: false, payment_intent: "pi_" + key,
    status: "succeeded", paid: true, captured: true, amount, amount_captured: amount, currency,
    amount_refunded: 0, disputed: false,
  };
  return {
    id, object: "checkout.session", mode: "payment", status: "complete",
    payment_status: "paid", livemode: false, created: start, currency,
    amount_total: amount, payment_intent: {
      id: charge.payment_intent, object: "payment_intent", livemode: false, status: "succeeded",
      amount, amount_received: amount, currency, latest_charge: charge,
    },
    ...patch,
  };
}

export function fixture(data, list = async () => ({ object: "list", data, has_more: false })) {
  return {
    from: start, until: start + 3600, login: "ci", account: "acct_fixture", live: false,
    stripe: {
      accounts: { retrieve: async () => ({ object: "account", id: "acct_fixture" }) },
      checkout: { sessions: { list } },
    },
  };
}
