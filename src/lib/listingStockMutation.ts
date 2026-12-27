import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { ConfirmedInventoryStockState } from "./stockMutationState.ts";

// A receipt is co-committed user-workflow evidence, not an expiring cache lock.
// Unknown requests older than this window cannot be applied after receipt retention.
export const STOCK_MUTATION_WINDOW_MS = 24 * 60 * 60 * 1000;
export class StockMutationConflict extends Error {}
export function currentInventoryStockState(listing: {
  listingType: "IN_STOCK" | "MADE_TO_ORDER";
  stockQuantity: number | null;
}): ConfirmedInventoryStockState {
  if (listing.listingType === "MADE_TO_ORDER" && listing.stockQuantity === null) {
    return { kind: "NO_MANUAL_STOCK" };
  }
  if (listing.listingType === "IN_STOCK" && typeof listing.stockQuantity === "number"
    && Number.isSafeInteger(listing.stockQuantity) && listing.stockQuantity >= 0 && listing.stockQuantity <= 1_000_000) {
    return { kind: "IN_STOCK", quantity: listing.stockQuantity };
  }
  throw new StockMutationConflict("Listing stock state is inconsistent. Refresh inventory before saving again.");
}
export class StockMutationNotApplied extends StockMutationConflict {
  readonly mutationId: string;
  readonly currentStockState: ConfirmedInventoryStockState;
  constructor(message: string, mutationId: string, currentStockState: ConfirmedInventoryStockState) {
    super(message);
    this.mutationId = mutationId;
    this.currentStockState = currentStockState;
  }
}
export class StockMutationExpired extends StockMutationNotApplied {
  constructor(mutationId: string, currentStockState: ConfirmedInventoryStockState) {
    super(
      "This stock save was not applied: its time window expired. Review current stock and check your device clock before saving again.",
      mutationId,
      currentStockState,
    );
  }
}
export type StockMutationIdentity = { mutationId: string; issuedAt: number };
type Client = Pick<Prisma.TransactionClient, "$queryRaw" | "systemAuditLog">;
type Scope = { listingId: string; sellerId: string; actorId: string };
export type LockedListingStock = {
  id: string; title: string; stockQuantity: number | null; listingType: "IN_STOCK" | "MADE_TO_ORDER";
  status: string; isPrivate: boolean; archivedAt: Date | null; rejectionReason: string | null;
};
export type AppliedListingStock = {
  id: string; title: string; stockQuantity: number | null; status: string;
  previousStockQuantity: number | null; previousStatus: string;
};
const ACTION = "MANUAL_LISTING_STOCK_ADJUSTMENT";

export function validStockMutationIdentity(value: StockMutationIdentity) {
  return typeof value.mutationId === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.mutationId)
    && Number.isSafeInteger(value.issuedAt) && value.issuedAt > 0;
}

export async function lockListingStock(client: Client, scope: Pick<Scope, "listingId" | "sellerId">) {
  const [listing] = await client.$queryRaw<LockedListingStock[]>`
    SELECT *
      FROM public.grainline_listing_owner_stock_lock(
        ${scope.listingId}::text,
        ${scope.sellerId}::text
      )
  `;
  return listing ?? null;
}

// A checkout may need the current stock model to finish or unwind. Check
// under the listing lock, even for made-to-order pieces with no reserved stock.
export async function assertListingTypeChangeAvailable(
  client: Pick<Client, "$queryRaw">,
  scope: Pick<Scope, "actorId" | "listingId">,
) {
  const rows = await client.$queryRaw<Array<{ hasCheckoutReservations: boolean }>>`
    SELECT "hasCheckoutReservations"
      FROM public.grainline_listing_delete_reference_state(${scope.actorId}::text, ${scope.listingId}::text)
  `;
  if (rows.length !== 1 || rows[0]?.hasCheckoutReservations !== false) {
    throw new StockMutationConflict("A checkout may still be open. Keep the current listing type or try again later.");
  }
}

export async function applyListingStockMutation(
  client: Client,
  input: {
    listingId: string;
    sellerId: string;
    applyDelta: boolean;
    stockDelta: number;
    quantity: number;
  },
) {
  if (
    typeof input.applyDelta !== "boolean"
    || !Number.isSafeInteger(input.stockDelta)
    || input.stockDelta < -1_000_000
    || input.stockDelta > 1_000_000
    || !Number.isSafeInteger(input.quantity)
    || input.quantity < 0
    || input.quantity > 1_000_000
    || (!input.applyDelta && input.stockDelta !== 0)
  ) {
    throw new StockMutationConflict("Invalid stock operation. Refresh inventory.");
  }
  const rows = await client.$queryRaw<AppliedListingStock[]>`
    SELECT *
      FROM public.grainline_listing_owner_stock_apply(
        ${input.listingId}::text,
        ${input.sellerId}::text,
        ${input.applyDelta}::boolean,
        ${input.stockDelta}::integer,
        ${input.quantity}::integer
      )
  `;
  if (rows.length > 1) {
    throw new Error("Listing stock authority returned duplicate rows");
  }
  return rows[0] ?? null;
}

export async function prepareListingStockMutation(
  client: Client, scope: Scope, identity: StockMutationIdentity,
  payload: Record<string, string | number | null>, now = Date.now,
) {
  if (!validStockMutationIdentity(identity)) throw new StockMutationConflict("Invalid stock operation. Refresh inventory.");
  const listing = await lockListingStock(client, scope);
  if (!listing) return null;
  const id = `stock-adjustment:${createHash("sha256")
    .update(JSON.stringify([scope.actorId, scope.listingId, identity.mutationId])).digest("hex")}`;
  const requestHash = createHash("sha256").update(JSON.stringify({
    issuedAt: identity.issuedAt,
    payload: Object.fromEntries(Object.entries(payload).sort(([a], [b]) => a.localeCompare(b))),
  })).digest("hex");
  const prior = await client.systemAuditLog.findUnique({ where: { id } });
  if (prior) {
    const metadata = prior.metadata as Record<string, unknown> | null;
    if (prior.actorType !== "user" || prior.actorId !== scope.actorId || prior.action !== ACTION
      || prior.targetType !== "LISTING" || prior.targetId !== scope.listingId
      || !metadata || metadata.version !== 1 || metadata.requestHash !== requestHash) {
      throw new StockMutationConflict("This stock operation has different saved details. Refresh and reconcile inventory.");
    }
    return { id, requestHash, scope, listing, replayed: true as const, result: metadata.result };
  }
  // Evaluate after the row lock and receipt lookup, not before waiting for them.
  const age = now() - identity.issuedAt;
  if (!Number.isFinite(age) || age < -60_000 || age >= STOCK_MUTATION_WINDOW_MS) {
    throw new StockMutationExpired(identity.mutationId, currentInventoryStockState(listing));
  }
  return { id, requestHash, scope, listing, replayed: false as const, result: undefined };
}

export async function recordListingStockMutation(
  client: Client, claim: NonNullable<Awaited<ReturnType<typeof prepareListingStockMutation>>>,
  result: Prisma.InputJsonObject,
) {
  if (claim.replayed) throw new StockMutationConflict("Cannot replace a saved stock operation.");
  await client.systemAuditLog.create({ data: {
    id: claim.id, actorType: "user", actorId: claim.scope.actorId,
    action: ACTION, targetType: "LISTING", targetId: claim.scope.listingId,
    metadata: { version: 1, requestHash: claim.requestHash, result },
  } });
}
