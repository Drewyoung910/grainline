import type Stripe from "stripe";
import { comparePostageEvidence } from "./postageReview.ts";

type Transfer = Pick<Stripe.Transfer, "id" | "object" | "livemode" | "amount" | "currency"
  | "created" | "amount_reversed" | "reversed" | "destination" | "source_transaction"
  | "balance_transaction" | "metadata">;
type Deduction = Pick<Stripe.TransferReversal, "id" | "object" | "transfer" | "created" | "amount"
  | "currency" | "source_refund" | "balance_transaction" | "metadata">;
type Evidence = Parameters<typeof comparePostageEvidence>[0];

function ref(value: string | { id: string } | null) {
  // RegExp.test coerces arrays to strings while Set compares them by
  // identity. Require the same primitive for validation and deduplication.
  const id = typeof value === "string" ? value : value?.id;
  return typeof id === "string" ? id : undefined;
}

function validTransfer(t: Transfer, mode: boolean) {
  return t.object === "transfer" && /^tr_[a-zA-Z0-9]+$/.test(t.id) && t.livemode === mode
    && t.currency === "usd" && Number.isSafeInteger(t.amount) && t.amount > 0
    && Number.isSafeInteger(t.amount_reversed) && t.amount_reversed >= 0 && t.amount_reversed <= t.amount
    && t.reversed === (t.amount_reversed === t.amount)
    && Number.isSafeInteger(t.created) && t.created > 0
    && /^txn_[a-zA-Z0-9]+$/.test(ref(t.balance_transaction) ?? "");
}

// Read-only rehearsal. Inputs must come from independent, authenticated
// retrievals by persisted ID. Never select transfers by amount or metadata.
// A match describes the transfers only. It cannot authorize a refund.
type Label = Evidence["labels"][number] & { repaymentId: string };
type Expected<T> = Pick<Evidence, "transferId" | "destination"> & {
  labels: readonly T[];
  chargeId: string; orderId: string; live: boolean;
};

function inspectTransfers(
  expected: Expected<Omit<Label, "transactionId">>,
  original: Transfer, deductions: readonly Deduction[], repayments: readonly Transfer[],
) {
  const conflict = { state: "conflict" } as const;
  const { labels, transferId, destination, chargeId, orderId, live } = expected;
  if (!orderId || typeof live !== "boolean" || !/^ch_[A-Za-z0-9]+$/.test(chargeId)
    || !/^acct_[A-Za-z0-9]+$/.test(destination) || !validTransfer(original, live)
    || original.id !== transferId || ref(original.source_transaction) !== chargeId
    || ref(original.destination) !== destination || deductions.length !== labels.length
    || repayments.length !== labels.length) return conflict;

  if (!labels.length || new Set(labels.map(l => l.packageId)).size !== labels.length
    || new Set(labels.map(l => l.reversalId)).size !== labels.length
    || new Set(labels.map(l => l.repaymentId)).size !== labels.length) return conflict;
  const expectedLabels = new Map(labels.map(l => [l.reversalId, l]));
  const byId = new Map(deductions.map(d => [d.id, d]));
  const balances = new Set([ref(original.balance_transaction)]);
  let total = 0;
  for (const label of labels) {
    const d = byId.get(label.reversalId);
    if (!Number.isSafeInteger(label.cents) || label.cents < 1 || label.cents > 500000 || label.currency !== "usd"
      || !d || d.object !== "transfer_reversal" || !/^trr_[A-Za-z0-9]+$/.test(d.id)
      || ref(d.transfer) !== transferId || d.source_refund !== null
      || d.metadata?.orderId !== orderId || d.metadata.reason !== "label_cost_deduction"
      || d.amount !== label.cents || d.currency !== label.currency
      || !Number.isSafeInteger(d.created) || d.created < original.created
      || !/^txn_[A-Za-z0-9]+$/.test(ref(d.balance_transaction) ?? "")) return conflict;
    balances.add(ref(d.balance_transaction));
    total += d.amount;
  }
  if (!Number.isSafeInteger(total) || total > original.amount_reversed) return conflict;
  const verified: Evidence["repayments"][number][] = [];
  let reversed = false;
  for (const t of repayments) {
    const reversalId = t.metadata?.reversalId;
    const deduction = byId.get(reversalId);
    byId.delete(reversalId);
    const label = expectedLabels.get(reversalId);
    if (!deduction || !label || t.id !== label.repaymentId || t.id === transferId || !validTransfer(t, live)
      || t.amount !== label.cents
      || t.created < deduction.created || ref(t.destination) !== destination
      || t.source_transaction !== null || t.metadata.orderId !== orderId
      || t.metadata.reason !== "postage_reimbursement" || t.metadata.transferId !== transferId) return conflict;
    if (t.amount_reversed > 0) reversed = true;
    balances.add(ref(t.balance_transaction));
    verified.push({ id: t.id, reversalId, transferId, destination, cents: t.amount,
      currency: t.currency, status: t.amount_reversed ? "failed" : "paid" });
  }
  if (balances.size !== 1 + labels.length * 2) return conflict;
  if (reversed) return { state: "reversed" } as const;
  return { state: "verified", repayments: verified } as const;
}

export function checkPostageTransfers(
  expected: Expected<Label>, original: Transfer, deductions: readonly Deduction[], repayments: readonly Transfer[],
) {
  const result = inspectTransfers(expected, original, deductions, repayments);
  if (result.state !== "verified" || comparePostageEvidence({
    ...expected, credits: [], repayments: result.repayments,
  }).state === "conflict") return { state: "conflict" } as const;
  return result;
}

// A late reversal must pass the same identity, chronology, amount and
// destination checks as a new receipt. Never attribute a batch to one box.
export function inspectSingleRepayment(
  expected: Parameters<typeof inspectTransfers>[0], original: Transfer, deduction: Deduction, repayment: Transfer,
) {
  if (expected.labels.length !== 1) return "conflict";
  return inspectTransfers(expected, original, [deduction], [repayment]).state;
}

// Read-only comparison of one complete order snapshot. The IDs and amount
// must come from independent records. A match never dismisses a review.
type Correction = {
  packageId: string;
  reversedCents: number;
  repaymentReversalId: string;
  correctionId: string;
};

export function comparePostageCorrections(
  expected: Expected<Omit<Label, "transactionId">> & { corrections: readonly Correction[] },
  original: Transfer, deductions: readonly Deduction[], repayments: readonly Transfer[],
  reversals: readonly Deduction[], corrections: readonly Transfer[],
) {
  const conflict = { state: "conflict" } as const;
  const { labels, orderId, live, destination } = expected;
  if (inspectTransfers(expected, original, deductions, repayments).state !== "reversed"
    || !expected.corrections.length || expected.corrections.length !== corrections.length
    || corrections.length !== reversals.length) return conflict;

  const byPackage = new Map(expected.corrections.map(c => [c.packageId, c]));
  const byPayment = new Map(repayments.map(t => [t.id, t]));
  const byReversal = new Map(reversals.map(r => [r.id, r]));
  const byCorrection = new Map(corrections.map(t => [t.id, t]));
  const balances = new Set([original, ...deductions, ...repayments].map(t => ref(t.balance_transaction)));
  const deductionIds = new Set(deductions.map(d => d.id));
  const matched = [];
  for (const label of labels) {
    const payment = byPayment.get(label.repaymentId);
    if (!payment) return conflict;
    const link = byPackage.get(label.packageId);
    if (!link && payment.amount_reversed === 0) continue;
    if (!link || !payment.amount_reversed || link.reversedCents !== payment.amount_reversed) return conflict;
    const reversal = byReversal.get(link.repaymentReversalId);
    const correction = byCorrection.get(link.correctionId);
    if (!reversal || !correction || deductionIds.has(reversal.id)
      || byPayment.has(correction.id) || correction.id === original.id
      || reversal.object !== "transfer_reversal" || !/^trr_[A-Za-z0-9]+$/.test(reversal.id)
      || ref(reversal.transfer) !== payment.id || reversal.source_refund !== null
      || reversal.currency !== "usd" || reversal.amount !== link.reversedCents
      || !Number.isSafeInteger(reversal.created) || reversal.created < payment.created
      || !/^txn_[A-Za-z0-9]+$/.test(ref(reversal.balance_transaction) ?? "")
      || !validTransfer(correction, live) || correction.amount_reversed !== 0
      || correction.amount !== reversal.amount || correction.created < reversal.created
      || correction.source_transaction !== null || ref(correction.destination) !== destination
      || correction.metadata?.reason !== "postage_correction" || correction.metadata.orderId !== orderId
      || correction.metadata.packageId !== label.packageId || correction.metadata.repaymentId !== payment.id
      || correction.metadata.repaymentReversalId !== reversal.id) return conflict;

    byReversal.delete(reversal.id);
    byCorrection.delete(correction.id);
    balances.add(ref(reversal.balance_transaction));
    balances.add(ref(correction.balance_transaction));
    matched.push({ packageId: label.packageId, correctedCents: reversal.amount });
  }
  if (matched.length !== corrections.length || balances.size !== 1 + 2 * (labels.length + matched.length)) {
    return conflict;
  }
  return { state: "compared", packages: matched } as const;
}
