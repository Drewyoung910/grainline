import { isPublicCatalogTagCandidate } from "./listingPublicCatalogFilter.ts";
import { isPartReference, materialNames, menuPhraseFamily, needsPageSpelling, phraseFamily, productNames, rankedPhraseSources } from "./searchSuggestionPresentation.ts";

// Preserve valid raw slugs for the existing linked-tag API.
export function rankSearchTags(query: string, tags: readonly string[]): string[] {
  return rankedPhraseSources(query, tags.filter(isPublicCatalogTagCandidate), true);
}

// Server-side allowlist for extracting phrases. Never return the underlying
// title, seller data or listing ID, or join material and product across cards.
export function pageSearchPhrases(cards: readonly { id: string; title: string }[]): string {
  const counts = new Map<string, { phrase: string; count: number }>();
  const seen = new Set<string>();
  for (const { id, title } of cards) {
    if (seen.has(id)) continue;
    seen.add(id);
    const words = title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const found = new Set<string>();
    for (let i = 0; i < words.length; i++) {
      if (words[i] === "by" || words[i] === "for" || words[i] === "with") break;
      const pair = words[i] + " " + words[i + 1];
      const end = productNames.has(pair) ? i + 1 : i;
      const product = end === i ? words[i] : pair;
      if (productNames.has(product) && !isPartReference(words, end)) {
        for (let width = 0; width <= Math.min(i, 2); width++) {
          const material = words.slice(i - width, i).join(" ");
          if (width && !materialNames.has(material)) continue;
          const phrase = width ? material + " " + product : product;
          const family = phraseFamily(phrase);
          if (found.has(family)) continue;
          found.add(family);
          const prior = counts.get(family);
          counts.set(family, { phrase: phrase === family ? phrase : prior?.phrase ?? phrase, count: (prior?.count ?? 0) + 1 });
        }
      }
      i = end;
    }
  }
  const ranked = Array.from(counts.values()).sort((a, b) => b.count - a.count || a.phrase.localeCompare(b.phrase));
  const limit = 32;
  const cutoff = ranked[limit - 1]?.count;
  if (ranked.length <= limit || ranked[limit].count < cutoff) {
    return ranked.slice(0, limit).map(row => row.phrase).join("|");
  }
  // Only break ties at the cutoff. Keep the first wording of each menu
  // family before spending a second slot on a redundant bare noun.
  const keep = new Set<string>();
  const families = new Set<string>();
  for (const { phrase, count } of ranked) {
    if (count < cutoff || keep.size === limit) break;
    const family = menuPhraseFamily(phrase);
    if (count > cutoff || !families.has(family) || needsPageSpelling(phrase)) keep.add(phrase);
    families.add(family);
  }
  for (const { phrase } of ranked) {
    if (keep.size === limit) break;
    keep.add(phrase);
  }
  return ranked.filter(row => keep.has(row.phrase)).map(row => row.phrase).join("|");
}
