import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import test from "node:test";
import { checkoutRouteFixture } from "./helpers/checkout-route-fixture.mjs";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as shippingToken from "../src/lib/shipping-token.ts";

process.env.SHIPPING_RATE_SECRET = "fixture-only-checkout-rates";
delete process.env.SHIPPING_RATE_SECRET_PREVIOUS;
const { checkoutPayloadHash } = loadWithStubs("src/lib/checkoutSessionLock.ts", {
  crypto, "@/lib/ratelimit": { redis: { createScript() {} } },
});

// A fresh valid quote can be newer than the listing the buyer is looking at.
// It signs the item price and shipping, but contains no wrapping price.
for (const mode of ["single", "cart"]) {
  const path = mode === "single"
    ? "src/app/api/cart/checkout/single/route.ts"
    : "src/app/api/cart/checkout-seller/route.ts";
  const line = {
    listingId: "listing_1", quantity: 2, variantKey: "oak", unitPriceCents: 5500,
    priceVersion: 1, weight: 0, length: 0, width: 0, height: 0,
  };
  const subjectHash = shippingToken.shippingRateSubjectHash(mode === "single"
    ? { mode, ...line }
    : { mode, sellerId: "seller", items: [{ cartItemId: "line", ...line }] });
  const rate = {
    objectId: "rate", amountCents: 500, currency: "usd", displayName: "Ground",
    carrier: "USPS", estDays: 3, subjectHash,
  };
  function checkout(wrap, existingLock = null, selected = rate, packageFields = {}, ttl = 1800, overrides = {}) {
    let hash;
    const { post, state } = checkoutRouteFixture(path, {
      listingOverrides: {
        stockQuantity: 2, ...packageFields,
        variantGroups: [{ id: "material", name: "Material", options: [
          { id: "oak", label: "Oak", priceAdjustCents: 500, inStock: true },
        ] }],
        seller: { offersGiftWrapping: true, giftWrappingPriceCents: wrap },
      },
      itemOverrides: { priceCents: 5500, quantity: 2, selectedVariantOptionIds: ["oak"] },
      existingLock, shippingToken, ...overrides,
      payloadHash: (value) => (hash = checkoutPayloadHash(value)),
    });
    const signed = shippingToken.signRate({
      ...selected, contextId: mode === "single" ? "listing_1" : "seller",
      buyerId: "buyer", buyerCity: "Austin", buyerState: "TX", buyerPostal: "78701", buyerCountry: "US",
    }, ttl);
    return {
      state,
      lock: () => ({ state: "ready", payloadHash: hash, clientSecret: "cs_test_saved_secret_x", sessionId: "cs_test_saved" }),
      pay: (reviewedAmounts, fields) => post({
        quantity: 2, selectedVariantOptionIds: ["oak"], selectedRate: { ...selected, ...signed },
        giftWrapping: true, reviewedAmounts, ...fields,
      }),
    };
  }

  for (const [reason, fields] of [
    ["unexpected per-unit plan", { objectId: "quote-only:unit-v1:seller-flat" }],
    ["overlong stored rate", { objectId: "quote-only:" + "x".repeat(245) }],
    ["carrier pickup title", { objectId: "quote-only:delivery", displayName: "Parcel PICKUP Point" }],
  ]) {
    test(`${mode}: even an earlier signed ${reason} stops before stock or payment`, async () => {
      const f = checkout(500, null, { ...rate, ...fields });
      const res = await f.pay({ itemsCents: 11000, wrapCents: 500 });
      assert.equal(res.status, 422);
      assert.match((await res.json()).error, /shipping option/i);
      assert.deepEqual([f.state.lockReads, f.state.reservations, f.state.createCalls], [0, 0, 0]);
    });
  }

  test(`${mode}: a boundary-length shipping ID still permits payment`, async () => {
    const f = checkout(500, null, { ...rate, objectId: "quote-only:" + "x".repeat(244) });
    assert.equal((await f.pay({ itemsCents: 11000, wrapCents: 500 })).status, 200);
    assert.equal(f.state.createCalls, 1);
  });

  test(`${mode}: changed review stops before lock, reservation or payment`, async () => {
    const f = checkout(500);
    for (const [itemsCents, wrapCents] of [[10000, 500], [11000, 0], [11000, 600], [11100, 400]]) {
      const response = await f.pay({ itemsCents, wrapCents });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, "PRICE_CHANGED");
    }
    assert.equal((await f.pay({ itemsCents: 11000 })).status, 400);
    assert.equal((await f.pay({ itemsCents: 11000, wrapCents: -1 })).status, 400);
    assert.deepEqual([f.state.lockReads, f.state.reservations, f.state.createCalls], [0, 0, 0]);
  });

  test(`${mode}: session recovery checks package measurements and service even at the same price`, async () => {
    const amounts = { itemsCents: 11000, wrapCents: 500 };
    const first = checkout(500);
    assert.equal((await first.pay(amounts)).status, 200);
    const changed = { ...line, width: 45 };
    const replacement = shippingToken.shippingRateSubjectHash(mode === "single"
      ? { mode, ...changed }
      : { mode, sellerId: "seller", items: [{ cartItemId: "line", ...changed }] });
    for (const f of [
      checkout(500, first.lock(), { ...rate, subjectHash: replacement }, { packagedWidthCm: 45 }),
      checkout(500, first.lock(), { ...rate, displayName: "Economy" }),
      checkout(500, first.lock(), { ...rate, carrier: "UPS" }),
    ]) {
      const response = await f.pay(amounts);
      assert.equal(response.status, 409);
      assert.equal((await response.json()).clientSecret, undefined);
      assert.deepEqual([f.state.lockReads, f.state.reservations, f.state.createCalls], [1, 0, 0]);
    }
  });

  test(`${mode}: payment, metadata and final eligibility check use the same server-side account`, async () => {
    const checked = [];
    const f = checkout(500, null, rate, {}, 1800, {
      sellerStripeAccountId: "acct_server",
      destinationCheck: async (...args) => { checked.push(JSON.parse(JSON.stringify(args))); return true; },
    });
    const response = await f.pay({ itemsCents: 11000, wrapCents: 500 }, { sellerStripeAccountId: "acct_client" });
    assert.equal(response.status, 200);
    assert.equal(f.state.destination, "acct_server");
    assert.equal(f.state.metadata.sellerStripeAccountId, f.state.destination);
    assert.deepEqual(checked, [["buyer", [{
      sellerId: "seller", sellerStripeAccountId: f.state.destination, listingIds: ["listing_1"],
    }]]]);
    assert.doesNotMatch(await response.text(), /acct_/);
  });

  for (const timing of ["existingLock", "racedLock"]) {
    test(`${mode}: ${timing} rejects a payout change before or during the retry`, async () => {
      const amounts = { itemsCents: 11000, wrapCents: 500 };
      const first = checkout(500);
      assert.equal((await first.pay(amounts)).status, 200);
      for (const change of [{ sellerStripeAccountId: "acct_new" }, { destinationCheck: async () => false }]) {
        const retry = checkout(500, null, rate, {}, 1800, { [timing]: first.lock(), ...change });
        const response = await retry.pay(amounts);
        assert.equal(response.status, 409);
        assert.doesNotMatch(await response.text(), /secret_|acct_/);
        assert.equal(retry.state.createCalls, 0);
        assert.equal(retry.state.reservations, 0);
        assert.deepEqual(retry.state.released, []);
      }
    });
  }

  test(`${mode}: only the same wrapping charge can recover a ready session`, async () => {
    const first = checkout(500);
    const amounts = { itemsCents: 11000, wrapCents: 500 };
    assert.equal((await first.pay(amounts)).status, 200);
    assert.deepEqual(Array.from(first.state.lines, (l) => [l.quantity, l.price_data.unit_amount]),
      [[2, 5500], [1, 500]]);
    // A renewed signature for identical terms still recovers the same payment.
    const retry = checkout(500, first.lock(), rate, {}, 600);
    assert.equal((await (await retry.pay(amounts)).json()).sessionId, "cs_test_saved");
    for (const price of [0, 800]) {
      const changed = checkout(price, first.lock());
      const response = await changed.pay({ ...amounts, wrapCents: price });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).clientSecret, undefined);
      assert.equal(changed.state.createCalls, 0);
    }
  });

  test(`${mode}: older client and free or declined wrapping use the shop price`, async () => {
    const first = checkout(500);
    assert.equal((await first.pay()).status, 200);
    assert.equal(first.state.lines[1].price_data.unit_amount, 500);
    for (const giftWrapping of [false, true]) {
      const f = checkout(giftWrapping ? null : 500);
      assert.equal((await f.pay({ itemsCents: 11000, wrapCents: 0 }, { giftWrapping })).status, 200);
      assert.equal(f.state.lines.length, 1);
    }
  });
}
