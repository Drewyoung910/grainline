import { isPublicCatalogTagCandidate } from "./listingPublicCatalogFilter.ts";
import { isPartReference, phraseFamily, productPlural, rankedPhraseSources } from "./searchSuggestionPresentation.ts";

// Preserve valid raw slugs for the existing linked-tag API.
export function rankSearchTags(query: string, tags: readonly string[]): string[] {
  return rankedPhraseSources(query, tags.filter(isPublicCatalogTagCandidate), true);
}

// Server-side allowlist for extracting phrases. Never return the underlying
// title, seller data or listing ID, or join material and product across cards.
const materialNames = new Set([
  "walnut", "oak", "maple", "cherry", "hickory", "cedar", "pine", "ash", "mahogany", "teak",
  "birch", "beech", "elm", "alder", "poplar", "bamboo", "leather", "brass", "copper",
  "steel", "iron", "glass", "marble", "linen", "wool", "cotton", "ceramic", "porcelain",
  "stoneware", "white oak", "red oak", "black walnut", "hard maple", "live edge",
]);
const products = [
  "desk", "table", "chair", "stool", "bench", "shelf", "bookshelf", "cabinet", "sofa",
  "board", "bowl", "rack", "cutting board", "serving board", "chopping board",
  "charcuterie board", "coffee table", "dining table", "side table", "end table",
  "writing desk", "standing desk", "nightstand", "bookcase", "dining chair", "dining bench",
  "bar stool", "counter stool", "console table", "entryway table", "bedside table", "bed frame",
  "dresser", "floating shelf", "wall shelf", "coat rack", "picture frame", "mirror",
  "jewelry box", "coffee mug", "planter", "tv stand", "media console", "coaster", "tray",
  "lamp", "mug", "vase", "wallet", "bag", "tote bag", "desk lamp", "table lamp", "floor lamp",
  "desk organizer", "desk pad", "table runner", "bookend", "rolling pin", "spoon", "spatula",
  "butcher block", "salad bowl", "dining set", "rocking chair", "adirondack chair", "armchair",
  "sideboard", "credenza", "headboard", "footstool", "jewelry dish", "earring", "bracelet",
  "necklace", "ring", "candle holder", "wall clock", "wall art", "laptop stand", "dj booth",
];
const names = new Set(products.flatMap(product => [product, productPlural(product)]));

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
      const end = names.has(pair) ? i + 1 : i;
      const product = end === i ? words[i] : pair;
      if (names.has(product) && !isPartReference(words, end)) {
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
