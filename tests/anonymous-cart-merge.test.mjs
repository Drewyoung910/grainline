import assert from "node:assert/strict";
import { describe, it } from "node:test";

const {
  addAnonymousCartItemWithStockFallback,
  isRetryableAnonymousCartMergeStatus,
  mergeAnonymousCartItemsToAccount,
} = await import("../src/lib/anonymousCartMerge.ts");

function item(lineKey, title = lineKey) {
  return {
    lineKey,
    listingId: `listing_${lineKey}`,
    quantity: 1,
    selectedVariantOptionIds: [],
    addedAt: 1,
    snapshot: {
      title,
      sellerId: "seller_1",
      sellerName: "North Thread",
      priceCents: 12000,
    },
  };
}

describe("anonymous cart merge durability", () => {
  it("restores only the listing-wide stock left after another option line", async () => {
    const quantities = [];
    const result = await addAnonymousCartItemWithStockFallback(
      { ...item("blue"), quantity: 2 },
      async (quantity) => {
        quantities.push(quantity);
        if (quantities.length === 1) {
          return {
            ok: false,
            status: 400,
            addable: 1,
            inCart: 2,
            lineInCart: 0,
            error: "Only 3 available.",
          };
        }
        return { ok: true, status: 200, addable: null, inCart: 3, lineInCart: 1 };
      },
    );

    assert.deepEqual(quantities, [2, 1]);
    assert.deepEqual(result, { ok: true });
  });

  it("does not claim a different option was restored when other option lines hold all stock", async () => {
    const result = await addAnonymousCartItemWithStockFallback(
      item("blue"),
      async () => ({
        ok: false,
        status: 400,
        addable: 0,
        inCart: 3,
        lineInCart: 0,
        error: "Your cart already has all 3 available.",
      }),
    );
    assert.deepEqual(result, {
      ok: false,
      status: 400,
      error: "Your cart already has all 3 available.",
    });
  });

  it("deduplicates a saved line when the matching option already holds all stock", async () => {
    const result = await addAnonymousCartItemWithStockFallback(
      item("blue"),
      async () => ({
        ok: false,
        status: 400,
        addable: 0,
        inCart: 3,
        lineInCart: 3,
        error: "Already in cart.",
      }),
    );
    assert.deepEqual(result, { ok: true });
  });

  it("classifies auth, rate limit, and server failures as retryable", () => {
    for (const status of [undefined, null, 401, 408, 409, 425, 429, 500, 503, 599]) {
      assert.equal(isRetryableAnonymousCartMergeStatus(status), true, `status ${status} should retry`);
    }
    for (const status of [400, 403, 404, 410, 413, 422]) {
      assert.equal(isRetryableAnonymousCartMergeStatus(status), false, `status ${status} should be terminal`);
    }
  });

  it("preserves only retryable failed lines after a mixed merge", async () => {
    const items = [item("ok"), item("gone", "Sold-out chair"), item("retry", "Walnut shelf")];
    const result = await mergeAnonymousCartItemsToAccount(items, async (cartItem) => {
      if (cartItem.lineKey === "ok") return { ok: true };
      if (cartItem.lineKey === "gone") return { ok: false, status: 400, error: "This listing is not available." };
      return { ok: false, status: 503, error: "Please try again in a moment." };
    });

    assert.equal(result.mergedCount, 1);
    assert.equal(result.rejectedCount, 1);
    assert.equal(result.retryableFailure, true);
    assert.deepEqual(result.remainingItems.map((cartItem) => cartItem.lineKey), ["retry"]);
    assert.deepEqual(result.errors, ["This listing is not available.", "Please try again in a moment."]);
  });

  it("keeps thrown add failures retryable without losing successful lines", async () => {
    const items = [item("ok"), item("network")];
    const result = await mergeAnonymousCartItemsToAccount(items, async (cartItem) => {
      if (cartItem.lineKey === "ok") return { ok: true };
      throw new Error("offline");
    });

    assert.equal(result.mergedCount, 1);
    assert.equal(result.rejectedCount, 0);
    assert.equal(result.retryableFailure, true);
    assert.deepEqual(result.remainingItems.map((cartItem) => cartItem.lineKey), ["network"]);
    assert.deepEqual(result.errors, ["Saved cart items could not be restored right now."]);
  });

  it("merges saved cart lines with bounded concurrency while preserving retry order", async () => {
    let active = 0;
    let maxActive = 0;
    const items = [item("a"), item("b"), item("c"), item("d"), item("e")];

    const result = await mergeAnonymousCartItemsToAccount(
      items,
      async (cartItem) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;

        if (cartItem.lineKey === "b" || cartItem.lineKey === "d") {
          return { ok: false, status: 503, error: `${cartItem.lineKey} retry later` };
        }
        return { ok: true };
      },
      2,
    );

    assert.equal(maxActive, 2);
    assert.equal(result.mergedCount, 3);
    assert.equal(result.retryableFailure, true);
    assert.deepEqual(result.remainingItems.map((cartItem) => cartItem.lineKey), ["b", "d"]);
    assert.deepEqual(result.errors, ["b retry later", "d retry later"]);
  });
});

it("preserves new, replaced, edited and retryable lines without reviving deletions", async () => {
  const { remainingGuestLines } = await import("../src/lib/anonymousCartMerge.ts");
  const started = ["done", "retry", "deleted", "changed", "replaced"].map(key => item(key));
  const retained = [item("new"), item("retry"), { ...item("changed"), quantity: 3 }, { ...item("replaced"), addedAt: 2 }];
  assert.deepEqual(remainingGuestLines(started, [item("retry"), item("deleted")], [item("done"), ...retained]), retained);
});
