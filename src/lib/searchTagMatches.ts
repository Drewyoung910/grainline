import { isPublicCatalogTagCandidate } from "./listingPublicCatalogFilter.ts";
import { isPartReference, materialNames, phraseFamily, productNames, rankedPhraseSources } from "./searchSuggestionPresentation.ts";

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
  return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.phrase.localeCompare(b.phrase))
    .slice(0, 32).map(row => row.phrase).join("|");
}
