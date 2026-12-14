import assert from "node:assert/strict";
import test from "node:test";
import {
  acknowledgeInventoryStockAttempt,
  prepareInventoryStockAttempt,
  readInventoryStockAttempt,
  restoreRecoveredInventoryStockAttempt,
} from "../src/lib/inventoryStockAttempt.ts";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test("a view that recovered a pending save retries it with the same id after another view acknowledged it", () => {
  const storage = memoryStorage();
  const key = "grainline-stock:user:listing";
  // Inventory view saves 10 -> 12; the response is delayed.
  const original = prepareInventoryStockAttempt(storage, key, 12, 10);
  // Listings view opens and recovers that pending attempt.
  const recovered = readInventoryStockAttempt(storage, key);
  assert.equal(recovered.mutationId, original.mutationId);
  // The Inventory view's delayed success clears the shared journal.
  acknowledgeInventoryStockAttempt(storage, key, original.mutationId, { mutationId: original.mutationId, stockQuantity: 12 });
  assert.equal(readInventoryStockAttempt(storage, key), null);
  // Listings view's Retry: without restoring, a new id (a new +2) would be sent.
  restoreRecoveredInventoryStockAttempt(storage, key, recovered);
  const retry = prepareInventoryStockAttempt(storage, key, 12, 10);
  assert.equal(retry.mutationId, original.mutationId);
});

test("restoring never replaces a newer pending attempt", () => {
  const storage = memoryStorage();
  const key = "grainline-stock:user:listing";
  const older = { mutationId: "11111111-1111-4111-8111-111111111111", issuedAt: 1, quantity: 5, expectedQuantity: 3 };
  const newer = prepareInventoryStockAttempt(storage, key, 7, 5);
  assert.throws(() => restoreRecoveredInventoryStockAttempt(storage, key, older), /Reload/);
  assert.equal(readInventoryStockAttempt(storage, key).mutationId, newer.mutationId);
});

test("retry fails closed if storage silently drops the restored request", () => {
  const storage = memoryStorage();
  const first = prepareInventoryStockAttempt(storage, "item", 12, 10);
  storage.removeItem("item");
  assert.throws(() => restoreRecoveredInventoryStockAttempt({ ...storage, setItem() {} }, "item", first), /Reload/);
});
