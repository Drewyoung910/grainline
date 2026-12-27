import assert from "node:assert/strict";
import test from "node:test";
import { sellerDeliveryReady, reviewListingPackages } from "../src/lib/sellerDeliveryReadiness.ts";
import { workshopAttentionRows, workshopShopStatus } from "../src/lib/workshopQueue.ts";

const none = {
  shippingFlatRateCents: null,
  allowLocalPickup: false,
  shipFromLine1: null,
  shipFromCity: null,
  shipFromState: null,
  shipFromPostal: null,
  shipFromCountry: null,
  defaultPkgWeightGrams: null,
  defaultPkgLengthCm: null,
  defaultPkgWidthCm: null,
  defaultPkgHeightCm: null,
};
const fullAddress = {
  shipFromLine1: "1 Mill St", shipFromCity: "Austin", shipFromState: "TX",
  shipFromPostal: "78701", shipFromCountry: "US",
};
const fullPackage = { defaultPkgWeightGrams: 900, defaultPkgLengthCm: 30, defaultPkgWidthCm: 20, defaultPkgHeightCm: 10 };

test("a new shop with nothing set has no delivery option", () => {
  assert.equal(sellerDeliveryReady(none), false);
});

test("a flat rate (including free) or local pickup is enough on its own", () => {
  assert.equal(sellerDeliveryReady({ ...none, shippingFlatRateCents: 0 }), true);
  assert.equal(sellerDeliveryReady({ ...none, shippingFlatRateCents: 1200 }), true);
  assert.equal(sellerDeliveryReady({ ...none, allowLocalPickup: true }), true);
});

test("calculated rates need a full ship-from address; the package can come from each listing", () => {
  // Checkout quotes use a listing's own packaged size when the shop has no
  // default, so the default package alone doesn't decide readiness.
  assert.equal(sellerDeliveryReady({ ...none, ...fullAddress }), true);
  assert.equal(sellerDeliveryReady({ ...none, ...fullPackage }), false);
  assert.equal(sellerDeliveryReady({ ...none, ...fullAddress, ...fullPackage, shipFromPostal: null }), false);
  assert.equal(sellerDeliveryReady({ ...none, ...fullAddress, ...fullPackage }), true);
});

test("the Workshop flags a missing delivery option but not an unknown one", () => {
  const base = {
    ordersToShip: 0, ordersToShipCapped: false, orderNames: [], unreadMessages: 0,
    underReview: 0, underReviewTitle: null, rejected: 0, lowStock: [],
    chargesEnabled: true, liveListingCount: 2,
  };
  assert.ok(workshopAttentionRows({ ...base, deliveryReady: false }).some((row) => row.key === "delivery"));
  assert.ok(!workshopAttentionRows({ ...base, deliveryReady: null }).some((row) => row.key === "delivery"));
  const status = { vacationMode: false, chargesEnabled: true, acceptingNewOrders: true, liveListingCount: 2 };
  assert.deepEqual(workshopShopStatus({ ...status, deliveryReady: false }), { label: "No delivery option", open: false });
  // A failed read is neither open nor closed.
  assert.deepEqual(workshopShopStatus({ ...status, deliveryReady: null }), { label: "Status unavailable", open: false, unknown: true });
});

test("setup uses the same origin and rate limits as checkout", () => {
  for (const shippingFlatRateCents of [-1, 1.5, 500001, NaN]) {
    assert.equal(sellerDeliveryReady({ ...none, shippingFlatRateCents }), false);
  }
  assert.equal(sellerDeliveryReady({ ...none, shippingFlatRateCents: 500000 }), true);
  for (const key of Object.keys(fullAddress)) {
    assert.equal(sellerDeliveryReady({ ...none, ...fullAddress, [key]: "  " }), false);
  }
  assert.equal(sellerDeliveryReady({ ...none, ...fullAddress, shipFromCountry: null }), true);
});

test("package review follows the same legacy and fallback rules as checkout", () => {
  assert.equal(reviewListingPackages(null), false);
  assert.equal(reviewListingPackages({ ...none, allowLocalPickup: true }), false);
  assert.equal(reviewListingPackages({ ...none, ...fullAddress, useCalculatedShipping: false }), true);
  assert.equal(reviewListingPackages({ ...none, ...fullAddress, shippingFlatRateCents: 0 }), false);
  assert.equal(reviewListingPackages({ ...none, shippingFlatRateCents: 0, useCalculatedShipping: true }), true);
});
