import { humanizeSearchTag } from "./searchSuggestionResults.ts";
import { canSuggest, SEARCH_SUGGESTION_QUERY_MAX_CHARS } from "./searchSuggestionState.ts";

export type SearchSuggestionPhase = "recommendations" | "waiting" | "results" | "empty" | "fallback";

// Do not paint a temporary fallback list while the first live recommendation
// request is still resolving. That made the first focus visibly replace one
// complete set of suggestions with another; later focuses looked stable only
// because the request had already finished.
export function popularSearchPresentation({
  loaded,
  tags,
  fallback,
}: {
  loaded: boolean;
  tags: string[];
  fallback: string[];
}): string[] {
  if (!loaded) return [];
  // Listing tags are stored as URL slugs. A suggested search is readable
  // language, not a slug copied into the shopper's input.
  return tags.length > 0 ? tags.map((tag) => tag.replace(/-+/g, " ")) : fallback;
}

// Keep the header search in one stable presentation while a newer request is
// debouncing or in flight. Results may render only when they belong to the
// query currently visible in the input.
export function searchSuggestionPhase({
  query,
  resolvedQuery,
  hasItems,
  noMatches,
}: {
  query: string;
  resolvedQuery: string | null;
  hasItems: boolean;
  noMatches: boolean;
}): SearchSuggestionPhase {
  if (query.length === 0) return "recommendations";
  if (!canSuggest(query)) return "fallback";
  if (resolvedQuery !== query) return "waiting";
  if (hasItems) return "results";
  if (noMatches) return "empty";
  return "fallback";
}

// Completions are suggestions only. Never add generated or corrected words to
// the search query. Keep the supplied spelling and slug of the winning label.
const furniture = ["table", "desk", "chair", "sofa", "bench", "shelf", "bookshelf", "cabinet", "stool"];
const nouns = [...furniture, "board", "bowl", "rack", "lamp", "clock", "frame", "stand", "tray", "box", "mat", "pad", "cover"];
export function productPlural(noun: string): string {
  if (noun.endsWith("shelf")) return noun.slice(0, -1) + "ves";
  return noun + (/(?:ch|sh|x|s)$/.test(noun) ? "es" : "s");
}

// Keep page extraction and material completions on the same vocabulary.
export const materialNames: ReadonlySet<string> = new Set([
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
export const productNames: ReadonlySet<string> = new Set(products.flatMap(product => [product, productPlural(product)]));

const singulars = new Map(nouns.map(noun => [productPlural(noun), noun]));
const singular = (word: string) => singulars.get(word) ?? word;
const labelText = (raw: string) => humanizeSearchTag(raw).replace(/\s+/gu, " ");
const keyOf = (label: string) => labelText(label).normalize("NFC").toLowerCase();

export function phraseFamily(label: string): string {
  const key = keyOf(label);
  const start = key.lastIndexOf(" ") + 1;
  return key.slice(0, start) + singular(key.slice(start));
}

// Keep explicitly requested parts. Only demote them when completing the
// name of the furniture itself. A whole word avoids matching "baseball".
const part = /(?:mats?|pads?|legs?|covers?|protectors?|organi[sz]ers?|tops?|parts?|plans?|stands?|bases?|kits?|patterns?|templates?|brackets?|hardware|replacements?|accessor(?:y|ies)|runners?|cushions?|slipcovers?)/u.source;
const partName = new RegExp("^(?:" + part + ")$", "u");
const otherProduct = /^(?:lamps?|clocks?|fans?|calendars?|mirrors?|trays?|cloths?|saws?)$/u;
export function isPartReference(words: string[], at: number): boolean {
  const next = words[at + 1] ?? "";
  if (partName.test(next)) return true;
  if (["desk", "table"].includes(singular(words[at])) && otherProduct.test(next)) return true;
  return words.slice(0, at).includes("for");
}

function completes(terms: string[], parts: string[], key: string) {
  if (terms.length > parts.length) return false;
  const last = terms.at(-1)!;
  if (Array.from(last).length === 1 && !/^\d/.test(last)) {
    if (terms.length === 1) return key.startsWith(last);
    if (!(" " + key).includes(" " + terms.join(" "))) return false;
  }
  const remaining = [...parts];
  const numbers = parts.filter(part => /^\d/.test(part));
  for (const [i, term] of terms.entries()) {
    const number = /^\d/.test(term);
    if (number && numbers.shift() !== term) return false;
    const index = remaining.findIndex(word => singular(word) === singular(term)
      || (i === terms.length - 1 && !number && (word.startsWith(term)
        || (word.endsWith("shelf") && productPlural(word).startsWith(term)))));
    if (index === -1) return false;
    remaining.splice(index, 1);
  }
  return true;
}

export function rankedPhraseSources(query: string, labels: readonly string[], includeExact: boolean) {
  const prefix = keyOf(query);
  if (!/^(?:\p{L}|\d+ )/u.test(prefix) || Array.from(query).length > SEARCH_SUGGESTION_QUERY_MAX_CHARS) return [];
  const terms = prefix.split(" ");
  const last = terms.at(-1)!;
  const qualifier = last.length === 1 ? terms.slice(0, -1).join(" ") : "";
  const material = materialNames.has(qualifier) ? qualifier + " " : null;
  const intent = terms.some(term => partName.test(term) || otherProduct.test(term)) ? [] :
    furniture.filter(noun => terms.some(term => singular(term) === noun)
      || (last.length >= 2 && (noun.startsWith(last) || productPlural(noun).startsWith(last))));
  const ranked: { label: string; priority: number }[] = [];
  for (const label of labels) {
    const key = keyOf(label);
    const parts = key.split(" ");
    if (!includeExact && key === prefix) continue;
    if (!completes(terms, parts, key)) {
      // A material and one initial can also name the final word of a compound.
      // Fill spare slots after direct matches, using only the supplied label.
      if (material && parts.length === terms.length + 1 && key.startsWith(material)
        && parts.at(-1)!.startsWith(last) && productNames.has(key.slice(material.length))) {
        ranked.push({ label, priority: 6 });
      }
      continue;
    }
    const at = intent.length === 1 ? parts.findIndex(word => singular(word) === intent[0]) : -1;
    const priority = key === prefix ? 0
      : at >= 0 && isPartReference(parts, at) ? 5
      : key.startsWith(prefix + " ") ? 1
      : at >= 0 || key.endsWith(" " + prefix) ? 2
      : key.startsWith(prefix) ? 3 : 4;
    ranked.push({ label, priority });
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const { label } of ranked.sort((a, b) => a.priority - b.priority)) {
    const family = phraseFamily(label);
    if (seen.has(family)) continue;
    seen.add(family);
    result.push(label);
    if (result.length === 4) break;
  }
  return result;
}

export function phraseCompletions(query: string, labels: readonly string[]): string[] {
  const phrases = rankedPhraseSources(query, labels, false).map(labelText);
  if (phrases.length || !/^[a-z]{6,32}$/i.test(query)) return phrases;

  // Offer only one supplied phrase with the same letters. Keep a literal
  // spelling, competing splits and ordinary completions ahead of this hint.
  const joined = query.toLowerCase();
  if (productNames.has(joined) || materialNames.has(joined)) return [];
  let choice = "";
  for (const label of labels) {
    const key = keyOf(label);
    if (key === joined) return [];
    if (key.replace(" ", "") !== joined) continue;
    if (choice && keyOf(choice) !== key) return [];
    choice ||= labelText(label);
  }
  if (!choice) return [];
  const key = keyOf(choice);
  const [first, last] = key.split(" ");
  // Require the supplied phrase to also fit an existing product name
  // or material and product pair used for public page suggestions.
  return productNames.has(key) || (materialNames.has(first) && productNames.has(last)) ? [choice] : [];
}
