import assert from "node:assert/strict";
import test from "node:test";
import { sellerDeliveryReady } from "../src/lib/sellerDeliveryReadiness.ts";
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

test("shop setup handles legacy origins and invalid flat rates like checkout", () => {
  assert.equal(sellerDeliveryReady({ ...none, ...fullAddress, shipFromCountry: null }), true);
  for (const key of Object.keys(fullAddress)) {
    assert.equal(sellerDeliveryReady({ ...none, ...fullAddress, [key]: " \t " }), false, key);
  }
  for (const price of [-1, 2.5, 500001, 500000]) {
    assert.equal(sellerDeliveryReady({ ...none, shippingFlatRateCents: price }), price === 500000);
  }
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

test("a setup banner or an unknown payment state never suggests publishing", () => {
  const draft = { ordersToShip: 0, ordersToShipCapped: false, orderNames: [], unreadMessages: 0,
    underReview: 0, rejected: 0, lowStock: [], liveListingCount: 0, unpublishedCount: 1 };
  for (const chargesEnabled of [null, undefined, false, true]) {
    const rows = workshopAttentionRows({ ...draft, chargesEnabled });
    assert.equal(rows.some(row => row.key === "nothing-live"), chargesEnabled === true);
    assert.equal(rows.some(row => row.key === "payouts"), chargesEnabled === false);
  }
});
