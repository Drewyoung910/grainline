import assert from "node:assert/strict";
import test from "node:test";
import * as shippoHttp from "../src/lib/shippoHttp.ts";
import { modules, quote } from "./helpers/shipping-quote-route.mjs";
import * as shippingToken from "../src/lib/shipping-token.ts";
import { checkoutRouteFixture } from "./helpers/checkout-route-fixture.mjs";

process.env.SHIPPING_RATE_SECRET = "local-cart-quote-fixture";
delete process.env.SHIPPING_RATE_SECRET_PREVIOUS;

function line(option, quantity, overrides = {}) {
  const listing = {
    id: "chair", sellerId: "seller", title: "Chair", listingType: "IN_STOCK", stockQuantity: 3,
    seller: { userId: "maker", chargesEnabled: true, stripeAccountSupported: true, ownerAccountActive: true },
    priceCents: 5000, priceVersion: 1, currency: "usd", status: "ACTIVE", photos: [],
    packagedWeightGrams: 9000, packagedLengthCm: 70, packagedWidthCm: 50, packagedHeightCm: 30,
    variantGroups: [{ id: "wood", name: "Wood", options: ["oak", "maple"].map(id => ({
      id, label: id, priceAdjustCents: 0, inStock: true,
    })) }],
    ...overrides,
  };
  return {
    id: "line-" + option, listingId: listing.id, quantity, listing, priceCents: 5000,
    priceVersion: 1, variantKey: option, selectedVariantOptionIds: [option],
  };
}

test("stale shipping quotes stop before seller lookup, carrier requests and outcome counters", async () => {
  for (const mode of ["cart", "single"]) {
    const result = await quote([line("oak", 1)], { mode }, { headers: { "X-Checkout-Viewer": "other" } });
    assert.equal(result.status, 409);
    assert.equal(result.code, "ACCOUNT_CHANGED");
    assert.deepEqual(result.calls, []);
    assert.deepEqual(result.outcomes, []);
  }
});

test("a complete package still needs a usable origin, a valid flat rate or pickup", async () => {
  const address = { shipFromLine1: "1 Example", shipFromCity: "Sample", shipFromState: "TX",
    shipFromPostal: "77777", shipFromCountry: "US", shippingFlatRateCents: null, allowLocalPickup: false };
  for (const [change, expected] of [
    [{ shipFromCountry: null }, true],
    ...Object.keys(address).filter(key => key.startsWith("shipFrom")).map(key => [{ [key]: " \t " }, false]),
    ...[-1, 2.5, 500001, 0, 500000].map(price =>
      [{ shipFromCity: null, shippingFlatRateCents: price }, price === 0 || price === 500000]),
    [{ shipFromCity: null, allowLocalPickup: true }, true],
  ]) {
    const seller = { ...address, ...change };
    const response = await quote([line("oak", 1)], {}, { seller });
    assert.equal(response.status, 200);
    assert.equal(response.rates.length > 0, expected, JSON.stringify(change));
  }
});

function checkout(items) {
  return checkoutRouteFixture("src/app/api/cart/checkout-seller/route.ts", { cartItems: items, shippingToken });
}

test("cart compares the reviewed title before starting a new payment", async () => {
  const row = line("oak", 1, { title: "Oak bowl, 7 inch", variantGroups: [] });
  row.selectedVariantOptionIds = [];
  row.variantKey = "";
  const path = "src/app/api/cart/checkout-seller/route.ts";
  const reviewed = { id: row.id, title: "Oak bowl, 9 inch" };
  const current = { id: row.id, title: row.listing.title };
  const f = checkoutRouteFixture(path, { cartItems: [row] });
  for (const reviewedTitles of [[reviewed], [current, current], [{ ...current, id: "old" }]]) {
    const reply = await f.post({ reviewedTitles });
    assert.equal(reply.status, 409);
    assert.equal((await reply.json()).code, "CART_CHANGED");
    assert.deepEqual([f.state.lockAcquisitions, f.state.reservations, f.state.createCalls], [0, 0, 0]);
  }
  const retry = await f.post({ reviewedTitles: [current] });
  assert.equal(retry.status, 200);
  assert.equal(f.state.lines[0].price_data.product_data.name, current.title);
  assert.equal(f.state.createCalls, 1);
});

test("title checks are scoped to one shop and preserve row order independence and older callers", async () => {
  const a = line("oak", 1, { title: "Bowl", description: "Updated finish notes" });
  const b = line("maple", 1, { title: "Tray", id: "tray" });
  b.listingId = b.listing.id;
  const c = line("other", 1, { sellerId: "other" });
  const path = "src/app/api/cart/checkout-seller/route.ts";
  const fields = { reviewedTitles: [b, a].map(item => ({ id: item.id, title: item.listing.title })) };
  for (const input of [{}, fields]) {
    const f = checkoutRouteFixture(path, { cartItems: [a, b, c] });
    const reply = await f.post(input);
    assert.equal(reply.status, 200);
    assert.equal(f.state.createCalls, 1);
  }
});

test("a later title edit does not replace a matching existing checkout or undo a hold", async () => {
  for (const [state, payloadHash] of [["ready", "hash"], ["ready", "other"], ["preparing", "hash"]]) {
    const existingLock = { state, payloadHash, sessionId: "cs_prior", clientSecret: "cs_prior_secret_mock" };
    const f = checkoutRouteFixture("src/app/api/cart/checkout-seller/route.ts", { existingLock });
    const reply = await f.post({ reviewedTitles: [{ id: "line", title: "Old title" }] });
    const data = await reply.json();
    if (state === "preparing") {
      assert.equal(reply.status, 409);
      assert.match(data.error, /didn't start/);
    } else if (payloadHash === "hash") {
      assert.equal(reply.status, 200);
      assert.equal(data.sessionId, "cs_prior");
      assert.equal(data.reused, true);
    } else {
      assert.equal(reply.status, 409);
      assert.equal(data.code, "CHECKOUT_HELD");
    }
    assert.deepEqual([f.state.lockAcquisitions, f.state.lockReleases, f.state.reservations, f.state.createCalls], [0, 0, 0, 0]);
  }
});

test("an account switch during cart checkout stops before a new reservation or charge", async () => {
  const f = checkout([line("oak", 1)]);
  for (const viewer of ["previous", ""]) {
    const result = await f.post({ giftNote: "Draft" }, { "X-Checkout-Viewer": viewer });
    assert.equal(result.status, 409);
    assert.equal((await result.json()).code, "ACCOUNT_CHANGED");
  }
  assert.equal(f.state.createCalls, 0);
  assert.equal(f.state.sellerReads ?? 0, 0);
  assert.equal(f.state.reservations, 0);
});

test("an echoed replacement hash never authorizes an earlier cart's shipping amount", async () => {
  const [old] = (await quote([line("oak", 1)])).rates;
  const items = [line("oak", 2)];
  const [current] = (await quote(items)).rates;
  const f = checkout(items);
  const response = await f.post({ selectedRate: {
    ...old, displayName: old.label, subjectHash: current.subjectHash,
  } });
  assert.equal(response.status, 400);
  assert.deepEqual([f.state.lockReads, f.state.reservations, f.state.createCalls], [0, 0, 0]);
});

test("a quote for one unit cannot start checkout after changing quantities or options", async () => {
  const [rate] = (await quote([line("oak", 1)])).rates;
  for (const items of [[line("oak", 2)], [line("maple", 1)], [line("oak", 1), line("maple", 1)]]) {
    const f = checkout(items);
    const response = await f.post({ selectedRate: { ...rate, displayName: rate.label } });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "CART_CHANGED");
    assert.equal(f.state.createCalls, 0);
    assert.equal(f.state.reservations, 0);
  }
});

for (const mode of ["cart", "single"]) {
  test(`${mode} invalidates expired shipping before reserving and accepts a freshly reviewed replacement`, async () => {
    const item = line("oak", 1);
    const fields = mode === "single"
      ? { listingId: item.listingId, quantity: 1, selectedVariantOptionIds: ["oak"] } : {};
    const { rates: [ground, air] } = await quote([item], { mode, ...fields });
    const f = mode === "single"
      ? checkoutRouteFixture("src/app/api/cart/checkout/single/route.ts", { listingOverrides: item.listing, shippingToken })
      : checkout([item]);
    const pay = rate => f.post({ ...fields, selectedRate: { ...rate, displayName: rate.label } });
    const stale = await pay({ ...ground, expiresAt: 1 });
    assert.equal(stale.status, 422);
    assert.equal((await stale.json()).code, "SHIPPING_CHANGED");
    assert.deepEqual([f.state.lockReads, f.state.reservations, f.state.createCalls], [0, 0, 0]);
    assert.equal((await pay(air)).status, 200);
    assert.equal(f.state.shippingOptions[0].shipping_rate_data.fixed_amount.amount, 27000);
    assert.equal(f.state.createCalls, 1);
  });
}

test("shipping checks all options against the same stock before the private read or any quote", async () => {
  for (const request of [{}, { cartId: "cart" }]) {
    const result = await quote([line("oak", 2), line("maple", 2)], request);
    assert.equal(result.status, 400);
    assert.deepEqual(result.calls, []);
    assert.deepEqual(result.rates, []);
    assert.match(result.error, /3 available across/i);
  }
});

test("a buyer whose own checkout holds the last piece is offered that checkout, not told it is out of stock", async () => {
  for (const stockQuantity of [0, 1]) {
    for (const [state, expected] of [["ready", /held by a checkout you already started/], ["preparing", /didn't start/]]) {
      const f = checkoutRouteFixture("src/app/api/cart/checkout-seller/route.ts", {
        listingOverrides: { stockQuantity },
        existingLock: { state, payloadHash: "other", sessionId: "cs_prior", clientSecret: "cs_prior_secret_mock" },
      });
      const reply = await f.post();
      const data = await reply.json();
      assert.equal(reply.status, 409, `${state} with ${stockQuantity} left`);
      assert.match(data.error, expected);
      assert.equal(data.code, state === "ready" ? "CHECKOUT_HELD" : undefined);
      assert.equal(f.state.reservations + f.state.createCalls, 0);
    }
  }
  const gone = checkoutRouteFixture("src/app/api/cart/checkout-seller/route.ts", { listingOverrides: { stockQuantity: 0 } });
  const reply = await gone.post();
  assert.equal(reply.status, 400);
  assert.match((await reply.json()).error, /out of stock/);
});

test("seller checkout refuses shared overstock before the private read or payment preparation", async () => {
  const f = checkout([line("oak", 2), line("maple", 2)]);
  const [rate] = (await quote(["oak", "maple"].map(option => line(option, 2, { stockQuantity: 4 })))).rates;
  const response = await f.post({ selectedRate: { ...rate, displayName: rate.label } });
  assert.match((await response.json()).error, /3 available across/i);
  assert.equal(response.status, 400);
  assert.equal(f.state.sellerReads ?? 0, 0);
  // Only looks for this buyer's own open checkout.
  assert.equal(f.state.lockReads, 1);
  assert.equal(f.state.reservations + f.state.createCalls, 0);
});

test("private commission options cannot reach a quote or payment while public made-to-order options remain valid", async () => {
  const privateItems = ["oak", "maple"].map(option => line(option, 1, {
    isPrivate: true,
    listingType: "MADE_TO_ORDER",
    reservedForUserId: "buyer",
    stockQuantity: 0,
  }));
  const quoteResult = await quote(privateItems);
  assert.equal(quoteResult.status, 409);
  assert.deepEqual(quoteResult.calls, []);
  assert.deepEqual(quoteResult.rates, []);
  assert.match(quoteResult.error, /only one option/i);

  const f = checkout(privateItems);
  const response = await f.post();
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "CART_CHANGED");
  assert.equal(f.state.sellerReads ?? 0, 0);
  assert.equal(f.state.lockReads, 0);
  assert.equal(f.state.reservations, 0);
  assert.equal(f.state.createCalls, 0);

  const publicItems = privateItems.map(item => ({
    ...item,
    listing: { ...item.listing, isPrivate: false, reservedForUserId: null },
  }));
  const publicQuote = await quote(publicItems);
  assert.equal(publicQuote.status, 200, publicQuote.error);
  assert.equal(publicQuote.rates.length, 1);
});

test("the legacy cart quote without seller ID never prices another maker’s items in the same box", async () => {
  const second = line("maple", 1, { id: "desk", sellerId: "second" });
  const result = await quote([line("oak", 1), second], { sellerId: null });
  assert.equal(result.status, 400);
  assert.deepEqual(result.calls, []);
  assert.deepEqual(result.rates, []);
  assert.equal((await quote([line("oak", 1)], { sellerId: null })).status, 200);
});

test("unavailable choices and stale prices cannot produce a signed shipping option", async () => {
  for (const item of [
    line("oak", 1, { variantGroups: [] }),
    { ...line("oak", 1), variantKey: "maple" },
    line("oak", 1, { priceVersion: 2 }),
    line("oak", 1, { priceCents: 5100 }),
  ]) {
    const result = await quote([item]);
    assert.equal(result.status, 409);
    assert.deepEqual(result.calls, []);
    assert.deepEqual(result.rates, []);
  }
});

function reviewedCart(items) {
  return items.map(({ id, quantity, priceVersion }) => ({ id, quantity, priceVersion }));
}

test("shipping rejects same-price replacements and shifted quantities before quoting a different cart", async () => {
  const original = [line("oak", 2), line("maple", 1)];
  for (const [seen, current] of [
    [[line("oak", 1)], [line("maple", 1)]],
    [original, [line("oak", 1), line("maple", 2)]],
    [original, [line("oak", 2)]],
    [original, []],
    [[original[0], original[0]], original],
    [[{ ...original[0], priceVersion: 2 }], [original[0]]],
  ]) {
    const result = await quote(current, { reviewedCart: reviewedCart(seen) });
    assert.equal(result.status, 409);
    assert.deepEqual(result.calls, []);
    assert.match(result.error, /cart changed/i);
  }
});

test("a valid quote for shop two cannot hide a same-price change at shop one", async () => {
  const second = line("oak", 1);
  const first = line("maple", 1, { id: "table", sellerId: "other" });
  const review = reviewedCart([first, second]);
  const result = await quote([second], { reviewedCart: reviewedCart([second]) });
  assert.equal(result.status, 200);
  const rate = result.rates[0];
  const fields = {
    reviewedCart: review, reviewedAmounts: { itemsCents: 5000, wrapCents: 0 },
    selectedRate: { ...rate, displayName: rate.label },
  };
  for (const change of [{ id: "new-line" }, { quantity: 2 }, { priceVersion: 2 }]) {
    const f = checkout([second, { ...first, ...change }]);
    const res = await f.post(fields);
    assert.equal(res.status, 409);
    assert.equal((await res.json()).code, "CART_CHANGED");
    assert.equal(f.state.sellerReads + f.state.lockReads + f.state.reservations + f.state.createCalls, 0);
  }
  const valid = checkout([second, first]);
  const accepted = await valid.post(fields);
  assert.equal(accepted.status, 200, await accepted.text());
  assert.equal(valid.state.metadata.cartSellerCount, "2");
  assert.equal(valid.state.metadata.multiSellerCheckout, "true");
});

test("reordering cart lines, independent stock and one made-to-order piece per option remain valid", async () => {
  for (const items of [
    [line("oak", 1), line("maple", 2)],
    [line("oak", 1, { stockQuantity: 1 }), line("maple", 1, { id: "table", stockQuantity: 1 })],
    ["oak", "maple"].map(option => line(option, 1, { listingType: "MADE_TO_ORDER", stockQuantity: 0 })),
  ]) {
    const result = await quote(items, { reviewedCart: reviewedCart(items).reverse() });
    assert.equal(result.status, 200, result.error);
    assert.equal(result.rates.length, 1);
    const [rate] = result.rates;
    const f = checkout(items);
    const response = await f.post({ selectedRate: { ...rate, displayName: rate.label } });
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
    assert.equal(f.state.createCalls, 1);
    assert.equal(f.state.metadata.cartUnitCount, String(items.reduce((sum, item) => sum + item.quantity, 0)));
  }
});

const separateToken = { ...shippingToken, PER_UNIT_SHIPPING: true };
const groundRate = { object_id: "g", currency: "USD", provider: "UPS",
  servicelevel: { token: "ups_ground", name: "Ground" }, amount: "61.00", estimated_days: 3 };
const separatePlan = { token: separateToken, lookup: () => ({ rates: [groundRate] }) };

for (const mode of ["single", "cart"]) {
  test(mode + " keeps transit metadata without promising delivery before a maker can build the piece", async () => {
    const item = line("oak", 1, { listingType: "MADE_TO_ORDER", processingTimeMaxDays: 28, stockQuantity: 0 });
    const fields = mode === "single"
      ? { listingId: item.listingId, quantity: 1, selectedVariantOptionIds: ["oak"] } : {};
    const { rates: [rate] } = await quote([item], { mode, ...fields }, separatePlan);
    assert.equal(rate.estDays, 3);
    const path = mode === "single" ? "checkout/single" : "checkout-seller";
    const f = checkoutRouteFixture(`src/app/api/cart/${path}/route.ts`, {
      cartItems: [item], listingOverrides: item.listing, shippingToken: separateToken,
    });
    const res = await f.post({ ...fields, selectedRate: { ...rate, displayName: rate.label },
      reviewedAmounts: { itemsCents: 5000, wrapCents: 0 } });
    assert.equal(res.status, 200, JSON.stringify(await res.json()));
    const charge = f.state.shippingOptions[0].shipping_rate_data;
    assert.equal(charge.delivery_estimate, undefined);
    assert.equal(charge.display_name, "UPS Ground");
    assert.equal(charge.metadata.estDays, "3");
    assert.equal(charge.metadata.objectId, rate.objectId);
    assert.equal(charge.fixed_amount.amount, 6100);
    assert.equal(charge.fixed_amount.currency, "usd");
  });
}

for (const mode of ["cart", "single"]) {
  test(mode + " carrier IDs cannot designate a package plan or a seller shipping policy", async () => {
    const item = line("oak", 1);
    const request = mode === "cart" ? { mode }
      : { mode, listingId: item.listingId, quantity: 1, selectedVariantOptionIds: ["oak"] };
    const reserved = ["unit-v1:" + "a".repeat(32), " unit-v1:seller-flat ", "unit-v1:seller-free",
      "seller-flat", "seller-free"].map(object_id => ({ ...groundRate, object_id }));
    for (const token of [shippingToken, separateToken]) {
      const invalid = await quote([item], request, { token, lookup: () => ({ rates: reserved }) });
      assert.deepEqual(invalid.rates.map(rate => rate.objectId), []);
      assert.ok(invalid.error);
      const mixed = await quote([item], request, { token, lookup: () => ({ rates: [...reserved, groundRate] }) });
      assert.deepEqual(mixed.rates.map(rate => rate.objectId), ["quote-only:g"]);
    }
  });

  test(mode + " keeps the verified platform backup price without inventing a shipping window", async () => {
    const item = line("oak", 1);
    const fields = mode === "single" ? { listingId: item.listingId, quantity: 1, selectedVariantOptionIds: ["oak"] } : {};
    const { rates: [rate] } = await quote([item], { mode, ...fields }, { lookup: () => ({ rates: [] }) });
    assert.equal(rate.objectId, "fallback");
    const path = mode === "single" ? "checkout/single" : "checkout-seller";
    const f = checkoutRouteFixture(`src/app/api/cart/${path}/route.ts`, {
      cartItems: [item], listingOverrides: item.listing, shippingToken,
    });
    const result = await f.post({ ...fields, selectedRate: { ...rate, displayName: rate.label },
      reviewedAmounts: { itemsCents: 5000, wrapCents: 0 } });
    assert.equal(result.status, 200, JSON.stringify(await result.json()));
    const charge = f.state.shippingOptions[0].shipping_rate_data;
    assert.equal(charge.fixed_amount.amount, 975);
    assert.equal(charge.display_name, "Standard shipping");
    assert.equal(charge.metadata.objectId, "fallback");
    assert.equal(charge.metadata.estDays, "");
    assert.equal(charge.delivery_estimate, undefined);
  });

  test(mode + " keeps a long service name intact when only the transit suffix exceeds the limit", async () => {
    const name = "G".repeat(94);
    for (const quantity of [1, 2]) {
      const item = line("oak", quantity);
      const fields = mode === "single" ? { listingId: item.listingId, quantity, selectedVariantOptionIds: ["oak"] } : {};
      const response = await quote([item], { mode, ...fields }, { token: separateToken,
        lookup: () => ({ rates: [{ ...groundRate, servicelevel: { name, token: "long" } }] }) });
      assert.equal(response.rates.length, 1);
      assert.equal(response.rates[0].label, "UPS " + name);
      assert.equal(response.rates[0].estDays, 3);
      assert.equal(response.rates[0].amountCents, quantity * 6100);
    }
  });

  test(mode + " changing a signed package before payment requires a fresh quote", async () => {
    const item = line("oak", 2);
    const fields = row => mode === "cart" ? {}
      : { listingId: row.listingId, quantity: row.quantity, selectedVariantOptionIds: row.selectedVariantOptionIds };
    const { rates: [rate] } = await quote([item], { mode, ...fields(item) }, separatePlan);
    for (const row of [line("oak", 1), line("oak", 3), line("oak", 2, { packagedWidthCm: 51 }),
      line("oak", 2, { packagedWeightGrams: 9100 }), { ...line("maple", 2), id: item.id }]) {
      const path = mode === "single" ? "checkout/single" : "checkout-seller";
      const f = checkoutRouteFixture(`src/app/api/cart/${path}/route.ts`, {
        cartItems: [row], listingOverrides: row.listing, shippingToken: separateToken,
      });
      const res = await f.post({ ...fields(row), selectedRate: { ...rate, displayName: rate.label },
        reviewedAmounts: { itemsCents: 5000 * row.quantity, wrapCents: 0 } });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, mode === "single" ? "SHIPPING_CHANGED" : "CART_CHANGED");
      assert.equal(f.state.reservations, 0);
      assert.equal(f.state.createCalls, 0);
    }
  });

  for (const token of [shippingToken, separateToken]) {
    for (const freeShippingOverCents of [null, 10000]) {
      const price = freeShippingOverCents ? "free" : "flat";
      test(`${mode} rejects an old ${price} quote after switching to calculated shipping (unit plan ${token === separateToken})`, async () => {
        const item = line("oak", 2);
        const fields = mode === "single"
          ? { listingId: item.listingId, quantity: 2, selectedVariantOptionIds: ["oak"] } : {};
        const path = mode === "single" ? "checkout/single" : "checkout-seller";
        const primary = { shippingFlatRateCents: 795, freeShippingOverCents, useCalculatedShipping: false };
        const calculated = { ...primary, useCalculatedShipping: true, preferredCarriers: ["UPS"] };
        Object.assign(item.listing.seller, { shippingFlatRateCents: 795, freeShippingOverCents });
        const getRate = async (seller, lookup = separatePlan.lookup) =>
          (await quote([item], { mode, ...fields }, { token, seller, lookup })).rates[0];
        const old = await getRate(primary);
        const live = await getRate(calculated);
        assert.equal(old.amountCents, freeShippingOverCents ? 0 : 795);
        assert.equal(live.carrier, "UPS");
        assert.ok(live.amountCents > old.amountCents);
        const pay = async (rate, existingLock = null) => {
          const f = checkoutRouteFixture(`src/app/api/cart/${path}/route.ts`, {
            cartItems: [item], listingOverrides: item.listing, shippingToken: token, carrierPolicy: calculated,
            existingLock, payloadHash: () => "same-payload",
          });
          const response = await f.post({ ...fields, selectedRate: { ...rate, displayName: rate.label },
            reviewedAmounts: { itemsCents: 10000, wrapCents: 0 } });
          return { status: response.status, body: await response.json(), state: f.state };
        };
        const stale = await pay(old);
        assert.equal(stale.status, 400);
        assert.equal(stale.body.code, "SHIPPING_CHANGED");
        assert.deepEqual([stale.state.lockReads, stale.state.reservations, stale.state.createCalls], [1, 0, 0]);
        assert.deepEqual(stale.state.policyReads[0].values,
          ["buyer", "seller", mode === "cart" ? "cart" : null, mode === "single" ? "chair" : null]);
        assert.doesNotMatch(stale.state.policyReads[0].sql, /shipFrom|SELECT \*|stripeAccount/i);

        const backup = await getRate(calculated, () => ({ rates: [] }));
        assert.equal(backup.objectId, old.objectId);
        assert.equal(backup.amountCents, old.amountCents);
        assert.notEqual(backup.carrier, old.carrier);
        const relabeled = await pay({ ...old, carrier: backup.carrier });
        assert.equal(relabeled.status, 400);
        assert.deepEqual([relabeled.state.lockReads, relabeled.state.policyReads.length], [0, 0]);
        const accepted = await pay(backup);
        assert.equal(accepted.status, 200);
        assert.equal(accepted.state.shippingOptions[0].shipping_rate_data.fixed_amount.amount, old.amountCents);

        const resumed = await pay(old, { state: "ready", payloadHash: "same-payload",
          sessionId: "cs_test_ready", clientSecret: "cs_test_ready_secret_abcdefghijklmno" });
        assert.equal(resumed.body.reused, true);
        assert.deepEqual([resumed.state.policyReads.length, resumed.state.reservations, resumed.state.createCalls], [0, 0, 0]);
      });
    }

    test(`${mode} rechecks maker pricing before payment (unit plan ${token === separateToken})`, async () => {
      const item = line("oak", 2);
      const fields = mode === "single"
        ? { listingId: item.listingId, quantity: 2, selectedVariantOptionIds: ["oak"] } : {};
      const path = mode === "single" ? "checkout/single" : "checkout-seller";
      const flat = { shippingFlatRateCents: 795, freeShippingOverCents: null };
      const free = { ...flat, freeShippingOverCents: 10000 };
      for (const [initial, current, accepted, backup = false] of [
        [flat, { ...flat, shippingFlatRateCents: 495 }, false],
        [flat, { ...flat, shippingFlatRateCents: 995 }, false],
        [flat, free, false], [free, flat, false],
        [flat, free, false, true], [flat, flat, true, true],
        [free, { ...free, shippingFlatRateCents: null }, false],
        [flat, flat, true], [free, { ...free, freeShippingOverCents: 9000 }, true],
      ]) {
        const { rates: [choice] } = await quote([item], { mode, ...fields }, {
          token, seller: { ...initial, useCalculatedShipping: backup }, lookup: () => ({ rates: [] }),
        });
        Object.assign(item.listing.seller, current);
        const f = checkoutRouteFixture(`src/app/api/cart/${path}/route.ts`, {
          cartItems: [item], listingOverrides: item.listing, shippingToken: token,
          carrierPolicy: { ...current, useCalculatedShipping: backup, preferredCarriers: [] },
        });
        const response = await f.post({ ...fields, selectedRate: { ...choice, displayName: choice.label },
          reviewedAmounts: { itemsCents: 10000, wrapCents: 0 } });
        assert.equal(response.status, accepted ? 200 : 400);
        assert.equal(f.state.policyReads.length, Number(accepted));
        if (accepted) {
          assert.equal(f.state.shippingOptions[0].shipping_rate_data.fixed_amount.amount, choice.amountCents);
        } else {
          assert.equal((await response.json()).code, "SHIPPING_CHANGED");
          assert.deepEqual([f.state.lockReads, f.state.reservations, f.state.createCalls], [0, 0, 0]);
        }
      }
    });
  }

  test(mode + " refreshes a carrier choice when the shop stops offering it", async () => {
    const path = mode === "single" ? "checkout/single" : "checkout-seller";
    for (const token of [shippingToken, separateToken]) {
      const item = line("oak", 2);
      const fields = mode === "single"
        ? { listingId: item.listingId, quantity: 2, selectedVariantOptionIds: ["oak"] } : {};
      const { rates: [choice] } = await quote([item], { mode, ...fields }, { ...separatePlan, token });
      const current = { preferredCarriers: ["UPS"], useCalculatedShipping: true, shippingFlatRateCents: null };
      const hash = "a".repeat(32);
      const pay = async (carrierPolicy, existingLock = null) => {
        const f = checkoutRouteFixture(`src/app/api/cart/${path}/route.ts`, {
          cartItems: [item], listingOverrides: item.listing, shippingToken: token,
          carrierPolicy, existingLock, payloadHash: () => hash,
        });
        const response = await f.post({ ...fields, selectedRate: { ...choice, displayName: choice.label },
          reviewedAmounts: { itemsCents: 10000, wrapCents: 0 } });
        return { response, state: f.state };
      };
      for (const [policy, allowed] of [
        [{ ...current, preferredCarriers: ["FedEx"] }, false],
        [{ ...current, useCalculatedShipping: false, shippingFlatRateCents: 0 }, false],
        [null, false],
        [{ ...current, preferredCarriers: [null] }, false],
        [{ ...current, useCalculatedShipping: false }, true],
        [{ ...current, preferredCarriers: [" ups "] }, true],
      ]) {
        const { response, state } = await pay(policy);
        assert.equal(response.status, allowed ? 200 : 400);
        assert.equal(state.policyReads.length, 1);
        assert.deepEqual(state.policyReads[0].values,
          ["buyer", "seller", mode === "cart" ? "cart" : null, mode === "single" ? "chair" : null]);
        assert.doesNotMatch(state.policyReads[0].sql, /shipFrom|SELECT \*|stripeAccount/i);
        assert.equal(state.createCalls, Number(allowed));
        if (!allowed) {
          assert.equal((await response.json()).code, "SHIPPING_CHANGED");
          assert.equal(state.reservations, 0);
        }
      }
      const { state, response } = await pay(null, { state: "ready", payloadHash: hash,
        sessionId: "cs_test_ready", clientSecret: "cs_test_ready_secret_abcdefghijklmno" });
      assert.equal((await response.json()).reused, true);
      assert.deepEqual([state.policyReads.length, state.reservations, state.createCalls], [0, 0, 0]);
    }
  });

  test(mode + " multi-unit checkout accepts seller delivery and pickup but refuses mismatched package IDs", async () => {
    const item = line("oak", 2);
    item.listing.seller.allowLocalPickup = true;
    const fields = mode === "single"
      ? { listingId: item.listingId, quantity: 2, selectedVariantOptionIds: ["oak"] } : {};
    const path = mode === "single" ? "checkout/single" : "checkout-seller";
    const pay = async (choice, expectedStatus) => {
      const f = checkoutRouteFixture(`src/app/api/cart/${path}/route.ts`, {
        cartItems: [item], listingOverrides: item.listing, shippingToken: separateToken,
        carrierPolicy: { ...item.listing.seller, useCalculatedShipping: false, preferredCarriers: [] },
      });
      const res = await f.post({ ...fields, selectedRate: { ...choice, displayName: choice.label },
        reviewedAmounts: { itemsCents: 10000, wrapCents: 0 } });
      assert.equal(res.status, expectedStatus, JSON.stringify(await res.json()));
      if (expectedStatus === 200) {
        assert.equal(f.state.policyReads.length, Number(choice.objectId !== "pickup"));
        const charge = f.state.shippingOptions[0].shipping_rate_data;
        assert.equal(charge.fixed_amount.amount, choice.amountCents);
        assert.equal(charge.metadata.objectId, choice.objectId);
      } else {
        assert.deepEqual([f.state.lockReads, f.state.reservations, f.state.createCalls], [0, 0, 0]);
      }
    };
    for (const free of [false, true]) {
      const { rates: [delivery, pickup] } = await quote([item], { mode, ...fields }, {
        token: separateToken, seller: { allowLocalPickup: true, useCalculatedShipping: false,
          shippingFlatRateCents: 795, freeShippingOverCents: free ? 8000 : null },
      });
      assert.equal(delivery.amountCents, free ? 0 : 795);
      Object.assign(item.listing.seller, { shippingFlatRateCents: 795, freeShippingOverCents: free ? 8000 : null });
      await pay(delivery, 200);
      assert.equal(pickup.objectId, "pickup");
      await pay(pickup, 200);
      for (const objectId of ["quote-only:seller-flat", "quote-only:unit-v1:incomplete"]) {
        const signed = shippingToken.signRate({
          ...delivery, objectId, displayName: delivery.label, buyerId: "buyer",
          contextId: mode === "single" ? item.listingId : "seller",
          buyerCity: "Austin", buyerState: "TX", buyerPostal: "78701", buyerCountry: "US",
        });
        await pay({ ...delivery, objectId, ...signed }, 422);
      }
    }
  });

  test(mode + " two 100 lb pieces use one price lookup, charge for both and never sign a 200 lb box", async () => {
    const item = line("oak", 2, { packagedWeightGrams: 45360 });
    const fields = mode === "single"
      ? { listingId: item.listingId, quantity: 2, selectedVariantOptionIds: ["oak"] } : {};
    const response = await quote([item], { mode, ...fields }, separatePlan);
    assert.deepEqual(response.calls, ["private", [{ weight: 45360, length: 70, width: 50, height: 30,
      distance_unit: "cm", mass_unit: "g" }]]);
    const [rate] = response.rates;
    assert.equal(rate.amountCents, 12200);
    assert.match(rate.objectId, /^quote-only:unit-v1:[a-zA-Z0-9_-]{32}$/);
    const legacy = await quote([item], { mode, ...fields });
    for (const [token, choice, allowed] of [[separateToken, rate, true], [shippingToken, rate, false],
      [separateToken, legacy.rates[0], false], [separateToken, { ...rate, amountCents: 6100 }, false]]) {
      const path = mode === "single" ? "checkout/single" : "checkout-seller";
      const f = checkoutRouteFixture(`src/app/api/cart/${path}/route.ts`, {
        cartItems: [item], listingOverrides: item.listing, shippingToken: token,
      });
      const res = await f.post({ ...fields, selectedRate: { ...choice, displayName: choice.label },
        reviewedAmounts: { itemsCents: 10000, wrapCents: 0 } });
      assert.equal(res.status, allowed ? 200 : 400, JSON.stringify(await res.json()));
      assert.equal(f.state.createCalls, Number(allowed));
      if (!allowed) continue;
      assert.equal(f.state.shippingOptions.length, 1);
      const charge = f.state.shippingOptions[0].shipping_rate_data;
      assert.equal(charge.fixed_amount.amount, 12200);
      assert.equal(charge.metadata.objectId, rate.objectId);
      assert.equal(f.state.lines[0].quantity, 2);
      assert.equal(f.state.lines[0].price_data.product_data.metadata.shippingWeightGrams, "45360");
    }
  });
}

test("separate boxes share a service, use the slowest estimate and price all quantities", async () => {
  const items = [line("oak", 2), line("maple", 1, { packagedWidthCm: 51 })];
  const response = await quote(items, {}, { token: separateToken, lookup: ({ width }) => ({
    rates: width === 50 ? [groundRate, { ...groundRate, object_id: "air", amount: "1",
      servicelevel: { token: "air", name: "Air" } }]
      : [{ ...groundRate, object_id: "second", amount: "23.25", estimated_days: 6 }],
  }) });
  assert.equal(response.calls.length, 3);
  assert.equal(response.rates.length, 1);
  assert.equal(response.rates[0].amountCents, 14525);
  assert.equal(response.rates[0].estDays, 6);
  assert.equal(response.rates[0].label, "UPS Ground (6d)");
  const [rate] = response.rates;
  const f = checkoutRouteFixture("src/app/api/cart/checkout-seller/route.ts", {
    cartItems: items, shippingToken: separateToken,
  });
  const res = await f.post({ selectedRate: { ...rate, displayName: rate.label },
    reviewedAmounts: { itemsCents: 15000, wrapCents: 0 } });
  assert.equal(res.status, 200, JSON.stringify(await res.json()));
  assert.equal(f.state.shippingOptions.length, 1);
  const charge = f.state.shippingOptions[0].shipping_rate_data;
  assert.equal(f.state.metadata.cartUnitCount, "3");
  assert.equal(charge.fixed_amount.amount, 14525);
  assert.equal(charge.display_name, "UPS Ground");
  assert.equal(charge.metadata.estDays, "6");
  assert.equal(charge.metadata.objectId, rate.objectId);
  assert.deepEqual(Array.from(f.state.lines, line => [line.quantity, line.price_data.product_data.metadata.shippingWidthCm]),
    [[2, "50"], [1, "51"]]);
  for (const other of [null, [], [null], [groundRate], [groundRate, { ...groundRate, object_id: "other" }],
    [{ ...groundRate, servicelevel: { token: "different", name: "Ground" } }],
    [{ ...groundRate, amount: "4900.00" }], [{ ...groundRate, currency: "CAD" }],
    [{ ...groundRate, provider: "Other" }]]) {
    const failed = await quote(items, {}, { token: separateToken,
      lookup: ({ width }) => ({ rates: width === 50 ? [groundRate] : other }) });
    assert.deepEqual(failed.rates, []);
    assert.ok(failed.error);
  }
});

test("per-unit quotes preserve shop policies, exclude pickup charges, bound requests and refuse partial totals", async () => {
  const items = [line("oak", 2)];
  for (const free of [false, true]) {
    const result = await quote(items, {}, { ...separatePlan, seller: {
      useCalculatedShipping: false, shippingFlatRateCents: 795, freeShippingOverCents: free ? 8000 : null, allowLocalPickup: true,
    } });
    assert.deepEqual(result.calls, ["private"]);
    assert.deepEqual(result.rates.map(rate => rate.amountCents), [free ? 0 : 795, 0]);
    assert.match(result.rates[0].objectId, /^quote-only:unit-v1:seller-/);
    assert.equal(result.rates[1].objectId, "pickup");
  }
  for (const lookup of [() => ({ rates: [] }), () => { throw new Error("timeout"); }]) {
    const failure = await quote(items, {}, { token: separateToken, lookup });
    assert.deepEqual(failure.rates, []);
    const pickup = await quote(items, {}, { token: separateToken, lookup, seller: { allowLocalPickup: true } });
    assert.equal(pickup.pickupOnly, true);
    assert.deepEqual(pickup.rates.map(rate => rate.objectId), ["pickup"]);
  }
  const over = await modules["@/lib/unitShipping"].quoteUnitShipping(Array.from({ length: 7 },
    (_, i) => ({ weightGrams: i + 1, lengthCm: 70, widthCm: 10, heightCm: 10, quantity: 1 })),
    () => assert.fail("unexpected carrier call"), "usd", []);
  assert.equal(over.error, "limit");
});

test("a failed box cannot bypass a carrier restriction or invalid rate on another box", async () => {
  const items = [line("oak", 1), line("maple", 1, { packagedWidthCm: 51 })];
  const seller = { shippingFlatRateCents: 795, preferredCarriers: ["UPS"] };
  for (const outage of [() => ({ rates: [] }), () => { throw new Error("timeout"); }]) {
    const fallback = await quote(items, {}, { token: separateToken, seller, lookup: outage });
    assert.deepEqual(fallback.rates.map(rate => rate.amountCents), [795]);
    for (const width of [50, 51]) {
      for (const rates of [[{ ...groundRate, provider: "FedEx" }], [null]]) {
        const blocked = await quote(items, {}, { token: separateToken, seller,
          lookup: parcel => parcel.width === width ? outage() : { rates } });
        assert.deepEqual(blocked.rates, []);
        assert.ok(blocked.error);
      }
    }
  }
});

for (const mode of ["cart", "single"]) {
  test(mode + " paused issuance blocks both stale price formats but retains pickup and single boxes", async () => {
    const token = { ...shippingToken, PACKAGE_QUOTES_PAUSED: true, PACKAGE_FULFILLMENT: true };
    const item = line("oak", 2);
    item.listing.seller.allowLocalPickup = true;
    const fields = mode === "single"
      ? { listingId: item.listingId, quantity: 2, selectedVariantOptionIds: ["oak"] } : {};
    const request = { mode, ...fields };
    const blocked = await quote([item], request, { token, seller: { shippingFlatRateCents: 795 } });
    assert.deepEqual(blocked.calls, ["private"]);
    assert.deepEqual(blocked.outcomes, [["paused"]]);
    assert.equal(blocked.code, "EDIT_ORDER");
    assert.deepEqual(blocked.rates, []);
    const pickup = await quote([item], request, { token, seller: { allowLocalPickup: true } });
    assert.deepEqual(pickup.rates.map(r => r.objectId), ["pickup"]);
    const active = await quote([item], request, separatePlan);
    const old = await quote([item], request);
    const one = line("oak", 1);
    const singleFields = mode === "single" ? { ...fields, quantity: 1 } : {};
    const single = await quote([one], { mode, ...singleFields }, { token });
    for (const [source, row, allowed] of [[old,item,false], [active,item,false], [pickup,item,true], [single,one,true]]) {
      const choice = source.rates[0];
      const path = mode === "single" ? "checkout/single" : "checkout-seller";
      const f = checkoutRouteFixture(`src/app/api/cart/${path}/route.ts`, {
        cartItems: [row], listingOverrides: row.listing, shippingToken: token,
      });
      const res = await f.post({ ...(row === one ? singleFields : fields),
        selectedRate: { ...choice, displayName: choice.label },
        reviewedAmounts: { itemsCents: 5000 * row.quantity, wrapCents: 0 } });
      assert.equal(res.status, allowed ? 200 : 400, JSON.stringify(await res.json()));
      assert.equal(f.state.createCalls, Number(allowed));
    }
  });
}

test("a nonempty unusable package quote cannot authorize the maker backup rate", async () => {
  const items = [line("oak", 1), line("maple", 1, { packagedWidthCm: 51 })];
  const seller = { shippingFlatRateCents: 795 };
  const badOffers = [
    [{ ...groundRate, amount: null }],
    [{ ...groundRate, amount: "5000.01" }],
    [{ ...groundRate, currency: "CAD" }],
    [{ ...groundRate, servicelevel: { name: "Ground" } }],
    [groundRate, { ...groundRate, object_id: "duplicate" }],
  ];
  for (const rates of badOffers) {
    for (const badWidth of [50, 51]) {
      const lookup = parcel => {
        if (parcel.width === badWidth) return { rates };
        throw new Error("timeout");
      };
      const response = await quote(items, {}, { token: separateToken, seller, lookup });
      assert.deepEqual(response.rates, [], JSON.stringify({ badWidth, rates }));
      assert.ok(response.error);
    }
    const pickup = await quote(items, {}, { token: separateToken, seller: { ...seller, allowLocalPickup: true },
      lookup: parcel => ({ rates: parcel.width === 50 ? rates : [] }) });
    assert.equal(pickup.pickupOnly, true);
    assert.deepEqual(pickup.rates.map(rate => rate.objectId), ["pickup"]);
  }
});

for (const mode of ["single", "cart"]) {
  test(mode + " identical packages reject invalid prices but retain real zero, usable siblings and backup on empty", async () => {
    const item = line("oak", 2);
    const request = mode === "cart" ? { mode } : { mode, listingId: item.listingId, quantity: 2, selectedVariantOptionIds: ["oak"] };
    const run = rates => quote([item], request, { token: separateToken, seller: { shippingFlatRateCents: 795 },
      lookup: () => ({ rates }) });
    const invalid = { ...groundRate, amount: "", object_id: "bad" };
    assert.deepEqual((await run([invalid])).rates, []);
    assert.deepEqual((await run([])).rates.map(rate => rate.amountCents), [795]);
    assert.deepEqual((await run([invalid, groundRate])).rates.map(rate => rate.amountCents), [12200]);
    assert.deepEqual((await run([{ ...groundRate, amount: "0.00" }])).rates.map(rate => rate.amountCents), [0]);
  });
}

test("an outage cannot hide incompatible prices or services on the other boxes", async () => {
  const boxes = [50, 51, 52].map(width =>
    line("oak", 1, { id: "chair" + width, packagedWidthCm: width }));
  const second = { ...groundRate, object_id: "second" };
  const seller = { shippingFlatRateCents: 795 };
  for (const missing of [() => ({ rates: [] }), () => { throw new Error("timeout"); }]) {
    for (const items of [boxes, [...boxes].reverse()]) {
      const run = (other, allowLocalPickup = false) => quote(items, {}, {
        token: separateToken, seller: { ...seller, allowLocalPickup },
        lookup: ({ width }) => width === 52 ? missing() : { rates: width === 50 ? [groundRate] : other },
      });
      for (const conflict of [
        groundRate,
        { ...second, servicelevel: { token: "ups_air", name: "Air" } },
        { ...second, amount: "4950.00" },
      ]) {
        const denied = await run([conflict]);
        assert.equal(denied.calls.length, 4);
        assert.deepEqual(denied.outcomes, [["noCommonRate"]]);
        assert.deepEqual(denied.rates, []);
        assert.ok(denied.error);
        const pickup = await run([conflict], true);
        assert.equal(pickup.pickupOnly, true);
        assert.deepEqual(pickup.rates.map(r => r.objectId), ["pickup"]);
      }
      // A compatible subset permits the maker's backup, never a partial carrier charge.
      const backup = await run([second]);
      assert.deepEqual(backup.rates.map(r => [r.objectId, r.amountCents]),
        [["quote-only:unit-v1:seller-flat", 795]]);
    }
  }
});

test("package reporting counts only the final quote choice, once across all carrier calls", async () => {
  const items = [line("oak", 1), line("maple", 1, { packagedWidthCm: 51 })];
  const noMatch = ({ width }) => ({ rates: [{ ...groundRate, object_id: "box" + width,
    servicelevel: { name: "Ground", token: "token" + width } }] });
  for (const [lookup, reason] of [[noMatch, "noCommonRate"], [() => ({ rates: [] }), "empty"],
    [() => { throw new Error("offline"); }, "error"]]) {
    for (const allowLocalPickup of [true, false]) {
      const result = await quote(items, {}, { token: separateToken, lookup, seller: { allowLocalPickup } });
      assert.equal(result.calls.length, 3);
      assert.deepEqual(result.outcomes, [[allowLocalPickup ? "pickup" : reason]]);
      assert.equal(result.code, !allowLocalPickup && reason === "noCommonRate" ? "EDIT_ORDER" : undefined);
      assert.equal(result.rates.length, Number(allowLocalPickup));
    }
  }
  const fallback = await quote(items, {}, { token: separateToken, lookup: () => ({ rates: [] }),
    seller: { shippingFlatRateCents: 795 } });
  assert.deepEqual(fallback.outcomes, [["seller"]]);
  const distinct = Array.from({ length: 7 }, (_, i) => {
    const row = line("oak", 1, { id: "chair" + i, packagedWidthCm: 50 + i });
    return { ...row, id: "line" + i };
  });
  const limited = await quote(distinct, {}, separatePlan);
  assert.deepEqual(limited.calls, ["private"]);
  assert.deepEqual(limited.outcomes, [["packageLimit"]]);
  assert.equal(limited.code, "EDIT_ORDER");
  assert.deepEqual(limited.rates, []);
});

test("a malformed box takes precedence over an excluded carrier regardless of cart order", async () => {
  const boxes = [50, 51].map(width => line("oak", 1, { id: "piece" + width, packagedWidthCm: width }));
  const lookup = ({ width }) => ({ rates: width === 50 ? [{}] : [{ ...groundRate, provider: "FedEx" }] });
  for (const items of [boxes, [...boxes].reverse()]) {
    for (const allowLocalPickup of [false, true]) {
      const seller = { preferredCarriers: ["UPS"], shippingFlatRateCents: 500, allowLocalPickup };
      const result = await quote(items, {}, { token: separateToken, seller, lookup });
      assert.deepEqual(result.rates.map(rate => rate.objectId), allowLocalPickup ? ["pickup"] : []);
      assert.deepEqual(result.outcomes, [[allowLocalPickup ? "pickup" : "invalid"]]);
    }
  }
});

const shipment = { status: "SUCCESS", object_id: "parcel", test: true };
const offer = { ...groundRate, shipment: shipment.object_id, test: true };
for (const mode of ["cart", "single"]) {
  for (const quantity of [1, 2]) {
    test(mode + " refuses an incomplete or contradictory carrier quote for " + quantity + " item(s)", async () => {
      const item = line("oak", quantity);
      const request = mode === "cart" ? { mode } : { mode, listingId: item.listingId, quantity, selectedVariantOptionIds: ["oak"] };
      const run = (reply, options = {}) => quote([item], request, {
        token: separateToken, seller: { shippingFlatRateCents: 795 },
        response: () => reply, ...options,
      });
      for (const reply of [
        { ...shipment, rates: [offer], status: "WAITING" },
        { ...shipment, rates: [], status: "QUEUED" },
        { ...shipment, rates: [], status: "ERROR" },
        { ...shipment, rates: [offer], status: undefined },
        { ...shipment, rates: [offer], object_id: null },
        { ...shipment, rates: [offer], test: false },
        { ...shipment, rates: [{ ...offer, test: false }] },
        { ...shipment, rates: [{ ...offer, shipment: "somewhere-else" }] },
        { ...shipment, rates: [offer, { ...offer, shipment: "other" }, offer] },
      ]) {
        const result = await run(reply);
        assert.deepEqual(result.rates, [], JSON.stringify(reply));
        assert.deepEqual(result.outcomes, [["invalid"]]);
      }
      for (const allowLocalPickup of [true, false]) {
        const unknown = await run(null, { invalidMode: true, seller: { allowLocalPickup, shippingFlatRateCents: 795 } });
        assert.equal(unknown.status, 200);
        assert.equal(unknown.calls.some(Array.isArray), false);
        assert.deepEqual(unknown.rates.map(r => r.objectId), allowLocalPickup ? ["pickup"] : []);
        assert.deepEqual(unknown.outcomes, [[allowLocalPickup ? "pickup" : "invalid"]]);
      }
      const contradicted = await run({ ...shipment, rates: [
        { ...offer, amount: null }, { ...offer, object_id: "foreign", shipment: "another" },
      ] });
      assert.deepEqual(contradicted.rates, []);
      const pickup = await run({ ...shipment, rates: [offer], status: "WAITING" },
        { seller: { allowLocalPickup: true, shippingFlatRateCents: 795 } });
      assert.deepEqual(pickup.rates.map(r => r.objectId), ["pickup"]);
      const sibling = await run({ ...shipment, rates: [
        { ...offer, shipment: "other", amount: "1.00", object_id: "wrong" }, offer,
      ] });
      assert.deepEqual(sibling.rates.map(r => r.amountCents), [quantity * 6100]);
      const live = { ...shipment, test: false, rates: [{ ...offer, test: false }] };
      assert.deepEqual((await run(live, { testMode: false })).rates.map(r => r.amountCents), [quantity * 6100]);
      assert.deepEqual((await run({ ...shipment, rates: [] })).rates.map(r => r.amountCents), [795]);
    });
  }
}

test("an invalid carrier response cannot become a signed fallback, even alongside a timeout", async () => {
  const box = line("oak", 1);
  const other = line("maple", 1, { packagedWidthCm: 51 });
  for (const items of [[box], [box, other], [other, box]]) {
    for (const reply of [
      () => new Response('{"private":"unfinished"'),
      () => new Response(new ReadableStream({
        pull(controller) { controller.error(new Error("private carrier data")); },
      })),
      () => new Response(null),
      () => new Response("{}", { status: 206 }),
      () => new Response("{}", { status: 422 }),
      () => new Response(new Uint8Array([34, 255, 34])),
      () => new Response("{}", { headers: { "content-length": "3500000" } }),
    ]) {
      const result = await quote(items, {}, { token: separateToken, seller: { shippingFlatRateCents: 795 },
        response: ({ width }) => {
          if (width === 51) throw new Error("timeout");
          return shippoHttp.shippoJson("https://api.goshippo.com/shipments/", { method: "POST" }, { timeoutMs: 500 }, reply);
        } });
      assert.deepEqual(result.rates, []);
      assert.deepEqual(result.outcomes, [["invalid"]]);
      assert.doesNotMatch(JSON.stringify(result), /unfinished/);
    }
  }
});

test("different package sizes cannot share one carrier shipment even if the rate IDs differ", async () => {
  const boxes = [50, 51].map(width => line("oak", 1, { id: "piece" + width, packagedWidthCm: width }));
  for (const items of [boxes, [...boxes].reverse()]) {
    const result = await quote(items, {}, { token: separateToken, seller: { shippingFlatRateCents: 795 },
      response: ({ width }) => ({ ...shipment, rates: [{ ...offer, object_id: "rate-" + width }] }),
    });
    assert.deepEqual(result.rates, []);
    assert.deepEqual(result.outcomes, [["invalid"]]);
  }
});

test("carrier service outages still allow a maker backup for one box and repeated units", async () => {
  for (const status of [408, 429, 500, 503]) {
    for (const qty of [1, 2]) {
      const result = await quote([line("oak", qty)], {}, { token: separateToken, seller: { shippingFlatRateCents: 795 },
        response: () => shippoHttp.shippoJson("https://api.goshippo.com/shipments/", { method: "POST" },
          { timeoutMs: 500 }, async () => new Response(null, { status })) });
      assert.deepEqual(result.rates.map(rate => rate.amountCents), [795]);
      assert.deepEqual(result.outcomes, [["seller"]]);
    }
  }
});
test("a city that disappears or overflows during cleanup cannot produce a signed delivery quote", async () => {
  for (const mode of ["cart", "single"]) {
    for (const toCity of ["<b></b>", "ﬃ".repeat(34)]) {
      const result = await quote([line("oak", 1)], {
        mode, toCity,
        ...(mode === "single" ? { listingId: "chair", quantity: 1, selectedVariantOptionIds: ["oak"] } : {}),
      });
      assert.equal(result.status, 400);
      assert.deepEqual(result.calls, []);
    }
  }
});
