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
      assert.match(page, /orderPaymentPresentationState/);
      assert.match(page, /suppressActiveFulfillmentForPaymentState/);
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

  it("uses the bounded summary's finalized amount without inventing a refund-state field", () => {
    for (const path of [
      "src/app/account/orders/page.tsx",
      "src/app/dashboard/orders/page.tsx",
      "src/app/dashboard/sales/page.tsx",
    ]) {
      const page = source(path);
      assert.match(page, /refundRecorded:\s*(?:order|o)\.sellerRefundAmountCents != null/);
      assert.doesNotMatch(page, /sellerRefundState/);
    }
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
