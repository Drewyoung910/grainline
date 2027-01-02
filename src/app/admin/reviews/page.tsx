import LocalDate from "@/components/LocalDate";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { prisma } from "@/lib/db";
import Link from "next/link";
import type { Metadata } from "next";
import { DeleteReviewButton } from "@/components/admin/DeleteReviewButton";
import ExpandableText from "@/components/ExpandableText";
import { publicListingPath } from "@/lib/publicPaths";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { userStaffAdminLabels } from "@/lib/userStaffAccess";
import { listingStaffReferenceTargets } from "@/lib/listingStaffAccess";
import { ChevronRight } from "@/components/icons";

export const metadata: Metadata = { title: "Reviews — Admin" };

const PAGE_SIZE = 50;

export default async function AdminReviewsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; review?: string | string[] }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;

  const { page: pageParam, review: reviewId } = await searchParams;
  if (reviewId !== undefined && (typeof reviewId !== "string" || !/^[A-Za-z0-9_-]{1,191}$/u.test(reviewId))) {
    return <UnavailableReview />;
  }
  const { total, totalPages, page } = reviewId
    ? { total: null, totalPages: 1, page: 1 }
    : await reviewPagination(pageParam);

  const reviewRows = await prisma.review.findMany({
    ...(reviewId ? { where: { id: reviewId } } : {}),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: {
      photos: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
    },
  });
  if (reviewId && reviewRows.length === 0) return <UnavailableReview />;
  const staffClient = getOrderStaffReadClient();
  const reviewerLabels = await userStaffAdminLabels(staffClient, {
    actorId: staff.id,
    userIds: reviewRows.map((review) => review.reviewerId),
  });
  const listingReferences = reviewRows.length > 0
    ? await listingStaffReferenceTargets(staffClient, {
        actorId: staff.id,
        listingIds: reviewRows.map((review) => review.listingId),
      })
    : [];
  const listingById = new Map(listingReferences.map((listing) => [listing.id, listing]));
  if (listingById.size !== new Set(reviewRows.map((review) => review.listingId)).size) {
    throw new Error("Admin review Listing references are incomplete");
  }
  const reviews = reviewRows.map((review) => ({
    ...review,
    listing: listingById.get(review.listingId)!,
  }));
  const reviewerLabelById = new Map(reviewerLabels.map((label) => [label.id, label]));

  return (
    <main className="mx-auto max-w-7xl">
      <div className="mb-6 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <h1 className="text-2xl font-semibold font-display">{reviewId ? "Selected review" : "All Reviews"}</h1>
        {reviewId ? (
          <Link href="/admin/reviews" className="text-sm underline">All reviews</Link>
        ) : (
          <p className="text-sm text-neutral-500">
            {total} total{totalPages > 1 ? ` · Page ${page} of ${totalPages}` : ""}
          </p>
        )}
      </div>
      <div className="space-y-3">
        {reviews.map((r) => (
          <div key={r.id} className="card-section p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-amber-500 text-sm">
                    {"★".repeat(Math.round(r.ratingX2 / 2))}{"☆".repeat(5 - Math.round(r.ratingX2 / 2))}
                  </span>
                  <span className="text-xs text-neutral-500">
                    by {reviewerLabelById.get(r.reviewerId)?.name ?? reviewerLabelById.get(r.reviewerId)?.email ?? "Unknown"}
                  </span>
                  <span className="text-xs text-neutral-500">on</span>
                  {/* Staff preview, so reviews on hidden or held listings still open. */}
                  <Link href={`${publicListingPath(r.listing.id, r.listing.title)}?preview=admin`} className="text-xs text-neutral-600 hover:underline">
                    {r.listing.title}
                  </Link>
                  <span className="text-xs text-neutral-500">
                    <LocalDate date={r.createdAt} dateOnly />
                  </span>
                </div>
                {r.comment && (
                  // Staff need the whole review before deciding to delete it.
                  <ExpandableText
                    text={r.comment}
                    clampLines={3}
                    className="mt-1"
                    toggleClassName="mt-1 text-xs font-medium text-neutral-600 underline hover:text-neutral-900"
                  />
                )}
                {r.photos.length > 0 && (
                  <div className="flex gap-1.5 mt-2">
                    {r.photos.map((photo, index) => (
                      <a
                        key={photo.id}
                        href={photo.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open review photo ${index + 1}`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={photo.url}
                          alt=""
                          className="h-12 w-12 rounded border object-cover hover:opacity-80 transition-opacity"
                        />
                      </a>
                    ))}
                  </div>
                )}
              </div>
              {staff.role === "ADMIN" && (
                <DeleteReviewButton reviewId={r.id} />
              )}
            </div>
          </div>
        ))}
        {reviews.length === 0 && (
          <div className="card-section p-8 text-sm text-neutral-500">No reviews yet.</div>
        )}
      </div>
      {totalPages > 1 && (
        <nav className="mt-8 flex items-center justify-center gap-3 text-sm" aria-label="Pagination">
          {page > 1 ? (
            <Link
              href={page === 2 ? "/admin/reviews" : `/admin/reviews?page=${page - 1}`}
              className="btn btn-secondary btn-sm"
            >
              ← Previous
            </Link>
          ) : (
            <span className="rounded-md border border-neutral-200 px-3 py-1.5 text-neutral-500">← Previous</span>
          )}
          <span className="text-neutral-500">Page {page} of {totalPages}</span>
          {page < totalPages ? (
            <Link
              href={`/admin/reviews?page=${page + 1}`}
              className="group btn btn-secondary btn-sm inline-flex items-center gap-1"
            >
              Next
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-md border border-neutral-200 px-3 py-1.5 text-neutral-500">
              Next
              <ChevronRight size={14} className="shrink-0" />
            </span>
          )}
        </nav>
      )}
    </main>
  );
}

async function reviewPagination(pageParam: string | undefined) {
  const requestedPage = parseBoundedPositiveIntParam(pageParam, 1, 1000);
  const total = await prisma.review.count();
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  return { total, totalPages, page };
}

function UnavailableReview() {
  return (
    <main className="mx-auto max-w-7xl">
      <h1 className="mb-4 text-2xl font-semibold font-display">Review unavailable</h1>
      <Link href="/admin/reviews" className="text-sm underline">All reviews</Link>
    </main>
  );
}
