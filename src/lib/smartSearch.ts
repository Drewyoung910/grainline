// Turns plain words such as "walnut desk under 900" into Browse filters. The
// search panel offers the result as its own row and shows each filter as a
// chip, so the visitor can see what will be applied before choosing it.
import { DEFAULT_CURRENCY, formatCurrencyCents, parseMoneyInputToCents } from "./money.ts";
import { MAX_LISTING_PRICE_CENTS } from "./listingPrice.ts";

const WOODS = ["walnut", "oak", "maple", "cherry", "hickory", "cedar", "pine", "ash", "mahogany", "teak"];

// First match wins, so more specific phrases come before their general words.
const CATEGORY_WORDS: ReadonlyArray<readonly [value: string, label: string, pattern: RegExp]> = [
  ["KITCHEN", "Kitchen", /\b(cutting boards?|charcuterie|butcher blocks?|spoons?|bowls?|kitchen)\b/i],
  ["TOOLS", "Home & Office", /\b(laptop stands?|desk organi[sz]ers?|organi[sz]ers?|office)\b/i],
  ["JEWELRY", "Jewelry", /\b(jewelry|jewellery|earrings?|necklaces?|bracelets?)\b/i],
  ["TOYS", "Toys", /\b(toys?|puzzles?|building blocks?)\b/i],
  ["OUTDOOR", "Outdoor", /\b(outdoor|patio|garden|planters?|adirondack)\b/i],
  ["ART", "Art", /\b(wall art|sculptures?|carvings?)\b/i],
  ["DECOR", "Decor", /\b(decor|picture frames?|frames?|signs?|mirrors?|candle holders?)\b/i],
  ["STORAGE", "Gifts", /\b(gifts?|presents?)\b/i],
  ["FURNITURE", "Furniture", /\b(tables?|desks?|cabinets?|credenzas?|benche?s?|shelf|shelves|bookcases?|bookshelf|bookshelves|dressers?|chairs?|stools?|beds?|nightstands?|consoles?|booths?)\b/i],
];

// Read the entire decimal to find a following unit. The money parser still enforces cents.
const PRICE_PHRASE = /(?:\b(?:under|below|less than|up to|(?:no more than|max(?:imum)?|at most)(?=\s*\$))\s*|<\s*)(\$?)\s*(\d{1,3}(?:,\d{3})+|\d{1,7})(\.\d+)?(?!\d)/gi;
// A recurring payment is not an item price. Keep “$50 each” and product
// names such as “daily planner” eligible for ordinary price filters.
// Reject split amounts and foreign currency suffixes. A trailing K or M is ambiguous, unlike “K style”.
// Look past a currency word for qualifiers like "USD per month". Preserve the original query.
const PRICE_CONTINUATION = /^\s*(?:(?:usd|dollars?|bucks?)\b\s*)?(?:['’]\s*\d|(?!\$)\p{Sc}|(?:japanese\s+)?yen\b|to\s*\d|per\b|\/|(?:a|an|each|every(?:\s+\w+)?)\s+(?:hour|day|week|fortnight|month|quarter|year)s?\b|(?:[km](?:\s+usd)?|hourly|daily|fortnightly|quarterly|annually)(?:[.!?]?$|\s+(?:in|near)\b))/iu;
const OTHER_COSTS = /\b(?:shipping|shipped|delivery|delivered|postage|freight|tax(?:es)?|total|combined|fees?|monthly|weekly|yearly|cad|aud|nzd|eur|gbp|mxn|sgd|hkd|jpy)\b/i;
const DOLLARS = String.raw`\$((?:\d{1,3}(?:,\d{3})+|\d{1,6})(?:\.\d{1,2})?)`;
const BETWEEN_PRICES = new RegExp(String.raw`(?:^| )between ${DOLLARS} and ${DOLLARS}(?=$| )`, "i");
const PRICE_RANGE = new RegExp(String.raw`(?:^| )(?:from )?${DOLLARS}(?: to | ?[-–—] ?)${DOLLARS}(?=$| )`, "i");
// "under 30 inches" and "under 24 x 36" describe a size, not a budget.
const MEASUREMENT_AFTER =
  /^\s*(?:["'’”\u2032\u2033]|x\b|\u00d7|[-\u2010\u2011]?(?:in(?!\s+stock\b)|inch(?:es)?|ft|foot|feet|cm|mm|met(?:er|re)s?)\b|lbs?\b|pounds?\b|kg\b|oz\b|ounces?\b|years?\b|yrs?\b|months?\b|weeks?\b|days?\b|wide\b|tall\b|long\b|deep\b|high\b|sq\b|square\b)/i;
// "toys for kids under 10" is an age. Only small numbers can be one.
const AGE_WORDS = /\b(?:kids?|child|children|toddlers?|bab(?:y|ies)|boys?|girls?|teens?|ages?|aged)\b/i;
const OLDEST_AGE_PHRASE = 18;
// A bare number is a budget only where a budget normally ends the phrase. "up to 10
// people", "under 24x36" and "up to 6 seats" describe the piece, and Enter shows no
// chips, so a wrong guess there would silently hide nearly everything.
const BUDGET_ENDS_HERE = /^\s*(?:$|[,.;:!?)]|dollars?\b|bucks?\b|usd\b|or less\b|ready to ship\b|in stock\b|ships now\b)/i;
const READY_PHRASE = /(?:^|\s)(?:ready[ -]to[ -]ship|in[ -]stock|ships now)(?![\p{L}\p{N}_-])/iu;
const MADE_PHRASE = /(?:^|\s)made[ -]to[ -]order(?![\p{L}\p{N}_-])/iu;
// A range can be followed by a comma and an availability phrase.
const RANGE_AVAILABILITY = new RegExp(`,?(?:${READY_PHRASE.source}|${MADE_PHRASE.source})`, "iu");
// Browse has no negative or alternative filters. Keep these searches literal.
const AMBIGUOUS = /\b(?:not|never|no(?! more than \$)|without|except|excluding|cannot|[a-z]+n['’]t|or|rather than|instead of)\b/i;
const CEILING_SUFFIX = /(\$[\d,.]+)(?: usd)? or less(?=$|,| (?:in stock|ready to ship|made to order)\b)/i;
// A short measurement after an explicit price, as in "$200 24 inch".
// Keep three-digit groups ambiguous and leave "in stock" for availability.
const SIZE_AFTER_PRICE = /^,?\s+\d{1,2}(?:\.\d+)?\s*(?:"|''|[\u2032\u2033]|in\b(?!\s+stock\b)|inch(?:es)?\b|ft\b|feet\b|foot\b|cm\b|mm\b|(?:x|×|by)\s*\d)/i;

export type SmartSearch = Readonly<{
  chips: readonly string[];
  // Where the row goes. The visitor sees its chips, category included, before
  // choosing it.
  href: string;
  // True when the words ask for a price or availability. A plain text search
  // handles those badly, so pressing Enter uses the filters. A wood or a piece
  // alone stays a plain search, because a category filter could hide a match.
  explicitFilter: boolean;
  // Where Enter goes. Enter shows no chips, so it applies only what was asked
  // for: "kitchen table under 500" must not hide tables filed under Furniture.
  enterHref: string;
}>;

function titleCase(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

// Limit this to "table or desk" or two known woods with one shared noun.
// Extra words may qualify the price, as in "table or desk in euros".
function simpleRangeAlternative(keywords: string) {
  const words = keywords.toLowerCase().split(" ");
  if (words[1] !== "or" || AMBIGUOUS.test(keywords.replace(/ or /i, " "))) return false;
  return words.length === 3 || (words.length === 4 && WOODS.includes(words[0]) && WOODS.includes(words[2]));
}

// A compact terminal "$25-50" can share its dollar sign. Spelled-out ranges
// still need both signs, and the same price parser validates both endpoints.
function priceRangeIn(term: string) {
  if (!term.includes("$")) return null;
  const text = term.replace(RANGE_AVAILABILITY, " ").trim()
    .replace(/(\$[\d,.]+[-–—])(?=\d[\d,.]*(?: (?:with )?free shipping)?$)/i, "$1$$");
  const match = BETWEEN_PRICES.exec(text) ?? PRICE_RANGE.exec(text);
  if (!match) return null;
  const after = text.slice(match.index + match[0].length);
  const keywords = (text.slice(0, match.index) + " " + after).replace(/\s+/g, " ").trim();
  // Free shipping remains a search phrase, never a promise or a separate fee.
  const freeShipping = /^(?: with)? free shipping$/i.test(after);
  const costs = freeShipping ? text.slice(0, -after.length) : term;
  if (OTHER_COSTS.test(costs) || PRICE_CONTINUATION.test(after) || MEASUREMENT_AFTER.test(after)) return null;
  if (AMBIGUOUS.test(term) && (after || !simpleRangeAlternative(keywords))) return null;
  const shorthand = term.indexOf("$") === term.lastIndexOf("$");
  const plain = !keywords || /^\p{L}+(?:[ -]\p{L}+)*$/u.test(keywords);
  if (shorthand || freeShipping || !plain) {
    if (after && !freeShipping) return null;
    if (/\b(?:avoid|installments?|euros?|pounds?|yen|dollars?)\b/i.test(keywords)) return null;
    // Validate a leading size and internal apostrophes without rewriting the product.
    const product = keywords.replace(/^\d{1,3}(?:\.\d+)?(?:[ -]?inch(?:es)?|["”″]) (?=\p{L})/iu, "");
    if (product && !/^\p{L}+(?:[ '’-]\p{L}+)*$/u.test(product)) return null;
  }
  if (/\b(?:under|below|less|over|above|more|least|most|between|from|per|plus|minus|either|exclude|outside|but|and|to)\b/i.test(keywords)) return null;

  const cents = (value: string) => parseMoneyInputToCents(value.replace(/,/g, ""), { maxCents: MAX_LISTING_PRICE_CENTS });
  const min = cents(match[1]);
  const max = cents(match[2]);
  return min && max && min <= max ? { min, max, keywords } : null;
}

// Browse minimums are inclusive. Apply a strict lower bound at the next
// cent only for an explicit, terminal USD item price after product words.
const MINIMUM_PRICE = new RegExp(" (over|above|more than|at least) " + DOLLARS + "$", "i");
function minimumPriceIn(term: string) {
  const match = MINIMUM_PRICE.exec(term);
  if (!match || OTHER_COSTS.test(term)) return null;
  const keywords = term.slice(0, match.index).replace(/\s+/g, " ").trim();
  if (!/^\p{L}+(?:[ '-]\p{L}+)*$/u.test(keywords)
    || /\b(?:under|below|less|more|over|above|from|between|up to|avoid|orders?|save|saving|savings|discounts?|deposits?|installments?|per|off|payments?|down)\b/i.test(keywords)) return null;
  const cents = parseMoneyInputToCents(match[2].replace(/,/g, ""), { maxCents: MAX_LISTING_PRICE_CENTS });
  if (!cents) return null;
  const inclusive = match[1].toLowerCase() === "at least";
  const min = inclusive ? cents : cents + 1;
  return min <= MAX_LISTING_PRICE_CENTS ? { min, cents, inclusive, keywords } : null;
}

// Normalize the same explicit suffix before checking alternatives and parsing the amount.
function ceilingWording(term: string) {
  const words = term.replace(CEILING_SUFFIX, "$1");
  return words === term || words.match(PRICE_PHRASE) ? words : words.replace("$", "under $");
}

// The budget in cents, or null when the words only look like one.
function cleanSearchWords(text: string) {
  // Taking a phrase out can strand the punctuation that followed it.
  return text.replace(/(^|\s)[,;:.]+(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();
}

// Keep the price parser and the nearby picker in agreement on phrases
// such as “hand turned near Austin”, including “handmade in Austin”.
export function endsWithOriginWord(text: string) {
  return /(?:made|crafted|carved|turned|built|manufactured)$/iu.test(text.trimEnd());
}

function budgetIn(term: string): { cents: number; keywords: string; certain: boolean; currencyOnly: boolean } | null {
  // "$50 or less" and "under $50 or less" describe the same ceiling.
  // Keep the original words when this is a range or another qualifier.
  if (CEILING_SUFFIX.test(term)) {
    if (/\b(?:over|above|at least|more than) \$/i.test(term) && !/\bno more than \$/i.test(term)) return null;
    term = ceilingWording(term);
  }
  // Browse filters a single item's USD price. Other totals and currencies stay literal.
  // Free shipping is a separate request. Retain the words in the text search.
  const costs = term.replace(/\bfree shipping\b/gi, "");
  if (OTHER_COSTS.test(costs)) return null;
  // A size can precede a budget. Never choose between competing ceilings.
  const prices = [...term.matchAll(PRICE_PHRASE)].filter((match) =>
    match[1] === "$" || !MEASUREMENT_AFTER.test(term.slice(match.index + match[0].length))
  );
  if (prices.length !== 1) return null;
  const [match] = prices;
  const hasDollarSign = match[1] === "$";
  const before = term.slice(0, match.index);
  if (!hasDollarSign && /\b(?:seats?|fits?|serves?|holds?|sleeps?|accommodates?)\s*$/i.test(before)) return null;
  const after = term.slice(match.index + match[0].length);
  if (before.includes("$") || after.includes("$") || PRICE_CONTINUATION.test(after)) return null;
  // A split amount like "$1 200" must never silently become a $1 ceiling.
  if (/^(?:\s+|[,.]\s*)\d/.test(after) && !(hasDollarSign && SIZE_AFTER_PRICE.test(after))) return null;
  // Do not silently turn "$50k" or "$40–60" into a lower ceiling.
  if (/^[\p{L}\p{N}]|^\s*[-–—+]/u.test(after)) return null;
  const cents = parseMoneyInputToCents(match[2].replace(/,/g, "") + (match[3] ?? ""), {
    maxCents: MAX_LISTING_PRICE_CENTS,
  });
  if (cents === null || cents === 0) return null;
  if (!hasDollarSign && cents <= OLDEST_AGE_PHRASE * 100 && AGE_WORDS.test(term)) return null;
  const certain = hasDollarSign || BUDGET_ENDS_HERE.test(after);
  // Keep the currency in names such as "USD coin holder" and "Bucks
  // County". A terminal unit, including before a city, belongs to the price.
  const named = /\p{L}/u.test(before);
  let rest = after;
  if (certain && !endsWithOriginWord(cleanSearchWords(before))) {
    rest = after.replace(/^\s+(?:dollars|bucks|usd)(?:\s+(?:each|apiece))?,?(?=$|\s+(?:in|near)\s)/i, "");
    if (named) rest = rest.replace(/^\s+(?:each|apiece),?(?=$|\s+(?:in|near)\s)/i, "");
    if (!before.trim()) rest = rest.replace(/^\s+dollars(?=\s+\p{L})/iu, "");
  }
  const currencyOnly = !before.trim() && rest !== after && !rest.trim();
  return { cents, keywords: before + " " + rest, certain, currencyOnly };
}

export function parseSmartSearch(raw: string, { allowFilterOnly = false } = {}): SmartSearch | null {
  const term = raw.replace(/\s+/g, " ").trim();
  const range = priceRangeIn(term);
  if (!range && !term.includes(" ")) return null;
  const wording = ceilingWording(term);
  const ambiguous = AMBIGUOUS.test(wording);
  if (ambiguous && !range) {
    // Preserve product alternatives before a dollar cap and independent
    // “no …” attributes. Keep negated or competing filters literal.
    const limit = [...wording.matchAll(PRICE_PHRASE)].find(match => match[1] === "$");
    if (!limit) return null;
    const before = wording.slice(0, limit.index).trim().replace(/(\p{L}) or (?=\p{L})/giu, "$1 ");
    const end = limit.index + limit[0].length;
    const after = wording.slice(end);
    // A positive availability phrase may immediately follow the price.
    // Leave competing, negated or repeated availability literal.
    const suffix = READY_PHRASE.exec(wording) ?? MADE_PHRASE.exec(wording);
    if (suffix && (suffix.index !== end || suffix[0] !== after)) return null;
    // An initial “No knots” can describe a following product. “No tables
    // under $400” has no separate product phrase, so leave it unfiltered.
    if (/^no .*\b(?:priced|costing|for|at|are|is)$/i.test(before)) return null;
    const product = before.replace(/^no (?!(?:price|budget|limit|cost)s?\b)[\p{L}-]+ (?=\p{L})/iu, "");
    const remaining = (product + " " + after).replace(/\bwith no (?!(?:price|budget|limit|cost)\b)(?=\p{L})/giu, "");
    if (AMBIGUOUS.test(remaining)) return null;
  }

  const ready = READY_PHRASE.test(term);
  const made = MADE_PHRASE.test(term);
  if (ready && made) return null;
  // An availability filter alone cannot express a requested shipping window.
  if (ready && /\bship (?:within|in|by)\b/i.test(term)) return null;
  const availability = ready ? READY_PHRASE : made ? MADE_PHRASE : null;

  const params = new URLSearchParams();
  const chips: string[] = [];
  const keywords = availability ? term.replace(availability, " ").trim() : term;
  let remaining = keywords;
  let explicitFilter = false;

  const wood = !ambiguous && WOODS.find((candidate) => new RegExp(`\\b${candidate}\\b`, "i").test(term));
  if (wood) chips.push(titleCase(wood));

  const category = !ambiguous && CATEGORY_WORDS.find(([, , pattern]) => pattern.test(term));
  if (category) {
    params.set("category", category[0]);
    chips.push(category[1]);
  }

  const budget = range ? null : budgetIn(keywords);
  const floor = range || budget || ambiguous ? null : minimumPriceIn(keywords);
  if (ambiguous && !range && !budget?.certain) return null;
  if (range) {
    params.set("min", (range.min / 100).toFixed(2).replace(/\.00$/, ""));
    params.set("max", (range.max / 100).toFixed(2).replace(/\.00$/, ""));
    const label = (cents: number) => formatCurrencyCents(cents, DEFAULT_CURRENCY).replace(/\.00$/, "");
    chips.push(label(range.min) + "–" + label(range.max));
    explicitFilter = true;
    remaining = range.keywords;
  } else if (floor) {
    params.set("min", (floor.min / 100).toFixed(2).replace(/\.00$/, ""));
    const label = formatCurrencyCents(floor.cents, DEFAULT_CURRENCY).replace(/\.00$/, "");
    chips.push((floor.inclusive ? "At least " : "Over ") + label);
    explicitFilter = true;
    remaining = floor.keywords;
  } else if (budget) {
    params.set("max", (budget.cents / 100).toFixed(2).replace(/\.00$/, ""));
    chips.push(`Up to ${formatCurrencyCents(budget.cents, DEFAULT_CURRENCY).replace(/\.00$/, "")}`);
    if (budget.certain) explicitFilter = true;
    remaining = budget.keywords;
  }

  if (availability) {
    params.set("type", ready ? "IN_STOCK" : "MADE_TO_ORDER");
    chips.push(ready ? "In stock" : "Made to order");
    explicitFilter = true;
  }

  const query = cleanSearchWords(remaining);
  // A named product with an explicit filter needs no guessed category.
  // A selected city or explicit currency can stand on its own. A bare
  // number such as "under 200" still needs a product.
  const hasContext = allowFilterOnly || budget?.currencyOnly || /\p{L}/u.test(query);
  if (!range && chips.length < 2 && !(explicitFilter && hasContext)) return null;
  if (query) params.set("q", query);
  const enterParams = new URLSearchParams(params);
  enterParams.delete("category");
  if (budget && !budget.certain) {
    // The row shows its guess as a chip. Enter shows nothing, so it keeps the words.
    enterParams.delete("max");
    enterParams.set("q", keywords.replace(/\s+/g, " ").trim());
  }
  return Object.freeze({
    chips: Object.freeze(chips),
    href: `/browse?${params.toString()}`,
    explicitFilter,
    enterHref: `/browse?${enterParams.toString()}`,
  });
}

export type HighlightPart = Readonly<{ text: string; match: boolean }>;

// Splits a label around the words the visitor typed, for bold matches.
export function highlightParts(text: string, query: string): HighlightPart[] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length >= 2)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (words.length === 0) return [{ text, match: false }];
  const pattern = new RegExp(`(${words.join("|")})`, "giu");
  return text
    .split(pattern)
    .filter((part) => part.length > 0)
    .map((part) => ({ text: part, match: words.some((word) => new RegExp(`^${word}$`, "iu").test(part)) }));
}

// Whether a "/" press should move focus to the search box. Typing "/" in a
// field or using it with a browser shortcut must keep working.
export function isSearchShortcut(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  target: EventTarget | null;
}): boolean {
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return false;
  const target = event.target as { tagName?: unknown; isContentEditable?: unknown } | null;
  const tag = typeof target?.tagName === "string" ? target.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return false;
  return target?.isContentEditable !== true;
}
