"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { BlogSuggestion } from "@/app/api/blog/search/suggestions/route";
import { Search, X } from "@/components/icons";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "@/lib/localAccountState";
import { readSuggestionJson } from "@/lib/searchSuggestionState";
import { publicBlogAuthorPath } from "@/lib/publicPaths";

const FALLBACK_BLOG_TOPICS = ["gift guides", "how to", "care guide", "maker story"];
const MAX_BLOG_SEARCH_QUERY_LENGTH = 200;
type BlogSearchOption =
  | { kind: "topic"; key: string; section: "Popular topics"; label: string }
  | { kind: "suggestion"; key: string; section: "Suggestions"; suggestion: BlogSuggestion; label: string };

function normalizeBlogSearchQuery(query: string): string {
  return query.trim().slice(0, MAX_BLOG_SEARCH_QUERY_LENGTH);
}

function blogPostPath(slug: string): string {
  return `/blog/${encodeURIComponent(slug)}`;
}

export default function BlogSearchBar({ initialQ }: { initialQ?: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const reactId = React.useId();
  const blogSearchListboxId = `${reactId}-blog-search-listbox`;
  const [value, setValue] = React.useState(initialQ ?? "");
  const [suggestions, setSuggestions] = React.useState<BlogSuggestion[]>([]);
  const [partial, setPartial] = React.useState(false);
  const [resolvedQuery, setResolvedQuery] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);
  const [closing, setClosing] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const [popularTags, setPopularTags] = React.useState<string[]>([]);
  const [popularLoaded, setPopularLoaded] = React.useState(false);
  const [popularLoading, setPopularLoading] = React.useState(false);
  const [popularFailed, setPopularFailed] = React.useState(false);
  const popularLoadingRef = React.useRef(false);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const debounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const suggestionsAbortRef = React.useRef<AbortController | null>(null);
  const suggestionsRequestRef = React.useRef(0);
  const closeTimerRef = React.useRef<number | null>(null);
  const dropdownStateRef = React.useRef({ open: false, closing: false });

  const openDropdown = React.useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    dropdownStateRef.current = { open: true, closing: false };
    setClosing(false);
    setOpen(true);
  }, []);

  const closeDropdown = React.useCallback(() => {
    const state = dropdownStateRef.current;
    if (!state.open || state.closing) return;
    dropdownStateRef.current = { open: true, closing: true };
    setActiveIndex(-1);
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      dropdownStateRef.current = { open: false, closing: false };
      setOpen(false);
      setClosing(false);
      closeTimerRef.current = null;
    }, 140);
  }, []);

  const cancelSuggestions = React.useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    suggestionsAbortRef.current?.abort();
    suggestionsRequestRef.current += 1;
  }, []);

  // Closing on purpose (Escape, outside click, Clear) also cancels a request
  // still on its way, so its answer can't reopen the list afterwards.
  const dismissDropdown = React.useCallback(() => {
    cancelSuggestions();
    closeDropdown();
  }, [cancelSuggestions, closeDropdown]);

  // Sync on navigation. Back, Forward or a link also closes the list and
  // drops a pending answer, so old suggestions can't sit over the new page.
  const searchKey = searchParams.toString();
  const lastSearchKeyRef = React.useRef(searchKey);
  const keywordPending = React.useRef(false);
  React.useEffect(() => {
    setValue(searchParams.get("bq") ?? "");
    if (lastSearchKeyRef.current === searchKey) return;
    lastSearchKeyRef.current = searchKey;
    keywordPending.current = false;
    setSuggestions([]);
    setResolvedQuery(null);
    dismissDropdown();
  }, [searchParams, searchKey, dismissDropdown]);

  async function loadPopularTags() {
    if (popularLoaded || popularLoadingRef.current) return;
    popularLoadingRef.current = true;
    setPopularLoading(true);
    setPopularFailed(false);
    try {
      const data = await readSuggestionJson<{ tags?: unknown }>("/api/search/popular-blog-tags");
      if (!Array.isArray(data.tags)) throw new Error("Missing blog topics");
      setPopularTags(data.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0));
      setPopularLoaded(true);
    } catch {
      // Fall back only after the owned request fails; the next opening retries.
      setPopularFailed(true);
    } finally {
      popularLoadingRef.current = false;
      setPopularLoading(false);
    }
  }

  // Results are viewer- and block-filtered. Cancel an older viewer's request
  // before it can repaint rows after an account or relationship change.
  React.useEffect(() => {
    function clearViewerResults() {
      dismissDropdown();
      setSuggestions([]);
      setResolvedQuery(null);
      setActiveIndex(-1);
    }
    window.addEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clearViewerResults);
    window.addEventListener("grainline:blocks-changed", clearViewerResults);
    return () => {
      window.removeEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clearViewerResults);
      window.removeEventListener("grainline:blocks-changed", clearViewerResults);
    };
  }, [dismissDropdown]);

  // Click outside closes dropdown
  React.useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        dismissDropdown();
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [dismissDropdown]);

  React.useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      suggestionsAbortRef.current?.abort();
    };
  }, []);

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const v = e.target.value.slice(0, MAX_BLOG_SEARCH_QUERY_LENGTH);
    const q = normalizeBlogSearchQuery(v);
    setValue(v);
    requestSuggestions(q);
  }

  function requestSuggestions(q: string) {
    cancelSuggestions();
    // A cleared highlight alone still leaves the previous rows clickable or
    // reachable with another ArrowDown. Remove them before the debounce.
    setSuggestions([]);
    setResolvedQuery(null);
    setPartial(false);
    setActiveIndex(-1);
    if (q.length < 2) {
      closeDropdown();
      return;
    }
    const requestId = suggestionsRequestRef.current;
    debounceRef.current = setTimeout(async () => {
      debounceRef.current = null;
      const controller = new AbortController();
      suggestionsAbortRef.current = controller;
      try {
        const data = await readSuggestionJson<{ suggestions: BlogSuggestion[]; partial?: boolean }>(
          `/api/blog/search/suggestions?bq=${encodeURIComponent(q)}`,
          controller,
        );
        if (controller.signal.aborted || requestId !== suggestionsRequestRef.current) return;
        const suggs = data.suggestions ?? [];
        setPartial(data.partial === true);
        setSuggestions(suggs);
        setResolvedQuery(q);
        if (suggs.length > 0) {
          openDropdown();
        } else {
          closeDropdown();
        }
        setActiveIndex(-1);
      } catch {
        if (requestId !== suggestionsRequestRef.current || suggestionsAbortRef.current !== controller) return;
        setSuggestions([]);
        closeDropdown();
        setActiveIndex(-1);
      } finally {
        if (suggestionsAbortRef.current === controller) {
          suggestionsAbortRef.current = null;
        }
      }
    }, 300);
  }

  function refreshSuggestionsForOpen() {
    const q = normalizeBlogSearchQuery(value);
    if (q.length >= 2 && (partial || resolvedQuery !== q)) requestSuggestions(q);
  }

  const visiblePopularTags = React.useMemo(() => (
    popularLoaded
      ? (popularTags.length > 0 ? popularTags : FALLBACK_BLOG_TOPICS)
      : (popularFailed ? FALLBACK_BLOG_TOPICS : [])
  ), [popularFailed, popularLoaded, popularTags]);
  // An arrow can reopen and select a cached match in the same keystroke.
  const showPopular = value.length === 0 && visiblePopularTags.length > 0;
  const showPopularLoading = open && value.length === 0 && popularLoading && !popularLoaded;
  const showSuggestions = resolvedQuery === normalizeBlogSearchQuery(value) && suggestions.length > 0;
  const options = React.useMemo<BlogSearchOption[]>(() => {
    if (showPopular) {
      return visiblePopularTags.map((tag) => ({
        kind: "topic",
        key: `topic:${tag}`,
        section: "Popular topics",
        label: tag,
      }));
    }
    if (!showSuggestions) return [];
    return suggestions.map((suggestion, index) => ({
      kind: "suggestion",
      key: `${suggestion.type}:${suggestion.slug ?? suggestion.tag ?? suggestion.sellerProfileId ?? index}`,
      section: "Suggestions",
      suggestion,
      label: suggestion.label,
    }));
  }, [showPopular, showSuggestions, suggestions, visiblePopularTags]);
  const activeOption = open && !closing && activeIndex >= 0 ? options[activeIndex] : null;
  const activeOptionId = activeOption
    ? `${blogSearchListboxId}-${activeIndex}`
    : undefined;
  // Arrow keys can move the highlight past the edge of the list; keep the
  // highlighted result in view so Enter never picks one that can't be seen.
  React.useEffect(() => {
    if (!activeOptionId) return;
    document.getElementById(activeOptionId)?.scrollIntoView({ block: "nearest" });
  }, [activeOptionId]);

  React.useEffect(() => {
    setActiveIndex((index) => {
      if (!open || options.length === 0) return -1;
      return index >= options.length ? options.length - 1 : index;
    });
  }, [open, options.length]);

  function navigate(q: string, keepFilters = true) {
    const p = new URLSearchParams();
    for (const key of keepFilters ? ["type", "tags", "author"] : ["type"]) {
      const value = searchParams.get(key);
      if (value) p.set(key, value);
    }
    if (q) {
      p.set("bq", q);
      const sort = keepFilters ? searchParams.get("sort") : null;
      p.set("sort", sort === "newest" || sort === "alpha" ? sort : "relevant");
    }
    keywordPending.current = Boolean(q);
    router.push(`/blog${p.toString() ? `?${p}` : ""}`);
  }

  function clearSearch() {
    dismissDropdown();
    setValue("");
    setSuggestions([]);
    setResolvedQuery(null);
    // A local draft does not change the current page. Supersede an in-flight search.
    if (searchParams.has("bq") || keywordPending.current) navigate("");
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    dismissDropdown();
    navigate(value.trim());
  }

  function pick(s: BlogSuggestion) {
    dismissDropdown();
    if (s.type === "post" && s.slug) {
      router.push(blogPostPath(s.slug));
    } else if (s.type === "tag" && s.tag) {
      // The current topic may already be selected, so a URL change is not guaranteed.
      setValue("");
      const p = new URLSearchParams();
      if (searchParams.get("type")) p.set("type", searchParams.get("type")!);
      p.set("tags", s.tag);
      router.push(`/blog?${p}`);
    } else if (s.type === "author" && s.sellerProfileId) {
      router.push(publicBlogAuthorPath(s.sellerProfileId, s.label));
    } else {
      setValue(s.label);
      navigate(s.label, false);
    }
  }

  function pickTopic(tag: string) {
    dismissDropdown();
    // A suggested topic starts a fresh search within the selected story type.
    navigate(tag, false);
  }

  function chooseOption(option: BlogSearchOption) {
    if (option.kind === "topic") {
      pickTopic(option.label);
      return;
    }
    pick(option.suggestion);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === "Escape") {
      dismissDropdown();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open || closing) {
        if (value.length === 0) void loadPopularTags();
        refreshSuggestionsForOpen();
        openDropdown();
      }
      setActiveIndex((index) => (options.length === 0 ? -1 : (index + 1) % options.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open || closing) {
        refreshSuggestionsForOpen();
        openDropdown();
      }
      setActiveIndex((index) => (options.length === 0 ? -1 : (index <= 0 ? options.length - 1 : index - 1)));
    } else if (e.key === "Home" && open && !closing && options.length > 0) {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === "End" && open && !closing && options.length > 0) {
      e.preventDefault();
      setActiveIndex(options.length - 1);
    } else if (e.key === "Enter" && activeOption) {
      e.preventDefault();
      chooseOption(activeOption);
    }
  }

  return (
    <div
      ref={containerRef}
      className="relative w-full"
      // Tabbing away closes the list, as the header search does.
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) dismissDropdown();
      }}
    >
      <form onSubmit={handleSubmit} role="search" aria-label="Search the blog">
        <label htmlFor={`${blogSearchListboxId}-input`} className="sr-only">
          Search blog posts
        </label>
        <div className="flex min-h-[46px] items-stretch overflow-hidden rounded-full border border-[#2C1F1A]/16 bg-white shadow-[0_6px_20px_-16px_rgba(44,31,26,0.8)] field-shell">
          <button
            type="submit"
            onPointerUp={(event) => event.currentTarget.blur()}
            aria-label="Search"
            className="group flex min-w-11 shrink-0 items-center justify-center rounded-full text-neutral-500 transition-colors hover:text-neutral-900 focus-visible:outline-none"
          >
            <span className="flex size-9 items-center justify-center rounded-full transition-colors group-hover:bg-neutral-100 group-active:bg-neutral-200/70 group-focus-visible:bg-neutral-100">
              <Search size={18} />
            </span>
          </button>
          <div className="relative flex-1">
            <input
              id={`${blogSearchListboxId}-input`}
              value={value}
              onChange={handleChange}
              onFocus={() => {
                if (value.length === 0) {
                  loadPopularTags();
                  openDropdown();
                } else {
                  refreshSuggestionsForOpen();
                  if (resolvedQuery === normalizeBlogSearchQuery(value) && suggestions.length > 0) openDropdown();
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder="Search posts, topics, makers..."
              className="h-full w-full bg-transparent py-2.5 pl-0 pr-2 text-sm text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus-visible:outline-none focus-visible:shadow-none"
              autoComplete="off"
              maxLength={MAX_BLOG_SEARCH_QUERY_LENGTH}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open && !closing && (showPopularLoading || options.length > 0)}
              aria-controls={blogSearchListboxId}
              aria-activedescendant={activeOptionId}
            />
            {value && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={clearSearch}
                onPointerUp={(event) => event.currentTarget.blur()}
                className="group absolute right-0 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-neutral-400 transition-colors hover:text-neutral-700 focus-visible:outline-none"
                aria-label="Clear search"
              >
                <span className="flex size-8 items-center justify-center rounded-full transition-colors group-hover:bg-neutral-100 group-active:bg-neutral-200/70 group-focus-visible:bg-neutral-100">
                  <X size={15} />
                </span>
              </button>
            )}
          </div>
        </div>
      </form>

      {open && (showPopularLoading || options.length > 0) && (
        <ul
          id={blogSearchListboxId}
          role="listbox"
          className={`scrollbar-hidden absolute left-0 right-0 top-full z-50 mt-2 max-h-[min(28rem,calc(100dvh-9rem))] overflow-y-auto overscroll-contain rounded-lg bg-white/95 p-1.5 text-neutral-900 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.45)] ring-1 ring-[#2C1F1A]/[0.12] backdrop-blur-lg motion-reduce:animate-none ${
            closing ? "animate-search-pop-out pointer-events-none" : "animate-search-pop-in"
          }`}
        >
          {showPopularLoading ? (
            <li role="presentation" className="px-4 py-3 text-sm text-neutral-500">
              <span role="status">Loading topics…</span>
            </li>
          ) : null}
          {options.map((option, index) => (
            <React.Fragment key={option.key}>
              {(index === 0 || options[index - 1].section !== option.section) && (
                <li role="presentation" className="px-4 py-2 text-xs text-neutral-500 font-medium uppercase tracking-wide">
                  {option.section}
                </li>
              )}
              <li
                id={`${blogSearchListboxId}-${index}`}
                role="option"
                aria-selected={activeIndex === index}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    chooseOption(option);
                  }}
                  className={`w-full rounded-xl px-3.5 py-2.5 text-left text-sm transition-[background-color,scale] duration-150 hover:bg-[#F7F5F0] ${
                    activeIndex === index ? "bg-[#EFEAE0]" : ""
                  } ${option.kind === "topic" ? "flex items-center gap-2" : "flex items-center gap-3"}`}
                >
                  {option.kind === "topic" ? (
                    <>
                      <Search size={12} className="text-neutral-500" />
                      {option.label}
                    </>
                  ) : (
                    <>
                      <span className="text-xs text-neutral-500 w-12 shrink-0">
                        {option.suggestion.type === "post" ? "Post" : option.suggestion.type === "tag" ? "Topic" : "Maker"}
                      </span>
                      <span className="text-neutral-800 truncate">
                        {option.suggestion.type === "tag" ? `#${option.label}` : option.label}
                      </span>
                    </>
                  )}
                </button>
              </li>
            </React.Fragment>
          ))}
        </ul>
      )}
    </div>
  );
}
