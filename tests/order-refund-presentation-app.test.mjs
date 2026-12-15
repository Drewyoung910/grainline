import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("order refund presentation integration", () => {
  it("separates refund presentation from fulfillment on participant detail pages", () => {
    for (const path of [
      "src/app/dashboard/orders/[id]/page.tsx",
      "src/app/dashboard/sales/[orderId]/page.tsx",
    ]) {
      const page = source(path);
      if (path.includes("/orders/")) {
        assert.match(page, /buyerPaymentPresentation/);
        const helper = source("src/lib/orderPaymentPresentation.ts").split("function buyerPaymentPresentation")[1];
        assert.match(helper, /orderPaymentPresentationState/);
        assert.match(helper, /suppressActiveFulfillmentForPaymentState/);
      } else {
        assert.match(page, /orderPaymentPresentationState/);
        assert.match(page, /suppressActiveFulfillmentForPaymentState/);
      }
      assert.match(page, /Fully refunded\. No fulfillment is needed\./);
      assert.doesNotMatch(page, /fulfillmentStatus\s*[:=]\s*["']CANCELLED["']/);
    }
  });

  it("does not render seller fulfillment controls after a nonterminal full refund", () => {
    const page = source("src/app/dashboard/sales/[orderId]/page.tsx");
    assert.match(page, /const canManageFulfillment = [^;]+!refundHold && !providerRefundReview && !suppressActiveFulfillment;/);
    assert.match(page, /canManageFulfillment && status !== "DELIVERED" && status !== "PICKED_UP"/);
    // Both deadline displays are exercised with pending and final refunds
    // in order-estimate-date-display.test.mjs.
    assert.match(page, /const fulfillmentStopped = refundHold \|\| \(suppressActiveFulfillment/);
    assert.match(page, /const due = order\.paidAt && status === "PENDING" && !fulfillmentStopped/);
  });

  it("reads buyer claim state through the participant projection and keeps seller summaries bounded", () => {
    const query = source("src/lib/orderParticipantReadAuthority.ts");
    assert.match(query, /grainline_order_buyer_detail_v4\(\$\{actorUserId\}, page.order_id\)/);
    assert.match(query, /page.item_count <= 100/);
    for (const path of ["src/app/account/page.tsx", "src/app/account/orders/page.tsx", "src/app/dashboard/orders/page.tsx"]) {
      assert.match(source(path), /buyerPaymentPresentation/);
    }
    const seller = source("src/app/dashboard/sales/page.tsx");
    assert.match(seller, /refundRecorded:\s*(?:order|o)\.sellerRefundAmountCents != null/);
    assert.doesNotMatch(seller, /sellerRefundState/);
  });

  it("persists the exact paid Checkout total in both Order creation paths", () => {
    const webhook = source("src/app/api/stripe/webhook/route.ts");
    const paidCheckoutAuthority = source("docs/rls-drafts/order-paid-checkout-authority.sql");
    assert.match(webhook, /requireCheckoutChargedTotalCents\(s\.amount_total\)/);
    assert.equal((webhook.match(/\n\s+chargedTotalCents,\n\s+itemsSubtotalCents,/g) ?? []).length, 1);
    assert.match(paidCheckoutAuthority, /"chargedTotalCents"[\s\S]*\(p_provider->>'chargedTotalCents'\)::integer/);
    assert.doesNotMatch(
      webhook,
      /refundAmountCents\s*=\s*s\.amount_total\s*\?\?/,
    );
  });
});
