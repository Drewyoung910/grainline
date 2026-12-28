import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { MakerFeeClaim, MakerFeeStore } from "@/lib/makerFeeProvider";

type Client = Pick<Prisma.TransactionClient, "$queryRaw">;

function text(value: unknown, label: string, pattern: RegExp) {
  if (typeof value !== "string" || value.length > 255 || !pattern.test(value)) {
    throw new TypeError(`Maker fee ${label} is invalid`);
  }
  return value;
}

function whole(value: unknown, label: string, minimum: number) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    throw new TypeError(`Maker fee ${label} is invalid`);
  }
  return value;
}

function parseClaim(value: unknown): MakerFeeClaim | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new TypeError("Maker fee claim is invalid");
  const row = value as Record<string, unknown>;
  return {
    orderId: text(row.orderId, "order", /^[A-Za-z0-9._:-]+$/),
    generation: whole(row.generation, "generation", 1),
    attempts: whole(row.attempts, "attempt count", 1),
    sessionId: text(row.sessionId, "checkout", /^cs_[A-Za-z0-9_]+$/),
    chargeId: text(row.chargeId, "charge", /^(?:ch|py)_[A-Za-z0-9]+$/),
    transferId: text(row.transferId, "transfer", /^tr_[A-Za-z0-9]+$/),
    currency: text(row.currency, "currency", /^[a-z]{3}$/),
    chargedTotalCents: row.chargedTotalCents === null ? null : whole(row.chargedTotalCents, "charge total", 1),
    savedQuote: row.cardFeeCents === null ? null : {
      cardFeeCents: whole(row.cardFeeCents, "card cost", 1),
      taxFeeCents: whole(row.taxFeeCents, "tax cost", 0),
    },
    refunded: row.refunded === true,
    savedAgeMs: row.cardFeeCents === null ? null : whole(row.quoteAgeMs, "saved age", 0),
  };
}

async function single<T>(rows: Promise<Array<{ result: T }>>) {
  const found = await rows;
  if (found.length !== 1) throw new TypeError("Maker fee operation returned invalid cardinality");
  return found[0].result;
}

export async function claimMakerFee(client: Client = prisma) {
  return parseClaim(await single(client.$queryRaw<Array<{ result: unknown }>>(Prisma.sql`
    SELECT public.grainline_order_maker_fee_claim() AS result
  `)));
}

export const makerFeeStore: MakerFeeStore = {
  async saveQuote(claim, quote) {
    return (await single(prisma.$queryRaw<Array<{ result: unknown }>>(Prisma.sql`
      SELECT public.grainline_order_maker_fee_quote(${claim.orderId}::text, ${claim.generation}::bigint,
        ${quote.cardFeeCents}::integer, ${quote.taxFeeCents}::integer) AS result
    `))) === true;
  },
  async finish(claim, outcome, reversalId, error) {
    return text(await single(prisma.$queryRaw<Array<{ result: unknown }>>(Prisma.sql`
      SELECT public.grainline_order_maker_fee_finish(${claim.orderId}::text, ${claim.generation}::bigint,
        ${outcome}::text, ${reversalId}::text, ${error}::text) AS result
    `)), "outcome", /^[A-Z_]{3,16}$/);
  },
};

export type SellerMakerFee = {
  status: "PENDING" | "TAKEN" | "OWED" | "SKIPPED" | "NOT_APPLICABLE" | "MANUAL_REVIEW";
  platformFeeCents: number;
  cardFeeCents: number | null;
  taxFeeCents: number | null;
};

/** The maker's own order only. Null for orders from before fees were recorded. */
export async function sellerMakerFee(actorUserId: string, orderId: string): Promise<SellerMakerFee | null> {
  const rows = await prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT * FROM public.grainline_order_maker_fee_seller_read(${actorUserId}::text, ${orderId}::text)
  `);
  if (rows.length > 1) throw new TypeError("Maker fee read returned invalid cardinality");
  const row = rows[0];
  if (!row) return null;
  const status = row.status === "PROCESSING" ? "PENDING" : row.status;
  if (status !== "PENDING" && status !== "TAKEN" && status !== "OWED" && status !== "SKIPPED"
    && status !== "NOT_APPLICABLE" && status !== "MANUAL_REVIEW") throw new TypeError("Maker fee status is invalid");
  return {
    status,
    platformFeeCents: whole(row.platformFeeCents, "platform fee", 0),
    cardFeeCents: row.cardFeeCents === null ? null : whole(row.cardFeeCents, "card cost", 1),
    taxFeeCents: row.taxFeeCents === null ? null : whole(row.taxFeeCents, "tax cost", 0),
  };
}
