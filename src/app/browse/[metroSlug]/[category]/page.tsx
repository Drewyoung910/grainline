// src/app/browse/[metroSlug]/[category]/page.tsx
// City + category filtered browse page — e.g. /browse/austin-tx/furniture

import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { Category } from "@prisma/client";
import { CATEGORY_LABELS, CATEGORY_VALUES } from "@/lib/categories";
import ClickTracker from "@/components/ClickTracker";
import ListingCard from "@/components/ListingCard";
import { safeJsonLd } from "@/lib/json-ld";
import { publicListingPath } from "@/lib/publicPaths";
import { listingPublicCatalogPage } from "@/lib/listingPublicCatalogAccess";
import { cityLocationFilter } from "@/lib/cityCatalog";
import { formatCurrencyMinorUnitAmount } from "@/lib/money";
import { formatCityState } from "@/lib/locationDisplay";
import { sellerPublicListingCards } from "@/lib/sellerProfilePublicAccess";
import { ownerFavoriteListingIds } from "@/lib/favoriteAccess";
import { defaultOpenGraphImages } from "@/lib/siteMetadata";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import LocationBrowseSortSelect from "@/components/LocationBrowseSortSelect";
import { normalizeLocationBrowseSort } from "@/lib/browseSortOptions";
import CatalogPager from "@/components/CatalogPager";
import {
  CATALOG_PAGE_SIZE,
  type CatalogQuery,
  catalogPageHref,
  catalogPageNeedsRedirect,
  catalogPageNumber,
  readCatalogSlice,
} from "@/lib/catalogPaging";

const BASE_URL = "https://thegrainline.com";

// ---------------------------------------------------------------------------
// generateMetadata
// ---------------------------------------------------------------------------
export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ metroSlug: string; category: string }>;
  searchParams: Promise<CatalogQuery>;
}): Promise<Metadata> {
  const [{ metroSlug, category }, query] = await Promise.all([params, searchParams]);

  const categoryKey = category.toUpperCase();
  if (!CATEGORY_VALUES.includes(categoryKey)) notFound();

  const metro = await prisma.metro.findUnique({
    where: { slug: metroSlug },
    select: { id: true, name: true, state: true, parentMetroId: true, latitude: true, longitude: true, radiusMiles: true },
  });
  if (!metro) notFound();

  // Nothing to show: keep the page usable but out of the search index.
  const { total: listingCount } = await listingPublicCatalogPage(
    null,
    {
      category: categoryKey as Category,
      ...(await cityLocationFilter(null, metro)).filter,
      sort: "newest",
    },
    0,
    1,
  );

  const label = CATEGORY_LABELS[categoryKey] ?? categoryKey;
  const cityName = formatCityState(metro.name, metro.state);
  const page = catalogPageNumber(query.page, listingCount);
  const basePath = `/browse/${metroSlug}/${category.toLowerCase()}`;
  const canonical = `${BASE_URL}${catalogPageHref(basePath, page)}`;
  const pageSuffix = page > 1 ? ` - Page ${page}` : "";
  const title = `Handmade ${label} in ${cityName}${pageSuffix} | Grainline`;
  const description = `Shop handmade ${label.toLowerCase()} from local woodworking artisans in ${cityName}. Custom made to order or ready to ship.`;

  return {
    title: { absolute: title },
    description,
    robots: listingCount === 0 ? { index: false, follow: true } : undefined,
    alternates: { canonical },
    openGraph: {
      title,
      description,
      url: canonical,
      images: defaultOpenGraphImages(),
    },
  };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default async function BrowseMetroCategoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ metroSlug: string; category: string }>;
  searchParams: Promise<CatalogQuery>;
}) {
  const [{ metroSlug, category }, query] = await Promise.all([params, searchParams]);
  const sort = normalizeLocationBrowseSort(query.sort);
  const withSort = (path: string) => sort === "newest" ? path : `${path}?sort=${sort}`;

  const categoryKey = category.toUpperCase();
  if (!CATEGORY_VALUES.includes(categoryKey)) return notFound();

  const metro = await prisma.metro.findUnique({
    where: { slug: metroSlug },
    select: { id: true, name: true, state: true, latitude: true, longitude: true, radiusMiles: true, parentMetroId: true },
  });
  if (!metro) return notFound();

  const cityName = formatCityState(metro.name, metro.state);
  const categoryLabel = CATEGORY_LABELS[categoryKey] ?? categoryKey;

  // Auth for favorites and actor-bound block filtering in the catalog source.
  const { userId } = await auth();
  let meDbId: string | null = null;
  if (userId) {
    const meRow = await userIdByClerkId(prisma, userId);
    meDbId = meRow?.id ?? null;
  }
  const { filter: locationFilter } = await cityLocationFilter(meDbId, metro);
  const catalogFilter = {
    category: categoryKey as Category,
    ...locationFilter,
    sort,
  };

  const [catalogPage, locationFacets] = await Promise.all([
    readCatalogSlice(
      query.page,
      (offset, limit) => listingPublicCatalogPage(meDbId, catalogFilter, offset, limit),
    ),
    listingPublicCatalogPage(meDbId, {
      ...locationFilter,
      sort: "newest",
      includeCategoryCounts: true,
    }, 0, 0),
  ]);
  const basePath = `/browse/${metroSlug}/${category.toLowerCase()}`;
  if (catalogPageNeedsRedirect(query.page, catalogPage.page)) {
    redirect(catalogPageHref(basePath, catalogPage.page, sort));
  }
  const { listings: listingRows, total: listingCount } = catalogPage;
  const { categoryCounts } = locationFacets;
  const listingCards = listingRows.length > 0
    ? await sellerPublicListingCards(meDbId, listingRows.map((listing) => listing.id))
    : [];
  const listingCardById = new Map(listingCards.map((seller) => [seller.listingId, seller]));
  const listings = listingRows.flatMap((listing) => {
    const seller = listingCardById.get(listing.id);
    if (!seller || seller.sellerProfileId !== listing.sellerId) return [];
    return [{ ...listing, seller }];
  });

  let savedSet = new Set<string>();
  if (meDbId && listings.length > 0) {
    const listingIds = listings.map((listing) => listing.id);
    savedSet = await ownerFavoriteListingIds(meDbId, listingIds);
  }

  // JSON-LD
  const itemListLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    "name": `Handmade ${categoryLabel} in ${cityName}`,
    "url": `${BASE_URL}${catalogPageHref(basePath, catalogPage.page)}`,
    "numberOfItems": listingCount,
    "itemListElement": listings.slice(0, 10).map((l, i) => ({
      "@type": "ListItem",
      "position": (catalogPage.page - 1) * CATALOG_PAGE_SIZE + i + 1,
      "name": l.title,
      "url": `${BASE_URL}${publicListingPath(l.id, l.title)}`,
      "image": l.photos[0]?.url,
      "offers": { "@type": "Offer", "priceCurrency": l.currency.toUpperCase(), "price": formatCurrencyMinorUnitAmount(l.priceCents, l.currency) },
    })),
  };

  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": [
      { "@type": "ListItem", "position": 1, "name": "Home", "item": BASE_URL },
      { "@type": "ListItem", "position": 2, "name": "Browse", "item": `${BASE_URL}/browse` },
      { "@type": "ListItem", "position": 3, "name": metro.name, "item": `${BASE_URL}/browse/${metroSlug}` },
      { "@type": "ListItem", "position": 4, "name": categoryLabel, "item": `${BASE_URL}/browse/${metroSlug}/${category.toLowerCase()}` },
    ],
  };

  return (
    <main className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 pb-16 pt-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(itemListLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbLd) }} />

      {/* Breadcrumb */}
      <nav className="mb-5 text-sm text-neutral-500">
        <Link href="/" className="hover:underline">Home</Link>
        <span className="mx-2">›</span>
        <Link href="/browse" className="hover:underline">Browse</Link>
        <span className="mx-2">›</span>
        <Link href={`/browse/${metroSlug}`} className="hover:underline">{metro.name}</Link>
        <span className="mx-2">›</span>
        <span className="text-neutral-800">{categoryLabel}</span>
      </nav>

      <h1 className="font-display text-3xl font-semibold text-neutral-900 mb-2">
        Handmade {categoryLabel} in {cityName}
      </h1>
      <p className="text-neutral-600 text-sm mb-6">
        Shop {listingCount} handmade {categoryLabel.toLowerCase()} piece{listingCount !== 1 ? "s" : ""} from local artisans in {cityName}. Custom made to order or ready to ship.
      </p>

      {/* Keep the same populated category and sort tools across city pages. */}
      <div className="mb-6 flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <ScrollFadeRow directChildren className="flex min-w-0 flex-1 gap-2 overflow-x-auto pb-1">
          <Link
            href={withSort(`/browse/${metroSlug}`)}
            className="inline-flex min-h-8 flex-none items-center whitespace-nowrap rounded-full bg-[#EFEAE0] px-4 text-sm font-medium text-neutral-800 transition-colors hover:bg-[#E3DCCB] pointer-coarse:min-h-11"
          >
            All
          </Link>
          {categoryCounts.map(({ category: cat, count }) => (
            <Link
              key={cat}
              href={withSort(`/browse/${metroSlug}/${cat.toLowerCase()}`)}
              className={`inline-flex min-h-8 flex-none items-center whitespace-nowrap rounded-full px-4 text-sm font-medium transition-colors pointer-coarse:min-h-11 ${
                cat === categoryKey
                  ? "bg-[#2C1F1A] text-white"
                  : "bg-[#EFEAE0] text-neutral-800 hover:bg-[#E3DCCB]"
              }`}
            >
              {CATEGORY_LABELS[cat]} ({count})
            </Link>
          ))}
        </ScrollFadeRow>
        <LocationBrowseSortSelect
          basePath={`/browse/${metroSlug}/${category.toLowerCase()}`}
          currentSort={sort}
          filtersHref={`/browse?category=${categoryKey}&lat=${metro.latitude.toFixed(2)}&lng=${metro.longitude.toFixed(2)}&radius=50&sort=${sort}`}
        />
      </div>

      {listingCount === 0 ? (
        <div className="card-section p-8 text-center">
          <p className="text-neutral-500 mb-4">No {categoryLabel.toLowerCase()} listings in {cityName} yet.</p>
          <Link href={withSort(`/browse/${metroSlug}`)} className="btn btn-secondary btn-sm">
            View all pieces in {metro.name}
          </Link>
        </div>
      ) : (
        <ul className="mb-10 grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 sm:gap-x-4 sm:gap-y-8 lg:grid-cols-4">
          {listings.map((listing) => (
            <ClickTracker key={listing.id} listingId={listing.id}>
              <ListingCard
                listing={{
                  id: listing.id,
                  title: listing.title,
                  priceCents: listing.priceCents,
                  currency: listing.currency,
                  status: listing.status,
                  listingType: listing.listingType,
                  stockQuantity: listing.stockQuantity ?? null,
                  photoUrl: listing.photos[0]?.url ?? null,
                  photoAltText: listing.photos[0]?.altText ?? null,
                  seller: {
                    id: listing.seller.sellerProfileId,
                    displayName: listing.seller.displayName ?? null,
                    avatarImageUrl: listing.seller.avatarImageUrl ?? listing.seller.ownerImageUrl ?? null,
                    guildLevel: listing.seller.guildLevel ?? null,
                    city: listing.seller.city ?? null,
                    state: listing.seller.state ?? null,
                    acceptingNewOrders: listing.seller.acceptingNewOrders ?? null,
                  },
                  rating: null,
                }}
                initialSaved={savedSet.has(listing.id)}
                variant="grid"
              />
            </ClickTracker>
          ))}
        </ul>
      )}

      <CatalogPager
        path={basePath}
        sort={sort}
        page={catalogPage.page}
        total={listingCount}
        shown={listings.length}
      />

      {listingCount > CATALOG_PAGE_SIZE && (
        <div className="mb-10 text-center">
          <Link
            href={`/browse?category=${categoryKey}&lat=${metro.latitude.toFixed(2)}&lng=${metro.longitude.toFixed(2)}&radius=50&sort=${sort}`}
            className="text-sm text-neutral-500 hover:underline"
          >
            {/* Browse searches a 50-mile circle, which can include pieces just
                outside this city's own list, so say what the link opens. */}
            Explore pieces within 50 miles of {metro.name} in Browse
          </Link>
        </div>
      )}
    </main>
  );
}
