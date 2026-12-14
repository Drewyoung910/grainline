import assert from "node:assert/strict";
import test from "node:test";
import { parseListingEditorInput } from "../src/lib/listingEditorInput.ts";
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
