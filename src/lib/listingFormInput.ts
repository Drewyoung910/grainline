import type { Category } from "@prisma/client";
import { CATEGORY_VALUES } from "./categories.ts";
import { parseJsonArrayField } from "./formJson.ts";
import { normalizeFormLineBreaks, sanitizeRichText, sanitizeText } from "./sanitize.ts";
import { codePointLength } from "./textLength.ts";
import { MAX_MANUAL_STOCK_QUANTITY } from "./stockMutationState.ts";
import { DEFAULT_MAX_TAGS, normalizeTags } from "./tags.ts";

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
type ListingType = "MADE_TO_ORDER" | "IN_STOCK";

// Apply the storage bounds after normalization. A fraction such as ½ can
// expand and push a measurement off the end of an otherwise valid input.
export function listingTextInput(
  form: FormData,
  { includeMetaDescription = true } = {},
): Result<{ title: string; description: string; metaDescription: string | null }> {
  const title = sanitizeText(String(form.get("title") ?? "").trim());
  const description = sanitizeRichText(normalizeFormLineBreaks(String(form.get("description") ?? "")).trim());
  const metaDescription = includeMetaDescription
    ? sanitizeText(normalizeFormLineBreaks(String(form.get("metaDescription") ?? "")).trim()) || null
    : null;
  for (const [label, value, limit] of [
    ["Title", title, 150],
    ["Description", description, 5000],
    ["Meta description", metaDescription, 160],
  ] as const) {
    if (value && codePointLength(value) > limit) {
      return { ok: false, error: `${label} must fit within ${limit} characters. Some characters expand when saved.` };
    }
  }
  return { ok: true, value: { title, description, metaDescription } };
}

// The empty option deliberately clears this optional field. Missing,
// duplicated or unknown values are damaged transport, not the same choice.
export function listingCategoryInput(form: FormData): Result<Category | null> {
  const entries = form.getAll("category");
  const raw = entries[0];
  if (entries.length !== 1 || typeof raw !== "string") {
    return { ok: false, error: "Choose a listing category or select no category." };
  }
  const normalized = raw.trim().toUpperCase();
  if (!normalized) return { ok: true, value: null };
  if (!CATEGORY_VALUES.includes(normalized)) {
    return { ok: false, error: "Choose a valid listing category." };
  }
  return { ok: true, value: normalized as Category };
}

// The tag editor always submits one JSON array, including [] when the maker
// deliberately removes every tag. Missing or malformed transport must not be
// interpreted as that destructive choice.
export function listingTagsInput(form: FormData): Result<string[]> {
  const entries = form.getAll("tagsJson");
  const raw = entries[0];
  const invalid = { ok: false, error: "Check your listing tags before saving." } as const;
  if (entries.length !== 1 || typeof raw !== "string" || !raw.trim()) return invalid;

  const parsed = parseJsonArrayField(raw);
  if (
    !parsed.ok
    || parsed.value.length > DEFAULT_MAX_TAGS
    || !parsed.value.every((tag): tag is string => typeof tag === "string")
  ) {
    return invalid;
  }

  const normalized = normalizeTags(parsed.value);
  if (normalized.length !== parsed.value.length) {
    return { ok: false, error: "Remove duplicate or empty listing tags before saving." };
  }
  return { ok: true, value: normalized };
}

export function listingInventoryInput(
  form: FormData,
  previous?: ListingType,
): Result<{ listingType: ListingType; stockQuantity: number | null }> {
  const types = form.getAll("listingType");
  const listingType = types[0];
  if (types.length !== 1 || (listingType !== "MADE_TO_ORDER" && listingType !== "IN_STOCK")) {
    return { ok: false, error: "Choose made to order or in stock before saving." };
  }

  // Existing in-stock quantity is changed only by its separately locked stock
  // operation. An ordinary edit must not copy an old browser value over it.
  if (listingType === "MADE_TO_ORDER" || previous === "IN_STOCK") {
    return { ok: true, value: { listingType, stockQuantity: null } };
  }

  const quantities = form.getAll("stockQuantity");
  const raw = quantities[0];
  const stockQuantity = typeof raw === "string" && /^\d+$/u.test(raw.trim())
    ? Number(raw)
    : Number.NaN;
  if (
    quantities.length !== 1
    || !Number.isSafeInteger(stockQuantity)
    || stockQuantity < 1
    || stockQuantity > MAX_MANUAL_STOCK_QUANTITY
  ) {
    return {
      ok: false,
      error: `Enter a whole stock quantity from 1 to ${MAX_MANUAL_STOCK_QUANTITY}.`,
    };
  }
  return { ok: true, value: { listingType, stockQuantity } };
}

type Variant = {
  name: string;
  options: { label: string; priceAdjustCents: number; inStock: boolean }[];
};

function variantText(raw: unknown) {
  if (typeof raw !== "string") return null;
  const text = sanitizeText(raw);
  return Array.from(text).length <= 50
    && /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{M}]/u.test(text)
    ? text
    : null;
}

// Only [] removes every group. Refuse malformed and partial structures instead
// of slicing, coercing or filtering them into a different set of prices.
export function listingVariantInput(form: FormData): Result<Variant[]> {
  const entries = form.getAll("variantGroupsJson");
  const raw = entries[0];
  const invalid = {
    ok: false,
    error: "Couldn’t read the listing options. Review the variants before saving.",
  } as const;
  if (entries.length !== 1 || typeof raw !== "string" || !raw.trim()) return invalid;

  const parsed = parseJsonArrayField(raw);
  if (!parsed.ok || parsed.value.length > 3) return invalid;

  const groups: Variant[] = [];
  for (const [groupIndex, group] of parsed.value.entries()) {
    if (
      !group
      || typeof group !== "object"
      || Array.isArray(group)
      || !("name" in group)
      || !("options" in group)
    ) {
      return invalid;
    }
    const name = variantText(group.name);
    if (!name) {
      return {
        ok: false,
        error: `Enter a group name of up to 50 characters for variant ${groupIndex + 1}.`,
      };
    }
    if (!Array.isArray(group.options) || group.options.length < 1 || group.options.length > 10) {
      return { ok: false, error: `Add 1 to 10 options to variant group ${groupIndex + 1}.` };
    }

    const options: Variant["options"] = [];
    for (const [optionIndex, option] of group.options.entries()) {
      if (!option || typeof option !== "object" || Array.isArray(option)) return invalid;
      const label = variantText(option.label);
      const field = `option ${optionIndex + 1} in group ${groupIndex + 1}`;
      if (!label) {
        return { ok: false, error: `Enter a name of up to 50 characters for ${field}.` };
      }
      if (!Number.isSafeInteger(option.priceAdjustCents)) {
        return { ok: false, error: `Check the price adjustment for ${field}.` };
      }
      if (typeof option.inStock !== "boolean") return invalid;
      options.push({ label, priceAdjustCents: option.priceAdjustCents, inStock: option.inStock });
    }
    groups.push({ name, options });
  }
  return { ok: true, value: groups };
}

type Dimensions = {
  productLengthIn: number | null;
  productWidthIn: number | null;
  productHeightIn: number | null;
};

export function listingDimensions(form: FormData): Result<Dimensions> {
  const dimensions: Dimensions = {
    productLengthIn: null,
    productWidthIn: null,
    productHeightIn: null,
  };
  for (const axis of ["Length", "Width", "Height"] as const) {
    const key = `product${axis}In` as const;
    const entries = form.getAll(key);
    const raw = entries[0];
    if (entries.length !== 1 || typeof raw !== "string") {
      return { ok: false, error: `Enter the product ${axis.toLowerCase()} in inches or leave it blank.` };
    }
    if (!raw.trim()) continue;
    if (!/^(?:\d+\.?\d*|\.\d+)$/u.test(raw.trim())) {
      return { ok: false, error: `Enter the product ${axis.toLowerCase()} in inches or leave it blank.` };
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      return { ok: false, error: `Enter the product ${axis.toLowerCase()} in inches or leave it blank.` };
    }
    dimensions[key] = value;
  }
  return { ok: true, value: dimensions };
}
