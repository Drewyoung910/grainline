export const MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE =
  "Checkout is not open yet. Grainline will announce when live purchases begin.";
export const MARKETPLACE_TRANSACTIONS_RETRY_AFTER_SECONDS = 60 * 60;

type MarketplaceTransactionEnvironment = Readonly<
  Record<string, string | undefined>
>;

/**
 * Live marketplace transactions stay fail-closed until launch operations set
 * one explicit server-only flag. This is evaluated inside each POST request so
 * an environment rollback can stop new Stripe Checkout Sessions without a
 * client-bundle change.
 */
export function marketplaceTransactionsEnabled(
  environment: MarketplaceTransactionEnvironment = process.env,
) {
  return environment.MARKETPLACE_TRANSACTIONS_ENABLED === "true";
}
