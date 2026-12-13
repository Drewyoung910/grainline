"use client";
// The makers map and the shops inside its current view, kept in step: move or
// zoom the map and the list follows. Side by side on desktop; on a phone the
// list is a swipeable row under the map.
import * as React from "react";
import Link from "next/link";
import AllSellersMap from "@/components/AllSellersMap";
import MediaImage from "@/components/MediaImage";
import type { MakerMapCardData } from "@/components/MakerMapCard";
import { avatarInitial } from "@/lib/avatarInitials";
import { formatCityState } from "@/lib/locationDisplay";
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

type CardLoads = Map<string, Promise<MakerMapCardData | null>>;

function loadCard(loads: CardLoads, id: string) {
  const existing = loads.get(id);
  if (existing) return existing;
  const load = fetch(`/api/seller/${encodeURIComponent(id)}/map-card`)
    .then(async (res) => (res.ok ? ((await res.json()) as MakerMapCardData) : null))
    .catch(() => null)
    .then((card) => {
      if (card?.id === id) return card;
      // The plain card (name and place) stands in; try again next time.
      loads.delete(id);
      return null;
    });
  loads.set(id, load);
  return load;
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
    highlightedId: string | null;
  }>({ visibleIds: null, limit: LIST_STEP, highlightedId: null });
  const [showAllRequest, setShowAllRequest] = React.useState(0);
  const [loads] = React.useState<CardLoads>(() => new Map());
  const listRef = React.useRef<HTMLUListElement>(null);

  const onVisiblePointsChange = React.useCallback((ids: string[] | null) => {
    // Resize and moveend can report the same ordered shops again. In that
    // case a visitor may still be reading or focusing a card on a later page.
    setList(current => {
      const previous = current.visibleIds;
      if (previous === ids ||
          (previous && ids && previous.length === ids.length && previous.every((id, i) => id === ids[i]))) {
        return current;
      }
      return { visibleIds: ids, limit: LIST_STEP, highlightedId: null };
    });
  }, []);

  const setHighlightedId = React.useCallback((id: string | null) => {
    setList(current => current.highlightedId === id ? current : { ...current, highlightedId: id });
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
  }, [points, visibleIds, limit, updateFade]);

  // A new area starts at its first shop. This waits for the new order to be on
  // the page: a snapping row holds on to the card it was resting on, so moving
  // it any earlier leaves the list open on the second or third shop.
  React.useLayoutEffect(() => {
    listRef.current?.scrollTo({ top: 0, left: 0, behavior: "instant" });
    updateFade();
  }, [visibleIds, updateFade]);

  const byId = React.useMemo(() => new Map(points.map((point) => [point.id, point])), [points]);
  const inView = visibleIds
    ? visibleIds.map((id) => byId.get(id)).filter((point): point is Point => point !== undefined)
    : points;
  const shown = inView.slice(0, limit);
  const everyShop = inView.length === points.length;

  return (
    <div className="grid gap-5 lg:h-[clamp(30rem,74dvh,46rem)] lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-6 xl:grid-cols-[minmax(0,1fr)_23rem]">
      <section className="h-[min(52dvh,26rem)] min-w-0 overflow-hidden rounded-2xl border border-stone-200/60 lg:h-full">
        {/* Client map; no SSR */}
        <AllSellersMap
          points={points}
          initialCenter={initialCenter}
          initialZoom={initialZoom}
          height="100%"
          onVisiblePointsChange={onVisiblePointsChange}
          highlightedId={highlightedId}
          showAllRequest={showAllRequest}
        />
      </section>

      {points.length > 0 && (
        <section aria-label="Shops on the map" className="flex min-h-0 min-w-0 flex-col">
          <div className="mb-3 flex min-h-8 items-center justify-between gap-3">
            <h2 aria-live="polite" className="text-sm font-semibold text-neutral-900">
              {visibleIds === null
                ? "Shops on this map"
                : inView.length === 0
                  ? "No shops in view"
                  : `${inView.length} ${inView.length === 1 ? "shop" : "shops"} in view`}
            </h2>
            {!everyShop && (
              <button
                type="button"
                onClick={() => setShowAllRequest((request) => request + 1)}
                className="shrink-0 text-sm font-medium text-neutral-700 underline underline-offset-4 hover:text-neutral-950"
              >
                Show all {points.length}
              </button>
            )}
          </div>

          {inView.length === 0 ? (
            <p className="rounded-2xl bg-[#EFEAE0]/60 px-5 py-6 text-sm text-neutral-600">
              Zoom out or drag the map to find the nearest one.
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
                  loads={loads}
                  onHighlight={setHighlightedId}
                />
              ))}
              {inView.length > shown.length && (
                <li className="flex shrink-0 items-center lg:justify-center lg:py-1">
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
  loads,
  onHighlight,
}: {
  point: Point;
  loads: CardLoads;
  onHighlight: (id: string | null) => void;
}) {
  const ref = React.useRef<HTMLLIElement>(null);
  const [card, setCard] = React.useState<MakerMapCardData | null>(null);
  const [settled, setSettled] = React.useState(false);

  React.useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let active = true;
    const load = () => {
      void loadCard(loads, point.id).then((result) => {
        if (!active) return;
        setCard(result);
        setSettled(true);
      });
    };
    if (typeof IntersectionObserver === "undefined") {
      load();
      return () => { active = false; };
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      load();
    });
    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [loads, point.id]);

  const name = card?.name ?? point.name;
  const place = formatCityState(card?.city ?? point.city, card?.state ?? point.state);
  const rating = card?.rating && card.rating.count > 0 ? card.rating : null;
  const guild = card?.guildLevel === "GUILD_MASTER" ? "Guild Master" : card?.guildLevel === "GUILD_MEMBER" ? "Guild Member" : null;

  return (
    <li
      ref={ref}
      className="card-listing w-[16.5rem] shrink-0 snap-start lg:w-full"
      onMouseEnter={() => onHighlight(point.id)}
      onMouseLeave={() => onHighlight(null)}
      onFocus={() => onHighlight(point.id)}
      onBlur={() => onHighlight(null)}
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
          {(place || guild) && (
            <p className="mt-0.5 truncate text-[13px] text-neutral-600">{[place, guild].filter(Boolean).join(" · ")}</p>
          )}
          {card?.tagline && <p className="mt-1.5 line-clamp-2 text-[13px] leading-snug text-neutral-700">{card.tagline}</p>}
        </div>
      </Link>
    </li>
  );
}
