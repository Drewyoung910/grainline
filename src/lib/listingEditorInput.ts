import { z } from "zod";
import { sanitizeText, sanitizeUserName } from "./sanitize.ts";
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

export function parseListingEditorInput(form: FormData, existingType?: "IN_STOCK" | "MADE_TO_ORDER") {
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
  return { ok: true, listingType, stockQuantity, variantGroups: result.data } as const;
}
