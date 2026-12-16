import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  MAX_LISTING_PACKAGE_DIMENSION_IN,
  MAX_LISTING_PACKAGE_WEIGHT_LB,
  parseListingPackageInput,
  storedPackageDimensionCmToIn,
  storedPackageWeightGramsToLb,
} from "../src/lib/listingPackageInput.ts";

const source = (path) => readFileSync(path, "utf8");

describe("listing package input", () => {
  it("converts seller-facing inches and pounds into storage units", () => {
    assert.deepEqual(
      parseListingPackageInput({
        lengthIn: "24",
        widthIn: "12.3",
        heightIn: "8",
        weightLb: "5.5",
      }),
      {
        ok: true,
        value: {
          packagedLengthCm: 60.96,
          packagedWidthCm: 31.24,
          packagedHeightCm: 20.32,
          packagedWeightGrams: 2495,
        },
      },
    );
  });

  it("keeps optional blank fields null and converts stored values back for edit", () => {
    assert.deepEqual(
      parseListingPackageInput({ lengthIn: "", widthIn: null, heightIn: undefined, weightLb: "  " }),
      {
        ok: true,
        value: {
          packagedLengthCm: null,
          packagedWidthCm: null,
          packagedHeightCm: null,
          packagedWeightGrams: null,
        },
      },
    );
    assert.equal(storedPackageDimensionCmToIn(60.96), 24);
    assert.equal(storedPackageDimensionCmToIn(31.24), 12.3);
    assert.equal(storedPackageWeightGramsToLb(2495), 5.5);
  });

  it("keeps the listing form's existing signed decimal format", () => {
    assert.deepEqual(parseListingPackageInput({ lengthIn: "+1" }), parseListingPackageInput({ lengthIn: "1" }));
  });

  it("preserves package facts through a no-op edit, including fractional and boundary inputs", () => {
    for (const [lengthIn, weightLb] of [[12.25, 12.25], [37.125, 32.45], [0.1, 0.1], [240, 500], [20, 45.04]]) {
      const original = parseListingPackageInput({ lengthIn, weightLb });
      assert.equal(original.ok, true);
      const saved = parseListingPackageInput({
        lengthIn: String(storedPackageDimensionCmToIn(original.value.packagedLengthCm)),
        weightLb: String(storedPackageWeightGramsToLb(original.value.packagedWeightGrams)),
      });
      assert.deepEqual(saved, original);
    }
  });

  it("rejects non-finite, non-positive, and unreasonable package values", () => {
    for (const [field, value, expected] of [
      ["lengthIn", "Infinity", /finite number/],
      ["widthIn", "-1", /between 0\.1 and 240 inches/],
      ["heightIn", "0", /between 0\.1 and 240 inches/],
      ["lengthIn", String(MAX_LISTING_PACKAGE_DIMENSION_IN + 0.1), /between 0\.1 and 240 inches/],
      ["weightLb", String(MAX_LISTING_PACKAGE_WEIGHT_LB + 0.1), /between 0\.1 and 500 pounds/],
    ]) {
      const input = { lengthIn: "1", widthIn: "1", heightIn: "1", weightLb: "1", [field]: value };
      const result = parseListingPackageInput(input);
      assert.equal(result.ok, false);
      assert.match(result.error, expected);
    }
  });

  it("wires every listing create/edit surface through shared bounded fields", () => {
    const component = source("src/components/ListingPackageFields.tsx");
    const create = source("src/app/dashboard/listings/new/page.tsx");
    const custom = source("src/app/dashboard/listings/custom/page.tsx");
    const edit = source("src/app/dashboard/listings/[id]/edit/page.tsx");

    for (const page of [create, custom, edit]) {
      assert.match(page, /parseListingPackageInput\(\{/);
      assert.match(page, /<ListingPackageFields/);
    }
    assert.match(component, /min=\{MIN_LISTING_PACKAGE_VALUE\}/);
    assert.match(component, /max=\{MAX_LISTING_PACKAGE_DIMENSION_IN\}/);
    assert.match(component, /max=\{MAX_LISTING_PACKAGE_WEIGHT_LB\}/);
    assert.doesNotMatch(edit, /name="packaged(?:Length|Width|Height)Cm"/);
    assert.doesNotMatch(edit, /name="packagedWeightGrams"/);
    assert.match(edit, /storedPackageDimensionCmToIn\(listing\.packagedLengthCm\)/);
    assert.match(edit, /storedPackageWeightGramsToLb\(listing\.packagedWeightGrams\)/);
  });
});
