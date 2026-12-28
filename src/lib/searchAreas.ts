import { MAX_LISTING_PRICE_CENTS } from "./listingPrice.ts";
import { parseMoneyInputToCents } from "./money.ts";
import { endsWithOriginWord, parseSmartSearch } from "./smartSearch.ts";
import { normalizeUsState } from "./usStates.ts";
import { formatCityState } from "./locationDisplay.ts";
import { SEARCH_SUGGESTION_QUERY_MAX_CHARS } from "./searchSuggestionState.ts";

export const RADIUS_OPTIONS = ["10", "25", "50", "100"];

export type Area = Readonly<{ slug: string; name: string; state: string; lat: number; lng: number }>;
type Choice = Readonly<{ original: string; words: string; slug: string; label: string }>;
const key = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

// Only expose the public city label, slug and rounded center. An ambiguous
// slug or indistinguishable label must never route to an arbitrary city.
export function publicAreas(input: unknown): Area[] {
  if (!Array.isArray(input)) return [];
  const slugs = new Map<string, number>();
  const labels = new Map<string, number>();
  const areas: Area[] = [];
  for (const row of input) {
    if (!row || typeof row.slug !== "string" || !row.slug.trim() ||
        typeof row.name !== "string" || !row.name.trim() || typeof row.state !== "string" ||
        !Number.isFinite(row.lat) || Math.abs(row.lat) > 90 ||
        !Number.isFinite(row.lng) || Math.abs(row.lng) > 180) continue;
    const state = normalizeUsState(row.state);
    if (!state) continue;
    const label = key(formatCityState(row.name, state));
    slugs.set(row.slug, (slugs.get(row.slug) ?? 0) + 1);
    labels.set(label, (labels.get(label) ?? 0) + 1);
    areas.push({
      slug: row.slug, name: row.name.trim(), state,
      lat: Number(row.lat.toFixed(2)), lng: Number(row.lng.toFixed(2)),
    });
  }
  return areas.filter(area =>
    slugs.get(area.slug) === 1 && labels.get(key(formatCityState(area.name, area.state))) === 1);
}

export function areaRequest(raw: string, applied?: URLSearchParams) {
  const text = raw.normalize("NFKC").trim();
  if (Array.from(text).length > SEARCH_SUGGESTION_QUERY_MAX_CHARS || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const found = /^(?:(.+)\s+)?(?:in|near)\s+([^,]+?)(?:\s*,\s*([^,]+))?$/iu.exec(text);
  if (!found) return null;
  const words = found[1]?.trim() ?? "";
  if ((words && !/[\p{L}\p{N}]/u.test(words)) || endsWithOriginWord(words)) return null;
  // Only a terminal availability filter can contain "ship" here. Keep
  // words intact for the explicit city choice, including its stock filter.
  const product = words.replace(/(?:^|\s)ready[ -]to[ -]ship$/iu, "").trim();
  if (product !== words && (endsWithOriginWord(product)
      || !parseSmartSearch(words, { allowFilterOnly: true })?.explicitFilter)) return null;
  if (/\b(?:ship(?:s|ped|ping)?|deliver(?:s|ed|y)?|pick[ -]?up)\b/iu.test(product)) return null;
  // Ignore one standalone “in-stock” or extra-spaced “in stock” only when
  // Smart Search applies it. Keep the original words for the selected city.
  const withoutStock = words.replace(/(?:^|\s)in(?:-|\s{2,})stock(?![\p{L}\p{N}_-])/iu, " ");
  if (withoutStock !== words && (product !== words || /\bin stock\b/i.test(withoutStock)
      || endsWithOriginWord(withoutStock) || areaSearchParams(words).get("type") !== "IN_STOCK")) return null;
  // “48 in. wide in Austin” has one city. Ignore the unit for this check.
  const locationText = withoutStock.replace(/\b\d+(?:\.\d+)?\s+in\.?(?=\s+(?:wide|tall|long|high|deep)\b)/gi, "inches");
  if (/\b(?:not|except|outside|without|near|in(?! stock\b))\b/i.test(locationText)) return null;
  // An accepted product alternative or "$X or less" can precede a city.
  // Keep unresolved alternatives out of the nearby choices.
  if (!words || (/\bor\b/i.test(words) && !parseSmartSearch(words, { allowFilterOnly: true })?.explicitFilter)) {
    // Enter may have moved the only filter out of q. Only the Browse filters
    // has an explicit city and the remaining filters to verify this case.
    if (!applied) return null;
    const prices = applied.getAll("max");
    const types = applied.getAll("type");
    const capped = prices.length === 1 && (parseMoneyInputToCents(prices[0], { maxCents: MAX_LISTING_PRICE_CENTS }) ?? 0) > 0;
    const hasType = types.length === 1 && (types[0] === "IN_STOCK" || types[0] === "MADE_TO_ORDER");
    if (!words && !capped && !hasType) return null;
    if (words && (!capped || !/^\p{L}+\s+or\s+\p{L}+$/iu.test(words))) return null;
  }
  const place = key(found[2]);
  const qualifier = normalizeUsState(found[3]);
  if (!place || place === "stock" || (found[3] && !qualifier)) return null;
  return { words, place, qualifier };
}

export function areaChoices(raw: string, catalog: readonly Area[], applied?: URLSearchParams): Choice[] {
  const request = areaRequest(raw, applied);
  if (!request) return [];
  const { words, place, qualifier } = request;
  const options: Choice[] = [];
  for (const area of publicAreas(catalog)) {
    const name = key(area.name);
    const matches = qualifier ? place === name && area.state === qualifier :
      place === name || (place.startsWith(name + " ") && normalizeUsState(place.slice(name.length + 1)) === area.state);
    if (!matches) continue;
    const label = "Shops within 50 mi of " + formatCityState(area.name, area.state);
    options.push({ original: raw, words, slug: area.slug, label });
  }
  return options;
}

export function areaParams(area: Area) {
  return { lat: area.lat.toFixed(2), lng: area.lng.toFixed(2), radius: "50", area: area.slug };
}

function areaSearchParams(words: string) {
  const smart = parseSmartSearch(words, { allowFilterOnly: true });
  return smart?.explicitFilter
    ? new URL(smart.enterHref, "https://browse.invalid").searchParams
    : new URLSearchParams({ q: words });
}

export type CityHint = Readonly<{ area: Area; query: string; label: string }>;

// Enter can beat the city suggestions. If the buyer then picks that city
// on Browse, use the same search terms without replacing any pending filters.
export function browseAreaChanges(pending: string, area: Area): Record<string, string | null> {
  const location = areaParams(area);
  const current = new URLSearchParams(pending);
  const queries = current.getAll("q");
  if (queries.length !== 1) return location;
  const [choice] = areaChoices(queries[0], [area], current);
  if (!choice) return location;

  const typed = areaSearchParams(choice.words);
  if (((typed.has("min") || typed.has("max")) && (current.has("min") || current.has("max")))
    || (typed.has("type") && (current.has("type") || current.has("ships")))) {
    return { ...location, q: choice.words };
  }
  const changes: Record<string, string | null> = { ...location, q: typed.get("q") };
  for (const key of ["min", "max", "type"]) {
    if (typed.has(key)) changes[key] = typed.get(key);
  }
  if (!changes.q && current.get("sort") === "relevant") changes.sort = null;
  return changes;
}

// Only after an explicit selection. Start fresh with Enter's typed filters,
// without inferring a category or saving the location in Recent Searches.
export function selectedAreaHref(raw: string, picked: Choice | null, catalog: readonly Area[]): string | null {
  if (!picked || raw !== picked.original) return null;
  const choice = areaChoices(raw, catalog).find(row => row.slug === picked.slug && row.label === picked.label);
  const area = catalog.find(row => row.slug === choice?.slug);
  if (!choice || !area) return null;
  const query = areaSearchParams(choice.words);
  for (const [key, value] of Object.entries(areaParams(area))) query.set(key, value);
  return "/browse?" + query.toString();
}
