import assert from "node:assert/strict";
import { describe, it } from "node:test";

const {
  stockNotificationAvailable,
  stockNotificationSubscribedFromResponse,
} = await import("../src/lib/stockNotificationState.ts");

function listing(overrides = {}) {
  return {
    status: "ACTIVE",
    listingType: "IN_STOCK",
    stockQuantity: 0,
    isPrivate: false,
    publicListingDetail: true,
    ...overrides,
  };
}

describe("stock notification response state", () => {
  it("offers alerts for public active-zero and sold-out in-stock listings", () => {
    assert.equal(stockNotificationAvailable(listing()), true);
    assert.equal(stockNotificationAvailable(listing({ status: "SOLD_OUT" })), true);
  });

  it("refuses alerts for ineligible listing states", () => {
    assert.equal(stockNotificationAvailable(listing({ isPrivate: true, publicListingDetail: false })), false);
    assert.equal(stockNotificationAvailable(listing({ status: "DRAFT", publicListingDetail: false })), false);
    assert.equal(stockNotificationAvailable(listing({ status: "HIDDEN", publicListingDetail: false })), false);
    assert.equal(stockNotificationAvailable(listing({ listingType: "MADE_TO_ORDER", stockQuantity: null })), false);
    assert.equal(stockNotificationAvailable(listing({ stockQuantity: 1 })), false);
    assert.equal(stockNotificationAvailable(listing({ status: "SOLD_OUT", stockQuantity: 1 })), false);
  });

  it("trusts the server subscription state when present", () => {
    assert.equal(stockNotificationSubscribedFromResponse({ subscribed: true }), true);
    assert.equal(stockNotificationSubscribedFromResponse({ subscribed: false }), false);
  });

  it("refuses to invent a subscription state from a malformed response", () => {
    assert.equal(stockNotificationSubscribedFromResponse({}), null);
    assert.equal(stockNotificationSubscribedFromResponse(null), null);
  });
});
