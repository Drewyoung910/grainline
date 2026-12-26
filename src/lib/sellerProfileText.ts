import { normalizeFormLineBreaks, sanitizeRichText, sanitizeText, truncateText } from "./sanitize";

export const SELLER_PROFILE_TEXT_LIMITS = {
  bio: 500,
  tagline: 140,
  storyBody: 2000,
  policy: 2000,
} as const;

// A 100-character entry can expand during normalization. The full stored
// tagline can then return unchanged when the maker edits another field.
export function readSellerTagline(form: FormData) {
  const value = form.get("tagline");
  const raw = typeof value === "string" ? value.trim() : "";
  const tagline = raw ? sanitizeText(raw) : null;
  const limit = SELLER_PROFILE_TEXT_LIMITS.tagline;
  if (tagline && Array.from(tagline).length > limit) {
    return { ok: false, error: `Tagline must fit within ${limit} characters. Some characters expand when saved.` } as const;
  }
  return { ok: true, tagline } as const;
}

function sanitizedProfileText(value: FormDataEntryValue | null | undefined) {
  const raw = typeof value === "string" ? value.trim() : "";
  return raw ? sanitizeRichText(normalizeFormLineBreaks(raw)) || null : null;
}

export function cleanSellerProfileRichText(
  value: FormDataEntryValue | string | null | undefined,
  maxLength: number,
): string | null {
  const cleaned = sanitizedProfileText(value);
  return cleaned ? truncateText(cleaned, maxLength).trim() || null : null;
}

// An expanded character must not silently cut a term off the end of a policy.
export function readSellerPolicies(form: FormData, source: "onboarding" | "profile") {
  const returnPolicy = sanitizedProfileText(form.get("returnPolicy"));
  const shippingPolicy = sanitizedProfileText(form.get("shippingPolicy"));
  const customOrderPolicy = source === "profile" ? sanitizedProfileText(form.get("customOrderPolicy")) : null;
  const limit = SELLER_PROFILE_TEXT_LIMITS.policy;
  for (const [label, text] of [
    ["Return policy", returnPolicy],
    ["Shipping policy", shippingPolicy],
    ["Custom order policy", customOrderPolicy],
  ] as const) {
    if (text && Array.from(text).length > limit) {
      return {
        ok: false,
        error: `${label} must fit within ${limit.toLocaleString("en-US")} characters. Some characters expand when saved.`,
      } as const;
    }
  }
  return { ok: true, returnPolicy, shippingPolicy, customOrderPolicy } as const;
}

// The shop location that appears on the profile is independent of the
// private shipping origin. Both editors save the same public fields.
export function readShopLocationText(form: FormData) {
  const city = form.get("city");
  const state = form.get("state");
  const cleanCity = typeof city === "string" ? sanitizeText(city) || null : null;
  const cleanState = typeof state === "string" ? sanitizeText(state) || null : null;
  for (const [label, text, limit] of [["City", cleanCity, 100], ["State", cleanState, 50]] as const) {
    if (text && Array.from(text).length > limit) {
      return { ok: false, error: `${label} must fit within ${limit} characters. Some characters expand when saved.` } as const;
    }
  }
  return { ok: true, city: cleanCity, state: cleanState } as const;
}
