import type Stripe from "stripe";
import { checkPostageTransfers, comparePostageCorrections, inspectSingleRepayment } from "./postageTransfers.ts";
import { readResponseTextWithTimeout } from "./responseText.ts";

type Expected = Parameters<typeof checkPostageTransfers>[0];
type Box = Omit<Expected, "labels"> & {
  label: Expected["labels"][number] & { refundId: string };
};

// A separate, authenticated billing entry is required for the amount.
// Shipping rates, label costs and refund status cannot supply this record.
type BillingCredit = {
  id: string; refundId: string; transactionId: string; live: boolean;
  currency: string; cents: number; status: "posted";
};
type Readers = {
  transfers: Pick<Stripe["transfers"], "retrieve" | "retrieveReversal">;
  shippoKey: string;
  request: typeof fetch;
};

const shippoId = /^[a-f0-9]{32}$/;
const timeout = 4000;

type RepaymentBox = Omit<Box, "label"> & { label: Omit<Box["label"], "refundId" | "transactionId"> };

function validRepayment({ label, live, transferId, orderId, chargeId, destination }: RepaymentBox) {
  const { reversalId, repaymentId } = label;
  if (![reversalId, repaymentId, transferId].every(id => typeof id === "string")
    || typeof live !== "boolean" || !/^tr_[A-Za-z0-9]{1,252}$/.test(transferId)
    || !/^trr_[A-Za-z0-9]{1,251}$/.test(reversalId)
    || !/^tr_[A-Za-z0-9]{1,252}$/.test(repaymentId) || repaymentId === transferId) return false;

  if (label.currency !== "usd" || !Number.isSafeInteger(label.cents) || label.cents <= 0 || label.cents > 500000
    || ![label.packageId, orderId].every(id => typeof id === "string" && /^[A-Za-z0-9._:-]{1,255}$/.test(id))
    || typeof chargeId !== "string" || !/^ch_[A-Za-z0-9]+$/.test(chargeId)
    || typeof destination !== "string" || !/^acct_[A-Za-z0-9]+$/.test(destination)) return false;

  return true;
}

function fetchTransfers(transfers: Readers["transfers"], transfer: string, reversal: string, repayment: string) {
  const options = { timeout, maxNetworkRetries: 0 };
  return Promise.all([
    transfers.retrieve(transfer, options),
    transfers.retrieveReversal(transfer, reversal, options),
    transfers.retrieve(repayment, options),
  ]);
}

// Recheck a previously matched repayment independently of carrier availability.
// Only the receipt writer can bind the reference to a previously recorded pair.
export async function recheckPostageRepayment(
  box: RepaymentBox, transfers: Readers["transfers"],
  challenge: (orderId: string, packageId: string, reason: "repayment_changed", reference: string, reversedCents: number) => Promise<unknown>,
) {
  if (!validRepayment(box)) return "conflict";
  const { live, transferId, orderId, chargeId, destination } = box;
  const label = { ...box.label };
  try {
    const records = await fetchTransfers(transfers, transferId, label.reversalId, label.repaymentId);
    const state = inspectSingleRepayment({ live, transferId, orderId, chargeId, destination, labels: [label] }, ...records);
    if (state === "conflict") return "conflict";
    if (state === "verified") return "unchanged";
    const outcome = await challenge(orderId, label.packageId, "repayment_changed", label.repaymentId, records[2].amount_reversed);
    if (outcome === "challenged" || outcome === "conflict") return outcome;
  } catch {
    // An inconclusive read or write must not release a hold.
  }
  return "unavailable";
}

// One box per background check, never during checkout. All IDs must come
// from trusted records. No discovery by metadata, amount or list position.
export async function readPostagePair(box: Box, billing: BillingCredit | null, readers: Readers) {
  const conflict = { state: "conflict" } as const;
  const unavailable = { state: "unavailable" } as const;
  const { live, transferId, orderId, chargeId, destination } = box;
  const label = { ...box.label };
  billing = billing && { ...billing };
  const { transactionId, refundId, reversalId, repaymentId } = label;
  if (!validRepayment(box) || typeof transactionId !== "string" || typeof refundId !== "string"
    || !shippoId.test(transactionId) || !shippoId.test(refundId) || transactionId === refundId) return conflict;

  if (billing && (billing.status !== "posted" || billing.refundId !== refundId || billing.transactionId !== transactionId
    || billing.live !== live || billing.currency !== "usd" || billing.cents !== label.cents
    || typeof billing.id !== "string" || billing.id === transactionId || billing.id === refundId
    || !/^[A-Za-z0-9._:-]{1,255}$/.test(billing.id))) return conflict;

  try {
    if (!readers.shippoKey?.startsWith(live ? "shippo_live_" : "shippo_test_")) return conflict;
    const response = await readers.request(`https://api.goshippo.com/refunds/${refundId}/`, {
      method: "GET", headers: { Authorization: `ShippoToken ${readers.shippoKey}` },
      signal: AbortSignal.timeout(timeout), redirect: "error", cache: "no-store",
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return unavailable;
    }
    const body = await readResponseTextWithTimeout(response);
    if (new TextEncoder().encode(body).length >= 4096) return unavailable;
    const refund = JSON.parse(body);
    if (refund?.object_id !== refundId || refund.transaction !== transactionId || refund.test !== !live) {
      return conflict;
    }
    if (refund.status === "PENDING" || refund.status === "QUEUED") {
      return billing ? conflict : { state: "pending" } as const;
    }
    if (refund.status !== "SUCCESS") return conflict;
    if (!billing) return { state: "needs_billing" } as const;

    const [original, deduction, repayment] = await fetchTransfers(readers.transfers, transferId, reversalId, repaymentId);
    const result = checkPostageTransfers(
      { live, transferId, orderId, chargeId, destination, labels: [label] }, original, [deduction], [repayment],
    );
    if (result.state !== "verified") return conflict;
    return {
      state: "matched",
      credit: { id: billing.id, transactionId, currency: billing.currency, cents: billing.cents, status: "credited" },
      repayment: result.repayments[0],
    } as const;
  } catch {
    // Never expose provider bodies, credentials or private shipping data.
    return unavailable;
  }
}

type Receipt = Pick<Box, "orderId" | "transferId" | "chargeId"> &
  Pick<Box["label"], "packageId" | "transactionId" | "reversalId" | "refundId" | "cents" | "currency"> &
  { creditId: string; repaymentId: string };

// Disposable rehearsal only. A timeout after the write is ambiguous. Retry
// the same references and let the database distinguish replay from conflict.
export async function reconcilePostagePair(
  box: Box, billing: BillingCredit | null, readers: Readers,
  record: (receipt: Receipt) => Promise<unknown>,
) {
  const { orderId, transferId, chargeId } = box;
  const { packageId, refundId } = box.label;
  const pair = await readPostagePair(box, billing, readers);
  if (pair.state !== "matched") return pair.state;
  try {
    const result = await record({
      orderId, transferId, chargeId, packageId, refundId,
      transactionId: pair.credit.transactionId, reversalId: pair.repayment.reversalId,
      cents: pair.credit.cents, currency: pair.credit.currency,
      creditId: pair.credit.id, repaymentId: pair.repayment.id,
    });
    if (result === "recorded" || result === "replay" || result === "conflict" || result === "challenged") {
      return result;
    }
  } catch {
    // Do not return database exceptions or provider references to callers.
  }
  return "unavailable";
}

// The order readers allow up to 50 lines of 99 units. Cart writes currently
// cap the combined quantity at 200. Keep network work bounded independently.
const maxReceipts = 4950;
const maxLabelsForIndividualReads = 100;
type Comparison = Parameters<typeof comparePostageCorrections>;
type CorrectionSource = Readers["transfers"] | {
  // Test harness only. Supply independently retrieved records for the whole
  // order, never client input, individual staff pages or a partial export.
  records: {
    original: Comparison[1];
    deductions: Comparison[2];
    repayments: Comparison[3];
    reversals: Comparison[4];
    fixes: Comparison[5];
  };
};

export async function readPostageCorrections(input: Comparison[0], source: CorrectionSource) {
  const conflict = { state: "conflict" } as const;
  if (!input.labels.length || input.labels.length > maxReceipts || !input.corrections.length
    || input.corrections.length > input.labels.length) return conflict;
  const { transferId, destination, orderId, chargeId, live } = input;
  const labels = input.labels.map(label => ({...label}));
  const corrections = input.corrections.map(link => ({...link}));
  const expected = { transferId, destination, orderId, chargeId, live, labels, corrections };
  const known = new Map(labels.map(label => [label.packageId,label]));
  const linked = new Map(corrections.map(link => [link.packageId,link]));
  const ids = new Set([transferId]);
  if (known.size !== labels.length || linked.size !== corrections.length) return conflict;
  for (const label of labels) {
    if (!validRepayment({transferId, destination, orderId, chargeId, live, label})) return conflict;
    ids.add(label.reversalId);
    ids.add(label.repaymentId);
  }
  for (const link of corrections) {
    const label = known.get(link.packageId);
    if (!label || !Number.isSafeInteger(link.reversedCents) || link.reversedCents < 1
      || link.reversedCents > label.cents || typeof link.correctionId !== "string"
      || !/^tr_[A-Za-z0-9]{1,252}$/.test(link.correctionId)
      || typeof link.repaymentReversalId !== "string"
      || !/^trr_[A-Za-z0-9]{1,251}$/.test(link.repaymentReversalId)) return conflict;
    ids.add(link.correctionId);
    ids.add(link.repaymentReversalId);
  }
  if (ids.size !== 1 + 2 * (labels.length + corrections.length)) return conflict;

  // A provider client always uses the retrieval path, even if an SDK
  // version happens to expose a property called records.
  if (!("retrieve" in source)) {
    if (!Object.hasOwn(source, "records")) return conflict;
    try {
      const { original, deductions, repayments, reversals, fixes } = source.records;
      if (!Array.isArray(deductions) || deductions.length !== labels.length
        || !Array.isArray(repayments) || repayments.length !== labels.length
        || !Array.isArray(reversals) || reversals.length !== corrections.length
        || !Array.isArray(fixes) || fixes.length !== corrections.length) return conflict;
      return comparePostageCorrections(expected, original, deductions, repayments, reversals, fixes);
    } catch {
      return conflict;
    }
  }
  // Larger reviews require complete records. Do not start hundreds of
  // requests, split verification by page or treat missing data as a mismatch.
  if (labels.length > maxLabelsForIndividualReads) return { state: "unavailable" } as const;
  const transfers = source;
  // Share a ten-second budget across reads. Never accept a partial snapshot.
  const deadline = performance.now() + 10_000;
  const options = () => {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) throw new Error("Postage comparison timed out");
    return { timeout: Math.min(timeout,remaining), maxNetworkRetries: 0 };
  };
  try {
    const original = await transfers.retrieve(transferId, options());
    const deductions = [], repayments = [], reversals = [], fixes = [];
    for (const label of labels) {
      const [deduction, repayment] = await Promise.all([
        transfers.retrieveReversal(transferId, label.reversalId, options()),
        transfers.retrieve(label.repaymentId, options()),
      ]);
      deductions.push(deduction);
      repayments.push(repayment);
      const link = linked.get(label.packageId);
      if (!link) continue;
      const [reversal, fix] = await Promise.all([
        transfers.retrieveReversal(label.repaymentId, link.repaymentReversalId, options()),
        transfers.retrieve(link.correctionId, options()),
      ]);
      reversals.push(reversal);
      fixes.push(fix);
    }
    if (performance.now() >= deadline) return { state: "unavailable" } as const;
    return comparePostageCorrections(expected, original, deductions, repayments, reversals, fixes);
  } catch {
    return { state: "unavailable" } as const;
  }
}

type CorrectionInput = Parameters<typeof readPostageCorrections>[0];
type CorrectionRow = Pick<RepaymentBox["label"], "reversalId" | "repaymentId" | "cents"> &
  { reversedCents: number; correctionId?: string; repaymentReversalId?: string };

// Test harness only. The recorder receives an immutable-by-value snapshot
// of the verified inputs, never the caller's mutable request or provider bodies.
export async function recordPostageCorrections(
  input: CorrectionInput, source: CorrectionSource,
  record: (order: string, transfer: string, charge: string, rows: Record<string, CorrectionRow>) => Promise<unknown>,
) {
  if (input.labels.length > maxReceipts || input.corrections.length > maxReceipts) return "conflict";
  const snapshot = { ...input, labels: input.labels.map(label => ({...label})),
    corrections: input.corrections.map(link => ({...link})) };
  const comparison = await readPostageCorrections(snapshot, source);
  if (comparison.state !== "compared") return comparison.state;
  const links = new Map(snapshot.corrections.map(link => [link.packageId,link]));
  const rows = Object.fromEntries(snapshot.labels.map(({packageId, reversalId, repaymentId, cents}) => {
    const link = links.get(packageId);
    return [packageId, { reversalId, repaymentId, cents, reversedCents:link?.reversedCents ?? 0,
      ...(link && { correctionId:link.correctionId, repaymentReversalId:link.repaymentReversalId }) }];
  }));
  try {
    const result = await record(snapshot.orderId,snapshot.transferId,snapshot.chargeId,rows);
    if (result === "recorded" || result === "replay" || result === "conflict") return result;
  } catch {
    // An ambiguous write must be retried with the original references.
  }
  return "unavailable";
}
