type PayoutTransfer = { id: string; amount: number; amount_reversed: number; currency: string };
export type LabelPayoutStripeClient = {
  transfers: { retrieve: (id: string, params: object, options: { timeout: number; maxNetworkRetries: number }) => Promise<PayoutTransfer> };
};

/**
 * What is left of an order's payout to the maker. A label is paid for from it,
 * so a dearer label would cost Grainline the difference. Zero when the payout
 * isn't in this Stripe account, such as a test order after the switch to live
 * keys. Other failures are thrown, so a short outage isn't read as "nothing left".
 */
export async function labelPayoutLeftCents(transferId: string | null, currency: string, client: LabelPayoutStripeClient) {
  if (transferId === null) return 0;
  let transfer: PayoutTransfer;
  try {
    transfer = await client.transfers.retrieve(transferId, {}, { timeout: 5_000, maxNetworkRetries: 1 });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "resource_missing") return 0;
    throw error;
  }
  const left = transfer.amount - transfer.amount_reversed;
  if (transfer.id !== transferId || transfer.currency !== currency || !Number.isSafeInteger(left) || left < 0) {
    throw new TypeError("The order's Stripe payout does not match");
  }
  return left;
}
