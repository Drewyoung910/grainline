import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  listingCategoryInput,
  listingDimensions,
  listingInventoryInput,
  listingTagsInput,
  listingTextInput,
  listingVariantInput,
} from "../src/lib/listingFormInput.ts";
import { MAX_MANUAL_STOCK_QUANTITY } from "../src/lib/stockMutationState.ts";

function form(entries = []) {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

test("listing category distinguishes a deliberate clear from damaged transport", () => {
  assert.deepEqual(listingCategoryInput(form([["category", ""]])), { ok: true, value: null });
  assert.deepEqual(listingCategoryInput(form([["category", " furniture "]])), {
    ok: true,
    value: "FURNITURE",
  });
  for (const entries of [
    [],
    [["category", "NOT_A_CATEGORY"]],
    [["category", "FURNITURE"], ["category", "ART"]],
  ]) {
    assert.equal(listingCategoryInput(form(entries)).ok, false);
  }
});

test("listing tags require one complete JSON array and only an explicit array clears them", () => {
  assert.deepEqual(listingTagsInput(form([["tagsJson", "[]"]])), { ok: true, value: [] });
  assert.deepEqual(listingTagsInput(form([["tagsJson", '["White oak", "Dining table"]']])), {
    ok: true,
    value: ["white-oak", "dining-table"],
  });

  for (const entries of [
    [],
    [["tagsJson", ""]],
    [["tagsJson", "not json"]],
    [["tagsJson", "{}"]],
    [["tagsJson", "[null]"]],
    [["tagsJson", '["Oak", "oak"]']],
    [["tagsJson", '[""]']],
    [["tagsJson", JSON.stringify(Array.from({ length: 11 }, (_, index) => `tag-${index}`))]],
    [["tagsJson", "[]"], ["tagsJson", "[]"]],
  ]) {
    assert.equal(listingTagsInput(form(entries)).ok, false);
  }
});

test("listing inventory rejects ambiguous types and partial numeric strings", () => {
  assert.deepEqual(listingInventoryInput(form([["listingType", "MADE_TO_ORDER"]])), {
    ok: true,
    value: { listingType: "MADE_TO_ORDER", stockQuantity: null },
  });
  assert.deepEqual(listingInventoryInput(form([
    ["listingType", "IN_STOCK"],
    ["stockQuantity", "12"],
  ])), {
    ok: true,
    value: { listingType: "IN_STOCK", stockQuantity: 12 },
  });
  assert.deepEqual(listingInventoryInput(form([["listingType", "IN_STOCK"]]), "IN_STOCK"), {
    ok: true,
    value: { listingType: "IN_STOCK", stockQuantity: null },
  });

  for (const entries of [
    [],
    [["listingType", "OTHER"]],
    [["listingType", "IN_STOCK"], ["listingType", "MADE_TO_ORDER"]],
    [["listingType", "IN_STOCK"]],
    [["listingType", "IN_STOCK"], ["stockQuantity", ""]],
    [["listingType", "IN_STOCK"], ["stockQuantity", "12 pieces"]],
    [["listingType", "IN_STOCK"], ["stockQuantity", "1.5"]],
    [["listingType", "IN_STOCK"], ["stockQuantity", "0"]],
    [["listingType", "IN_STOCK"], ["stockQuantity", "-1"]],
    [["listingType", "IN_STOCK"], ["stockQuantity", String(MAX_MANUAL_STOCK_QUANTITY + 1)]],
    [["listingType", "IN_STOCK"], ["stockQuantity", "2"], ["stockQuantity", "3"]],
  ]) {
    assert.equal(listingInventoryInput(form(entries)).ok, false);
  }
});

test("listing dimensions accept blank or decimal inches and reject coercion or duplicates", () => {
  const emptyDimensions = [
    ["productLengthIn", ""],
    ["productWidthIn", ""],
    ["productHeightIn", ""],
  ];
  const completeDimensions = (...entries) => {
    const replaced = new Set(entries.map(([name]) => name));
    return [...emptyDimensions.filter(([name]) => !replaced.has(name)), ...entries];
  };
  assert.deepEqual(listingDimensions(form(emptyDimensions)), {
    ok: true,
    value: { productLengthIn: null, productWidthIn: null, productHeightIn: null },
  });
  assert.deepEqual(listingDimensions(form([
    ["productLengthIn", "12"],
    ["productWidthIn", ".5"],
    ["productHeightIn", "7.25"],
  ])), {
    ok: true,
    value: { productLengthIn: 12, productWidthIn: 0.5, productHeightIn: 7.25 },
  });

  for (const entries of [
    [],
    [["productLengthIn", ""], ["productWidthIn", ""]],
    completeDimensions(["productLengthIn", "12in"]),
    completeDimensions(["productLengthIn", "1e3"]),
    completeDimensions(["productLengthIn", "-1"]),
    completeDimensions(["productLengthIn", "Infinity"]),
    completeDimensions(["productLengthIn", "12"], ["productLengthIn", "13"]),
  ]) {
    assert.equal(listingDimensions(form(entries)).ok, false);
  }
});

test("listing variants preserve a complete exact catalog and reject partial coercion", () => {
  assert.deepEqual(listingVariantInput(form([["variantGroupsJson", "[]"]])), { ok: true, value: [] });
  const groups = [{
    name: "Wood",
    options: [
      { label: "White oak", priceAdjustCents: 1200, inStock: true },
      { label: "Walnut", priceAdjustCents: 2500, inStock: false },
    ],
  }];
  assert.deepEqual(
    listingVariantInput(form([["variantGroupsJson", JSON.stringify(groups)]])),
    { ok: true, value: groups },
  );

  for (const raw of [
    "",
    "not json",
    "{}",
    "[null]",
    JSON.stringify([{ name: "", options: groups[0].options }]),
    JSON.stringify([{ name: "Wood", options: [] }]),
    JSON.stringify([{ name: "Wood", options: [{ label: "", priceAdjustCents: 0, inStock: true }] }]),
    JSON.stringify([{ name: "Wood", options: [{ label: "Oak", priceAdjustCents: "0", inStock: true }] }]),
    JSON.stringify([{ name: "Wood", options: [{ label: "Oak", priceAdjustCents: 0, inStock: 1 }] }]),
    JSON.stringify(Array.from({ length: 4 }, () => groups[0])),
  ]) {
    assert.equal(listingVariantInput(form([["variantGroupsJson", raw]])).ok, false);
  }
  assert.equal(listingVariantInput(form()).ok, false);
  assert.equal(listingVariantInput(form([
    ["variantGroupsJson", "[]"],
    ["variantGroupsJson", "[]"],
  ])).ok, false);
});

test("ordinary listing create and edit use the same fail-closed form parsers", () => {
  for (const path of [
    "../src/app/dashboard/listings/new/page.tsx",
    "../src/app/dashboard/listings/[id]/edit/page.tsx",
  ]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    assert.match(source, /const tagInput = listingTagsInput\(formData\);[\s\S]*if \(!tagInput\.ok\) return tagInput;/u);
    assert.match(source, /const categoryInput = listingCategoryInput\(formData\);[\s\S]*if \(!categoryInput\.ok\) return categoryInput;/u);
    assert.match(source, /const inventory = listingInventoryInput\(formData(?:, stockContext\.listingType)?\);[\s\S]*if \(!inventory\.ok\) return inventory;/u);
    assert.match(source, /const dimensions = listingDimensions\(formData\);[\s\S]*if \(!dimensions\.ok\) return dimensions;/u);
    assert.match(source, /const options = listingVariantInput\(formData\);[\s\S]*if \(!options\.ok\) return options;/u);
    assert.doesNotMatch(source, /parse(?:Int|Float)\(String\(formData\.get\(/u);
  }
});

test("private custom listing creation shares category and inventory transport validation", () => {
  const source = readFileSync(
    new URL("../src/app/dashboard/listings/custom/page.tsx", import.meta.url),
    "utf8",
  );

  assert.match(source, /const categoryInput = listingCategoryInput\(formData\);[\s\S]*if \(!categoryInput\.ok\) return categoryInput;/u);
  assert.match(source, /const inventory = listingInventoryInput\(formData\);[\s\S]*if \(!inventory\.ok\) return inventory;/u);
  assert.doesNotMatch(source, /parseInt\(String\(formData\.get\("stockQuantity"\)/u);
});

test("listing descriptions use textarea line endings after a multipart round trip", async () => {
  const meta = "Oak\n".repeat(30) + "x".repeat(37) + "END";
  for (const size of [2000, 4998, 5000, 5001]) {
    const description = "Oak\n".repeat(100) + "x".repeat(size - 403) + "END";
    const fields = form([["description", description], ["metaDescription", meta]]);
    const submitted = await new Response(fields).formData();
    assert.equal(submitted.get("description").length, size + 100);
    const parsed = listingTextInput(submitted);
    if (size > 5000) {
      assert.equal(parsed.ok, false);
      assert.match(parsed.error, /Description/);
    } else {
      assert.equal(parsed.ok, true);
      assert.equal(parsed.value.description, description);
      assert.equal(parsed.value.metaDescription, meta);
    }
  }
});

test("listing text keeps full code points, optional clears and existing sanitization", () => {
  const title = "🪵".repeat(150);
  const fields = form([["title", title], ["description", " <b>Oak</b> "], ["metaDescription", " "]]);
  assert.deepEqual(listingTextInput(fields), { ok: true, value: { title, description: "Oak", metaDescription: null } });
  fields.set("description", "");
  fields.set("metaDescription", "x".repeat(161));
  assert.equal(listingTextInput(fields).ok, false);
  assert.deepEqual(listingTextInput(fields, { includeMetaDescription: false }), {
    ok: true, value: { title, description: "", metaDescription: null },
  });
});
