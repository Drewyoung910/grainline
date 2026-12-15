import * as crypto from "node:crypto";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as scanner from "../src/lib/refundProviderScan.ts";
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
  status: "succeeded", metadata: {}, balance_transaction: null, transfer_reversal: null, source_transfer_reversal: null,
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
    it("stops the replay before any recovery write or refund call", async () => {
      let creates = 0;
      let recoveries = 0;
      const now = Math.floor(Date.now() / 1000);
      const modules = {
        "node:crypto": crypto,
        "./refundProviderScan.ts": scanner,
        "@/lib/db": { prisma: {
          $queryRaw: async () => [{ provider_authorized_at: new Date((now - 60) * 1000) }],
        } },
        "@/lib/stripe": { stripe: { refunds: {
          list: async () => ({ data: [other, { ...other, id: "re_rest", amount: amount - other.amount }], has_more: false }),
        } } },
        "./caseStaffResolutionAuthority.ts": {
          recoverCaseStaffResolutionProvider: async () => { recoveries++; throw new Error("unexpected recovery"); },
        },
      };
      const subject = loadWithStubs(isCase
        ? "src/lib/caseRefundProviderReconciliation.ts"
        : "src/lib/orderRefundProviderReconciliation.ts", modules);
      const options = { createRefund: async () => { creates++; throw new Error("unexpected retry"); } };
      const pending = { ...claim, action: isCase ? "recovery_required" : "replay" };
      const replay = isCase
        ? subject.resolveCaseRefundProviderOutcome("admin", pending, options)
        : subject.resolveOrderRefundProviderOutcome(pending, options);
      await assert.rejects(replay, isCase
        ? subject.isCaseRefundProviderReconciliationRequiredError
        : subject.isOrderRefundProviderReconciliationRequiredError);
      assert.equal(creates, 0);
      assert.equal(recoveries, 0);
    });

    const inspectPages = (pages, retrieved = exact) => inspect(claim, {
      now: new Date((clock + 60) * 1000), providerAuthorizedAtSeconds: clock,
      client: {
        list: async () => pages.shift(),
        retrieve: async () => retrieved,
      },
    });
    const clean = { ...other, status: "failed" };
    const first = { data: [clean], has_more: true };
    for (const [name, pages] of [
      ["missing continuation flag", [{ data: [] }]],
      ["empty promised page", [first, { data: [], has_more: false }]],
      ["duplicate cursor", [first, first]],
      ["different payment", [{ data: [{ ...clean, payment_intent: "pi_wrong" }], has_more: false }]],
      ["invalid amount", [{ data: [{ ...clean, amount: 0 }], has_more: false }]],
    ]) {
      it("stops on " + name, async () => {
        await assert.rejects(inspectPages(pages), required);
      });
    }
    for (const patch of [
      { id: "re_wrong" }, { charge: "ch_wrong" }, { created: clock + 5 },
      { status: "failed" }, { amount: amount - 1 }, { currency: "eur" },
      { metadata: { ...exact.metadata, grainline_refund_claim_source: "OTHER" } },
      { transfer_reversal: { id: "trr_one", amount: amount + 1, currency: "usd" } },
      { transfer_reversal: { id: "trr_one", amount, currency: "usd", source_refund: "re_wrong" } },
    ]) {
      it("rejects inconsistent retrieved " + Object.keys(patch)[0], async () => {
        await assert.rejects(inspectPages([{ data: [exact], has_more: false }], { ...exact, ...patch }), required);
      });
    }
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
      for (const [name, patch] of [
        ["balance entry", { balance_transaction: "txn_original" }],
        ["expanded balance entry", { balance_transaction: { id: "txn_original", object: "balance_transaction" } }],
        ["no balance field", { balance_transaction: undefined }],
        ["missing reversal field", { transfer_reversal: undefined }],
        ["missing destination reversal field", { source_transfer_reversal: undefined }],
      ]) {
        it("does not infer absence or release from a " + status + " refund with " + name, async () => {
          const prior = { ...other, status, ...patch };
          const matched = { ...exact, status, ...patch };
          await assert.rejects(scan([prior], 60), required);
          await assert.rejects(scan([matched], 26 * 3600), required);
        });
      }

      it("checks both reads of a " + status + " claim for balance changes", async () => {
        const clean = { ...exact, status };
        const debit = { ...clean, balance_transaction: "txn_debit" };
        for (const [listed, retrieved] of [[clean, debit], [debit, clean]]) {
          await assert.rejects(inspect(claim, {
            providerAuthorizedAtSeconds: clock,
            client: { list: async () => ({ data: [listed], has_more: false }), retrieve: async () => retrieved },
          }), required);
        }
        assert.equal((await scan([clean], 26 * 3600)).disposition, "TERMINAL_NO_EFFECT");
        const posted = { ...exact, balance_transaction: "txn_posted" };
        assert.equal((await scan([posted], 60)).disposition, "USABLE_REFUND");
      });

      it("keeps a clean " + status + " attempt separate from a later exact refund", async () => {
        const prior = { ...other, created: clock - 3600, status };
        assert.equal((await scan([prior], 60)).disposition, "ABSENT");
        assert.equal((await scan([exact, prior], 60)).providerResult.primaryRefundId, exact.id);
        await assert.rejects(scan([{ ...other, amount, status }], 60), required);
      });
    }
  });
}
