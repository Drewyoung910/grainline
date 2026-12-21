import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  applyCartAddMutation,
  projectCartListingStock,
} from "../src/lib/cartAddMutation.ts";

function forbidden(name) {
  return async () => {
    throw new Error(`${name} must not run`);
  };
}

describe("cart add mutation", () => {
  it("treats option lines as one listing-wide stock pool", () => {
    const firstOption = projectCartListingStock(3, 0, 2);
    assert.deepEqual(firstOption, {
      projected: 2,
      addable: 3,
      exceedsAvailable: false,
    });

    // The cart row lock serializes a concurrent second option add after the
    // first. Two more do not fit; the response may offer the one that remains.
    const secondOption = projectCartListingStock(3, firstOption.projected, 2);
    assert.deepEqual(secondOption, {
      projected: 4,
      addable: 1,
      exceedsAvailable: true,
    });
    assert.equal(
      projectCartListingStock(3, firstOption.projected, secondOption.addable).exceedsAvailable,
      false,
    );

    // Updating one option replaces its old quantity while the other option
    // lines remain part of the same listing-wide pool.
    const updatedOption = projectCartListingStock(3, 2 - 1, 3);
    assert.deepEqual(updatedOption, {
      projected: 4,
      addable: 2,
      exceedsAvailable: true,
    });
  });

  it("creates a new line without running either update path", async () => {
    const result = await applyCartAddMutation({
      existingQuantity: null,
      madeToOrder: false,
      create: async () => ({ id: "new-line", quantity: 2 }),
      markMadeToOrder: forbidden("markMadeToOrder"),
      increment: forbidden("increment"),
      readUpdated: forbidden("readUpdated"),
    });

    assert.deepEqual(result, {
      ok: true,
      item: { id: "new-line", quantity: 2 },
    });
  });

  it("increments an existing line without attempting a duplicate insert", async () => {
    let incrementCalls = 0;
    const result = await applyCartAddMutation({
      existingQuantity: 2,
      madeToOrder: false,
      create: forbidden("create"),
      markMadeToOrder: forbidden("markMadeToOrder"),
      increment: async () => {
        incrementCalls += 1;
        return { count: 1 };
      },
      readUpdated: async () => ({ id: "existing-line", quantity: 5 }),
    });

    assert.equal(incrementCalls, 1);
    assert.deepEqual(result, {
      ok: true,
      item: { id: "existing-line", quantity: 5 },
    });
  });

  for (const quantity of [1, 3]) {
    it("keeps an existing made-to-order line at one from a previous quantity of " + quantity, async () => {
      let markCalls = 0;
      const result = await applyCartAddMutation({
        existingQuantity: quantity,
        madeToOrder: true,
        create: forbidden("create"),
        markMadeToOrder: async () => {
          markCalls += 1;
        },
        increment: forbidden("increment"),
        readUpdated: async () => ({ id: "existing-line", quantity: 1 }),
      });

      assert.equal(markCalls, quantity === 1 ? 0 : 1);
      assert.deepEqual(result, {
        ok: true,
        item: { id: "existing-line", quantity: 1 },
      });
    });
  }

  it("returns the quantity-limit result when the guarded increment updates no row", async () => {
    const result = await applyCartAddMutation({
      existingQuantity: 99,
      madeToOrder: false,
      create: forbidden("create"),
      markMadeToOrder: forbidden("markMadeToOrder"),
      increment: async () => ({ count: 0 }),
      readUpdated: forbidden("readUpdated"),
    });

    assert.deepEqual(result, { ok: false, reason: "quantity_limit" });
  });
});
