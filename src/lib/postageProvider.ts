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

function validPackage(orderId: string, packageId: string, cents: number, live: boolean) {
  return typeof live === "boolean" && Number.isSafeInteger(cents) && cents > 0 && cents <= 500000
    && [orderId,packageId].every(id => typeof id === "string" && /^[A-Za-z0-9._:-]{1,255}$/.test(id));
}

function validRepayment({ label, live, transferId, orderId, chargeId, destination }: RepaymentBox) {
  const { reversalId, repaymentId } = label;
  if (![reversalId, repaymentId, transferId].every(id => typeof id === "string")
    || !/^tr_[A-Za-z0-9]{1,252}$/.test(transferId)
    || !/^trr_[A-Za-z0-9]{1,251}$/.test(reversalId)
    || !/^tr_[A-Za-z0-9]{1,252}$/.test(repaymentId) || repaymentId === transferId) return false;

  if (label.currency !== "usd" || !validPackage(orderId,label.packageId,label.cents,live)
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

// Carry the verified source identity through the order lock. A bare
// repayment or credit ID cannot establish which original sale was read.
type Challenge = {
  orderId: string; packageId: string; cents: number;
} & (
  | { reason: "repayment_changed"; reversedCents: number;
      refs: { transferId: string; chargeId: string; reversalId: string; repaymentId: string } }
  | { reason: "credit_changed"; creditedCents: number;
      refs: { transactionId: string; refundId: string; creditId: string } }
);
type ChallengeWriter = (change: Challenge) => Promise<unknown>;

async function reportChange(challenge: ChallengeWriter, change: Challenge) {
  try {
    const outcome = await challenge(change);
    if (outcome === "challenged" || outcome === "conflict") return outcome;
  } catch {
    // A lost response requires replay of the same verified change.
  }
  return "unavailable" as const;
}

// Recheck a previously matched repayment independently of carrier availability.
export async function recheckPostageRepayment(
  box: RepaymentBox, transfers: Readers["transfers"], challenge: ChallengeWriter,
) {
  if (!validRepayment(box)) return "conflict";
  const { live, transferId, orderId, chargeId, destination } = box;
  const { packageId, cents, currency, reversalId, repaymentId } = box.label;
  try {
    const records = await fetchTransfers(transfers, transferId, reversalId, repaymentId);
    const labels = [{ packageId, cents, currency, reversalId, repaymentId }];
    const state = inspectSingleRepayment({ live, transferId, orderId, chargeId, destination, labels }, ...records);
    if (state === "conflict") return "conflict";
    if (state === "verified") return "unchanged";
    return reportChange(challenge, {orderId, packageId, cents, reason:"repayment_changed",
      reversedCents:records[2].amount_reversed, refs:{ transferId, chargeId, reversalId, repaymentId }});
  } catch {
    return "unavailable";
  }
}

function validCarrierIds(transaction: string, refund: string) {
  return typeof transaction === "string" && typeof refund === "string"
    && shippoId.test(transaction) && shippoId.test(refund) && transaction !== refund;
}

function validCreditId(id: string, transaction: string, refund: string) {
  return typeof id === "string" && id !== transaction && id !== refund && /^[A-Za-z0-9._:-]{1,255}$/.test(id);
}

// Proposed billing adapter for the isolated rehearsal. Never infer a credit
// reversal from a missing row, carrier refund status or a transient read failure.
type CreditCheck = Pick<Box,"orderId" | "live"> & Pick<BillingCredit,"transactionId" | "refundId" | "cents">
  & { packageId:string; creditId:string };
type CreditObservation = Omit<BillingCredit,"status"> & { status:"posted" | "reversed" };

export async function recheckPostageCredit(
  expected: CreditCheck, read: (creditId:string) => Promise<CreditObservation | null>, challenge: ChallengeWriter,
) {
  const { orderId, packageId, live, transactionId, refundId, creditId, cents } = expected;
  if (!validCarrierIds(transactionId,refundId) || !validCreditId(creditId,transactionId,refundId)
    || !validPackage(orderId,packageId,cents,live)) return "conflict";
  try {
    const row = await read(creditId);
    if (!row) return "unavailable";
    if (row.id !== creditId || row.transactionId !== transactionId || row.refundId !== refundId
      || row.live !== live || row.currency !== "usd" || !Number.isSafeInteger(row.cents)
      || row.cents < 0 || row.cents > 500000) return "conflict";
    if (row.status === "posted" && row.cents === cents) return "unchanged";
    if (row.status !== "posted" && row.status !== "reversed") return "conflict";
    // A reversed entry contributes zero even if its face value is still shown.
    return reportChange(challenge, { orderId, packageId, cents, reason:"credit_changed",
      creditedCents:row.status === "reversed" ? 0 : row.cents, refs:{ transactionId, refundId, creditId } });
  } catch {
    return "unavailable";
  }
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
  if (!validRepayment(box) || !validCarrierIds(transactionId,refundId)) return conflict;

  if (billing && (billing.status !== "posted" || billing.refundId !== refundId || billing.transactionId !== transactionId
    || billing.live !== live || billing.currency !== "usd" || billing.cents !== label.cents
    || !validCreditId(billing.id,transactionId,refundId))) return conflict;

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
type CorrectionInput = Parameters<typeof comparePostageCorrections>[0];
type CorrectionSource = Pick<Stripe["transfers"], "retrieve" | "list" | "listReversals">;

// Ignore provider-supplied URLs. Only advance with an ID from the preceding
// page of the same collection. A short page is not an end-of-list signal.
async function readPages<T extends {id:string}>(
  read: (params: Stripe.PaginationParams) => Promise<Stripe.ApiList<T>>,
  maximum: number, idPattern: RegExp,
) {
  const rows: T[] = [];
  const seen = new Set<string>();
  const limit = 100;
  for (let page = 0; page < Math.ceil(maximum / limit) + 1; page++) {
    const cursor = rows.at(-1)?.id;
    const result = await read({limit, ...(cursor && {starting_after:cursor})});
    if (result.object !== "list" || !Array.isArray(result.data) || result.data.length > limit
      || rows.length + result.data.length > maximum || typeof result.has_more !== "boolean") return null;
    for (const row of result.data) {
      if (typeof row?.id !== "string" || !idPattern.test(row.id) || seen.has(row.id)) return null;
      seen.add(row.id);
      rows.push(row);
    }
    if (!result.has_more) return rows;
    if (!result.data.length || rows.length === maximum) return null;
  }
  return null;
}

// Capture exactly one copy before awaiting any provider response. The
// recorder and comparison must use the same IDs even on a late retry.
function correctionSnapshot(input: CorrectionInput) {
  if (!Array.isArray(input?.labels) || !Array.isArray(input.corrections)
    || !input.labels.length || input.labels.length > maxReceipts || !input.corrections.length
    || input.corrections.length > input.labels.length) return null;
  const { transferId, destination, orderId, chargeId, live } = input;
  const labels = input.labels.map(label => ({ ...label }));
  const corrections = input.corrections.map(link => ({ ...link }));
  const known = new Map(labels.map(label => [label.packageId,label]));
  const linked = new Map(corrections.map(link => [link.packageId,link]));
  const ids = new Set([transferId]);
  if (known.size !== labels.length || linked.size !== corrections.length) return null;
  for (const label of labels) {
    if (!validRepayment({transferId, destination, orderId, chargeId, live, label})) return null;
    ids.add(label.reversalId);
    ids.add(label.repaymentId);
  }
  for (const link of corrections) {
    const label = known.get(link.packageId);
    if (!label || !Number.isSafeInteger(link.reversedCents) || link.reversedCents < 1
      || link.reversedCents > label.cents || typeof link.correctionId !== "string"
      || !/^tr_[A-Za-z0-9]{1,252}$/.test(link.correctionId)
      || typeof link.repaymentReversalId !== "string"
      || !/^trr_[A-Za-z0-9]{1,251}$/.test(link.repaymentReversalId)) return null;
    ids.add(link.correctionId);
    ids.add(link.repaymentReversalId);
  }
  if (ids.size !== 1 + 2 * (labels.length + corrections.length)) return null;

  return { expected: { transferId, destination, orderId, chargeId, live, labels, corrections }, linked };
}

type Snapshot = NonNullable<ReturnType<typeof correctionSnapshot>>;

async function compareSnapshot({ expected, linked }: Snapshot, source: CorrectionSource) {
  const conflict = { state: "conflict" } as const;
  const { transferId, live, labels, corrections } = expected;
  // Rehearsal contract for future reimbursements. The original sale and
  // its deductions are independent of the dedicated postage transfer group.
  // The group scopes the read. Only persisted IDs can identify a payment.
  const group = "grainline_postage_" + transferId;
  if (group.length > 255) return conflict;
  const unavailable = {state:"unavailable"} as const;
  if (typeof source?.retrieve !== "function" || typeof source.list !== "function"
    || typeof source.listReversals !== "function") return unavailable;
  // Share a ten-second budget across reads. Never accept a partial snapshot.
  const deadline = performance.now() + 10_000;
  const options = () => {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) throw new Error("Postage comparison timed out");
    return { timeout: Math.min(timeout,remaining), maxNetworkRetries: 0 };
  };
  try {
    const original = await source.retrieve(transferId, options());
    if (original.id !== transferId || original.livemode !== live) return conflict;
    const history = await readPages(
      params => source.listReversals(transferId, params, options()), maxReceipts, /^trr_[A-Za-z0-9]{1,251}$/,
    );
    if (!history) return conflict;
    const payments = await readPages(
      params => source.list({...params, transfer_group:group}, options()),
      labels.length + corrections.length, /^tr_[A-Za-z0-9]{1,252}$/,
    );
    if (performance.now() >= deadline) return unavailable;
    if (!payments || payments.length !== labels.length + corrections.length) return conflict;
    const byPayment = new Map(labels.map(label => [label.repaymentId,label]));
    const fixes = [], repayments = [], reversals = [];
    for (const payment of payments) {
      const list = payment.reversals;
      if (payment.transfer_group !== group || list?.object !== "list" || list.has_more !== false
        || !Array.isArray(list.data)) return conflict;
      const label = byPayment.get(payment.id);
      const link = label && linked.get(label.packageId);
      if (list.data.length !== (link ? 1 : 0)) return conflict;
      if (link) {
        const reversal = list.data[0];
        if (reversal?.id !== link.repaymentReversalId) return conflict;
        reversals.push(reversal);
      }
      if (label) repayments.push(payment);
      else fixes.push(payment);
    }
    return comparePostageCorrections(expected, original, history, repayments, reversals, fixes);
  } catch {
    return unavailable;
  }
}

export async function readPostageCorrections(input: CorrectionInput, source: CorrectionSource) {
  const snapshot = correctionSnapshot(input);
  return snapshot ? compareSnapshot(snapshot, source) : {state:"conflict"} as const;
}

type CorrectionRow = Pick<RepaymentBox["label"], "reversalId" | "repaymentId" | "cents"> &
  { reversedCents: number; correctionId?: string; repaymentReversalId?: string };

// Test harness only. The recorder receives an immutable-by-value snapshot
// of the verified inputs, never the caller's mutable request or provider bodies.
export async function recordPostageCorrections(
  input: CorrectionInput, source: CorrectionSource,
  record: (order: string, transfer: string, charge: string, rows: Record<string, CorrectionRow>) => Promise<unknown>,
) {
  const snapshot = correctionSnapshot(input);
  if (!snapshot) return "conflict";
  const comparison = await compareSnapshot(snapshot, source);
  if (comparison.state !== "compared") return comparison.state;
  const { expected, linked } = snapshot;
  const rows = Object.fromEntries(expected.labels.map(({packageId, reversalId, repaymentId, cents}) => {
    const link = linked.get(packageId);
    return [packageId, { reversalId, repaymentId, cents, reversedCents:link?.reversedCents ?? 0,
      ...(link && { correctionId:link.correctionId, repaymentReversalId:link.repaymentReversalId }) }];
  }));
  try {
    const result = await record(expected.orderId, expected.transferId, expected.chargeId, rows);
    if (result === "recorded" || result === "replay" || result === "conflict") return result;
  } catch {
    // An ambiguous write must be retried with the original references.
  }
  return "unavailable";
}
