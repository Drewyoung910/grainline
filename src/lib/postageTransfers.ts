import type Stripe from "stripe";
import { comparePostageEvidence } from "./postageReview.ts";

type Transfer = Pick<Stripe.Transfer, "id" | "object" | "livemode" | "amount" | "currency"
  | "created" | "amount_reversed" | "reversed" | "destination" | "source_transaction"
  | "balance_transaction" | "metadata">;
type Deduction = Pick<Stripe.TransferReversal, "id" | "object" | "transfer" | "created" | "amount"
  | "currency" | "source_refund" | "balance_transaction" | "metadata">;
type Evidence = Parameters<typeof comparePostageEvidence>[0];

function ref(value: string | { id: string } | null) {
  return typeof value === "string" ? value : value?.id;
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
export function checkPostageTransfers(
  expected: Pick<Evidence, "transferId" | "destination"> & {
    labels: readonly (Evidence["labels"][number] & { repaymentId: string })[];
    chargeId: string; orderId: string; live: boolean;
  },
  original: Transfer, deductions: readonly Deduction[], repayments: readonly Transfer[],
) {
  const conflict = { state: "conflict" } as const;
  const { labels, transferId, destination, chargeId, orderId, live } = expected;
  if (!orderId || typeof live !== "boolean" || !/^ch_[A-Za-z0-9]+$/.test(chargeId)
    || !/^acct_[A-Za-z0-9]+$/.test(destination) || !validTransfer(original, live)
    || original.id !== transferId || ref(original.source_transaction) !== chargeId
    || ref(original.destination) !== destination || deductions.length !== labels.length
    || repayments.length !== labels.length) return conflict;

  const expectedIds = new Map(labels.map(l => [l.reversalId, l.repaymentId]));
  const byId = new Map(deductions.map(d => [d.id, d]));
  const balances = new Set([ref(original.balance_transaction)]);
  let total = 0;
  for (const label of labels) {
    const d = byId.get(label.reversalId);
    if (!d || d.object !== "transfer_reversal" || !/^trr_[A-Za-z0-9]+$/.test(d.id)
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
  for (const t of repayments) {
    const reversalId = t.metadata?.reversalId;
    const deduction = byId.get(reversalId);
    if (!deduction || t.id !== expectedIds.get(reversalId) || !validTransfer(t, live) || t.amount_reversed !== 0
      || t.created < deduction.created || ref(t.destination) !== destination
      || t.source_transaction !== null || t.metadata.orderId !== orderId
      || t.metadata.reason !== "postage_reimbursement" || t.metadata.transferId !== transferId) return conflict;
    balances.add(ref(t.balance_transaction));
    verified.push({ id: t.id, reversalId, transferId, destination, cents: t.amount,
      currency: t.currency, status: "paid" });
  }
  if (balances.size !== 1 + labels.length * 2
    || comparePostageEvidence({labels, transferId, destination, credits: [], repayments: verified}).state === "conflict") {
    return conflict;
  }
  return { state: "verified", repayments: verified } as const;
}
