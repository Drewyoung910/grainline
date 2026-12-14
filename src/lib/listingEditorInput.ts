import type { Category } from "@prisma/client";
import { CATEGORY_VALUES } from "./categories.ts";
import { normalizeTag, DEFAULT_MAX_TAGS } from "./tags.ts";
import { z } from "zod";
import { sanitizeText, sanitizeUserName, truncateText } from "./sanitize.ts";
import { codePointLength } from "./textLength.ts";
import { MAX_MANUAL_STOCK_QUANTITY } from "./stockMutationState.ts";

// Validate after cleaning, without shortening two different labels to one.
const name = z.string().max(512).transform(value => sanitizeText(value))
  .refine(value => codePointLength(value) <= 50 && sanitizeUserName(value) !== "");
const groups = z.array(z.object({
  name,
  options: z.array(z.object({
    label: name,
    priceAdjustCents: z.number().int(),
    inStock: z.boolean(),
  })).min(1).max(10),
})).max(3);

export function parseListingInventory(form: FormData, existingType?: "IN_STOCK" | "MADE_TO_ORDER") {
  const types = form.getAll("listingType");
  const listingType = types[0];
  if (types.length !== 1 || (listingType !== "IN_STOCK" && listingType !== "MADE_TO_ORDER")) {
    return { ok: false, error: "Choose a listing type before saving." } as const;
  }
  // Existing in-stock listings use the separate retryable adjustment route.
  let stockQuantity: number | null = null;
  if (listingType === "IN_STOCK" && existingType !== "IN_STOCK") {
    const quantities = form.getAll("stockQuantity");
    const raw = quantities[0];
    if (quantities.length !== 1 || typeof raw !== "string" || !/^\d+$/.test(raw)
      || Number(raw) < 1 || Number(raw) > MAX_MANUAL_STOCK_QUANTITY) {
      return { ok: false, error: "Enter a whole stock quantity from 1 to 1,000,000." } as const;
    }
    stockQuantity = Number(raw);
  }

  return { ok: true, listingType, stockQuantity } as const;
}

export function parseListingEditorInput(form: FormData, existingType?: "IN_STOCK" | "MADE_TO_ORDER") {
  const inventory = parseListingInventory(form, existingType);
  if (!inventory.ok) return inventory;
  // Only an explicit empty list means the seller removed all options.
  const entries = form.getAll("variantGroupsJson");
  const raw = entries[0];
  const invalid = { ok: false, error: "Check the variant names, prices and availability. Finish or remove incomplete options before saving." } as const;
  if (entries.length !== 1 || typeof raw !== "string" || raw.length > 32_768) return invalid;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalid;
  }
  const result = groups.safeParse(parsed);
  if (!result.success) return invalid;
  return { ...inventory, variantGroups: result.data } as const;
}

export function parseListingCommonFields(form: FormData) {
  const days = form.get("listingType") === "IN_STOCK"
    ? ["shipsWithinDays"] : ["processingTimeMinDays", "processingTimeMaxDays"];
  for (const field of ["title", "description", "price", "category", "pkgLengthIn", "pkgWidthIn", "pkgHeightIn", "pkgWeightLb", ...days]) {
    if (form.getAll(field).length !== 1 || typeof form.get(field) !== "string") {
      return { ok: false, error: "Some listing fields are missing or repeated. Copy your edits before reloading." } as const;
    }
  }
  const category = String(form.get("category")).trim().toUpperCase();
  if (category && !CATEGORY_VALUES.includes(category)) {
    return { ok: false, error: "Choose a valid category or leave it blank." } as const;
  }
  return { ok: true, category: category ? category as Category : null } as const;
}

// An empty string explicitly clears a measurement. Missing fields must
// never switch a listing back to shop defaults on an unrelated edit.
export function parseListingDetails(form: FormData) {
  const common = parseListingCommonFields(form);
  if (!common.ok) return common;
  const invalid = { ok: false, error: "Some product fields are missing or repeated. Copy your edits before reloading." } as const;
  const productFields = ["productLengthIn", "productWidthIn", "productHeightIn"];
  const fields = [...productFields, "metaDescription", "materials"];
  for (const field of fields) {
    if (form.getAll(field).length !== 1 || typeof form.get(field) !== "string") return invalid;
  }
  const dimensions: (number | null)[] = [];
  for (const field of productFields) {
    const raw = String(form.get(field)).trim();
    if (!raw) {
      dimensions.push(null);
      continue;
    }
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
      return { ok: false, error: "Product dimensions must be nonnegative numbers in inches." } as const;
    }
    dimensions.push(Number(raw));
  }
  const [productLengthIn, productWidthIn, productHeightIn] = dimensions;
  const rawTags = singleStringList(form, "tagsJson", DEFAULT_MAX_TAGS);
  const tags = rawTags?.map(normalizeTag);
  if (!tags || tags.some(tag => !tag) || new Set(tags).size !== tags.length) {
    return { ok: false, error: "Check your tags and remove any empty or duplicate tags." } as const;
  }
  return { ...common, productLengthIn, productWidthIn, productHeightIn, tags } as const;
}

function singleStringList(form: FormData, key: string, maximum: number): string[] | null {
  const entries = form.getAll(key);
  if (entries.length !== 1 || typeof entries[0] !== "string") return null;
  try {
    const data: unknown = JSON.parse(entries[0]);
    return Array.isArray(data) && data.length <= maximum && data.every(value => typeof value === "string")
      ? data : null;
  } catch {
    return null;
  }
}

export function parseNewListingPhotos(form: FormData) {
  const urls = singleStringList(form, "imageUrlsJson", 10);
  const originalUrls = singleStringList(form, "imageOriginalUrlsJson", 10);
  const altTexts = singleStringList(form, "imageAltTextsJson", 10);
  if (!urls || !originalUrls || !altTexts || originalUrls.length !== urls.length || altTexts.length !== urls.length) {
    return { ok: false, error: "The photos and their descriptions do not match. Check your uploads before saving." } as const;
  }
  return { ok: true, urls, originalUrls, altTexts: altTexts.map(text => truncateText(sanitizeText(text.trim()), 200)) } as const;
}
