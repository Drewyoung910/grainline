// src/app/dashboard/listings/page.tsx
import Link from "next/link";
import { listingEditBlockReason } from "@/lib/listingEditState";
import { listingRestockNotice, soldListingNeedsRestockControl } from "@/lib/listingActionState";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { ListingStatus } from "@prisma/client";
import DismissibleBanner from "@/components/DismissibleBanner";
import InlineActionButton from "@/components/InlineActionButton";
import InventoryQuantityControl from "@/components/InventoryQuantityControl";
import MediaImage from "@/components/MediaImage";
import ResubmitButton from "@/components/ResubmitButton";
import SegmentedControl from "@/components/SegmentedControl";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import { Bell, ChevronRight, Eye, Heart, MousePointer } from "@/components/icons";
import { ensureSeller } from "@/lib/ensureSeller";
import { formatCurrencyCents } from "@/lib/money";
import { publicListingPath, publicSellerShopPath } from "@/lib/publicPaths";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { sellerStockNotificationCounts } from "@/lib/stockNotificationAccess";
import { readWorkshopListingsPage } from "@/lib/workshopData";
import {
  parseWorkshopListingFilter,
  WORKSHOP_LISTING_FILTERS,
  workshopListingFilterCounts,
} from "@/lib/workshopQueue";
import { deleteListing, setStatus, withdrawListingReview } from "../actions";
import ListingTitleReview from "@/components/ListingTitleReview";
import ListingCsvDisclosure from "@/components/ListingCsvDisclosure";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = { robots: { index: false, follow: false } };

const DASHBOARD_ACTION_CLASS = "btn btn-secondary btn-sm";
const DASHBOARD_WARNING_ACTION_CLASS = "btn btn-warning btn-sm";
const DASHBOARD_DANGER_ACTION_CLASS = "btn btn-danger btn-sm";

const STATUS_PILLS: Partial<Record<ListingStatus, { label: string; className: string }>> = {
  ACTIVE: { label: "Active", className: "bg-green-100 text-green-800" },
  PENDING_REVIEW: { label: "Under review", className: "bg-amber-100 text-amber-800" },
  REJECTED: { label: "Sent back", className: "bg-red-100 text-red-800" },
  DRAFT: { label: "Draft", className: "bg-[#EFEAE0] text-neutral-700" },
  HIDDEN: { label: "Hidden", className: "bg-[#EFEAE0] text-neutral-700" },
  SOLD_OUT: { label: "Sold out", className: "bg-red-100 text-red-800" },
  SOLD: { label: "Sold", className: "bg-[#EFEAE0] text-neutral-700" },
};

function supportsPackageReview(status: string) {
  return status === "active" || status === "all" || status === "draft";
}

type ListingsPageProps = {
  searchParams?: Promise<{ status?: string | string[]; page?: string | string[]; setup?: string | string[]; check?: string | string[] }>;
};

export default async function WorkshopListingsPage({ searchParams }: ListingsPageProps) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/listings");
  const params = searchParams ? await searchParams : {};
  const filter = parseWorkshopListingFilter(params.status);
  const reviewingPackages = params.setup === "packages" && supportsPackageReview(filter);

  const { me, seller } = await ensureSeller();

  const requestedPage = parseBoundedPositiveIntParam(
    typeof params.page === "string" ? params.page : undefined,
    1,
    10_000,
  );
  const { summary, rows: listingRows, page, totalPages } = await readWorkshopListingsPage(
    me.id, filter, requestedPage,
  );
  const filterCounts = workshopListingFilterCounts(summary.statusCounts, summary.inStock);
  const stockNotificationCounts = await sellerStockNotificationCounts(
    me.id,
    listingRows.map((listing) => listing.id),
  );
  const listings = listingRows.map((listing) => ({
    ...listing,
    _count: {
      favorites: listing.favoriteCount,
      stockNotifications: stockNotificationCounts.get(listing.id),
    },
  }));

  // The summary lacks the rejection reason, so it cannot rule out staff removal.
  const titleRows = reviewingPackages ? [] : listings
    .filter(l => l.status !== "REJECTED" && listingEditBlockReason(l) === null)
    .map(l => ({
      id: l.id, title: l.title, revision: l.updatedAt.getTime(),
      limit: Math.max(l.isPrivate ? 150 : 100, l.title.length),
    }));

  const hrefFor = (status: string, pageNumber = 1) => {
    const query = new URLSearchParams();
    if (status !== "all") query.set("status", status);
    if (reviewingPackages && supportsPackageReview(status)) query.set("setup", "packages");
    if (pageNumber > 1) query.set("page", String(pageNumber));
    const text = query.toString();
    return text ? `/dashboard/listings?${text}` : "/dashboard/listings";
  };

  // Tabs with nothing in them only add noise, but the chosen one always stays.
  const visibleFilters = WORKSHOP_LISTING_FILTERS.filter(
    (option) => option.value === "all" || option.value === filter || filterCounts[option.value] > 0,
  );

  return (
    <main className="mx-auto max-w-5xl space-y-5">
      <WorkspacePageHeader
        title="Listings"
        description="Your pieces, their stock and their status."
        actions={
          <>
            <Link href={publicSellerShopPath(seller.id, seller.displayName)} className="btn btn-secondary btn-sm">
              View shop
            </Link>
            <Link href="/dashboard/listings/new" className="btn btn-primary btn-sm">
              New listing
            </Link>
          </>
        }
      />

      {!reviewingPackages && <ListingCsvDisclosure key={me.id} />}

      {titleRows.length > 0 && (
        <ListingTitleReview key={JSON.stringify([me.id, filter, page])} viewerId={userId} rows={titleRows} />
      )}

      {reviewingPackages && (
        <section className="rounded-xl bg-[#EFEAE0] px-4 py-3 text-sm">
          <h2 className="font-medium">Check packages for calculated shipping</h2>
          <p className="mt-1">
            {filterCounts.active === 0 && filterCounts.draft === 0 ? (
              "No active listings or drafts to check. You can set the weight and size of one packed item in Shop defaults."
            ) : filter === "active" && filterCounts.active === 0 ? (
              <>No active listings to check. <Link href={hrefFor("draft")} prefetch={false} className="underline">Check draft packages</Link></>
            ) : filter === "draft" && filterCounts.draft === 0 ? (
              <>No drafts to check. <Link href={hrefFor("active")} prefetch={false} className="underline">Check active listings</Link></>
            ) : (
              "Check the weight and size of one packed item on each active listing or draft. Blank fields use your shop defaults."
            )}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
            {listings.length === 0 && filterCounts.all > 0 && (
              <Link href={hrefFor("all")} prefetch={false} className="underline">See all listings</Link>
            )}
            <Link href="/dashboard/seller?section=shipping" className="underline">Shop defaults</Link>
            <Link href="/dashboard/listings" className="underline">Finish checking packages</Link>
          </div>
        </section>
      )}

      {params.check === "saved" && (
        <p role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
          We couldn’t confirm the latest listing status. Check your listings before creating another copy.
        </p>
      )}

      {filterCounts.all > 0 && (
        <ScrollFadeRow directChildren className="-mx-4 flex overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 lg:mx-0 lg:px-0">
          <SegmentedControl
            label="Filter listings"
            size="sm"
            value={filter}
            resetKey={`${filter}:${requestedPage}:${page}`}
            options={visibleFilters.map((option) => ({
              value: option.value,
              label: `${option.label} ${filterCounts[option.value]}`,
              href: hrefFor(option.value),
            }))}
          />
        </ScrollFadeRow>
      )}

      {filterCounts.review > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span className="font-medium">Some listings are under review.</span>{" "}Our team will approve them shortly. You&apos;ll be notified when they go live.
        </div>
      )}

      {listings.some((l) => l.status === "REJECTED") && (
        <DismissibleBanner
          dismissFocusTargetId="workshop-listings-results"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 pr-8 text-sm text-red-900"
          rejectedIds={listings.filter((l) => l.status === "REJECTED").map((l) => l.id)}
        >
          <span className="font-medium">Some listings were rejected.</span> Edit and resubmit them for review.
        </DismissibleBanner>
      )}

      {listings.length === 0 && !reviewingPackages && (
        <div className="card-section p-8 text-neutral-600">
          {filterCounts.all === 0 ? (
            <>Nothing listed yet. An empty bench doesn&apos;t sell much.</>
          ) : (
            <>Nothing here right now. <Link href={hrefFor("all")} className="underline underline-offset-2">See all listings</Link></>
          )}
        </div>
      )}
      {listings.length > 0 && (
        <ul id="workshop-listings-results" tabIndex={-1} aria-label="Your listings" className="card-section divide-y divide-neutral-100 focus:outline-none">
          {listings.map((l) => {
            const restockNotice = listingRestockNotice(l, l._count.stockNotifications);
            const thumb = l.photos[0]?.url;
            const packageSetup = reviewingPackages && (l.status === "DRAFT" || l.status === "ACTIVE")
              ? l.status === "DRAFT" ? "draft-package" : "packages"
              : null;
            const editPath = `/dashboard/listings/${l.id}/edit`;
            // Link target depends on public visibility:
            // ACTIVE/SOLD/SOLD_OUT use the public listing page.
            // DRAFT/HIDDEN/REJECTED/PENDING_REVIEW use the preview page (?preview=1) so the
            // owner can see their listing without hitting the public 404.
            const isPublicStatus = l.status === "ACTIVE" || l.status === "SOLD" || l.status === "SOLD_OUT";
            const cardHref = isPublicStatus
              ? publicListingPath(l.id, l.title)
              : `${publicListingPath(l.id, l.title)}?preview=1`;
            const pill = STATUS_PILLS[l.status];

            return (
              <li key={l.id} className="flex gap-3.5 p-4">
                <Link href={cardHref} className="shrink-0" tabIndex={-1} aria-hidden="true">
                  <MediaImage
                    src={thumb}
                    alt=""
                    width={72}
                    height={90}
                    loading="lazy"
                    className="h-[90px] w-[72px] rounded-xl bg-[#EFEAE0] object-cover"
                    fallbackClassName="h-[90px] w-[72px] rounded-xl bg-[#EFEAE0]"
                  />
                </Link>
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex items-baseline justify-between gap-3">
                    <h2 className="min-w-0 truncate font-medium">
                      <Link href={cardHref} className="hover:underline">{l.title}</Link>
                    </h2>
                    <span className="shrink-0 text-sm tabular-nums text-neutral-700">
                      {formatCurrencyCents(l.priceCents, l.currency)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500">
                    {pill && (
                      <span className={`rounded-full px-2 py-0.5 font-medium ${pill.className}`}>{pill.label}</span>
                    )}
                    <span className="flex flex-wrap items-center gap-1">
                      <span title="Page views"><Eye size={11} className="inline align-middle" /> {l.viewCount}<span className="sr-only"> views</span></span> · <span title="Clicks from search and browse"><MousePointer size={11} className="inline align-middle" /> {l.clickCount}<span className="sr-only"> clicks</span></span> · <span title="Saves"><Heart size={11} className="inline align-middle" /> {l._count.favorites}<span className="sr-only"> saves</span></span> ·
                      {l._count.stockNotifications === undefined ? (
                        <span>Restock count unavailable</span>
                      ) : (
                        <span title="Waiting for restock"><Bell size={11} className="inline align-middle" /> {l._count.stockNotifications}<span className="sr-only"> waiting for restock</span></span>
                      )}
                    </span>
                  </div>

                  {restockNotice && <p className="text-sm text-neutral-600">{restockNotice}</p>}
                  <div role="group" aria-label={`Actions for ${l.title}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-1">
                  <div className="flex flex-wrap gap-2">
                    {/* Only offer Edit when the editor will open: it refuses sold,
                        in-review listings. (Staff-removed ones still show it: this row has no
                        rejection reason to tell them apart.) */}
                    {listingEditBlockReason({ status: l.status, isPrivate: l.isPrivate, rejectionReason: null }) === null && (
                      <Link
                        href={packageSetup
                          ? `${editPath}?setup=${packageSetup}&packagePage=${page}${filter === "all" ? "&from=all" : ""}#package`
                          : editPath}
                        className={DASHBOARD_ACTION_CLASS}
                      >
                        {packageSetup ? "Check package" : "Edit"}
                      </Link>
                    )}
                    {(l.status === "DRAFT" || l.status === "HIDDEN" || l.status === "PENDING_REVIEW" || l.status === "REJECTED") && (
                      <Link
                        href={`${publicListingPath(l.id, l.title)}?preview=1`}
                        className={`group inline-flex items-center gap-1 ${DASHBOARD_ACTION_CLASS}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Preview
                        <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                      </Link>
                    )}

                    {l.status === "REJECTED" && <ResubmitButton listingId={l.id} />}

                    {l.status === "PENDING_REVIEW" && (
                      <InlineActionButton
                        action={withdrawListingReview.bind(null, l.id)}
                        confirm={`Withdraw “${l.title}” from review and move it back to drafts?`}
                        className={DASHBOARD_WARNING_ACTION_CLASS}
                      >
                        Back to draft
                      </InlineActionButton>
                    )}

                    {/* REJECTED: only Edit + Resubmit + Delete — no Hide/Unhide/Mark sold */}
                    {l.status !== "REJECTED" && l.status !== "PENDING_REVIEW" && (
                      <>
                        {/* Mark sold only for ACTIVE. A sold-out piece already shows as
                            sold out; restocking is its next step. */}
                        {l.status === "ACTIVE" && (
                          <InlineActionButton
                            action={setStatus.bind(null, l.id, ListingStatus.SOLD)}
                            className={DASHBOARD_ACTION_CLASS}
                          >
                            Mark sold
                          </InlineActionButton>
                        )}

                        {l.status === "HIDDEN" ? (
                          <ResubmitButton listingId={l.id} label="Unhide" />
                        ) : l.status === "ACTIVE" || l.status === "SOLD_OUT" ? (
                          <InlineActionButton
                            action={setStatus.bind(null, l.id, ListingStatus.HIDDEN)}
                            className={DASHBOARD_ACTION_CLASS}
                          >
                            Hide
                          </InlineActionButton>
                        ) : l.status === "DRAFT" ? (
                          <ResubmitButton listingId={l.id} label="Publish" />
                        ) : l.status === "SOLD" ? (
                          // Same publish path as the shop page's Mark available.
                          <ResubmitButton listingId={l.id} label="Mark available" />
                        ) : null}
                      </>
                    )}

                    {l.status !== "PENDING_REVIEW" && (
                      <InlineActionButton
                        action={deleteListing.bind(null, l.id)}
                        confirm={`Delete “${l.title}”? This action is permanent. Saved listings and back-in-stock subscriptions will be removed. Listings required for order, review, or conversation history will be retained only as an archived record.`}
                        className={DASHBOARD_DANGER_ACTION_CLASS}
                      >
                        Delete
                      </InlineActionButton>
                    )}
                  </div>
                  {/* A sold piece usually has no stock to manage. The exception is a
                      public in-stock piece marked sold at zero: Mark available asks
                      for stock first, so this is the only way back. Restocking
                      keeps it Sold until the maker marks it available. */}
                  {l.listingType === "IN_STOCK" && (l.status !== "SOLD" || soldListingNeedsRestockControl(l)) && (
                    <InventoryQuantityControl key={JSON.stringify([userId, l.id])} listing={{ id: l.id, stockQuantity: l.stockQuantity }} actorScope={userId} />
                  )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {totalPages > 1 && (
        <nav aria-label="Listing pages" className="flex items-center justify-between gap-3 text-sm">
          {page > 1 ? (
            <Link href={hrefFor(filter, page - 1)} className="btn btn-secondary btn-sm">Previous</Link>
          ) : <span />}
          <span className="text-neutral-500">Page {page} of {totalPages}</span>
          {page < totalPages ? (
            <Link href={hrefFor(filter, page + 1)} className="btn btn-secondary btn-sm">Next</Link>
          ) : <span />}
        </nav>
      )}
    </main>
  );
}
