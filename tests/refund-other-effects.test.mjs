import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inspectOrderRefundProviderEffect, isOrderRefundProviderReconciliationRequiredError,
} from "../src/lib/orderRefundProviderReconciliation.ts";
import {
  inspectCaseRefundProviderEffect, isCaseRefundProviderReconciliationRequiredError,
} from "../src/lib/caseRefundProviderReconciliation.ts";

const clock = 1_777_046_000;
const other = {
  object: "refund", id: "re_external", created: clock + 1,
  payment_intent: "pi_piece", charge: "ch_piece", currency: "usd", amount: 200,
  status: "succeeded", metadata: {}, transfer_reversal: null, source_transfer_reversal: null,
};

for (const source of ["SELLER", "BLOCKED_CHECKOUT", "CASE"]) {
  const isCase = source === "CASE";
  const prefix = isCase ? "case-resolve" : source === "SELLER" ? "seller-refund" : "blocked-checkout-refund";
  const resolution = isCase ? "REFUND_PARTIAL" : "FULL";
  const amount = isCase ? 500 : 1200;
  const claimId = (isCase ? "case_resolution" : "order_refund") + "_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d";
  const claim = {
    claimId, claimGeneration: 1n, source, resolution, orderId: "order", caseId: "case",
    paymentIntentId: other.payment_intent, refundAmountCents: amount, currency: "usd",
    itemsSubtotalCents: 1200, shippingAmountCents: 0, giftWrappingPriceCents: 0,
    taxAmountCents: 0, canReverseTransfer: true, idempotencyScope: `${prefix}:${claimId}:${resolution}:${amount}`,
  };
  const exact = { ...other, id: "re_matched", amount, metadata: {
    grainline_refund_claim_id: claimId, grainline_refund_claim_generation: "1",
    grainline_refund_claim_source: source, grainline_refund_idempotency_scope: claim.idempotencyScope,
    grainline_refund_component: isCase ? "seller" : "full",
  } };
  const inspect = isCase ? inspectCaseRefundProviderEffect : inspectOrderRefundProviderEffect;
  const required = isCase ? isCaseRefundProviderReconciliationRequiredError : isOrderRefundProviderReconciliationRequiredError;
  const scan = (rows, age) => inspect(claim, {
    now: new Date((clock + age) * 1000), providerAuthorizedAtSeconds: clock,
    client: {
      list: async ({ starting_after }) => {
        const index = starting_after ? rows.findIndex(r => r.id === starting_after) + 1 : 0;
        return { data: [rows[index]], has_more: index + 1 < rows.length };
      },
      retrieve: async id => rows.find(r => r.id === id),
    },
  });

  describe(source + " recovery on a payment with another refund", () => {
    for (const [name, rows] of [
      ["two partial refunds across pages", [other, { ...other, id: "re_rest", amount: amount - other.amount }]],
      ["pending partial", [{ ...other, status: "pending" }]],
      ["missing status", [{ ...other, status: null }]],
      ["partial requiring action", [{ ...other, status: "requires_action" }]],
      ["failed partial with destination reversal", [{ ...other, status: "failed", source_transfer_reversal: "trr_one" }]],
      ["failure under dispute", [{ ...other, status: "failed", failure_reason: "charge_for_pending_refund_disputed" }]],
      ["prior successful partial", [{ ...other, created: clock - 3600 }]],
      ["unknown status", [{ ...other, status: "unknown" }]],
      ["payment reversal on a failed partial", [{ ...other, status: "failed", transfer_reversal: "trr_one" }]],
      ["balance adjustment on a canceled partial", [{ ...other, status: "canceled", failure_balance_transaction: "txn_one" }]],
      ["external partial beside a terminal match", [{ ...exact, status: "failed" }, other]],
      ["external partial beside a successful match", [exact, other]],
    ]) {
      for (const elapsed of [60, 26 * 3600]) {
        it("requires review for " + name + " at " + elapsed + " seconds", async () => {
          await assert.rejects(scan(rows, elapsed), required);
        });
      }
    }
    for (const status of ["failed", "canceled"]) {
      it("keeps a clean " + status + " attempt separate from a later exact refund", async () => {
        const prior = { ...other, created: clock - 3600, status };
        assert.equal((await scan([prior], 60)).disposition, "ABSENT");
        assert.equal((await scan([exact, prior], 60)).providerResult.primaryRefundId, exact.id);
        await assert.rejects(scan([{ ...other, amount, status }], 60), required);
      });
    }
  });
}
