"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { confirmDraftNavigation } from "@/hooks/useUnsavedChangesGuard";
import SearchParamsListener from "@/components/SearchParamsListener";
import { BookOpen, Clock, Grid, Search, Sparkles, Store, X } from "@/components/icons";
import MediaImage from "@/components/MediaImage";
import { safeInternalPath } from "@/lib/internalReturnUrl";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "@/lib/localAccountState";
import { canSuggest, readSuggestionJson } from "@/lib/searchSuggestionState";
import { areaChoices, areaRequest, publicAreas, selectedAreaHref, type Area } from "@/lib/searchAreas";
import { CATEGORY_LABELS, normalizeBrowseCategory } from "@/lib/categories";
import { browsePriceRangeError } from "@/lib/browsePriceInput";
import { browsePhraseContext, normalizeSearchQueryParameter } from "@/lib/queryParams";
import { isPublicCatalogTagCandidate } from "@/lib/listingPublicCatalogFilter";
import {
  clearRecentSearches,
  loadRecentSearches,
  rememberRecentSearch,
  type RecentSearch,
} from "@/lib/recentSearches";
import {
  humanizeSearchTag,
  isExactMakerName,
} from "@/lib/searchSuggestionResults";
import {
  phraseCompletions,
  menuPhraseFamily,
  popularSearchPresentation,
  searchSuggestionPhase,
} from "@/lib/searchSuggestionPresentation";
import {
  highlightParts,
  isSearchShortcut,
  parseSmartSearch,
  type SmartSearch,
} from "@/lib/smartSearch";

type BlogResult = {
  slug: string;
  title: string;
  coverImageUrl?: string | null;
  readingTimeMinutes?: number | null;
};
type CategoryResult = { value: string; label: string };
type SuggestionsResponse = {
  items?: unknown;
  areas?: unknown;
  blogs?: BlogResult[];
  categories?: CategoryResult[];
};
type HeaderItem = { type: "search" | "maker" | "tag"; label: string; href: string };
type SuggestionSection = "Suggestions" | "Makers" | "Matching makers";
type SearchOption =
  | { kind: "recent"; key: string; section: "Recent"; label: string; href: string | null; filters: string }
  | { kind: "clearRecent"; key: string; section: "Recent"; label: string }
  | { kind: "area"; key: string; section: "Search"; label: string; href: string }
  | { kind: "smart"; key: string; section: "Search"; label: string; smart: SmartSearch }
  | { kind: "tag"; key: string; section: "Recommended searches" | "Suggestions"; label: string; href?: string; phrase?: string }
  | { kind: "category"; key: string; section: "Categories"; value: string; label: string }
  | { kind: "item"; key: string; section: SuggestionSection; item: HeaderItem; label: string }
  | {
      kind: "blog";
      key: string;
      section: "Stories";
      slug: string;
      label: string;
      coverImageUrl?: string | null;
      readingTimeMinutes?: number | null;
    }
  | { kind: "query"; key: string; section: "Search"; label: string };
const MAX_SEARCH_QUERY_LENGTH = 200;
const FALLBACK_POPULAR_SEARCHES = ["furniture", "kitchen", "decor", "gifts", "woodworking"];

function normalizeSearchQuery(query: string): string {
  return query.trim().slice(0, MAX_SEARCH_QUERY_LENGTH);
}

function browseSearchUrl(query: string): string {
  const normalized = normalizeSearchQuery(query);
  return normalized ? `/browse?q=${encodeURIComponent(normalized)}` : "/browse";
}

// Keep constraints visible in both the menu and recent searches. Only use
// Enter's explicit filters, never the Smart row's inferred category or the
// previous Browse page's filters.
function filteredLabel(label: string, params: URLSearchParams): string {
  const min = params.get("min");
  const max = params.get("max");
  const type = params.get("type");
  const price = min && max ? `$${min}–$${max}` : max ? `up to $${max}` : "";
  const availability = type === "IN_STOCK" ? "in stock" : type === "MADE_TO_ORDER" ? "made to order" : "";
  return [label, price, availability].filter(Boolean).join(" ");
}

// Two identical phrases can lead to different results. Describe the saved
// filters without reinterpreting the shopper's words as a new Smart search.
function recentFilters(href: string | null) {
  if (!href) return "";
  const params = new URL(href, "https://browse.invalid").searchParams;
  const category = normalizeBrowseCategory(params.get("category"));
  const min = params.get("min") ?? "";
  const max = params.get("max") ?? "";
  if ([min, max].some(value => value && !/^\d{1,6}(?:\.\d{1,2})?$/.test(value)) || browsePriceRangeError(min, max)) {
    params.delete("min");
    params.delete("max");
  }
  return [category && CATEGORY_LABELS[category], filteredLabel("", params)].filter(Boolean).join(" · ");
}

function phraseOption(phrase: string, filters: URLSearchParams | null): SearchOption {
  const row = { kind: "tag", key: "phrase:" + phrase, section: "Suggestions", label: phrase } as const;
  if (!filters) return row;
  const params = new URLSearchParams(filters);
  params.set("q", phrase);
  return { ...row, phrase, label: filteredLabel(phrase, params), href: `/browse?${params}` };
}

// Try the displayed prefix first. Only a unique alternate spelling can add
// a local category choice. Keep the original words for every text search.
function localCategories(prefix: string, allowOmission: boolean) {
  const entries = Object.entries(CATEGORY_LABELS);
  const direct = entries.filter(([, label]) => label.toLowerCase().startsWith(prefix));
  if (direct.length) return direct;

  const text = prefix.normalize("NFC").replace(/\p{Script=Latin}/gu, letter => letter.normalize("NFD").replace(/\p{M}/gu, ""));
  if (!/^[a-z]+(?:(?: |-| *& *| and )[a-z]+)?$/.test(text)) return [];
  const spaced = text.replace(/ *& *| and |-/g, " ");
  const matches = entries.filter(([, label]) => {
    const words = label.toLowerCase().split(" & ");
    return words.join(" ").startsWith(spaced) || words.join("") === text || words.join("and") === text;
  });
  if (matches.length) return matches.length === 1 ? matches : [];

  // Offer a department only. Product words, tags and maker names never
  // supply spellings. Keep both ends of a single public label intact.
  if (!allowOmission || !/^[a-z]{5,}$/.test(prefix)) return [];
  const nearby = entries.filter(([, label]) => {
    const word = label.toLowerCase();
    if (word.length !== prefix.length + 1 || !/^[a-z]+$/.test(word)) return false;
    for (let i = 1; i < word.length - 1; i++) {
      if (word.slice(0, i) + word.slice(i + 1) === prefix) return true;
    }
    return false;
  });
  return nearby.length === 1 ? nearby : [];
}

function browseCategoryUrl(category: string, filters: URLSearchParams | null): string {
  const params = new URLSearchParams(filters ?? {});
  params.delete("q");
  params.set("category", category);
  return `/browse?${params}`;
}

function blogPostPath(slug: string): string {
  return `/blog/${encodeURIComponent(slug)}`;
}

// Typed suggestions render grouped by section, in this order.
const ITEM_SECTIONS: Record<HeaderItem["type"], SuggestionSection> = {
  search: "Suggestions",
  maker: "Makers",
  tag: "Suggestions",
};
// Tags join the same ranked pool as local completions.
const ITEM_SECTION_ORDER = ["search", "maker"] as const;

function isSuggestionItem(value: unknown): value is HeaderItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    (item.type === "search" || item.type === "maker" || item.type === "tag")
    && typeof item.label === "string"
    && item.label.trim().length > 0
    && typeof item.href === "string"
    && (item.type !== "maker" || item.href.startsWith("/seller/"))
  );
}

function suggestionItems(value: unknown): HeaderItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isSuggestionItem).map(({ type, label, href }) => ({ type, label, href }));
}

// Bold the words the visitor typed. These are plain text nodes, never
// injected markup.
function HighlightedText({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightParts(text, query).map((part, index) =>
        part.match ? (
          <mark key={index} className="bg-transparent font-semibold text-inherit">{part.text}</mark>
        ) : (
          <React.Fragment key={index}>{part.text}</React.Fragment>
        ),
      )}
    </>
  );
}

function SuggestionThumb({ src, fallback }: { src?: string | null; fallback: React.ReactNode }) {
  return (
    <span className="relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[#EFEAE0] text-neutral-500">
      {fallback}
      {src && (
        <MediaImage
          src={src}
          alt=""
          width={40}
          height={40}
          loading="lazy"
          decoding="async"
          className="absolute inset-0 size-10 object-cover"
          fallbackClassName="hidden"
        />
      )}
    </span>
  );
}

// "glass" sits on the homepage photo while the header is clear; "solid" is
// every other state. Either way the box turns solid white while focused, and
// the suggestions panel is always solid so it reads over any background.
export type SearchBarTone = "glass" | "solid";

// Word widths for the recommendation skeleton (one per loaded row).
const SEARCH_SKELETON_WIDTHS = ["5.5rem", "4rem", "3.5rem", "4.75rem", "4rem", "3.25rem", "2rem", "3.5rem"] as const;

// How long the suggestions keep their entrance stagger after the panel opens.
// Later result updates swap in place, so typing never replays the animation.
const SUGGESTION_STAGGER_MS = 520;
const SUGGESTION_DEBOUNCE_MS = 150;

// Both search bars share a page. Its previous results can stay visible while
// Browse commits the next URL, even before either bar has opened.
const pagePhraseOwners = new WeakMap<HTMLElement, {
  value: string;
  route: string | null;
  retired?: ReadonlySet<string> | null;
}>();
const pageWords = (value: string) => value.split("|").filter(Boolean).slice(0, 32);
const pagePhraseSelector = "main[data-search-phrases]";

function visiblePagePhrases() {
  const { pathname, search } = window.location;
  const route = pathname + search;
  const params = new URLSearchParams(search);
  const expected = pathname === "/browse"
    ? browsePhraseContext(normalizeSearchQueryParameter(params.get("q"), MAX_SEARCH_QUERY_LENGTH), params)
    : pathname === "/" ? "home" : null;

  for (const page of document.querySelectorAll<HTMLElement>(pagePhraseSelector)) {
    const { searchContext: context, searchPhrases: value } = page.dataset;
    if (value === undefined || (context !== undefined && context !== expected)) continue;
    if (!page.getClientRects().length) continue;
    // A matching query can also come from a request started before a
    // reset. Reordering or adding words does not refresh the old ones.
    const prior = pagePhraseOwners.get(page);
    if (prior?.value === value && (prior.route === null ||
      (context === undefined && prior.route !== route))) continue;
    const retired = prior?.retired;
    if (retired === null) continue;
    const words = pageWords(value).filter(word => !retired?.has(menuPhraseFamily(word)));
    if (retired && !words.length) continue;
    pagePhraseOwners.set(page, { value, route, retired });
    return words;
  }
  return null;
}

// Keep the first readable spelling in server order. A second number form
// keeps its place only when it costs no other product family a slot.
function recommendedLabels(labels: string[]): string[] {
  const limit = 8;
  const unique = new Map<string, string>();
  for (const label of labels) {
    const text = humanizeSearchTag(label);
    const key = text.normalize("NFC").toLowerCase();
    if (key && !unique.has(key)) unique.set(key, text);
  }
  const tags = [...unique.values()];
  if (tags.length <= limit) return tags;

  const families = tags.map(menuPhraseFamily);
  const remaining = new Set(families);
  const shown: string[] = [];
  for (const [i, family] of families.entries()) {
    const first = remaining.delete(family);
    if (!first && remaining.size >= limit - shown.length) continue;
    shown.push(tags[i]);
    if (shown.length === limit) break;
  }
  return shown;
}

type SearchRecommendations = Readonly<{
  tags: string[];
  expiresAt: number;
}>;

// The desktop header search is mounted even at phone widths, so let it warm
// the same recommendation request the mobile search will consume later. A
// module-level promise prevents duplicate requests and, importantly, does not
// paint fallback rows before replacing them with a different live set.
let searchRecommendationCache: SearchRecommendations | null = null;
let searchRecommendationRequest: Promise<SearchRecommendations> | null = null;
let searchRecommendationGeneration = 0;

function resetSharedSearchRecommendations() {
  // An account change or block can arrive before the page refresh.
  for (const page of document.querySelectorAll<HTMLElement>(pagePhraseSelector)) {
    const prior = pagePhraseOwners.get(page);
    if (prior?.retired === null) continue;
    const value = page.dataset.searchPhrases ?? "";
    const retired = new Set(prior?.retired);
    for (const word of [...pageWords(prior?.value ?? ""), ...pageWords(value)]) {
      retired.add(menuPhraseFamily(word));
    }
    // Bound retained state to one menu vocabulary. After overflow, wait
    // for a replacement node rather than evicting an older protection.
    pagePhraseOwners.set(page, { value, route: null, retired: retired.size <= 32 ? retired : null });
  }
  searchRecommendationGeneration += 1;
  searchRecommendationCache = null;
  searchRecommendationRequest = null;
}

// Match the public tag cache's one-hour interval. Only check on demand.
function currentSearchRecommendations() {
  return searchRecommendationCache && searchRecommendationCache.expiresAt > Date.now()
    ? searchRecommendationCache : null;
}

function loadSharedSearchRecommendations(): Promise<SearchRecommendations> {
  const current = currentSearchRecommendations();
  if (current) return Promise.resolve(current);
  if (searchRecommendationRequest) return searchRecommendationRequest;

  const generation = searchRecommendationGeneration;
  const request = readSuggestionJson<{ tags?: unknown }>("/api/search/popular-tags?scope=header")
    .then((data): SearchRecommendations => {
      if (generation !== searchRecommendationGeneration || !Array.isArray(data?.tags)) {
        return { tags: [], expiresAt: 0 };
      }
      const tags = data.tags.filter(isPublicCatalogTagCandidate).slice(0, 200);
      searchRecommendationCache = { tags, expiresAt: Date.now() + 3_600_000 };
      return searchRecommendationCache;
    }, () => ({ tags: [], expiresAt: 0 }))
    .finally(() => {
      if (searchRecommendationRequest === request) searchRecommendationRequest = null;
    });

  searchRecommendationRequest = request;
  return request;
}

function searchOptionLabel(option: SearchOption): string | undefined {
  if (option.kind === "recent") return [`Recent search for ${option.label}`, option.filters].filter(Boolean).join(", ");
  if (option.kind === "tag") return `Search for ${humanizeSearchTag(option.label)}`;
  if (option.kind === "category") return `Browse ${option.label}`;
  if (option.kind !== "item") return undefined;
  const { item } = option;
  if (item.type === "maker") return `View maker ${item.label}`;
  return `Search for ${item.label}`;
}

// Emphasize only a direct continuation. Keep the original label, including
// any typed limits, and never put a style boundary inside a visible character.
const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", { granularity: "grapheme" }) : null;

function completionLabel(label: string, query: string, phrase = label) {
  const prefix = humanizeSearchTag(query).replace(/\s+/gu, " ");
  const end = prefix.length;
  if (!end || end >= phrase.length || !label.startsWith(phrase)
    || phrase.slice(0, end).toLowerCase() !== prefix.toLowerCase()
    || graphemes?.segment(phrase).containing(end)?.index !== end) return label;
  return (
    <>
      {label.slice(0, end)}
      <span className="font-semibold">{label.slice(end, phrase.length)}</span>
      {label.slice(phrase.length)}
    </>
  );
}

function SearchOptionContent({ option, query }: { option: SearchOption; query: string }) {
  switch (option.kind) {
    case "area":
      return (
        <>
          <Store size={14} className="shrink-0 text-neutral-500" />
          <span>{option.label}</span>
        </>
      );
    case "smart":
      return (
        <>
          <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-neutral-500">
            <Sparkles size={14} className="text-[#2C1F1A]" />
            Smart search
          </span>
          <span className="flex flex-wrap gap-1.5">
            {option.smart.chips.map((chip) => (
              <span key={chip} className="rounded-full bg-[#2C1F1A] px-3 py-1 text-[13px] text-[#FBF8F3]">
                {chip}
              </span>
            ))}
          </span>
        </>
      );
    case "recent":
      return (
        <>
          <Clock size={14} className="shrink-0 text-neutral-500" />
          <span className="min-w-0">
            <span className="block truncate">{option.label}</span>
            {option.filters && <span className="block wrap-anywhere text-xs text-neutral-600">{option.filters}</span>}
          </span>
        </>
      );
    case "clearRecent":
      return (
        <>
          <X size={14} className="shrink-0 text-neutral-400" />
          <span className="min-w-0 truncate text-sm text-neutral-500">{option.label}</span>
        </>
      );
    case "tag":
      return (
        <>
          <Search size={14} className="shrink-0 text-neutral-500" />
          <span className={option.href ? "min-w-0 break-words" : "min-w-0 truncate"}>
            {completionLabel(humanizeSearchTag(option.label), query, option.phrase)}
          </span>
        </>
      );
    case "query":
      return (
        <>
          <Search size={14} className="shrink-0 text-neutral-500" />
          <span className="min-w-0 truncate">{`Search for “${option.label}”`}</span>
        </>
      );
    case "category":
      return (
        <>
          <Grid size={14} className="shrink-0 text-neutral-500" />
          <span className="min-w-0 break-words"><HighlightedText text={option.label} query={query} /></span>
        </>
      );
    case "blog":
      return (
        <>
          <SuggestionThumb src={option.coverImageUrl} fallback={<BookOpen size={14} />} />
          <span className="min-w-0 flex-1">
            <span className="block truncate"><HighlightedText text={option.label} query={query} /></span>
            {option.readingTimeMinutes ? (
              <span className="block truncate text-[13px] text-neutral-500">{option.readingTimeMinutes} min read</span>
            ) : null}
          </span>
        </>
      );
    case "item": {
      const { item } = option;
      return (
        <>
          {item.type === "maker" && <Store size={14} className="shrink-0 text-neutral-500" />}
          {item.type === "search" && <Search size={14} className="shrink-0 text-neutral-500" />}
          <span className="min-w-0 truncate"><HighlightedText text={option.label} query={query} /></span>
        </>
      );
    }
  }
}

function useSearchListbox(query: string, activeOptionId: string | undefined) {
  const listRef = React.useRef<HTMLUListElement>(null);
  React.useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [query]);

  // A shorter panel can hide the same active row without changing its ID.
  // Let CSS size the panel and scroll only the list, leaving focus in the input.
  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !activeOptionId) return;
    const reveal = () => {
      const selected = list.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!selected) return;
      const top = selected.offsetTop;
      const bottom = top + selected.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    };
    reveal();
    if (!window.ResizeObserver) return;
    const observer = new window.ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeOptionId]);
  return listRef;
}

export default function SearchBar({
  autoFocus = false,
  tone = "solid",
  onNavigate,
}: {
  autoFocus?: boolean;
  tone?: SearchBarTone;
  onNavigate?: () => void;
}) {
  const glass = tone === "glass";
  const router = useRouter();
  const pathname = usePathname();
  // Read through SearchParamsListener so the header around this search bar
  // still renders on the server (see that component). Empty until mounted.
  // The phone search is only ever created by a tap, so it reads the address
  // straight away. Learning it a moment later looked like a page change and
  // closed the suggestions as soon as they opened.
  // The pathname can change before the listener reports the new query.
  // Never treat a previous page's local q (such as Messages) as a Browse search.
  const [reported, setReported] = React.useState(() => ({
    pathname,
    query: autoFocus && typeof window !== "undefined" && window.location.pathname === pathname
      ? new URLSearchParams(window.location.search).toString()
      : "",
  }));
  const setSearchQuery = React.useCallback((query: string) => {
    setReported(previous => previous.pathname === pathname && previous.query === query
      ? previous
      : { pathname, query });
  }, [pathname]);
  const awaitingBrowse = pathname === "/browse" && reported.pathname !== pathname;
  React.useEffect(() => {
    // During a route change the query listener may still be suspended. After
    // commit, use the current Browse address so typing and Clear work at once.
    if (awaitingBrowse && window.location.pathname === pathname) {
      setSearchQuery(new URLSearchParams(window.location.search).toString());
    }
  }, [awaitingBrowse, pathname, setSearchQuery]);
  const searchQuery = reported.pathname === pathname ? reported.query : "";
  const searchParams = React.useMemo(() => new URLSearchParams(searchQuery), [searchQuery]);
  const reactId = React.useId();
  const searchInputId = `${reactId}-site-search-input`;
  const searchListboxId = `${reactId}-site-search-listbox`;

  const [value, setValue] = React.useState(
    pathname === "/browse" ? (searchParams.get("q") ?? "") : "",
  );
  const [areas, setAreas] = React.useState<Area[]>([]);
  const [items, setItems] = React.useState<HeaderItem[]>([]);
  const [blogs, setBlogs] = React.useState<BlogResult[]>([]);
  const [categories, setCategories] = React.useState<CategoryResult[]>([]);
  // The query these remote results belong to. Keeping it separate from the
  // input prevents old categories/results from flashing while a newer query
  // is debouncing or in flight.
  const [resolvedQuery, setResolvedQuery] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);
  const [activeKey, setActiveKey] = React.useState<string | null>(null);
  // Touch browsers send mousedown after finger-up. Keep the pressed menu
  // still while new answers arrive, without choosing a row on scroll.
  const [press, setPress] = React.useState<{
    key: string;
    rows: SearchOption[];
    waiting: boolean;
    released: boolean;
  } | "cancelled" | null>(null);
  const held = press === "cancelled" ? null : press;
  const cancelPress = React.useCallback(() => {
    // Ignore a trailing mousedown even if a replacement row is under it.
    setPress(current => current && "cancelled");
  }, []);
  React.useEffect(() => {
    // Some gestures (e.g. a long press) never produce a mouse event.
    if (!held?.released) return;
    const timer = window.setTimeout(cancelPress, 700);
    return () => window.clearTimeout(timer);
  }, [held, cancelPress]);
  const [popularTags, setPopularTags] = React.useState<string[]>([]);
  const [popularLoaded, setPopularLoaded] = React.useState(false);
  const [recentSearches, setRecentSearches] = React.useState<RecentSearch[]>([]);
  // null means the page has not been read yet. An empty list also covers
  // explicit account and block resets, which must stay empty while open.
  const [pagePhrases, setPagePhrases] = React.useState<string[] | null>(null);
  const popularLoadedRef = React.useRef<SearchRecommendations | null>(null);
  const popularLoadingRef = React.useRef(false);
  const popularLoadIdRef = React.useRef(0);
  const [closing, setClosing] = React.useState(false);
  // True only for the first moment after the panel opens, so the entrance
  // stagger plays once instead of on every keystroke.
  const [staggerItems, setStaggerItems] = React.useState(false);
  const staggerTimerRef = React.useRef<number | null>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const debounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const suggestionsAbortRef = React.useRef<AbortController | null>(null);
  const suggestionsRequestRef = React.useRef(0);
  const closeTimerRef = React.useRef<number | null>(null);
  // Mirror of open/closing for stable callbacks registered with [] deps.
  const dropdownStateRef = React.useRef({ open: false, closing: false });
  dropdownStateRef.current = { open, closing };

  // Animated open/close matching the header popovers: close renders one
  // last frame with the -out animation, then unmounts after the timer.
  const openDropdown = React.useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    const wasVisible = dropdownStateRef.current.open && !dropdownStateRef.current.closing;
    let openingPhrases: string[] = [];
    if (!wasVisible) {
      // Read on every open: another search box on the page may have added a
      // query, and storage is unavailable during the server render.
      setRecentSearches(loadRecentSearches());
      const visible = visiblePagePhrases();
      setPagePhrases(visible);
      openingPhrases = visible ?? [];
      if (staggerTimerRef.current !== null) window.clearTimeout(staggerTimerRef.current);
      setStaggerItems(true);
      staggerTimerRef.current = window.setTimeout(() => {
        setStaggerItems(false);
        staggerTimerRef.current = null;
      }, SUGGESTION_STAGGER_MS);
    }
    setClosing(false);
    setOpen(true);
    return openingPhrases;
  }, []);

  const cancelSuggestions = React.useCallback(() => {
    cancelPress();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    suggestionsAbortRef.current?.abort();
    suggestionsRequestRef.current += 1;
  }, [cancelPress]);

  const closeDropdown = React.useCallback(() => {
    // An answer still on its way must not reopen the panel over the page.
    cancelSuggestions();
    const state = dropdownStateRef.current;
    if (!state.open || state.closing) return;
    // The rows remain mounted for the fade, but Escape ends selection now.
    setActiveKey(null);
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      setClosing(false);
      closeTimerRef.current = null;
    }, 140);
  }, [cancelSuggestions]);

  const hasItems = areas.length > 0 || items.length > 0 || blogs.length > 0 || categories.length > 0;
  const query = normalizeSearchQuery(value);
  const smartSearch = React.useMemo(() => parseSmartSearch(query), [query]);
  // The header does not look up listings, so it cannot claim there are no matches.
  const suggestionPhase = searchSuggestionPhase({ query, resolvedQuery, hasItems, noMatches: false });
  const waitingForResults = suggestionPhase === "waiting";
  const hasCurrentItems = suggestionPhase === "results";
  const typedFilters = React.useMemo(() => smartSearch?.explicitFilter
    ? new URL(smartSearch.enterHref, "https://browse.invalid").searchParams
    : null, [smartSearch]);
  const catalogTags = React.useMemo(() => {
    if (typedFilters || !hasCurrentItems) return popularTags;
    return [...popularTags, ...items.filter(item => item.type === "tag").map(item => item.label)];
  }, [hasCurrentItems, items, popularTags, typedFilters]);

  // Only the marketplace browse route owns the global search query. Other
  // pages also use `q` for local filters (for example the messages inbox),
  // and those route-local values must never populate the header search.
  // A route change the search didn't make itself (Back, Forward, a link)
  // closes the panel and drops its pending answer and old rows, so they
  // can't reappear over the new page. On Browse, a shopper can already be
  // typing the next search when the previous one reaches the address bar.
  const editedRef = React.useRef(false);
  const ownNavigationRef = React.useRef<{ key: string; keepInput: boolean; href: string } | null>(null);
  const routeKey = `${pathname}?${searchParams.toString()}`;
  const lastRouteKeyRef = React.useRef(routeKey);
  React.useEffect(() => {
    // Back or Forward can land on the exact URL we were waiting for.
    function onPopState() { ownNavigationRef.current = null; cancelPress(); }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [cancelPress]);
  React.useEffect(() => {
    if (lastRouteKeyRef.current === routeKey) return;
    lastRouteKeyRef.current = routeKey;
    cancelPress();
    setPagePhrases(null);
    const pending = ownNavigationRef.current;
    ownNavigationRef.current = null;
    if (pending?.key === routeKey && pending.keepInput) {
      // Retire phrases unique to the departing page, but keep a newer choice
      // backed by the catalog even when this earlier navigation finishes.
      setActiveKey(key => {
        if (!key?.startsWith("phrase:")) return key;
        return catalogTags.some(tag => "phrase:" + humanizeSearchTag(tag) === key) ? key : null;
      });
      return;
    }
    editedRef.current = false;
    setValue(pathname === "/browse" ? (searchParams.get("q") ?? "") : "");
    setResolvedQuery(null);
    setActiveKey(null);
    closeDropdown();
  }, [pathname, searchParams, routeKey, closeDropdown, catalogTags, cancelPress]);

  const loadPopularTags = React.useCallback(async () => {
    const panel = dropdownStateRef.current;
    if (popularLoadedRef.current && (!panel.open || panel.closing)
      && popularLoadedRef.current !== currentSearchRecommendations()) {
      // Retire both sources of old tags before reopening, never under a shopper’s selection.
      popularLoadedRef.current = null;
      setPopularTags([]);
      setPopularLoaded(false);
      setItems(rows => rows.filter(row => row.type !== "tag"));
    }
    if (popularLoadedRef.current || popularLoadingRef.current) return;
    const loadId = popularLoadIdRef.current + 1;
    popularLoadIdRef.current = loadId;
    popularLoadingRef.current = true;
    try {
      const recommendations = await loadSharedSearchRecommendations();
      if (loadId !== popularLoadIdRef.current) return;
      setPopularTags(recommendations.tags);
      popularLoadedRef.current = recommendations.expiresAt ? recommendations : null;
    } finally {
      if (loadId !== popularLoadIdRef.current) return;
      // Show what arrived either way, but after a failure let the next focus
      // or opening ask again instead of caching a failed request.
      popularLoadingRef.current = false;
      setPopularLoaded(true);
    }
  }, []);

  // Mobile Safari does not reliably dispatch focus when an input is mounted
  // with autoFocus. Open the fallback recommendations independently so the
  // mobile search popup is useful even when the keyboard stays closed.
  React.useEffect(() => {
    if (autoFocus && value.length === 0) {
      void loadPopularTags();
      openDropdown();
    }
  }, [autoFocus, loadPopularTags, openDropdown, value.length]);

  // Dismiss on click outside
  React.useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeDropdown();
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [closeDropdown]);

  // "/" moves focus to the visible search box. Typing in a field and browser
  // shortcuts keep their native behavior, and an open modal owns the key.
  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!isSearchShortcut(event)) return;
      const input = inputRef.current;
      if (!input || input.getClientRects().length === 0) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      input.focus({ preventScroll: true });
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // Signing out or switching accounts must not leave this person's searches
  // or block-filtered recommendations on screen.
  React.useEffect(() => {
    let listening = true;
    function onCleared() {
      ownNavigationRef.current = null;
      cancelSuggestions();
      resetSharedSearchRecommendations();
      popularLoadIdRef.current += 1;
      popularLoadingRef.current = false;
      setRecentSearches([]);
      setPagePhrases([]);
      setAreas([]);
      setPopularTags([]);
      setItems([]);
      setBlogs([]);
      setCategories([]);
      setResolvedQuery(null);
      setActiveKey(null);
      popularLoadedRef.current = null;
      setPopularLoaded(false);
      // Let every mounted bar clear the shared generation before any of
      // them starts its replacement request. A newer reset owns the retry.
      const clearedId = popularLoadIdRef.current;
      queueMicrotask(() => {
        if (listening && clearedId === popularLoadIdRef.current) void loadPopularTags();
      });
    }
    window.addEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, onCleared);
    return () => {
      listening = false;
      window.removeEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, onCleared);
    };
  }, [cancelSuggestions, loadPopularTags]);

  // Refetch suggestions after the viewer’s block list changes.
  React.useEffect(() => {
    function onBlocksChanged() {
      if (ownNavigationRef.current?.keepInput === false) ownNavigationRef.current = null;
      cancelSuggestions();
      resetSharedSearchRecommendations();
      popularLoadIdRef.current += 1;
      popularLoadingRef.current = false;
      setPagePhrases([]);
      setAreas([]);
      setPopularTags([]);
      setItems([]);
      setBlogs([]);
      setCategories([]);
      setResolvedQuery(null);
      setActiveKey(null);
      popularLoadedRef.current = null;
      setPopularLoaded(false);
    }
    window.addEventListener("grainline:blocks-changed", onBlocksChanged);
    return () => window.removeEventListener("grainline:blocks-changed", onBlocksChanged);
  }, [cancelSuggestions]);

  React.useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      if (staggerTimerRef.current !== null) window.clearTimeout(staggerTimerRef.current);
      suggestionsAbortRef.current?.abort();
    };
  }, []);

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    editedRef.current = true;
    if (pathname !== "/browse") ownNavigationRef.current = null;
    else if (ownNavigationRef.current) ownNavigationRef.current.keepInput = true;
    const v = e.target.value.slice(0, MAX_SEARCH_QUERY_LENGTH);
    const q = normalizeSearchQuery(v);
    setValue(v);
    // Browse can finish rendering while a newer search is already open.
    // Read its visible titles on the next edit without changing a selection.
    if (listboxOpen && pathname === "/browse" && pagePhrases === null) {
      setPagePhrases(visiblePagePhrases());
    }
    // Typing starts a fresh list, so a stale highlight can't be chosen by
    // Enter while new results load.
    setActiveKey(null);

    cancelSuggestions();

    if (!canSuggest(q)) {
      setResolvedQuery(null);
      setAreas([]);
      setItems([]);
      setBlogs([]);
      setCategories([]);
      // Keep the panel open while typing the first letter: it narrows the
      // recommended searches locally instead of closing and reopening,
      // which made the dropdown flash between states.
      void loadPopularTags();
      openDropdown();
      return;
    }

    // After Escape, a new edit can offer both actions before the reply.
    if (!listboxOpen) void loadPopularTags();
    openDropdown();
    requestSuggestions(q);
  }

  // Both local actions keep their positions while suggestions load. A reply
  // for the same query must preserve whichever one the shopper selected.
  function requestSuggestions(q: string) {
    setResolvedQuery(null);
    setAreas([]);

    debounceRef.current = setTimeout(async () => {
      const requestId = suggestionsRequestRef.current + 1;
      suggestionsRequestRef.current = requestId;
      const controller = new AbortController();
      suggestionsAbortRef.current = controller;
      try {
        const data = await readSuggestionJson<SuggestionsResponse>(
          `/api/search/suggestions?q=${encodeURIComponent(q)}&scope=header`,
          controller,
        );
        if (controller.signal.aborted || requestId !== suggestionsRequestRef.current) return;
        const areaResults = publicAreas(data.areas);
        setAreas(areaResults);
        const itemResults = suggestionItems(data.items);
        const blogResults = data.blogs ?? [];
        const cats = data.categories ?? [];
        setItems(itemResults);
        setBlogs(blogResults);
        setCategories(cats);
        setResolvedQuery(q);
        openDropdown();
      } catch {
        // A timeout on the current request is a recoverable local fallback.
        // A superseded request owns neither the visible rows nor that fallback.
        if (requestId !== suggestionsRequestRef.current || suggestionsAbortRef.current !== controller) return;
        // Fall back to the local "Search for" row instead of closing.
        setAreas([]);
        setItems([]);
        setBlogs([]);
        setCategories([]);
        setResolvedQuery(q);
      } finally {
        if (suggestionsAbortRef.current === controller) {
          suggestionsAbortRef.current = null;
        }
      }
    }, SUGGESTION_DEBOUNCE_MS);
  }

  const visiblePopularTags = React.useMemo(
    () => recommendedLabels(popularSearchPresentation({
      loaded: popularLoaded,
      tags: popularTags,
      fallback: FALLBACK_POPULAR_SEARCHES,
    })),
    [popularLoaded, popularTags],
  );
  const completions = React.useMemo(() => {
    if (!query) return [];
    const prefix = typedFilters ? typedFilters.get("q") : query;
    if (!prefix || (typedFilters && (!canSuggest(query) || areaRequest(prefix, typedFilters)))) return [];
    // A highlighted phrase keeps its slot. Wait for direct matches before
    // offering an alternate name. Filtered input uses only the local labels.
    const allowAlternate = popularLoaded && (!!typedFilters || !waitingForResults);
    return phraseCompletions(prefix, [...catalogTags, ...(pagePhrases ?? [])], allowAlternate);
  }, [catalogTags, pagePhrases, popularLoaded, query, typedFilters, waitingForResults]);
  const latestOptions = React.useMemo<SearchOption[]>(() => {
    // Keep typed choices ready for the arrow that reopens a closed list.
    // Empty input gets fresh history on open, so wait before selecting it.
    if (!open && !query) return [];
    const recommended = (tags: string[]): SearchOption[] =>
      tags.map((tag) => ({
        kind: "tag",
        key: `tag:${tag}`,
        section: "Recommended searches",
        label: tag,
      }));
    if (query.length === 0) {
      const recents: SearchOption[] = recentSearches.length > 0
        ? [
            ...recentSearches.map((recent) => ({
              kind: "recent" as const,
              key: `recent:${recent.term}`,
              section: "Recent" as const,
              label: recent.term,
              href: recent.href,
              filters: recentFilters(recent.href),
            })),
            {
              kind: "clearRecent" as const,
              key: "clear-recent",
              section: "Recent" as const,
              label: "Clear recent searches",
            },
          ]
        : [];
      return [...recents, ...recommended(visiblePopularTags)];
    }
    // Keep the typed search first in every state so a response cannot move
    // the row under the pointer. Smart filters are an explicit second choice.
    const searchRows: SearchOption[] = [
      {
        kind: "query",
        key: "query",
        section: "Search",
        label: query,
      },
      ...(smartSearch
        ? [{
            kind: "smart" as const,
            key: "smart",
            section: "Search" as const,
            label: smartSearch.chips.join(", "),
            smart: smartSearch,
          }]
        : []),
    ];
    // Keep the exact phrase the shopper chose, even if a late answer
    // prefers its plural or pushes it beyond the four-row cutoff.
    const picked = activeKey?.startsWith("phrase:") ? activeKey.slice("phrase:".length) : "";
    const phrases = [...completions];
    if (picked && !phrases.includes(picked)) {
      const family = menuPhraseFamily(picked);
      const index = phrases.findIndex(label => menuPhraseFamily(label) === family);
      phrases[index < 0 ? Math.min(phrases.length, 3) : index] = picked;
    }
    const phraseRows = phrases.map(label => phraseOption(label, typedFilters));
    // Match a typed budget locally. For plain input, wait for an empty or
    // failed reply and keep a chosen department if popular tags arrive late.
    let choices = hasCurrentItems ? categories : [];
    const fallback = suggestionPhase === "fallback" &&
      (!phraseRows.length || activeKey?.startsWith("category:"));
    if (typedFilters || fallback) {
      const term = typedFilters ? typedFilters.get("q") : query;
      const prefix = term?.toLowerCase();
      const allowOmission = fallback === true && term === prefix &&
        (activeKey?.startsWith("category:") || !catalogTags.some(tag => tag.toLowerCase() === prefix));
      choices = prefix && canSuggest(query) && (!typedFilters || !areaRequest(prefix, typedFilters))
        ? localCategories(prefix, allowOmission)
          .map(([value, label]) => ({ value, label }))
        : [];
    }
    const categoryRows = choices.map(({ value, label }) => ({
      kind: "category" as const,
      key: `category:${value}`,
      section: "Categories" as const,
      value,
      label: typedFilters ? filteredLabel(label, typedFilters) : label,
    }));
    if (!hasCurrentItems) return [...searchRows, ...phraseRows, ...categoryRows];

    // Only an explicit choice opens a shop, even for an exact name.
    const exact = items.filter(item => item.type === "maker" && isExactMakerName(query, item.label));
    const itemRow = (item: HeaderItem): SearchOption => ({
      kind: "item",
      key: `${item.type}:${item.href}`,
      section: exact.includes(item) ? "Matching makers" : ITEM_SECTIONS[item.type],
      item,
      label: item.label,
    });
    return [
      ...searchRows,
      ...areaChoices(query, areas).flatMap((choice): SearchOption[] => {
        const href = selectedAreaHref(query, choice, areas);
        return href ? [{
          kind: "area", key: "area:" + choice.slug, section: "Search", label: choice.label, href,
        }] : [];
      }),
      ...exact.map(itemRow),
      ...phraseRows,
      ...ITEM_SECTION_ORDER.flatMap((type) =>
        items.filter(item => item.type === type && !exact.includes(item)).map(itemRow),
      ),
      ...categoryRows,
      ...blogs.map((blog) => ({
        kind: "blog" as const,
        key: `blog:${blog.slug}`,
        section: "Stories" as const,
        slug: blog.slug,
        label: blog.title,
        coverImageUrl: blog.coverImageUrl,
        readingTimeMinutes: blog.readingTimeMinutes,
      })),
    ];
  }, [activeKey, areas, blogs, catalogTags, categories, completions, hasCurrentItems, items, open, query, recentSearches, smartSearch, suggestionPhase, typedFilters, visiblePopularTags]);

  const options = held?.rows ?? latestOptions;
  const showWaiting = held?.waiting ?? waitingForResults;

  // A late answer can put an exact maker above the selected phrase. Follow
  // the actual choice instead of opening whatever took its position.
  const activeIndex = options.findIndex(option => option.key === activeKey);
  function setActiveIndex(index: number) {
    setActiveKey(options[index]?.key ?? null);
  }

  // Text can be in the box with no answer for it: arriving on a results page,
  // choosing a recent search, or reopening after the last request was cancelled.
  function refreshSuggestionsForOpen() {
    void loadPopularTags();
    if (waitingForResults) {
      cancelSuggestions();
      requestSuggestions(query);
    }
  }

  const listboxOpen = open && !closing;
  const activeOption = listboxOpen && activeIndex >= 0 ? options[activeIndex] : null;

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    cancelPress();
    if (e.key === "Escape") {
      closeDropdown();
    } else if (e.key === "Tab") {
      // Focus is leaving, and Escape would no longer reach this field.
      closeDropdown();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!listboxOpen) {
        refreshSuggestionsForOpen();
        openDropdown();
        if (!query) return;
      }
      if (options.length) setActiveIndex((activeIndex + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!listboxOpen) {
        const priorTags = popularLoadedRef.current;
        refreshSuggestionsForOpen();
        const openingPhrases = openDropdown();
        if (!query) return;
        // ArrowUp uses the previous last row. A retired tag or a hidden
        // page must not pin an old phrase as if the shopper chose it.
        const last = options.at(-1);
        if (last?.kind === "tag") {
          const sources = priorTags === popularLoadedRef.current
            ? [...catalogTags, ...openingPhrases] : openingPhrases;
          if (!sources.some(text => "phrase:" + humanizeSearchTag(text) === last.key)) return;
        }
      }
      setActiveIndex(activeIndex <= 0 ? options.length - 1 : activeIndex - 1);
    } else if (e.key === "Home" && listboxOpen && options.length > 0) {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === "End" && listboxOpen && options.length > 0) {
      e.preventDefault();
      setActiveIndex(options.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) chooseOption(activeOption);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    chooseOption(null);
  }

  function pushBrowse(href: string, keepInput = false) {
    const target = new URL(href, "https://browse.invalid");
    const key = `${target.pathname}?${target.searchParams.toString()}`;
    ownNavigationRef.current = { key, keepInput, href };
    // Selecting the current address produces no new query report.
    if (key === routeKey && !keepInput) {
      editedRef.current = false;
      setValue(target.searchParams.get("q") ?? "");
    }
    router.push(href);
  }

  function submitSearch(term: string) {
    const normalized = normalizeSearchQuery(term);
    const smart = parseSmartSearch(normalized);
    const href = smart?.explicitFilter ? smart.enterHref : browseSearchUrl(term);
    if (normalized) rememberRecentSearch(normalized, href);
    closeDropdown();
    pushBrowse(href);
  }

  function handleClear() {
    editedRef.current = false;
    ownNavigationRef.current = null;
    cancelSuggestions();
    setValue("");
    setAreas([]);
    setItems([]);
    setBlogs([]);
    setCategories([]);
    setResolvedQuery(null);
    setActiveKey(null);
    void loadPopularTags();
    openDropdown();
    inputRef.current?.focus();
    if (pathname === "/browse" && searchParams.has("q")) {
      const params = new URLSearchParams(searchParams.toString());
      params.delete("q");
      params.delete("page");
      const query = params.toString();
      pushBrowse(query ? `/browse?${query}` : "/browse", true);
    }
  }

  function pickPhrase(s: string, href = browseSearchUrl(s)) {
    setValue(s);
    const normalized = normalizeSearchQuery(s);
    if (normalized) rememberRecentSearch(normalized, href);
    closeDropdown();
    pushBrowse(href);
  }

  function chooseSmart(smart: SmartSearch) {
    if (query) rememberRecentSearch(query, smart.href);
    closeDropdown();
    pushBrowse(smart.href);
  }

  function pickBlog(slug: string) {
    closeDropdown();
    router.push(blogPostPath(slug));
  }

  function chooseOption(option: SearchOption | null) {
    // The temporary blank field must not submit a new, unfiltered Browse request.
    if (!option && awaitingBrowse && !editedRef.current) return;
    if (option?.kind !== "clearRecent") {
      if (!confirmDraftNavigation()) return;
      // The destination may have no q or already be the current URL.
      onNavigate?.();
    }
    if (!option) {
      // Repeating the applied words keeps the current Browse settings, including a chosen area.
      // A fresh edit, even back to those words, still starts a new header search.
      // Clear leaves the search panel open. Its empty value can arrive before the URL.
      const pending = ownNavigationRef.current;
      // A retry before the URL changes must use the chosen filters, even
      // if no navigation ever finishes. Editing or Clear retires the retry.
      if (pending && !pending.keepInput) {
        closeDropdown();
        router.push(pending.href);
        return;
      }
      const unchanged = pending ? pending.keepInput && !value : value === (searchParams.get("q") ?? "");
      if (pathname === "/browse" && unchanged && !editedRef.current
        && ["min", "max", "type", "ships", "rating", "category", "tag", "lat", "lng",
          "radius", "area", "sort", "page", "view"].some(key => searchParams.has(key))) {
        closeDropdown();
        return;
      }
      submitSearch(value);
      return;
    }
    switch (option.kind) {
      case "clearRecent":
        clearRecentSearches();
        setRecentSearches([]);
        setActiveKey(null);
        inputRef.current?.focus({ preventScroll: true });
        return;
      case "area":
        closeDropdown();
        pushBrowse(option.href);
        return;
      case "smart":
        chooseSmart(option.smart);
        return;
      case "recent":
        setValue(option.label);
        // Go where that search went the first time (plain, or the smart
        // filters that were chosen). Older entries have no destination and
        // run the term as Enter would.
        if (option.href) {
          rememberRecentSearch(option.label, option.href);
          closeDropdown();
          pushBrowse(option.href);
        } else {
          submitSearch(option.label);
        }
        return;
      case "tag":
        pickPhrase(option.label, option.href);
        return;
      case "query":
        pickPhrase(option.label);
        return;
      case "item":
        if (option.item.type === "search") {
          pickPhrase(option.item.label);
          return;
        }
        setValue("");
        closeDropdown();
        router.push(safeInternalPath(option.item.href, browseSearchUrl(option.item.label)));
        return;
      case "category":
        setValue("");
        closeDropdown();
        pushBrowse(browseCategoryUrl(option.value, typedFilters));
        return;
      case "blog":
        pickBlog(option.slug);
        return;
    }
  }

  const activeOptionId = activeOption
    ? `${searchListboxId}-${activeIndex}`
    : undefined;
  const listRef = useSearchListbox(query, activeOptionId);
  const showRecommendationSkeleton = open && query.length === 0 && !popularLoaded && options.length === 0;
  const showDropdown = open && (options.length > 0 || showRecommendationSkeleton || waitingForResults);

  return (
    <div
      ref={containerRef}
      className="relative w-full min-w-0"
      onBlurCapture={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
          closeDropdown();
        }
      }}
    >
      <SearchParamsListener onChange={setSearchQuery} />
      <form onSubmit={handleSubmit} role="search">
        <label htmlFor={searchInputId} className="sr-only">
          Search Grainline
        </label>
        <div
          data-search-tone={tone}
          // Start before a mouse click reaches the input. Touch and keyboard
          // paths load on focus, while untouched pages make no request.
          onPointerEnter={() => void loadPopularTags()}
          className={`flex min-h-[46px] items-stretch overflow-hidden rounded-full border transition-[background-color,border-color,box-shadow,color] duration-300 ease-[cubic-bezier(0.2,0.7,0.2,1)] focus-within:border-white focus-within:bg-white focus-within:text-neutral-900 focus-within:shadow-[0_14px_40px_-18px_rgba(0,0,0,0.45)] ${
            glass
              ? "border-white/35 bg-white/15 text-[#F5EFE6] backdrop-blur-md"
              : "border-[#2C1F1A]/[0.18] bg-white text-neutral-900"
          }`}
        >
          <button
            type="submit"
            aria-label="Search"
            onPointerUp={(event) => event.currentTarget.blur()}
            className="group flex min-w-11 shrink-0 items-center justify-center rounded-full text-current opacity-80 transition-opacity hover:opacity-100 focus-visible:outline-none"
          >
            <span
              aria-hidden="true"
              className="flex size-9 items-center justify-center rounded-full transition-colors group-hover:bg-current/10 group-active:bg-current/15 group-focus-visible:bg-current/10"
            >
              <Search size={18} />
            </span>
          </button>
          <input
            id={searchInputId}
            ref={inputRef}
            value={value}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onFocus={() => {
              refreshSuggestionsForOpen();
              openDropdown();
            }}
            placeholder="Search pieces & shops"
            className="min-w-0 flex-1 bg-transparent py-2.5 pl-0 pr-2 text-[15px] text-current placeholder:text-current placeholder:opacity-70 focus:outline-none focus-visible:outline-none focus-visible:shadow-none"
            autoComplete="off"
            enterKeyHint="search"
            maxLength={MAX_SEARCH_QUERY_LENGTH}
            aria-keyshortcuts="/"
            role="combobox"
            aria-label="Search Grainline"
            aria-autocomplete="list"
            aria-expanded={listboxOpen && showDropdown}
            aria-controls={searchListboxId}
            aria-activedescendant={activeOptionId}
            autoFocus={autoFocus}
          />
          {value.length > 0 && (
            <button
              type="button"
              aria-label="Clear search"
              // preventDefault keeps focus in the input so the popular panel
              // opens in place instead of blurring the field.
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClear}
              onPointerUp={(event) => event.currentTarget.blur()}
              className="group flex min-w-11 items-center justify-center rounded-full text-current opacity-60 transition-opacity hover:opacity-100 focus-visible:outline-none"
            >
              <span
                aria-hidden="true"
                className="flex size-9 items-center justify-center rounded-full transition-colors group-hover:bg-current/10 group-active:bg-current/15 group-focus-visible:bg-current/10"
              >
                <X size={15} />
              </span>
            </button>
          )}
        </div>
      </form>

      {showDropdown && (
        <ul
          ref={listRef}
          id={searchListboxId}
          role="listbox"
          aria-busy={showRecommendationSkeleton || showWaiting || undefined}
          onScroll={cancelPress}
          onMouseLeave={() => setActiveKey(null)}
          // Scrollable, so browsers would make it a Tab stop; arrow keys on
          // the input drive it instead.
          tabIndex={-1}
          className={`scrollbar-hidden absolute left-0 right-0 top-full z-[60] mt-2 max-h-[min(28rem,calc(100dvh-9rem))] origin-top overflow-y-auto overscroll-contain rounded-2xl bg-white p-1.5 text-neutral-900 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.45)] ring-1 ring-[#2C1F1A]/[0.12] motion-reduce:animate-none ${
            closing ? "animate-search-pop-out pointer-events-none" : "animate-search-pop-in"
          }`}
        >
          {showRecommendationSkeleton && (
            // Mirrors the loaded "Recommended searches" panel row for row (same
            // label, icon and row geometry), so nothing jumps when it arrives.
            <li role="presentation">
              <span className="sr-only" role="status">Loading search suggestions</span>
              <div aria-hidden="true">
                <div className="px-3 pb-1.5 pt-2.5">
                  <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-[11px] w-36 rounded-full" />
                </div>
                {SEARCH_SKELETON_WIDTHS.map((width, index) => (
                  <div
                    key={index}
                    className="search-option-in flex min-h-11 items-center gap-3 px-3.5 py-2.5"
                    style={{ "--search-option-index": index } as React.CSSProperties}
                  >
                    <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse size-[15px] shrink-0 rounded-full" />
                    <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-3 rounded-full" style={{ width }} />
                  </div>
                ))}
              </div>
            </li>
          )}
          {options.map((option, index) => (
            <React.Fragment key={option.key}>
              {option.section !== "Search"
                && (index === 0 || options[index - 1].section !== option.section) && (
                <li
                  role="presentation"
                  className="px-3 pb-1.5 pt-2.5 text-[11px] font-medium uppercase tracking-[0.1em] text-neutral-500"
                >
                  {option.section}
                </li>
              )}
              <li
                id={`${searchListboxId}-${index}`}
                role="option"
                aria-label={searchOptionLabel(option)}
                aria-selected={activeIndex === index}
                className={staggerItems ? "search-option-in" : undefined}
                style={{ "--search-option-index": Math.min(index, 8) } as React.CSSProperties}
              >
                <button
                  type="button"
                  aria-label={searchOptionLabel(option)}
                  tabIndex={-1}
                  onPointerDown={(e) => {
                    if (!e.isPrimary) return cancelPress();
                    setPress(e.pointerType === "touch"
                      ? { key: option.key, rows: options, waiting: showWaiting, released: false }
                      : null);
                  }}
                  onPointerCancel={cancelPress}
                  onPointerUp={() => {
                    if (held) setPress({ ...held, released: true });
                  }}
                  // An arriving row can fire mouseenter under a stationary cursor.
                  onMouseMove={() => setActiveIndex(index)}
                  onClick={(e) => { if (listboxOpen && e.detail === 0) chooseOption(option); }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (!listboxOpen || press === "cancelled" || (held && held.key !== option.key)) {
                      cancelPress();
                      return;
                    }
                    setPress(null);
                    chooseOption(option);
                  }}
                  className={`min-h-11 w-full rounded-xl px-3.5 py-2.5 text-left text-[15px] transition-colors duration-150 ${
                    activeIndex === index ? "bg-[#F0EBE2]/70" : option.kind === "smart" ? "bg-[#F7F5F0]" : ""
                  } ${option.kind === "smart" ? "my-1 grid gap-2" : "flex items-center gap-3"}`}
                >
                  <SearchOptionContent
                    option={option}
                    query={option.kind === "tag" ? typedFilters?.get("q") ?? query : query}
                  />
                </button>
              </li>
            </React.Fragment>
          ))}
          {showWaiting && (
            <li role="status" className="px-3 pb-2 pt-1 text-xs text-neutral-500">
              Finding matches…
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
