import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

// The text checks beside this file never run the code. These do.
const amounts = loadWithStubs("src/lib/checkoutAmounts.ts");
const {
  orderRefundProviderEvidence, recordSellerOrderRefund,
  recordBlockedCheckoutOrderRefund, recordReconciledBlockedCheckoutOrderRefund,
} = loadWithStubs("src/lib/orderRefundRecordAuthority.ts", {
  "@prisma/client": { Prisma: { sql: (strings, ...values) => ({ text: strings.join("?"), values }) } },
  "@/lib/db": { prisma: null },
  "@/lib/checkoutAmounts": amounts,
});

// $100 piece, $10 shipping, $2 wrap, $8 tax. The maker received $112 less 5% of $100.
const TRANSFER = 10_700;
const claim = {
  claimId: "claim", claimGeneration: 3n, source: "SELLER", sourceId: "source", sourceGeneration: null,
  refundAmountCents: 12_000, itemsSubtotalCents: 10_000, shippingAmountCents: 1_000,
  giftWrappingPriceCents: 200, taxAmountCents: 800, canReverseTransfer: true,
};
const evidence = {
  refundId: "re_1", refundStatus: "succeeded", transferReversalId: "trr_1", transferReversalAmountCents: TRANSFER,
};
const saved = {
  action: "recorded", orderId: "order", refundId: "re_1", refundAmountCents: 12_000, caseAction: "no_case",
  buyerUserId: "buyer", paymentEventId: "event", restoredActiveListingCount: 1,
};
const blockedClaim = { ...claim, source: "BLOCKED_CHECKOUT", sourceGeneration: 5n };
const reconciliationId = "order-refund-reconcile:" + "a".repeat(36);

function attempt(record, input, rows) {
  const queries = [];
  const client = { $queryRaw: async query => { queries.push(query); return rows; } };
  return { queries, result: record({ orderId: "order", evidence, ...input }, client) };
}
const seller = (input = {}, row = {}, rows = [{ result: { ...saved, ...row } }]) =>
  attempt(recordSellerOrderRefund, { actorUserId: "maker", claim, ...input }, rows);
const blocked = (input = {}, row = {}) => attempt(recordBlockedCheckoutOrderRefund,
  { claim: blockedClaim, ...input }, [{ result: { ...saved, caseAction: null, ...row } }]);
const reconciled = (input = {}) => attempt(recordReconciledBlockedCheckoutOrderRefund,
  { claim: blockedClaim, reconciliationId, ...input }, [{ result: { ...saved, caseAction: null } }]);

async function refusedBeforeSaving({ queries, result }, message) {
  await assert.rejects(result, message);
  assert.equal(queries.length, 0, "nothing may reach the database");
}

test("each refund path sends its own evidence and returns what was saved", async () => {
  const sale = seller();
  assert.equal((await sale.result).caseAction, "no_case");
  assert.match(sale.queries[0].text, /grainline_seller_refund_record\(/);
  assert.deepEqual(sale.queries[0].values, ["maker", "claim", 3n, "re_1", "succeeded", "trr_1", TRANSFER]);
  const stopped = blocked();
  assert.equal((await stopped.result).refundAmountCents, 12_000);
  assert.deepEqual(stopped.queries[0].values, ["source", 5n, "claim", 3n, "re_1", "succeeded", "trr_1", TRANSFER]);
  const recovered = reconciled();
  await recovered.result;
  assert.deepEqual(recovered.queries[0].values, [reconciliationId, "claim", 3n, "re_1", "succeeded", "trr_1", TRANSFER]);
});

test("a refund that did not take back the maker's money is never saved", async () => {
  const wrong = /mismatches required transfer-reversal/;
  for (const change of [
    { transferReversalId: null, transferReversalAmountCents: null },
    { transferReversalId: null }, { transferReversalAmountCents: null }, { transferReversalAmountCents: TRANSFER + 1 },
  ]) {
    await refusedBeforeSaving(seller({ evidence: { ...evidence, ...change } }), wrong);
    await refusedBeforeSaving(blocked({ evidence: { ...evidence, ...change } }), wrong);
  }
  const less = { ...evidence, transferReversalAmountCents: TRANSFER - 378 };
  // Fees may already have left a maker's transfer. A blocked checkout has none.
  await seller({ evidence: less }).result;
  await refusedBeforeSaving(blocked({ evidence: less }), wrong);
  await refusedBeforeSaving(reconciled({ evidence: less }), wrong);
});

test("a platform-funded refund cannot carry a maker reversal", async () => {
  const platform = { ...claim, canReverseTransfer: false };
  await refusedBeforeSaving(seller({ claim: platform }), /unexpected transfer-reversal/);
  await refusedBeforeSaving(seller({ claim: platform,
    evidence: { ...evidence, transferReversalId: null } }), /unexpected transfer-reversal/);
  await refusedBeforeSaving(seller({ claim: platform,
    evidence: { ...evidence, transferReversalAmountCents: null } }), /unexpected transfer-reversal/);
  const taxOnly = { ...claim, itemsSubtotalCents: 0, shippingAmountCents: 0, giftWrappingPriceCents: null };
  await seller({ claim: taxOnly,
    evidence: { ...evidence, transferReversalId: null, transferReversalAmountCents: null } }).result;
  await seller({ claim: platform,
    evidence: { ...evidence, transferReversalId: null, transferReversalAmountCents: null } }).result;
});

test("each path accepts only its own kind of claim", async () => {
  await refusedBeforeSaving(seller({ claim: blockedClaim }), /wrong claim family/);
  await refusedBeforeSaving(seller({ claim: { ...blockedClaim, sourceGeneration: null } }), /wrong claim family/);
  await refusedBeforeSaving(seller({ claim: { ...claim, sourceGeneration: 1n } }), /wrong claim family/);
  for (const path of [blocked, reconciled]) {
    await refusedBeforeSaving(path({ claim: { ...claim, sourceGeneration: 1n } }), /wrong claim family/);
    await refusedBeforeSaving(path({ claim: { ...blockedClaim, sourceGeneration: null } }), /wrong claim family/);
  }
  await refusedBeforeSaving(reconciled({ reconciliationId: "order-refund-reconcile:x" }), /identity is invalid/);
});

test("a saved result for another order, refund or amount is refused", async () => {
  for (const [row, message] of [
    [{ orderId: "other" }, /changed Order identity/], [{ refundId: "re_2" }, /changed refund identity/],
    [{ refundAmountCents: 11_999 }, /changed refund amount/], [{ refundAmountCents: "12000" }, /amount is invalid/],
    [{ action: "skipped" }, /action is invalid/], [{ caseAction: null }, /Case action is invalid/],
    [{ caseAction: "other" }, /Case action is invalid/], [{ paymentEventId: "" }, /payment event is invalid/],
    [{ paymentEventId: "x".repeat(192) }, /payment event is invalid/], [{ buyerUserId: 7 }, /buyer is invalid/],
    [{ restoredActiveListingCount: -1 }, /listing count is invalid/],
  ]) await assert.rejects(seller({}, row).result, message);
  await assert.rejects(blocked({}, { caseAction: "resolve" }).result, /unexpectedly returned a Case action/);
  for (const rows of [[], [{ result: saved }, { result: saved }]]) {
    await assert.rejects(seller({}, {}, rows).result, /invalid row count/);
  }
  for (const result of [null, [], "saved"]) {
    await assert.rejects(seller({}, {}, [{ result }]).result, /non-object/);
  }
  assert.equal((await seller({}, { action: "replay", caseAction: "replay", buyerUserId: null }).result).action, "replay");
});

test("Stripe's reply must name one refund in a usable state", () => {
  const reply = {
    primaryRefundId: "re_1", refundIds: ["re_1"], refundStatuses: ["succeeded"],
    accountingEvidence: { transferReversalId: "trr_1", transferReversalAmountCents: TRANSFER },
  };
  const read = change => orderRefundProviderEvidence({ ...reply, ...change });
  assert.deepEqual(read(), evidence);
  assert.deepEqual(read({ refundStatuses: [null], accountingEvidence: {} }),
    { refundId: "re_1", refundStatus: null, transferReversalId: null, transferReversalAmountCents: null });
  assert.equal(read({ accountingEvidence: { transferReversalId: null, transferReversalAmountCents: null } })
    .transferReversalAmountCents, null);
  for (const change of [
    { primaryRefundId: null }, { primaryRefundId: "ch_1" }, { refundIds: [] }, { refundIds: ["re_2"] },
    { refundIds: ["re_1", "re_2"] }, { refundStatuses: [] }, { refundStatuses: ["failed"] },
    { refundStatuses: ["canceled"] }, { accountingEvidence: null }, { accountingEvidence: [] },
    { accountingEvidence: { transferReversalId: "tr_1" } },
    { accountingEvidence: { transferReversalAmountCents: 1 } },
    { accountingEvidence: { transferReversalId: "trr_1", transferReversalAmountCents: 1.5 } },
    { accountingEvidence: { transferReversalId: "trr_1", transferReversalAmountCents: -1 } },
  ]) assert.throws(() => read(change), TypeError, JSON.stringify(change));
});
