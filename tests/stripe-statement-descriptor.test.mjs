import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { stripeStatementDescriptorSuffix } = await import("../src/lib/stripeStatementDescriptor.ts");

describe("Stripe statement descriptor suffix", () => {
  it("keeps valid seller names within Stripe's suffix length", () => {
    assert.equal(stripeStatementDescriptorSuffix("Oak & Thread Studio"), "OAK THREAD STUDIO");
    assert.equal(stripeStatementDescriptorSuffix("Workshop 1234567890123456789"), "WORKSHOP 1234567890123");
    assert.equal(stripeStatementDescriptorSuffix("1776 Woodworks"), "1776 WOODWORKS");
  });

  it("folds accented Latin names before stripping unsupported characters", () => {
    assert.equal(stripeStatementDescriptorSuffix("Atelier Ébène"), "ATELIER EBENE");
  });

  // Stripe requires at least one letter, so digits alone could stop checkout.
  it("falls back when a shop name leaves only numbers", () => {
    for (const name of ["1776", "18 & 42", "木工房 88", "1234567890123456789012 Oak"]) {
      assert.equal(stripeStatementDescriptorSuffix(name), "GRAINLINE", name);
    }
  });

  it("falls back when a seller name has no Stripe-supported descriptor characters", () => {
    assert.equal(stripeStatementDescriptorSuffix("林家具"), "GRAINLINE");
    assert.equal(stripeStatementDescriptorSuffix(null), "GRAINLINE");
  });
});
