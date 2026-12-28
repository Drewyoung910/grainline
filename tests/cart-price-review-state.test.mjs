import * as checkoutRequest from "../src/lib/checkoutRequest.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { cartPriceReviewState } from "../src/lib/cartPriceReviewState.ts";

import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as prisma from "@prisma/client";
import * as sellerState from "../src/lib/sellerOrderState.ts";
import * as zod from "zod";
import * as variants from "../src/lib/listingVariants.ts";
import * as body from "../src/lib/requestBody.ts";
import * as responses from "../src/lib/privateResponse.ts";
import * as status from "../src/lib/httpStatus.ts";
import * as stockState from "../src/lib/stockMutationState.ts";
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
function cartFixture({ beforeLock, stockQuantity = 4, otherQuantity = 0 } = {}) {
  const line = { id: "line", cartId: "cart", listingId: "piece", priceCents: 1000, priceVersion: 1, quantity: 2 };
  const listing = {
    id: "piece", listingType: "IN_STOCK", stockQuantity, status: "ACTIVE",
    priceCents: 1200, priceVersion: 2, variantGroups: [],
    seller: { id: "maker", userId: "seller", chargesEnabled: true, stripeAccountSupported: true, ownerAccountActive: true },
  };
  const { POST } = loadWithStubs("src/app/api/cart/update/route.ts", {
    zod, "@/lib/requestBody": body, "@/lib/privateResponse": responses, "@/lib/checkoutRequest": checkoutRequest, "@/lib/httpStatus": status,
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
      lockOwnerCartItem: () => { beforeLock?.(line); return { ...line }; },
      deleteOwnerCartItem: () => { line.quantity = 0; },
      ownerCartItemListingQuantityStats: () => ({ _sum: { quantity: line.quantity + otherQuantity } }),
      ownerCartItemQuantityStats: () => ({ _sum: { quantity: line.quantity + otherQuantity } }),
      updateOwnerCartItemQuantity(actor, cart, id, data) {
        assert.deepEqual([actor, cart, id], ["buyer", "cart", "line"]);
        Object.assign(line, data);
        return { count: 1 };
      },
    },
  });
  const update = (quantity, acceptPrice, expectedQuantity, headers) => POST(new Request("https://example.test/api/cart/update", {
    method: "POST", headers, body: JSON.stringify({ cartItemId: line.id, quantity, acceptPrice, expectedQuantity }),
  }));
  return { line, update };
}

test("stale edits cannot replace or remove the remainder left by paid checkout", async () => {
  for (const quantity of [0, 3]) {
    const { line, update } = cartFixture();
    assert.equal((await update(quantity, undefined, 3)).status, 409);
    assert.equal(line.quantity, 2);
    assert.equal((await update(quantity, undefined, 2)).status, 200);
    assert.equal(line.quantity, quantity);
    const raced = cartFixture({ beforeLock: item => { item.quantity = 1; } });
    assert.equal((await raced.update(quantity)).status, 409);
    assert.equal(raced.line.quantity, 1);
  }
});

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

test("a buyer can reduce a shared overstock line without acknowledging a price or increasing it again", async () => {
  for (const [stockQuantity, otherQuantity] of [[3, 3], [0, 0]]) {
    const { line, update } = cartFixture({ stockQuantity, otherQuantity });
    const reduced = await update(1);
    assert.equal(reduced.status, 200, JSON.stringify(await reduced.json()));
    assert.deepEqual([line.quantity, line.priceCents, line.priceVersion], [1, 1000, 1]);
    assert.equal((await update(2)).status, 400);
    assert.equal((await update(1, { cents: 1200, version: 2 })).status, 400);
    assert.deepEqual([line.quantity, line.priceCents, line.priceVersion], [1, 1000, 1]);
  }
});

// Exercise the actual add route and owner accessors against a serialized cart.
// The fake database implements the row lock, not the restore decision.
function addFixture({ madeToOrder = false, stockQuantity = 8 } = {}) {
  const lines = new Map();
  const listing = {
    id: "piece", sellerId: "maker", status: "ACTIVE", priceCents: 1000, priceVersion: 1,
    listingType: madeToOrder ? "MADE_TO_ORDER" : "IN_STOCK", stockQuantity,
    seller: { userId: "seller", chargesEnabled: true, stripeAccountSupported: true, ownerAccountActive: true },
    variantGroups: [{ id: "wood", name: "Wood", options: ["oak", "ash"].map(id => ({
      id, label: id, priceAdjustCents: 50, inStock: true,
    })) }],
  };
  let tail = Promise.resolve();
  const transaction = async (_, run) => {
    let release;
    let locked = false;
    try {
      return await run({
        async $queryRaw(_sql, cartId, buyer) {
          assert.deepEqual([cartId, buyer], ["cart", "buyer"]);
          if (!locked) {
            const previous = tail;
            tail = new Promise(resolve => { release = resolve; });
            await previous;
            locked = true;
          }
          return [{ id: "cart" }];
        },
        cartItem: {
          findFirst({ where }) {
            assert.ok(locked);
            assert.deepEqual(where.AND[0], { cart: { userId: "buyer" } });
            return lines.get(where.AND[1].variantKey) ?? null;
          },
          aggregate() {
            return { _sum: { quantity: [...lines.values()].reduce((n, line) => n + line.quantity, 0) },
              _count: { id: lines.size } };
          },
          create({ data }) {
            assert.ok(locked);
            assert.ok(!lines.has(data.variantKey));
            lines.set(data.variantKey, data);
            return data;
          },
          updateMany({ where, data }) {
            assert.ok(locked);
            const line = lines.get(where.AND[1].variantKey);
            const quantity = data.quantity.increment ? line.quantity + data.quantity.increment : data.quantity;
            Object.assign(line, data, { quantity });
            return { count: 1 };
          },
        },
      });
    } finally {
      release?.();
    }
  };
  const { POST } = loadWithStubs("src/app/api/cart/add/route.ts", {
    zod, "@prisma/client": prisma, "@/lib/requestBody": body, "@/lib/privateResponse": responses, "@/lib/checkoutRequest": checkoutRequest,
    "@/lib/stockMutationState": stockState,
    "@/lib/httpStatus": status, "@/lib/listingVariants": variants, "@/lib/cartAddMutation": stock,
    "@/lib/sellerOrderState": sellerState, "@/lib/serverErrorLogger": { logServerError: e => { throw e; } },
    "@clerk/nextjs/server": { auth: () => ({ userId: "buyer" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: "buyer" }), isAccountAccessError: () => false },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/sellerTransactionAccess": { sellerListingTransactionSource: () => listing },
    "@/lib/sellerCheckoutPrivateAccess": { sellerCheckoutPrivateState: () => ({ id: "maker" }) },
    "@/lib/cartOwnerAccess": {
      ...loadWithStubs("src/lib/cartOwnerAccess.ts"),
      withOwnerCartTransaction: transaction,
      upsertOwnerCart: () => ({ id: "cart" }),
    },
  });
  const post = (payload, headers) => POST(new Request("https://example.invalid/api/cart/add", {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(payload),
  }));
  return { lines, listing, post };
}

const oak = { listingId: "piece", quantity: 1, selectedVariantOptionIds: ["oak"] };
const ash = { ...oak, selectedVariantOptionIds: ["ash"] };

test("competing options of one private commission cannot form two cart lines", async () => {
  const { post, lines, listing } = addFixture({ madeToOrder: true });
  Object.assign(listing, { isPrivate: true, reservedForUserId: "buyer" });

  const responses = await Promise.all([post(oak), post(ash)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const accepted = responses[0].ok ? oak : ash;
  const refused = responses[0].ok ? ash : oak;
  const refusal = responses.find(response => !response.ok);
  assert.equal((await refusal.json()).code, "CUSTOM_OPTION_IN_CART");
  assert.equal((await post(accepted)).status, 200, "repeating the retained option stays idempotent");
  assert.equal((await post({ restore: refused })).status, 409, "guest restore cannot add a second option");
  assert.equal(lines.size, 1);
  assert.equal([...lines.values()][0].quantity, 1);
  assert.deepEqual([...lines.values()][0].selectedVariantOptionIds, accepted.selectedVariantOptionIds);
});

function cartRead(items) {
  const { GET } = loadWithStubs("src/app/api/cart/route.ts", {
    "@clerk/nextjs/server": { auth: () => ({ userId: "buyer" }) },
    "@/lib/cartGiftSelection": { canOfferGiftWrapping: () => false },
    "@/lib/checkoutRequest": checkoutRequest,
    "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: "buyer" }), isAccountAccessError: () => false },
    "@/lib/listingVariants": variants,
    "@/lib/listingFulfillmentDays": loadWithStubs("src/lib/listingFulfillmentDays.ts"),
    "@/lib/stockMutationState": stockState,
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/money": {},
    "@/lib/privateResponse": responses,
    "@/lib/serverErrorLogger": { logServerError: error => { throw error; } },
    "@/lib/httpStatus": status,
    "@/lib/marketplaceTransactionGate": { marketplaceTransactionsEnabled: () => true },
    "@/lib/cartOwnerAccess": { ownerCartForDisplay: () => ({ items }) },
  });
  return async () => (await (await GET(new Request("https://example.test/api/cart"))).json()).items;
}

test("legacy duplicate private commission lines remain visible until only one option remains", async () => {
  const { listing } = addFixture({ madeToOrder: true });
  Object.assign(listing, { isPrivate: true, reservedForUserId: "buyer", photos: [] });
  const items = [oak, ash].map((item, index) => ({
    ...item,
    id: String(index),
    listing,
    priceCents: 1050,
    priceVersion: 1,
  }));
  const read = cartRead(items);

  assert.deepEqual((await read()).map(item => item.stockExceeded), [true, true]);
  items.pop();
  assert.deepEqual((await read()).map(item => item.stockExceeded), [false]);
  items[0].quantity = 2;
  assert.deepEqual((await read()).map(item => item.stockExceeded), [true]);
});

for (const madeToOrder of [false, true]) {
  test(`repeat Add preserves the reviewed price, made to order = ${madeToOrder}`, async () => {
    const { post, listing, lines } = addFixture({ madeToOrder });
    assert.equal((await post(oak)).status, 200);
    listing.priceCents = 1500;
    listing.priceVersion = 2;
    assert.equal((await post(oak)).status, 200);
    assert.equal((await post(ash)).status, 200);
    assert.deepEqual([...lines.values()].map(line => [line.quantity, line.priceCents, line.priceVersion]),
      [[madeToOrder ? 1 : 2, 1050, 1], [1, 1550, 2]]);
  });
}

test("overlapping guest restores and a lost reply cannot increment an existing option or undo quantity edits", async () => {
  const { post, lines } = addFixture({ stockQuantity: 4 });
  const restore = { restore: { ...oak, quantity: 3 } };
  const replies = await Promise.all([post(restore), post(restore)]);
  assert.deepEqual(replies.map(response => response.status), [200, 200]);
  const [line] = lines.values();
  assert.equal(line.quantity, 3);
  line.quantity = 1;
  const retry = await post(restore);
  assert.equal((await retry.json()).keptAccountQuantity, true);
  assert.equal(line.quantity, 1);
  const refused = await post({ restore: { ...ash, quantity: 4 } });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).addable, 3);
  assert.equal((await post({ restore: { ...ash, quantity: 3 } })).status, 200);
  assert.equal((await post({ restore: ash })).status, 200);
  assert.deepEqual([...lines.values()].map(row => row.quantity), [1, 3]);
  assert.equal((await post({ ...oak, restore: ash })).status, 400);
  assert.equal((await post({ restore: { ...oak, quantity: 0 } })).status, 400);
});

test("cart writes reject a different account before adding, restoring, editing or removing a line", async () => {
  const { post, lines } = addFixture({});
  const { update, line } = cartFixture();
  const stale = checkoutRequest.checkoutViewerHeaders("previous");
  for (const res of [await post(oak, stale), await post({ restore: oak }, stale),
    await update(0, undefined, 2, stale), await update(3, undefined, 2, stale)]) {
    assert.equal(res.status, 409);
    assert.equal((await res.json()).code, "ACCOUNT_CHANGED");
    assert.match(res.headers.get("cache-control"), /no-store/);
  }
  assert.equal(lines.size, 0);
  assert.equal(line.quantity, 2);
  const current = checkoutRequest.checkoutViewerHeaders("buyer");
  assert.equal((await post({ restore: oak }, current)).status, 200);
  assert.equal((await update(3, undefined, 2, current)).status, 200);
});

test("header count rejects a stale viewer and reads only the current owner's aggregate", async () => {
  const reads = [];
  const { GET } = loadWithStubs("src/app/api/cart/route.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "current" }) },
    "@/lib/cartGiftSelection": {}, "@/lib/checkoutRequest": checkoutRequest,
    "@/lib/ensureUser": { ensureUserByClerkId: async id => { reads.push(id); return { id: "owner" }; } },
    "@/lib/listingVariants": variants, "@/lib/stockMutationState": {},
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/money": {}, "@/lib/privateResponse": responses, "@/lib/serverErrorLogger": {},
    "@/lib/httpStatus": status, "@/lib/marketplaceTransactionGate": {},
    "@/lib/cartOwnerAccess": { ownerCartQuantity: async id => { reads.push(id); return 7; } },
  });
  const count = viewer => GET(new Request("https://example.test/api/cart?view=count", {
    headers: checkoutRequest.checkoutViewerHeaders(viewer),
  }));
  assert.equal((await count("previous")).status, 409);
  assert.deepEqual(reads, []);
  const response = await count("current");
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await response.json(), { count: 7 });
  assert.deepEqual(reads, ["current", "owner"]);
});

test("cart preparation uses each current listing and option without inventing an arrival time", async () => {
  const { listing } = addFixture();
  const base = {
    ...listing, photos: [], shipsWithinDays: 2,
    seller: { ...listing.seller, acceptingNewOrders: true, vacationMode: false, allowLocalPickup: true },
  };
  const line = (id, changes) => ({
    ...oak, id, listingId: id, priceCents: 1050, priceVersion: 1, listing: { ...base, id, ...changes },
  });
  const made = { listingType: "MADE_TO_ORDER", processingTimeMinDays: 5, processingTimeMaxDays: 9 };
  const items = [line("tray", {}), line("custom", { ...made, isPrivate: true, reservedForUserId: "buyer" }),
    line("desk", { ...made, processingTimeMinDays: null }), line("no-time", { shipsWithinDays: null })];
  const read = cartRead(items);
  assert.deepEqual((await read()).map(row => row.listing.processingLabel),
    ["Ready within 2 days", "Ready in 5–9 days", "Ready within 9 days", null]);
  items[0].listing.shipsWithinDays = 1;
  assert.equal((await read())[0].listing.processingLabel, "Ready within 1 day");
  for (const changes of [
    { status: "SOLD_OUT" }, { stockQuantity: 0 }, { isPrivate: true, reservedForUserId: "someone-else" },
    { variantGroups: [{ id: "wood", options: [{ id: "oak", inStock: false, priceAdjustCents: 50 }] }] },
    { ...made, processingTimeMinDays: 10 }, { priceVersion: 2 },
    ...[{ vacationMode: true }, { acceptingNewOrders: false }, { chargesEnabled: false },
      { ownerAccountActive: false }, { stripeAccountSupported: false }, { userId: "buyer" }]
      .map(change => ({ seller: { ...base.seller, ...change } })),
  ]) {
    items[0] = line("tray", changes);
    assert.equal((await read())[0].listing.processingLabel, null, JSON.stringify(changes));
  }
});
