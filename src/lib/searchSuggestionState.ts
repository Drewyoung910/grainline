import { normalizeSearchQueryParameter } from "./searchQueryState.ts";

export const SEARCH_SUGGESTION_QUERY_MAX_CHARS = 80;
export const LISTING_FUZZY_SUGGESTION_MIN_SIMILARITY = 0.35;
export const BLOG_FUZZY_SUGGESTION_MIN_SIMILARITY = 0.25;

export function normalizeSearchSuggestionQuery(raw: string | null | undefined) {
  const normalized = normalizeSearchQueryParameter(raw)
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(normalized)
    .slice(0, SEARCH_SUGGESTION_QUERY_MAX_CHARS)
    .join("");
}

// Autocomplete is optional. Bound both the response and its body so a stalled
// connection cannot leave a search menu waiting indefinitely.
export const SUGGESTION_TIMEOUT_MS = 4_000;

export async function readSuggestionJson<T>(
  url: string,
  controller = new AbortController(),
): Promise<T> {
  const deadline = setTimeout(() => controller.abort(), SUGGESTION_TIMEOUT_MS);
  try {
    const response = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!response.ok) throw new Error(`Suggestion request failed (${response.status})`);
    const data: T = await response.json();
    if (controller.signal.aborted) throw new Error("Suggestion request expired");
    return data;
  } finally {
    clearTimeout(deadline);
  }
}
