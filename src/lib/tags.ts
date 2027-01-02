import { normalizeUserText, stripBidiControls } from "./textNormalization.ts";

export const MAX_TAG_LENGTH = 24;
export const DEFAULT_MAX_TAGS = 10;

export function tagBeforeTruncation(input: string | null | undefined): string {
  // Joiners are display shaping only; as tag text they would become hyphens.
  return stripBidiControls(normalizeUserText(input ?? "").replace(/[\u200C\u200D]/g, "").normalize("NFKD"))
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/['’]/g, "")
    .replace(/[^\p{Letter}\p{Number}\s_-]+/gu, " ")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function normalizeTag(input: string | null | undefined): string {
  return tagBeforeTruncation(input)
    .slice(0, MAX_TAG_LENGTH)
    .replace(/[\uD800-\uDBFF]$/, "")
    .replace(/-+$/g, "");
}

export function normalizeTags(values: Iterable<string>, max = DEFAULT_MAX_TAGS): string[] {
  const tags = new Set<string>();
  for (const value of values) {
    const tag = normalizeTag(value);
    if (!tag) continue;
    tags.add(tag);
    if (tags.size >= max) break;
  }
  return [...tags];
}
