"use client";
import * as React from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  CATEGORY_LABELS,
  CATEGORY_VALUES,
  normalizeBrowseCategory,
} from "@/lib/categories";
import { browseAreaChanges, RADIUS_OPTIONS, type CityHint } from "@/lib/searchAreas";
import { normalizeTags } from "@/lib/tags";
import { withoutBrowseTag } from "@/lib/browsePendingQuery";
import { humanizeSearchTag } from "@/lib/searchSuggestionResults";
import SegmentedControl from "@/components/SegmentedControl";
import { ChevronDown } from "@/components/icons";
import { browsePriceRangeError, cleanBrowsePriceInput } from "@/lib/browsePriceInput";
import { isPlainClick } from "@/lib/photoMotion";
import { useBreakpointChange } from "@/hooks/useBreakpointChange";
import { useBrowsePendingQuery } from "@/components/BrowsePendingQuery";
import {
  listingAvailabilityAfterShipsChange,
  normalizeListingAvailability,
  type ListingAvailabilityType,
} from "@/lib/listingAvailabilityFilter";

// Every change applies at once and glides the page back to the top of the
// results (the motion study's floating filter column).
function scrollResultsToTop() {
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
}

const SHIPS_WITHIN_OPTIONS = ["3", "7", "14", "30"];
const RATING_OPTIONS = ["4", "3", "2"];

const legendClass = "mb-2.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-neutral-600";

function chipClass(active: boolean) {
  return `inline-flex h-9 items-center rounded-full border px-3.5 text-sm transition-[background-color,border-color,color,box-shadow,scale] duration-200 press ${
    active
      ? "border-transparent bg-[#2C1F1A] text-[#FBF8F3] shadow-[0_5px_14px_-10px_rgba(44,31,26,0.9)]"
      : "border-transparent bg-white text-neutral-800 ring-1 ring-black/10 hover:bg-[#F0E9DE] hover:ring-black/5"
  }`;
}

export default function FilterSidebar({ popularTags, areaName, cityHint }: { popularTags: string[]; areaName?: string; cityHint?: CityHint }) {
  const searchParams = useSearchParams();
  const searchKey = searchParams.toString();
  const { query: pendingQuery, pendingParamsRef, resetFilterDraftsRef, navigateQuery } = useBrowsePendingQuery();
  const baseId = React.useId();
  const categoryMenuRef = React.useRef<HTMLDivElement>(null);
  const categoryButtonRef = React.useRef<HTMLButtonElement>(null);
  const categoryCloseTimerRef = React.useRef<number | null>(null);
  const [categoryOpen, setCategoryOpen] = React.useState(false);
  const [categoryClosing, setCategoryClosing] = React.useState(false);
  const q = searchParams.get("q") ?? "";
  const selectedTags = normalizeTags(searchParams.getAll("tag"), 10);

  const requestedType = searchParams.get("type");
  const requestedShips = searchParams.get("ships");
  const currentAvailability = normalizeListingAvailability(
    requestedType === "IN_STOCK" || requestedType === "MADE_TO_ORDER"
      ? requestedType
      : null,
    requestedShips || null,
  );
  const currentType = currentAvailability.listingType ?? "";
  const currentMin = searchParams.get("min") ?? "";
  const currentMax = searchParams.get("max") ?? "";

  // Paint filter choices immediately while the server navigation catches up.
  // Availability already does this inside SegmentedControl; the compact
  // category control and chip groups should feel equally responsive.
  const pendingParams = new URLSearchParams(pendingQuery);
  const pendingCategory = normalizeBrowseCategory(pendingParams.get("category")) ?? "";
  const pendingAvailability = normalizeListingAvailability(
    pendingParams.get("type") === "MADE_TO_ORDER" ? "MADE_TO_ORDER"
      : pendingParams.get("type") === "IN_STOCK" ? "IN_STOCK" : null,
    pendingParams.get("ships") || null,
  );
  const pendingShips = pendingAvailability.shipsWithinDays ?? "";
  const pendingRating = pendingParams.get("rating") ?? "";
  const pendingTags = normalizeTags(pendingParams.getAll("tag"), 10);
  const requestedMin = pendingParams.get("min") ?? "";
  const requestedMax = pendingParams.get("max") ?? "";

  const [point, setPoint] = React.useState<{ lat: string; lng: string; query: string } | null>(null);
  const [locating, setLocating] = React.useState(false);
  const [geoError, setGeoError] = React.useState<string | null>(null);
  // Until a distance is chosen, a detected point belongs only to the query
  // where it was requested. Back can restore an entirely different city.
  const geo = point?.query === pendingQuery ? point : null;
  const lat = geo?.lat ?? pendingParams.get("lat") ?? "";
  const lng = geo?.lng ?? pendingParams.get("lng") ?? "";
  const currentRadius = pendingParams.get("radius") ?? "";

  // The price fields are controlled so a typed price survives the page
  // refreshing around it, and so every other filter link carries it along:
  // clicking a category right after typing a price keeps both.
  const minRef = React.useRef<HTMLInputElement>(null);
  const maxRef = React.useRef<HTMLInputElement>(null);
  const [minInput, setMinInput] = React.useState(currentMin);
  const [maxInput, setMaxInput] = React.useState(currentMax);
  const [priceError, setPriceError] = React.useState<string | null>(null);
  // Typing marks a field as edited. When the URL changes (Back, Forward, a
  // filter link), an unedited field follows it even if it still has focus;
  // only a price the shopper is in the middle of typing is kept.
  const minEditedRef = React.useRef(false);
  const maxEditedRef = React.useRef(false);
  const [minEdited, setMinEdited] = React.useState(false);
  const [maxEdited, setMaxEdited] = React.useState(false);
  React.useEffect(() => {
    if (!minEditedRef.current || document.activeElement !== minRef.current) {
      minEditedRef.current = false;
      setMinEdited(false);
      setMinInput(requestedMin);
    }
    if (!maxEditedRef.current || document.activeElement !== maxRef.current) {
      maxEditedRef.current = false;
      setMaxEdited(false);
      setMaxInput(requestedMax);
    }
  }, [requestedMin, requestedMax]);
  const pendingMin = cleanBrowsePriceInput(minInput);
  const pendingMax = cleanBrowsePriceInput(maxInput);
  const pendingPriceError = browsePriceRangeError(minInput, maxInput);

  function hrefWith(changes: Record<string, string | null>, baseQuery = pendingQuery) {
    const params = new URLSearchParams(baseQuery);
    const price: Record<string, string | null> = {};
    if (!pendingPriceError) {
      if (minEdited && pendingMin !== null) price.min = pendingMin;
      if (maxEdited && pendingMax !== null) price.max = pendingMax;
    }
    for (const [key, value] of Object.entries({ ...price, ...changes })) {
      if (value === null || value === "") params.delete(key);
      else params.set(key, value);
    }
    const category = normalizeBrowseCategory(params.get("category"));
    if (category) params.set("category", category);
    else params.delete("category");
    const type = params.get("type");
    const availability = normalizeListingAvailability(
      type === "IN_STOCK" || type === "MADE_TO_ORDER" ? type : null,
      params.get("ships") || null,
    );
    if (availability.listingType) params.set("type", availability.listingType);
    else params.delete("type");
    if (availability.shipsWithinDays) params.set("ships", availability.shipsWithinDays);
    else params.delete("ships");
    params.delete("page");
    const query = params.toString();
    return query ? `/browse?${query}` : "/browse";
  }

  function go(href: string) {
    if ((minEditedRef.current || maxEditedRef.current) && pendingPriceError) {
      setPriceError(pendingPriceError);
    }
    navigateQuery(href.split("?")[1] ?? "", { scroll: false });
    scrollResultsToTop();
  }

  function navigateWith(changes: Record<string, string | null>) {
    const href = hrefWith(changes, pendingParamsRef.current);
    go(href);
  }

  function handleFilterLinkClick(event: React.MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    const encoded = event.currentTarget.dataset.filterChanges;
    if (!encoded) return;
    const changes = JSON.parse(encoded) as Record<string, string | null>;
    navigateWith(changes);
  }

  function handleTagLinkClick(event: React.MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    const tag = event.currentTarget.dataset.filterTag;
    if (!tag) return;
    const href = tagToggleHref(tag, pendingParamsRef.current);
    go(href);
  }

  function tagToggleHref(tag: string, baseQuery = pendingQuery) {
    const params = new URLSearchParams(hrefWith({}, baseQuery).split("?")[1] ?? "");
    const current = params.getAll("tag");
    params.delete("tag");
    params.delete("page");
    const remaining = withoutBrowseTag(current, tag);
    if (remaining.length === current.length) remaining.push(tag);
    for (const t of remaining) params.append("tag", t);
    return `/browse?${params.toString()}`;
  }

  // A location request answers whenever the visitor allows it. Navigating
  // (Back, Forward, another filter) voids it, so a late answer can't replace
  // the location now in the URL with coordinates from before.
  const geoRequestRef = React.useRef(0);
  React.useEffect(() => {
    geoRequestRef.current += 1;
    setLocating(false);
    setPoint(null);
    setGeoError(null);
    return () => {
      geoRequestRef.current += 1;
    };
  }, [pendingQuery]);

  // Clear all and Reset filters both discard edits that haven't reached the
  // URL yet. Removing an individual chip keeps other edits intact.
  const resetFilterDrafts = React.useCallback(() => {
    minEditedRef.current = false;
    maxEditedRef.current = false;
    setMinEdited(false);
    setMaxEdited(false);
    geoRequestRef.current += 1;
    setLocating(false);
    setGeoError(null);
    setMinInput("");
    setMaxInput("");
    setPriceError(null);
    setPoint(null);
  }, []);
  React.useEffect(() => {
    resetFilterDraftsRef.current = resetFilterDrafts;
    return () => {
      if (resetFilterDraftsRef.current === resetFilterDrafts) resetFilterDraftsRef.current = null;
    };
  }, [resetFilterDraftsRef, resetFilterDrafts]);

  function detectLocation(event: React.MouseEvent<HTMLButtonElement>) {
    if (locating) return;
    const trigger = event.currentTarget;
    setGeoError(null);
    if (!navigator.geolocation) {
      setGeoError("Location is not available in this browser.");
      return;
    }
    setLocating(true);
    const geoRequest = ++geoRequestRef.current;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (geoRequest !== geoRequestRef.current || pendingParamsRef.current !== pendingQuery) return;
        focusDistanceRef.current = document.activeElement === trigger;
        setPoint({ lat: pos.coords.latitude.toFixed(2), lng: pos.coords.longitude.toFixed(2), query: pendingQuery });
        setLocating(false);
      },
      (error) => {
        if (geoRequest !== geoRequestRef.current || pendingParamsRef.current !== pendingQuery) return;
        setLocating(false);
        setGeoError(
          error.code === error.PERMISSION_DENIED
            ? "Location permission was denied."
            : "Could not detect your location. Try again in a moment."
        );
      },
      { enableHighAccuracy: false, maximumAge: 300000, timeout: 8000 }
    );
  }

  // Replace the focused button without interrupting a shopper who moved on.
  const focusDistanceRef = React.useRef(false);
  const distanceGroupRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!geo || !focusDistanceRef.current) return;
    focusDistanceRef.current = false;
    distanceGroupRef.current?.querySelector<HTMLElement>("a")?.focus();
  }, [geo]);

  // Price applies only on Enter or Go. Blur used to move the page underneath
  // the visitor's next click and applied half-typed values on tab switches.
  const applyPrice = () => {
    if (pendingPriceError || pendingMin === null || pendingMax === null) {
      setPriceError(pendingPriceError);
      return;
    }
    setPriceError(null);
    minEditedRef.current = false;
    maxEditedRef.current = false;
    setMinEdited(false);
    setMaxEdited(false);
    if (pendingMin !== minInput) setMinInput(pendingMin);
    if (pendingMax !== maxInput) setMaxInput(pendingMax);
    const applied = new URLSearchParams(pendingParamsRef.current);
    if (pendingMin === (applied.get("min") ?? "") && pendingMax === (applied.get("max") ?? "")) return;
    navigateWith({ min: pendingMin, max: pendingMax });
  };
  const hasLocation = Boolean(lat && lng);
  const cityName = pendingParams.get("area") ? areaName : undefined;
  const distanceLabel = cityName ? "Distance from " + cityName : "Distance from this location";

  // The category list belongs to the desktop sidebar (md and up).
  useBreakpointChange("(min-width: 768px)", () => {
    if (categoryCloseTimerRef.current !== null) {
      window.clearTimeout(categoryCloseTimerRef.current);
      categoryCloseTimerRef.current = null;
    }
    setCategoryClosing(false);
    setCategoryOpen(false);
  });

  const closeCategoryMenu = React.useCallback((returnFocus = false) => {
    if (!categoryOpen || categoryCloseTimerRef.current !== null) return;
    if (returnFocus) categoryButtonRef.current?.focus({ preventScroll: true });
    setCategoryClosing(true);
    categoryCloseTimerRef.current = window.setTimeout(() => {
      categoryCloseTimerRef.current = null;
      setCategoryClosing(false);
      setCategoryOpen(false);
    }, 140);
  }, [categoryOpen]);

  React.useEffect(() => {
    if (!categoryOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!categoryMenuRef.current?.contains(event.target as Node)) closeCategoryMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeCategoryMenu(true);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [categoryOpen, closeCategoryMenu]);

  React.useEffect(() => () => {
    if (categoryCloseTimerRef.current !== null) window.clearTimeout(categoryCloseTimerRef.current);
  }, []);

  return (
    <aside aria-label="Filters" className="hidden md:block w-56 lg:w-60 shrink-0">
      <div className="-ml-1 space-y-5 pb-8 pl-1 pr-2 pt-1 text-sm">
        {/* Category */}
        <div>
          <div id={`${baseId}-category`} className={legendClass}>Category</div>
          <div
            ref={categoryMenuRef}
            className="relative"
            onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
                closeCategoryMenu();
              }
            }}
          >
            <button
              ref={categoryButtonRef}
              type="button"
              aria-labelledby={`${baseId}-category ${baseId}-category-value`}
              aria-haspopup="true"
              aria-expanded={categoryOpen && !categoryClosing}
              aria-controls={categoryOpen ? `${baseId}-category-options` : undefined}
              onPointerUp={(event) => event.currentTarget.blur()}
              onClick={() => {
                if (categoryCloseTimerRef.current !== null) {
                  window.clearTimeout(categoryCloseTimerRef.current);
                  categoryCloseTimerRef.current = null;
                }
                if (categoryOpen && !categoryClosing) closeCategoryMenu();
                else {
                  setCategoryClosing(false);
                  setCategoryOpen(true);
                }
              }}
              className="flex h-10 w-full items-center justify-between rounded-md border border-neutral-200 bg-white px-3 text-left text-[14.5px] font-medium text-neutral-900 shadow-[0_5px_18px_-14px_rgba(44,31,26,0.8)] transition-[background-color,border-color,box-shadow] hover:border-neutral-200 hover:bg-[#F3EEE5]"
            >
              <span id={`${baseId}-category-value`} className="truncate">{pendingCategory ? CATEGORY_LABELS[pendingCategory] : "All categories"}</span>
              <ChevronDown aria-hidden="true" size={16} className={`shrink-0 text-neutral-500 transition-transform duration-300 ${categoryOpen && !categoryClosing ? "rotate-180" : ""}`} />
            </button>
            {categoryOpen && (
              <nav
                id={`${baseId}-category-options`}
                inert={categoryClosing}
                aria-labelledby={`${baseId}-category`}
                className={`scrollbar-hidden absolute left-0 right-0 top-[calc(100%+0.5rem)] z-40 max-h-[min(26rem,calc(100dvh-var(--site-header-offset)-4rem))] origin-top flex flex-col gap-0.5 overflow-y-auto rounded-2xl bg-white p-1.5 popover-shadow motion-reduce:animate-none ${
                  categoryClosing ? "pointer-events-none animate-menu-out" : "animate-menu-in"
                }`}
              >
                {["", ...CATEGORY_VALUES].map((value) => {
                  const selected = pendingCategory === value;
                  return (
                    <Link
                      key={value || "all"}
                      href={hrefWith({ category: value || null })}
                      scroll={false}
                      aria-current={selected ? "page" : undefined}
                      data-filter-changes={JSON.stringify({ category: value || null })}
                      onPointerUp={(event) => event.currentTarget.blur()}
                      onClick={(event) => {
                        if (event.defaultPrevented || !isPlainClick(event)) return;
                        if (event.detail === 0) categoryButtonRef.current?.focus({ preventScroll: true });
                        handleFilterLinkClick(event);
                        setCategoryClosing(false);
                        setCategoryOpen(false);
                      }}
                      className={`flex min-h-9 shrink-0 items-center rounded-xl px-3 text-[14.5px] transition-colors hover:bg-[#F3EEE5] ${
                        selected ? "bg-[#EFEAE0] font-semibold text-neutral-900" : "text-neutral-700"
                      }`}
                    >
                      {value ? CATEGORY_LABELS[value] : "All categories"}
                    </Link>
                  );
                })}
              </nav>
            )}
          </div>
        </div>

        {/* Availability */}
        <fieldset>
          <legend className={legendClass} id={`${baseId}-availability`}>Availability</legend>
          <SegmentedControl
            label="Availability"
            labelledBy={`${baseId}-availability`}
            fullWidth
            value={pendingAvailability.listingType ?? ""}
            resetKey={searchKey}
            onChange={(value) => {
              const listingType = value as ListingAvailabilityType | "";
              const pendingShips = new URLSearchParams(pendingParamsRef.current).get("ships");
              const availability = listingType === ""
                ? { listingType: null, shipsWithinDays: null }
                : normalizeListingAvailability(listingType, pendingShips || null);
              navigateWith({
                type: availability.listingType,
                ships: availability.shipsWithinDays,
              });
            }}
            options={[
              { value: "", label: "All" },
              { value: "IN_STOCK", label: "In stock" },
              { value: "MADE_TO_ORDER", label: "Made to order" },
            ]}
          />
        </fieldset>

        {/* Location is a defining discovery feature, so it stays near the
            top instead of below every commercial refinement. */}
        <fieldset>
          <legend className={legendClass}>Near location</legend>
          <p className="mb-2 text-xs text-neutral-600">{hasLocation ? distanceLabel : "We round your location to about a mile."}</p>
          <div className="space-y-2.5">
            {cityHint && cityHint.query === pendingParams.get("q") && !hasLocation && !locating && (
              <button type="button" className="btn btn-sm btn-secondary max-w-full whitespace-normal" onClick={() => {
                const current = hrefWith({}, pendingParamsRef.current).split("?")[1] ?? "";
                const params = new URLSearchParams(current);
                if (params.get("q") !== cityHint.query || params.has("lat")) return;
                go(hrefWith(browseAreaChanges(current, cityHint.area), current));
              }}>
                {cityHint.label}
              </button>
            )}
            {!hasLocation ? (
              <button type="button" onClick={detectLocation} aria-disabled={locating} aria-busy={locating} className="btn btn-sm btn-secondary">
                {locating ? "Finding you…" : "Use my location"}
              </button>
            ) : (
              <div ref={distanceGroupRef} className="flex flex-wrap gap-2" role="group" aria-label={distanceLabel}>
                {RADIUS_OPTIONS.map((miles) => (
                  <Link
                    key={miles}
                    href={hrefWith({ lat, lng, radius: miles })}
                    scroll={false}
                    data-filter-changes={JSON.stringify({ lat, lng, radius: miles })}
                    onPointerUp={(event) => event.currentTarget.blur()}
                    onClick={handleFilterLinkClick}
                    aria-current={currentRadius === miles ? "true" : undefined}
                    className={chipClass(currentRadius === miles)}
                  >
                    {miles} mi
                  </Link>
                ))}
                {currentRadius && !RADIUS_OPTIONS.includes(currentRadius) && (
                  <span aria-current="true" className={chipClass(true)}>{currentRadius} mi</span>
                )}
              </div>
            )}
            {hasLocation && !currentRadius && (
              <p className="text-xs text-neutral-600">Choose a distance.</p>
            )}
            {hasLocation && currentRadius && (
              <Link href={hrefWith({ lat: null, lng: null, radius: null, area: null })} scroll={false} data-filter-changes={JSON.stringify({ lat: null, lng: null, radius: null, area: null })} onClick={handleFilterLinkClick} className="inline-block text-xs text-neutral-500 underline underline-offset-2 hover:text-neutral-800">
                Any distance
              </Link>
            )}
            {geoError && (
              <div role="alert" className="text-xs text-red-600">
                {geoError}
              </div>
            )}
          </div>
        </fieldset>

        {/* Price */}
        <fieldset>
          <legend className={legendClass}>Price (USD)</legend>
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              applyPrice();
            }}
            className="flex items-center gap-2"
          >
            <label htmlFor={`${baseId}-min`} className="sr-only">Minimum price</label>
            <input
              ref={minRef}
              id={`${baseId}-min`}
              name="min"
              type="text"
              inputMode="decimal"
              value={minInput}
              onChange={(event) => {
                minEditedRef.current = true;
                setMinEdited(true);
                setMinInput(event.target.value);
                setPriceError(null);
              }}
              placeholder="$ Min"
              aria-invalid={Boolean(priceError) || pendingMin === null || undefined}
              aria-describedby={priceError ? `${baseId}-price-error` : undefined}
              className="h-10 w-full min-w-0 rounded-md border border-stone-300 bg-white px-2 text-sm"
            />
            <span className="shrink-0 text-neutral-400" aria-hidden="true">–</span>
            <label htmlFor={`${baseId}-max`} className="sr-only">Maximum price</label>
            <input
              ref={maxRef}
              id={`${baseId}-max`}
              name="max"
              type="text"
              inputMode="decimal"
              value={maxInput}
              onChange={(event) => {
                maxEditedRef.current = true;
                setMaxEdited(true);
                setMaxInput(event.target.value);
                setPriceError(null);
              }}
              placeholder="$ Max"
              aria-invalid={Boolean(priceError) || pendingMax === null || undefined}
              aria-describedby={priceError ? `${baseId}-price-error` : undefined}
              className="h-10 w-full min-w-0 rounded-md border border-stone-300 bg-white px-2 text-sm"
            />
            <button type="submit" aria-label="Apply price" className="btn btn-sm btn-secondary shrink-0">Go</button>
          </form>
          {priceError && (
            <p id={`${baseId}-price-error`} role="alert" className="mt-1.5 text-xs text-red-700">
              {priceError}
            </p>
          )}
        </fieldset>

        {/* Ships within */}
        <fieldset>
          <legend className={legendClass}>Ships within</legend>
          <div className="flex flex-wrap gap-2">
            <button type="button" onPointerUp={(event) => event.currentTarget.blur()} onClick={() => navigateWith({ ships: null })} aria-pressed={!pendingShips} className={chipClass(!pendingShips)}>
              Any time
            </button>
            {SHIPS_WITHIN_OPTIONS.map((days) => (
              <button
                key={days}
                type="button"
                onPointerUp={(event) => event.currentTarget.blur()}
                onClick={() => {
                  const availability = listingAvailabilityAfterShipsChange(
                    currentType === "IN_STOCK" || currentType === "MADE_TO_ORDER"
                      ? currentType
                      : null,
                    days,
                  );
                  navigateWith({ type: availability.listingType, ships: days });
                }}
                aria-pressed={pendingShips === days}
                className={chipClass(pendingShips === days)}
              >
                {days} days
              </button>
            ))}
            {pendingShips && !SHIPS_WITHIN_OPTIONS.includes(pendingShips) && (
              <span aria-current="true" className={chipClass(true)}>{pendingShips} days</span>
            )}
          </div>
        </fieldset>

        {/* Shop rating */}
        <fieldset>
          <legend className={legendClass}>Shop rating</legend>
          <div className="flex flex-wrap gap-2">
            <button type="button" onPointerUp={(event) => event.currentTarget.blur()} onClick={() => navigateWith({ rating: null })} aria-pressed={!pendingRating} className={chipClass(!pendingRating)}>
              Any
            </button>
            {RATING_OPTIONS.map((stars) => (
              <button
                key={stars}
                type="button"
                onPointerUp={(event) => event.currentTarget.blur()}
                onClick={() => navigateWith({ rating: stars })}
                aria-pressed={pendingRating === stars}
                className={chipClass(pendingRating === stars)}
              >
                <span>{stars}<span aria-hidden="true">★</span><span className="sr-only"> stars</span> and up</span>
              </button>
            ))}
          </div>
        </fieldset>

        {/* Popular tags */}
        {popularTags.length > 0 && (
          <fieldset>
            <legend className={legendClass}>Popular tags</legend>
            <div className="flex flex-wrap gap-2">
              {Array.from(new Set([...selectedTags, ...pendingTags, ...popularTags])).map((tag) => {
                const active = pendingTags.includes(tag);
                return (
                  <Link
                    key={tag}
                    href={tagToggleHref(tag)}
                    scroll={false}
                    data-filter-tag={tag}
                    onPointerUp={(event) => event.currentTarget.blur()}
                    onClick={handleTagLinkClick}
                    aria-current={active ? "true" : undefined}
                    className={chipClass(active)}
                  >
                    {humanizeSearchTag(tag)}
                  </Link>
                );
              })}
            </div>
          </fieldset>
        )}

        <Link
          href={q ? `/browse?q=${encodeURIComponent(q)}` : "/browse"}
          scroll={false}
          onClick={(event) => {
            if (event.defaultPrevented || !isPlainClick(event)) return;
            event.preventDefault();
            // Reset is a new filter intent, not just a visual clear. A quick
            // next choice must compose from it while its Link is unsettled.
            resetFilterDrafts();
            go(q ? `/browse?${new URLSearchParams({ q })}` : "/browse");
          }}
          className="inline-flex min-h-11 items-center text-sm text-neutral-500 underline underline-offset-2 hover:text-neutral-800"
        >
          Reset filters
        </Link>
      </div>
    </aside>
  );
}
