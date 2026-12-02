import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

type PayoutClient = Pick<Prisma.TransactionClient, "$queryRaw">;

export type OrderSellerPayoutClaim = Readonly<{
  attemptId: string;
  orderId: string;
  sellerProfileId: string;
  claimGeneration: number;
  attemptCount: number;
  stripeAccountId: string;
  stripeTransferId: string;
  maximumAmountCents: number;
  currency: string;
  idempotencyScope: string;
}>;

function record(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} is invalid`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, pattern: RegExp, max = 255) {
  if (
    typeof value !== "string"
    || value.length < 1
    || value.length > max
    || !pattern.test(value)
  ) {
    throw new TypeError(`${label} is invalid`);
  }
  return value;
}

function integer(
  value: unknown,
  label: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
) {
  const parsed = typeof value === "bigint" ? Number(value) : value;
  if (
    typeof parsed !== "number"
    || !Number.isSafeInteger(parsed)
    || parsed < min
    || parsed > max
  ) {
    throw new TypeError(`${label} is invalid`);
  }
  return parsed;
}

function parseClaim(value: unknown): OrderSellerPayoutClaim {
  const row = record(value, "Order seller payout claim");
  return Object.freeze({
    attemptId: text(
      row.attemptId,
      "Order seller payout attempt id",
      /^order-seller-payout-attempt:[0-9a-f-]{36}$/,
    ),
    orderId: text(row.orderId, "Order seller payout Order id", /^[A-Za-z0-9._:-]+$/, 191),
    sellerProfileId: text(
      row.sellerProfileId,
      "Order seller payout seller profile id",
      /^[A-Za-z0-9._:-]+$/,
      191,
    ),
    claimGeneration: integer(row.claimGeneration, "Order seller payout claim generation", 1),
    attemptCount: integer(row.attemptCount, "Order seller payout attempt count", 1, 10_000),
    stripeAccountId: text(row.stripeAccountId, "Order seller payout account", /^acct_[A-Za-z0-9]+$/),
    stripeTransferId: text(row.stripeTransferId, "Order seller payout transfer", /^tr_[A-Za-z0-9]+$/),
    maximumAmountCents: integer(row.maximumAmountCents, "Order seller payout maximum", 100),
    currency: text(row.currency, "Order seller payout currency", /^[a-z]{3}$/, 3),
    idempotencyScope: text(
      row.idempotencyScope,
      "Order seller payout idempotency scope",
      /^order-seller-payout:[A-Za-z0-9._:-]+:[0-9]+$/,
      191,
    ),
  });
}

export async function claimOrderSellerPayoutBatch(
  limit: number,
  client: PayoutClient = prisma,
): Promise<OrderSellerPayoutClaim[]> {
  const bounded = integer(limit, "Order seller payout batch limit", 1, 50);
  const rows = await client.$queryRaw<Array<{ result: unknown }>>(Prisma.sql`
    SELECT public.grainline_order_seller_payout_claim_batch(
      ${bounded}::integer
    ) AS result
  `);
  if (rows.length !== 1 || !Array.isArray(rows[0]?.result)) {
    throw new TypeError("Order seller payout batch returned invalid result");
  }
  return rows[0].result.map(parseClaim);
}

export async function finalizeOrderSellerPayout(
  input: {
    attemptId: string;
    claimGeneration: number;
    outcome: "SUBMITTED" | "FAILED";
    stripePayoutId?: string | null;
    amountCents?: number | null;
    errorSummary?: string | null;
  },
  client: PayoutClient = prisma,
) {
  const attemptId = text(
    input.attemptId,
    "Order seller payout attempt id",
    /^order-seller-payout-attempt:[0-9a-f-]{36}$/,
  );
  const generation = integer(
    input.claimGeneration,
    "Order seller payout claim generation",
    1,
  );
  if (input.outcome !== "SUBMITTED" && input.outcome !== "FAILED") {
    throw new TypeError("Order seller payout outcome is invalid");
  }
  const rows = await client.$queryRaw<Array<{ result: unknown }>>(Prisma.sql`
    SELECT public.grainline_order_seller_payout_finalize(
      ${attemptId}::text,
      ${BigInt(generation)}::bigint,
      ${input.outcome}::text,
      ${input.stripePayoutId ?? null}::text,
      ${input.amountCents ?? null}::integer,
      ${input.errorSummary ?? null}::text
    ) AS result
  `);
  if (rows.length !== 1) {
    throw new TypeError("Order seller payout finalizer returned invalid cardinality");
  }
  return record(rows[0]?.result, "Order seller payout finalizer result");
}

export async function orderSellerPayoutHealthSummary(
  client: PayoutClient = prisma,
) {
  const rows = await client.$queryRaw<Array<{
    overdue_eligible_count: unknown;
    stale_creating_count: unknown;
    stale_submitted_count: unknown;
    manual_review_count: unknown;
  }>>(Prisma.sql`
    SELECT overdue_eligible_count, stale_creating_count,
           stale_submitted_count, manual_review_count
      FROM public.grainline_order_seller_payout_health_summary()
  `);
  if (rows.length !== 1) {
    throw new TypeError("Order seller payout health returned invalid cardinality");
  }
  return Object.freeze({
    overdueEligibleCount: integer(
      rows[0]?.overdue_eligible_count,
      "Order seller payout overdue eligible count",
      0,
    ),
    staleCreatingCount: integer(
      rows[0]?.stale_creating_count,
      "Order seller payout stale creating count",
      0,
    ),
    staleSubmittedCount: integer(
      rows[0]?.stale_submitted_count,
      "Order seller payout stale submitted count",
      0,
    ),
    manualReviewCount: integer(
      rows[0]?.manual_review_count,
      "Order seller payout manual review count",
      0,
    ),
  });
}
