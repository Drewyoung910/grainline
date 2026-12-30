import assert from "node:assert/strict";
import test from "node:test";
import * as context from "../src/lib/dbUserContextState.ts";
import * as state from "../src/lib/orderParticipantReadState.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const authority = loadWithStubs("src/lib/orderParticipantReadAuthority.ts", {
  "@prisma/client": { Prisma: { sql: (strings, ...values) => ({ text: strings.join("?"), values }) } },
  "@/lib/db": { prisma: {} },
  "@/lib/dbUserContextState": context,
  "@/lib/orderParticipantReadState": state,
});

const cursor = { orderId: "boundary", createdAtEpochMillis: 1788199200000 };
const seller = { actorUserId: "maker-1", limit: 1, cursor };
const row = {
  order_id: "order-1", created_at_epoch_millis: 1788199100000, paid_at_epoch_millis: 1788199160000,
  currency: "USD", items_subtotal_cents: 500, shipping_title: "Ground", shipping_amount_cents: 100,
  tax_amount_cents: 50, gift_wrapping_price_cents: null, seller_refund_amount_cents: null,
  fulfillment_status: "PENDING", item_count: 1,
  items: [{ id: "i1", listingId: "l1", title: "Cup", priceCents: 500, quantity: 1, imageUrl: null, sellerName: "Maker" }],
};
const summary = {
  ...row, seller_notes_present: true, buyer_name: "Buyer", buyer_data_purged_at_epoch_millis: null,
  buyer_deleted_at_epoch_millis: null,
};

function clientFor(result) {
  const calls = [];
  return {
    calls,
    async $queryRaw({ text, values }) {
      calls.push([text.match(/FROM public\.grainline_order_(\w+)\(/u)?.[1], values]);
      return [result];
    },
  };
}

for (const direction of ["older", "newer"]) {
  const newer = direction === "newer";
  const suffix = newer ? "summary_after_page" : "summary_page";
  const boundary = [cursor.createdAtEpochMillis, cursor.orderId];
  const time = cursor.createdAtEpochMillis + (newer ? 100000 : -100000);

  for (const grouped of [false, true]) {
    test("seller " + (grouped ? "group " : "summary ") + direction + " keeps the cursor without buyer email", async () => {
      const input = { ...seller, direction };
      const record = { ...summary, created_at_epoch_millis: time, paid_at_epoch_millis: time + 60000 };
      if (grouped) Object.assign(record, { list_group: "TO_SHIP", processing_deadline_epoch_millis: time + 86400000 });
      const expected = grouped
        ? ["seller_group_page_v3", [seller.actorUserId, "TO_SHIP", 1, ...boundary, newer]]
        : ["seller_" + suffix + "_v2", [seller.actorUserId, 1, ...boundary]];
      for (const result of [record, { ...record, buyer_email: "unused@example.test" }]) {
        const client = clientFor(result);
        const page = grouped
          ? await authority.readSellerOrderGroupPage({ ...input, group: "TO_SHIP" }, client)
          : await authority.readSellerOrderSummaryPage(input, client);
        assert.deepEqual(client.calls, [expected]);
        assert.deepEqual(page.cursor, { orderId: row.order_id, createdAtEpochMillis: time });
        assert.equal(page.rows[0].buyerName, "Buyer");
        assert.equal(page.rows[0].sellerNotesPresent, true);
        assert.equal(page.rows[0].items[0].title, "Cup");
        if (grouped) assert.equal(page.rows[0].shipBy.getTime(), record.processing_deadline_epoch_millis);
        assert.equal("buyerEmail" in page.rows[0], false);
        assert.doesNotMatch(JSON.stringify(page), /buyer_email|unused@example\.test/u);
      }
    });
  }

  test("buyer " + direction + " keeps the original reader and tracking fields", async () => {
    const client = clientFor({ ...row, created_at_epoch_millis: time, paid_at_epoch_millis: time + 60000,
      label_carrier: "UPS", label_tracking_number: "TRACK-1" });
    const page = await authority.readBuyerOrderSummaryPage({ actorUserId: "buyer-1", limit: 1, cursor, direction }, client);
    assert.deepEqual(client.calls, [["buyer_" + suffix, ["buyer-1", 1, ...boundary]]]);
    assert.equal(page.rows[0].labelTrackingNumber, "TRACK-1");
    assert.equal(page.rows[0].labelCarrier, "UPS");
  });
}

test("missing seller projection fails without falling back to a legacy reader", async () => {
  const failure = new Error("projection unavailable");
  let calls = 0;
  const client = { async $queryRaw() { calls++; throw failure; } };
  await assert.rejects(authority.readSellerOrderSummaryPage(seller, client), error => error === failure);
  assert.equal(calls, 1);
});

test("the seller hold tab pairs v2 counts with the private v3 grouped page", async () => {
  const counts = await authority.readSellerOrderGroupCounts(seller.actorUserId, {
    async $queryRaw([query], actor) {
      assert.match(query, /FROM public\.grainline_order_seller_group_counts_v2\($/u);
      assert.equal(actor, seller.actorUserId);
      return [{ all_count: 1, to_ship_count: 0, hold_count: 1, sent_count: 0, done_count: 0 }];
    },
  });
  assert.equal(counts.ON_HOLD, 1);
  const client = clientFor({ ...summary, list_group: "ON_HOLD", processing_deadline_epoch_millis: null });
  const page = await authority.readSellerOrderGroupPage({
    actorUserId: seller.actorUserId, group: "ON_HOLD", limit: 25,
  }, client);
  assert.deepEqual(client.calls, [["seller_group_page_v3", [seller.actorUserId, "ON_HOLD", 25, null, null, false]]]);
  assert.equal(page.rows[0].listGroup, "ON_HOLD");
  assert.equal("buyerEmail" in page.rows[0], false);
});
