import { productSingulars } from "./searchSuggestionPresentation.ts";

// The catalog splits this text on spaces and matches each word inside titles,
// tags and descriptions. Punctuation stuck to a word makes it match nothing,
// and "tables" never finds "table". Only prepare the words; ranking, filters
// and what the page shows the visitor stay the same.

// Marks around a word. Keep an inch or foot mark after a number: 24".
const EDGE_START = /^(?:[\s"'“”‘’«»()[\]{},;:!?*]|\.(?!\d))+/u;
const EDGE_END = /[\s"'“”‘’«»()[\]{},;:!?.*]+$/u;
const MEASURE_END = /\d["'”’″′]{1,2}$/u;

// A short singular hides inside unrelated words: "sign" is in "design".
const MIN_SINGULAR = 4;
const HIDDEN_INSIDE = new Set(["sign", "rack", "ring", "bar", "pen", "tray", "lamp", "cart", "case"]);

function word(raw: string): string {
  const open = raw.replace(EDGE_START, "");
  // Remove punctuation after a dimension before checking the unit mark.
  const measured = open.replace(/[\s«»()[\]{},;:!?.*]+$/u, "");
  const text = MEASURE_END.test(measured) ? measured : open.replace(EDGE_END, "");
  // Use the singular only when it is the start of the plural. It then matches
  // both spellings in titles and descriptions. Tags need a separate check.
  const lower = text.toLowerCase();
  const single = productSingulars.get(lower);
  return single && single.length >= MIN_SINGULAR && lower.startsWith(single) && !HIDDEN_INSIDE.has(single)
    ? text.slice(0, single.length) : text;
}

// Someone who picks or pastes a listing's full title should still match it
// exactly, commas included. Short searches are words, not titles.
const MAX_WORDS = 4;

export function catalogSearchText(query: string): string {
  const quoted = query.trim().replace(/^["“”](.*)["“”]$/u, "$1").trim();
  if (quoted && quoted.split(/\s+/u).length > MAX_WORDS) return quoted;
  const words = query.replace(/(\p{L})\/(?=\p{L})/gu, "$1 ").split(/\s+/u).map(word).filter(Boolean);
  // Nothing but punctuation: search what was typed, which finds nothing.
  return words.length ? words.join(" ") : query;
}
