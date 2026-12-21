import { parseJsonArrayField } from "./formJson.ts";

type ListingCreationPhotos = {
  imageUrls: string[];
  imageOriginalUrls: string[];
  imageAltTexts: string[];
};

type ListingCreationPhotosResult =
  | { ok: true; value: ListingCreationPhotos }
  | { ok: false; error: string };

const INVALID_PHOTO_FIELDS = {
  ok: false,
  error: "Photo details are incomplete. Check your photos and captions before saving.",
} as const;

const PHOTO_JSON_FIELDS = [
  "imageUrlsJson",
  "imageOriginalUrlsJson",
  "imageAltTextsJson",
] as const;

function stringArrayField(form: FormData, name: string): string[] | null {
  const entries = form.getAll(name);
  if (entries.length !== 1 || typeof entries[0] !== "string" || !entries[0].trim()) {
    return null;
  }
  const parsed = parseJsonArrayField(entries[0]);
  if (!parsed.ok || !parsed.value.every((value): value is string => typeof value === "string")) {
    return null;
  }
  return parsed.value;
}

// PhotoManager submits three parallel arrays. Fail closed rather than detach an
// alt text or pre-crop original from the photo at the same index. The legacy
// photo-only transport is retained only when none of the JSON fields exists.
export function listingCreationPhotos(form: FormData): ListingCreationPhotosResult {
  const legacy = form.getAll("imageUrls");
  const hasJsonTransport = PHOTO_JSON_FIELDS.some((name) => form.has(name));
  if (!hasJsonTransport) {
    if (legacy.length === 0) {
      return {
        ok: true,
        value: { imageUrls: [], imageOriginalUrls: [], imageAltTexts: [] },
      };
    }
    if (!legacy.every((value): value is string => typeof value === "string" && Boolean(value.trim()))) {
      return INVALID_PHOTO_FIELDS;
    }
    return {
      ok: true,
      value: {
        imageUrls: legacy.map((value) => value.trim()),
        imageOriginalUrls: [],
        imageAltTexts: [],
      },
    };
  }

  const imageUrls = stringArrayField(form, "imageUrlsJson");
  const imageOriginalUrls = stringArrayField(form, "imageOriginalUrlsJson");
  const imageAltTexts = stringArrayField(form, "imageAltTextsJson");
  if (
    legacy.length > 0
    || !imageUrls
    || !imageOriginalUrls
    || !imageAltTexts
    || imageUrls.length !== imageOriginalUrls.length
    || imageUrls.length !== imageAltTexts.length
    || imageUrls.some((value) => !value.trim())
    || imageOriginalUrls.some((value) => !value.trim())
  ) {
    return INVALID_PHOTO_FIELDS;
  }

  return {
    ok: true,
    value: {
      imageUrls: imageUrls.map((value) => value.trim()),
      imageOriginalUrls: imageOriginalUrls.map((value) => value.trim()),
      imageAltTexts,
    },
  };
}
