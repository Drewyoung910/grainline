"use client";
// The makers map and the shops inside its current view, kept in step: move or
// zoom the map and the list follows. Side by side on desktop; on a phone the
// list is a swipeable row under the map.
import * as React from "react";
import Link from "next/link";
import AllSellersMap from "@/components/AllSellersMap";
import MediaImage from "@/components/MediaImage";
import {
  cachedMakerCard,
  readMakerCard,
  type MakerMapCardCache,
  type MakerMapCardData,
} from "@/lib/makerMapCards";
import { nearestMakerPoints } from "@/lib/makerMapPoints";
import { avatarInitial } from "@/lib/avatarInitials";
import { displayUsState, formatCityState } from "@/lib/locationDisplay";
import { stripBidiControls, stripInvisibleChars } from "@/lib/textNormalization";
import { US_STATES } from "@/lib/usStates";
import { publicSellerPath } from "@/lib/publicPaths";

type Point = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  city: string | null;
  state: string | null;
};

// How many cards join the list at a time. Each loads its own photo and rating
// only once it is on screen.
const LIST_STEP = 24;
type HighlightSource = "hover" | "focus";
const NO_HIGHLIGHT = { hover: null, focus: null, highlightedId: null };

// Add full state words for public codes without making "OR" match "California".
const STATE_WORDS = new Map<string, string[]>(
  US_STATES.map(({ code, name }) => [code, name.toLowerCase().split(" ")]),
);

// Follow profile cleanup. Pasted soft hyphens and direction marks must
// not split one word into separate terms, including accidental state codes.
function mapLookupText(value: string) {
  return stripInvisibleChars(stripBidiControls(value));
}

function mapSearchText(value: string) {
  // As in normalizeDisplayNameForLookup, joiners shape a name without separating words.
  // Match the compatibility spellings saved by profile normalization while separating accents.
  const text = value.normalize("NFKD").toLowerCase().replace(/[\uFE0E\uFE0F]/gu, "");
  // Keep the symbols shoppers see in a name. A joined emoji is one term,
  // and symbols still separate adjacent words for state and name prefixes.
  const symbols = text.match(/\p{Extended_Pictographic}\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\p{Emoji_Modifier}?)*|\p{Regional_Indicator}{2}/gu);
  const words = text
    .replace(/[\u0300-\u036f\u200C\u200D'’]/gu, "")
    .replaceAll("&", " and ")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
  return symbols ? [...symbols, words].join(" ").trim() : words;
}

function shopListLabel(search: string, visible: number, total: number, hasBounds: boolean) {
  if (search) {
    if (!total) return "No matches on this map";
    if (!visible) return "No matches in view";
    const label = visible === 1 ? "1 match" : visible + " matches";
    return total === visible ? label : label + " in view";
  }
  if (!hasBounds) return "Shops on this map";
  if (!visible) return "No shops in view";
  return visible === 1 ? "1 shop in view" : visible + " shops in view";
}

export default function MakersMapExplorer({
  points,
  initialCenter,
  initialZoom,
}: {
  points: Point[];
  initialCenter: { lat: number; lng: number } | null;
  initialZoom: number;
}) {
  // Null until the map has opened: every shop is listed, and stays listed if
  // the map cannot load at all.
  const [{ visibleIds, limit, highlightedId }, setList] = React.useState<{
    visibleIds: string[] | null;
    limit: number;
    hover: string | null;
    focus: string | null;
    highlightedId: string | null;
  }>({ visibleIds: null, limit: LIST_STEP, ...NO_HIGHLIGHT });
  const [query, setQuery] = React.useState("");
  const [fitRequest, setFitRequest] = React.useState<Point[] | null>(null);
  const [cardCache] = React.useState<MakerMapCardCache>(() => new Map());
  const listRef = React.useRef<HTMLUListElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

  function changeFilter(value: string) {
    setQuery(value);
    setList(current => ({ ...current, limit: LIST_STEP, ...NO_HIGHLIGHT }));
  }

  const onVisiblePointsChange = React.useCallback((ids: string[] | null) => {
    // Resize and moveend can report the same ordered shops again. In that
    // case a visitor may still be reading or focusing a card on a later page.
    setList(current => {
      const previous = current.visibleIds;
      if (previous === ids ||
          (previous && ids && previous.length === ids.length && previous.every((id, i) => id === ids[i]))) {
        return current;
      }
      return { visibleIds: ids, limit: LIST_STEP, ...NO_HIGHLIGHT };
    });
  }, []);

  const setHighlightedId = React.useCallback((source: HighlightSource, id: string | null) => {
    // The last interaction wins until it ends. A pointer leaving the row
    // should still show the pin for a keyboard-focused card, and vice versa.
    setList(current => ({
      ...current,
      [source]: id,
      highlightedId: id ?? (source === "hover" ? current.focus : current.hover),
    }));
  }, []);

  // Fade whichever ends still have more shops past them.
  const updateFade = React.useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const before = Math.max(list.scrollLeft, list.scrollTop);
    const after = Math.max(
      list.scrollWidth - list.clientWidth - list.scrollLeft,
      list.scrollHeight - list.clientHeight - list.scrollTop,
    );
    list.toggleAttribute("data-more-before", before > 2);
    list.toggleAttribute("data-more-after", after > 2);
  }, []);
  // Cards grow as their photos and taglines arrive.
  React.useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateFade);
    observer.observe(list);
    for (const card of list.children) observer.observe(card);
    return () => observer.disconnect();
  }, [points, visibleIds, query, limit, updateFade]);

  // A new area or search starts at its first shop. This waits for the new order to be on
  // the page: a snapping row holds on to the card it was resting on, so moving
  // it any earlier leaves the list open on the second or third shop.
  React.useLayoutEffect(() => {
    listRef.current?.scrollTo({ top: 0, left: 0, behavior: "instant" });
    updateFade();
  }, [visibleIds, query, updateFade]);

  // Only Show more increases the limit. Its button moves past the new cards
  // or disappears, so continue at the first new shop in either layout.
  React.useLayoutEffect(() => {
    if (limit <= LIST_STEP) return;
    const list = listRef.current;
    const link = list?.children[limit - LIST_STEP]?.querySelector("a");
    if (!list || !link) return;
    link.focus({ preventScroll: true });
    // Scroll the positioned list alone, even if the row is partly off screen.
    list.scrollTo({ left: link.offsetLeft, top: link.offsetTop, behavior: "instant" });
  }, [limit]);

  // Before map tiles report their bounds, preserve all shops while putting
  // the ones nearest an explicitly selected area first.
  const orderedPoints = React.useMemo(
    () => initialCenter ? nearestMakerPoints(points, initialCenter) : points,
    [points, initialCenter],
  );
  // Filter the list locally. Keep the pin source stable so typing never
  // rebuilds the map or changes the chosen area. No card fetch is needed to match.
  const lookup = mapLookupText(query);
  const search = mapSearchText(lookup);
  const typingWord = /[\p{L}\p{M}]$/u.test(lookup);
  const matches = React.useMemo(() => {
    if (!search) return orderedPoints;
    const terms = search.split(" ");
    return orderedPoints.filter(point => {
      const state = displayUsState(point.state);
      const stateWords = STATE_WORDS.get(state);
      // Keep known states out of substring matching, whether stored as a code or name.
      const text = mapSearchText(mapLookupText([point.name, point.city, stateWords ? "" : state].join(" ")));
      return terms.every((term, index) => {
        const code = term.toUpperCase();
        if (term === "and") {
          // Keep André while typing "And". A literal & or a finished word still needs a whole match.
          const prefix = typingWord && index === terms.length - 1;
          return text.split(" ").some(word => prefix ? word.startsWith(term) : word === term);
        }
        if (STATE_WORDS.has(code)) {
          // Keep "ma" in Maple or Madison, without matching "in" in Austin.
          return code === state || text.split(" ").some(word => word.startsWith(term));
        }
        return text.includes(term)
          || (term.length >= 3 && stateWords?.some(word => word.startsWith(term)));
      });
    });
  }, [orderedPoints, search, typingWord]);
  const byId = React.useMemo(() => new Map(matches.map((point) => [point.id, point])), [matches]);
  const inView = visibleIds
    ? visibleIds.map((id) => byId.get(id)).filter((point): point is Point => point !== undefined)
    : matches;
  const shown = inView.slice(0, limit);
  const outside = matches.length > inView.length;
  const totalLabel = matches.length === 1 ? "1 match" : matches.length + " matches";

  return (
    <div className="grid gap-5 lg:h-[clamp(30rem,74dvh,46rem)] lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-6 xl:grid-cols-[minmax(0,1fr)_23rem]">
      <section className="h-[min(52dvh,26rem)] min-w-0 overflow-hidden rounded-2xl border border-stone-200/60 lg:h-full">
        {/* Client map; no SSR */}
        <AllSellersMap
          points={orderedPoints}
          cardCache={cardCache}
          initialCenter={initialCenter}
          initialZoom={initialZoom}
          height="100%"
          onVisiblePointsChange={onVisiblePointsChange}
          highlightedId={highlightedId}
          fitRequest={fitRequest}
        />
      </section>

      {points.length > 0 && (
        <section aria-label="Shops on the map" className="flex min-h-0 min-w-0 flex-col">
          <input
            type="search"
            aria-label="Filter shops by name, city or state"
            placeholder="Shop name, city or state"
            maxLength={120}
            ref={inputRef}
            value={query}
            onChange={event => changeFilter(event.currentTarget.value)}
            className="mb-2 min-h-11 shrink-0 w-full rounded-lg border border-stone-300 bg-white px-3 text-base"
          />
          <div className="mb-3 flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h2 aria-live="polite" className="text-sm font-semibold text-neutral-900">
              {shopListLabel(search, inView.length, matches.length, visibleIds !== null)}
            </h2>
            {outside && (
              <button
                type="button"
                onClick={() => setFitRequest([...matches])}
                className="min-h-9 shrink-0 text-sm font-medium text-neutral-700 underline underline-offset-4 hover:text-neutral-950"
              >
                {search ? "Show " + totalLabel : "Show all " + points.length}
              </button>
            )}
          </div>

          {inView.length === 0 ? (
            <p className="rounded-2xl bg-[#EFEAE0]/60 px-5 py-6 text-sm text-neutral-600">
              {!search && "Zoom out or drag the map to find the nearest one."}
              {search && outside && "Zoom out to see matching shops."}
              {search && !outside && "Try a shop name, city or state. This map cannot filter by craft."}
              {search && !outside && (
                <button
                  type="button"
                  className="mt-1 block min-h-11 font-medium text-neutral-700 underline underline-offset-4 hover:text-neutral-950"
                  onClick={() => {
                    changeFilter("");
                    inputRef.current?.focus({ preventScroll: true });
                  }}
                >
                  Clear filter
                </button>
              )}
            </p>
          ) : (
            <ul
              ref={listRef}
              onScroll={updateFade}
              // Keep absolutely positioned screen reader text inside the scroll area.
              className="maker-list-fade scrollbar-hidden relative -mx-4 flex min-h-0 snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 [scroll-padding-inline:1rem] sm:-mx-6 sm:px-6 sm:[scroll-padding-inline:1.5rem] lg:mx-0 lg:flex-1 lg:snap-none lg:flex-col lg:gap-4 lg:overflow-y-auto lg:overflow-x-hidden lg:overscroll-contain lg:px-0 lg:pb-2"
            >
              {shown.map((point) => (
                <MakerListCard
                  key={point.id}
                  point={point}
                  cache={cardCache}
                  onHighlight={setHighlightedId}
                />
              ))}
              {inView.length > shown.length && (
                <li key={limit} className="flex shrink-0 snap-end items-center lg:justify-center lg:py-1">
                  <button
                    type="button"
                    onClick={() => setList(current => ({ ...current, limit: current.limit + LIST_STEP }))}
                    className="btn btn-secondary btn-sm"
                  >
                    Show more
                  </button>
                </li>
              )}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function MakerListCard({
  point,
  cache,
  onHighlight,
}: {
  point: Point;
  cache: MakerMapCardCache;
  onHighlight: (source: HighlightSource, id: string | null) => void;
}) {
  const ref = React.useRef<HTMLLIElement>(null);
  const [card, setCard] = React.useState<MakerMapCardData | null | undefined>(
    () => cachedMakerCard(cache, point.id) ?? undefined
  );
  const settled = card !== undefined;

  React.useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      return readMakerCard(cache, point.id, setCard);
    }
    let stop: (() => void) | undefined;
    let observing = true;
    const observer = new IntersectionObserver((entries) => {
      if (!observing || !entries.some((entry) => entry.isIntersecting)) return;
      observing = false;
      observer.disconnect();
      stop = readMakerCard(cache, point.id, setCard);
    });
    observer.observe(element);
    return () => {
      observing = false;
      observer.disconnect();
      stop?.();
    };
  }, [cache, point.id]);

  const name = card?.name ?? point.name;
  const place = formatCityState(card?.city ?? point.city, card?.state ?? point.state);
  const rating = card?.rating && card.rating.count > 0 ? card.rating : null;
  const guild = card?.guildLevel === "GUILD_MASTER" ? "Guild Master" : card?.guildLevel === "GUILD_MEMBER" ? "Guild Member" : null;

  return (
    <li
      ref={ref}
      className="card-listing w-[16.5rem] shrink-0 snap-start lg:w-full"
      onMouseEnter={() => onHighlight("hover", point.id)}
      onMouseLeave={() => onHighlight("hover", null)}
      onFocus={() => onHighlight("focus", point.id)}
      onBlur={() => onHighlight("focus", null)}
    >
      <Link href={card?.path ?? publicSellerPath(point.id, point.name)} className="block h-full focus-visible:outline-offset-[-3px]">
        <div className={`h-24 overflow-hidden bg-[#E3DCCB]/70 ${settled ? "" : "motion-safe:animate-pulse"}`}>
          {card?.photoUrl && (
            <MediaImage src={card.photoUrl} alt="" loading="lazy" className="h-full w-full object-cover" fallbackClassName="h-full w-full bg-[#E3DCCB]/70" />
          )}
        </div>
        <div className="px-3.5 pb-3.5">
          <div className="relative -mt-6 h-12 w-12 overflow-hidden rounded-full border-[3px] border-[#EFEAE0] bg-white">
            <MediaImage
              src={card?.avatarUrl ?? null}
              alt=""
              loading="lazy"
              width={48}
              height={48}
              className="h-full w-full object-cover"
              fallbackClassName="flex h-full w-full items-center justify-center bg-[#E3DCCB] text-sm font-semibold text-[#2C1F1A]"
              fallbackContent={settled ? avatarInitial(name, "M") : null}
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-[15px] font-semibold text-neutral-900">{name}</span>
            {rating && (
              <span className="shrink-0 text-[13px] font-medium text-neutral-700">
                <span className="text-amber-500" aria-hidden="true">★</span> {(Math.round(rating.avg * 10) / 10).toFixed(1)}
                <span className="sr-only"> out of 5</span> <span className="font-normal text-neutral-500">({rating.count})</span>
              </span>
            )}
          </div>
          {/* Reserve desktop space so late guilds and taglines never push Show more out of view. */}
          <div className="mt-0.5 truncate text-[13px] text-neutral-600 max-lg:empty:hidden lg:min-h-[1lh]">
            {[place, guild].filter(Boolean).join(" · ")}
          </div>
          <div className="mt-1.5 line-clamp-2 text-[13px] leading-snug text-neutral-700 max-lg:empty:hidden lg:min-h-[2lh]">
            {card?.tagline}
          </div>
        </div>
      </Link>
    </li>
  );
}
