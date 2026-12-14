import { SETTLEMENT_CURRENCY } from "./money.ts";

// Compare a complete snapshot for one order. Never initiates a transfer,
// grants approval or releases a refund. The transfer destination must come
// from the original payment, even when the maker has since changed accounts.
type Money = { cents: number; currency: string };
type Label = Money & { packageId: string; transactionId: string; reversalId: string };
type Credit = Money & { id: string; transactionId: string; status: "pending" | "credited" | "denied" };
type Repayment = Money & {
  id: string; reversalId: string; transferId: string; destination: string;
  status: "pending" | "paid" | "failed";
};
type Snapshot = {
  transferId: string; destination: string;
  labels: readonly Label[]; credits: readonly Credit[]; repayments: readonly Repayment[];
};

function validId(id: string) {
  return typeof id === "string" && /^[A-Za-z0-9._:-]{1,255}$/.test(id);
}

function distinct(ids: string[]) {
  return ids.every(validId) && new Set(ids).size === ids.length;
}

function sameAmount(left: Money, right: Money) {
  return left.cents === right.cents && left.currency === right.currency;
}

export function comparePostageEvidence({ transferId, destination, labels, credits, repayments }: Snapshot) {
  // One full credit and one full reimbursement per deduction. Split records,
  // stale updates and duplicate receipts require investigation, never summing.
  const conflict = { state: "conflict" } as const;
  if (!validId(transferId) || !validId(destination) || !labels.length
    || !distinct(labels.map(l => l.packageId)) || !distinct(labels.map(l => l.transactionId))
    || !distinct(labels.map(l => l.reversalId)) || !distinct(credits.map(c => c.id))
    || !distinct(credits.map(c => c.transactionId)) || !distinct(repayments.map(r => r.id))
    || !distinct(repayments.map(r => r.reversalId))) return conflict;

  const byTransaction = new Map(credits.map(c => [c.transactionId, c]));
  const byReversal = new Map(repayments.map(r => [r.reversalId, r]));
  const packages = [];
  for (const label of labels) {
    const credit = byTransaction.get(label.transactionId);
    const repayment = byReversal.get(label.reversalId);
    if (label.currency !== SETTLEMENT_CURRENCY || !Number.isSafeInteger(label.cents) || label.cents < 1 || label.cents > 500000
      || (credit && (credit.id === label.transactionId || !sameAmount(label, credit) || !["pending", "credited", "denied"].includes(credit.status)))
      || (repayment && (!sameAmount(label, repayment) || repayment.transferId !== transferId
        || repayment.destination !== destination || repayment.id === transferId
        || !["pending", "paid", "failed"].includes(repayment.status)))) return conflict;
    byTransaction.delete(label.transactionId);
    byReversal.delete(label.reversalId);
    packages.push({
      packageId: label.packageId,
      carrier: credit?.status ?? "unknown",
      maker: repayment?.status ?? "unknown",
    } as const);
  }
  if (byTransaction.size || byReversal.size) return conflict;
  return {
    state: packages.every(p => p.carrier === "credited" && p.maker === "paid") ? "matched" : "review",
    packages,
  } as const;
}
