import { isTextWithinCodePointRange } from "./textLength.ts";

export const MAX_PUBLIC_CATALOG_TAG_CODE_POINTS = 24;

export function isPublicCatalogTagCandidate(value: unknown): value is string {
  // The catalog function rejects the entire request for one malformed slug.
  // Keep letters (including letter numbers), decimal digits and hyphens.
  return isTextWithinCodePointRange(value, 1, MAX_PUBLIC_CATALOG_TAG_CODE_POINTS)
    && /^[\p{L}\p{Nl}\p{Nd}-]+$/u.test(value);
}

export function hasInvalidPublicCatalogPriceRange(
  minimumCents: number | undefined,
  maximumCents: number | undefined,
) {
  return minimumCents !== undefined
    && maximumCents !== undefined
    && minimumCents > maximumCents;
}
