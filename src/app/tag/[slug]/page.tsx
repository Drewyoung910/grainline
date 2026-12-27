import { auth } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import ClickTracker from "@/components/ClickTracker";
import ListingCard from "@/components/ListingCard";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import {
  listingPublicCatalogCount,
  listingPublicCatalogPage,
  type ListingPublicCatalogItem,
} from "@/lib/listingPublicCatalogAccess";
import { getSellerRatingMap } from "@/lib/sellerRatingSummary";
import { logServerError } from "@/lib/serverErrorLogger";
import { normalizeTag, normalizeTags } from "@/lib/tags";
import { isPublicCatalogTagCandidate } from "@/lib/listingPublicCatalogFilter";
import { getPopularListingTags } from "@/lib/popularTags";
import { publicTagPath } from "@/lib/publicPaths";
import { humanizeSearchTag } from "@/lib/searchSuggestionResults";
import { ownerFavoriteListingIds } from "@/lib/favoriteAccess";
import {
  sellerPublicListingCards,
  type SellerPublicListingCard,
} from "@/lib/sellerProfilePublicAccess";
import { defaultOpenGraphImages } from "@/lib/siteMetadata";
import CatalogPager from "@/components/CatalogPager";
import {
  type CatalogQuery,
  catalogPageHref,
  catalogPageNeedsRedirect,
  catalogPageNumber,
  readCatalogSlice,
} from "@/lib/catalogPaging";

const BASE_URL = "https://thegrainline.com";
type TagSearch = Pick<CatalogQuery, "page">;

type TagListing = ListingPublicCatalogItem & {
  seller: SellerPublicListingCard;
};

function decodeRouteSlug(slug: string): string {
  try {
    return decodeURIComponent(slug);
  } catch {
    return slug;
  }
}

function tagLabel(tag: string): string {
  return tag
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function tagFromRouteSlug(slug: string): string {
  return normalizeTag(decodeRouteSlug(slug));
}

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<TagSearch>;
}): Promise<Metadata> {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const tag = tagFromRouteSlug(slug);
  if (!isPublicCatalogTagCandidate(tag)) return {};

  const total = await listingPublicCatalogCount(null, { tag });
  if (total === 0) return { robots: { index: false, follow: true } };

  // A page past the end shows the last page, so it must not claim its own URL.
  const page = catalogPageNumber(sp.page, total);
  const label = tagLabel(tag);
  const pageSuffix = page > 1 ? ` - Page ${page}` : "";
  const title = `Handmade ${label}${pageSuffix} | Grainline`;
  const description = `Shop handmade ${label.toLowerCase()} woodworking from independent makers on Grainline.`;
  const canonical = `${BASE_URL}${catalogPageHref(publicTagPath(tag), page)}`;

  return {
    title: { absolute: title },
    description,
    openGraph: { title, description, url: canonical, images: defaultOpenGraphImages() },
    alternates: { canonical },
  };
}

export default async function TagLandingPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<TagSearch>;
}) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const rawSlug = decodeRouteSlug(slug);
  const tag = normalizeTag(rawSlug);
  if (!isPublicCatalogTagCandidate(tag)) return notFound();

  const requestedPage = catalogPageNumber(sp.page);
  if (rawSlug !== tag) permanentRedirect(catalogPageHref(publicTagPath(tag), requestedPage));

  const { userId } = await auth();
  let meDbId: string | null = null;
  if (userId) {
    const me = await userIdByClerkId(prisma, userId);
    meDbId = me?.id ?? null;
  }
  const [catalogPage, popularTags] = await Promise.all([
    readCatalogSlice(
      sp.page,
      (offset, limit) => listingPublicCatalogPage(meDbId, { tag, sort: "quality" }, offset, limit),
    ),
    getPopularListingTags(12).catch((error) => {
      logServerError(error, { source: "tag_popular_tags" });
      return [];
    }),
  ]);

  if (catalogPage.total === 0) return notFound();
  const basePath = publicTagPath(tag);
  if (catalogPageNeedsRedirect(sp.page, catalogPage.page)) {
    redirect(catalogPageHref(basePath, catalogPage.page));
  }
  const { listings: listingRows, total } = catalogPage;
  const listingCards = listingRows.length > 0
    ? await sellerPublicListingCards(meDbId, listingRows.map((listing) => listing.id))
    : [];
  const listingCardById = new Map(listingCards.map((seller) => [seller.listingId, seller]));
  const listings = listingRows.flatMap((listing): TagListing[] => {
    const seller = listingCardById.get(listing.id);
    if (!seller || seller.sellerProfileId !== listing.sellerId) return [];
    return [{ ...listing, seller }];
  });

  let savedSet = new Set<string>();
  if (meDbId && listings.length > 0) {
    savedSet = await ownerFavoriteListingIds(
      meDbId,
      listings.map((listing) => listing.id),
    );
  }

  const sellerRatings = await getSellerRatingMap(Array.from(new Set(listings.map((listing) => listing.sellerId))));
  const label = tagLabel(tag);
  const relatedTags = normalizeTags(popularTags, 12)
    .filter(isPublicCatalogTagCandidate)
    .filter((popularTag) => popularTag !== tag)
    .slice(0, 8);

  function GridCard({ listing }: { listing: TagListing }) {
    const rating = sellerRatings.get(listing.sellerId);
    return (
      <ClickTracker listingId={listing.id}>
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
            secondPhotoUrl: listing.photos[1]?.url ?? null,
            secondPhotoAltText: listing.photos[1]?.altText ?? null,
            seller: {
              id: listing.sellerId,
              displayName: listing.seller.displayName ?? null,
              avatarImageUrl: listing.seller.avatarImageUrl ?? listing.seller.ownerImageUrl ?? null,
              guildLevel: listing.seller.guildLevel ?? null,
              city: listing.seller.city ?? null,
              state: listing.seller.state ?? null,
              acceptingNewOrders: listing.seller.acceptingNewOrders ?? null,
            },
            rating: rating && rating.count > 0 ? { avg: rating.avg, count: rating.count } : null,
          }}
          initialSaved={savedSet.has(listing.id)}
          variant="grid"
        />
      </ClickTracker>
    );
  }

  return (
    <div className="min-h-[100svh] bg-[#F7F5F0]">
      <main className="mx-auto max-w-[1600px] px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-8 flex flex-col gap-4 border-b border-stone-200/70 pb-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-2">
            <div className="text-sm text-neutral-500">
              <Link href="/browse" className="hover:underline">Browse</Link>
              <span className="mx-2">/</span>
              <span>{label}</span>
            </div>
            <h1 className="font-display text-3xl font-semibold text-neutral-900 sm:text-4xl">
              Handmade {label}
            </h1>
            <p className="max-w-2xl text-sm text-neutral-600 sm:text-base">
              {total} {total === 1 ? "piece" : "pieces"} tagged {label.toLowerCase()} from active Grainline makers.
            </p>
          </div>
          <Link
            href={`/browse?tag=${encodeURIComponent(tag)}`}
            className="inline-flex w-fit items-center rounded-md border border-neutral-200 bg-white px-4 py-2 text-sm text-neutral-800 hover:bg-neutral-50"
          >
            Open in browse
          </Link>
        </div>

        <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-3 gap-y-6 sm:gap-x-4 sm:gap-y-8">
          {listings.map((listing) => (
            <GridCard key={listing.id} listing={listing} />
          ))}
        </ul>

        <CatalogPager
          path={basePath}
          page={catalogPage.page}
          total={total}
          shown={listings.length}
        />

        {relatedTags.length > 0 && (
          <section className="mt-12 border-t border-stone-200/70 pt-6">
            <h2 className="font-display text-xl font-semibold text-neutral-900">Explore More Tags</h2>
            <div className="mt-4 flex flex-wrap gap-2">
              {relatedTags.map((relatedTag) => (
                <Link
                  key={relatedTag}
                  href={publicTagPath(relatedTag)}
                  className="rounded-full border border-neutral-200 bg-white px-3 py-1 text-xs text-neutral-700 hover:bg-[#EFEAE0]"
                >
                  {humanizeSearchTag(relatedTag)}
                </Link>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
