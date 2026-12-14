// src/app/seller/[id]/shop/page.tsx
import { notFound, permanentRedirect } from "next/navigation";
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
import FollowButton from "@/components/FollowButton";
import LocalDate from "@/components/LocalDate";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import ShopListingActions from "./ShopListingActions";
import { CATEGORY_LABELS, CATEGORY_VALUES } from "@/lib/categories";
import SortSelect from "./SortSelect";
import { publicListingWhere } from "@/lib/listingVisibility";
import { extractRouteId, publicListingPath, publicSellerPath, publicSellerShopPath, routeSegmentWithSlug } from "@/lib/publicPaths";
import { firstSearchParams, parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { sellerPublicProfile } from "@/lib/sellerProfilePublicAccess";
import { normalizeTag } from "@/lib/tags";
import { ownerFavoriteListingIds } from "@/lib/favoriteAccess";
import { sellerPublicFollowState } from "@/lib/sellerFollowAccess";
import { listingPublicCatalogCount, listingPublicCatalogPage } from "@/lib/listingPublicCatalogAccess";
import {
  listingOwnerCatalogPage,
  type ListingOwnerCatalogSort,
} from "@/lib/listingOwnerCatalogAccess";
import { ChevronRight } from "@/components/icons";
import { avatarInitials } from "@/lib/avatarInitials";

const PAGE_SIZE = 20;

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

  const sort: ListingOwnerCatalogSort = sp.sort
    && ["newest", "price_asc", "price_desc", "popular"].includes(sp.sort)
    ? sp.sort as ListingOwnerCatalogSort
    : "newest";
  const page = parseBoundedPositiveIntParam(sp.page, 1, 500);
  const categoryRaw = sp.category ?? "";
  const category: Category | null = CATEGORY_VALUES.includes(categoryRaw)
    ? (categoryRaw as Category)
    : null;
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

  const validStatuses = STATUS_TABS.map((t) => t.value).filter(Boolean);
  const statusFilter = isOwner && validStatuses.includes(statusRaw as typeof validStatuses[number])
    ? statusRaw
    : "";

  if (id !== routeSegmentWithSlug(seller.id, seller.displayName, "maker")) {
    const canonicalParams = new URLSearchParams();
    if (category) canonicalParams.set("category", category);
    if (tag) canonicalParams.set("tag", tag);
    if (sort !== "newest") canonicalParams.set("sort", sort);
    if (page > 1) canonicalParams.set("page", String(page));
    if (statusFilter) canonicalParams.set("status", statusFilter);
    const canonicalQuery = canonicalParams.toString();
    permanentRedirect(`${sellerShopHref}${canonicalQuery ? `?${canonicalQuery}` : ""}`);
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

  const availableCategories = [...availableCategoryRows].sort();

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const clampedPage = Math.min(Math.max(page, 1), totalPages);

  const listings = isOwner
    ? (await listingOwnerCatalogPage(
        meId!,
        sellerId,
        ownerCatalogFilter,
        (clampedPage - 1) * PAGE_SIZE,
        PAGE_SIZE,
      )).listings
    : await prisma.listing.findMany({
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

  // URL helpers
  function shopUrl(overrides: { category?: string | null; sort?: string; page?: number; status?: string | null; tag?: string | null }) {
    const params = new URLSearchParams();
    const c = "category" in overrides ? overrides.category : categoryRaw;
    const t = "tag" in overrides ? overrides.tag : tag;
    const s = overrides.sort ?? sort;
    const p = overrides.page ?? 1;
    const st = "status" in overrides ? overrides.status : statusFilter;
    if (c) params.set("category", c);
    if (t) params.set("tag", t);
    if (s && s !== "newest") params.set("sort", s);
    if (p > 1) params.set("page", String(p));
    if (st) params.set("status", st);
    const qs = params.toString();
    return `${sellerShopHref}${qs ? `?${qs}` : ""}`;
  }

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
        <div className="flex w-full items-center gap-3 sm:w-auto sm:shrink-0">
          {!isOwner && (
            <FollowButton
              sellerProfileId={seller.id}
              initialFollowing={isFollowing}
              initialCount={followerCount}
              size="sm"
            />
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
            href={shopUrl({ category: null, page: 1 })}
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
              href={shopUrl({ category: cat, page: 1 })}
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
          sellerId={seller.id}
          sellerName={seller.displayName}
          category={category}
          tag={tag || null}
          status={statusFilter || null}
        />
      </div>

      {tag && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-neutral-600">
          <span className="rounded-full bg-[#EFEAE0] px-3 py-1">
            Tagged: {tag.replace(/[-_]/g, " ")}
          </span>
          <Link href={shopUrl({ tag: null, page: 1 })} className="text-neutral-700 underline hover:text-neutral-900">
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
              href={shopUrl({ status: tab.value || null, page: 1 })}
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
      <p className="text-sm text-neutral-500 mb-4">
        {total === 0 ? "No pieces" : `${total} ${total === 1 ? "piece" : "pieces"}`}
      </p>

      {/* ── Grid ────────────────────────────────────────────────────── */}
      {listings.length === 0 ? (
        <div className="card-section p-8 text-center text-neutral-500 sm:p-12">
          {isOwner && statusFilter ? (
            <div>
              <p>{`No ${STATUS_TABS.find((t) => t.value === statusFilter)?.label.toLowerCase() ?? ""} listings.`}</p>
              <Link href={shopUrl({ status: null, page: 1 })} className="btn btn-secondary btn-sm mt-4">
                View all listings
              </Link>
            </div>
          ) : isOwner && !category ? (
            <div>
              <p>{"Nothing listed yet. An empty bench doesn't sell much."}</p>
              <Link href="/dashboard/listings/new" className="btn btn-primary btn-sm group mt-4 inline-flex items-center gap-1">
                Create a listing
                <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </Link>
            </div>
          ) : category ? (
            `No pieces in ${CATEGORY_LABELS[category] ?? category} yet.`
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
                      stockQuantity: l.stockQuantity ?? null,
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
                      isOwner && l.status === "DRAFT"
                        ? `${publicListingPath(l.id, l.title)}?preview=1`
                        : undefined
                    }
                  />
                  {isOwner && "revision" in l ? (
                    <div>
                      {statusBadge && (
                        <div className="mt-1 px-0.5">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${statusBadge.cls}`}>
                            {statusBadge.label}
                          </span>
                        </div>
                      )}
                      <ShopListingActions
                        listingId={l.id}
                        status={l.status}
                        revision={l.revision}
                      />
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
