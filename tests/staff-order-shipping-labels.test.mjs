import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

for (const [path, scope] of [["orders", "ALL"], ["flagged", "REVIEW_NEEDED"]]) {
  test(path + " distinguishes the shipping quote from what the buyer paid", async () => {
    const rows = [0, 425].map((shippingAmountCents, i) => ({
      id: "order-" + i, items: [], itemCount: 0, currency: "usd", fulfillmentStatus: "SHIPPED",
      itemsSubtotalCents: 1000, taxAmountCents: 75, shippingAmountCents,
      chargedTotalCents: 1075 + shippingAmountCents, quotedShippingAmountCents: i ? 550 : null,
    }));
    const Page = loadWithStubs("src/app/admin/" + path + "/page.tsx", {
      "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
      "@/lib/queryParams": loadWithStubs("src/lib/queryParams.ts"),
      "@/lib/fulfillmentLabels": loadWithStubs("src/lib/fulfillmentLabels.ts"),
      "@/lib/orderTotals": loadWithStubs("src/lib/orderTotals.ts"),
      "@/lib/money": loadWithStubs("src/lib/money.ts"),
      "@/lib/adminPageAccess": { requireAdminPageAccess: () => ({ id: "staff" }) },
      "@/lib/orderStaffReadAuthority": { readStaffOrderPage: async (_, selected) => {
        assert.equal(selected, scope);
        return { totalCount: rows.length, safePage: 1, orders: rows };
      } },
    }).default;
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    const text = html.replaceAll(/<[^>]+>/g, " ").replaceAll(/\s+/g, " ");
    assert.match(text, /Buyer shipping/);
    if (path === "orders") {
      assert.match(text, /Shipping quote Buyer shipping Fulfillment/);
      assert.match(text, /\$10\.75 — \$0\.00 Shipped/);
      assert.match(text, /\$15\.00 \$5\.50 \$4\.25 Shipped/);
    } else {
      assert.match(text, /\$10\.75 \$0\.00/);
      assert.match(text, /\$15\.00 \$4\.25 quoted \$5\.50/);
    }
  });
}
