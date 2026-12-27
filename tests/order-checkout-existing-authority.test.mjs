import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { checkoutExistingResultFromRows } from "../src/lib/orderCheckoutExistingState.ts";

const sql = fs.readFileSync(
  "docs/rls-drafts/order-checkout-existing-authority.sql",
  "utf8",
);
const wrapper = fs.readFileSync(
  "src/lib/orderCheckoutExistingAuthority.ts",
  "utf8",
);
const route = fs.readFileSync("src/app/api/stripe/webhook/route.ts", "utf8");

describe("Order checkout existing authority", () => {
  it("binds lookup and refund classification to the active event/session", () => {
    assert.match(sql, /source_event\."sourceObjectId" IS DISTINCT FROM p_session_id/);
    assert.match(sql, /source_event\."claimGeneration" IS DISTINCT FROM p_claim_generation/);
    assert.match(sql, /WHERE source\."stripeSessionId" = p_session_id/);
    assert.match(sql, /source_order\."refundClaimSourceId" = p_event_id/);
    assert.match(sql, /pg_catalog\.clock_timestamp\(\) AT TIME ZONE 'UTC'/);
    assert.doesNotMatch(sql, /CURRENT_TIMESTAMP/);
    assert.match(sql, /SECURITY DEFINER/);
    assert.match(sql, /SET search_path = pg_catalog/);
    assert.doesNotMatch(sql, /\bEXECUTE\s+FORMAT\b|\bEXECUTE\s+IMMEDIATE\b/i);
    assert.match(wrapper, /grainline_stripe_checkout_order_existing/);
  });

  it("uses the closed lookup instead of direct Order idempotency reads", () => {
    const branch = route.slice(
      route.indexOf("// Idempotency"),
      route.indexOf("// Retrieve with expansions"),
    );
    assert.match(branch, /readExistingCheckoutOrder\(\{/);
    assert.match(branch, /eventId: event\.id/);
    assert.match(branch, /claimGeneration/);
    assert.match(branch, /sessionId/);
    assert.doesNotMatch(branch, /prisma\.order\./);
    assert.match(branch, /existingOrder\.outcome === "retry"/);
    assert.match(branch, /existingOrder\.outcome === "processing"/);
  });

  it("preserves each blocked listing reason when a paid cart needs a retry", () => {
    const row = { outcome: "retry", order_id: "order-1", seller_user_ids: ["seller-user"] };
    // The paid checkout writer appends one reason per distinct affected listing.
    for (const count of [17, 18, 50]) {
      const reason = Array(count).fill("Listing was no longer active before payment completion.").join(" ");
      const result = checkoutExistingResultFromRows([{ ...row, retry_reason: reason }]);
      assert.equal(result.outcome, "retry");
      assert.equal(result.retryReason, reason);
    }
  });

  it("still rejects oversized or inconsistent retry evidence", () => {
    const row = { outcome: "retry", order_id: "order-1", seller_user_ids: ["seller-user"] };
    for (const reason of ["", 123, "x".repeat(10_001)]) {
      assert.throws(() => checkoutExistingResultFromRows([{ ...row, retry_reason: reason }]), /invalid retry reason/);
    }
    const retry = { ...row, retry_reason: "Seller is no longer eligible." };
    assert.throws(() => checkoutExistingResultFromRows([{ ...retry, outcome: "processing" }]), /inconsistent/);
    assert.throws(() => checkoutExistingResultFromRows([{ ...retry, seller_user_ids: ["a", "b"] }]), /seller ids/);
    assert.throws(() => checkoutExistingResultFromRows([{ ...retry, order_id: "x".repeat(192) }]), /order id/);
  });

  it("strictly parses every closed outcome", () => {
    assert.deepEqual(checkoutExistingResultFromRows([{
      outcome: "absent", order_id: null, retry_reason: null, seller_user_ids: [],
    }]), {
      outcome: "absent", orderId: null, retryReason: null, sellerUserIds: [],
    });
    assert.deepEqual(checkoutExistingResultFromRows([{
      outcome: "retry",
      order_id: "order-1",
      retry_reason: "Seller is no longer eligible.",
      seller_user_ids: ["seller-user"],
    }]), {
      outcome: "retry",
      orderId: "order-1",
      retryReason: "Seller is no longer eligible.",
      sellerUserIds: ["seller-user"],
    });
    for (const outcome of ["complete", "processing"]) {
      assert.equal(checkoutExistingResultFromRows([{
        outcome, order_id: "order-1", retry_reason: null, seller_user_ids: [],
      }]).outcome, outcome);
    }
    assert.throws(() => checkoutExistingResultFromRows([]), /cardinality/);
    assert.throws(() => checkoutExistingResultFromRows([{
      outcome: "other", order_id: null, retry_reason: null, seller_user_ids: [],
    }]), /outcome/);
    assert.throws(() => checkoutExistingResultFromRows([{
      outcome: "absent", order_id: "order-1", retry_reason: null, seller_user_ids: [],
    }]), /inconsistent/);
    assert.throws(() => checkoutExistingResultFromRows([{
      outcome: "complete", order_id: "order-1", retry_reason: "reason", seller_user_ids: [],
    }]), /inconsistent/);
    assert.throws(() => checkoutExistingResultFromRows([{
      outcome: "retry", order_id: "order-1", retry_reason: null, seller_user_ids: [],
    }]), /inconsistent/);
  });
});
