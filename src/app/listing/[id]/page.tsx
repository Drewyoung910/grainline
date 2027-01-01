// src/app/listing/[id]/page.tsx
import { canOfferGiftWrapping } from "@/lib/cartGiftSelection";
import InitialsAvatar from "@/components/InitialsAvatar";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import Link from "next/link";
import { supportReferenceHref } from "@/lib/supportReference";
import { notFound, permanentRedirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { cache } from "react";
import FavoriteButton from "@/components/FavoriteButton";
import DynamicMapCard from "@/components/DynamicMapCard";
import type { Metadata } from "next";
import ReviewsSection from "@/components/ReviewsSection";
import {
  LISTING_REVIEW_MAX_PAGE,
  parseBoundedPositiveIntParam,
} from "@/lib/queryParams";
import { getBlockedUserIdsFor } from "@/lib/blocks";
import ListingPurchasePanel from "@/components/ListingPurchasePanel";
import ListingViewTracker from "@/components/ListingViewTracker";
import RecentlyViewedTracker from "@/components/RecentlyViewedTracker";
import { CATEGORY_LABELS } from "@/lib/categories";
import CustomOrderRequestForm from "@/components/CustomOrderRequestForm";
import SimilarItems from "@/components/SimilarItems";
import CardMediaImage from "@/components/CardMediaImage";
import SimilarMakers from "@/components/SimilarMakers";
import GuildBadge from "@/components/GuildBadge";
import FoundingMakerBadge from "@/components/FoundingMakerBadge";
import PublicShareButton from "@/components/PublicShareButton";
import FollowButton from "@/components/FollowButton";
import { safeJsonLd } from "@/lib/json-ld";
import ListingGallery from "@/components/ListingGallery";
import DescriptionExpander from "@/components/DescriptionExpander";
import BlockReportButton from "@/components/BlockReportButton";
import { CustomWork } from "@/components/icons";
import { DeleteListingButton } from "@/components/admin/DeleteListingButton";
import { STAFF_REMOVAL_REJECTION_REASON } from "@/lib/listingActionState";
import { canViewListingDetail, isPublicListingDetail } from "@/lib/listingVisibility";
import { extractRouteId, publicListingPath, publicSellerPath, publicTagPath, routeSegmentWithSlug } from "@/lib/publicPaths";
import { graphemePreviewEnd } from "@/lib/textLength";
import { truncateText } from "@/lib/sanitize";
import { getSellerRatingMap } from "@/lib/sellerRatingSummary";
import { publicReviewerName } from "@/lib/reviewAuthorPrivacy";
import { DEFAULT_CURRENCY, formatCurrencyCents, formatCurrencyMinorUnitAmount } from "@/lib/money";
import { ADMIN_PIN_COOKIE_NAME, verifyAdminPinCookieValue } from "@/lib/adminPin";
import { sellerPublicLocation } from "@/lib/sellerProfilePublicAccess";
import {
  sellerListingDetailProfile,
  sellerStaffListingDetailProfile,
} from "@/lib/sellerProfileListingDetailAccess";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { stockNotificationAvailable } from "@/lib/stockNotificationState";
import { listingPrimaryShippingCents } from "@/lib/sellerShippingPrivateAccess";
import { validateVariantUnitPriceCents } from "@/lib/listingVariants";
import { listingReadinessLabel } from "@/lib/listingFulfillmentDays";
import { hasSoldOutRequiredOption } from "@/lib/listingVariantSelection";
import { findOwnerStockNotification } from "@/lib/stockNotificationAccess";
import { ownerFavoriteListingIds } from "@/lib/favoriteAccess";
import { sellerPublicFollowState } from "@/lib/sellerFollowAccess";
import { formatCityState } from "@/lib/locationDisplay";
import { getCheckoutLock, singleCheckoutLockKey } from "@/lib/checkoutSessionLock";
import { isPublicCatalogTagCandidate } from "@/lib/listingPublicCatalogFilter";
import { normalizeTag } from "@/lib/tags";
import { humanizeSearchTag } from "@/lib/searchSuggestionResults";
import {
  MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE,
  marketplaceTransactionsEnabled,
} from "@/lib/marketplaceTransactionGate";
import {
  listingActorDetailSource,
  listingStaffDetailSource,
} from "@/lib/listingDetailAccess";
import { listingPublicCatalogPage } from "@/lib/listingPublicCatalogAccess";

function siteUrl(path: string) {
  const base = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  return new URL(path, base).toString();
}

const getListingForDetailPage = cache(
  async (viewerUserId: string | null, listingId: string) =>
    listingActorDetailSource(viewerUserId, listingId),
);

const getListingSellerForDetailPage = cache(
  async (viewerUserId: string | null, listingId: string) =>
    sellerListingDetailProfile(viewerUserId, listingId),
);

export async function generateMetadata(
  { params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[]>> }
): Promise<Metadata> {
  const { id } = await params;
  const listingId = extractRouteId(id);
  const sp = await searchParams;
  if (sp.preview === "1" || sp.preview === "admin") {
    return { robots: { index: false, follow: false } };
  }
  const listingCore = await getListingForDetailPage(null, listingId);
  if (!listingCore) {
    return {
      title: { absolute: "Private listing | Grainline" },
      robots: { index: false, follow: false },
    };
  }
  const seller = await getListingSellerForDetailPage(null, listingId);
  if (!seller) {
    return {
      title: { absolute: "Private listing | Grainline" },
      robots: { index: false, follow: false },
    };
  }
  const listing = { ...listingCore, seller };
  if (!isPublicListingDetail(listing)) {
    // The page performs viewer-aware authorization for seller previews and
    // buyer-reserved private listings. Metadata cannot reject every private
    // row first or those authorized viewers receive a false 404. Keep this
    // response generic so an unauthorized request learns no private title,
    // seller, price, image, or canonical URL; the page still returns 404.
    return {
      title: { absolute: "Private listing | Grainline" },
      robots: { index: false, follow: false },
    };
  }
  const sellerName = listing.seller.displayName ?? "Maker";
  // Many titles already name the shop; do not repeat it in search results.
  const title = listing.title.toLowerCase().includes(sellerName.toLowerCase())
    ? listing.title
    : `${listing.title} by ${sellerName}`;
  const desc = listing.metaDescription || truncateText(listing.description ?? "", 160);
  const img = listing.photos[0]?.url;
  const price = formatCurrencyMinorUnitAmount(listing.priceCents, listing.currency);
  const currency = (listing.currency || DEFAULT_CURRENCY).toUpperCase();

  return {
    title: { absolute: `${title} | Grainline` },
    description: desc,
    openGraph: {
      title,
      description: desc,
      images: img ? [{ url: img }] : undefined,
      url: siteUrl(publicListingPath(listingId, listing.title)),
    },
    twitter: {
      card: "summary_large_image",
      title,
      description: desc,
      images: img ? [img] : undefined,
    },
    other: {
      "product:price:amount": price,
      "product:price:currency": currency,
    },
    alternates: { canonical: `https://thegrainline.com${publicListingPath(listingId, listing.title)}` },
  };
}

function roundRating(value: number) {
  return Math.round(value * 10) / 10;
}

function StarDisplay({ value }: { value: number }) {
  const percent = Math.min(100, Math.max(0, value * 20));
  return (
    <div
      className="relative leading-none inline-block"
      role="img"
      aria-label={`${value.toFixed(1)} out of 5 stars`}
    >
      <div className="text-neutral-300" aria-hidden="true">★★★★★</div>
      <div
        className="absolute inset-0 overflow-hidden"
        style={{ width: `${percent}%` }}
      >
        <div className="text-amber-500" aria-hidden="true">★★★★★</div>
      </div>
    </div>
  );
}

export default async function ListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ rsort?: string; rpage?: string; redit?: string; preview?: string; saved?: string; buy_now?: string; variant_options?: string }>;
}) {
  const { id } = await params;
  const listingId = extractRouteId(id);

  const sp = await searchParams;
  const sortKey = (["top", "new", "rating", "photos"] as const).find((key) => key === sp.rsort) ?? "top";
  const reviewPage = parseBoundedPositiveIntParam(
    sp.rpage,
    1,
    LISTING_REVIEW_MAX_PAGE,
  );
  const editingMine = sp.redit === "1";

  const { userId, sessionId } = await auth();
  let me: { id: string; role: string; banned: boolean; deletedAt: Date | null } | null = null;
  let meId: string | null = null;
  if (userId) {
    me = await userClerkGate(prisma, userId);
    meId = me?.id ?? null;
  }
  if (me?.banned || me?.deletedAt) return notFound();
  const blockedUserIds = await getBlockedUserIdsFor(meId);

  const staffPreviewRequested = sp.preview === "admin";
  let staffPreview = false;
  if (
    staffPreviewRequested &&
    userId &&
    !!me &&
    !me.banned &&
    !me.deletedAt &&
    (me.role === "ADMIN" || me.role === "EMPLOYEE")
  ) {
    const cookieStore = await cookies();
    staffPreview = await verifyAdminPinCookieValue(
      cookieStore.get(ADMIN_PIN_COOKIE_NAME)?.value,
      userId,
      sessionId,
    );
  }
  const staffClient = staffPreview ? getOrderStaffReadClient() : null;
  const listingCore = staffClient
    ? await listingStaffDetailSource(
        staffClient,
        meId as string,
        listingId,
      )
    : await getListingForDetailPage(meId, listingId);
  if (!listingCore) return notFound();
  const seller = staffClient
    ? await sellerStaffListingDetailProfile(
        staffClient,
        meId as string,
        listingId,
      )
    : await getListingSellerForDetailPage(meId, listingId);
  if (!seller) return notFound();
  const listing = { ...listingCore, seller };

  // Preview mode: seller can view their own listing regardless of status/chargesEnabled
  const viewerIsSeller = !!meId && listing.seller.userId === meId;
  const isPreview = (sp.preview === "1" && viewerIsSeller) || staffPreview;

  if (!canViewListingDetail(listing, {
    dbUserId: meId,
    preview: sp.preview === "1",
    staffPreview,
    role: me?.role,
    banned: me?.banned,
    deletedAt: me?.deletedAt,
  })) {
    return notFound();
  }

  // Block filter — return 404 if the viewer has blocked or been blocked by the seller
  if (!isPreview && blockedUserIds.has(listing.seller.userId)) {
    return notFound();
  }

  const pickupMapPoint = listing.seller.allowLocalPickup
    ? await sellerPublicLocation(meId, listing.sellerId, listing.id)
    : null;

  if (!isPreview && !editingMine && id !== routeSegmentWithSlug(listing.id, listing.title, "listing")) {
    // Keep a shopper's own state across an old title in the address: the
    // Buy now return after sign-in and its chosen options, and review sort
    // and page. Nothing else (no preview flags) is carried over.
    const kept = new URLSearchParams();
    if (sp.buy_now === "1") kept.set("buy_now", "1");
    const optionIds = typeof sp.variant_options === "string"
      ? sp.variant_options.split(",").filter((part) => /^[A-Za-z0-9_-]{1,64}$/.test(part)).slice(0, 10)
      : [];
    if (optionIds.length > 0) kept.set("variant_options", optionIds.join(","));
    if (sortKey !== "top") kept.set("rsort", sortKey);
    if (reviewPage > 1) kept.set("rpage", String(reviewPage));
    const keptQuery = kept.toString();
    permanentRedirect(`${publicListingPath(listing.id, listing.title)}${keptQuery ? `?${keptQuery}` : ""}`);
  }

  const isOutOfStock =
    listing.status === "SOLD_OUT" ||
    (listing.listingType === "IN_STOCK" && (listing.stockQuantity ?? 0) <= 0) ||
    hasSoldOutRequiredOption(listing.variantGroups);
  const newCheckoutEnabled = marketplaceTransactionsEnabled();
  const showCheckoutGuide = newCheckoutEnabled && !isPreview && listing.currency?.toLowerCase() === DEFAULT_CURRENCY;
  const showShippingGuide = showCheckoutGuide && isPublicListingDetail(listing);
  const canSubscribeForStockNotification = stockNotificationAvailable({
    ...listing,
    publicListingDetail: isPublicListingDetail(listing),
  });
  const blockedReviewerFilter =
    blockedUserIds.size > 0 ? { reviewerId: { notIn: [...blockedUserIds] } } : {};
  const visibleListingReviewWhere = {
    listingId,
    reviewerAccountActive: true,
    ...blockedReviewerFilter,
  };

  const [
    ratingAgg,
    sellerRatingMap,
    moreFromSeller,
    topReviews,
    favoriteRows,
    sellerFollowState,
    stockNotificationRow,
    shippingCents,
  ] = await Promise.all([
    prisma.review.aggregate({
      where: visibleListingReviewWhere,
      _avg: { ratingX2: true },
      _count: { _all: true },
    }),
    getSellerRatingMap([listing.sellerId]),
    listingPublicCatalogPage(
      meId,
      {
        sellerId: listing.sellerId,
        excludeListingId: listing.id,
        sort: "quality",
      },
      0,
      4,
    ).then(({ listings: rows }) => rows),
    prisma.review.findMany({
      where: visibleListingReviewWhere,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 5,
      select: {
        id: true,
        ratingX2: true,
        comment: true,
        createdAt: true,
        reviewerName: true,
      },
    }),
    meId
      ? ownerFavoriteListingIds(meId, [listingId])
      : Promise.resolve(new Set<string>()),
    sellerPublicFollowState(listing.sellerId, meId ?? undefined),
    meId && canSubscribeForStockNotification
      ? findOwnerStockNotification(meId, listingId)
      : Promise.resolve(null),
    // Use the displayed unit price only when no selection can change it.
    meId && showShippingGuide && !viewerIsSeller && !isOutOfStock && listing.status === "ACTIVE"
      && seller.id === listing.sellerId && seller.acceptingNewOrders && !listing.variantGroups.length
      && !validateVariantUnitPriceCents(listing.priceCents)
      ? listingPrimaryShippingCents({
          buyerUserId: meId, sellerProfileId: seller.id, listingId: listing.id, itemCents: listing.priceCents,
        }).catch(() => null)
      : null,
  ]);

  const avgStarsRaw = ratingAgg._avg.ratingX2 ? ratingAgg._avg.ratingX2 / 2 : null;
  const countReviews = ratingAgg._count._all || 0;
  const ratingDisplay = avgStarsRaw != null ? roundRating(avgStarsRaw).toFixed(1) : null;

  const sellerRating = sellerRatingMap.get(listing.sellerId) ?? null;
  const sellerAvgRaw = sellerRating && sellerRating.count > 0 ? sellerRating.avg : null;
  const sellerReviewCount = sellerRating?.count ?? 0;
  const sellerRatingDisplay = sellerAvgRaw != null ? roundRating(sellerAvgRaw) : null;

  const isFavorited = favoriteRows.has(listingId);
  const isNotified = stockNotificationRow !== null;
  const sellerFollowerCount = sellerFollowState?.followerCount ?? 0;
  const isFollowingSeller = sellerFollowState?.following ?? false;

  // Saved state for the "More from this maker" cards so their hearts render
  // filled correctly for signed-in viewers (bounded: ≤4 ids, indexed lookup).
  const moreFromSavedIds =
    meId && moreFromSeller.length > 0
      ? await ownerFavoriteListingIds(meId, moreFromSeller.map((listing) => listing.id))
      : new Set<string>();

  const sellerName = listing.seller.displayName ?? "Maker";
  const sellerHref = publicSellerPath(listing.sellerId, sellerName);
  const sellerAvatar = listing.seller.avatarImageUrl ?? listing.seller.ownerImageUrl ?? null;

  const sellerUserId = listing.seller.userId;


  const cityState = formatCityState(listing.seller.city, listing.seller.state);
  const shipsFromMetro = listing.cityMetro ?? listing.metro;
  const showPickupMap = listing.seller.allowLocalPickup && pickupMapPoint != null;

  const signedInMessageHref =
    sellerUserId
      ? `/messages/new?to=${encodeURIComponent(sellerUserId)}&listing=${encodeURIComponent(listingId)}`
      : "#";
  const hideMessage = !!meId && !!sellerUserId && meId === sellerUserId;

  const isActive = listing.status === "ACTIVE";
  const isOwnListing = viewerIsSeller;

  const isPrivate = listing.isPrivate;
  const reservedForMe = isPrivate && !!meId && listing.reservedForUserId === meId;
  const reservedForOther = isPrivate && (!meId || listing.reservedForUserId !== meId);

  // A Buy Now this buyer left open can be what holds the last unit. Its dialog
  // resumes that session, so they need the button rather than "Out of Stock".
  const checkoutHeldForViewer =
    isActive &&
    listing.listingType === "IN_STOCK" &&
    isOutOfStock &&
    !!meId &&
    !isOwnListing &&
    (await getCheckoutLock(singleCheckoutLockKey(meId, listingId)).catch(() => null))?.state === "ready";

  const canBuy =
    isActive &&
    !isOwnListing &&
    (!isOutOfStock || checkoutHeldForViewer) &&
    !reservedForOther &&
    listing.seller.chargesEnabled &&
    listing.seller.stripeAccountSupported &&
    listing.seller.acceptingNewOrders !== false;

  const showPreparationGuide = showShippingGuide || (showCheckoutGuide && reservedForMe);
  const processingLabel = isOutOfStock || listing.status === "SOLD" || listing.seller.acceptingNewOrders === false
    ? null
    : listingReadinessLabel(listing);

  const productLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: listing.title,
    description: listing.description,
    image: listing.photos.map((p) => p.url).slice(0, 8),
    sku: listing.id,
    brand: { "@type": "Brand", name: sellerName },
    url: siteUrl(publicListingPath(listing.id, listing.title)),
    // Pausing orders leaves the product and reviews public, without an offer to buy.
    offers: listing.seller.acceptingNewOrders === false ? undefined : {
      "@type": "Offer",
      priceCurrency: (listing.currency || DEFAULT_CURRENCY).toUpperCase(),
      price: formatCurrencyMinorUnitAmount(listing.priceCents, listing.currency),
      priceValidUntil: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      // Made to order is orderable now, so it is InStock. PreOrder means not yet released.
      availability: isOutOfStock ? "https://schema.org/OutOfStock" : "https://schema.org/InStock",
      url: siteUrl(publicListingPath(listing.id, listing.title)),
      seller: { "@type": "Organization", name: sellerName, url: `https://thegrainline.com${sellerHref}` },
    },
  };
  // Only this listing's own reviews: Google requires the rating to be about the item.
  if (countReviews > 0 && ratingDisplay != null) {
    productLd.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: ratingDisplay,
      reviewCount: countReviews,
    };
  }
  if (topReviews.length > 0) {
    productLd.review = topReviews.map((r) => ({
      "@type": "Review",
      author: { "@type": "Person", name: publicReviewerName(r.reviewerName) },
      datePublished: r.createdAt.toISOString(),
      reviewRating: {
        "@type": "Rating",
        ratingValue: (r.ratingX2 / 2).toFixed(1),
        bestRating: "5",
      },
      ...(r.comment ? { reviewBody: truncateText(r.comment, 200) } : {}),
    }));
  }

  const categoryParam = listing.category ? listing.category.toLowerCase() : null;
  const breadcrumbItems: { "@type": string; position: number; name: string; item: string }[] = [
    { "@type": "ListItem", position: 1, name: "Home", item: "https://thegrainline.com" },
  ];
  if (listing.category && categoryParam) {
    breadcrumbItems.push({
      "@type": "ListItem",
      position: 2,
      name: CATEGORY_LABELS[listing.category] ?? listing.category,
      item: `https://thegrainline.com/browse?category=${categoryParam}`,
    });
    breadcrumbItems.push({
      "@type": "ListItem",
      position: 3,
      name: listing.title,
      item: `https://thegrainline.com${publicListingPath(listing.id, listing.title)}`,
    });
  } else {
    breadcrumbItems.push({
      "@type": "ListItem",
      position: 2,
      name: listing.title,
      item: `https://thegrainline.com${publicListingPath(listing.id, listing.title)}`,
    });
  }
  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: breadcrumbItems,
  };

  return (
    <div className="bg-[#F7F5F0] min-h-[100svh]">
    {isPreview && (
      <div className="bg-amber-50 border-b border-amber-200 px-4 py-3 text-sm text-amber-800 text-center">
        {listing.status === "PENDING_REVIEW"
          ? "Under review. Your listing goes live once our team approves it. This is how buyers will see it."
          : "Preview: this is how your listing appears to buyers."}
        {(listing.status === "DRAFT" || listing.status === "HIDDEN" || listing.status === "REJECTED") &&
          " It isn't published yet."}
        {listing.status === "PENDING_REVIEW" && listing.rejectionReason && (
          <p className="mt-1">Why it was held: {listing.rejectionReason}</p>
        )}
        {staffPreview && me?.role === "ADMIN" && !listing.rejectionReason?.startsWith(STAFF_REMOVAL_REJECTION_REASON) && (
          <div className="mt-2">
            <DeleteListingButton
              listingId={listing.id}
              reviewedAt={listing.updatedAt.toISOString()}
            />
          </div>
        )}
      </div>
    )}
    {sp.saved === "1" && viewerIsSeller && (
      <div role="status" className="border-b border-green-200 bg-green-50 px-4 py-3 text-center text-sm font-medium text-green-800">
        Changes saved.
      </div>
    )}
    <main className="max-w-[1600px] mx-auto overflow-x-clip px-4 sm:px-6 lg:px-8 pb-16 pt-6">
      <ListingViewTracker listingId={listingId} />
      <RecentlyViewedTracker listingId={listingId} />
      {/* JSON-LD */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(productLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbLd) }}
      />

      {/* ── Breadcrumb ───────────────────────────────────────────────────── */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <nav className="text-sm text-neutral-500 flex items-center gap-1 flex-wrap">
          <Link href="/browse" className="hover:underline">Browse</Link>
          {listing.category && (
            <>
              <span>›</span>
              <Link
                href={`/browse?category=${listing.category}`}
                className="hover:underline"
              >
                {CATEGORY_LABELS[listing.category] ?? listing.category}
              </Link>
            </>
          )}
        </nav>
        {!sp.preview && isPublicListingDetail(listing) && !isOutOfStock && seller.acceptingNewOrders && (
          <PublicShareButton label="Share listing" url={`https://thegrainline.com${publicListingPath(listing.id, listing.title)}`} />
        )}
      </div>

      {/* ── Two-column layout ─────────────────────────────────────────────── */}
      <div className="grid min-w-0 gap-8 mb-10 lg:grid-cols-2">
        {/* Left: gallery. Stays on screen while a tall buying column scrolls. */}
        <div className="relative min-w-0 lg:sticky lg:top-[calc(var(--site-header-offset)+1.5rem)] lg:self-start">
          <ListingGallery
            photos={listing.photos}
            title={listing.title}
            saveControl={isOwnListing ? null : <FavoriteButton listingId={listingId} initialSaved={isFavorited} />}
          />
        </div>

        {/* Right: purchase panel */}
        <div className="-mx-1 space-y-5 px-1 min-w-0 overflow-x-hidden">
          <h1 className="font-display text-[clamp(1.75rem,2.6vw,2.2rem)] font-normal leading-tight text-neutral-900 wrap-anywhere">{listing.title}</h1>

          {/* Private listing banners */}
          {reservedForMe && (
            <div className="border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 font-medium">
              This piece was made just for you!
            </div>
          )}
          {reservedForOther && (
            <div className="border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-600">
              This is a custom piece reserved for another buyer.
            </div>
          )}

          {/* Price + Variants + Buy Buttons */}
          <ListingPurchasePanel
            basePriceCents={listing.priceCents}
            variantGroups={listing.variantGroups.map((g) => ({
              id: g.id,
              name: g.name,
              options: g.options.map((o) => ({
                id: o.id,
                label: o.label,
                priceAdjustCents: o.priceAdjustCents,
                inStock: o.inStock,
              })),
            }))}
            listingId={listingId}
            listingTitle={listing.title}
            listingImageUrl={listing.photos[0]?.url}
            currency={listing.currency}
            sellerId={listing.sellerId}
            sellerName={sellerName}
            userId={userId}
            canBuy={canBuy}
            sellerAcceptingNewOrders={listing.seller.acceptingNewOrders !== false}
            isOwnListing={isOwnListing}
            isOutOfStock={isOutOfStock}
            isActive={isActive}
            checkoutHeld={checkoutHeldForViewer}
            newCheckoutEnabled={newCheckoutEnabled}
            checkoutDisabledMessage={MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE}
            canSubscribeForStockNotification={canSubscribeForStockNotification}
            isNotified={isNotified}
            listingType={listing.listingType}
            stockQuantity={listing.stockQuantity}
            processingLabel={processingLabel}
            processingNote={processingLabel && showPreparationGuide && canBuy && !checkoutHeldForViewer
              ? "Preparation time only. Check for a transit estimate at checkout."
                + (listing.seller.allowLocalPickup ? " For pickup, wait for the maker’s ready notice." : "")
              : null}
            offersGiftWrapping={canOfferGiftWrapping(listing.seller)}
            giftWrappingPriceCents={listing.seller.giftWrappingPriceCents}
            ratingDisplay={ratingDisplay}
            ratingCount={countReviews}
          />

          {canBuy && !checkoutHeldForViewer && showShippingGuide && (
            <p className="text-sm text-neutral-600">
              {shippingCents === null
                ? "Check shipping availability and cost at checkout. U.S. addresses only."
                : `${shippingCents === 0 ? "Free" : formatCurrencyCents(shippingCents, listing.currency)} shipping for this item alone. Check shipping availability at checkout. U.S. addresses only.`}
              {listing.seller.allowLocalPickup && " Local pickup is free when available."}
            </p>
          )}

          {/* Custom order */}
          {!isOwnListing && !reservedForOther && listing.seller.acceptsCustomOrders && !listing.seller.vacationMode && listing.seller.acceptingNewOrders !== false && (
            <div className="border-t border-stone-200/60 pt-4 space-y-2">
              <p className="text-sm text-neutral-600">
                Want it in a different size, wood or finish? Ask the maker, or{" "}
                <Link href="/commission" className="underline hover:text-neutral-800">
                  post a request
                </Link>
                .
              </p>
              {meId && userId ? (
                <CustomOrderRequestForm
                  key={JSON.stringify([userId, sellerUserId, listingId])}
                  viewerId={userId}
                  sellerUserId={sellerUserId!}
                  sellerName={sellerName}
                  // The request can only point at a piece that's on sale and
                  // public; for a sold-out or private piece it is sent
                  // without that link instead of being refused.
                  listingId={listing.status === "ACTIVE" && !listing.isPrivate ? listingId : undefined}
                  listingTitle={listing.status === "ACTIVE" && !listing.isPrivate ? listing.title : undefined}
                  triggerLabel="Request Something Similar"
                  triggerClassName="btn btn-sm btn-secondary"
                />
              ) : (
                <Link
                  href={`/sign-in?redirect_url=${encodeURIComponent(publicListingPath(listing.id, listing.title))}`}
                  rel="nofollow"
                  className="btn btn-sm btn-secondary"
                >
                  <CustomWork size={15} />
                  Request Something Similar
                </Link>
              )}
            </div>
          )}

          {/* Seller profile card */}
          <div className="border-t border-stone-200/60 pt-4 space-y-3">
            <div className="flex items-center gap-3">
              <Link href={sellerHref} className="shrink-0">
                {sellerAvatar ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={sellerAvatar}
                    alt={sellerName}
                    width={56}
                    height={56}
                    className="h-14 w-14 rounded-full object-cover"
                  />
                ) : (
                  <InitialsAvatar name={sellerName} className="h-14 w-14 text-sm" />
                )}
              </Link>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <Link href={sellerHref} className="font-semibold text-sm hover:underline">
                    {sellerName}
                  </Link>
                  <GuildBadge level={listing.seller.guildLevel} showLabel={true} size={32} />
                  {listing.seller.isFoundingMaker && (
                    <FoundingMakerBadge
                      number={listing.seller.foundingMakerNumber}
                      size={22}
                    />
                  )}
                </div>
                {listing.seller.tagline && (
                  <p className="text-[13px] text-neutral-500 mt-0.5 line-clamp-1">{listing.seller.tagline}</p>
                )}
                {sellerRatingDisplay != null && sellerReviewCount > 0 && (
                  <div className="flex items-center gap-1.5 mt-1">
                    <StarDisplay value={sellerRatingDisplay} />
                    <span className="text-xs text-neutral-600">
                      {sellerRatingDisplay.toFixed(1)} · {sellerReviewCount === 1 ? "1 shop review" : `${sellerReviewCount} shop reviews`}
                    </span>
                  </div>
                )}
                {cityState && (
                  <p className="text-[13px] text-neutral-500 mt-0.5 flex items-center gap-1">
                    <svg className="w-3 h-3 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                    </svg>
                    {cityState}
                  </p>
                )}
              </div>
            </div>

            {listing.seller.acceptingNewOrders === false && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 px-3 py-1.5">
                Maker currently not accepting new orders
              </p>
            )}

            {listing.seller.vacationMode && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 px-3 py-1.5">
                This maker is currently on vacation
              </p>
            )}

            <div className="flex items-center gap-2 flex-wrap">
              {!isOwnListing && !staffPreview && sellerUserId && (
                <FollowButton
                  key={`${userId}:${listing.sellerId}`}
                  viewerId={userId}
                  sellerProfileId={listing.sellerId}
                  initialFollowing={isFollowingSeller}
                  initialCount={sellerFollowerCount}
                  size="sm"
                />
              )}
              {sellerUserId && !hideMessage && (
                <Link
                  href={signedInMessageHref}
                  rel="nofollow"
                  className="btn btn-sm btn-secondary"
                >
                  Message maker
                </Link>
              )}
              <Link
                href={sellerHref}
                className="btn btn-sm btn-secondary"
              >
                Visit Shop
              </Link>
              {meId && !isOwnListing && sellerUserId && (
                <BlockReportButton
                  key={JSON.stringify([userId, sellerUserId, listing.id])}
                  viewerId={userId}
                  targetUserId={sellerUserId}
                  targetName={listing.seller.displayName ?? "this maker"}
                  targetType="LISTING"
                  targetId={listing.id}
                  afterBlockHref="/browse"
                  appearance="button"
                />
              )}
            </div>
            {!userId && isPublicListingDetail(listing) && (
              <a
                href={supportReferenceHref("listingId", listing.id === listingId ? listingId : null)}
                target={listing.variantGroups.length ? "_blank" : undefined}
                rel="noopener noreferrer"
                className="inline-block py-1 text-sm text-neutral-700 underline underline-offset-4 hover:text-neutral-950"
              >
                {listing.variantGroups.length
                  ? "Report this listing to Support (opens in a new tab)"
                  : "Report this listing to Support"}
              </a>
            )}
          </div>

        </div>
      </div>

      {/* ── Story and details ─────────────────────────────────────────────── */}
      {(listing.description || listing.category || cityState || processingLabel || listing.listingType
        || listing.seller.returnPolicy || listing.seller.shippingPolicy || listing.seller.customOrderPolicy) && (
        <section className="mb-12 grid min-w-0 gap-9 border-t border-stone-200/80 pt-9 lg:grid-cols-[minmax(0,1.25fr)_minmax(18rem,0.75fr)] lg:gap-14 lg:pt-12">
          {listing.description && (
            <div className="min-w-0">
              <h2 className="mb-4 font-display text-[clamp(1.75rem,2.6vw,2.2rem)] font-normal leading-tight text-neutral-900">
                About this piece
              </h2>
              <div className="max-w-[68ch] text-[15px] leading-7 text-neutral-700 sm:text-base">
                <DescriptionExpander
                  text={listing.description}
                  previewEnd={graphemePreviewEnd(listing.description, 300)}
                />
              </div>
            </div>
          )}

          <div className={`min-w-0 ${listing.description ? "lg:border-l lg:border-stone-200/80 lg:pl-10" : "lg:col-span-2 lg:max-w-2xl"}`}>
            {(listing.category || cityState || processingLabel || listing.listingType) && (
              <div>
                <h2 className="mb-4 font-display text-[clamp(1.75rem,2.6vw,2.2rem)] font-normal leading-tight text-neutral-900">
                  Details
                </h2>
                <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-7 gap-y-3 text-[15px] leading-6">
                  {listing.category && (
                    <>
                      <dt className="text-neutral-500">Category</dt>
                      <dd>
                        <Link
                          href={`/browse?category=${categoryParam ?? listing.category}`}
                          className="text-neutral-800 underline decoration-stone-300 underline-offset-4 transition-colors hover:decoration-neutral-700"
                        >
                          {CATEGORY_LABELS[listing.category] ?? listing.category}
                        </Link>
                      </dd>
                    </>
                  )}
                  <dt className="text-neutral-500">Type</dt>
                  <dd className="text-neutral-800">
                    {listing.listingType === "IN_STOCK" ? "Ready-made" : "Made to order"}
                  </dd>
                  {/* Only the purchase panel knows whether the selected options are available. */}
                  {processingLabel && listing.variantGroups.length === 0 && (
                    <>
                      <dt className="text-neutral-500">Processing</dt>
                      <dd className="text-neutral-800">{processingLabel}</dd>
                    </>
                  )}
                  {listing.materials && listing.materials.length > 0 && (
                    <>
                      <dt className="text-neutral-500">Materials</dt>
                      <dd className="text-neutral-800">{listing.materials.join(", ")}</dd>
                    </>
                  )}
                  {(listing.productLengthIn || listing.productWidthIn || listing.productHeightIn) && (
                    <>
                      <dt className="text-neutral-500">Dimensions</dt>
                      <dd className="text-neutral-800">
                        {[
                          listing.productLengthIn && `${listing.productLengthIn}" L`,
                          listing.productWidthIn && `${listing.productWidthIn}" W`,
                          listing.productHeightIn && `${listing.productHeightIn}" H`,
                        ].filter(Boolean).join(" × ")}
                      </dd>
                    </>
                  )}
                  {cityState && (
                    <>
                      <dt className="text-neutral-500">Ships from</dt>
                      <dd className="text-neutral-800">
                        {shipsFromMetro ? (
                          <Link
                            href={`/browse/${shipsFromMetro.slug}`}
                            className="text-neutral-800 underline decoration-stone-300 underline-offset-4 transition-colors hover:decoration-neutral-700"
                          >
                            {cityState}
                          </Link>
                        ) : (
                          cityState
                        )}
                      </dd>
                    </>
                  )}
                  {listing.tags.length > 0 && (
                    <>
                      <dt className="text-neutral-500">Tags</dt>
                      <dd className="flex flex-wrap gap-x-3 gap-y-1">
                        {listing.tags.map((t) => isPublicCatalogTagCandidate(normalizeTag(t)) ? (
                          <Link
                            key={t}
                            href={publicTagPath(t.toLowerCase())}
                            className="text-neutral-800 underline decoration-stone-300 underline-offset-4 transition-colors hover:decoration-neutral-700"
                          >
                            {humanizeSearchTag(t)}
                          </Link>
                        ) : (
                          <span key={t}>{humanizeSearchTag(t)}</span>
                        ))}
                      </dd>
                    </>
                  )}
                </dl>
              </div>
            )}

            {(listing.seller.returnPolicy || listing.seller.shippingPolicy || listing.seller.customOrderPolicy) && (
              <div className="smooth-details mt-8 border-t border-stone-200/80 pt-7">
                <h3 className="mb-2 font-display text-xl font-normal text-neutral-900">Shop policies</h3>
                {listing.seller.returnPolicy && (
                  <details className="border-b border-stone-200/80 last:border-b-0">
                    <summary className="cursor-pointer py-3 text-sm font-medium text-neutral-800">Return policy</summary>
                    <p className="pb-4 text-sm leading-6 text-neutral-600 whitespace-pre-line break-words">{listing.seller.returnPolicy}</p>
                  </details>
                )}
                {listing.seller.shippingPolicy && (
                  <details className="border-b border-stone-200/80 last:border-b-0">
                    <summary className="cursor-pointer py-3 text-sm font-medium text-neutral-800">Shipping policy</summary>
                    <p className="pb-4 text-sm leading-6 text-neutral-600 whitespace-pre-line break-words">{listing.seller.shippingPolicy}</p>
                  </details>
                )}
                {listing.seller.customOrderPolicy && (
                  <details className="border-b border-stone-200/80 last:border-b-0">
                    <summary className="cursor-pointer py-3 text-sm font-medium text-neutral-800">Custom order policy</summary>
                    <p className="pb-4 text-sm leading-6 text-neutral-600 whitespace-pre-line break-words">{listing.seller.customOrderPolicy}</p>
                  </details>
                )}
              </div>
            )}

            {/* Pickup area map */}
            {showPickupMap && pickupMapPoint && (
              <div className="mt-8" style={{ position: "relative", zIndex: 0 }}>
                <DynamicMapCard
                  displayLat={pickupMapPoint.publicLat}
                  displayLng={pickupMapPoint.publicLng}
                  radiusMeters={pickupMapPoint.displayRadiusMeters}
                  label={cityState || sellerName}
                />
              </div>
            )}
          </div>
        </section>
      )}

      {/* Reviews are purchase evidence, not a recommendation rail. Keep them
          with the listing's core information so they are not buried below
          three unrelated discovery sections. */}
      <ReviewsSection
        listingId={listingId}
        listingTitle={listing.title}
        meId={meId}
        viewerId={userId}
        sellerName={sellerName}
        sellerAvatarUrl={sellerAvatar}
        viewerIsSeller={viewerIsSeller}
        viewerIsStaff={!!me && me.role !== "USER"}
        initialSort={sortKey}
        initialPage={reviewPage}
        sellerPreview={isPreview && viewerIsSeller}
        edit={editingMine}
        blockedUserIds={blockedUserIds.size > 0 ? [...blockedUserIds] : undefined}
        staffPreview={staffPreview}
      />

      {/* ── More from this maker ────────────────────────────────────────── */}
      {moreFromSeller.length > 0 && (
        <section className="mb-10">
          <h2 className="font-display text-2xl font-semibold text-neutral-900 mb-4">
            More from {sellerName}
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {moreFromSeller.map((ml) => (
              <div key={ml.id} className="relative">
                <div className="photo-save-surface group/photo relative overflow-hidden rounded-xl bg-neutral-100 shadow-[0_1px_0_rgba(44,31,26,0.08)] ring-1 ring-black/[0.04] transition-[box-shadow] duration-300 hover:shadow-[0_16px_34px_-18px_rgba(44,31,26,0.58)]">
                  <Link href={publicListingPath(ml.id, ml.title)} className="block aspect-[4/5]">
                    {ml.photos[0]?.url ? (
                      <span className="relative block h-full w-full">
                        <CardMediaImage
                          src={ml.photos[0].url}
                          fallbackSrc={ml.photos[1]?.url}
                          alt={ml.title}
                          sizes="(max-width: 639px) 50vw, 25vw"
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-[600ms] ease-[cubic-bezier(0.2,0.7,0.2,1)] motion-safe:group-hover/photo:scale-[1.035]"
                          fallbackClassName="h-full w-full bg-gradient-to-br from-amber-50 to-stone-100"
                        />
                      </span>
                    ) : (
                      <div className="w-full h-full bg-neutral-200" />
                    )}
                  </Link>
                  {!isOwnListing && <FavoriteButton listingId={ml.id} initialSaved={moreFromSavedIds.has(ml.id)} />}
                </div>
                <Link href={publicListingPath(ml.id, ml.title)} className="block">
                  <p className="mt-2 text-sm font-medium text-neutral-900 line-clamp-1">{ml.title}</p>
                  <p className="text-sm text-neutral-500">
                    {formatCurrencyCents(ml.priceCents, ml.currency)}
                  </p>
                </Link>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── Similar items ─────────────────────────────────────────────────── */}
      <section className="mb-10">
        <h2 className="font-display text-2xl font-semibold text-neutral-900 mb-4">You might also like</h2>
        <SimilarItems listingId={listingId} />
      </section>

      {/* ── Similar makers — scoped to the LISTING's maker city/metro ─────── */}
      <SimilarMakers
        listingId={listing.id}
        metroName={listing.cityMetro?.name ?? listing.metro?.name ?? null}
        city={listing.seller.city}
        state={listing.seller.state}
        viewerUserId={meId}
      />

    </main>
    </div>
  );
}
