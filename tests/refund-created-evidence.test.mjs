import assert from "node:assert/strict";
import { test } from "node:test";
import * as orders from "../src/lib/orderRefundProviderReconciliation.ts";
import * as cases from "../src/lib/caseRefundProviderReconciliation.ts";
import * as marketplace from "../src/lib/marketplaceRefunds.ts";

const clockClient = {
  $queryRaw: async () => [{ provider_authorized_at: new Date(), creation_allowed: true }],
};
const clock = 1_777_046_000;

function fixture(source) {
  const isCase = source === "CASE";
  const scope = isCase ? "case-resolve" : source === "SELLER" ? "seller-refund" : "blocked-checkout-refund";
  const claimId = (isCase ? "case_resolution" : "order_refund") + "_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d";
  const resolution = isCase ? "REFUND_PARTIAL" : "FULL";
  const amount = isCase ? 500 : 1200;
  const claim = {
    claimId, source, claimGeneration: 1n, resolution, sourceId: "maker",
    action: "replay", paymentIntentId: "pi_test", currency: "usd", refundAmountCents: amount,
    itemsSubtotalCents: 1200, shippingAmountCents: 0, giftWrappingPriceCents: 0,
    taxAmountCents: 0, canReverseTransfer: true, providerAuthorizedAtSeconds: clock,
    idempotencyScope: `${scope}:${claimId}:${resolution}:${amount}`,
  };
  const refund = {
    id: "re_good", object: "refund", amount, created: clock + 10,
    currency: "usd", payment_intent: claim.paymentIntentId, status: "pending",
    transfer_reversal: null, source_transfer_reversal: null,
    metadata: {
      grainline_refund_claim_id: claimId,
      grainline_refund_claim_source: source,
      grainline_refund_claim_generation: "1",
      grainline_refund_idempotency_scope: claim.idempotencyScope,
      grainline_refund_component: isCase ? "seller" : "full",
    },
  };
  return { claim: { ...claim, action: isCase ? "prepared" : "claimed", status: "PROVIDER_PENDING" }, refund };
}

for (const source of ["SELLER", "BLOCKED_CHECKOUT", "CASE"]) {
  const isCase = source === "CASE";
  const { claim, refund } = fixture(source);

  async function attempt(patch) {
    let calls = 0;
    const options = {
      clockClient,
      createRefund: opts => marketplace.createMarketplaceRefundWithCreator(opts, async params => {
        calls++;
        assert.deepEqual(params.metadata, refund.metadata);
        return { ...refund, status: "succeeded", ...patch };
      }),
    };
    try {
      return isCase
        ? (await cases.resolveCaseRefundProviderOutcome("admin", claim, options)).providerResult
        : await orders.resolveOrderRefundProviderOutcome(claim, options);
    } finally {
      assert.equal(calls, 1);
    }
  }

  for (const [name, patch] of Object.entries({
    amount: { amount: refund.amount - 100 },
    payment: { payment_intent: "pi_other" },
    currency: { currency: "cad" },
    identifier: { id: "re_" },
    object: { object: "charge" },
    timestamp: { created: 0 },
    charge: { charge: { id: "pi_other" } },
    missingStatus: { status: undefined },
    metadata: { metadata: null },
    ...Object.fromEntries(Object.keys(refund.metadata).map(key =>
      [key, { metadata: { ...refund.metadata, [key]: "other" } }])),
    reversal: { transfer_reversal: {
      id: "trr_one", amount: 100, currency: "usd", source_refund: "re_other",
    } },
    balance: { failure_balance_transaction: "txn_one" },
    reason: { failure_reason: "lost_or_stolen_card" },
    sourceReversal: { source_transfer_reversal: "trr_one" },
    unsupported: { status: "unknown" },
    failed: { status: "failed" },
    canceled: { status: "canceled" },
  })) {
    test(source + " requires reconciliation for unexpected " + name + " on create", async () => {
      await assert.rejects(attempt(patch), isCase
        ? cases.isCaseRefundProviderReconciliationRequiredError
        : orders.isOrderRefundProviderReconciliationRequiredError);
    });
  }

  for (const status of ["pending", "requires_action", null, "succeeded"]) {
    test(source + " preserves first response status " + status, async () => {
      const result = await attempt({
        status, payment_intent: { id: claim.paymentIntentId },
        metadata: { ...refund.metadata, extra: "other" },
      });
      assert.equal(result.primaryRefundId, refund.id);
      assert.deepEqual(result.refundStatuses, [status]);
      assert.equal(result.requiresManualFollowUp, status !== "succeeded");
    });
  }
}
