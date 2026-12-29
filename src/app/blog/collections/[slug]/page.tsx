import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import ClickTracker from "@/components/ClickTracker";
import ListingCard, { type ListingCardData } from "@/components/ListingCard";
import { prisma } from "@/lib/db";
import { collectionPath, editorialCollections } from "@/lib/editorialCollections";
import { ownerFavoriteListingIds } from "@/lib/favoriteAccess";
import { listingPublicCatalogPage } from "@/lib/listingPublicCatalogAccess";
import { sellerPublicListingCards } from "@/lib/sellerProfilePublicAccess";
import { getSellerRatingMap } from "@/lib/sellerRatingSummary";
import { staticPublicPageMetadata } from "@/lib/siteMetadata";
import { userIdByClerkId } from "@/lib/userIdentityAccess";

type CollectionProps = { params: Promise<{ slug: string }> };

async function findCollection({ params }: CollectionProps) {
  const { slug } = await params;
  return editorialCollections.find((entry) => entry.slug === slug) ?? notFound();
}

export async function generateMetadata(props: CollectionProps) {
  const { slug, title, description } = await findCollection(props);
  return staticPublicPageMetadata({
    title,
    description,
    alternates: { canonical: `https://thegrainline.com${collectionPath(slug)}` },
  });
}

async function availablePieces(choices: readonly string[], viewer: string | null) {
  const listingIds = [...new Set(choices)];
  if (!listingIds.length) return [];

  const { listings } = await listingPublicCatalogPage(viewer, { listingIds }, 0, listingIds.length);
  const available = listings.filter((row) => row.status === "ACTIVE" &&
    (row.listingType === "MADE_TO_ORDER" || (row.listingType === "IN_STOCK" && (row.stockQuantity ?? 0) > 0)));
  if (!available.length) return [];

  const sellers = await sellerPublicListingCards(viewer, available.map((row) => row.id));
  const byListing = new Map(sellers.map((seller) => [seller.listingId, seller]));
  const byId = new Map(available.map((row) => [row.id, row]));

  // Browse can return rows in a different order or omit them for this viewer.
  return listingIds.flatMap((id): ListingCardData[] => {
    const row = byId.get(id);
    const seller = byListing.get(id);
    if (!row || !seller?.acceptingNewOrders || seller.sellerProfileId !== row.sellerId) return [];
    const [first, second] = row.photos;
    return [{
      id,
      title: row.title,
      priceCents: row.priceCents,
      currency: row.currency,
      listingType: row.listingType,
      status: row.status,
      stockQuantity: row.stockQuantity,
      photoUrl: first?.url ?? null,
      photoAltText: first?.altText ?? null,
      secondPhotoUrl: second?.url ?? null,
      secondPhotoAltText: second?.altText ?? null,
      seller: {
        id: row.sellerId,
        displayName: seller.displayName,
        avatarImageUrl: seller.avatarImageUrl ?? seller.ownerImageUrl,
        guildLevel: seller.guildLevel,
        city: seller.city,
        state: seller.state,
        acceptingNewOrders: seller.acceptingNewOrders,
      },
    }];
  });
}

export default async function CollectionPage(props: CollectionProps) {
  const collection = await findCollection(props);
  const { userId } = await auth();
  const viewer = userId ? (await userIdByClerkId(prisma, userId))?.id ?? null : null;
  const pieces = await availablePieces(collection.listingIds, viewer);
  const [saved, ratings] = await Promise.all([
    viewer && pieces.length ? ownerFavoriteListingIds(viewer, pieces.map((piece) => piece.id)) : new Set<string>(),
    getSellerRatingMap(pieces.map((piece) => piece.seller.id)),
  ]);

  return (
    <main className="mx-auto max-w-[1600px] px-4 pb-16 sm:px-6 lg:px-8">
      <header className="mx-auto max-w-2xl py-10 text-center sm:py-14">
        <Link href="/blog" className="inline-flex min-h-11 items-center text-sm text-stone-600 hover:underline">
          Stories from the Workshop
        </Link>
        <h1 className="mb-3 font-display text-4xl font-bold text-neutral-900 wrap-anywhere sm:text-5xl">
          {collection.title}
        </h1>
        <p className="text-lg text-neutral-600 wrap-anywhere">{collection.description}</p>
      </header>
      {pieces.length ? (
        <ul className="grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 sm:gap-x-4 sm:gap-y-8 lg:grid-cols-4">
          {pieces.map((piece) => (
            <ClickTracker key={piece.id} listingId={piece.id}>
              <ListingCard
                listing={{ ...piece, rating: ratings.get(piece.seller.id) }}
                initialSaved={saved.has(piece.id)}
              />
            </ClickTracker>
          ))}
        </ul>
      ) : (
        <p className="text-center text-stone-700">None of these pieces are available right now.</p>
      )}
      <div className="mt-8 text-center">
        <Link href="/browse" className="inline-flex min-h-11 items-center rounded-full bg-[#2C1F1A] px-5 py-2 text-sm font-medium text-white hover:bg-stone-700">
          Browse all pieces
        </Link>
      </div>
    </main>
  );
}
