import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { cartPriceReviewState } from "../src/lib/cartPriceReviewState.ts";

import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as zod from "zod";
import * as variants from "../src/lib/listingVariants.ts";
import * as body from "../src/lib/requestBody.ts";
import * as responses from "../src/lib/privateResponse.ts";
import * as status from "../src/lib/httpStatus.ts";
import * as stock from "../src/lib/cartAddMutation.ts";

test("checkout preserves a changed cart price for explicit buyer review", () => {
  assert.deepEqual(
    cartPriceReviewState({
      oldPriceCents: 10_000,
      newPriceCents: 11_500,
      oldPriceVersion: 3,
      newPriceVersion: 4,
    }),
    {
      oldPriceCents: 10_000,
      newPriceCents: 11_500,
      oldPriceVersion: 3,
      newPriceVersion: 4,
    },
  );
});

test("a version-only change still requires explicit review", () => {
  assert.deepEqual(
    cartPriceReviewState({
      oldPriceCents: 10_000,
      newPriceCents: 10_000,
      oldPriceVersion: 3,
      newPriceVersion: 4,
    }),
    {
      oldPriceCents: 10_000,
      newPriceCents: 10_000,
      oldPriceVersion: 3,
      newPriceVersion: 4,
    },
  );
});

test("an unchanged cart line can continue to payment", () => {
  assert.equal(
    cartPriceReviewState({
      oldPriceCents: 10_000,
      newPriceCents: 10_000,
      oldPriceVersion: 4,
      newPriceVersion: 4,
    }),
    null,
  );
});

test("the checkout route does not accept a changed price on the buyer's behalf", () => {
  const route = readFileSync("src/app/api/cart/checkout-seller/route.ts", "utf8");
  assert.match(route, /const priceReview = cartPriceReviewState\(\{/);
  assert.doesNotMatch(route, /updateOwnerCartItemPrice/);
});

// Run the route with a mutable, locked cart line. The seller has changed the
// price since this buyer added it. The cart and listing are separate records.
function cartFixture() {
  const line = { id: "line", cartId: "cart", listingId: "piece", priceCents: 1000, priceVersion: 1, quantity: 2 };
  const listing = {
    id: "piece", listingType: "IN_STOCK", stockQuantity: 4, status: "ACTIVE",
    priceCents: 1200, priceVersion: 2, variantGroups: [],
    seller: { id: "maker", userId: "seller", chargesEnabled: true, stripeAccountSupported: true, ownerAccountActive: true },
  };
  const { POST } = loadWithStubs("src/app/api/cart/update/route.ts", {
    zod, "@/lib/requestBody": body, "@/lib/privateResponse": responses, "@/lib/httpStatus": status,
    "@/lib/listingVariants": variants, "@/lib/cartAddMutation": stock,
    "@clerk/nextjs/server": { auth: () => ({ userId: "buyer" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: "buyer" }), isAccountAccessError: () => false },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/sellerTransactionAccess": { sellerListingTransactionSource: () => listing },
    "@/lib/sellerCheckoutPrivateAccess": { sellerCheckoutPrivateState: () => ({ id: "maker" }) },
    "@/lib/cartOwnerAccess": {
      withOwnerCartTransaction: (_, fn) => fn({}),
      ownerCartByUserId: () => ({ id: "cart" }),
      findOwnerCartItemById: () => ({ ...line }),
      lockOwnerCart: () => {},
      lockOwnerCartItem: () => ({ ...line }),
      ownerCartItemListingQuantityStats: () => ({ _sum: { quantity: line.quantity } }),
      ownerCartItemQuantityStats: () => ({ _sum: { quantity: line.quantity } }),
      updateOwnerCartItemQuantity(actor, cart, id, data) {
        assert.deepEqual([actor, cart, id], ["buyer", "cart", "line"]);
        Object.assign(line, data);
        return { count: 1 };
      },
    },
  });
  const update = (quantity, acceptPrice) => POST(new Request("https://example.test/api/cart/update", {
    method: "POST", body: JSON.stringify({ cartItemId: line.id, quantity, acceptPrice }),
  }));
  return { line, update };
}

test("quantity presses preserve the price warning until the exact displayed price is accepted", async () => {
  const { line, update } = cartFixture();
  for (const n of [1, 2, 4]) {
    assert.equal((await update(n)).status, 200);
    assert.deepEqual([line.quantity, line.priceCents, line.priceVersion], [n, 1000, 1]);
  }
  assert.equal((await update(5)).status, 400);
  for (const [quantity, cents, version] of [[4, 1100, 2], [4, 1200, 1], [2, 1200, 2]]) {
    assert.equal((await update(quantity, { cents, version })).status, 409);
    assert.deepEqual([line.quantity, line.priceCents, line.priceVersion], [4, 1000, 1]);
  }
  assert.equal((await update(4, { cents: 1200, version: 2 })).status, 200);
  assert.deepEqual([line.quantity, line.priceCents, line.priceVersion], [4, 1200, 2]);
});
