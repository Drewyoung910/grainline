import assert from "node:assert/strict";
import { describe, it } from "node:test";

const {
  ANONYMOUS_CART_KEY,
  addAnonymousCartItem,
  anonymousCartCount,
  anonymousCartLineKey,
  readAnonymousCartItems,
  updateAnonymousCartItem,
} = await import("../src/lib/anonymousCart.ts");

function memoryStorage() {
  const data = new Map();
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

const snapshot = {
  title: "Linen jacket",
  sellerId: "seller_1",
  sellerName: "North Thread",
  priceCents: 12000,
  imageUrl: "https://example.com/jacket.jpg",
  variantLabels: ["Size: M"],
  listingType: "IN_STOCK",
  currency: "usd",
};

describe("anonymous cart", () => {
  it("keeps a stable restore identity across reads of a legacy cart without a timestamp", () => {
    const storage = memoryStorage();
    storage.setItem(ANONYMOUS_CART_KEY, JSON.stringify([{ listingId: "old", quantity: 1, snapshot }]));
    assert.equal(readAnonymousCartItems(storage)[0].addedAt, 0);
    assert.deepEqual(readAnonymousCartItems(storage), readAnonymousCartItems(storage));
  });

  it("merges repeated adds by listing and normalized variant key", () => {
    const storage = memoryStorage();
    addAnonymousCartItem({
      listingId: "listing_1",
      quantity: 2,
      selectedVariantOptionIds: ["b", "a", "a"],
      snapshot,
    }, storage);
    addAnonymousCartItem({
      listingId: "listing_1",
      quantity: 3,
      selectedVariantOptionIds: ["a", "b"],
      snapshot,
    }, storage);

    const items = readAnonymousCartItems(storage);
    assert.equal(items.length, 1);
    assert.equal(items[0].quantity, 5);
    assert.equal(items[0].lineKey, anonymousCartLineKey("listing_1", ["a", "b"]));
    assert.deepEqual(items[0].selectedVariantOptionIds, ["a", "b"]);
    assert.equal(anonymousCartCount(storage), 5);
  });

  it("caps quantity and keeps made-to-order items at one", () => {
    const storage = memoryStorage();
    addAnonymousCartItem({ listingId: "listing_1", quantity: 200, snapshot }, storage);
    addAnonymousCartItem({
      listingId: "listing_2",
      quantity: 4,
      snapshot: { ...snapshot, listingType: "MADE_TO_ORDER" },
    }, storage);

    const items = readAnonymousCartItems(storage);
    assert.equal(items.find((item) => item.listingId === "listing_1")?.quantity, 99);
    assert.equal(items.find((item) => item.listingId === "listing_2")?.quantity, 1);
  });

  it("drops malformed stored rows instead of crashing", () => {
    const storage = memoryStorage();
    storage.setItem(ANONYMOUS_CART_KEY, JSON.stringify([
      { listingId: "listing_1", quantity: 1, snapshot },
      { listingId: "", quantity: 1, snapshot },
      { listingId: "listing_2", quantity: 1, snapshot: { title: "Missing seller" } },
    ]));

    const items = readAnonymousCartItems(storage);
    assert.equal(items.length, 1);
    assert.equal(items[0].listingId, "listing_1");
  });

  it("updates and removes stored lines", () => {
    const storage = memoryStorage();
    const result = addAnonymousCartItem({ listingId: "listing_1", quantity: 2, snapshot }, storage);
    assert.equal(result.ok, true);

    const updated = updateAnonymousCartItem(result.item.lineKey, 7, storage);
    assert.equal(updated.items[0].quantity, 7);

    const removed = updateAnonymousCartItem(result.item.lineKey, 0, storage);
    assert.deepEqual(removed.items, []);
  });
});

describe("guest quantities share the listing stock", () => {
  const option = (color, quantity, maxQuantity = 3) => ({
    listingId: "piece", selectedVariantOptionIds: [color], quantity,
    snapshot: { ...snapshot, maxQuantity },
  });

  it("reserves room for the other options on add, update and removal", () => {
    const storage = memoryStorage();
    const first = addAnonymousCartItem(option("red", 2), storage);
    const second = addAnonymousCartItem(option("blue", 2), storage);
    assert.equal(second.capped, true);
    assert.equal(second.item.quantity, 1);
    const third = addAnonymousCartItem(option("green", 1), storage);
    assert.equal(third.unchanged, true);
    assert.equal(third.item, null);
    assert.equal(addAnonymousCartItem(option("red", 1), storage).unchanged, true);
    assert.deepEqual(readAnonymousCartItems(storage).map(item => item.quantity), [2, 1]);
    const stale = updateAnonymousCartItem(first.item.lineKey, 3, storage);
    assert.equal(stale.ok, false);
    assert.equal(stale.stockChanged, true);
    assert.equal(anonymousCartCount(storage), 3);
    assert.equal(updateAnonymousCartItem(second.item.lineKey, 0, storage).ok, true);
    assert.equal(updateAnonymousCartItem(first.item.lineKey, 3, storage).ok, true);
    assert.equal(anonymousCartCount(storage), 3);
  });

  it("keeps independent listings and made-to-order choices separate and honors explicit zero", () => {
    const storage = memoryStorage();
    assert.equal(addAnonymousCartItem(option("red", 1, 0), storage).unchanged, true);
    assert.equal(anonymousCartCount(storage), 0);
    addAnonymousCartItem(option("red", 3), storage);
    const blue = { ...option("blue", 3), listingId: "other" };
    assert.equal(addAnonymousCartItem(blue, storage).item.quantity, 3);
    for (const color of ["pink", "purple"]) {
      const custom = { ...option(color, 2), listingId: "custom",
        snapshot: { ...snapshot, listingType: "MADE_TO_ORDER", maxQuantity: 1 } };
      assert.equal(addAnonymousCartItem(custom, storage).item.quantity, 1);
      assert.equal(addAnonymousCartItem(custom, storage).unchanged, true);
    }
    assert.equal(anonymousCartCount(storage), 8);
  });

  it("lets a new listing snapshot refresh stock without changing the other option’s price or identity", () => {
    const storage = memoryStorage();
    const first = addAnonymousCartItem(option("red", 1, 1), storage);
    const fresh = option("blue", 1, 4);
    fresh.snapshot.priceCents += 500;
    addAnonymousCartItem(fresh, storage);
    const updated = updateAnonymousCartItem(first.item.lineKey, 3, storage);
    assert.equal(updated.ok, true);
    assert.equal(updated.items[0].snapshot.maxQuantity, 4);
    assert.equal(updated.items[0].snapshot.priceCents, first.item.snapshot.priceCents);
    assert.equal(updated.items[0].addedAt, first.item.addedAt);
    assert.equal(anonymousCartCount(storage), 4);
  });

  it("does not drop legacy overstock and permits reductions even while another line takes all stock", () => {
    const storage = memoryStorage();
    storage.setItem(ANONYMOUS_CART_KEY, JSON.stringify([option("red", 3), option("blue", 3)]));
    const [red] = readAnonymousCartItems(storage);
    assert.equal(anonymousCartCount(storage), 6);
    assert.equal(updateAnonymousCartItem(red.lineKey, 2, storage).ok, true);
    assert.equal(updateAnonymousCartItem(red.lineKey, 3, storage).ok, false);
    assert.equal(anonymousCartCount(storage), 5);
  });
});

it("a stale remove cannot discard another tab's quantity change", () => {
  const storage = memoryStorage();
  const { item } = addAnonymousCartItem({ listingId: "listing_1", quantity: 2, snapshot }, storage);
  assert.equal(updateAnonymousCartItem(item.lineKey, 3, storage, 2).ok, true);
  assert.equal(updateAnonymousCartItem(item.lineKey, 0, storage, 2).stockChanged, true);
  assert.equal(anonymousCartCount(storage), 3);
});
