import { MAX_MANUAL_STOCK_QUANTITY, type ConfirmedInventoryStockState } from "./stockMutationState.ts";

export type InventoryStockAttempt = {
  mutationId: string; issuedAt: number; quantity: number; expectedQuantity: number;
};
export type { ConfirmedInventoryStockState } from "./stockMutationState.ts";
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
function validQuantity(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_MANUAL_STOCK_QUANTITY;
}
function confirmedStockState(value: unknown): ConfirmedInventoryStockState | null {
  if (!value || typeof value !== "object") return null;
  const state = value as { kind?: unknown; quantity?: unknown };
  if (state.kind === "NO_MANUAL_STOCK") {
    return Object.keys(value).length === 1 ? { kind: "NO_MANUAL_STOCK" } : null;
  }
  if (state.kind === "IN_STOCK" && validQuantity(state.quantity) && Object.keys(value).length === 2) {
    return { kind: "IN_STOCK", quantity: state.quantity };
  }
  return null;
}
export function readInventoryStockAttempt(storage: Storage, key: string): InventoryStockAttempt | null {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  const value = JSON.parse(raw) as InventoryStockAttempt | null;
  if (!value || typeof value.mutationId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.mutationId)
    || !Number.isSafeInteger(value.issuedAt) || value.issuedAt <= 0
    || !validQuantity(value.quantity) || !validQuantity(value.expectedQuantity)) {
    throw new Error("Saved stock attempt could not be recovered. Contact support before another adjustment.");
  }
  return value;
}
export function prepareInventoryStockAttempt(
  storage: Storage, key: string, quantity: number, expectedQuantity: number,
  now = Date.now(), mutationId = crypto.randomUUID(),
) {
  const prior = readInventoryStockAttempt(storage, key);
  if (prior) {
    if (prior.quantity !== quantity) throw new Error("Retry the pending stock save before changing the quantity.");
    return prior;
  }
  if (!validQuantity(quantity) || !validQuantity(expectedQuantity)) throw new Error("Enter a valid stock quantity.");
  const attempt = { mutationId, issuedAt: now, quantity, expectedQuantity };
  // Do not start the request if its restart state cannot be retained.
  storage.setItem(key, JSON.stringify(attempt));
  if (JSON.stringify(readInventoryStockAttempt(storage, key)) !== JSON.stringify(attempt)) {
    throw new Error("Stock attempt was not saved. No adjustment was sent.");
  }
  return attempt;
}
export function acknowledgeInventoryStockAttempt(storage: Storage, key: string, mutationId: string, response: unknown) {
  const saved = readInventoryStockAttempt(storage, key);
  const result = response as { mutationId?: unknown; currentStockState?: unknown } | null;
  const currentStockState = confirmedStockState(result?.currentStockState);
  if (!saved || saved.mutationId !== mutationId || result?.mutationId !== mutationId || !currentStockState) {
    throw new Error("Stock save acknowledgement is incomplete. Retry the same save.");
  }
  storage.removeItem(key);
  return currentStockState;
}
// Another view (tab, or the Listings page after Inventory) can acknowledge and
// clear the shared journal while this view still shows Retry for the attempt
// it recovered. Put that same attempt back so the retry keeps its mutation id:
// the server then returns the saved result instead of applying the change
// again. Leaves any newer attempt in place.
export function restoreRecoveredInventoryStockAttempt(storage: Storage, key: string, attempt: InventoryStockAttempt) {
  if (readInventoryStockAttempt(storage, key)) return;
  storage.setItem(key, JSON.stringify(attempt));
}
