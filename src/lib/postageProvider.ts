import type Stripe from "stripe";
import { checkPostageTransfers, inspectSingleRepayment } from "./postageTransfers.ts";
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
