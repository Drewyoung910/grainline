import * as publicPaths from "../src/lib/publicPaths.ts";
import assert from "node:assert/strict";
import { receiptPage } from "./helpers/checkout-receipt-page.mjs";
import { describe, it } from "node:test";

import { orderCheckoutReceiptsFromRows, presentCheckoutReceipt } from "../src/lib/orderCheckoutReceiptState.ts";

function row(overrides = {}) {
  return {
    order_id: "order-2",
    payment_index: 0n,
    review_needed: false,
    seller_refund_state: "NONE",
    seller_refund_amount_cents: null,
    created_at_epoch_millis: 1_700_000_000_000,
    paid_at_epoch_millis: 1_700_000_001_000,
    currency: "USD",
    items_subtotal_cents: 500,
    shipping_title: "Ground",
    shipping_amount_cents: 100,
    tax_amount_cents: 50,
    gift_wrapping_price_cents: 25,
    buyer_label: "Checkout Buyer",
    items: [{
      id: "item-1",
      listingId: "listing-1",
      priceCents: 500,
      quantity: 1,
      listingLinkAvailable: true,
      listingSnapshot: {
        title: "Snapshot title",
        description: "Checkout-time description",
        priceCents: 500,
        imageUrls: [],
        category: "FURNITURE",
        tags: ["oak"],
        sellerName: "Snapshot maker",
        capturedAt: "2026-08-31T10:00:00.000Z",
        listingType: "IN_STOCK",
        processingTimeMinDays: null,
        processingTimeMaxDays: null,
        shipsWithinDays: 2,
      },
      selectedVariants: null,
    }],
    ...overrides,
  };
}

describe("Order checkout receipt state", () => {
  it("maps a bounded historical receipt projection", () => {
    const receipts = orderCheckoutReceiptsFromRows([row()]);
    assert.equal(receipts[0].currency, "usd");
    assert.equal(receipts[0].buyerLabel, "Checkout Buyer");
    assert.equal(receipts[0].items[0].snapshot.title, "Snapshot title");
    assert.equal(receipts[0].items[0].listingLinkAvailable, true);
    assert.equal(receipts[0].paidAt instanceof Date, true);
  });

  it("fails closed on empty items and subtotal drift", () => {
    assert.throws(
      () => orderCheckoutReceiptsFromRows([row({ items: [] })]),
      /items are invalid/i,
    );
    assert.throws(
      () => orderCheckoutReceiptsFromRows([row({ items_subtotal_cents: 499 })]),
      /subtotal is inconsistent/i,
    );
  });

  it("fails closed on duplicate or unstable receipt order", () => {
    assert.throws(
      () => orderCheckoutReceiptsFromRows([row(), row()]),
      /duplicated/i,
    );
    assert.throws(
      () => orderCheckoutReceiptsFromRows([
        row({ order_id: "order-1", created_at_epoch_millis: 1_700_000_000_000 }),
        row({ order_id: "order-3", created_at_epoch_millis: 1_700_000_001_000 }),
      ]),
      /ordering is invalid/i,
    );
  });

  it("fails closed on missing payment time and malformed buyer labels", () => {
    assert.throws(
      () => orderCheckoutReceiptsFromRows([row({ paid_at_epoch_millis: null })]),
      /paid time is invalid/i,
    );
    assert.throws(
      () => orderCheckoutReceiptsFromRows([row({ buyer_label: "" })]),
      /buyer label is invalid/i,
    );
  });
});

describe("Buyer checkout payment messages", () => {
  const notice = (fields, refund) => presentCheckoutReceipt(orderCheckoutReceiptsFromRows([row(fields)])[0], refund).notice;
  const success = { amountCents: 675, currency: "usd", status: "succeeded" };

  it("rejects checkout secrets and malformed IDs before the SQL query", async () => {
    let reads = 0;
    const reader = receiptPage({ $queryRaw: async () => { reads++; return []; } });
    for (const id of ["cs_test_a_secret_private", "cs_bad id", "cs_bad\0value"]) {
      await assert.rejects(reader.read("buyer-a", [id]), /session ids are invalid/);
    }
    assert.equal(reads, 0);
  });

  it("distinguishes review, unsettled claims and provider outcomes", () => {
    assert.equal(notice({}), null);
    assert.equal(notice({ review_needed: true }), "Order under review");
    assert.equal(notice({ seller_refund_state: "PROCESSING" }, success), "Refund processing");
    assert.equal(notice({ seller_refund_state: "AMBIGUOUS" }), "Refund needs review");
    assert.equal(notice({ seller_refund_state: "RECORDED", seller_refund_amount_cents: 675 }), "Refund recorded");
    for (const amount of [null, 0, 676]) {
      assert.equal(notice({ seller_refund_state: "RECORDED", seller_refund_amount_cents: amount }), "Refund needs review");
    }
    assert.equal(notice({}, { ...success, status: "pending" }), "Refund processing");
    for (const status of ["refunded", null, "unknown"]) {
      assert.equal(notice({}, { ...success, status }), "Refund status unconfirmed");
    }
    assert.equal(notice({ review_needed: true }, success), "Refund recorded");
    assert.equal(notice({}, { ...success, amountCents: 674 }), "Refund recorded");
    for (const changes of [{ currency: "cad" }, { amountCents: 0 }, { amountCents: 676 },
      { amountCents: null }, { status: "needs_review" }]) {
      assert.equal(notice({}, { ...success, ...changes }), "Refund needs review");
    }
    assert.equal(notice({ seller_refund_state: "RECORDED", seller_refund_amount_cents: 25 }, success), "Refund needs review");
    for (const bad of [{ review_needed: null }, { seller_refund_state: "other" }, { seller_refund_amount_cents: 500 }]) {
      assert.throws(() => notice(bad));
    }
  });

  it("keeps the purchase title on the receipt and out of the listing URL", async () => {
    for (const available of [true, false]) {
      const order = row();
      const item = order.items[0];
      item.listingLinkAvailable = available;
      item.listingSnapshot.title = "Original custom desk for Pat";
      const reader = receiptPage({ $queryRaw: async sql =>
        sql.text.includes("grainline_order_buyer_receipts_by_sessions") ? [order] : [] });
      const html = await reader.render("buyer-a", ["cs_first"], 675);
      assert.ok(html.includes(item.listingSnapshot.title));
      const links = [...html.matchAll(/<a\b[^>]*href="(\/listing\/[^"]+)"[^>]*>/g)];
      assert.equal(links.length, available ? 1 : 0);
      if (available) {
        assert.equal(links[0][1], publicPaths.publicListingPath(item.listingId));
        assert.match(links[0][0], /referrerpolicy="no-referrer"/i);
      }
    }
  });

  it("describes the quoted option without treating a pickup or a carrier name as fulfillment evidence", async () => {
    for (const title of ["Local Pickup (Free)", "Parcel Pickup Point", "Ground", null]) {
      const reader = receiptPage({ $queryRaw: async sql =>
        sql.text.includes("grainline_order_buyer_receipts_by_sessions")
          ? [row({ shipping_title: title, shipping_amount_cents: 0 })] : [] });
      const html = await reader.render("buyer-a", ["cs_first"], 575);
      assert.ok(html.includes(title ? "Delivery option · " + title : "Delivery option"));
      assert.doesNotMatch(html, /Shipping \(|Ready for pickup/);
      assert.match(html, /cents-575/);
    }
  });

  it("a partial payment link checks only its original shop even after its cart lock is gone", async () => {
    const queries = [];
    const retrieved = [];
    const reader = receiptPage({ $queryRaw: async sql => {
      queries.push(sql.values);
      return sql.text.includes("grainline_order_buyer_receipts_by_sessions") ? [row()] : [];
    } });
    const options = { directShops: 2, partial: true, retrieved };
    const pending = await reader.render("buyer-a", ["cs_first"], 675, { ...options, primaryPending: true });
    assert.deepEqual(queries, []);
    assert.match(pending, /Waiting for payment confirmation/);
    assert.doesNotMatch(pending, /Total charged|has been paid/);
    const paid = await reader.render("buyer-a", ["cs_first"], 675, options);
    assert.deepEqual(retrieved, ["cs_first", "cs_first"]);
    assert.deepEqual(queries, [["cs_first", "buyer-a", "buyer-a"], ["buyer-a", "order-2"]]);
    assert.match(paid, /partial receipt/);
    assert.match(paid, /cents-675/);
    assert.match(paid, /href="\/account\/orders"/);
    assert.doesNotMatch(paid, /href="\/cart"/);
  });

  it("checks buyer ownership before reading an order from a partial payment link", async () => {
    let reads = 0;
    const reader = receiptPage({ $queryRaw: async () => { reads++; return []; } }, async id => ({
      id, mode: "payment", livemode: false, status: "complete", payment_status: "paid",
      metadata: { buyerId: "buyer-a" },
    }));
    await assert.rejects(reader.render("buyer-b", ["cs_first"], 675, { partial: true }), /Unexpected redirect/);
    assert.equal(reads, 0);
  });

  it("checks paid quantities per maker even when the totals and combined unit count agree", async () => {
    const first = row({ payment_index: 1n });
    const second = row({ order_id: "order-1", payment_index: 0n, created_at_epoch_millis: 1_699_999_999_000,
      items: [{ ...first.items[0], priceCents: 250, quantity: 2 }] });
    // Receipt rows are newest first, independent of the payment order.
    for (const swapped of [false, true]) {
      const reader = receiptPage({ $queryRaw: async sql =>
        sql.text.includes("grainline_order_buyer_receipts_by_sessions") ? [first, second] : [] },
      async id => ({
        id, mode: "payment", livemode: false, status: "complete", payment_status: "paid",
        ui_mode: "embedded", created: 1700000000, currency: "usd", amount_total: 675,
        metadata: { buyerId: "buyer-a", cartId: "cart", checkoutGroupId: "group", sellerId: "shop_" + id,
          checkoutReservationId: "hold_" + id, multiSellerCheckout: "true", cartSellerCount: "2",
          cartUnitCount: (id === "cs_first") !== swapped ? "2" : "1" },
      }));
      const html = await reader.render("buyer-a", ["cs_first", "cs_second"], 675);
      if (!swapped) {
        assert.match(html, /cents-1350/);
        assert.match(html, /Gift wrapping/);
      } else {
        assert.match(html, /matches your payment/);
        assert.match(html, /don’t pay again/);
        assert.doesNotMatch(html, /cents-|Snapshot title|Checkout Buyer|href="\/cart"/);
      }
    }
  });

  it("checks Buy Now units without counting wrap or requiring a count on older payments", async () => {
    for (const quantity of [undefined, "1", "2", "01", "0", "1.0"]) {
      const reader = receiptPage({ $queryRaw: async sql =>
        sql.text.includes("grainline_order_buyer_receipts_by_sessions") ? [row()] : [] },
      async id => ({
        id, mode: "payment", livemode: false, status: "complete", payment_status: "paid",
        ui_mode: "embedded", currency: "usd", amount_total: 675,
        metadata: { buyerId: "buyer-a", listingId: "listing-1", quantity },
      }));
      const html = await reader.render("buyer-a", ["cs_first"], 675);
      if (quantity === undefined || quantity === "1") assert.match(html, /cents-675/);
      else {
        assert.match(html, /matches your payment/);
        assert.doesNotMatch(html, /cents-|Snapshot title|Checkout Buyer/);
      }
    }
  });

  it("renders separate maker receipts and matches refunds by order ID in a single batch", async () => {
    const queries = [];
    const reader = receiptPage({ $queryRaw: async sql => {
      queries.push(sql);
      if (sql.text.includes("grainline_order_buyer_receipts_by_sessions")) {
        return [row(), row({ order_id: "order-1", payment_index: 1n, created_at_epoch_millis: 1_699_999_999_000,
          seller_refund_state: "RECORDED", seller_refund_amount_cents: 675 })];
      }
      return [{ order_id: "order-1", amount_cents: 675, currency: "usd", status: "succeeded",
        evidence_state: "FULL", observed_saved_cents: 675, created_at_epoch_millis: 1_700_000_002_000 }];
    } });
    const html = await reader.render("buyer-a", ["cs_first", "cs_second"], 675);
    assert.deepEqual(queries.map(q => q.values), [
      ["cs_first", "cs_second", "buyer-a", "buyer-a"],
      ["buyer-a", "order-2", "order-1"],
    ]);
    assert.match(queries[1].text, /grainline_order_payment_buyer_refund_outcomes_v2\(/);
    assert.match(html, /Original charges[\s\S]*cents-1350/);
    assert.match(html, /order-2[\s\S]*order-1[\s\S]*Refund recorded/);
    assert.equal(html.match(/Refund recorded/g)?.length, 1);
    assert.doesNotMatch(html, /Thanks for buying|href="\/cart"|has been paid/);
  });

  it("uses the refund comparison on older orders and mixed receipts without guessing a pending amount", async () => {
    for (const [state, saved, selected, expected] of [
      ["REVIEW", 675, null, "Refund needs review"],
      ["REVIEW", 675, 250, "Refund needs review"],
      ["PENDING", 675, 425, "Refund processing"],
      ["PARTIAL", 250, 250, "Refund recorded"],
      ["FULL", 675, 425, "Refund recorded"],
    ]) {
      const reader = receiptPage({ $queryRaw: async sql => {
        if (sql.text.includes("grainline_order_buyer_receipts_by_sessions")) {
          return [row({ seller_refund_state: "RECORDED", seller_refund_amount_cents: saved })];
        }
        assert.match(sql.text, /grainline_order_payment_buyer_refund_outcomes_v2\(/);
        assert.deepEqual(sql.values, ["buyer-a", "order-2"]);
        return [{
          order_id: "order-2", amount_cents: selected, currency: "usd",
          status: selected === null ? null : "succeeded",
          created_at_epoch_millis: selected === null ? null : 1_700_000_002_000,
          evidence_state: state, observed_saved_cents: saved,
        }];
      } });
      const html = await reader.render("buyer-a", ["cs_first"], 675);
      assert.ok(html.includes(expected), state);
      assert.match(html, /Original charge[\s\S]*cents-675/);
      assert.doesNotMatch(html, /cents-(250|425)|Fully refunded|href="\/cart"/);
      if (state === "PENDING" || state === "REVIEW") assert.doesNotMatch(html, /Refund recorded/);
    }
  });

  it("rejects invalid positions before any payment lookup", async () => {
    for (const positions of [[null], [-1], [1.1], [2], [0, 0]]) {
      const reader = receiptPage({ $queryRaw: async query => {
        assert.match(query.text, /grainline_order_buyer_receipts_by_sessions/);
        return positions.map((payment_index, i) => row({ payment_index, order_id: "order-" + (2 - i) }));
      } });
      await assert.rejects(reader.read("buyer-a", ["cs_first", "cs_second"]), /payment index|receipt position/);
    }
  });

  it("never turns missing payment data into an ordinary sale or reveals sensitive errors", async () => {
    for (const unavailable of [null, false]) {
      const reader = receiptPage({ $queryRaw: async sql => {
        if (sql.text.includes("grainline_order_buyer_receipts_by_sessions")) {
          return [row({ review_needed: unavailable })];
        }
        throw new Error("private lookup failed");
      } });
      const html = await reader.render("buyer-a", ["cs_one"], 675);
      assert.match(html, /couldn’t load your receipts/);
      assert.doesNotMatch(html, /cents-|Thanks for buying|href="\/cart"|private lookup|Checkout Buyer/);
    }
  });
});
