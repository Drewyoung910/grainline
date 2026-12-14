import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  staffOrderDetailFromRows,
  staffOrderPageFromRows,
} from "../src/lib/orderStaffReadState.ts";

function detailRow() {
  return {
    order_id: "order-1",
    created_at_epoch_millis: 1_700_000_000_000,
    paid_at_epoch_millis: null,
    currency: "USD",
    charged_total_cents: 701,
    items_subtotal_cents: 500,
    shipping_title: null,
    shipping_amount_cents: 0,
    tax_amount_cents: 0,
    fulfillment_method: "PICKUP",
    fulfillment_status: "PENDING",
    tracking_carrier: null,
    tracking_number: null,
    pickup_ready_at_epoch_millis: null,
    picked_up_at_epoch_millis: null,
    shipped_at_epoch_millis: null,
    delivered_at_epoch_millis: null,
    estimated_delivery_at_epoch_millis: null,
    processing_deadline_epoch_millis: null,
    shipping_carrier: null,
    shipping_service: null,
    review_needed: false,
    review_note: null,
    gift_note: null,
    gift_wrapping: false,
    gift_wrapping_price_cents: null,
    buyer_data_purged_at_epoch_millis: null,
    buyer_id: "buyer-1",
    buyer_name: "Buyer",
    buyer_email: "buyer@example.test",
    ship_to_line_1: null,
    ship_to_line_2: null,
    ship_to_city: null,
    ship_to_state: null,
    ship_to_postal_code: null,
    ship_to_country: null,
    quoted_shipping_amount_cents: null,
    quoted_to_city: null,
    quoted_to_state: null,
    quoted_to_postal_code: null,
    quoted_to_country: null,
    quoted_use_calculated_shipping: null,
    seller_profile_id: "seller-1",
    seller_display_name: "Maker",
    seller_user_id: "seller-user-1",
    seller_user_name: "Seller",
    seller_user_email: "seller@example.test",
    seller_refund_state: "NONE",
    seller_refund_id: null,
    seller_refund_amount_cents: null,
    refund_claim_state: null,
    label_status: null,
    label_clawback_status: null,
    items: [{
      id: "item-1",
      listingId: "listing-1",
      priceCents: 500,
      quantity: 1,
      currentListingType: "IN_STOCK",
      listingActive: true,
      listingSnapshot: null,
      selectedVariants: null,
    }],
  };
}

describe("Order staff read state", () => {
  it("maps bounded queue and detail rows", () => {
    const page = staffOrderPageFromRows([{
      total_count: 1,
      safe_page: 1,
      orders: [{
        id: "order-1",
        createdAtEpochMillis: 1_700_000_000_000,
        currency: "USD",
        chargedTotalCents: 701,
        itemsSubtotalCents: 500,
        shippingAmountCents: 0,
        taxAmountCents: 0,
        giftWrappingPriceCents: null,
        quotedShippingAmountCents: null,
        fulfillmentStatus: "PENDING",
        reviewNeeded: true,
        reviewNote: "Needs support",
        buyerLabel: "Buyer",
        buyerEmail: "buyer@example.test",
        sellerProfileId: "seller-1",
        sellerLabel: "Maker",
        itemCount: 1,
        items: [{ title: "Table", quantity: 1 }],
      }],
    }]);
    assert.equal(page?.orders[0].currency, "usd");
    assert.equal(page?.orders[0].chargedTotalCents, 701);

    const detail = staffOrderDetailFromRows([detailRow()]);
    assert.equal(detail?.items[0].snapshot.title, "Purchased item");
    assert.equal(detail?.chargedTotalCents, 701);
    assert.equal(detail?.sellerUserId, "seller-user-1");
    assert.equal(detail?.items[0].currentListingType, "IN_STOCK");
  });

  it("shows a bounded staff reason even with a full note and ignores unknown codes", () => {
    const row = { ...detailRow(), review_needed: true, review_note: "🪵".repeat(10000) };
    const read = review_reason => staffOrderDetailFromRows([{ ...row, review_reason }]);
    assert.match(read("notice").reviewReason, /refund update/);
    assert.match(read("label").reviewReason, /label cost/);
    assert.match(read("postage").reviewReason, /carrier credit.*maker’s payout.*does not repay/);
    assert.match(read("claim").reviewReason, /Case/);
    assert.equal(read("claim").refundDecisionHeld, false);
    for (const hold of ["conflict", "dispute", "inspection", "unknown", null, undefined]) {
      assert.equal(read(hold).refundDecisionHeld, true);
    }
    assert.match(read("recovered").reviewReason, /seller transfers/);
    assert.match(read("inspection").reviewReason, /not finished/);
    assert.match(read("conflict").reviewReason, /Do not retry or release/);
    assert.match(read("dispute").reviewReason, /dispute/);
    assert.match(read("refund").reviewReason, /partial refunds/);
    assert.equal(read("unknown").reviewReason, null);
    assert.equal(read("toString").reviewReason, null);
    assert.equal(read("notice").reviewNote, row.review_note);
    assert.equal(read("notice").reviewVersion, null);
  });

  it("fails closed on duplicate rows and inconsistent refund identity", () => {
    assert.throws(
      () => staffOrderDetailFromRows([detailRow(), detailRow()]),
      /row count/i,
    );
    assert.throws(
      () => staffOrderDetailFromRows([{
        ...detailRow(),
        seller_refund_state: "RECORDED",
      }]),
      /refund identity is inconsistent/i,
    );
  });

  it("rejects PII after the purge boundary", () => {
    assert.throws(
      () => staffOrderDetailFromRows([{
        ...detailRow(),
        buyer_data_purged_at_epoch_millis: 1_700_000_100_000,
      }]),
      /purged buyer data is inconsistent/i,
    );
  });

  it("keeps database-valid variant labels at Unicode code-point limits", () => {
    const label = `${"v".repeat(49)}😀`;
    const detail = staffOrderDetailFromRows([{
      ...detailRow(),
      items: [{
        ...detailRow().items[0],
        selectedVariants: [{
          groupName: label,
          optionLabel: label,
          priceAdjustCents: 0,
        }],
      }],
    }]);

    assert.equal(detail?.items[0].selectedVariants?.[0].groupName, label);
    assert.equal(detail?.items[0].selectedVariants?.[0].optionLabel, label);
  });
});
