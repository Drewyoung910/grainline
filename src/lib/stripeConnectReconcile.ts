import { stripe as defaultStripe } from "@/lib/stripe";
import { mapWithConcurrency } from "@/lib/concurrency";
import { runCronCursorPages } from "@/lib/cronBatchState";
import { isSupportedStripeConnectAccountVersion } from "@/lib/stripeConnectV2";
import { mirrorStripeChargesEnabled } from "@/lib/stripeWebhookMirror";
import { logServerError } from "@/lib/serverErrorLogger";
import { sellerStripeReconciliationPage } from "@/lib/sellerStripePrivateAccess";

type StripeConnectAccountStatusClient = {
  accounts: {
    retrieve: (accountId: string) => Promise<{ id: string; charges_enabled?: boolean | null }>;
  };
};

type StripeConnectReconcileOutcome =
  | { kind: "refreshed"; changed: boolean; chargesEnabled: boolean }
  | { kind: "skipped_unsupported" }
  | { kind: "failed" };

export type StripeConnectReconcileResult = {
  ok: true;
  pagesFetched: number;
  scanned: number;
  refreshed: number;
  changed: number;
  disabled: number;
  skippedUnsupported: number;
  failed: number;
};

export const STRIPE_CONNECT_RECONCILE_BATCH_SIZE = 200;
const STRIPE_CONNECT_RECONCILE_CONCURRENCY = 3;

export async function processStripeConnectAccountReconciliationBatch({
  take = STRIPE_CONNECT_RECONCILE_BATCH_SIZE,
  stripeClient = defaultStripe,
}: {
  take?: number;
  stripeClient?: StripeConnectAccountStatusClient;
} = {}): Promise<StripeConnectReconcileResult> {
  const requestedTake = Number.isFinite(take) ? Math.floor(take) : STRIPE_CONNECT_RECONCILE_BATCH_SIZE;
  const batchSize = Math.max(1, Math.min(requestedTake, STRIPE_CONNECT_RECONCILE_BATCH_SIZE));
  const result: StripeConnectReconcileResult = {
    ok: true,
    pagesFetched: 0,
    scanned: 0,
    refreshed: 0,
    changed: 0,
    disabled: 0,
    skippedUnsupported: 0,
    failed: 0,
  };

  const pageResult = await runCronCursorPages({
    pageSize: batchSize,
    fetchPage: (cursorId) => sellerStripeReconciliationPage(cursorId, batchSize),
    getCursor: (seller) => seller.id,
    processPage: async (sellers) => {
      result.scanned += sellers.length;
      const outcomes = await mapWithConcurrency(
        sellers,
        STRIPE_CONNECT_RECONCILE_CONCURRENCY,
        async (seller): Promise<StripeConnectReconcileOutcome> => {
          if (!seller.stripeAccountId) return { kind: "skipped_unsupported" };
          if (!isSupportedStripeConnectAccountVersion(seller.stripeAccountVersion)) {
            return { kind: "skipped_unsupported" };
          }

          try {
            const account = await stripeClient.accounts.retrieve(seller.stripeAccountId);
            const mirrorResult = await mirrorStripeChargesEnabled({
              accountId: seller.stripeAccountId,
              account,
              expectedSellerId: seller.id,
              route: "/api/cron/stripe-connect-reconcile",
            });

            if (!mirrorResult.matched || mirrorResult.sellerId !== seller.id) {
              throw new Error("Stripe account link changed");
            }
            return { kind: "refreshed", changed: mirrorResult.changed, chargesEnabled: mirrorResult.chargesEnabled };
          } catch (error) {
            logServerError(error, {
              source: "stripe_connect_reconcile_account",
              extra: {
                sellerProfileId: seller.id,
                stripeAccountVersion: seller.stripeAccountVersion ?? "legacy",
              },
            });
            return { kind: "failed" };
          }
        },
      );

      for (const outcome of outcomes) {
        if (outcome.status === "rejected" || outcome.value.kind === "failed") {
          result.failed += 1;
          continue;
        }
        if (outcome.value.kind === "skipped_unsupported") {
          result.skippedUnsupported += 1;
          continue;
        }
        result.refreshed += 1;
        if (outcome.value.changed) result.changed += 1;
        if (!outcome.value.chargesEnabled) result.disabled += 1;
      }
    },
  });
  result.pagesFetched = pageResult.pagesFetched;

  return result;
}
