import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "@prisma/client";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as context from "../src/lib/dbUserContextState.ts";
import * as length from "../src/lib/textLength.ts";

import {
  buyerOrderExportPageFromRows,
  sellerOrderExportPageFromRows,
} from "../src/lib/orderParticipantExportState.ts";

function item() {
  return {
    listingId: "listing-1",
    quantity: 1,
    priceCents: 500,
    selectedVariants: [{
      groupName: "Finish",
      optionLabel: "Natural",
      priceAdjustCents: 0,
    }],
    listingSnapshot: {
      title: "Historical table",
      priceCents: 500,
      imageUrls: [],
      tags: [],
      sellerName: "Historical maker",
      unexpectedSecret: "drop-me",
    },
  };
}

function base() {
  return {
    id: "order-1",
    createdAtEpochMillis: 1_788_177_600_000,
    paidAtEpochMillis: 1_788_177_660_000,
    currency: "usd",
    itemsSubtotalCents: 500,
    shippingTitle: "Ground",
    shippingAmountCents: 100,
    taxAmountCents: 50,
    fulfillmentMethod: "SHIPPING",
    fulfillmentStatus: "SHIPPED",
    trackingCarrier: "UPS",
    trackingNumber: "track-1",
    shippedAtEpochMillis: 1_788_181_200_000,
    deliveredAtEpochMillis: null,
    sellerRefundState: "RECORDED",
    sellerRefundAmountCents: 500,
    items: [item()],
  };
}

function row(orderData) {
  return {
    order_data: orderData,
    created_at_epoch_millis: orderData.createdAtEpochMillis,
    order_id: orderData.id,
  };
}

describe("Order participant export state", () => {
  it("parses fixed buyer and seller rows and strips historical snapshot extras", () => {
    const buyerData = {
      ...base(),
      buyerEmail: "buyer@example.test",
      buyerName: "Buyer",
      shipToLine1: "1 Main",
      shipToLine2: null,
      shipToCity: "Austin",
      shipToState: "TX",
      shipToPostalCode: "78701",
      shipToCountry: "US",
      giftNote: "Enjoy",
      giftWrapping: true,
      giftWrappingPriceCents: 25,
      buyerDataPurgedAtEpochMillis: null,
    };
    const buyer = buyerOrderExportPageFromRows([row(buyerData)], 25);
    assert.equal(buyer.values[0].items[0].listingSnapshot.title, "Historical table");
    assert.equal("unexpectedSecret" in buyer.values[0].items[0].listingSnapshot, false);
    assert.deepEqual(buyer.cursor, {
      createdAtEpochMillis: buyerData.createdAtEpochMillis,
      orderId: "order-1",
    });

    const seller = sellerOrderExportPageFromRows([row(base())], 25);
    assert.equal(seller.values[0].sellerRefundState, "RECORDED");
    assert.equal(seller.values[0].sellerRefundAmountCents, 500);
  });

  it("rejects unknown keys, cursor mismatch, invalid refunds and retained purged PII", () => {
    const buyerData = {
      ...base(),
      buyerEmail: null,
      buyerName: null,
      shipToLine1: null,
      shipToLine2: null,
      shipToCity: null,
      shipToState: null,
      shipToPostalCode: null,
      shipToCountry: null,
      giftNote: null,
      giftWrapping: false,
      giftWrappingPriceCents: null,
      buyerDataPurgedAtEpochMillis: 1_788_200_000_000,
    };
    assert.throws(
      () => buyerOrderExportPageFromRows([row({ ...buyerData, stripeChargeId: "ch_secret" })], 25),
      /invalid shape/,
    );
    assert.throws(
      () => buyerOrderExportPageFromRows([{ ...row(buyerData), order_id: "other" }], 25),
      /cursor does not match/,
    );
    assert.throws(
      () => buyerOrderExportPageFromRows([row({ ...buyerData, buyerEmail: "retained@example.test" })], 25),
      /retained purged PII/,
    );
    assert.throws(
      () => sellerOrderExportPageFromRows([row({
        ...base(),
        sellerRefundState: "PROCESSING",
        sellerRefundAmountCents: 500,
      })], 25),
      /refund amount is inconsistent/,
    );
  });

  it("rejects oversized item and page payloads", () => {
    assert.throws(
      () => sellerOrderExportPageFromRows([row({ ...base(), items: Array.from({ length: 101 }, item) })], 25),
      /items are invalid/,
    );
    assert.throws(
      () => sellerOrderExportPageFromRows(Array.from({ length: 26 }, () => row(base())), 25),
      /page size is invalid/,
    );
  });

  it("keeps database-valid variant labels at Unicode code-point limits", () => {
    const label = `${"v".repeat(49)}😀`;
    const exported = sellerOrderExportPageFromRows([row({
      ...base(),
      items: [{
        ...item(),
        selectedVariants: [{
          groupName: label,
          optionLabel: label,
          priceAdjustCents: 0,
        }],
      }],
    })], 25);

    assert.equal(exported.values[0].items[0].selectedVariants?.[0].groupName, label);
    assert.equal(exported.values[0].items[0].selectedVariants?.[0].optionLabel, label);
  });
});

it("reads each 25-order export page and its shipping in one statement with matching identities", async () => {
  const library = enabled => {
    const imports = { "@prisma/client": { Prisma }, "@/lib/shipping-token": { PACKAGE_FULFILLMENT: enabled },
      "@/lib/dbUserContextState": context, "@/lib/textLength": length };
    return loadWithStubs("src/lib/orderParticipantExportAuthority.ts", {
      ...imports, "@/lib/orderParticipantExportState": { sellerOrderExportPageFromRows },
      "@/lib/orderLabelAuthority": loadWithStubs("src/lib/orderLabelAuthority.ts", imports),
    });
  };
  const rows = Array.from({ length: 26 }, (_, index) => ({
    ...row({ ...base(), id: "order-" + (99 - index) }),
    shipping: { held: true, packages: [
      { id: "box", itemId: "line", unit: 1, voided: false, replacement: false,
        tracking: "TRACK" + index, carrier: "UPS", cents: 250 },
    ] },
  }));
  const prepared = library(true);
  const queries = [];
  const exported = await prepared.exportSellerOrders("maker", { async $queryRaw(query) {
    queries.push(query);
    return queries.length === 1 ? rows.slice(0, 25) : rows.slice(25);
  } });
  assert.equal(queries.length, 2);
  assert.ok(queries.every(q => q.text.includes("grainline_order_packages") && q.text.includes("grainline_order_seller_export_page")));
  assert.deepEqual(queries[1].values, ["maker", "maker", 25, rows[24].created_at_epoch_millis, rows[24].order_id]);
  assert.equal(exported.length, 26);
  assert.deepEqual(exported[25].packages, [{ packageNumber: 1, labelVoided: false,
    replacementTracking: false, trackingNumber: "TRACK25", trackingCarrier: "UPS", postageCents: 250 }]);
  const read = data => prepared.exportSellerOrders("maker", { $queryRaw: async () => data });
  await assert.rejects(read([{ ...rows[0], order_id: "wrong" }, rows[1]]), /shipping id mismatch/);
  await assert.rejects(read([{ ...rows[0], shipping: { packages: [] } }]), /label hold/);
  assert.equal("packages" in (await read([{ ...rows[0], shipping: null }]))[0], false);
  await library(false).exportSellerOrders("maker", { async $queryRaw(query) {
    assert.doesNotMatch(query.text, /grainline_order_packages/);
    return [row(base())];
  } });
});
