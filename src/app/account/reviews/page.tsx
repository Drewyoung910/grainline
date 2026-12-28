import { prisma } from "@/lib/db";
import Link from "next/link";
import type { Metadata } from "next";
import { ensureUserForPage } from "@/lib/pageAuth";
import { DeleteOwnReviewButton } from "@/components/DeleteOwnReviewButton";
import { publicListingPath } from "@/lib/publicPaths";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { listingActorReviewContexts } from "@/lib/listingReviewHistoryAccess";
import { ChevronRight } from "@/components/icons";
import ExpandableText from "@/components/ExpandableText";
import ReviewComposer from "@/components/ReviewComposer";
import { ImageLightbox } from "@/components/ImageLightbox";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = { title: "My Reviews", robots: { index: false, follow: false } };

const PAGE_SIZE = 20;

export default async function MyReviewsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; redit?: string | string[]; review?: string | string[] }>;
}) {
  const { page: pageParam, redit, review } = await searchParams;
  const focused = review !== undefined;
  const reviewId = typeof review === "string" && /^[A-Za-z0-9._:-]{1,191}$/u.test(review) ? review : null;
  const destination = reviewId ? "/account/reviews?review=" + encodeURIComponent(reviewId) : "/account/reviews";
  const me = await ensureUserForPage(destination);

  const requestedPage = parseBoundedPositiveIntParam(pageParam, 1, 1000);
  const totalReviews = focused ? null : await prisma.review.count({ where: { reviewerId: me.id } });
  const totalPages = Math.max(1, Math.ceil((totalReviews ?? 0) / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);

  // A direct link must still resolve after newer reviews move the original to another page.
  const reviewRows = focused && !reviewId ? [] : await prisma.review.findMany({
    where: { reviewerId: me.id, ...(reviewId ? { id: reviewId } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: {
      photos: { orderBy: { sortOrder: "asc" } },
    },
  });
  const listingContexts = await listingActorReviewContexts(
    me.id,
    reviewRows.map((review) => review.id),
  );
  const listingByReviewId = new Map(listingContexts.map((context) => [context.reviewId, context]));
  if (listingByReviewId.size !== reviewRows.length) {
    throw new Error("My Reviews listing history is incomplete");
  }
  const editCutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
  const reviews = reviewRows.map((review) => ({
    ...review,
    editClosed: !review.reviewerAccountActive
      ? "Editing is unavailable"
      : review.sellerReplyAt || review.sellerReply
        ? "Editing closed after the maker replied"
        : review.createdAt.getTime() < editCutoff ? "90-day edit window closed" : null,
    listing: {
      id: listingByReviewId.get(review.id)!.listingId,
      title: listingByReviewId.get(review.id)!.listingTitle,
      listingPhotoUrl: listingByReviewId.get(review.id)!.listingPhotoUrl,
    },
  }));
  // Only use the buyer's current page. The edit endpoint rechecks ownership, lock and version.
  const selected = reviews.find(review => review.id === redit);
  const editing = selected?.editClosed ? null : selected;
  const historyHref = focused ? destination : "/account/reviews?page=" + page;

  return (
    <main className="max-w-3xl mx-auto px-4 sm:px-6 py-12">
      <WorkspacePageHeader
        title={focused ? "Your review" : "Reviews"}
        actions={focused && <Link href="/account/reviews" className="text-sm underline">All my reviews</Link>}
        description={totalReviews !== null && `${totalReviews} review${totalReviews !== 1 ? "s" : ""} you've written`}
      />

      {!focused && typeof redit === "string" && redit && !selected && (
        <p role="status" className="mb-4 text-sm text-neutral-700">This review is no longer on this page.</p>
      )}
      {focused && !reviews.length ? (
        <p role="status" className="text-sm text-neutral-700">This review is unavailable.</p>
      ) : reviews.length === 0 ? (
        <div className="text-center py-16">
          <p className="text-neutral-500 text-sm">You haven&apos;t written any reviews yet.</p>
          <Link href="/browse" className="group mt-4 inline-flex items-center gap-1 text-sm text-neutral-700 hover:underline">
            Browse listings
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          {reviews.map((r) => (
            <div key={r.id} id={"review-" + r.id} className="card-section flex gap-4 p-4">
              {r.listing.listingPhotoUrl && (
                <Link href={publicListingPath(r.listing.id, r.listing.title)} className="shrink-0">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={r.listing.listingPhotoUrl}
                    alt={r.listing.title}
                    className="h-16 w-16 rounded-lg object-cover"
                  />
                </Link>
              )}
              <div className="flex-1 min-w-0">
                <Link href={publicListingPath(r.listing.id, r.listing.title)} className="font-medium text-sm text-neutral-900 hover:underline line-clamp-1">
                  {r.listing.title}
                </Link>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="relative inline-block text-sm leading-none" role="img" aria-label={`${(r.ratingX2 / 2).toFixed(1)} out of 5 stars`}>
                    <span aria-hidden="true" className="text-neutral-300">★★★★★</span>
                    <span aria-hidden="true" className="absolute inset-0 overflow-hidden text-amber-500" style={{ width: `${(r.ratingX2 / 10) * 100}%` }}>★★★★★</span>
                  </span>
                  <span className="text-xs font-medium text-neutral-700">{(r.ratingX2 / 2).toFixed(1)}</span>
                  <span className="text-xs text-neutral-500">
                    {new Date(r.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago" })}
                  </span>
                  <span className="text-xs text-neutral-300">·</span>
                  {r.editClosed ? (
                    <span className="text-xs text-neutral-600">{r.editClosed}</span>
                  ) : (!editing || editing === r) && (
                    <Link
                      href={historyHref + (editing ? "" : "&redit=" + encodeURIComponent(r.id)) + "#review-" + r.id}
                      prefetch={false}
                      className="text-xs font-medium underline"
                    >
                      {editing ? "Cancel edit" : "Edit"}<span className="sr-only"> review for {r.listing.title}</span>
                    </Link>
                  )}
                  {editing !== r && (
                    <DeleteOwnReviewButton reviewId={r.id} updatedAt={r.updatedAt.toISOString()} listingTitle={r.listing.title} />
                  )}
                </div>
                {editing === r && (
                  <div className="mt-3">
                    <ReviewComposer
                      key={r.id}
                      listingId={r.listing.id}
                      canReview={false}
                      hasReview
                      isEditing
                      existing={{
                        id: r.id,
                        updatedAt: r.updatedAt.toISOString(),
                        ratingX2: r.ratingX2,
                        comment: r.comment,
                        photos: r.photos.map(({ id, url }) => ({ id, url })),
                        locked: false,
                      }}
                    />
                  </div>
                )}
                {editing !== r && r.comment && (
                  <ExpandableText text={r.comment} className="mt-1 wrap-anywhere" />
                )}
                {editing !== r && r.photos.length > 0 && (
                  <div className="mt-2">
                    <ImageLightbox images={r.photos.map(({ url, altText }) => ({ url, altText }))} itemLabel="review photo" />
                  </div>
                )}
                {r.sellerReply && (
                  <div className="mt-2 rounded-xl bg-white p-3 ring-1 ring-stone-200/70">
                    <p className="text-xs text-neutral-500 font-medium">Maker replied:</p>
                    <ExpandableText text={r.sellerReply} clampLines={2} className="mt-0.5 wrap-anywhere" />
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-8 flex items-center justify-center gap-4">
          {page > 1 && (
            <Link
              href={`/account/reviews?page=${page - 1}`}
              className="btn btn-secondary btn-sm"
            >
              ← Previous
            </Link>
          )}
          <span className="text-sm text-neutral-600">
            Page {page} of {totalPages}
          </span>
          {page < totalPages && (
            <Link
              href={`/account/reviews?page=${page + 1}`}
              className="group btn btn-secondary btn-sm inline-flex items-center gap-1"
            >
              Next
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          )}
        </div>
      )}
    </main>
  );
}
