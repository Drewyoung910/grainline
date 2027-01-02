import { sanitizeAIAltText } from "./aiReviewSafety.ts";

export interface AIReviewResult {
  approved: boolean;
  flags: string[];
  confidence: number;
  reason: string;
  altTexts?: string[];
}

function truncateText(value: string, maxLength: number) {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/**
 * Converts the model response into the only shape callers are allowed to trust.
 * Missing, malformed, or semantically contradictory moderation decisions fail
 * closed, free-form strings are bounded before persistence, confidence is
 * clamped to 0..1, and alt text is padded to the reviewed image count so photo
 * backfill code cannot drift by array index.
 *
 * `expectedPhotos` is every photo on the listing, so a photo the model skipped,
 * or one that could not be sent to it, holds the listing instead of passing.
 */
const MISSING_ALT_TEXT = "Handmade woodworking product photo";

export function normalizeAIReviewResult(raw: unknown, expectedPhotos: number): AIReviewResult {
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const flags = Array.isArray(value.flags)
    ? value.flags.filter((flag): flag is string => typeof flag === "string").map((flag) => truncateText(flag, 80)).slice(0, 20)
    : ["invalid-ai-response"];
  const rawConfidence = typeof value.confidence === "number" && Number.isFinite(value.confidence)
    ? value.confidence
    : 0;
  const confidence = Math.max(0, Math.min(1, rawConfidence));
  const approved = typeof value.approved === "boolean" ? value.approved : false;
  const altTexts = Array.isArray(value.altTexts)
    ? value.altTexts
        // Keep a blank answer's place. Dropping it gives every later photo
        // its neighbor's description.
        .slice(0, expectedPhotos)
        .map((alt) => (typeof alt === "string" && sanitizeAIAltText(alt)) || MISSING_ALT_TEXT)
    : [];
  while (altTexts.length < expectedPhotos) {
    altTexts.push(MISSING_ALT_TEXT);
  }

  let normalizedApproved = approved;
  if (normalizedApproved && flags.length > 0) {
    normalizedApproved = false;
    if (!flags.includes("semantic-ai-review-mismatch")) {
      flags.unshift("semantic-ai-review-mismatch");
      flags.length = Math.min(flags.length, 20);
    }
  }
  const verdicts: unknown[] = Array.isArray(value.photoVerdicts) ? value.photoVerdicts : [];
  const everyPhotoJudged =
    verdicts.length === expectedPhotos && verdicts.every((verdict) => verdict === "product" || verdict === "not-product");
  const photoFlag = verdicts.includes("not-product")
    ? "non-product-photo"
    : normalizedApproved && !everyPhotoJudged
      ? "photo-not-reviewed"
      : null;
  const heldOnlyForPhoto = normalizedApproved && photoFlag !== null;
  if (photoFlag) {
    normalizedApproved = false;
    flags.push(photoFlag);
    flags.length = Math.min(flags.length, 20);
  }
  if (!normalizedApproved && flags.length === 0) {
    flags.push("ai-review-held");
  }

  return {
    approved: normalizedApproved,
    flags,
    confidence,
    reason: heldOnlyForPhoto
      ? "One of the photos does not clearly show the product, or could not be checked."
      : typeof value.reason === "string" && value.reason.trim()
        ? truncateText(value.reason.replace(/\s+/g, " ").trim(), 500)
        : "AI review returned an invalid response",
    altTexts,
  };
}
