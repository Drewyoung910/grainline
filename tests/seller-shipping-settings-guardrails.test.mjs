import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const sellerSettings = readFileSync("src/app/dashboard/seller/page.tsx", "utf8");

describe("seller shipping settings guardrails", () => {
  it("bounds seller-entered shipping money before persistence", () => {
    assert.match(sellerSettings, /const MAX_SELLER_SHIPPING_MONEY_CENTS = 500_000/);
    assert.match(
      sellerSettings,
      /parseOptionalMoneyField\(\s*formData\.get\("shippingFlatRate"\),\s*"[^"]+",\s*MAX_SELLER_SHIPPING_MONEY_CENTS,\s*\)/s,
    );
    assert.match(
      sellerSettings,
      /parseOptionalMoneyField\(\s*formData\.get\("freeShippingOver"\),\s*"[^"]+",\s*MAX_SELLER_SHIPPING_MONEY_CENTS,\s*\)/s,
    );
    assert.doesNotMatch(
      sellerSettings,
      /const shippingFlatRateCents = parseMoneyInputToCents\(formData\.get\("shippingFlatRate"\)\);/,
    );
  });

  it("explains the deployed flat, free, calculated, and provider-fallback precedence", () => {
    assert.match(sellerSettings, /Use live calculated shipping instead of the flat rate/);
    assert.match(sellerSettings, /If no flat rate is set, Grainline keeps live calculated shipping as the safe default\./);
    assert.match(sellerSettings, /The free-shipping threshold applies only when a flat rate is configured\./);
    assert.match(sellerSettings, /used if the carrier quote provider is temporarily unavailable\./);
  });

  it("drops negative or extreme package defaults before Prisma writes", () => {
    assert.match(sellerSettings, /const MAX_DEFAULT_PACKAGE_DIMENSION_IN = 240/);
    assert.match(sellerSettings, /const MAX_DEFAULT_PACKAGE_WEIGHT_LB = 500/);
    assert.match(sellerSettings, /max=\{MAX_DEFAULT_PACKAGE_DIMENSION_IN\}/);
    assert.match(sellerSettings, /max=\{MAX_DEFAULT_PACKAGE_WEIGHT_LB\}/);
    assert.match(sellerSettings, /function toBoundedNonNegativeFloat\(v: unknown, max: number\)/);
    // Plain decimals only (".5" is allowed); signs and exponents are refused.
    assert.match(sellerSettings, /if \(!\/\^\(\?:\\d\+\(\?:\\\.\\d\+\)\?\|\\\.\\d\+\)\$\/\.test\(raw\)\) return null;/);
    assert.match(
      sellerSettings,
      /toBoundedNonNegativeFloat\(formData\.get\("defaultPkgLengthIn"\), MAX_DEFAULT_PACKAGE_DIMENSION_IN\)/,
    );
    assert.match(
      sellerSettings,
      /toBoundedNonNegativeFloat\(formData\.get\("defaultPkgWidthIn"\), MAX_DEFAULT_PACKAGE_DIMENSION_IN\)/,
    );
    assert.match(
      sellerSettings,
      /toBoundedNonNegativeFloat\(formData\.get\("defaultPkgHeightIn"\), MAX_DEFAULT_PACKAGE_DIMENSION_IN\)/,
    );
    assert.match(
      sellerSettings,
      /toBoundedNonNegativeFloat\(formData\.get\("defaultPkgWeightLb"\), MAX_DEFAULT_PACKAGE_WEIGHT_LB\)/,
    );
  });
});
