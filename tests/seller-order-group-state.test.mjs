import assert from "node:assert/strict";
import test from "node:test";
import {
  sellerOrderGroupCountsFromRows,
  sellerOrderGroupPageFromRows,
} from "../src/lib/orderParticipantReadState.ts";

function row(overrides = {}) {
  return {
    order_id: "order_1",
    created_at_epoch_millis: 1_700_000_000_000,
    paid_at_epoch_millis: 1_700_000_000_000,
    currency: "usd",
    items_subtotal_cents: 1000,
    shipping_title: "Ground",
    shipping_amount_cents: 200,
    tax_amount_cents: 0,
    gift_wrapping_price_cents: null,
    seller_refund_amount_cents: null,
    fulfillment_status: "PENDING",
    seller_notes_present: false,
    buyer_name: "Bo",
    buyer_email: "bo@example.test",
    buyer_data_purged_at_epoch_millis: null,
    buyer_deleted_at_epoch_millis: null,
    item_count: 1,
    items: [{ id: "item_1", listingId: "listing_1", priceCents: 1000, quantity: 1, title: "Box", imageUrl: null, sellerName: "Oak" }],
    processing_deadline_epoch_millis: "1700086400000",
    list_group: "TO_SHIP",
    ...overrides,
  };
}

test("group rows carry the ship-by date and their tab", () => {
  const page = sellerOrderGroupPageFromRows([row()], 25, "TO_SHIP");
  assert.equal(page.rows[0].shipBy?.toISOString(), new Date(1_700_086_400_000).toISOString());
  assert.equal(page.rows[0].listGroup, "TO_SHIP");
  assert.equal(page.cursor, null);
  assert.equal(sellerOrderGroupPageFromRows([row({ processing_deadline_epoch_millis: null })], 25, "ALL").rows[0].shipBy, null);
});

test("a row from another tab or an unknown tab is rejected", () => {
  assert.throws(() => sellerOrderGroupPageFromRows([row({ list_group: "DONE" })], 25, "TO_SHIP"), /drifted/);
  assert.throws(() => sellerOrderGroupPageFromRows([row({ list_group: "ALL" })], 25, "ALL"), /group is invalid/);
});

test("tab counts must add up to the total", () => {
  assert.deepEqual(
    sellerOrderGroupCountsFromRows([{ all_count: "7", hold_count: "1", to_ship_count: "2", sent_count: "1", done_count: "3" }]),
    { ALL: 7, ON_HOLD: 1, TO_SHIP: 2, SENT: 1, DONE: 3 },
  );
  assert.throws(() => sellerOrderGroupCountsFromRows([{ all_count: 6, hold_count: 0, to_ship_count: 2, sent_count: 1, done_count: 2 }]), /inconsistent/);
  assert.throws(() => sellerOrderGroupCountsFromRows([]), /invalid/);
});
