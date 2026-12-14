import { SETTLEMENT_CURRENCY } from "./money.ts";
import type { Prisma } from "@prisma/client";
import { z } from "zod";

type StaffClient = Pick<Prisma.TransactionClient, "$queryRaw">;
const version = z.string().regex(/^[0-9a-f]{64}$/);
const parcel = z.uuid();
const entry = z.strictObject({
  parcel, ordinal:z.number().int().positive().nullable(),
  cents:z.number().int().min(0).max(500000).nullable(), currency:z.literal(SETTLEMENT_CURRENCY),
  state:z.enum(["pending","matched","acknowledged","challenged","mismatch"]),
  issues:z.strictObject({
    comparedCents:z.number().int().positive().nullable(),
    creditChanged:z.boolean(), pairChanged:z.boolean(), reversedCents:z.number().int().nonnegative(),
  }).optional(),
  version:version.nullable(),
});
const pageNumber = z.number().int().min(1).max(50);
const panel = z.strictObject({
  page:pageNumber, total:z.number().int().min(1).max(4950),
  entries:z.array(entry).min(1).max(100), closeVersion:version.nullable(),
})
  .refine(({entries,closeVersion,page,total}) =>
    entries.length === Math.min(100, total - (page - 1) * 100)
    && (!closeVersion || page * 100 >= total)
    && new Set(entries.map(row => row.parcel)).size === entries.length
    && entries.every(row => (row.state === "matched") === !!row.version
      && (row.state === "challenged" ? !!row.issues
        && (row.issues.creditChanged || row.issues.pairChanged || row.issues.reversedCents > 0)
        && (row.issues.comparedCents ?? 0) <= row.issues.reversedCents
        && row.issues.reversedCents <= (row.cents ?? 0) : row.issues === undefined)
      && (row.state === "pending" || !!row.cents)
      && (!closeVersion || row.state === "acknowledged")));
export type PostagePanel = z.infer<typeof panel>;
export const postageDecision = z.discriminatedUnion("action", [
  z.strictObject({action:z.literal("acknowledge"), parcel, version, creditDigest:version, repaymentDigest:version}),
  z.strictObject({action:z.literal("close"), version}),
]);

export async function readPostagePanel(client: StaffClient, actor: string, order: string, requestedPage = 1) {
  const page = pageNumber.parse(requestedPage);
  const rows = await client.$queryRaw<{result:unknown}[]>`
    SELECT public.grainline_postage_panel(${actor},${order},${page}::integer) AS result`;
  if (rows.length !== 1) throw new Error("Postage review unavailable");
  const result = panel.nullable().parse(rows[0].result);
  if (result && result.page !== Math.min(page, Math.ceil(result.total / 100))) {
    throw new Error("Postage review page changed");
  }
  return result;
}

export async function submitPostageDecision(client: StaffClient, actor: string, order: string,
  decision: z.infer<typeof postageDecision>) {
  const rows = decision.action === "close"
    ? await client.$queryRaw<{result:unknown}[]>`
        SELECT public.grainline_postage_close(${actor},${order},${decision.version}) AS result`
    : await client.$queryRaw<{result:unknown}[]>`
        SELECT public.grainline_postage_review(${actor},${order},${decision.parcel}::uuid,${decision.version},
          ${decision.creditDigest},${decision.repaymentDigest}) AS result`;
  const success = decision.action === "close" ? "closed" : "recorded";
  return rows.length === 1 && z.strictObject({ state:z.literal(success) }).safeParse(rows[0].result).success;
}
