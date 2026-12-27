// src/components/ReviewsSection.tsx
import { prisma } from "@/lib/db";
import { LISTING_REVIEW_MAX_PAGE } from "@/lib/queryParams";
import ReviewComposer from "@/components/ReviewComposer";
import { HelpfulButton, ReviewsAnchorScroll, SellerReplyForm } from "@/components/ReviewItemClient";
import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { ImageLightbox } from "@/components/ImageLightbox";
import BlockReportButton from "@/components/BlockReportButton";
import { publicListingPath } from "@/lib/publicPaths";
import { avatarInitials } from "@/lib/avatarInitials";
import { publicReviewerName } from "@/lib/reviewAuthorPrivacy";
import { lockReviewEligibleOrderItem } from "@/lib/orderEligibilityAuthority";
import { ownerReviewVoteIds } from "@/lib/reviewVoteAccess";

const LISTING_REVIEW_DISPLAY_LIMIT = 100;

function Stars({ value }: { value: number }) {
  const pct = (value / 5) * 100;
  return (
    <div
      className="relative leading-none"
      title={`${value.toFixed(1)} out of 5`}
      role="img"
      aria-label={`${value.toFixed(1)} out of 5 stars`}
    >
      <div className="text-neutral-300" aria-hidden="true">
        ★★★★★
      </div>
      <div
        className="absolute inset-0 overflow-hidden"
        style={{ width: `${pct}%` }}
      >
        <div className="text-amber-500" aria-hidden="true">
          ★★★★★
        </div>
      </div>
    </div>
  );
}

type ReviewAuthorDisplay = {
  reviewerAccountActive: boolean;
  reviewerName: string | null;
  reviewerImageUrl: string | null;
};

function reviewerUnavailable(reviewer: ReviewAuthorDisplay) {
  return !reviewer.reviewerAccountActive;
}

function reviewerName(reviewer: ReviewAuthorDisplay) {
  if (reviewerUnavailable(reviewer)) return "Former buyer";
  return reviewer.reviewerName ?? "Buyer";
}

function reviewerInitials(reviewer: ReviewAuthorDisplay) {
  if (reviewerUnavailable(reviewer)) return "FB";
  return avatarInitials(reviewerName(reviewer), "B");
}

// One date style for reviews and replies, fixed to the marketplace's home zone
// so the server-rendered date never shifts a day.
function formatReviewDate(value: Date | string) {
  return new Date(value).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "America/Chicago",
  });
}

function VerifiedPurchase() {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#EFEAE0] px-2.5 py-0.5 text-[11px] font-medium text-neutral-700">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
      Verified purchase
    </span>
  );
}

function SellerReplyCard({
  reply,
  repliedAt,
  sellerName,
  sellerAvatarUrl,
}: {
  reply: string;
  repliedAt: Date | string | null;
  sellerName: string;
  sellerAvatarUrl: string | null;
  tone?: "cream" | "white";
}) {
  return (
    <div
      className="rounded-xl bg-white p-3.5 text-sm ring-1 ring-stone-200/70"
    >
      <div className="mb-1.5 flex items-center gap-2">
        <div
          className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#EFEAE0]"
        >
          {sellerAvatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={sellerAvatarUrl}
              alt=""
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="text-[9px] font-semibold text-neutral-700">
              {avatarInitials(sellerName, "M")}
            </span>
          )}
        </div>
        <span className="text-xs font-semibold text-neutral-900">
          {sellerName}
        </span>
        <span className="text-[11px] text-neutral-500">replied</span>
        {repliedAt && (
          <span className="ml-auto text-[11px] text-neutral-500">
            {formatReviewDate(repliedAt)}
          </span>
        )}
      </div>
      <p className="whitespace-pre-wrap break-words text-neutral-800">
        {reply}
      </p>
    </div>
  );
}

function reviewOrderByForSort(
  sort: "top" | "new" | "rating" | "photos",
): Prisma.ReviewOrderByWithRelationInput[] {
  switch (sort) {
    case "new":
      return [{ createdAt: "desc" }, { id: "desc" }];
    case "rating":
      return [{ ratingX2: "desc" }, { createdAt: "desc" }, { id: "desc" }];
    case "photos":
      return [
        { photos: { _count: "desc" } },
        { createdAt: "desc" },
        { id: "desc" },
      ];
    default:
      return [{ helpfulCount: "desc" }, { createdAt: "desc" }, { id: "desc" }];
  }
}

export default async function ReviewsSection({
  listingId,
  listingTitle,
  meId,
  viewerId,
  sellerName,
  sellerAvatarUrl,
  viewerIsSeller,
  viewerIsStaff,
  initialSort = "top",
  initialPage = 1,
  edit = false, // ?redit=1 toggles edit UI
  blockedUserIds,
  staffPreview = false,
  sellerPreview = false,
}: {
  listingId: string;
  listingTitle?: string | null;
  meId: string | null;
  viewerId: string | null;
  sellerName: string;
  sellerAvatarUrl: string | null;
  viewerIsSeller: boolean;
  viewerIsStaff: boolean;
  staffPreview?: boolean;
  sellerPreview?: boolean;
  initialSort?: "top" | "new" | "rating" | "photos";
  // ?rpage=N. Reviews past the first page stay reachable, so the maker can
  // still find and answer an older review.
  initialPage?: number;
  edit?: boolean;
  blockedUserIds?: string[];
}) {
  // Use the slug-canonical path so click navigation doesn't get
  // permanentRedirected (which strips query params + drops the sort).
  const basePath = publicListingPath(listingId, listingTitle ?? null);
  const sort = initialSort;
  const blockedReviewerFilter: Prisma.ReviewWhereInput =
    blockedUserIds && blockedUserIds.length > 0
      ? { reviewerId: { notIn: blockedUserIds } }
      : {};
  const visibleReviewWhere: Prisma.ReviewWhereInput = {
    listingId,
    reviewerAccountActive: true,
    ...blockedReviewerFilter,
  };

  // One grouped query gives the count, the average and the star breakdown
  // over the same visible reviews (no extra round trip for the breakdown).
  const ratingGroups = await prisma.review.groupBy({
    by: ["ratingX2"],
    where: visibleReviewWhere,
    _count: { _all: true },
  });
  const totalReviewCount = ratingGroups.reduce(
    (sum, group) => sum + group._count._all,
    0,
  );
  const agg = { _count: { _all: totalReviewCount } };
  const avg =
    totalReviewCount > 0
      ? ratingGroups.reduce(
          (sum, group) => sum + group.ratingX2 * group._count._all,
          0,
        ) /
        totalReviewCount /
        2
      : null;
  const displayAverage = avg == null ? null : Math.round(avg * 10) / 10;

  // Breakdown rows 5 to 1; a half star counts toward the whole star below it,
  // so a row never overstates the rating.
  const starCounts = [5, 4, 3, 2, 1].map((star) => ({
    star,
    count: ratingGroups
      .filter(
        (group) =>
          Math.min(5, Math.max(1, Math.floor(group.ratingX2 / 2))) === star,
      )
      .reduce((sum, group) => sum + group._count._all, 0),
  }));

  // Viewer's review (full)
  const mine = meId
    ? await prisma.review.findFirst({
        where: { listingId, reviewerId: meId },
        include: {
          photos: { orderBy: { sortOrder: "asc" } },
        },
      })
    : null;

  // Can viewer create a review? (90d window + verified purchase)
  const since90 = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  let canCreate = false;
  const mayStartReview = !viewerIsSeller && !viewerIsStaff;
  if (meId && !mine && mayStartReview) {
    // Keep the friendly composer hint on the same actor-bound database rule
    // that the POST route rechecks under the parent Order lock. This call's
    // implicit statement transaction releases its lock before rendering; the
    // write route remains the authoritative race-safe decision.
    canCreate = Boolean(
      await lockReviewEligibleOrderItem({
        actorUserId: meId,
        listingId,
        since: since90,
      }),
    );
  }

  // Other visible reviews, a bounded page at a time, ordered in the
  // database. Count first so an out-of-range page is clamped before the read.
  const othersWhere: Prisma.ReviewWhereInput = {
    ...visibleReviewWhere,
    ...(mine ? { id: { not: mine.id } } : {}),
  };
  const othersCount = await prisma.review.count({ where: othersWhere });
  const reviewPageCount = Math.min(
    LISTING_REVIEW_MAX_PAGE,
    Math.max(1, Math.ceil(othersCount / LISTING_REVIEW_DISPLAY_LIMIT)),
  );
  const reviewPage = Math.min(Math.max(1, Math.floor(initialPage) || 1), reviewPageCount);
  const others = await prisma.review.findMany({
    where: othersWhere,
    orderBy: reviewOrderByForSort(sort),
    skip: (reviewPage - 1) * LISTING_REVIEW_DISPLAY_LIMIT,
    take: LISTING_REVIEW_DISPLAY_LIMIT,
    include: {
      photos: { orderBy: { sortOrder: "asc" } },
    },
  });

  // Look up which of these reviews the current viewer has already marked
  // helpful, so the like button can render in its correct initial state
  // instead of always reading as "not voted yet".
  let votedReviewIds = new Set<string>();
  if (meId && others.length > 0) {
    votedReviewIds = await ownerReviewVoteIds(
      meId,
      others.map((review) => review.id),
    );
  }

  // A saved edit link can outlive the window or a new maker reply.
  const lockReason = mine?.sellerReplyAt || mine?.sellerReply
    ? "Locked after the maker replied"
    : mine && Date.now() - mine.createdAt.getTime() > 90 * 24 * 60 * 60 * 1000
      ? "The 90-day editing window has closed"
      : null;
  const editing = !!mine && edit && !lockReason;
  const editQuery = editing ? "&redit=1" : "";

  // Link builders (always target listing path + #reviews)
  // Keep the route-authorized staff or seller preview on navigation links or
  // hidden listings 404 on the next review page. The listing route rechecks
  // staff role/account/PIN or seller ownership on every request.
  const previewQuery = staffPreview
    ? "&preview=admin"
    : sellerPreview && viewerIsSeller
      ? "&preview=1"
      : "";
  const sortHref = (k: "top" | "new" | "rating" | "photos") =>
    `${basePath}?rsort=${k}${editQuery}${previewQuery}#reviews`;

  const pageQuery = reviewPage > 1 ? `&rpage=${reviewPage}` : "";
  const editOnHref = `${basePath}?rsort=${sort}${pageQuery}&redit=1${previewQuery}#reviews`;
  const editOffHref = `${basePath}?rsort=${sort}${pageQuery}${previewQuery}#reviews`;
  const reviewPageHref = (page: number) =>
    `${basePath}?rsort=${sort}${page > 1 ? `&rpage=${page}` : ""}${editQuery}${previewQuery}#reviews`;

  return (
    <section id="reviews" className="mb-12 mt-12 border-t border-stone-200/80 pt-10">
      <ReviewsAnchorScroll />
      <div className="grid min-w-0 gap-8 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-12">
        <div className="min-w-0 lg:sticky lg:top-[calc(var(--site-header-offset)+1.5rem)] lg:self-start">
          <h2 className="font-display text-[clamp(1.9rem,3vw,2.5rem)] font-normal leading-tight text-neutral-900">
            Reviews
          </h2>
          {displayAverage != null ? (
            <div className="mt-3">
              <div className="flex items-end gap-3">
                <span className="font-display text-5xl leading-none text-neutral-900">
                  {displayAverage.toFixed(1)}
                </span>
                <div className="pb-0.5 text-sm text-neutral-700">
                  <Stars value={displayAverage} />
                  <span className="mt-1 block text-xs text-neutral-500">
                    {agg._count._all} review{agg._count._all === 1 ? "" : "s"}
                  </span>
                </div>
              </div>
            </div>
          ) : null}

          {agg._count._all > 0 && (
            <dl aria-label="Rating breakdown" className="mt-6 grid gap-2">
              {starCounts.map(({ star, count }) => {
                const pct = Math.round((count / agg._count._all) * 100);
                return (
                  <div
                    key={star}
                    className="grid grid-cols-[5rem_minmax(0,1fr)_2rem] items-center gap-2.5 text-xs text-neutral-600 tabular-nums"
                  >
                    <dt className="whitespace-nowrap">
                      {star === 5 ? "5 stars" : `${star}–${star}.5 stars`}
                    </dt>
                    <dd className="h-1.5 overflow-clip rounded-full bg-[#E7E0D5]">
                      <span
                        className="block h-full rounded-full bg-amber-500"
                        style={{ width: `${pct}%` }}
                      />
                      <span className="sr-only">{pct}%</span>
                    </dd>
                    <dd className="text-right">{count}</dd>
                  </div>
                );
              })}
            </dl>
          )}
        </div>

        <div className="min-w-0 space-y-4">
          {/* Your own review uses the same layout as every other review,
              with a small label and its Edit control. */}
          {mine ? (
            <div className={others.length > 0 ? "border-b border-stone-200/70 pb-5" : undefined}>
              <div className="mb-2.5 flex items-center justify-between gap-3">
                <span className="text-[11px] font-medium uppercase tracking-[0.1em] text-neutral-500">
                  Your review
                </span>
                {editing ? (
                  <Link href={editOffHref} className="text-sm font-medium text-neutral-700 underline-offset-4 hover:text-neutral-950 hover:underline" scroll={false}>
                    Cancel
                  </Link>
                ) : lockReason ? (
                  <span className="text-xs text-neutral-500">{lockReason}</span>
                ) : (
                  <Link href={editOnHref} className="text-sm font-medium text-neutral-700 underline-offset-4 hover:text-neutral-950 hover:underline" scroll={false}>
                    Edit
                  </Link>
                )}
              </div>

              {editing ? (
                <ReviewComposer
                  key={mine.id}
                  listingId={listingId}
                  canReview={true}
                  hasReview={true}
                  isEditing
                  existing={{
                    id: mine.id,
                    updatedAt: mine.updatedAt.toISOString(),
                    ratingX2: mine.ratingX2,
                    comment: mine.comment ?? "",
                    photos: mine.photos.map((p) => ({ id: p.id, url: p.url })),
                    locked: false,
                  }}
                />
              ) : (
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#EFEAE0]">
                    {!reviewerUnavailable(mine) && mine.reviewerImageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={mine.reviewerImageUrl}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="text-[10px] font-medium text-neutral-700">
                        {reviewerInitials(mine)}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                      <span className="font-medium text-neutral-800">You</span>
                      <Stars value={mine.ratingX2 / 2} />
                      <span className="text-neutral-700">
                        {(mine.ratingX2 / 2).toFixed(1)}
                      </span>
                      {mine.verified && <VerifiedPurchase />}
                      <span className="ml-auto text-xs text-neutral-500">
                        {formatReviewDate(mine.createdAt)}
                      </span>
                    </div>
                    {mine.comment && (
                      <p className="mt-2 text-sm whitespace-pre-wrap break-words">
                        {mine.comment}
                      </p>
                    )}
                    {mine.photos.length > 0 && (
                      <div className="mt-2">
                        <ImageLightbox images={mine.photos.map(({ url, altText }) => ({ url, altText }))} itemLabel="review photo" />
                      </div>
                    )}
                    {mine.sellerReply && (
                      <div className="mt-3">
                        <SellerReplyCard
                          reply={mine.sellerReply}
                          repliedAt={mine.sellerReplyAt}
                          sellerName={sellerName}
                          sellerAvatarUrl={sellerAvatarUrl}
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : mayStartReview ? (
            <ReviewComposer
              key={JSON.stringify([listingId, meId])}
              listingId={listingId}
              canReview={canCreate}
              hasReview={false}
            />
          ) : null}

          {/* Sort pills — flex-wrap allows wrapping on narrow viewports without
          stretching individual pills to two lines. whitespace-nowrap keeps
          each label on one line so all pills are the same height. Hidden
          when there are no other reviews to sort. */}
          {others.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {(["top", "new", "rating", "photos"] as const).map((k) => {
                const active = sort === k;
                return (
                  <Link
                    key={k}
                    href={sortHref(k)}
                    className={`whitespace-nowrap rounded-full px-3 py-1 font-medium transition-colors ${
                      active
                        ? "bg-[#2C1F1A] text-white hover:bg-[#3A2A24]"
                        : "bg-[#EFEAE0] text-neutral-800 hover:bg-[#E3DCCB]"
                    }`}
                    scroll={false}
                  >
                    {k === "top"
                      ? "Top"
                      : k === "new"
                        ? "Newest"
                        : k === "rating"
                          ? "Highest rated"
                          : "With photos"}
                  </Link>
                );
              })}
            </div>
          )}

          {/* Others */}
          {others.length === 0 ? (
            mine ? null : (
              <p className="text-sm text-neutral-600">No reviews yet.</p>
            )
          ) : (
            <ul className="space-y-4">
              {others.map((r) => {
                const stars = r.ratingX2 / 2;
                // Only the maker sees the account name and photo. Other shoppers
                // see a first name and last initial.
                const displayName = viewerIsSeller || reviewerUnavailable(r)
                  ? reviewerName(r)
                  : publicReviewerName(r.reviewerName);
                const initials = avatarInitials(displayName, "B");
                const showPhoto = viewerIsSeller && !reviewerUnavailable(r) && !!r.reviewerImageUrl;

                return (
                  <li key={r.id} className="border-b border-stone-200/70 pb-5 last:border-b-0">
                    <div className="flex items-start gap-3">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#EFEAE0]">
                        {showPhoto && r.reviewerImageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={r.reviewerImageUrl}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="text-[10px] font-medium text-neutral-700">
                            {initials}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                          <span className="font-medium text-neutral-800 truncate max-w-[140px]">
                            {displayName}
                          </span>
                          <Stars value={stars} />
                          <span className="text-neutral-700">
                            {stars.toFixed(1)}
                          </span>
                          {r.verified && <VerifiedPurchase />}
                          <span className="ml-auto flex items-center gap-1">
                            <span className="text-xs text-neutral-500">
                              {formatReviewDate(r.createdAt)}
                            </span>
                            {meId &&
                              meId !== r.reviewerId &&
                              !reviewerUnavailable(r) && (
                                <BlockReportButton
                                  key={JSON.stringify([viewerId, r.reviewerId, r.id])}
                                  viewerId={viewerId}
                                  targetUserId={r.reviewerId}
                                  targetName={displayName}
                                  targetType="REVIEW"
                                  targetId={r.id}
                                />
                              )}
                          </span>
                        </div>

                        {r.comment && (
                          <p className="mt-2 text-sm whitespace-pre-wrap break-words">
                            {r.comment}
                          </p>
                        )}

                        {r.photos.length > 0 && (
                          <div className="mt-2">
                            <ImageLightbox
                              itemLabel="review photo"
                              images={r.photos.map(({ url, altText }) => ({ url, altText }))}
                            />
                          </div>
                        )}

                        <div className="mt-3 space-y-2">
                          <div className="flex items-center gap-3">
                            <HelpfulButton
                              // A changing public count must not unlock this viewer's pending vote.
                              key={JSON.stringify(meId)}
                              reviewId={r.id}
                              initialCount={r.helpfulCount}
                              initiallyVoted={votedReviewIds.has(r.id)}
                              canVote={
                                !!meId &&
                                !viewerIsSeller &&
                                !staffPreview &&
                                meId !== r.reviewerId
                              }
                              signedIn={!!meId}
                            />
                            {!r.sellerReply && viewerIsSeller && (
                              <div className="ml-auto">
                                <SellerReplyForm
                                  reviewId={r.id}
                                  canReply={viewerIsSeller}
                                />
                              </div>
                            )}
                          </div>

                          {r.sellerReply && (
                            <SellerReplyCard
                              reply={r.sellerReply}
                              repliedAt={r.sellerReplyAt}
                              sellerName={sellerName}
                              sellerAvatarUrl={sellerAvatarUrl}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {reviewPageCount > 1 && (
            <nav aria-label="Review pages" className="flex items-center justify-between gap-3 pt-2 text-sm">
              {reviewPage > 1 ? (
                <Link href={reviewPageHref(reviewPage - 1)} className="btn btn-secondary btn-sm" scroll={false}>
                  Previous
                </Link>
              ) : (
                <span />
              )}
              <span className="text-neutral-500">
                Page {reviewPage} of {reviewPageCount}
              </span>
              {reviewPage < reviewPageCount ? (
                <Link href={reviewPageHref(reviewPage + 1)} className="btn btn-secondary btn-sm" scroll={false}>
                  Next
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </div>
      </div>
    </section>
  );
}
