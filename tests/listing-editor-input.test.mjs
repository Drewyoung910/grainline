import assert from "node:assert/strict";
import test from "node:test";
import { parseListingCommonFields, parseListingDetails, parseListingEditorInput, parseListingInventory, parseNewListingPhotos } from "../src/lib/listingEditorInput.ts";
import { serializeVariantGroups } from "../src/lib/variantEditorState.ts";
import { validateVariantGroupsForBasePrice } from "../src/lib/listingVariants.ts";

const oak = { label: "Oak", priceAdjustCents: 500, inStock: false };
const wood = { name: "Wood", options: [oak] };
function form(groups = [wood]) {
  const data = new FormData();
  data.set("listingType", "IN_STOCK");
  data.set("stockQuantity", "17");
  data.set("variantGroupsJson", JSON.stringify(groups));
  return data;
}

test("only an explicit empty array removes the final group", () => {
  assert.deepEqual(parseListingEditorInput(form([])).variantGroups, []);
  for (const raw of ["", "{", "null", "{}", "[", " ".repeat(32768) + "[]"]) {
    const data = form();
    data.set("variantGroupsJson", raw);
    assert.equal(parseListingEditorInput(data).ok, false);
  }
  for (const field of ["listingType", "stockQuantity", "variantGroupsJson"]) {
    const data = form();
    data.append(field, data.get(field));
    assert.equal(parseListingEditorInput(data).ok, false);
    data.delete(field);
    assert.equal(parseListingEditorInput(data).ok, false);
  }
});

test("invalid options cannot silently disappear, change availability or reset prices", () => {
  for (const patch of [{ label: "" }, { label: " " }, { label: "<b></b>" }, { label: "\u200b" },
    { label: "a".repeat(50) + " b" }, { inStock: "false" }, { inStock: undefined },
    { priceAdjustCents: "1" }, { priceAdjustCents: null }, { priceAdjustCents: 1.5 }]) {
    assert.equal(parseListingEditorInput(form([{ ...wood, options: [oak, { ...oak, ...patch }] }])).ok, false);
  }
  for (const groups of [[{ ...wood, name: " " }], [{ ...wood, options: [] }],
    Array(4).fill(wood), [{ ...wood, options: Array(11).fill(oak) }]]) {
    assert.equal(parseListingEditorInput(form(groups)).ok, false);
  }
});

test("price drafts survive form serialization with availability and combined price checks", () => {
  const submit = (priceDraft) => parseListingEditorInput(form(serializeVariantGroups([
    { ...wood, options: [{ ...oak, priceDraft }] },
  ], false)));
  assert.deepEqual(submit("1,250.00").variantGroups[0].options[0], { ...oak, priceAdjustCents: 125000 });
  for (const value of ["1,25", "99999999999999999999"]) assert.equal(submit(value).ok, false);
  assert.ok(validateVariantGroupsForBasePrice(submit("-5").variantGroups, 500));
  assert.equal(validateVariantGroupsForBasePrice(submit("-5").variantGroups, 501), null);
});

test("new stock requires a bounded integer and existing stock stays on the adjustment path", () => {
  const data = form();
  for (const raw of ["1e2", "1.5", "9abc", "-1", "0", "1000001", ""]) {
    data.set("stockQuantity", raw);
    assert.equal(parseListingEditorInput(data).ok, false);
    assert.equal(parseListingEditorInput(data, "MADE_TO_ORDER").ok, false);
  }
  data.set("stockQuantity", "1000000");
  assert.equal(parseListingEditorInput(data).stockQuantity, 1000000);
  assert.equal(parseListingEditorInput(data, "IN_STOCK").stockQuantity, null);
  data.delete("stockQuantity");
  assert.equal(parseListingEditorInput(data, "IN_STOCK").ok, true);
  data.set("listingType", "MADE_TO_ORDER");
  assert.equal(parseListingEditorInput(data, "IN_STOCK").stockQuantity, null);
  data.set("listingType", "unknown");
  assert.equal(parseListingEditorInput(data).ok, false);
});

test("photo originals and descriptions must match the displayed list in order and count", () => {
  const data = new FormData();
  data.set("imageUrlsJson", '["crop", "second"]');
  data.set("imageOriginalUrlsJson", '["original", "second"]');
  data.set("imageAltTextsJson", '["oak", "ash"]');
  assert.deepEqual(parseNewListingPhotos(data), {
    ok: true, urls: ["crop", "second"], originalUrls: ["original", "second"], altTexts: ["oak", "ash"],
  });
  for (const key of data.keys()) {
    for (const bad of ["[]", '["only"]', '["one", null]', "{"]) {
      const invalid = new FormData();
      for (const [field, value] of data) invalid.append(field, field === key ? bad : value);
      assert.equal(parseNewListingPhotos(invalid).ok, false);
    }
  }
});

test("listing measurements reject trailing junk and tags cannot be discarded on parse errors", () => {
  const data = new FormData();
  for (const field of ["productLengthIn", "productWidthIn", "productHeightIn", "pkgLengthIn", "pkgWidthIn", "pkgHeightIn", "pkgWeightLb"]) {
    data.set(field, "");
  }
  for (const field of ["title", "description", "price", "metaDescription", "materials", "category", "processingTimeMinDays", "processingTimeMaxDays"]) {
    data.set(field, "");
  }
  data.set("tagsJson", '["White Oak", "Café"]');
  data.set("productLengthIn", "12.75");
  data.set("productWidthIn", "0");
  assert.deepEqual(parseListingDetails(data), {
    ok: true, category: null, tags: ["white-oak", "cafe"], productLengthIn: 12.75, productWidthIn: 0, productHeightIn: null,
  });
  for (const invalid of ["12 inches", "-1", "1e999", "0xff", "NaN"]) {
    data.set("productLengthIn", invalid);
    assert.equal(parseListingDetails(data).ok, false);
  }
  data.set("productLengthIn", "");
  for (const invalid of ["{", "[null]", '["a","A"]', '["  "]', JSON.stringify(Array.from({ length: 11 }, (_, i) => String(i)))]) {
    data.set("tagsJson", invalid);
    assert.equal(parseListingDetails(data).ok, false);
  }
});

test("a private custom listing can omit photos and variants, but stock must be complete", () => {
  const data = new FormData();
  for (const field of ["title", "price", "description", "shipsWithinDays",
    "pkgLengthIn", "pkgWidthIn", "pkgHeightIn", "pkgWeightLb"]) data.set(field, "");
  for (const field of ["imageUrlsJson", "imageOriginalUrlsJson", "imageAltTextsJson"]) data.set(field, "[]");
  data.set("listingType", "IN_STOCK");
  data.set("category", "ART");
  data.set("stockQuantity", "3");
  assert.deepEqual(parseListingInventory(data), { ok: true, listingType: "IN_STOCK", stockQuantity: 3 });
  assert.deepEqual(parseListingCommonFields(data), { ok: true, category: "ART" });
  assert.deepEqual(parseNewListingPhotos(data), { ok: true, urls: [], originalUrls: [], altTexts: [] });
  data.set("stockQuantity", "3abc");
  assert.equal(parseListingInventory(data).ok, false);
  data.set("category", "UNKNOWN");
  assert.equal(parseListingCommonFields(data).ok, false);
});
