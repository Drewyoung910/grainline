// Searches the visitor ran on this device, shown when the search box opens.
// Stored in the browser only and cleared on sign-out or a user switch through
// clearSignedOutLocalAccountState(), because a search can be personal.
const STORAGE_KEY = "grainline:recent-searches";
export const MAX_RECENT_SEARCHES = 5;
// The header search box accepts 200 characters; keep the whole search so a
// recall runs what was searched, not a shortened copy. The menu row clips
// the label for display.
const MAX_RECENT_SEARCH_LENGTH = 200;
const MAX_RECENT_SEARCH_HREF_LENGTH = 2000;

// term is what was searched; href is where that search went (a plain
// search, or the smart-filter row the visitor chose). Older entries stored
// only the term and have no href; recalling those reruns the term.
export type RecentSearch = { term: string; href: string | null };

export type RecentSearchStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function resolveStorage(storage?: RecentSearchStorage | null): RecentSearchStorage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function normalizeTerm(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const entry = value.replace(/\s+/g, " ").trim();
  if (!entry) return null;
  return Array.from(entry).slice(0, MAX_RECENT_SEARCH_LENGTH).join("");
}

// Only Browse destinations are replayed; anything else in storage falls back
// to rerunning the term.
function normalizeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length > MAX_RECENT_SEARCH_HREF_LENGTH) return null;
  if (!/^\/browse(?:\?[^\s#]*)?$/.test(value)) return null;

  // Only destinations the current header can generate belong in its history.
  // Reject inherited Browse state such as location, paging, sorting or tags.
  const params = new URL(value, "https://browse.invalid").searchParams;
  const allowed = new Set(["q", "category", "max", "type"]);
  if (params.has("max")) allowed.add("min");
  for (const key of params.keys()) {
    if (!allowed.delete(key)) return null;
  }
  return value;
}

function normalizeEntry(value: unknown): RecentSearch | null {
  if (typeof value === "string") {
    const term = normalizeTerm(value);
    return term ? { term, href: null } : null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const term = normalizeTerm(record.term);
  return term ? { term, href: normalizeHref(record.href) } : null;
}

function normalizeList(values: unknown[]): RecentSearch[] {
  const seen = new Set<string>();
  const list: RecentSearch[] = [];
  for (const value of values) {
    const entry = normalizeEntry(value);
    if (!entry || seen.has(entry.term.toLowerCase())) continue;
    seen.add(entry.term.toLowerCase());
    list.push(entry);
    if (list.length === MAX_RECENT_SEARCHES) break;
  }
  return list;
}

export function loadRecentSearches(storage?: RecentSearchStorage | null): RecentSearch[] {
  try {
    const raw = resolveStorage(storage)?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeList(parsed) : [];
  } catch {
    return [];
  }
}

// Newest first. Searching for something already listed moves it to the front
// with the destination of this latest search.
export function rememberRecentSearch(
  term: string,
  href: string | null = null,
  storage?: RecentSearchStorage | null,
): RecentSearch[] {
  const next = normalizeList([{ term, href }, ...loadRecentSearches(storage)]);
  try {
    resolveStorage(storage)?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Private windows and full storage: search still works without history.
  }
  return next;
}

export function clearRecentSearches(storage?: RecentSearchStorage | null): void {
  try {
    resolveStorage(storage)?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}
