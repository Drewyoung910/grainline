import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { checkoutRouteFixture } from "./helpers/checkout-route-fixture.mjs";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("checkout payment method guardrails", () => {
  it("keeps Checkout sessions card-only unless webhook failure handling is expanded", () => {
    for (const path of [
      "src/app/api/cart/checkout-seller/route.ts",
      "src/app/api/cart/checkout/single/route.ts",
    ]) {
      const route = source(path);

      assert.match(route, /payment_method_types:\s*\["card"\]/, `${path} should stay card-only`);
      assert.doesNotMatch(route, /automatic_payment_methods/);
    }
  });

  it("restores checkout stock on supported Checkout async failure events", () => {
    const webhook = source("src/app/api/stripe/webhook/route.ts");

    assert.match(webhook, /checkout\.session\.async_payment_failed/);
    assert.match(webhook, /checkout\.session\.expired/);
    assert.match(webhook, /restoreUnorderedCheckoutStockOnce\(/);
  });

  it("derives gift-wrap price server-side in checkout routes", () => {
    const sellerCheckout = source("src/app/api/cart/checkout-seller/route.ts");
    const singleCheckout = source("src/app/api/cart/checkout/single/route.ts");
    const sellerSchema = sellerCheckout.slice(
      sellerCheckout.indexOf("const CheckoutSellerSchema"),
      sellerCheckout.indexOf("export const runtime"),
    );
    const singleSchema = singleCheckout.slice(
      singleCheckout.indexOf("const CheckoutSingleSchema"),
      singleCheckout.indexOf("export const runtime"),
    );

    assert.doesNotMatch(sellerSchema, /giftWrappingPriceCents/);
    assert.doesNotMatch(singleSchema, /giftWrappingPriceCents/);
    assert.doesNotMatch(sellerCheckout, /body\.giftWrappingPriceCents/);
    assert.doesNotMatch(singleCheckout, /body\.giftWrappingPriceCents/);
    assert.match(sellerCheckout, /sellerItems\[0\]\.listing\.seller\.giftWrappingPriceCents \?\? 0/);
    assert.match(singleCheckout, /listing\.seller\.giftWrappingPriceCents \?\? 0/);
  });

  it("sends server-computed item subtotal metadata for webhook refund totals", () => {
    for (const path of [
      "src/app/api/cart/checkout-seller/route.ts",
      "src/app/api/cart/checkout/single/route.ts",
    ]) {
      const route = source(path);

      assert.match(route, /const itemsSubtotalCents =/);
      assert.match(route, /itemsSubtotalCents: String\(itemsSubtotalCents\)/);
    }
  });
});

it("Buy Now compares the displayed title before a new session without replacing an existing one", async () => {
  const path = "src/app/api/cart/checkout/single/route.ts";
  const title = "Étagère  –  36 inch";
  const reviewedTitle = "Étagère  –  48 inch";
  const current = checkoutRouteFixture(path, { listingOverrides: { title } });
  const changed = await current.post({ reviewedTitle });
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, "LISTING_CHANGED");
  assert.equal(current.state.lockAcquisitions, 0);
  assert.equal(current.state.reservations, 0);
  assert.equal(current.state.createCalls, 0);
  const retry = await current.post({ reviewedTitle: title });
  assert.equal(retry.status, 200);
  assert.equal(current.state.lines[0].price_data.product_data.name, title);
  assert.equal(current.state.createCalls, 1);
  let previous;
  const legacy = checkoutRouteFixture(path, {
    listingOverrides: { title: reviewedTitle }, payloadHash: value => (previous = JSON.stringify(value)),
  });
  assert.equal((await legacy.post()).status, 200);
  const held = checkoutRouteFixture(path, {
    listingOverrides: { title, stockQuantity: 0 },
    payloadHash: JSON.stringify, existingLock: { state: "ready", payloadHash: previous, sessionId: "cs_saved", clientSecret: "cs_saved_secret_x" },
  });
  const recovered = await held.post({ reviewedTitle });
  assert.equal((await recovered.json()).reused, true);
  assert.deepEqual([held.state.lockAcquisitions, held.state.lockReleases, held.state.reservations, held.state.createCalls], [0, 0, 0, 0]);
});

for (const route of ["checkout/single", "checkout-seller"]) {
  const fixture = (price, offered = true) => checkoutRouteFixture(`src/app/api/cart/${route}/route.ts`, {
    listingOverrides: { seller: { offersGiftWrapping: offered, giftWrappingPriceCents: price } },
  });

  for (const cents of [0, 450]) {
    it(`${route} uses exclusive prices and charges wrapping only once (${cents} cents)`, async () => {
      const f = fixture(cents);
      const res = await f.post({ giftWrapping: true, reviewedAmounts: { itemsCents: 5000, wrapCents: cents ?? 0 } });
      assert.equal(res.status, 200, await res.text());
      assert.deepEqual(Array.from(f.state.lines, line => line.price_data.unit_amount), cents ? [5000, cents] : [5000]);
      for (const line of f.state.lines) {
        assert.equal(line.price_data.tax_behavior, "exclusive");
        assert.equal(line.quantity, 1);
      }
      assert.equal(f.state.shippingOptions[0].shipping_rate_data.tax_behavior, "exclusive");
      assert.equal(f.state.metadata.giftWrapping, "true");
      assert.equal(f.state.metadata.giftWrappingPriceCents, String(cents ?? 0));
    });
  }

  it(`${route} refuses changed item and wrap amounts separately before a new checkout`, async () => {
    for (const [price, itemsCents, wrapCents] of [
      [450, 5000, 0], [0, 5000, 450], [450, 4900, 450], [450, 5100, 350],
    ]) {
      const f = fixture(price);
      const res = await f.post({ giftWrapping: true, reviewedAmounts: { itemsCents, wrapCents } });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, "PRICE_CHANGED");
      assert.equal(f.state.lockAcquisitions, 0);
      assert.equal(f.state.reservations, 0);
      assert.equal(f.state.createCalls, 0);
    }
  });

  it(`${route} rejects a malformed review and ignores unselected wrapping prices`, async () => {
    for (const wrapCents of [-1, 1.5, "450", undefined]) {
      const f = fixture(450);
      const res = await f.post({ giftWrapping: true, reviewedAmounts: { itemsCents: 5000, wrapCents } });
      assert.equal(res.status, 400);
      assert.equal(f.state.lockAcquisitions, 0);
    }
    const f = fixture(450);
    const res = await f.post({ reviewedAmounts: { itemsCents: 5000, wrapCents: 0 } });
    assert.equal(res.status, 200);
    assert.equal(f.state.lines.length, 1);
  });

  it(`${route} recovers the same wrapped checkout but never one priced differently`, async () => {
    let hash;
    const attempt = (price, existingLock) => checkoutRouteFixture(`src/app/api/cart/${route}/route.ts`, {
      listingOverrides: { seller: { offersGiftWrapping: true, giftWrappingPriceCents: price } },
      payloadHash: value => (hash = JSON.stringify(value)), existingLock,
    });
    const start = attempt(450);
    assert.equal((await start.post({ giftWrapping: true })).status, 200);
    const lock = { state: "ready", payloadHash: hash, clientSecret: "cs_test_saved_secret_x", sessionId: "cs_test_saved" };
    const same = attempt(450, lock);
    const recovered = await same.post({ giftWrapping: true });
    assert.equal((await recovered.json()).reused, true);
    // Older clients omitted the review. A matching held session remains recoverable.
    const retry = attempt(450, lock);
    const recoveredWithReview = await retry.post({
      giftWrapping: true, reviewedAmounts: { itemsCents: 5000, wrapCents: 450 },
    });
    assert.equal((await recoveredWithReview.json()).reused, true);
    assert.equal(retry.state.lockAcquisitions, 0);
    const older = attempt(0, lock);
    const olderConflict = await older.post({ giftWrapping: true });
    assert.equal(olderConflict.status, 409);
    assert.equal((await olderConflict.json()).clientSecret, undefined);
    assert.equal(older.state.createCalls, 0);
    assert.equal(older.state.reservations, 0);
    const changed = attempt(0, lock);
    const response = await changed.post({
      giftWrapping: true, reviewedAmounts: { itemsCents: 5000, wrapCents: 450 },
    });
    assert.equal(response.status, 409);
    const conflict = await response.json();
    assert.equal(conflict.clientSecret, undefined);
    assert.notEqual(conflict.code, "PRICE_CHANGED", "preserve an existing hold");
    assert.equal(changed.state.createCalls, 0);
    assert.equal(changed.state.reservations, 0);
  });

  it(`${route} rejects unavailable wrapping before reserving stock and still accepts gift notes`, async () => {
    for (const f of [fixture(null), fixture(0, false)]) {
      const res = await f.post({ giftWrapping: true, reviewedAmounts: { itemsCents: 5000, wrapCents: 0 } });
      assert.equal(res.status, 400);
      assert.equal(f.state.reservations, 0);
      assert.equal(f.state.createCalls, 0);
    }
    const f = fixture(null);
    const res = await f.post({ giftNote: "Congratulations", reviewedAmounts: { itemsCents: 5000, wrapCents: 0 } });
    assert.equal(res.status, 200, await res.text());
    assert.equal(f.state.lines.length, 1);
    assert.equal(f.state.metadata.giftWrapping, "false");
    assert.equal(f.state.metadata.giftNote, "Congratulations");
  });
}
