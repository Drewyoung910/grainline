import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { MakerBalanceClaim, MakerBalanceStore } from "@/lib/makerBalanceCollection";
import type { MakerBalancePayment, MakerBalancePaymentStore } from "@/lib/makerBalancePayment";
import type { MakerBalance, MakerBalanceCursor, StaffMakerBalance } from "@/lib/makerBalanceState";
import { isTextWithinCodePointRange } from "@/lib/textLength";

type Client = Pick<Prisma.TransactionClient, "$queryRaw">;
type Row = Record<string, unknown>;

function invalid(label: string): never {
  throw new TypeError(`Maker balance ${label} is invalid`);
}
function id(value: unknown, label: string) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,191}$/.test(value) ? value : invalid(label);
}
function cents(value: unknown, label: string) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : invalid(label);
}
function date(value: unknown, label: string) {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value : invalid(label);
}
function currency(value: unknown) {
  return typeof value === "string" && /^[a-z]{3}$/.test(value) ? value : invalid("currency");
}

/** The signed-in maker's own debt in cents. Zero when nothing is owed. */
export async function makerBalanceOwed(actorUserId: string, client: Client = prisma) {
  const rows = await client.$queryRaw<Row[]>(Prisma.sql`
    SELECT * FROM public.grainline_maker_balance_owner_total(${actorUserId}::text)
  `);
  if (rows.length !== 1) invalid("row count");
  const owedCents = cents(rows[0].owedCents, "total");
  // Money Grainline owes the maker is never shown as a debt.
  return { owedCents: Math.max(0, owedCents), currency: currency(rows[0].currency) };
}

export async function makerBalance(
  actorUserId: string, cursor: MakerBalanceCursor | null, limit: number, client: Client = prisma,
): Promise<MakerBalance> {
  const total = await makerBalanceOwed(actorUserId, client);
  const rows = await client.$queryRaw<Row[]>(Prisma.sql`
    SELECT * FROM public.grainline_maker_balance_owner_entries(${actorUserId}::text,
      ${cursor?.at ?? null}::timestamp(3), ${cursor?.id ?? null}::text, ${limit + 1}::integer)
  `);
  if (rows.length > limit + 1) invalid("page size");
  const entries = rows.slice(0, limit).map(row => ({
    id: id(row.id, "entry"),
    kind: id(row.kind, "kind"),
    amountCents: cents(row.amountCents, "amount"),
    orderId: row.orderId === null ? null : id(row.orderId, "order"),
    note: row.note === null ? null : isTextWithinCodePointRange(row.note, 1, 500) ? row.note : invalid("note"),
    createdAt: date(row.createdAt, "date"),
  }));
  const last = entries.at(-1);
  return { ...total, entries, next: rows.length > limit && last ? { at: last.createdAt, id: last.id } : null };
}

/** Longest-owing first. Staff connection only. */
export async function staffMakerBalances(
  client: Client, input: { actorUserId: string; cursor: MakerBalanceCursor | null; limit: number },
) {
  const rows = await client.$queryRaw<Row[]>(Prisma.sql`
    SELECT * FROM public.grainline_maker_balance_staff_page(${input.actorUserId}::text,
      ${input.cursor?.at ?? null}::timestamp(3), ${input.cursor?.id ?? null}::text, ${input.limit + 1}::integer)
  `);
  if (rows.length > input.limit + 1) invalid("page size");
  const makers = rows.slice(0, input.limit).map((row): StaffMakerBalance => {
    const owedCents = cents(row.owedCents, "total");
    if (owedCents < 1) invalid("total");
    return {
      sellerProfileId: id(row.sellerProfileId, "maker"),
      displayName: isTextWithinCodePointRange(row.displayName, 1, 100) ? row.displayName : invalid("maker name"),
      owedCents,
      currency: currency(row.currency),
      owedSince: date(row.owedSince, "date"),
      lastPaidAt: row.lastPaidAt === null ? null : date(row.lastPaidAt, "date"),
    };
  });
  const last = makers.at(-1);
  return { makers, next: rows.length > input.limit && last ? { at: last.owedSince, id: last.sellerProfileId } : null };
}

/**
 * Cancels the whole debt, once, only if it is still what staff saw. The
 * database rechecks the active ADMIN and writes the audit row with the entry.
 */
export async function cancelMakerBalance(
  client: Client, input: { actorUserId: string; sellerProfileId: string; expectedCents: number; reason: string },
) {
  const rows = await client.$queryRaw<Row[]>(Prisma.sql`
    SELECT public.grainline_maker_balance_staff_cancel(${input.actorUserId}::text,
      ${input.sellerProfileId}::text, ${input.expectedCents}::integer, ${input.reason}::text) AS result
  `);
  const result = rows.length === 1 ? rows[0].result : null;
  return result === "CANCELED" || result === "CHANGED" ? result : invalid("result");
}

async function single(client: Client, query: Prisma.Sql) {
  const rows = await client.$queryRaw<Array<{ result: unknown }>>(query);
  return rows.length === 1 ? rows[0].result : invalid("row count");
}

function age(value: unknown) {
  const elapsed = cents(value, "saved age");
  return elapsed >= 0 ? elapsed : invalid("saved age");
}

function positive(value: unknown, label: string) {
  const amount = cents(value, label);
  return amount > 0 ? amount : invalid(label);
}

/** One sale that can pay its maker's debt, with the amount already held. */
export async function claimMakerBalance(client: Client = prisma): Promise<MakerBalanceClaim | null> {
  const value = await single(client, Prisma.sql`SELECT public.grainline_maker_balance_collection_claim() AS result`);
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) invalid("claim");
  const row = value as Row;
  const reservedCents = positive(row.reservedCents, "reserved amount");
  const savedCents = row.savedCents === null ? null : positive(row.savedCents, "saved amount");
  if (savedCents !== null && savedCents > reservedCents) invalid("saved amount");
  return {
    orderId: id(row.orderId, "order"),
    generation: positive(row.generation, "generation"),
    attempts: positive(row.attempts, "attempt count"),
    transferId: typeof row.transferId === "string" && /^tr_[A-Za-z0-9]{1,200}$/.test(row.transferId) ? row.transferId : invalid("transfer"),
    currency: currency(row.currency),
    reservedCents, savedCents,
    savedAgeMs: savedCents === null ? null : age(row.savedAgeMs),
  };
}

export const makerBalanceStore: MakerBalanceStore = {
  async saveAmount(claim, amount) {
    return await single(prisma, Prisma.sql`
      SELECT public.grainline_maker_balance_collection_amount(${claim.orderId}::text,
        ${claim.generation}::bigint, ${amount}::integer) AS result
    `) === true;
  },
  async finish(claim, outcome, reversalId, error) {
    const result = await single(prisma, Prisma.sql`
      SELECT public.grainline_maker_balance_collection_finish(${claim.orderId}::text,
        ${claim.generation}::bigint, ${outcome}::text, ${reversalId}::text, ${error}::text) AS result
    `);
    return result === "TAKEN" || result === "RETRY" || result === "RELEASED" || result === "STALE" ? result : invalid("outcome");
  },
};

/** What one of the maker's own sales paid toward their debt. */
export async function makerBalancePaidByOrder(actorUserId: string, orderId: string, client: Client = prisma) {
  const paid = cents(await single(client, Prisma.sql`
    SELECT public.grainline_maker_balance_order_paid(${actorUserId}::text, ${orderId}::text) AS result
  `), "order payment");
  return paid >= 0 ? paid : invalid("order payment");
}

function payment(value: unknown): MakerBalancePayment {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalid("payment");
  const row = value as Row;
  return {
    id: id(row.id, "payment"),
    amountCents: positive(row.amountCents, "payment amount"),
    currency: currency(row.currency),
    createdAt: date(typeof row.createdAt === "string" ? new Date(row.createdAt) : row.createdAt, "date"),
    sessionId: row.sessionId === null ? null
      : typeof row.sessionId === "string" && /^cs_[A-Za-z0-9_]{1,250}$/.test(row.sessionId) ? row.sessionId : invalid("payment page"),
  };
}

export const makerBalancePaymentStore: MakerBalancePaymentStore = {
  async start(actorUserId) {
    const value = await single(prisma, Prisma.sql`
      SELECT public.grainline_maker_balance_payment_start(${actorUserId}::text) AS result
    `);
    return value === null ? null : payment(value);
  },
  async bind(paymentId, sessionId) {
    return await single(prisma, Prisma.sql`
      SELECT public.grainline_maker_balance_payment_bind(${paymentId}::text, ${sessionId}::text) AS result
    `) === true;
  },
  async finish(paymentId, sessionId, outcome, amountCents, paymentIntentId) {
    const result = await single(prisma, Prisma.sql`
      SELECT public.grainline_maker_balance_payment_finish(${paymentId}::text, ${sessionId}::text,
        ${outcome}::text, ${amountCents}::integer, ${paymentIntentId}::text) AS result
    `);
    return result === outcome ? outcome : invalid("payment outcome");
  },
};

/** The least recently checked payment whose Stripe page should have closed. */
export async function staleMakerBalancePayment(client: Client = prisma) {
  const value = await single(client, Prisma.sql`SELECT public.grainline_maker_balance_payment_stale() AS result`);
  if (value === null) return null;
  const row = payment(value);
  return row.sessionId ? { ...row, sessionId: row.sessionId } : invalid("payment page");
}
