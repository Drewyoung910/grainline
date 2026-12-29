// src/app/seller/[id]/shop/page.tsx
import { notFound, permanentRedirect, redirect } from "next/navigation";
import Link from "next/link";
import { cache } from "react";
import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import { Category, Prisma } from "@prisma/client";
import ClickTracker from "@/components/ClickTracker";
import ListingCard from "@/components/ListingCard";
import GuildBadge from "@/components/GuildBadge";
import FoundingMakerBadge from "@/components/FoundingMakerBadge";
import PublicShareButton from "@/components/PublicShareButton";
import FollowButton from "@/components/FollowButton";
import LocalDate from "@/components/LocalDate";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import ShopListingActions from "./ShopListingActions";
import { LOCATION_BROWSE_SORT_OPTIONS, normalizeLocationBrowseSort, type LocationBrowseSort } from "@/lib/browseSortOptions";
import { CATEGORY_LABELS, normalizeBrowseCategory } from "@/lib/categories";
import SortSelect from "./SortSelect";
import { publicListingWhere, publicCardStockQuantity, unavailableVariantGroup } from "@/lib/listingVisibility";
import { extractRouteId, publicListingPath, publicSellerPath, publicSellerShopPath, routeSegmentWithSlug } from "@/lib/publicPaths";
import { firstSearchParams, parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { sellerPublicProfile } from "@/lib/sellerProfilePublicAccess";
import { isPublicCatalogTagCandidate } from "@/lib/listingPublicCatalogFilter";
import { normalizeTag } from "@/lib/tags";
import { ownerFavoriteListingIds } from "@/lib/favoriteAccess";
import { sellerPublicFollowState } from "@/lib/sellerFollowAccess";
import { listingPublicCatalogCount, listingPublicCatalogPage } from "@/lib/listingPublicCatalogAccess";
import { listingOwnerCatalogPage } from "@/lib/listingOwnerCatalogAccess";
import { ChevronRight } from "@/components/icons";
import { avatarInitials } from "@/lib/avatarInitials";

const PAGE_SIZE = 20;
const BROWSE_MAX_PAGE = 500;

const STATUS_TABS = [
  { value: "", label: "All" },
  { value: "ACTIVE", label: "Active" },
  { value: "DRAFT", label: "Draft" },
  { value: "HIDDEN", label: "Hidden" },
  { value: "SOLD_OUT", label: "Sold Out" },
  { value: "SOLD", label: "Sold" },
  { value: "PENDING_REVIEW", label: "Under Review" },
  { value: "REJECTED", label: "Rejected" },
] as const;

type ShopSearch = {
  category?: string;
  sort?: string;
  page?: string;
  status?: string;
  tag?: string;
};

type ShopStatus = typeof STATUS_TABS[number]["value"];
type ShopUrlOverrides = {
  category?: Category | null;
  sort?: LocationBrowseSort;
  page?: number;
  status?: ShopStatus | null;
  tag?: string | null;
};

const getSellerProfileForShopPage = cache(
  (viewerUserId: string | null, sellerId: string) =>
    sellerPublicProfile(viewerUserId, sellerId),
);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const sellerId = extractRouteId(id);
  const seller = await getSellerProfileForShopPage(null, sellerId);
  if (!seller) return {};
  const name = seller.displayName ?? "Maker";
  return {
    title: { absolute: `${name}'s Shop | Grainline` },
    description: `Browse all handmade woodworking pieces by ${name} on Grainline`,
    alternates: { canonical: `https://thegrainline.com${publicSellerShopPath(sellerId, name)}` },
  };
}

export default async function SellerShopPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<ShopSearch>;
}) {
  const { id } = await params;
  const sellerId = extractRouteId(id);
  const sp = firstSearchParams(await searchParams);

  const sort = normalizeLocationBrowseSort(sp.sort);
  const page = parseBoundedPositiveIntParam(sp.page, 1, BROWSE_MAX_PAGE);
  const category = normalizeBrowseCategory(sp.category);
  const statusRaw = sp.status ?? "";
  const tag = normalizeTag(sp.tag);

  // Get current viewer for favorites
  const { userId } = await auth();
  let meId: string | null = null;
  if (userId) {
    const me = await userIdByClerkId(prisma, userId);
    meId = me?.id ?? null;
  }

  const seller = await getSellerProfileForShopPage(meId, sellerId);
  if (!seller) return notFound();
  const sellerShopHref = publicSellerShopPath(seller.id, seller.displayName);
  const isOwner = seller.viewerIsOwner;
  if (isOwner && !meId) return notFound();

  const statusFilter: ShopStatus = isOwner
    ? STATUS_TABS.find(tab => tab.value === statusRaw)?.value ?? ""
    : "";

  // URLs are assembled only from values normalized for this viewer. Filter
  // changes start at page one; explicit pagination is the sole exception.
  function shopUrl(overrides: ShopUrlOverrides = {}) {
    const next = { category, tag, sort, status: statusFilter, page: 1, ...overrides };
    const params = new URLSearchParams();
    if (next.category) params.set("category", next.category);
    if (next.tag) params.set("tag", next.tag);
    if (next.sort !== "newest") params.set("sort", next.sort);
    if (next.page > 1) params.set("page", String(next.page));
    if (next.status) params.set("status", next.status);
    return params.size ? `${sellerShopHref}?${params}` : sellerShopHref;
  }

  if (id !== routeSegmentWithSlug(seller.id, seller.displayName, "maker")) {
    // Status is viewer-specific. Do not permanently cache a URL that an owner
    // retains and a visitor must lose.
    if (statusRaw) redirect(shopUrl({ page }));
    permanentRedirect(shopUrl({ page }));
  }

  // Owner-only states stay on the actor-bound owner catalog. Public cards keep
  // their explicit safe-column read and use the bounded public catalog for
  // totals and facets.
  const categoryFilter = category ? { category } : {};
  const tagFilter = tag ? { tags: { has: tag } } : {};
  const publicWhere = publicListingWhere({ sellerId, ...categoryFilter, ...tagFilter });
  const ownerCatalogFilter = {
    ...(statusFilter ? { status: statusFilter as "ACTIVE" | "DRAFT" | "HIDDEN" | "SOLD" | "SOLD_OUT" | "PENDING_REVIEW" | "REJECTED" } : {}),
    ...(category ? { category } : {}),
    ...(tag ? { tag } : {}),
    sort,
  } as const;

  // Build orderBy
  const orderBy: Prisma.ListingOrderByWithRelationInput[] =
    sort === "price_asc" ? [{ priceCents: "asc" }, { createdAt: "desc" }, { id: "desc" }]
    : sort === "price_desc" ? [{ priceCents: "desc" }, { createdAt: "desc" }, { id: "desc" }]
    : sort === "popular" ? [{ favoriteCount: "desc" }, { createdAt: "desc" }, { id: "desc" }]
    : [{ createdAt: "desc" }, { id: "desc" }];

  const publicCatalogBaseFilter = {
    sellerId,
    ...(tag ? { tag } : {}),
  };
  // Owner reads accept stored tags outside the public catalog alphabet.
  // For visitors, keep the Clear tag link and skip all three listing reads.
  const invalidPublicTag = !isOwner && !!tag && !isPublicCatalogTagCandidate(tag);
  const followStatePromise = sellerPublicFollowState(sellerId, meId ?? undefined);
  let availableCategoryRows: readonly Category[];
  let total: number;
  if (isOwner) {
    const ownerOverview = await listingOwnerCatalogPage(
      meId!,
      sellerId,
      { ...ownerCatalogFilter, includeCategoryCounts: true },
      0,
      0,
    );
    availableCategoryRows = ownerOverview.categoryCounts.map(({ category: value }) => value);
    total = ownerOverview.total;
  } else if (invalidPublicTag) {
    availableCategoryRows = [];
    total = 0;
  } else {
    [availableCategoryRows, total] = await Promise.all([
      listingPublicCatalogPage(
        meId,
        { ...publicCatalogBaseFilter, includeCategoryCounts: true },
        0,
        0,
      ).then(({ categoryCounts }) => categoryCounts.map(({ category: value }) => value)),
      listingPublicCatalogCount(meId, {
        ...publicCatalogBaseFilter,
        ...(category ? { category } : {}),
      }),
    ]);
  }
  const followState = await followStatePromise;
  const followerCount = followState?.followerCount ?? 0;
  const isFollowing = followState?.following ?? false;

  const categories = new Set(availableCategoryRows);
  if (category) categories.add(category);
  const availableCategories = [...categories].sort((a, b) =>
    CATEGORY_LABELS[a].localeCompare(CATEGORY_LABELS[b], "en-US")
  );

  const totalPages = Math.min(BROWSE_MAX_PAGE, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const clampedPage = Math.min(Math.max(page, 1), totalPages);

  const listings = isOwner
    ? (await listingOwnerCatalogPage(
        meId!,
        sellerId,
        ownerCatalogFilter,
        (clampedPage - 1) * PAGE_SIZE,
        PAGE_SIZE,
      )).listings
    : invalidPublicTag ? [] : await prisma.listing.findMany({
        where: publicWhere,
        orderBy,
        skip: (clampedPage - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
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
        },
      });

  // Favorites for current viewer
  const savedSet = meId && listings.length > 0
    ? await ownerFavoriteListingIds(meId, listings.map((listing) => listing.id))
    : new Set<string>();

  // An owner's inventory can be visible before the public shop is available.
  const publicShop = isOwner ? await getSellerProfileForShopPage(null, seller.id) : seller;
  const avatarSrc = seller.avatarImageUrl ?? seller.ownerImageUrl ?? null;

  return (
    <main className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
      {/* ── Vacation notice ──────────────────────────────────────────── */}
      {seller.vacationMode && (
        <div className="mb-6 rounded-2xl bg-amber-50 px-5 py-4 ring-1 ring-amber-200">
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

      {/* ── Header bar ────────────────────────────────────────────────── */}
      <div className="flex items-center gap-3 mb-6 flex-wrap">
        {avatarSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={avatarSrc}
            alt={seller.displayName ?? ""}
            className="h-10 w-10 shrink-0 rounded-full object-cover"
          />
        ) : (
          <div aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#EFEAE0] text-xs font-semibold text-neutral-700">
            {avatarInitials(seller.displayName ?? "", "S")}
          </div>
        )}

        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-semibold sm:text-3xl">
              {seller.displayName ? `${seller.displayName}` : "Shop"}
            </h1>
            {/* Badge labels move as a whole rather than breaking word by word. */}
            <span className="inline-flex flex-wrap items-center gap-2 whitespace-nowrap">
              <GuildBadge level={seller.guildLevel} showLabel={true} size={28} />
              {seller.isFoundingMaker && (
                <FoundingMakerBadge
                  number={seller.foundingMakerNumber}
                  showLabel={true}
                  size={26}
                />
              )}
            </span>
          </div>
        </div>

        {/* Its own row on phones, so it cannot squeeze the shop name. */}
        <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
          {!isOwner && (
            <FollowButton
              key={`${userId}:${seller.id}`}
              viewerId={userId}
              sellerProfileId={seller.id}
              initialFollowing={isFollowing}
              initialCount={followerCount}
              size="sm"
            />
          )}
          {!statusFilter && publicShop?.acceptingNewOrders && !publicShop.vacationMode && (
            <PublicShareButton label="Share shop" url={`https://thegrainline.com${publicSellerShopPath(publicShop.id, publicShop.displayName)}`} />
          )}
          <Link
            href={publicSellerPath(seller.id, seller.displayName)}
            className="group inline-flex items-center gap-1 text-sm font-medium text-neutral-700 underline-offset-4 hover:text-neutral-950 hover:underline"
          >
            About this maker
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        </div>
      </div>

      {/* ── Category tabs + sort ────────────────────────────────────── */}
      <div className="flex items-start justify-between gap-4 mb-3">
        {/* Tabs */}
        <ScrollFadeRow directChildren className="flex flex-1 min-w-0 gap-2 overflow-x-auto pb-1">
          <Link
            href={shopUrl({ category: null })}
            aria-current={!category ? "true" : undefined}
            className={`inline-flex min-h-7 shrink-0 items-center rounded-full px-3 text-sm font-medium transition-colors pointer-coarse:min-h-11 ${
              !category
                ? "bg-[#2C1F1A] text-white"
                : "bg-[#EFEAE0] text-neutral-800 hover:bg-[#E3DCCB]"
            }`}
          >
            All
          </Link>
          {availableCategories.map((cat) => (
            <Link
              key={cat}
              href={shopUrl({ category: cat })}
              aria-current={category === cat ? "true" : undefined}
              className={`inline-flex min-h-7 shrink-0 items-center rounded-full px-3 text-sm font-medium transition-colors pointer-coarse:min-h-11 ${
                category === cat
                  ? "bg-[#2C1F1A] text-white"
                  : "bg-[#EFEAE0] text-neutral-800 hover:bg-[#E3DCCB]"
              }`}
            >
              {CATEGORY_LABELS[cat] ?? cat}
            </Link>
          ))}
        </ScrollFadeRow>

        {/* Sort */}
        <SortSelect
          currentSort={sort}
          links={Object.fromEntries(
            LOCATION_BROWSE_SORT_OPTIONS.map(({ value }) => [value, shopUrl({ sort: value })])
          ) as Record<LocationBrowseSort, string>}
        />
      </div>

      {tag && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-neutral-600">
          <span className="rounded-full bg-[#EFEAE0] px-3 py-1">
            Tagged: {tag.replace(/[-_]/g, " ")}
          </span>
          <Link href={shopUrl({ tag: null })} className="text-neutral-700 underline hover:text-neutral-900">
            Clear tag
          </Link>
        </div>
      )}

      {/* ── Status tabs (owner only) ────────────────────────────────── */}
      {isOwner && (
        <ScrollFadeRow directChildren className="mb-5 flex gap-2 overflow-x-auto pb-1">
          {STATUS_TABS.map((tab) => (
            <Link
              key={tab.value}
              href={shopUrl({ status: tab.value || null })}
              aria-current={statusFilter === tab.value ? "true" : undefined}
              className={`inline-flex min-h-7 shrink-0 items-center rounded-full px-3 text-xs font-medium transition-colors pointer-coarse:min-h-11 ${
                statusFilter === tab.value
                  ? "bg-[#2C1F1A] text-white"
                  : "bg-[#EFEAE0] text-neutral-700 hover:bg-[#E3DCCB]"
              }`}
            >
              {tab.label}
            </Link>
          ))}
        </ScrollFadeRow>
      )}

      {/* ── Results count ───────────────────────────────────────────── */}
      {!invalidPublicTag && (
        <p className="text-sm text-neutral-500 mb-4">
          {total === 0 ? "No pieces" : `${total} ${total === 1 ? "piece" : "pieces"}`}
        </p>
      )}

      {total > BROWSE_MAX_PAGE * PAGE_SIZE && (
        <p className="mb-4 text-sm text-neutral-600">
          Showing the first {(BROWSE_MAX_PAGE * PAGE_SIZE).toLocaleString("en-US")} pieces. Choose a category to narrow the list.
        </p>
      )}

      {/* ── Grid ────────────────────────────────────────────────────── */}
      {listings.length === 0 ? (
        <div className="card-section p-8 text-center text-neutral-500 sm:p-12">
          {total > 0 || category || tag || statusFilter ? (
            <div>
              {invalidPublicTag ? (
                <p role="alert">This tag isn’t supported. Choose “Clear tag” to keep your other filters.</p>
              ) : (
                <p>{total > 0 ? "These results changed while you were browsing." : "No pieces match these filters."}</p>
              )}
              <Link href={shopUrl({ status: null, category: null, tag: null })} className="btn btn-secondary btn-sm mt-4">
                View all listings
              </Link>
            </div>
          ) : isOwner ? (
            <div>
              <p>{"Nothing listed yet. An empty bench doesn't sell much."}</p>
              <Link href="/dashboard/listings/new" className="btn btn-primary btn-sm group mt-4 inline-flex items-center gap-1">
                Create a listing
                <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </Link>
            </div>
          ) : (
            "No pieces listed yet."
          )}
        </div>
      ) : (
        <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-3 gap-y-6 sm:gap-x-4 sm:gap-y-8">
          {listings.map((l) => {
            const statusBadge =
              l.status === "DRAFT" ? { label: "Draft", cls: "bg-neutral-100 text-neutral-600" }
              : l.status === "HIDDEN" ? { label: "Hidden", cls: "bg-neutral-100 text-neutral-600" }
              : l.status === "PENDING_REVIEW" ? { label: "Under Review", cls: "bg-amber-50 text-amber-700 border border-amber-200" }
              : l.status === "REJECTED" ? { label: "Rejected", cls: "bg-red-50 text-red-700 border border-red-200" }
              : l.status === "SOLD" ? { label: "Sold", cls: "bg-neutral-100 text-neutral-500" }
              : l.status === "SOLD_OUT" ? { label: "Sold Out", cls: "bg-neutral-100 text-neutral-500" }
              : null;
            return (
              <ClickTracker key={l.id} listingId={l.id}>
                <div className="relative">
                  <ListingCard
                    listing={{
                      id: l.id,
                      title: l.title,
                      priceCents: l.priceCents,
                      currency: l.currency,
                      status: l.status,
                      listingType: l.listingType,
                      stockQuantity: isOwner ? l.stockQuantity ?? null : publicCardStockQuantity(l),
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
                    href={
                      isOwner && (l.status === "DRAFT" || l.status === "HIDDEN" ||
                        l.status === "PENDING_REVIEW" || l.status === "REJECTED")
                        ? `${publicListingPath(l.id, l.title)}?preview=1`
                        : undefined
                    }
                  />
                  {isOwner ? (
                    <div>
                      {statusBadge && (
                        <div className="mt-1 px-0.5">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${statusBadge.cls}`}>
                            {statusBadge.label}
                          </span>
                        </div>
                      )}
                      <ShopListingActions listingId={l.id} listingTitle={l.title} status={l.status} />
                    </div>
                  ) : null}
                </div>
              </ClickTracker>
            );
          })}
        </ul>
      )}

      {/* ── Pagination ──────────────────────────────────────────────── */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between mt-8 text-sm">
          {clampedPage > 1 ? (
            <Link
              href={shopUrl({ page: clampedPage - 1 })}
              className="rounded border border-neutral-300 px-4 py-2 hover:bg-neutral-50"
            >
              ← Prev
            </Link>
          ) : (
            <span />
          )}
          <span className="text-neutral-500">
            Page {clampedPage} of {totalPages}
          </span>
          {clampedPage < totalPages ? (
            <Link
              href={shopUrl({ page: clampedPage + 1 })}
              className="group inline-flex items-center gap-1 rounded border border-neutral-300 px-4 py-2 hover:bg-neutral-50"
            >
              Next
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          ) : (
            <span />
          )}
        </div>
      )}
    </main>
  );
}
