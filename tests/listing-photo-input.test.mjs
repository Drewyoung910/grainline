import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { listingCreationPhotos } from "../src/lib/listingPhotoInput.ts";

function form(fields = {}) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

test("listing creation keeps each photo, original and caption at the same index", () => {
  const result = listingCreationPhotos(form({
    imageUrlsJson: '["crop-a","photo-b"]',
    imageOriginalUrlsJson: '["original-a","photo-b"]',
    imageAltTextsJson: '["Walnut detail",""]',
  }));

  assert.deepEqual(result, {
    ok: true,
    value: {
      imageUrls: ["crop-a", "photo-b"],
      imageOriginalUrls: ["original-a", "photo-b"],
      imageAltTexts: ["Walnut detail", ""],
    },
  });
});

test("listing creation distinguishes an explicit empty photo set from damaged fields", () => {
  const empty = {
    imageUrlsJson: "[]",
    imageOriginalUrlsJson: "[]",
    imageAltTextsJson: "[]",
  };
  assert.deepEqual(listingCreationPhotos(form(empty)), {
    ok: true,
    value: { imageUrls: [], imageOriginalUrls: [], imageAltTexts: [] },
  });

  for (const patch of [
    { imageUrlsJson: '["crop"]', imageOriginalUrlsJson: "[]" },
    { imageUrlsJson: '["crop"]', imageAltTextsJson: "[]" },
    { imageOriginalUrlsJson: '["original"]', imageAltTextsJson: "[]" },
    { imageAltTextsJson: "[null]" },
    { imageOriginalUrlsJson: '[""]' },
    { imageUrlsJson: "[" },
  ]) {
    assert.equal(listingCreationPhotos(form({ ...empty, ...patch })).ok, false);
  }

  // A custom-listing form opened before this JSON transport shipped can submit
  // no photo fields at all. Photos are optional there, so preserve the legacy
  // empty set; the ordinary listing action still enforces at least one photo.
  assert.deepEqual(listingCreationPhotos(new FormData()), {
    ok: true,
    value: { imageUrls: [], imageOriginalUrls: [], imageAltTexts: [] },
  });
  assert.equal(listingCreationPhotos(form({ ...empty, imageUrls: "legacy" })).ok, false);

  const repeated = form(empty);
  repeated.append("imageAltTextsJson", "[]");
  assert.equal(listingCreationPhotos(repeated).ok, false);
});

test("the legacy photo-only transport remains accepted only when no JSON transport is present", () => {
  const legacy = new FormData();
  legacy.append("imageUrls", "first");
  legacy.append("imageUrls", "second");
  assert.deepEqual(listingCreationPhotos(legacy), {
    ok: true,
    value: {
      imageUrls: ["first", "second"],
      imageOriginalUrls: [],
      imageAltTexts: [],
    },
  });

  legacy.append("imageUrls", "");
  assert.equal(listingCreationPhotos(legacy).ok, false);
});

test("both listing creation actions use the shared fail-closed photo parser", () => {
  for (const path of [
    "src/app/dashboard/listings/new/page.tsx",
    "src/app/dashboard/listings/custom/page.tsx",
  ]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.match(source, /import \{ listingCreationPhotos \} from "@\/lib\/listingPhotoInput"/);
    assert.match(source, /const photos = listingCreationPhotos\(formData\);[\s\S]*if \(!photos\.ok\) return photos;/);
  }
});
