// src/app/seller/[id]/page.tsx
import { notFound, permanentRedirect } from "next/navigation";
import Link from "next/link";
import { avatarInitials } from "@/lib/avatarInitials";
import { cache } from "react";
import { Suspense } from "react";
import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { safeJsonLd } from "@/lib/json-ld";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import DynamicMapCard from "@/components/DynamicMapCard";
import {
  sellerPublicLocation,
  sellerPublicProfile,
  sellerPublicViewTarget,
} from "@/lib/sellerProfilePublicAccess";
import CustomOrderRequestForm from "@/components/CustomOrderRequestForm";
import ClickTracker from "@/components/ClickTracker";
import { BLOG_TYPE_LABELS, BLOG_TYPE_COLORS } from "@/lib/blog";
import { ChevronRight, Instagram, Facebook, Pinterest, TikTok, Globe, CustomWork, MapPin } from "@/components/icons";
import GuildBadge from "@/components/GuildBadge";
import FoundingMakerBadge from "@/components/FoundingMakerBadge";
import PublicShareButton from "@/components/PublicShareButton";
import FollowButton from "@/components/FollowButton";
import BlockReportButton from "@/components/BlockReportButton";
import { getBlockedUserIdsFor } from "@/lib/blocks";
import SellerGallery from "@/components/SellerGallery";
import CoverLightbox from "@/components/CoverLightbox";
import SellerProfileViewTracker from "@/components/SellerProfileViewTracker";
import ListingCard from "@/components/ListingCard";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import SectionTabs, { type SectionTab } from "@/components/SectionTabs";
import ExpandableText from "@/components/ExpandableText";
import CustomerPhotosGallery from "@/components/CustomerPhotosGallery";
import LocalDate from "@/components/LocalDate";
import MediaImage from "@/components/MediaImage";
import { publicBlogPostWhere } from "@/lib/blogVisibility";
import { publicListingWhere, publicCardStockQuantity, unavailableVariantGroup } from "@/lib/listingVisibility";
import { extractRouteId, publicSellerPath, publicSellerShopPath, routeSegmentWithSlug } from "@/lib/publicPaths";
import { truncateText } from "@/lib/sanitize";
import { getSellerRatingMap } from "@/lib/sellerRatingSummary";
import { isFirstPartyMediaUrl, normalizePublicHttpsUrl } from "@/lib/urlValidation";
import { getCachedPublicSellerStats } from "@/lib/publicSellerStats";
import { getCachedPublicSellerTopTags } from "@/lib/popularTags";
import { displayUsState, formatCityState } from "@/lib/locationDisplay";
import { SellerProfileSkeleton } from "@/components/SellerRouteSkeletons";
import { ownerFavoriteListingIds } from "@/lib/favoriteAccess";
import { sellerPublicFollowState } from "@/lib/sellerFollowAccess";
import { listingPublicCatalogCount } from "@/lib/listingPublicCatalogAccess";
import { listingPublicCustomerPhotoPage } from "@/lib/listingReviewHistoryAccess";

const SOCIAL_LINK_ALLOWED_HOSTS = {
  Instagram: ["instagram.com"],
  Facebook: ["facebook.com", "fb.com"],
  Pinterest: ["pinterest.com"],
  TikTok: ["tiktok.com"],
} satisfies Record<string, string[]>;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SELLER_PROFILE_LISTING_PREVIEW_SIZE = 9;
const CUSTOMER_PHOTO_PREVIEW_SIZE = 12;

const sellerProfileListingCardSelect = {
  id: true,
  title: true,
  priceCents: true,
  currency: true,
  status: true,
  isPrivate: true,
  listingType: true,
  stockQuantity: true,
  variantGroups: unavailableVariantGroup,
  photos: {
    orderBy: { sortOrder: "asc" },
    take: 1,
    select: { url: true, altText: true },
  },
} as const;

function safeSellerSocialUrl(value: string | null, allowedHosts?: readonly string[]) {
  const normalized = normalizePublicHttpsUrl(value, 2048);
  if (!normalized) return null;
  if (!allowedHosts) return normalized;
  const host = new URL(normalized).hostname.toLowerCase().replace(/^www\./, "");
  return allowedHosts.includes(host) ? normalized : null;
}

const getSellerProfileForPublicPage = cache(
  (viewerUserId: string | null, sellerId: string) =>
    sellerPublicProfile(viewerUserId, sellerId),
);

const getSellerProfileListingPreview = cache(async (sellerId: string) =>
  prisma.listing.findMany({
    where: publicListingWhere({ sellerId }),
    select: sellerProfileListingCardSelect,
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: SELLER_PROFILE_LISTING_PREVIEW_SIZE,
  })
);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const sellerId = extractRouteId(id);
  const seller = await getSellerProfileForPublicPage(null, sellerId);
  if (!seller) return {};

  const name = seller.displayName ?? "Maker";
  const title = `${name} | Handmade Woodworking on Grainline`;
  const description =
    (seller.bio ? truncateText(seller.bio, 160) : null) ||
    seller.tagline ||
    `Shop handmade woodworking pieces by ${name} on Grainline`;

  let img =
    seller.bannerImageUrl ||
    seller.avatarImageUrl ||
    seller.ownerImageUrl ||
    null;
  if (!img) {
    const previewListings = await getSellerProfileListingPreview(sellerId);
    img = previewListings.find((listing) => listing.photos[0]?.url)?.photos[0]?.url ?? null;
  }

  return {
    title: { absolute: title },
    description,
    openGraph: {
      title,
      description,
      images: img ? [{ url: img }] : undefined,
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: img ? [img] : undefined,
    },
    alternates: { canonical: `https://thegrainline.com${publicSellerPath(sellerId, name)}` },
  };
}

export default async function SellerPublicPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense fallback={<SellerProfileSkeleton />}>
      <SellerPublicContent params={params} />
    </Suspense>
  );
}

async function SellerPublicContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const sellerId = extractRouteId(id);

  // Current viewer
  const { userId } = await auth();
  let meId: string | null = null;
  if (userId) {
    const me = await userIdByClerkId(prisma, userId);
    meId = me?.id ?? null;
  }
  const seller = await getSellerProfileForPublicPage(meId, sellerId);
  if (!seller) return notFound();
  const isOwner = seller.viewerIsOwner;
  const publicTarget = isOwner ? null : await sellerPublicViewTarget(seller.id);
  const sellerUserId = isOwner ? meId : publicTarget?.ownerUserId ?? null;
  if (!sellerUserId) return notFound();

  // Block check — return 404 if the viewer has blocked or been blocked by the seller
  const blockedUserIds = await getBlockedUserIdsFor(meId);
  if (blockedUserIds.has(sellerUserId)) {
    return notFound();
  }

  if (id !== routeSegmentWithSlug(seller.id, seller.displayName, "maker")) {
    permanentRedirect(publicSellerPath(seller.id, seller.displayName));
  }

  const pickupMapPoint = seller.allowLocalPickup
    ? await sellerPublicLocation(meId, seller.id, null)
    : null;

  // For owners, reuse the visitor-visible profile cached for metadata.
  const publicShop = isOwner ? await getSellerProfileForPublicPage(null, seller.id) : seller;
  const cityState = formatCityState(seller.city, seller.state);
  const nowMs = Date.now();

  const [
    followState,
    latestBroadcast,
    sellerBlogPosts,
    listings,
    featuredRows,
    activePublicListingCount,
    sellerRatingMap,
    publicSellerStats,
    topTags,
    customerPhotoPage,
  ] = await Promise.all([
    sellerPublicFollowState(seller.id, meId ?? undefined),
    prisma.sellerBroadcast.findFirst({
      where: { sellerProfileId: seller.id },
      orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      select: { message: true, sentAt: true, imageUrl: true },
    }),
    prisma.blogPost.findMany({
      where: publicBlogPostWhere({ sellerProfileId: seller.id }),
      orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
      take: 3,
      select: { slug: true, title: true, excerpt: true, coverImageUrl: true, publishedAt: true, type: true },
    }),
    getSellerProfileListingPreview(seller.id),
    seller.featuredListingIds && seller.featuredListingIds.length > 0
      ? prisma.listing.findMany({
          where: publicListingWhere({ sellerId: seller.id, id: { in: [...seller.featuredListingIds] } }),
          select: sellerProfileListingCardSelect,
        })
      : Promise.resolve([]),
    listingPublicCatalogCount(meId, { sellerId: seller.id }),
    getSellerRatingMap([seller.id]),
    getCachedPublicSellerStats(seller.id),
    getCachedPublicSellerTopTags(seller.id),
    listingPublicCustomerPhotoPage(
      meId,
      seller.id,
      0,
      CUSTOMER_PHOTO_PREVIEW_SIZE + 1,
    ),
  ]);
  const followerCount = followState?.followerCount ?? 0;
  const isFollowing = followState?.following ?? false;

  const broadcastAgeDays = latestBroadcast
    ? (nowMs - latestBroadcast.sentAt.getTime()) / MS_PER_DAY
    : null;

  // Fetch featured listings in order
  let featuredListings: typeof listings = [];
  if (seller.featuredListingIds && seller.featuredListingIds.length > 0) {
    const featuredById = new Map(featuredRows.map((l) => [l.id, l]));
    featuredListings = [...new Set(seller.featuredListingIds)]
      .map((fid) => featuredById.get(fid))
      .filter((l): l is (typeof listings)[0] => l !== undefined);
  }

  // ── Seller-wide rating (across ALL their listings, including private) ───────
  const listingIds = Array.from(new Set([
    ...listings.map((l) => l.id),
    ...featuredListings.map((l) => l.id),
  ]));

  // Saved set for current viewer
  const savedSet = meId && listingIds.length > 0
    ? await ownerFavoriteListingIds(meId, listingIds)
    : new Set<string>();

  const shopRating = sellerRatingMap.get(seller.id) ?? null;
  const { soldCount, avgShipDays } = publicSellerStats;
  const memberSinceYear = seller.createdAt.getFullYear();
  const isNewSeller = soldCount === 0 && (shopRating?.count ?? 0) === 0;
  const showPickupMap = seller.allowLocalPickup && pickupMapPoint != null;

  const hasMoreCustomerPhotos = customerPhotoPage.total > CUSTOMER_PHOTO_PREVIEW_SIZE;
  const customerPhotos = customerPhotoPage.photos.slice(0, CUSTOMER_PHOTO_PREVIEW_SIZE);
  const customerPhotoReviewerCount = new Set(customerPhotos.map((p) => p.reviewerId)).size;

  // ── JSON-LD ─────────────────────────────────────────────────────────────────
  const hasStructuredAddress = Boolean(cityState);
  const businessLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": hasStructuredAddress ? "LocalBusiness" : "Organization",
    name: seller.displayName ?? "Maker",
    description: seller.bio ?? undefined,
    url: `https://thegrainline.com${publicSellerPath(seller.id, seller.displayName)}`,
    knowsAbout: "Handmade Woodworking",
    ...(hasStructuredAddress
      ? {
          address: {
            "@type": "PostalAddress",
            addressLocality: seller.city ?? undefined,
            addressRegion: displayUsState(seller.state) || undefined,
          },
        }
      : {}),
    ...(hasStructuredAddress && pickupMapPoint?.structuredGeoEligible
      ? {
          geo: {
            "@type": "GeoCoordinates",
            latitude: pickupMapPoint.publicLat,
            longitude: pickupMapPoint.publicLng,
          },
        }
      : {}),
  };

  // Add aggregate rating to JSON-LD if reviews exist
  if (shopRating && shopRating.count > 0) {
    businessLd.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: (Math.round(shopRating.avg * 10) / 10).toFixed(1),
      reviewCount: shopRating.count,
    };
  }

  // Social links
  type SocialLink = { label: string; url: string; Icon: (p: { size?: number; className?: string }) => React.ReactElement };
  type SocialLinkCandidate = Omit<SocialLink, "url"> & { url: string | null };
  const socialLinks: SocialLink[] = (
    [
      { label: "Instagram", url: safeSellerSocialUrl(seller.instagramUrl, SOCIAL_LINK_ALLOWED_HOSTS.Instagram), Icon: Instagram },
      { label: "Facebook", url: safeSellerSocialUrl(seller.facebookUrl, SOCIAL_LINK_ALLOWED_HOSTS.Facebook), Icon: Facebook },
      { label: "Pinterest", url: safeSellerSocialUrl(seller.pinterestUrl, SOCIAL_LINK_ALLOWED_HOSTS.Pinterest), Icon: Pinterest },
      { label: "TikTok", url: safeSellerSocialUrl(seller.tiktokUrl, SOCIAL_LINK_ALLOWED_HOSTS.TikTok), Icon: TikTok },
      { label: "Website", url: safeSellerSocialUrl(seller.websiteUrl), Icon: Globe },
    ] satisfies SocialLinkCandidate[]
  ).filter((x): x is SocialLink => x.url !== null);

  const sameAs = socialLinks.map((link) => link.url);
  if (sameAs.length > 0) businessLd.sameAs = sameAs;

  const latestBroadcastImageUrl =
    latestBroadcast?.imageUrl && isFirstPartyMediaUrl(latestBroadcast.imageUrl)
      ? latestBroadcast.imageUrl
      : null;

  // One page with an Etsy-style sticky section bar (items first). Sections
  // only get a tab when they have something to show.
  const hasAboutSection = Boolean(
    seller.storyBody ||
      seller.workshopImageUrl ||
      (seller.galleryImageUrls && seller.galleryImageUrls.length > 0) ||
      (showPickupMap && pickupMapPoint) ||
      sellerBlogPosts.length > 0,
  );
  const hasPolicySection = Boolean(
    seller.returnPolicy || seller.customOrderPolicy || seller.shippingPolicy || seller.faqs.length > 0,
  );
  // Three combined tabs (Drew, 2026-10-30): not one per block.
  const shopSections: SectionTab[] = [
    { id: "shop", label: "Shop" },
    ...(hasAboutSection ? [{ id: "about", label: "About" }] : []),
    ...(hasPolicySection ? [{ id: "policies", label: "Policies & FAQ" }] : []),
  ];

  return (
    <main className="w-full">
      {!isOwner && <SellerProfileViewTracker sellerId={seller.id} />}

      {/* JSON-LD */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(businessLd) }}
      />

      {/* ── Vacation notice ──────────────────────────────────────────────── */}
      {seller.vacationMode && (
        <div className="border-b border-amber-300 bg-amber-50 px-6 sm:px-8 py-4">
          <p className="font-medium text-amber-900">This maker is currently on vacation and not accepting new orders.</p>
          {seller.vacationReturnDate && (
            <p className="text-amber-800 text-sm mt-0.5">
              Expected return: <LocalDate date={seller.vacationReturnDate} dateOnly />
            </p>
          )}
          {seller.vacationMessage && (
            <p className="text-amber-800 text-sm mt-0.5">{seller.vacationMessage}</p>
          )}
          <Link href="/browse" className="group mt-2 inline-flex items-center gap-1 text-sm text-amber-900 hover:text-amber-950 hover:underline">
            Browse other makers
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        </div>
      )}

      {/* ── Hero: banner + identity ─────────────────────────────────────── */}
      <section>
        {/* Without a banner, a short warm strip instead of a tall dark block
            that reads as a broken image. */}
        <div className={`relative w-full ${seller.bannerImageUrl ? "aspect-[3/1] max-h-[28rem]" : "h-28 sm:h-36"}`}>
          <div className="absolute inset-0 overflow-hidden">
            {/* Shown exactly as the maker cropped it (no drift or zoom). */}
            <MediaImage
              src={seller.bannerImageUrl}
              alt={`${seller.displayName} banner`}
              fetchPriority="high"
              className="w-full h-full object-cover"
              fallbackClassName="w-full h-full bg-gradient-to-br from-[#EFEAE0] via-[#E8E1D3] to-[#DDD3C1]"
            />
          </div>
          <div className="absolute bottom-0 left-4 sm:left-6 lg:left-[max(2rem,calc((100%-1536px)/2))] h-24 w-24 translate-y-1/2 overflow-hidden rounded-full bg-white ring-4 ring-[#F7F5F0] shadow-sm">
            {seller.avatarImageUrl ?? seller.ownerImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={(seller.avatarImageUrl ?? seller.ownerImageUrl)!}
                alt={seller.displayName}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-[#2C1F1A] text-2xl font-semibold text-[#FBF8F3]">
                <span aria-hidden="true">{avatarInitials(seller.displayName, "M")}</span>
              </div>
            )}
          </div>
        </div>

        <div className="mx-auto max-w-[1600px] px-4 pt-16 pb-2 space-y-4 sm:px-6 lg:px-8">
          <h1 className="text-2xl sm:text-3xl font-bold font-display">{seller.displayName}</h1>

          {(Boolean(seller.guildLevel && seller.guildLevel !== "NONE") || seller.isFoundingMaker) && (
            <div className="flex flex-wrap items-center gap-3" aria-label="Maker credentials">
              <GuildBadge level={seller.guildLevel} showLabel={true} size={28} />
              {seller.isFoundingMaker && (
                <FoundingMakerBadge number={seller.foundingMakerNumber} showLabel={true} size={24} />
              )}
            </div>
          )}

          {seller.tagline && (
            <p className="text-base sm:text-lg text-neutral-700 italic max-w-3xl">{seller.tagline}</p>
          )}

          {/* Inline meta + stats in a single horizontal flow. Etsy-style:
              location · sold · rating · ship · years · member-since · pills.
              Saves vertical space and reads as a clean shop summary. */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-neutral-700">
            {cityState && (
              <>
                <span className="flex items-center gap-1">
                  <MapPin size={14} className="shrink-0 text-neutral-500" />
                  {cityState}
                </span>
                <span className="text-neutral-300" aria-hidden="true">·</span>
              </>
            )}
            {!isNewSeller && soldCount > 0 && (
              <>
                <span><span className="font-semibold">{soldCount.toLocaleString("en-US")}</span>{" "}{soldCount === 1 ? "piece sold" : "pieces sold"}</span>
                <span className="text-neutral-300" aria-hidden="true">·</span>
              </>
            )}
            {shopRating && shopRating.count > 0 && (
              <>
                <span className="flex items-baseline gap-1">
                  <span className="font-semibold">{(Math.round(shopRating.avg * 10) / 10).toFixed(1)}</span>
                  <span className="text-amber-500">★</span>
                  <span className="text-neutral-500">({shopRating.count.toLocaleString("en-US")})</span>
                </span>
                <span className="text-neutral-300" aria-hidden="true">·</span>
              </>
            )}
            {avgShipDays != null && (
              <>
                <span><span className="font-semibold">Ships in {avgShipDays}</span>{" "}{avgShipDays === 1 ? "day" : "days"}</span>
                <span className="text-neutral-300" aria-hidden="true">·</span>
              </>
            )}
            {seller.yearsInBusiness != null && seller.yearsInBusiness > 0 && (
              <>
                <span><span className="font-semibold">{seller.yearsInBusiness}</span>{" "}{seller.yearsInBusiness === 1 ? "year crafting" : "years crafting"}</span>
                <span className="text-neutral-300" aria-hidden="true">·</span>
              </>
            )}
            <span className="text-neutral-600">Member since {memberSinceYear}</span>
            {!seller.acceptingNewOrders && (
              <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800 font-medium">Not currently taking new orders</span>
            )}
          </div>

          {/* Bio with expand */}
          {seller.bio && (
            <ExpandableText text={seller.bio} clampLines={3} className="max-w-3xl" />
          )}

          {/* Action row — Following first (left-most), then Message Maker and
              Custom Piece. All dark cream for a unified secondary-button look. */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {meId !== sellerUserId && (
              <>
                <FollowButton
                  key={`${userId}:${seller.id}`}
                  viewerId={userId}
                  sellerProfileId={seller.id}
                  initialFollowing={isFollowing}
                  initialCount={followerCount}
                  variant="cream"
                  size="sm"
                />
                <Link
                  href={meId ? `/messages/new?to=${sellerUserId}` : `/sign-in?redirect_url=${encodeURIComponent(`/messages/new?to=${sellerUserId}`)}`}
                  rel="nofollow"
                  className="btn btn-sm btn-secondary"
                >
                  Message Maker
                </Link>
                {/* The request route refuses makers on vacation or not taking
                    orders, so don't invite one. The banners above say why. */}
                {seller.acceptsCustomOrders && !seller.vacationMode && seller.acceptingNewOrders !== false && (
                  meId && userId ? (
                    <CustomOrderRequestForm
                      key={JSON.stringify([userId, sellerUserId])}
                      viewerId={userId}
                      sellerUserId={sellerUserId}
                      sellerName={seller.displayName}
                      triggerLabel="Request a Custom Piece"
                      triggerClassName="btn btn-sm btn-secondary"
                    />
                  ) : (
                    <Link
                      href={`/sign-in?redirect_url=${encodeURIComponent(publicSellerPath(seller.id, seller.displayName))}`}
                      rel="nofollow"
                      className="btn btn-sm btn-secondary"
                    >
                      <CustomWork size={15} />
                      Request a Custom Piece
                    </Link>
                  )
                )}
              </>
            )}

            {publicShop?.acceptingNewOrders && !publicShop.vacationMode && (
              <PublicShareButton label="Share maker" url={`https://thegrainline.com${publicSellerPath(publicShop.id, publicShop.displayName)}`} />
            )}

            {socialLinks.length > 0 && (
              <div className="flex flex-wrap gap-3 items-center ml-1">
                {socialLinks.map(({ label, url, Icon }) => (
                  <a
                    key={label}
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={label}
                    className="text-neutral-500 hover:text-neutral-900"
                  >
                    <Icon size={20} />
                  </a>
                ))}
              </div>
            )}

            {meId && meId !== sellerUserId && (
              <span className="ml-auto">
                <BlockReportButton
                  key={JSON.stringify([userId, sellerUserId, seller.id])}
                  viewerId={userId}
                  targetUserId={sellerUserId}
                  targetName={seller.displayName ?? "this maker"}
                  targetType="SELLER_PROFILE"
                  targetId={seller.id}
                  afterBlockHref="/browse"
                  appearance="button"
                />
              </span>
            )}
          </div>
        </div>
      </section>

      <SectionTabs sections={shopSections} label="Shop sections" />

      {/* ── Body: full-width rhythm ─────────────────────────────────────── */}
      <div className="mx-auto mt-6 max-w-[1600px] px-4 pb-12 sm:px-6 lg:px-8">
        <div className="min-w-0 space-y-10">

          {/* Latest broadcast */}
          {latestBroadcast && broadcastAgeDays !== null && broadcastAgeDays < 30 && (
            <section className="rounded-2xl bg-amber-50 border border-amber-100 p-5 sm:p-6">
              <div className="text-xs font-semibold uppercase tracking-wide text-amber-800 mb-2">
                Shop update · <LocalDate date={latestBroadcast.sentAt} />
              </div>
              <p className="text-sm text-neutral-800 whitespace-pre-line">{latestBroadcast.message}</p>
              {latestBroadcastImageUrl && (
                <MediaImage
                  src={latestBroadcastImageUrl}
                  alt="Update"
                  className="mt-3 w-full max-h-48 object-cover rounded-md"
                  fallbackClassName="mt-3 h-32 w-full bg-gradient-to-br from-amber-50 to-stone-100 rounded-md"
                />
              )}
            </section>
          )}

          {/* Shop first, as on Etsy: featured work, every listing, then what
              buyers received (customer photos). */}
          <div id="shop" data-scroll-anchor="" className="scroll-mt-[calc(var(--site-header-offset)+3.75rem)] space-y-10 outline-none" tabIndex={-1}>
            {/* Featured Work: a compact, consistent grid */}
            {(() => {
              // Use seller-curated featured listings if set; otherwise fall back to
              // most recent 3 active listings so the section always renders for
              // established sellers.
              const fallbackFeatured =
                featuredListings.length > 0
                  ? featuredListings
                  : listings.filter((l) => l.status === "ACTIVE" && !l.isPrivate).slice(0, 3);
              // The maker's own picks always show. The automatic fallback shows
              // only when it fills a row, since one or two cards would just
              // repeat the start of All Listings.
              if (fallbackFeatured.length === 0) return null;
              if (featuredListings.length === 0 && fallbackFeatured.length < 3) return null;
              const sellerChip = {
                id: seller.id,
                displayName: seller.displayName ?? null,
                avatarImageUrl: seller.avatarImageUrl ?? seller.ownerImageUrl ?? null,
                guildLevel: seller.guildLevel ?? null,
                city: seller.city ?? null,
                state: seller.state ?? null,
                acceptingNewOrders: seller.acceptingNewOrders ?? null,
              };
              const wrap = (l: (typeof listings)[number]) => ({
                id: l.id,
                title: l.title,
                priceCents: l.priceCents,
                currency: l.currency,
                status: l.status,
                listingType: l.listingType,
                stockQuantity: publicCardStockQuantity(l),
                photoUrl: l.photos[0]?.url ?? null,
                photoAltText: l.photos[0]?.altText ?? null,
                seller: sellerChip,
                rating: null,
              });
              return (
                <section>
                  <h2 className="text-xl sm:text-2xl font-display font-semibold mb-4">Featured Work</h2>
                  {/* The maker may feature up to six (Shop Profile); show all of
                      them. The automatic fallback above is already three. */}
                  <ScrollFadeRow mobileOnly className="overflow-x-auto -mx-4 px-4 sm:-mx-0 sm:px-0 sm:overflow-visible">
                    <ul className="flex gap-4 pb-4 sm:grid sm:max-w-5xl sm:grid-cols-2 sm:gap-5 sm:pb-0 lg:grid-cols-3">
                      {fallbackFeatured.slice(0, 6).map((listing) => (
                        <ClickTracker key={listing.id} listingId={listing.id} className="w-[220px] flex-none snap-start sm:w-auto">
                          <ListingCard listing={wrap(listing)} initialSaved={savedSet.has(listing.id)} variant="grid" hideMaker hideFavorite={isOwner} />
                        </ClickTracker>
                      ))}
                    </ul>
                  </ScrollFadeRow>
                </section>
              );
            })()}

            {/* All Listings */}
            <section>
              <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
                <h2 className="text-xl sm:text-2xl font-display font-semibold">All Listings</h2>
                {/* Smaller shops still need a route to the sort and category controls. */}
                {activePublicListingCount > 1 && (
                  <Link
                    href={publicSellerShopPath(seller.id, seller.displayName)}
                    className="group inline-flex items-center gap-1 text-sm font-semibold text-neutral-800 underline-offset-4 hover:underline"
                  >
                    {activePublicListingCount > SELLER_PROFILE_LISTING_PREVIEW_SIZE
                      ? <>See all {activePublicListingCount} pieces</>
                      : "Sort & filter"}
                    <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                  </Link>
                )}
              </div>

              {/* Tag filter row — desktop only. Mobile has limited horizontal
                  space and the filter chips were adding visual noise; on mobile
                  the user can filter from the dedicated shop page. */}
              {topTags.length >= 3 && (
                <div className="hidden sm:flex flex-wrap items-center gap-2 mb-5">
                  {topTags.map((tag) => (
                    <Link
                      key={tag}
                      href={`${publicSellerShopPath(seller.id, seller.displayName)}?tag=${encodeURIComponent(tag)}`}
                      className="rounded-full bg-[#EFEAE0] hover:bg-[#E3DCCB] text-neutral-700 px-3 py-1 text-xs transition-colors"
                    >
                      {tag.replace(/[-_]/g, " ")}
                    </Link>
                  ))}
                </div>
              )}

              {listings.length === 0 ? (
                <div className="card-section p-6 text-neutral-600 bg-white">
                  {seller.vacationMode ? "This maker's pieces will be back when the shop reopens." : "No listings yet."}
                </div>
              ) : (
                <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-3 gap-y-6 sm:gap-x-4 sm:gap-y-8">
                  {listings.map((l) => (
                    <ClickTracker key={l.id} listingId={l.id}>
                      <ListingCard
                        listing={{
                          id: l.id,
                          title: l.title,
                          priceCents: l.priceCents,
                          currency: l.currency,
                          status: l.status,
                          listingType: l.listingType,
                          stockQuantity: publicCardStockQuantity(l),
                          photoUrl: l.photos[0]?.url ?? null,
                          photoAltText: l.photos[0]?.altText ?? null,
                          seller: {
                            id: seller.id,
                            displayName: seller.displayName ?? null,
                            avatarImageUrl: seller.avatarImageUrl ?? seller.ownerImageUrl ?? null,
                            guildLevel: seller.guildLevel ?? null,
                            city: seller.city ?? null,
                            state: seller.state ?? null,
                            acceptingNewOrders: seller.acceptingNewOrders ?? null,
                          },
                          rating: null,
                        }}
                        initialSaved={savedSet.has(l.id)}
                        variant="grid"
                        hideMaker
                        hideFavorite={isOwner}
                      />
                    </ClickTracker>
                  ))}
                </ul>
              )}
              {activePublicListingCount > SELLER_PROFILE_LISTING_PREVIEW_SIZE ? (
                <div className="mt-5 text-center">
                  <Link
                    href={publicSellerShopPath(seller.id, seller.displayName)}
                    className="btn btn-secondary group inline-flex items-center gap-1"
                  >
                    See all {activePublicListingCount} pieces
                    <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                  </Link>
                </div>
              ) : null}
            </section>

          {/* Customer photos masonry */}
          {customerPhotos.length > 0 && (
            <section>
              <div className="flex items-baseline justify-between mb-4 flex-wrap gap-2">
                <div>
                  <h2 className="text-xl sm:text-2xl font-display font-semibold">Customer photos</h2>
                  {customerPhotos.length > 0 && (
                    <p className="text-sm text-neutral-500 mt-1">
                      {hasMoreCustomerPhotos ? "Recent " : ""}
                      {customerPhotos.length.toLocaleString("en-US")} {customerPhotos.length === 1 ? "photo" : "photos"}
                      {customerPhotoReviewerCount > 0 && (
                        <> from {customerPhotoReviewerCount.toLocaleString("en-US")} {customerPhotoReviewerCount === 1 ? "buyer" : "buyers"}</>
                      )}
                    </p>
                  )}
                </div>
                {hasMoreCustomerPhotos && (
                  <Link
                    href={`${publicSellerPath(seller.id, seller.displayName)}/customer-photos`}
                    className="group inline-flex items-center gap-1 text-sm font-semibold text-neutral-800 underline-offset-4 hover:underline"
                  >
                    View all customer photos
                    <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                  </Link>
                )}
              </div>
              <CustomerPhotosGallery
                photos={customerPhotos.map((p) => ({
                  id: p.id,
                  url: p.url,
                  altText: p.altText,
                  listingId: p.listingId,
                  listingTitle: p.listingTitle,
                }))}
              />
            </section>
          )}
          </div>

          {hasAboutSection && (
            <div id="about" data-scroll-anchor="" className="scroll-mt-[calc(var(--site-header-offset)+3.75rem)] space-y-10 outline-none" tabIndex={-1}>
              {/* Story | Workshop two-column. The bio renders once, in the header above;
                  a story title with no body has nothing to show. */}
              {(seller.storyBody || seller.workshopImageUrl) && (
                <section className="grid grid-cols-1 lg:grid-cols-[1.6fr_1fr] gap-6 lg:gap-10 items-start">
                  {seller.storyBody && (
                    <div>
                      <h2 className="text-xl sm:text-2xl font-display font-semibold mb-3">
                        {seller.storyTitle || "About"}
                      </h2>
                      {seller.storyBody && (
                        <p className="text-neutral-700 whitespace-pre-line leading-relaxed">{seller.storyBody}</p>
                      )}
                    </div>
                  )}
                  {seller.workshopImageUrl && (
                    <figure className="lg:order-last">
                      <div className="aspect-[3/2] overflow-hidden rounded-2xl">
                        <CoverLightbox
                          src={seller.workshopImageUrl}
                          alt={`${seller.displayName} workshop`}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      {cityState && (
                        <figcaption className="text-xs text-neutral-500 mt-2 italic">
                          The shop in {cityState}
                        </figcaption>
                      )}
                    </figure>
                  )}
                </section>
              )}

              {/* Workshop gallery (full width, separate from story workshop photo) */}
              {seller.galleryImageUrls && seller.galleryImageUrls.length > 0 && (
                <section>
                  <h2 className="text-xl sm:text-2xl font-display font-semibold mb-4">From the Workshop</h2>
                  <SellerGallery
                    workshopImageUrl={null}
                    images={[...seller.galleryImageUrls]}
                    imageAltTexts={[...seller.galleryAltTexts]}
                  />
                </section>
              )}

              {/* Pickup area — full-width when set, with a proper heading */}
              {showPickupMap && pickupMapPoint && (
                <section>
                  <div className="mb-4">
                    <h2 className="text-xl sm:text-2xl font-display font-semibold">Visit this maker</h2>
                    <p className="text-sm text-neutral-500 mt-1">
                      {pickupMapPoint.approximate
                        ? `Approximate area${cityState ? ` near ${cityState}` : ""}. Exact pickup details shared after purchase.`
                        : `Exact public pin${cityState ? ` in ${cityState}` : ""}, shared by this maker.`}
                    </p>
                  </div>
                  <div className="rounded-2xl overflow-hidden">
                    <DynamicMapCard
                      displayLat={pickupMapPoint.publicLat}
                      displayLng={pickupMapPoint.publicLng}
                      label={cityState || seller.displayName || "Pickup area"}
                      radiusMeters={pickupMapPoint.displayRadiusMeters}
                      showPinWithRadius={false}
                      className="h-56 sm:h-72 w-full"
                    />
                  </div>
                </section>
              )}

              {/* Blog posts */}
              {sellerBlogPosts.length > 0 && (
                <section>
                  <h2 className="text-xl sm:text-2xl font-display font-semibold mb-4">Stories from the Workshop</h2>
                  <ScrollFadeRow mobileOnly className="snap-x snap-mandatory overflow-x-auto sm:overflow-visible">
                  <ul className="flex gap-4 pb-4 sm:grid sm:grid-cols-3 sm:pb-0">
                    {sellerBlogPosts.map((p) => (
                      <li key={p.slug} className="min-w-[220px] flex-none snap-start sm:min-w-0">
                        <Link href={`/blog/${p.slug}`} className="block">
                          <div className="aspect-[16/9] overflow-hidden rounded-xl bg-neutral-100">
                            {p.coverImageUrl ? (
                              <MediaImage
                                src={p.coverImageUrl}
                                alt={p.title}
                                className="w-full h-full object-cover"
                                fallbackClassName="w-full h-full bg-gradient-to-br from-amber-50 to-stone-100"
                              />
                            ) : (
                              <div className="w-full h-full bg-gradient-to-br from-amber-50 to-stone-100" />
                            )}
                          </div>
                          <div className="pt-2 space-y-1">
                            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${BLOG_TYPE_COLORS[p.type]}`}>
                              {BLOG_TYPE_LABELS[p.type]}
                            </span>
                            <div className="font-medium text-sm line-clamp-2 mt-1">{p.title}</div>
                            {p.excerpt && <p className="text-xs text-neutral-500 line-clamp-2">{p.excerpt}</p>}
                            {p.publishedAt && (
                              <div className="text-xs text-neutral-500">
                                <LocalDate date={p.publishedAt} />
                              </div>
                            )}
                          </div>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  </ScrollFadeRow>
                </section>
              )}
            </div>
          )}

          {hasPolicySection && (
            <div id="policies" data-scroll-anchor="" className="scroll-mt-[calc(var(--site-header-offset)+3.75rem)] space-y-10 outline-none" tabIndex={-1}>
              {/* Policies + FAQ two-column */}
              {(seller.returnPolicy || seller.customOrderPolicy || seller.shippingPolicy || seller.faqs.length > 0) && (
                <section className="smooth-details grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-12">
                  {(seller.returnPolicy || seller.customOrderPolicy || seller.shippingPolicy) && (
                    <div className="min-w-0">
                      <h2 className="text-xl sm:text-2xl font-display font-semibold mb-2">Shop Policies</h2>
                      {seller.returnPolicy && (
                        <details className="border-b border-stone-200/60 last:border-b-0">
                          <summary className="cursor-pointer py-3 font-medium text-sm text-neutral-800">Return Policy</summary>
                          <p className="pb-4 text-sm leading-6 text-neutral-700 whitespace-pre-line break-words">{seller.returnPolicy}</p>
                        </details>
                      )}
                      {seller.customOrderPolicy && (
                        <details className="border-b border-stone-200/60 last:border-b-0">
                          <summary className="cursor-pointer py-3 font-medium text-sm text-neutral-800">Custom Order Policy</summary>
                          <p className="pb-4 text-sm leading-6 text-neutral-700 whitespace-pre-line break-words">{seller.customOrderPolicy}</p>
                        </details>
                      )}
                      {seller.shippingPolicy && (
                        <details className="border-b border-stone-200/60 last:border-b-0">
                          <summary className="cursor-pointer py-3 font-medium text-sm text-neutral-800">Shipping Policy</summary>
                          <p className="pb-4 text-sm leading-6 text-neutral-700 whitespace-pre-line break-words">{seller.shippingPolicy}</p>
                        </details>
                      )}
                    </div>
                  )}
                  {seller.faqs.length > 0 && (
                    <div className="min-w-0">
                      <h2 className="text-xl sm:text-2xl font-display font-semibold mb-2">FAQs</h2>
                      {seller.faqs.map((faq) => (
                        <details key={faq.id} className="border-b border-stone-200/60 last:border-b-0">
                          <summary className="cursor-pointer py-3 font-medium text-sm text-neutral-800">{faq.question}</summary>
                          <p className="pb-4 text-sm leading-6 text-neutral-700 whitespace-pre-line break-words">{faq.answer}</p>
                        </details>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}

          {/* More from city — small footer link block, bottom-left. Hidden
              when the only available metro looks like a county/parish (older
              auto-created metros may have used Nominatim's county fallback). */}
          {(() => {
            const candidate = seller.cityMetro ?? seller.metro;
            if (!candidate) return null;
            if (/\b(county|parish)\b/i.test(candidate.name)) return null;
            return (
              <section className="pt-6 mt-2 border-t border-neutral-200/60">
                <div className="text-xs uppercase tracking-wider text-neutral-500 font-semibold mb-2">
                  More from {formatCityState(candidate.name, candidate.state)}
                </div>
                <div className="flex flex-col gap-1 text-sm">
                  <Link href={`/makers/${candidate.slug}`} className="group inline-flex items-center gap-1 font-semibold text-neutral-800 underline-offset-4 hover:underline">
                    Other makers in {candidate.name}
                    <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                  </Link>
                  <Link href={`/browse/${candidate.slug}`} className="group inline-flex items-center gap-1 font-semibold text-neutral-800 underline-offset-4 hover:underline">
                    Browse {candidate.name} listings
                    <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                  </Link>
                </div>
              </section>
            );
          })()}
        </div>

      </div>
    </main>
  );
}
