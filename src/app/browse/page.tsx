// src/app/browse/page.tsx
import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import { ListingType } from "@prisma/client";
import { auth } from "@clerk/nextjs/server";
import FavoriteButton from "@/components/FavoriteButton";
import FilterSidebar from "@/components/FilterSidebar";
import MobileFilterBar from "@/components/MobileFilterBar";
import SaveSearchButton from "@/components/SaveSearchButton";
import BrowseViewControl from "@/components/BrowseViewControl";
import SortMenu from "@/components/SortMenu";
import ClickTracker from "@/components/ClickTracker";
import BrowseKeywords from "@/components/BrowseKeywords";
import FilterChipLink from "@/components/FilterChipLink";
import BrowsePendingQuery from "@/components/BrowsePendingQuery";
import BrowseQueryLink from "@/components/BrowseQueryLink";
import RollingNumber from "@/components/RollingNumber";
import { CATEGORY_LABELS, normalizeBrowseCategory } from "@/lib/categories";
import { Suspense } from "react";
import FlipList from "@/components/FlipList";
import RecentlyViewed from "@/components/RecentlyViewed";
import GuildBadge from "@/components/GuildBadge";
import ListingCard from "@/components/ListingCard";
import { citiesWithPieces, type CityLink } from "@/lib/cityCatalog";
import { areaChoices, publicAreas, RADIUS_OPTIONS } from "@/lib/searchAreas";
import { formatCityState } from "@/lib/locationDisplay";
import { getPopularListingTags } from "@/lib/popularTags";
import { getSellerRatingMap } from "@/lib/sellerRatingSummary";
import { publicListingPath, publicSellerPath } from "@/lib/publicPaths";
import { catalogSearchText } from "@/lib/catalogSearchText";
import { humanizeSearchTag, isExactMakerName, sellerNameSuggestionInputSupported } from "@/lib/searchSuggestionResults";
import { normalizeDisplayNameForLookup } from "@/lib/sanitize";
import { DEFAULT_CURRENCY, formatCurrencyCents, parseMoneyInputToCents } from "@/lib/money";
import { browsePriceRangeError } from "@/lib/browsePriceInput";
import {
  browsePhraseContext,
  firstSearchParams,
  normalizeSearchQueryParameter,
  parseBoundedDecimalParam,
  parseBoundedPositiveIntParam,
} from "@/lib/queryParams";
import { normalizeTags } from "@/lib/tags";
import { BrowseIndexSkeleton } from "@/components/LocalDiscoverySkeletons";
import {
  sellerPublicListingCards,
  type SellerPublicListingCard,
  sellerPublicNameSuggestions,
} from "@/lib/sellerProfilePublicAccess";
import { logServerError } from "@/lib/serverErrorLogger";
import { ownerFavoriteListingIds } from "@/lib/favoriteAccess";
import { defaultOpenGraphImages } from "@/lib/siteMetadata";
import { countSearchResults } from "@/lib/searchCoverage";
import { pageSearchPhrases } from "@/lib/searchTagMatches";
import { materialNames, productNames, productPlural } from "@/lib/searchSuggestionPresentation";
import { searchWordForms } from "@/lib/searchWordForms";
import {
  listingPublicCatalogPage,
  type ListingPublicCatalogFilter,
  type ListingPublicCatalogItem,
  type ListingPublicCatalogPage,
  type ListingPublicCatalogSort,
} from "@/lib/listingPublicCatalogAccess";
import {
  hasInvalidPublicCatalogPriceRange,
  isPublicCatalogTagCandidate,
} from "@/lib/listingPublicCatalogFilter";
import { listingReadinessLabel } from "@/lib/listingFulfillmentDays";
import { normalizeListingAvailability } from "@/lib/listingAvailabilityFilter";
import { ChevronRight } from "@/components/icons";

const PAGE_SIZE = 24;
const TAG_HINT_LIMIT = 20;
const BROWSE_MAX_PAGE = 500;
const MAX_SHIPS_WITHIN_DAYS = 365;
const MAX_BROWSE_RADIUS_MILES = 500;

type Search = {
  q?: string;
  page?: string;
  min?: string;
  max?: string;
  sort?: string;
  tag?: string | string[];
  category?: string;
  type?: string;
  ships?: string;
  rating?: string;
  lat?: string;
  lng?: string;
  radius?: string;
  area?: string;
  view?: string;
};

function StarsInline({ value }: { value: number }) {
  const pct = Math.max(0, Math.min(100, value * 20));
  return (
    <span
      className="relative leading-none inline-block align-middle"
      role="img"
      aria-label={`${value.toFixed(1)} out of 5 stars`}
    >
      <span className="text-neutral-300" aria-hidden="true">★★★★★</span>
      <span className="absolute inset-0 overflow-hidden" style={{ width: `${pct}%` }}>
        <span className="text-amber-500" aria-hidden="true">★★★★★</span>
      </span>
    </span>
  );
}

type ListingRow = ListingPublicCatalogItem;
type ListingWithIncludes = ListingRow & { seller: SellerPublicListingCard };

async function shopNamed(viewerId: string | null, q: string, normalized: string) {
  if (!q || !sellerNameSuggestionInputSupported(q, normalized)) return null;
  const shops = await sellerPublicNameSuggestions(viewerId, q, normalized, true, 10).catch((error) => {
    logServerError(error, { source: "browse_shop_name", level: "warning" });
    return [];
  });
  const exact = shops.filter(shop => isExactMakerName(q, shop.displayName));
  return exact.length === 1 ? { id: exact[0].id, name: exact[0].displayName } : null;
}

// Prefer exact spacing. Keep a typed singular even when only the plural is displayed.
function spacedTitlePhrase(q: string, rows: readonly ListingRow[]) {
  if (!/^[a-z]{6,32}$/i.test(q)) return null;
  const joined = q.toLowerCase();
  const canInflect = !productNames.has(joined) && !materialNames.has(joined);
  const allowPlural = canInflect && joined.endsWith("s");
  const alternatives = new Set<string>();
  const singulars = new Set<string>();
  let match: string | null = null;
  for (const row of rows) {
    const words = row.title.toLowerCase().split(/[\s-]+/);
    for (let i = 1; i < words.length; i++) {
      // Keep a comma between the two words as a boundary.
      const left = words[i - 1], right = words[i].replace(/,$/, "");
      if (left.length < 2 || right.length < 2) continue;
      const phrase = left + " " + right;
      if (left + right === joined) {
        if (match && match !== phrase) return null;
        match = phrase;
      } else if (allowPlural && joined === left + productPlural(right)) {
        const plural = joined.slice(left.length);
        if (!productNames.has(left + " " + plural) && !(materialNames.has(left) && productNames.has(plural))) continue;
        if (pageSearchPhrases([row]).split("|").includes(phrase)) alternatives.add(phrase);
      } else if (canInflect && joined.startsWith(left) && productNames.has(phrase)) {
        // Require the product word itself to match at the destination.
        // A qualifier alone can match an unrelated title.
        const noun = joined.slice(left.length);
        if (!right.startsWith(noun)) continue;
        const typed = left + " " + noun;
        if (productNames.has(typed) && productPlural(typed) === phrase
          && pageSearchPhrases([row]).split("|").includes(phrase)) singulars.add(typed);
      }
    }
  }
  const displayed = match ?? (alternatives.size === 1 ? [...alternatives][0] : null);
  if (displayed) return { phrase: displayed, onCard: true };
  return !alternatives.size && singulars.size === 1 ? { phrase: [...singulars][0], onCard: false } : null;
}

async function hydrateSellerCards(viewerUserId: string | null, rows: ListingRow[]) {
  const cards = await sellerPublicListingCards(viewerUserId, rows.map((listing) => listing.id));
  const cardByListingId = new Map(cards.map((seller) => [seller.listingId, seller]));
  return rows.flatMap((listing): ListingWithIncludes[] => {
    const seller = cardByListingId.get(listing.id);
    if (!seller || seller.sellerProfileId !== listing.sellerId) return [];
    return [{ ...listing, seller }];
  });
}


export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Search>;
}): Promise<Metadata> {
  const sp = firstSearchParams(await searchParams);
  const q = normalizeSearchQueryParameter(sp.q, 200);
  const categoryFilter = normalizeBrowseCategory(sp.category);
  let page = parseBoundedPositiveIntParam(sp.page, 1, BROWSE_MAX_PAGE);
  const hasTags = Boolean(sp.tag);
  const hasIndexBlockingFilters = Boolean(
    q ||
    sp.min ||
    sp.max ||
    sp.sort ||
    sp.type ||
    sp.ships ||
    sp.rating ||
    sp.lat ||
    sp.lng ||
    sp.radius ||
    (sp.view && sp.view !== "grid") ||
    hasTags,
  );
  if (!hasIndexBlockingFilters && page > 1) {
    // A page past the end shows the last page, so it must not claim its own URL.
    const { total } = await listingPublicCatalogPage(
      null,
      { ...(categoryFilter ? { category: categoryFilter } : {}), sort: "newest" },
      0,
      1,
    );
    page = Math.min(page, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  }
  const canonicalParams = new URLSearchParams();
  if (categoryFilter) canonicalParams.set("category", categoryFilter.toLowerCase());
  if (!hasIndexBlockingFilters && page > 1) canonicalParams.set("page", String(page));
  const canonicalQuery = canonicalParams.toString();
  const canonical = `https://thegrainline.com/browse${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  const robots = hasIndexBlockingFilters ? { index: false, follow: true } : undefined;

  if (q) {
    const title = `${q} | Handmade Woodworking | Grainline`;
    const description = `Find handmade woodworking items matching "${q}" on Grainline`;
    return { title: { absolute: title }, description, robots, openGraph: { title, description, url: canonical, images: defaultOpenGraphImages() }, alternates: { canonical } };
  }
  if (categoryFilter) {
    const label = CATEGORY_LABELS[categoryFilter] ?? categoryFilter;
    const pageSuffix = !hasIndexBlockingFilters && page > 1 ? ` - Page ${page}` : "";
    const title = `Handmade ${label}${pageSuffix} | Grainline`;
    const description = `Shop handmade ${label.toLowerCase()} from local woodworking artisans`;
    return { title: { absolute: title }, description, robots, openGraph: { title, description, url: canonical, images: defaultOpenGraphImages() }, alternates: { canonical } };
  }
  const pageSuffix = !hasIndexBlockingFilters && page > 1 ? ` - Page ${page}` : "";
  return {
    title: `Browse Handmade Woodworking${pageSuffix}`,
    description: "Browse thousands of unique handmade woodworking pieces from local artisans",
    openGraph: {
      title: "Browse Handmade Woodworking",
      description: "Browse thousands of unique handmade woodworking pieces from local artisans",
      url: canonical,
      images: defaultOpenGraphImages(),
    },
    robots,
    alternates: { canonical },
  };
}

export default function BrowsePage(props: {
  searchParams: Promise<Search>;
}) {
  return (
    <Suspense fallback={<BrowseIndexSkeleton />}>
      <BrowsePendingQuery>
        <BrowseContent {...props} />
      </BrowsePendingQuery>
    </Suspense>
  );
}

async function BrowseContent({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  const rawParams = await searchParams;
  const sp = firstSearchParams(rawParams);

  // Resolve the optional viewer for block-aware catalog and seller authorities.
  const { userId } = await auth();
  let meDbId: string | null = null;
  if (userId) {
    const me = await userIdByClerkId(prisma, userId);
    meDbId = me?.id ?? null;
  }
  const q = normalizeSearchQueryParameter(sp.q, 200);
  const normalizedDisplayNameQuery = normalizeDisplayNameForLookup(q);
  const min = sp.min ?? "";
  const max = sp.max ?? "";
  const sortRaw = sp.sort ?? "";
  const supportedSorts = new Set<ListingPublicCatalogSort>([
    "newest",
    "relevant",
    "popular",
    "price_asc",
    "price_desc",
  ]);
  const defaultSort: ListingPublicCatalogSort = q ? "relevant" : "newest";
  const sort = supportedSorts.has(sortRaw as ListingPublicCatalogSort)
    && (sortRaw !== "relevant" || Boolean(q))
    ? sortRaw as ListingPublicCatalogSort
    : defaultSort;
  if (sortRaw && sortRaw !== sort) {
    // The sort menus, the mobile sheet and Save search all read the address,
    // so an unsupported sort is dropped from it rather than shown as nothing.
    const canonical = new URLSearchParams();
    for (const [key, value] of Object.entries(rawParams)) {
      if (key === "sort" || value == null) continue;
      for (const item of Array.isArray(value) ? value : [value]) canonical.append(key, item);
    }
    const qs = canonical.toString();
    redirect(`/browse${qs ? `?${qs}` : ""}`);
  }
  const view = sp.view === "list" ? "list" : "grid";

  const rawTag = rawParams.tag;
  const selectedTags = normalizeTags(
    rawTag == null ? [] : Array.isArray(rawTag) ? rawTag : [rawTag],
    10,
  );

  const pageNum = parseBoundedPositiveIntParam(sp.page, 1, BROWSE_MAX_PAGE);

  // New filters
  const categoryFilter = normalizeBrowseCategory(sp.category);
  const requestedTypeFilter = sp.type === "IN_STOCK" ? ListingType.IN_STOCK
    : sp.type === "MADE_TO_ORDER" ? ListingType.MADE_TO_ORDER
    : null;
  const requestedShipsFilter = sp.ships ? parseBoundedPositiveIntParam(sp.ships, 0, MAX_SHIPS_WITHIN_DAYS) : null;
  const {
    listingType: typeFilter,
    shipsWithinDays: shipsFilter,
  } = normalizeListingAvailability(requestedTypeFilter, requestedShipsFilter);
  const ratingFilter = parseBoundedDecimalParam(sp.rating, 1, 5);
  const latFilter = parseBoundedDecimalParam(sp.lat, -90, 90);
  const lngFilter = parseBoundedDecimalParam(sp.lng, -180, 180);
  const radiusFilter = parseBoundedDecimalParam(sp.radius, 1, MAX_BROWSE_RADIUS_MILES);
  const hasLocationFilter = latFilter !== null && lngFilter !== null && radiusFilter !== null;
  const [popularTags, metros] = await Promise.all([
    getPopularListingTags(q ? 200 : 12),
    browseCities(),
  ]);
  // The optional slug is display metadata. The existing location filter
  // alone controls catalog results. Never infer a city from a device point.
  const areas = metros?.length ? publicAreas(metros) : [];
  const selectedArea = hasLocationFilter && sp.area
    ? areas.find(area => area.slug === sp.area && area.lat === latFilter && area.lng === lngFilter)
    : undefined;
  const areaName = selectedArea && formatCityState(selectedArea.name, selectedArea.state);

  const minCents = parseMoneyInputToCents(min);
  const maxCents = parseMoneyInputToCents(max);
  const priceError = browsePriceRangeError(min, max)
    ?? ((min !== "" && minCents === null) || (max !== "" && maxCents === null)
      ? "Use plain price amounts like 1250 or 49.99, then apply your price filters."
      : null);
  const boundedMinCents = minCents ?? undefined;
  const boundedMaxCents = maxCents ?? undefined;

  let catalogText = q ? catalogSearchText(q) : "";
  // Partial tag matches use cached popular tags instead of per-request unnest.
  let matchingTags: string[] = [];
  if (q) {
    const searchWords = catalogText.split(/\s+/).filter(Boolean).slice(0, 6);
    if (searchWords.length > 0) {
      const lowerWords = searchWords.flatMap((word) => searchWordForms(word));
      matchingTags = popularTags
        .filter(isPublicCatalogTagCandidate)
        .filter((tag) => lowerWords.some((word) => tag.toLowerCase().includes(word)));
    }
  }

  // The reader uses substrings for titles but whole words for tags. Keep
  // "bowls" eligible even if it is only a tag outside the popular list.
  if (catalogText !== q) {
    const sent = new Set(catalogText.toLowerCase().split(/\s+/u).slice(0, 6));
    const included = matchingTags.slice(0, TAG_HINT_LIMIT);
    const exact = [...new Set(q.toLowerCase().split(/\s+/u).slice(0, 6))]
      .filter(word => /^[a-z0-9-]{1,24}$/.test(word) && !sent.has(word))
      .filter(word => !included.includes(word));
    // When full, use the original query without displacing another match.
    if (exact.length > 0) {
      if (included.length + exact.length <= TAG_HINT_LIMIT) matchingTags.push(...exact);
      else catalogText = q;
    }
  }

  const explicitFilters: ListingPublicCatalogFilter = {
    ...(selectedTags.length > 0 ? { selectedTags } : {}),
    ...(boundedMinCents !== undefined ? { minPriceCents: boundedMinCents } : {}),
    ...(boundedMaxCents !== undefined ? { maxPriceCents: boundedMaxCents } : {}),
    ...(categoryFilter ? { category: categoryFilter } : {}),
    ...(typeFilter || shipsFilter
      ? { listingType: typeFilter ?? ListingType.IN_STOCK }
      : {}),
    ...(shipsFilter ? { shipsWithinDays: shipsFilter } : {}),
    ...(ratingFilter !== null ? { minimumSellerRating: ratingFilter } : {}),
    ...(hasLocationFilter ? {
      locationLat: latFilter!,
      locationLng: lngFilter!,
      locationRadiusMiles: radiusFilter!,
    } : {}),
  };
  let catalogFilter: ListingPublicCatalogFilter = {
    ...explicitFilters,
    ...(q ? {
      query: catalogText,
      ...(normalizedDisplayNameQuery
        ? { normalizedSellerQuery: normalizedDisplayNameQuery }
        : {}),
      ...(matchingTags.length > 0 ? { partialTagMatches: matchingTags.slice(0, TAG_HINT_LIMIT) } : {}),
    } : {}),
    sort,
  };


  const invalidPriceRange = Boolean(priceError) || hasInvalidPublicCatalogPriceRange(
    boundedMinCents,
    boundedMaxCents,
  );
  // Never drop a selected tag and silently broaden a shopper's search.
  const invalidTag = selectedTags.find(tag => !isPublicCatalogTagCandidate(tag));
  const invalidFilters = invalidPriceRange || invalidTag !== undefined;

  let catalogPage: ListingPublicCatalogPage = invalidFilters
    ? Object.freeze({ total: 0, listings: Object.freeze([]), categoryCounts: Object.freeze([]) })
    : await listingPublicCatalogPage(
      meDbId,
      catalogFilter,
      (pageNum - 1) * PAGE_SIZE,
      PAGE_SIZE,
    );
  // Never replace a hint on a nonempty search. A blank page can still have
  // earlier results. Only try an exact phrase omitted by the catalog limit.
  if (!invalidFilters && catalogPage.total === 0 && matchingTags.length > TAG_HINT_LIMIT
    && (!userId || meDbId !== null)) {
    const slug = q.toLowerCase().replace(/\s+/gu, "-");
    // PostgreSQL character classes vary by locale. Keep Unicode in the
    // ordinary search and avoid introducing an unverified extra hint.
    if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && matchingTags.indexOf(slug) >= TAG_HINT_LIMIT) {
      catalogFilter = { ...catalogFilter, partialTagMatches: [slug] };
      catalogPage = await listingPublicCatalogPage(meDbId, catalogFilter, (pageNum - 1) * PAGE_SIZE, PAGE_SIZE);
    }
  }
  const total = catalogPage.total;
  const totalPages = Math.min(BROWSE_MAX_PAGE, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const clampedPage = Math.min(Math.max(pageNum, 1), totalPages);
  if (total > 0 && clampedPage !== pageNum) {
    catalogPage = await listingPublicCatalogPage(
      meDbId,
      catalogFilter,
      (clampedPage - 1) * PAGE_SIZE,
      PAGE_SIZE,
    );
  }
  const listings = await hydrateSellerCards(meDbId, [...catalogPage.listings]);
  // The reader scores the expanded query. When "bowls" becomes "bowl",
  // keep the first visible exact title ahead of the inferred title on this
  // page. Preserve every other card's relative order and explicit sorts.
  if (sort === "relevant" && catalogText !== q) {
    const typedTitle = q.toLowerCase();
    const inferredTitle = catalogText.toLowerCase();
    const typed = listings.findIndex(row => row.title.toLowerCase() === typedTitle);
    if (typed > 0) {
      const inferred = listings.findIndex(row => row.title.toLowerCase() === inferredTitle);
      if (inferred >= 0 && inferred < typed) {
        listings.splice(inferred, 0, ...listings.splice(typed, 1));
      }
    }
  }

  const visiblePopularTags = popularTags.filter(isPublicCatalogTagCandidate).slice(0, 12);

  // Saved set for current user
  let savedSet = new Set<string>();
  if (meDbId && listings.length) {
    savedSet = await ownerFavoriteListingIds(meDbId, listings.map((listing) => listing.id));
  }

  // Seller ratings for display
  const sellerIds = Array.from(new Set(listings.map((l) => l.sellerId)));
  let sellerRatings = await getSellerRatingMap(sellerIds);

  // URL helpers
  function makePageHref(n: number) {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (min) p.set("min", min);
    if (max) p.set("max", max);
    if (sort && sort !== (q ? "relevant" : "newest")) p.set("sort", sort);
    if (categoryFilter) p.set("category", categoryFilter);
    if (typeFilter) p.set("type", typeFilter);
    if (shipsFilter) p.set("ships", String(shipsFilter));
    if (ratingFilter) p.set("rating", String(ratingFilter));
    if (hasLocationFilter) {
      p.set("lat", sp.lat!.trim());
      p.set("lng", sp.lng!.trim());
      p.set("radius", String(radiusFilter));
      if (selectedArea) p.set("area", selectedArea.slug);
    }
    for (const t of selectedTags) p.append("tag", t);
    if (view !== "grid") p.set("view", view);
    p.set("page", String(n));
    return `/browse?${p.toString()}`;
  }

  // Build removable filters before the empty-results return too; otherwise a
  // visitor can see that filters caused zero results but cannot remove them.
  function currentBrowseParams(query = q) {
    const p = new URLSearchParams();
    if (query) p.set("q", query);
    if (min) p.set("min", min);
    if (max) p.set("max", max);
    if (sort !== (q ? "relevant" : "newest")) p.set("sort", sort);
    if (categoryFilter) p.set("category", categoryFilter);
    if (typeFilter) p.set("type", typeFilter);
    if (shipsFilter) p.set("ships", String(shipsFilter));
    if (ratingFilter) p.set("rating", String(ratingFilter));
    if (hasLocationFilter) {
      p.set("lat", sp.lat!.trim());
      p.set("lng", sp.lng!.trim());
      p.set("radius", String(radiusFilter));
      if (selectedArea) p.set("area", selectedArea.slug);
    }
    for (const t of selectedTags) p.append("tag", t);
    if (view !== "grid") p.set("view", view);
    return p;
  }
  // Only offer a place the shopper actually typed. A shared city name
  // needs an explicit choice in header search, never a guessed center.
  const cityMatches = q && rawParams.q === q && !sp.lat && !sp.lng && !sp.area && !sp.radius
    && ![rawParams.type, rawParams.min, rawParams.max].some(Array.isArray)
    ? areaChoices(q, areas, currentBrowseParams()) : [];
  const typedCity = cityMatches.length === 1 ? areas.find(city => city.slug === cityMatches[0].slug) : undefined;
  const cityHint = typedCity && {
    area: typedCity, query: q, label: `Within 50 mi of ${formatCityState(typedCity.name, typedCity.state)}`,
  };

  function browseHrefWithout(keys: string[], tag?: string) {
    const p = currentBrowseParams();
    for (const key of keys) p.delete(key);
    if (tag !== undefined) {
      const remaining = p.getAll("tag").filter((t) => t !== tag);
      p.delete("tag");
      for (const t of remaining) p.append("tag", t);
    }
    const query = p.toString();
    return query ? `/browse?${query}` : "/browse";
  }
  const appliedMinLabel = boundedMinCents !== undefined
    ? formatCurrencyCents(boundedMinCents, DEFAULT_CURRENCY)
    : null;
  const appliedMaxLabel = boundedMaxCents !== undefined
    ? formatCurrencyCents(boundedMaxCents, DEFAULT_CURRENCY)
    : null;
  const priceChipLabel = priceError
    ? "Price needs adjustment"
    : appliedMinLabel && appliedMaxLabel
    ? `${appliedMinLabel}–${appliedMaxLabel}`
    : appliedMinLabel
      ? `${appliedMinLabel} and up`
      : appliedMaxLabel
        ? `Up to ${appliedMaxLabel}`
        : "";
  const locationKeys = ["lat", "lng", "radius", "area"];
  const activeFilterChips: Array<{ key: string; label: string; href: string; removeKeys: string[]; removeTag?: string }> = [
    ...(categoryFilter
      ? [{ key: "category", label: CATEGORY_LABELS[categoryFilter] ?? categoryFilter, href: browseHrefWithout(["category"]), removeKeys: ["category"] }]
      : []),
    ...(typeFilter
      ? [{ key: "type", label: typeFilter === ListingType.IN_STOCK ? "In stock" : "Made to order", href: browseHrefWithout(["type", "ships"]), removeKeys: ["type", "ships"] }]
      : []),
    ...(shipsFilter
      ? [{ key: "ships", label: `Ships within ${shipsFilter} days`, href: browseHrefWithout(["ships"]), removeKeys: ["ships"] }]
      : []),
    ...(ratingFilter
      ? [{ key: "rating", label: `${ratingFilter}+ stars`, href: browseHrefWithout(["rating"]), removeKeys: ["rating"] }]
      : []),
    ...(hasLocationFilter
      ? [{
          key: "location",
          label: areaName ? `Shops within ${radiusFilter} mi of ${areaName}` : `Within ${radiusFilter} mi`,
          href: browseHrefWithout(locationKeys), removeKeys: locationKeys,
        }]
      : []),
    ...(priceChipLabel
      ? [{ key: "price", label: priceChipLabel, href: browseHrefWithout(["min", "max"]), removeKeys: ["min", "max"] }]
      : []),
    ...selectedTags.map((tag) => ({
      key: `tag:${tag}`,
      label: humanizeSearchTag(tag),
      href: browseHrefWithout([], tag),
      removeKeys: [] as string[],
      removeTag: tag,
    })),
  ];
  const clearFilterKeys = ["category", "type", "ships", "rating", ...locationKeys, "min", "max", "tag"];
  const clearFiltersHref = browseHrefWithout(clearFilterKeys);
  const keywordFilters = currentBrowseParams("");
  // A deliberate Newest choice must survive a native GET that adds keywords.
  if (!q && sortRaw === "newest") keywordFilters.set("sort", "newest");
  // The sign-in hint changes this row’s position when results run out. Keep its open editor.
  const activeFiltersRow = activeFilterChips.length > 0 && (
    <div key="active-filters" role="group" aria-label="Active filters" className="flex flex-wrap items-center gap-2">
      {activeFilterChips.map((chip) => (
        <FilterChipLink key={chip.key} href={chip.href} label={chip.label} removeKeys={chip.removeKeys} removeTag={chip.removeTag} />
      ))}
      <BrowseKeywords q={q} filters={keywordFilters.toString()} />
      {selectedTags.length > 1 && activeFilterChips.length > selectedTags.length && (
        <BrowseQueryLink href={browseHrefWithout(["tag"])} removeKeys={["tag"]} className="text-sm underline">
          Clear tags
        </BrowseQueryLink>
      )}
      {activeFilterChips.length > 1 && (
        <FilterChipLink
          href={clearFiltersHref}
          removeKeys={clearFilterKeys}
          label="Clear all"
          variant="clear"
        />
      )}
    </div>
  );

  // Use the requested page before clamping. Never count invalid input,
  // inconsistent seller cards or the featured suggestions as search results.
  const measureSearch = q && !invalidFilters && (rawParams.page === undefined || rawParams.page === "1")
    && listings.length === Math.min(PAGE_SIZE, total);
  const filtered = activeFilterChips.length > 0;

  // Keep a single live count under the heading across result and empty states.
  // A rejected query or incomplete page cannot confirm the displayed total.
  const activeFilterCount = activeFilterChips.length;
  const expectedCards = Math.min(PAGE_SIZE, total - (clampedPage - 1) * PAGE_SIZE);
  const resultCount = (
    <p
      role={listings.length === expectedCards ? "status" : undefined}
      aria-atomic="true"
      className={total === 0 ? "sr-only" : "text-sm text-neutral-500 mt-0.5"}
    >
      {!invalidFilters && (
        <>
          <RollingNumber value={total} /> {total === 1 ? "result" : "results"}
          {activeFilterCount > 0 && (
            <> · {activeFilterCount} filter{activeFilterCount !== 1 ? "s" : ""} active</>
          )}
          {totalPages > 1 && <span className="sr-only">. Page {clampedPage} of {totalPages}.</span>}
          {total > BROWSE_MAX_PAGE * PAGE_SIZE && (
            <> · Showing the first {(BROWSE_MAX_PAGE * PAGE_SIZE).toLocaleString("en-US")}. Narrow your search to see more.</>
          )}
        </>
      )}
    </p>
  );

  const saveLocationHint = !userId && hasLocationFilter ? "save-search-location-hint" : undefined;
  const locationNotice = saveLocationHint && (
    <p id={saveLocationHint} className="text-sm text-neutral-600">
      Signing in clears your location filter. Set it again before saving.
    </p>
  );

  // ── No results experience ──────────────────────────────────────────────────
  if (total === 0) {
    const filterError = priceError ?? (invalidTag ? `The “${humanizeSearchTag(invalidTag)}” tag isn’t supported. Remove it to update your filters.` : null);
    const heading = priceError ? "Adjust your price filters"
      : invalidTag ? "Adjust your tag filters"
      : q ? `No pieces found for "${q}"` : "No pieces found";
    // Suggestions can replace the search words, but must honor every selected filter.
    const showSuggestions = !invalidFilters && (Boolean(q) || !filtered);
    const incompleteLocation = !hasLocationFilter && [sp.lat, sp.lng, sp.radius].some(value => value != null);
    const canSave = !invalidFilters && !incompleteLocation && (Boolean(q) || filtered);
    const widerRadius = !invalidFilters && hasLocationFilter
      ? RADIUS_OPTIONS.find(miles => Number(miles) > radiusFilter)
      : undefined;
    const widerParams = currentBrowseParams();
    if (widerRadius) widerParams.set("radius", widerRadius);
    const featuredPage = showSuggestions
      ? await listingPublicCatalogPage(meDbId, { ...explicitFilters, sort: "popular" }, 0, 4)
      : { listings: [] };
    const featured = await hydrateSellerCards(meDbId, [...featuredPage.listings]);
    const spacing = measureSearch && rawParams.q === q && (!userId || meDbId !== null)
      && featured.length === featuredPage.listings.length
      && (hasLocationFilter || !(sp.area || sp.lat || sp.lng || sp.radius))
      ? spacedTitlePhrase(q, featured) : null;
    // Give only a recognized compound on a displayed card the stronger label.
    // Keep material splits and competing whole terms among neutral suggestions.
    const wholeTag = spacing && (selectedTags.includes(q.toLowerCase())
      || popularTags.some(tag => tag.toLowerCase() === q.toLowerCase()));
    const spaced = spacing && (spacing.onCard || !wholeTag) ? spacing.phrase : null;
    const correction = spaced && spacing?.onCard && !wholeTag && productNames.has(spaced)
      && featured.some(row => pageSearchPhrases([row]).split("|").includes(spaced))
      ? spaced : null;
    const fallbackTags = visiblePopularTags.slice(0, 3).filter(t => humanizeSearchTag(t).toLowerCase() !== spaced);
    const suggestedTerms = spaced && !correction ? [spaced, ...fallbackTags] : fallbackTags;
    const [featuredFavorites, featuredRatings] = await Promise.all([
      meDbId && featured.length > 0
        ? ownerFavoriteListingIds(meDbId, featured.map((listing) => listing.id))
        : Promise.resolve(new Set<string>()),
      getSellerRatingMap(Array.from(new Set(featured.map((listing) => listing.sellerId)))),
    ]);
    savedSet = featuredFavorites;
    sellerRatings = featuredRatings;
    if (measureSearch) await countSearchResults(0, filtered);

    return (
      <div className="bg-[#F7F5F0] min-h-[100svh]">
      <main className="p-4 sm:p-6 lg:p-8 max-w-[1600px] mx-auto">
        <MobileFilterBar popularTags={visiblePopularTags} areaName={areaName} cityHint={cityHint} />
        <div className="flex flex-col md:flex-row gap-4 md:gap-6 md:items-start">
          <div className="self-start">
            <FilterSidebar popularTags={visiblePopularTags} areaName={areaName} cityHint={cityHint} />
          </div>
          <div className="flex-1 min-w-0 space-y-8">
            <div className="space-y-2">
              <div>
                <h1 className="font-display text-2xl font-semibold">
                  {heading}
                </h1>
                {resultCount}
                {correction && (
                  <BrowseQueryLink
                    href={`/browse?${currentBrowseParams(correction)}`}
                    changes={{ q: correction }}
                    forQuery={q}
                    prefetch={false}
                    className="inline-block py-1 text-base underline underline-offset-4"
                  >
                    Did you mean <strong>{correction}</strong>?
                  </BrowseQueryLink>
                )}
              </div>
              <p role={filterError ? "alert" : undefined} className="text-neutral-500 text-sm">
                {filterError ?? "Try broadening your search or browse all makers."}
              </p>
            </div>

            {activeFiltersRow}
            {canSave && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-4">
                  {widerRadius && (
                    <BrowseQueryLink
                      href={`/browse?${widerParams}`}
                      changes={{ radius: widerRadius }}
                      widenFrom={{ lat: sp.lat!, lng: sp.lng!, radius: sp.radius! }}
                      className="text-sm font-medium underline"
                    >
                      Search within {widerRadius} mi
                    </BrowseQueryLink>
                  )}
                  {q && filtered && (
                    <BrowseQueryLink href={browseHrefWithout(["q"])} removeKeys={["q"]} className="text-sm underline">
                      Remove keywords
                    </BrowseQueryLink>
                  )}
                  <SaveSearchButton signedIn={!!userId} describedBy={saveLocationHint} />
                </div>
                {locationNotice}
              </div>
            )}

            {showSuggestions && suggestedTerms.length > 0 && (
              <div>
                <div className="font-medium mb-2">Try searching for:</div>
                <div className="flex flex-wrap gap-2">
                  {suggestedTerms.map((t) => (
                    <BrowseQueryLink
                      key={t}
                      href={`/browse?${currentBrowseParams(t)}`}
                      changes={{ q: t }}
                      forQuery={t === spaced ? q : undefined}
                      prefetch={t === spaced ? false : undefined}
                      className="rounded-full bg-[#EFEAE0] px-3 py-1 text-sm font-medium text-neutral-800 hover:bg-[#E3DCCB] transition-colors"
                    >
                      {humanizeSearchTag(t)}
                    </BrowseQueryLink>
                  ))}
                </div>
              </div>
            )}

            {featured.length > 0 && (
              <div>
                <div className="font-medium mb-3">
                  {filtered ? "Featured listings within your filters" : "Featured listings"}
                </div>
                <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-x-3 gap-y-6 sm:gap-x-4 sm:gap-y-8">
                  {featured.map((listing) => (
                    <GridCard key={listing.id} l={listing} />
                  ))}
                </ul>
              </div>
            )}

            <Link href={view === "list" ? "/browse?view=list" : "/browse"} className="btn btn-secondary">
              Browse all listings
            </Link>
          </div>
        </div>
      </main>
      </div>
    );
  }

  // Link the shop whose exact name was searched, even when other shops' pieces
  // fill the page. Two distinct shops with the same displayed name are ambiguous.
  const named = q ? listings.filter(l => isExactMakerName(q, l.seller.displayName)) : [];
  const maker = named.length
    ? named.every(l => l.sellerId === named[0].sellerId) ? { id: named[0].sellerId, name: named[0].seller.displayName } : null
    : clampedPage === 1 ? await shopNamed(meDbId, q, normalizedDisplayNameQuery) : null;

  // ── Pager component ────────────────────────────────────────────────────────
  const Pager = () => totalPages <= 1 ? null : (
    <nav className="flex items-center gap-2 text-sm">
      {clampedPage > 1 ? (
        <BrowseQueryLink href={makePageHref(clampedPage - 1)} changes={{ page: String(clampedPage - 1) }} className="btn btn-sm btn-secondary">← Prev</BrowseQueryLink>
      ) : (
        <span aria-disabled="true" className="btn btn-sm btn-secondary pointer-events-none opacity-45">← Prev</span>
      )}
      {totalPages > 1 && (
        <span className="px-2 text-neutral-500">
          Page <span className="font-medium">{clampedPage}</span> of {totalPages}
        </span>
      )}
      {clampedPage < totalPages ? (
        <BrowseQueryLink href={makePageHref(clampedPage + 1)} changes={{ page: String(clampedPage + 1) }} className="group inline-flex items-center gap-1 btn btn-sm btn-secondary">
          Next
          <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </BrowseQueryLink>
      ) : (
        <span aria-disabled="true" className="inline-flex items-center gap-1 btn btn-sm btn-secondary pointer-events-none opacity-45">
          Next
          <ChevronRight size={14} className="shrink-0" />
        </span>
      )}
    </nav>
  );

  // ── Grid card renderer ─────────────────────────────────────────────────────
  function GridCard({ l }: { l: ListingWithIncludes }) {
    const shop = sellerRatings.get(l.sellerId);
    return (
      <ClickTracker listingId={l.id} flipId={l.id}>
        <ListingCard
          listing={{
            id: l.id,
            title: l.title,
            priceCents: l.priceCents,
            currency: l.currency,
            status: l.status,
            listingType: l.listingType,
            stockQuantity: l.listingType === "IN_STOCK" ? (l.stockQuantity ?? 0) : l.stockQuantity,
            photoUrl: l.photos[0]?.url ?? null,
            photoAltText: l.photos[0]?.altText ?? null,
            secondPhotoUrl: l.photos[1]?.url ?? null,
            secondPhotoAltText: l.photos[1]?.altText ?? null,
            seller: {
              id: l.sellerId,
              displayName: l.seller.displayName ?? null,
              avatarImageUrl: l.seller.avatarImageUrl ?? l.seller.ownerImageUrl ?? null,
              guildLevel: l.seller.guildLevel ?? null,
              city: l.seller.city ?? null,
              state: l.seller.state ?? null,
              acceptingNewOrders: l.seller.acceptingNewOrders ?? null,
            },
            rating: shop && shop.count > 0 ? { avg: shop.avg, count: shop.count } : null,
          }}
          initialSaved={savedSet.has(l.id)}
          variant="grid"
        />
      </ClickTracker>
    );
  }

  // ── List card renderer ─────────────────────────────────────────────────────
  function ListCard({ l }: { l: ListingWithIncludes }) {
    const img = l.photos[0]?.url ?? "/favicon.ico";
    const sellerName = l.seller.displayName ?? "Maker";
    const shop = sellerRatings.get(l.sellerId);
    const displayedRating = shop ? Math.round(shop.avg * 10) / 10 : 0;
    const isInStock = l.listingType === "IN_STOCK";
    const outOfStock = l.status === "SOLD_OUT" || (isInStock && (l.stockQuantity ?? 0) <= 0);
    const processingLabel = outOfStock || l.seller.acceptingNewOrders === false
      ? null
      : listingReadinessLabel(l);

    return (
      <div className="relative flex">
        <div className="photo-save-surface relative shrink-0 w-28 sm:w-40 aspect-[4/5] overflow-hidden rounded-xl bg-neutral-100">
          <Link href={publicListingPath(l.id, l.title)} className="block h-full w-full">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt={l.photos[0]?.altText ?? l.title} src={img} loading="lazy" width={176} height={220} className="h-full w-full object-cover" />
          </Link>
          <FavoriteButton listingId={l.id} initialSaved={savedSet.has(l.id)} />
        </div>
        <div className="flex-1 min-w-0 pl-4 pt-1">
          <div className="flex flex-col gap-0.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
            <Link href={publicListingPath(l.id, l.title)} className="min-w-0 break-words font-medium hover:underline leading-snug">
              {l.title}
            </Link>
            <div className="shrink-0 font-medium">{formatCurrencyCents(l.priceCents, l.currency)}</div>
          </div>

          <div className="flex items-center flex-wrap gap-1.5 mt-0.5">
            <Link href={publicSellerPath(l.sellerId, l.seller.displayName)} className="text-[13px] text-neutral-500 hover:underline">
              {sellerName}
            </Link>
            <GuildBadge level={l.seller.guildLevel} showLabel={false} size={22} />
          </div>
          {l.seller.acceptingNewOrders === false && (
            <span className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5 mt-1 inline-block">
              Not accepting new orders
            </span>
          )}

          {shop && shop.count > 0 && (
            <div className="flex items-center gap-1.5 text-xs text-neutral-600 mt-1">
              <StarsInline value={displayedRating} />
              <span>{displayedRating.toFixed(1)}</span>
              <span className="text-neutral-500">({shop.count})</span>
            </div>
          )}

          <div className="mt-1.5 text-[13px] text-neutral-500">
            {isInStock ? (
              outOfStock ? (
                <span className="text-red-600">
                  {l.status === "ACTIVE" ? "Unavailable" : "Out of Stock"}
                </span>
              ) : (
                <span className="text-green-700">
                  In Stock{l.stockQuantity != null ? ` (${l.stockQuantity})` : ""}
                  {processingLabel && ` · ${processingLabel}`}
                </span>
              )
            ) : (
              <span>
                Made to order
                {processingLabel && ` · ${processingLabel}`}
              </span>
            )}
          </div>
        </div>
      </div>
    );
  }


  // ── Page render ────────────────────────────────────────────────────────────
  if (measureSearch) await countSearchResults(total, filtered);

  return (
    <div className="bg-[#F7F5F0] min-h-[100svh]">
    <main
      className="p-4 sm:p-6 lg:p-8 max-w-[1600px] mx-auto"
      data-search-context={browsePhraseContext(q, rawParams)}
      data-search-phrases={pageSearchPhrases(listings)}
    >
      <MobileFilterBar popularTags={visiblePopularTags} areaName={areaName} cityHint={cityHint} />
      <div className="flex flex-col md:flex-row gap-4 md:gap-6 md:items-start">
        {/* Left sidebar */}
        <div className="self-start">
          <FilterSidebar popularTags={visiblePopularTags} areaName={areaName} cityHint={cityHint} />
        </div>

        {/* Main content */}
        <div className="flex-1 min-w-0 space-y-4">
          {/* Top bar: result count, view toggle, save search, pager */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="font-display text-3xl font-semibold [overflow-wrap:anywhere]">
                {q ? (
                  <>Results for <span className="italic">&quot;{q}&quot;</span></>
                ) : categoryFilter ? (
                  CATEGORY_LABELS[categoryFilter] ?? "Browse"
                ) : (
                  "Browse"
                )}
              </h1>
              {resultCount}
              {maker && (
                <Link
                  href={publicSellerPath(maker.id, maker.name)}
                  className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4 [overflow-wrap:anywhere]"
                >
                  View maker {maker.name}
                </Link>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <SortMenu />
                {(Boolean(q) || activeFilterCount > 0) && (
                  <SaveSearchButton signedIn={!!userId} describedBy={saveLocationHint} />
                )}
              </div>
              {/* View toggle: the white thumb slides between Grid and List
                  (the control is kept across the navigation and moves as
                  soon as it is clicked). */}
              <div className="flex flex-wrap items-center gap-2">
                <BrowseViewControl />
                {/* Phones use the bottom pager, so the first products stay high on the screen. */}
                <div className="hidden md:block">
                  <Pager />
                </div>
              </div>
            </div>
          </div>

          {locationNotice}
          {activeFiltersRow}

          {/* Listings */}
          <FlipList
            className={view === "grid"
              ? "grid grid-cols-2 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-x-3 gap-y-6 sm:gap-x-4 sm:gap-y-8"
              : "space-y-4"}
            itemKey={`${view}:${listings.map((l) => l.id).join(",")}`}
          >
            {view === "grid"
              ? listings.map((l) => <GridCard key={l.id} l={l} />)
              : listings.map((l) => (
                  <ClickTracker key={l.id} listingId={l.id} flipId={l.id} className="border-b border-stone-200/70 pb-4 last:border-b-0">
                    <ListCard l={l} />
                  </ClickTracker>
                ))}
          </FlipList>

          {/* Bottom pager */}
          {totalPages > 1 && (
            <div className="pt-4 flex justify-center">
              <Pager />
            </div>
          )}
        </div>
      </div>

      {/* Recently Viewed */}
      <div className="py-10">
        <Suspense>
          <RecentlyViewed />
        </Suspense>
      </div>

      {/* Browse by city */}
      <BrowseByCity metros={metros} />
    </main>
    </div>
  );
}

async function browseCities(): Promise<CityLink[]> {
  try {
    return await citiesWithPieces();
  } catch {
    return [];
  }
}

function BrowseByCity({ metros }: { metros: CityLink[] }) {

  if (metros.length === 0) return null;

  const majors = metros.filter((m) => !m.parentMetroId);
  const children = metros.filter((m) => m.parentMetroId);

  return (
    <section className="border-t border-stone-200/70 pt-8">
      <h2 className="text-base font-semibold text-neutral-800 mb-4">Browse by city</h2>
      <div className="space-y-4">
        {majors.map((major) => {
          const subs = children.filter((c) => c.parentMetroId === major.id);
          return (
            <div key={major.id}>
              <Link
                href={`/browse/${major.slug}`}
                className="text-sm font-medium text-neutral-900 hover:underline"
              >
                {formatCityState(major.name, major.state)}
              </Link>
              {subs.length > 0 && (
                <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
                  {subs.map((sub) => (
                    <Link
                      key={sub.id}
                      href={`/browse/${sub.slug}`}
                      className="text-xs text-neutral-500 hover:underline"
                    >
                      {sub.name}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
