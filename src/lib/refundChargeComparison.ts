import { SETTLEMENT_CURRENCY } from "./money.ts";
import type { PrismaClient } from "@prisma/client";
import type Stripe from "stripe";

// This interface deliberately has no refund, transfer, release or audit writer.
type Reader = {
  charges: Pick<Stripe["charges"], "retrieve">;
  refunds: Pick<Stripe["refunds"], "list">;
  disputes: Pick<Stripe["disputes"], "list">;
};

type Entry = {
  kind: "ledger" | "notice";
  event: string;
  refund: string | null;
  amount: number | null;
  currency: string;
  status: string | null;
  total: string | null;
  reversal: string | null;
  reversed: string | null;
};

type Snapshot = {
  revision: string;
  matchVersion: string | null;
  inspection: { version: string; claim: string; generation: string; source: string; scope: string } | null;
  charge: string;
  intent: string;
  currency: string;
  transfer: string | null;
  charged: number;
  recorded: number | null;
  reference: string | null;
  disputed: boolean;
  history: Entry[];
};

const options = { timeout: 4000, maxNetworkRetries: 0 };
const limit = 100;
const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function id(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id;
}

function chargeMatches(s: Snapshot, charge: Stripe.Charge) {
  const transfer = charge.transfer;
  return charge.object === "charge" && charge.id === s.charge && charge.livemode === false
    && charge.source_transfer === null && id(charge.payment_intent) === s.intent
    && charge.paid === true && charge.captured === true && charge.status === "succeeded"
    && charge.currency === s.currency && charge.amount === s.charged && charge.amount_captured === s.charged
    && (s.transfer === null ? transfer == null && charge.transfer_data === null
      : typeof transfer === "object" && transfer?.object === "transfer" && transfer.id === s.transfer
        && transfer.livemode === false && transfer.currency === s.currency
        && id(transfer.source_transaction) === s.charge && positive(transfer.amount)
        && transfer.amount <= s.charged && Number.isSafeInteger(transfer.amount_reversed)
        && transfer.amount_reversed >= 0 && transfer.amount_reversed <= transfer.amount);
}

function compare(s: Snapshot, charge: Stripe.Charge, refunds: Stripe.Refund[]) {
  const byId = new Map<string, Stripe.Refund>();
  const reversals = new Set<string>();
  const credits = new Set<string>();
  let sum = 0;
  let reversed = 0;
  let pending = false;
  let failed = false;
  for (const r of refunds) {
    if (r.object !== "refund" || typeof r.id !== "string" || !/^re_[A-Za-z0-9]{1,217}$/.test(r.id)
      || byId.has(r.id) || id(r.charge) !== s.charge || id(r.payment_intent) !== s.intent
      || !positive(r.amount) || r.amount > s.charged || r.currency !== s.currency
      || r.source_transfer_reversal !== null) return "incomplete";
    byId.set(r.id, r);
    const reversal = r.transfer_reversal;
    if (reversal !== null) {
      if (!s.transfer || typeof reversal !== "object" || reversal.object !== "transfer_reversal"
        || typeof reversal.id !== "string" || !/^trr_[A-Za-z0-9]{1,216}$/.test(reversal.id) || reversals.has(reversal.id)
        || id(reversal.transfer) !== s.transfer || id(reversal.source_refund) !== r.id
        || reversal.currency !== s.currency || !positive(reversal.amount) || reversal.amount > r.amount)
        return "reversal";
      reversals.add(reversal.id);
      reversed += reversal.amount;
    }
    const credit = r.failure_balance_transaction;
    if (r.status === "failed" || r.status === "canceled") {
      failed = true;
      if (r.failure_reason === "charge_for_pending_refund_disputed") return "dispute";
      if (r.status === "failed" || r.balance_transaction !== null || credit != null) {
        if (!credit || typeof credit !== "object" || credit.object !== "balance_transaction"
          || typeof credit.id !== "string" || !/^txn_[a-zA-Z0-9]+$/.test(credit.id) || credits.has(credit.id)
          || credit.type !== "refund_failure" || credit.amount !== r.amount
          || credit.currency !== s.currency || id(credit.source) !== r.id) return "credit";
        credits.add(credit.id);
      }
    } else if (credit != null || r.failure_reason != null) return "credit";
    else if (r.status === "succeeded") sum += r.amount;
    else if (r.status === "pending" || r.status === "requires_action") pending = true;
    else return "incomplete";
  }
  const transfer = charge.transfer;
  if (typeof transfer === "object" && transfer && transfer.amount_reversed !== reversed) return "reversal";
  if (failed) return "failed";
  if (pending) return "pending";
  if (!Number.isSafeInteger(sum) || !positive(sum) || sum > s.charged || sum !== s.recorded
    || sum !== charge.amount_refunded || charge.refunded !== (sum === s.charged)
    || !s.reference || !byId.has(s.reference)) return "difference";

  // Multiple notices can refer to one refund. Only the provider list is summed.
  // Describe the status only. Even a corroborated update says nothing
  // about other holds, transfer recovery or settlement. Never attest it.
  const statusUpdate = byId.size === 1 && sum === s.charged && s.transfer === null
    && charge.transfer === null && s.inspection === null && s.matchVersion === null
    && s.history.length === 2
    && s.history.some(e => e.kind === "ledger" && e.status === "pending")
    && s.history.some(e => e.kind === "notice" && e.status === "succeeded");
  const ledger: { subtotal: number; refund: Stripe.Refund }[] = [];
  const recordedReversals = new Set<string>();
  for (const entry of s.history) {
    const r = entry.refund && byId.get(entry.refund);
    if (!r || entry.amount !== r.amount || entry.currency !== r.currency
      || (entry.status !== r.status && !(statusUpdate && entry.kind === "ledger")) || !entry.event
      || (entry.total !== null && (!/^[1-9][0-9]*$/.test(entry.total)
        || Number(entry.total) > sum || Number(entry.total) < r.amount))) return "difference";
    if (entry.kind === "ledger") {
      if (entry.total === null && byId.size > 1) return "incomplete";
      ledger.push({ subtotal: Number(entry.total ?? sum), refund: r });
    } else if (entry.kind !== "notice") return "incomplete";
    if (entry.reversal !== null || entry.reversed !== null) {
      const reversal = r.transfer_reversal;
      if (!reversal || typeof reversal !== "object" || entry.reversal !== reversal.id
        || entry.reversed !== String(reversal.amount)) return "reversal";
      recordedReversals.add(reversal.id);
    }
  }
  // Sort by reported cents, never by webhook arrival. An ID contributes
  // once at its earliest subtotal. Several IDs can first appear together.
  // A local single-refund receipt need not have a charge-wide total.
  const recorded = new Set<string>();
  const increments = new Map<number, number>();
  for (const { subtotal, refund } of ledger.sort((a, b) => a.subtotal - b.subtotal)) {
    const cents = recorded.has(refund.id) ? 0 : refund.amount;
    recorded.add(refund.id);
    increments.set(subtotal, (increments.get(subtotal) ?? 0) + cents);
  }
  if (recorded.size !== byId.size) return "difference";
  let running = 0;
  for (const [subtotal, increment] of increments) {
    running += increment;
    if (running !== subtotal) return "difference";
  }
  if (recordedReversals.size !== reversals.size) return "reversal";
  return statusUpdate ? "updated" : "consistent";
}

export async function compareRefundCharge(
  client: Pick<PrismaClient, "$queryRaw">,
  provider: Reader,
  actor: string,
  order: string,
) {
  async function snapshot() {
    const rows = await client.$queryRaw<Array<{ evidence: Snapshot | null }>>`
      SELECT public.grainline_order_staff_refund_snapshot(${actor}::text, ${order}::text) AS evidence
    `;
    return rows.length === 1 ? rows[0].evidence : null;
  }
  const s = await snapshot();
  if (!s || !s.revision || typeof s.charge !== "string"
    || !/^ch_[A-Za-z0-9]{1,252}$/.test(s.charge) || typeof s.intent !== "string"
    || !/^pi_[A-Za-z0-9]{1,252}$/.test(s.intent) || !positive(s.charged) || s.currency !== SETTLEMENT_CURRENCY
    || (s.transfer !== null && (typeof s.transfer !== "string" || !/^tr_[A-Za-z0-9]{1,252}$/.test(s.transfer)))
    || !Array.isArray(s.history) || !s.history.length || s.history.length > limit) return "incomplete";
  if (s.disputed !== false) return "dispute";
  const getCharge = () => provider.charges.retrieve(s.charge, { expand: ["transfer"] }, options);
  const charge = await getCharge();
  if (!chargeMatches(s, charge)) return "incomplete";
  if (charge.disputed !== false) return "dispute";
  const [refunds, disputes] = await Promise.all([
    provider.refunds.list({ charge: s.charge, limit,
      expand: ["data.failure_balance_transaction", "data.transfer_reversal"] }, options),
    provider.disputes.list({ charge: s.charge, limit: 1 }, options),
  ]);
  if (disputes.object !== "list" || disputes.has_more !== false
    || !Array.isArray(disputes.data) || disputes.data.length) return "dispute";
  if (refunds.object !== "list" || refunds.has_more !== false || !Array.isArray(refunds.data)
    || !refunds.data.length || refunds.data.length > limit) return "incomplete";
  const result = compare(s, charge, refunds.data);
  const latest = await getCharge();
  if (!chargeMatches(s, latest) || latest.disputed !== false
    || latest.amount_refunded !== charge.amount_refunded || latest.refunded !== charge.refunded
    || (typeof latest.transfer === "object" && typeof charge.transfer === "object"
      && (latest.transfer?.amount_reversed !== charge.transfer?.amount_reversed
        || latest.transfer?.amount !== charge.transfer?.amount))
    || JSON.stringify(await snapshot()) !== JSON.stringify(s)) return "changed";
  if (result === "consistent" && s.inspection != null) {
    const { version, claim, generation, source, scope } = s.inspection;
    const metadata = refunds.data[0]?.metadata;
    if (s.matchVersion !== null || s.transfer !== null || charge.transfer !== null || latest.transfer !== null
      || refunds.data.length !== 1 || s.charged !== s.recorded || s.history.length !== 1
      || typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)
      || typeof claim !== "string" || !/^order_refund_claim_[a-f0-9-]{36}$/.test(claim)
      || typeof generation !== "string" || !/^[1-9][0-9]*$/.test(generation)
      || (source !== "SELLER" && source !== "BLOCKED_CHECKOUT")
      || scope !== `${source === "SELLER" ? "seller" : "blocked-checkout"}-refund:${claim}:FULL:${s.charged}`
      || metadata?.grainline_refund_claim_id !== claim
      || metadata.grainline_refund_claim_generation !== generation
      || metadata.grainline_refund_claim_source !== source
      || metadata.grainline_refund_idempotency_scope !== scope
      || metadata.grainline_refund_component !== "platform") return "difference";
    return { status: result, version, count: 1, cents: charge.amount_refunded, interrupted: true } as const;
  }
  if (result !== "consistent" || typeof s.matchVersion !== "string"
    || !/^[a-f0-9]{64}$/.test(s.matchVersion) || s.transfer !== null || refunds.data.length < 2) return result;
  return {
    status: result, version: s.matchVersion, count: refunds.data.length, cents: charge.amount_refunded,
  } as const;
}
