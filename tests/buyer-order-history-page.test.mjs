import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as history from "../src/lib/orderHistoryCursor.ts";

test("a buyer can still open an old order without a phantom Next after new purchases", async () => {
  const all = Array.from({ length: 41 }, (_, i) => ({
    id: "purchase_" + i, createdAt: new Date(Date.UTC(2026, 11, 1) - i * 1000),
    items: [], itemCount: 0, itemsSubtotalCents: 1000, currency: "usd", fulfillmentStatus: "PENDING",
  }));
  let rows = all.slice(20);
  const { default: Page } = loadWithStubs("src/app/account/orders/page.tsx", {
    "next/link": { __esModule: true, default: ({ href, children }) => React.createElement("a", { href }, children) },
    "next/navigation": { redirect: path => { throw new Error("redirect:" + path); } },
    "@/lib/pageAuth": { ensureUserForPage: async () => ({ id: "buyer" }) },
    "@/lib/orderHistoryCursor": history,
    "@/lib/orderPaymentPresentation": await import("../src/lib/orderPaymentPresentation.ts"),
    "@/lib/orderTotals": await import("../src/lib/orderTotals.ts"),
    "@/lib/orderPaymentEventReadAuthority": { buyerRefundOutcomes: async () => new Map() },
    "@/lib/orderParticipantReadAuthority": {
      countBuyerOrders: async () => rows.length,
      readBuyerOrderSummaryPage: async ({ actorUserId, cursor, direction, limit }) => {
        assert.equal(actorUserId, "buyer");
        assert.equal(limit, cursor && direction === "older" ? 21 : 20);
        if (direction === "newer") {
          return { rows: rows.filter(row => row.createdAt > cursor.createdAtEpochMillis).slice(-limit) };
        }
        return { rows: rows.filter(row => !cursor || row.createdAt < cursor.createdAtEpochMillis).slice(0, limit) };
      },
    },
  });
  const render = async cursor => renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ cursor }) }));
  const next = html => html.match(/href="\/account\/orders\?cursor=([^"]+)">Next/)?.[1];
  const bookmark = next(await render());
  assert.ok(bookmark);
  assert.match(await render(bookmark), /Page 2 of 2/);

  rows = all;
  const stale = await render(bookmark);
  assert.match(stale, /href="\/dashboard\/orders\/purchase_40"/);
  assert.doesNotMatch(stale, /Page 2 of 3|>Next|Previous/);
  assert.match(stale, /href="\/account\/orders">View the latest orders/);

  // Before one more purchase, page two was exactly full. Its old boundary
  // still returns 20 rows, but there is no older purchase after the last.
  rows = all.slice(1);
  const fullBookmark = next(await render());
  assert.match(await render(fullBookmark), /Page 2 of 2/);
  rows = all;
  const full = await render(fullBookmark);
  assert.match(full, /href="\/dashboard\/orders\/purchase_40"/);
  assert.match(full, /href="\/account\/orders">View the latest orders/);
  assert.doesNotMatch(full, /Page 2 of 3|>Next|Previous/);

  rows = Array.from({ length: 61 }, (_, i) => ({
    ...all[0], id: "line_" + i, createdAt: new Date(Date.UTC(2026, 11, 1) - i * 1000),
  }));
  const deep = history.buildOrderHistoryCursor({
    page: 3, direction: "older", boundary: history.orderListCursorFromRow(rows[40]),
  });
  const shifted = await render(deep);
  const back = shifted.match(/href="\/account\/orders\?cursor=([^"]+)">← Previous/);
  assert.ok(back);
  assert.match(await render(back[1]), /href="\/dashboard\/orders\/line_40"/);
  assert.doesNotMatch(shifted, />Next|Page 3 of 4/);
  assert.match(shifted, /View the latest orders/);

  rows = all;
  const current = await render(next(await render()));
  assert.doesNotMatch(current, /purchase_40/);
  assert.equal(history.parseOrderHistoryCursor(next(current)).boundary.orderId, "purchase_39");
  assert.match(current, /Page 2 of 3/);
  assert.doesNotMatch(current, /View the latest orders/);
  const last = await render(next(current));
  assert.match(last, /Page 3 of 3/);
  assert.match(last, /href="\/dashboard\/orders\/purchase_40"/);
  assert.equal(next(last), undefined);
  const previous = last.match(/href="\/account\/orders\?cursor=([^"]+)">← Previous/);
  assert.ok(previous);
  assert.equal(await render(previous[1]), current);

  // A new purchase can shift the final page without increasing the page count.
  rows = [{ ...all[0], id: "new", createdAt: new Date(all[0].createdAt.getTime() + 1000) }, ...all];
  const oldLast = await render(next(current));
  assert.match(oldLast, /href="\/dashboard\/orders\/purchase_40"/);
  assert.match(oldLast, /href="\/account\/orders">View the latest orders/);
  assert.doesNotMatch(oldLast, /Page 3 of 3|>Next/);
  assert.equal(oldLast.match(/href="\/account\/orders\?cursor=([^"]+)">← Previous/)?.[1], previous[1]);
  assert.equal(await render(previous[1]), current);
  const freshSecond = await render(next(await render()));
  const freshLast = await render(next(freshSecond));
  assert.match(freshLast, /Page 3 of 3/);
  assert.match(freshLast, /href="\/dashboard\/orders\/purchase_39"/);
  assert.match(freshLast, /href="\/dashboard\/orders\/purchase_40"/);
  assert.doesNotMatch(freshLast, /View the latest orders/);
});
