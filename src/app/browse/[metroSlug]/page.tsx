// src/app/browse/[metroSlug]/page.tsx
// City-level browse page — e.g. /browse/austin-tx, /browse/katy-tx
// Major metro pages aggregate all child metros; child metro pages show only that city.

import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import type { Prisma } from "@prisma/client";
import { auth } from "@clerk/nextjs/server";
import { CATEGORY_LABELS } from "@/lib/categories";
import ClickTracker from "@/components/ClickTracker";
import ListingCard from "@/components/ListingCard";
import { getBlockedSellerProfileIdsFor } from "@/lib/blocks";
import { safeJsonLd } from "@/lib/json-ld";
import { publicListingPath } from "@/lib/publicPaths";
import { publicListingWhere } from "@/lib/listingVisibility";
import { listingPublicCatalogPage } from "@/lib/listingPublicCatalogAccess";
import { cityFiltersHref, cityLocationFilter } from "@/lib/cityCatalog";
import {
  sellerPublicListingCards,
  sellerPublicMetroCount,
} from "@/lib/sellerProfilePublicAccess";
import { formatCurrencyMinorUnitAmount } from "@/lib/money";
import { displayUsState, formatCityState } from "@/lib/locationDisplay";
import { Suspense } from "react";
import { BrowseCitySkeleton } from "@/components/LocalDiscoverySkeletons";
import { ownerFavoriteListingIds } from "@/lib/favoriteAccess";
import { defaultOpenGraphImages } from "@/lib/siteMetadata";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import LocationBrowseSortSelect from "@/components/LocationBrowseSortSelect";
import { normalizeLocationBrowseSort } from "@/lib/browseSortOptions";
import { ChevronRight } from "@/components/icons";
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
  params: Promise<{ metroSlug: string }>;
  searchParams: Promise<CatalogQuery>;
}): Promise<Metadata> {
  const [{ metroSlug }, query] = await Promise.all([params, searchParams]);
  const metro = await prisma.metro.findUnique({
    where: { slug: metroSlug },
    select: { id: true, name: true, state: true, parentMetroId: true, latitude: true, longitude: true, radiusMiles: true },
  });
  if (!metro) notFound();

  const cityName = formatCityState(metro.name, metro.state);

  const { count: listingCount } = await cityLocationFilter(null, metro);

  const page = catalogPageNumber(query.page, listingCount);
  const canonical = `${BASE_URL}${catalogPageHref(`/browse/${metroSlug}`, page)}`;
  const pageSuffix = page > 1 ? ` - Page ${page}` : "";
  const title = `Handmade Woodworking in ${cityName}${pageSuffix} | Grainline`;
  // A city with a shop but nothing listed yet still gets a page (its link is
  // in the footer), kept out of the search index until it has something.
  const description = listingCount === 0 ? `Handmade woodworking from shops in and around ${cityName}.` : `Discover ${listingCount} handmade piece${listingCount !== 1 ? "s" : ""} from local makers near ${cityName}. Custom furniture, cutting boards, home decor and more from artisans near you.`;

  return {
    title: { absolute: title },
    description,
    robots: listingCount === 0 ? { index: false, follow: true } : undefined,
    alternates: { canonical },
    openGraph: { title, description, url: canonical, images: defaultOpenGraphImages() },
  };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function BrowseMetroPage(props: {
  params: Promise<{ metroSlug: string }>;
  searchParams: Promise<CatalogQuery>;
}) {
  return (
    <Suspense fallback={<BrowseCitySkeleton />}>
      <BrowseMetroContent {...props} />
    </Suspense>
  );
}

async function BrowseMetroContent({
  params,
  searchParams,
}: {
  params: Promise<{ metroSlug: string }>;
  searchParams: Promise<CatalogQuery>;
}) {
  const [{ metroSlug }, query] = await Promise.all([params, searchParams]);
  const sort = normalizeLocationBrowseSort(query.sort);
  const withSort = (path: string) => sort === "newest" ? path : `${path}?sort=${sort}`;

  const metro = await prisma.metro.findUnique({
    where: { slug: metroSlug },
    select: {
      id: true,
      name: true,
      state: true,
      latitude: true,
      longitude: true,
      radiusMiles: true,
      parentMetroId: true,
      parentMetro: { select: { id: true, slug: true, name: true } },
      childMetros: { select: { id: true, slug: true, name: true } },
    },
  });
  if (!metro) return notFound();

  const isMajorMetro = !metro.parentMetroId;
  const cityName = formatCityState(metro.name, metro.state);
  const stateLabel = displayUsState(metro.state);

  const filtersHref = cityFiltersHref(metroSlug, metro, query.sort);

  // Auth for favorites + block filter
  const { userId } = await auth();
  let meDbId: string | null = null;
  if (userId) {
    const meRow = await userIdByClerkId(prisma, userId);
    meDbId = meRow?.id ?? null;
  }
  const blockedSellerIds = await getBlockedSellerProfileIdsFor(meDbId);
  const blockedSellerListingWhere: Prisma.ListingWhereInput = blockedSellerIds.length > 0
    ? { sellerId: { notIn: blockedSellerIds } }
    : {};

  const catalogFilter = {
    ...(await cityLocationFilter(meDbId, metro)).filter,
    sort,
    includeCategoryCounts: true,
  };

  const catalogPage = await readCatalogSlice(
    query.page,
    (offset, limit) => listingPublicCatalogPage(meDbId, catalogFilter, offset, limit),
  );
  const basePath = `/browse/${metroSlug}`;
  if (catalogPageNeedsRedirect(query.page, catalogPage.page)) {
    redirect(catalogPageHref(basePath, catalogPage.page, sort));
  }
  const {
    listings: listingRows,
    total: listingCount,
    categoryCounts,
  } = catalogPage;
  const listingCards = listingRows.length > 0
    ? await sellerPublicListingCards(meDbId, listingRows.map((listing) => listing.id))
    : [];
  const listingCardById = new Map(listingCards.map((seller) => [seller.listingId, seller]));
  const listings = listingRows.flatMap((listing) => {
    const seller = listingCardById.get(listing.id);
    if (!seller || seller.sellerProfileId !== listing.sellerId) return [];
    return [{ ...listing, seller }];
  });

  // The directory counts registered shops, including shops without pieces.
  // The catalog can also find nearby pieces outside the stored metro.
  const hasShop = listingCount === 0
    && (await sellerPublicMetroCount(meDbId, metro.id, isMajorMetro, false)) > 0;
  const makerCount = listingCount > 0 && listings.length === listingCount
    ? new Set(listings.map((listing) => listing.sellerId)).size
    : null;

  let savedSet = new Set<string>();
  if (meDbId && listings.length > 0) {
    const listingIds = listings.map((listing) => listing.id);
    savedSet = await ownerFavoriteListingIds(meDbId, listingIds);
  }

  // Nearby metros with content
  const nearbyRaw = isMajorMetro
    ? metro.childMetros
    : [metro.parentMetro, ...metro.childMetros].filter(Boolean) as { id: string; slug: string; name: string }[];

  const nearbyIds = nearbyRaw.map((m) => m.id);
  const nearbyWithContent = nearbyIds.length > 0
    ? await prisma.metro.findMany({
        where: {
          id: { in: nearbyIds },
          isActive: true,
          OR: [
            { listings: { some: publicListingWhere(blockedSellerListingWhere) } },
            { listingCityMetros: { some: publicListingWhere(blockedSellerListingWhere) } },
          ],
        },
        select: { id: true, slug: true, name: true },
        orderBy: [{ name: "asc" }, { slug: "asc" }],
      })
    : [];

  // JSON-LD
  const itemListLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    "name": `Handmade Woodworking in ${cityName}`,
    "description": `Browse handmade woodworking pieces from local artisans in ${cityName}`,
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
        <span className="text-neutral-500">{stateLabel}</span>
        <span className="mx-2">›</span>
        <span className="text-neutral-800">{metro.name}</span>
      </nav>

      <h1 className="font-display text-3xl font-semibold text-neutral-900 mb-2">
        Handmade Woodworking in {cityName}
      </h1>

      {listingCount === 0 && (
        <div className="mb-10 mt-6 max-w-xl rounded-2xl bg-[#EFEAE0]/60 px-6 py-7">
          <p className="text-[15px] text-neutral-700">
            {hasShop ? `There's a shop in ${metro.name}, but nothing is listed yet.` : `Nothing is listed around ${metro.name} right now.`}
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link href="/browse" className="btn btn-primary btn-sm">Browse everything</Link>
            <Link href="/commission/new" className="btn btn-secondary btn-sm">Ask for a piece</Link>
          </div>
        </div>
      )}

      {listingCount > 0 && (<>
      <p className="text-neutral-600 text-sm mb-6">
        Discover {listingCount} handmade piece{listingCount !== 1 ? "s" : ""} from {makerCount === null ? "local makers" : `${makerCount} local maker${makerCount === 1 ? "" : "s"}`} near {cityName}. From custom furniture to kitchen accessories, connect directly with makers in the {metro.name} area.
      </p>

      {/* Location pages keep category and sort controls visible instead of
          dropping the browse tools when a visitor follows a city link. */}
      <div className="mb-6 flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        {categoryCounts.length > 0 ? (
          <ScrollFadeRow directChildren className="flex min-w-0 flex-1 gap-2 overflow-x-auto pb-1">
          <Link
            href={withSort(`/browse/${metroSlug}`)}
            className="inline-flex min-h-8 flex-none items-center whitespace-nowrap rounded-full bg-[#2C1F1A] px-4 text-sm font-medium text-white pointer-coarse:min-h-11"
          >
            All
          </Link>
          {categoryCounts.map(({ category, count }) => (
            <Link
              key={category}
              href={withSort(`/browse/${metroSlug}/${category.toLowerCase()}`)}
              className="inline-flex min-h-8 flex-none items-center whitespace-nowrap rounded-full bg-[#EFEAE0] px-4 text-sm font-medium text-neutral-800 transition-colors hover:bg-[#E3DCCB] pointer-coarse:min-h-11"
            >
              {CATEGORY_LABELS[category]} ({count})
            </Link>
          ))}
          </ScrollFadeRow>
        ) : <span />}
        <LocationBrowseSortSelect basePath={`/browse/${metroSlug}`} currentSort={sort} filtersHref={filtersHref} />
      </div>

      <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-3 gap-y-6 sm:gap-x-4 sm:gap-y-8 mb-10">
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

      </>)}

      <CatalogPager
        path={basePath}
        sort={sort}
        page={catalogPage.page}
        total={listingCount}
        shown={listings.length}
      />

      {listingCount > CATALOG_PAGE_SIZE && (
        <div className="text-center mb-10">
          <Link href={filtersHref} className="text-sm text-neutral-500 hover:underline">
            Explore pieces within 50 miles of {metro.name} in Browse
          </Link>
        </div>
      )}

      {/* Nearby areas */}
      {nearbyWithContent.length > 0 && (
        <section className="border-t border-neutral-100 pt-8 mb-8">
          <h2 className="text-sm font-semibold text-neutral-700 mb-3">Nearby</h2>
          <div className="flex flex-wrap gap-2">
            {nearbyWithContent.map((m) => (
              <Link
                key={m.id}
                href={withSort(`/browse/${m.slug}`)}
                className="inline-flex min-h-8 items-center rounded-full bg-[#EFEAE0] px-3 text-sm font-medium text-neutral-800 transition-colors hover:bg-[#E3DCCB] pointer-coarse:min-h-11"
              >
                {m.name}
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Makers link */}
      <div className="border-t border-neutral-100 pt-8">
        <Link href={`/makers/${metroSlug}`} className="group inline-flex items-center gap-1 text-sm text-neutral-600 hover:underline">
          Meet the woodworkers in {cityName}
          <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </Link>
      </div>
    </main>
  );
}
