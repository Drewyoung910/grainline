import LocalDate from "@/components/LocalDate";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { prisma } from "@/lib/db";
import Link from "next/link";
import type { Metadata } from "next";
import { ResolveReportButton } from "@/components/admin/ResolveReportButton";
import ActionForm from "@/components/ActionForm";
import BlogStatusButton from "@/components/BlogStatusButton";
import { deleteReportedBlogComment } from "./actions";
import { DeleteListingButton } from "@/components/admin/DeleteListingButton";
import { STAFF_REMOVAL_REJECTION_REASON } from "@/lib/listingActionState";
import { publicListingPath, publicSellerPath } from "@/lib/publicPaths";
import { userStaffAdminLabels, userStaffReportLabels } from "@/lib/userStaffAccess";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { sellerProfileStaffReportTargets } from "@/lib/sellerProfileStaffAccess";
import {
  userReportStaffOpenCount,
  userReportStaffOpenPage,
  userReportStaffTopReporters,
  type UserReportStaffCursor,
} from "@/lib/userReportAccess";
import { listingStaffReferenceTargets } from "@/lib/listingStaffAccess";
import { ChevronRight } from "@/components/icons";
import { truncateText } from "@/lib/sanitize";

export const metadata: Metadata = { title: "Reports — Admin" };
const REPORT_PAGE_SIZE = 25;
const REPORT_CURSOR_ID_PATTERN = /^[A-Za-z0-9._:-]{1,191}$/u;

type ReportUserLabel = {
  name: string | null;
  email: string | null;
  deletedAt: Date | null;
};

function reportUserLabel(user: ReportUserLabel | null | undefined) {
  if (!user) return "Unknown";
  if (user.deletedAt) return "Deleted user";
  return user.name ?? user.email ?? "Unknown";
}

function reportUserSearchValue(user: ReportUserLabel | null | undefined) {
  if (!user || user.deletedAt) return "";
  return user.email ?? user.name ?? "";
}

function isSellerProfileReportTarget(targetType: string | null) {
  return targetType === "SELLER_PROFILE" || targetType === "SELLER";
}

function parseReportCursor(searchParams: Record<string, string | string[] | undefined>) {
  const createdAtValue = typeof searchParams.afterCreatedAt === "string"
    ? searchParams.afterCreatedAt
    : null;
  const id = typeof searchParams.afterId === "string" ? searchParams.afterId : null;
  if (!createdAtValue || !id || !REPORT_CURSOR_ID_PATTERN.test(id)) return null;
  const createdAt = new Date(createdAtValue);
  if (!Number.isFinite(createdAt.getTime())) return null;
  return { createdAt, id } satisfies UserReportStaffCursor;
}

export default async function AdminReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const staffClient = getOrderStaffReadClient();

  const cursor = parseReportCursor(await searchParams);
  const [openCount, reportPageRows, topReporters] = await Promise.all([
    userReportStaffOpenCount(staffClient, staff.id),
    // One extra row says whether a next page really exists.
    userReportStaffOpenPage(staffClient, {
      actorUserId: staff.id,
      cursor,
      limit: REPORT_PAGE_SIZE + 1,
    }),
    userReportStaffTopReporters(staffClient, {
      actorUserId: staff.id,
      since: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      limit: 5,
    }),
  ]);
  const hasNextReportPage = reportPageRows.length > REPORT_PAGE_SIZE;
  // The separate count can race a submission or resolution. Only a complete
  // first page gives the exact total. Elsewhere the extra row also counts.
  const openLabel = !cursor && !hasNextReportPage
    ? reportPageRows.length
    : openCount < reportPageRows.length
      ? `at least ${reportPageRows.length}`
      : openCount;
  const reports = reportPageRows.slice(0, REPORT_PAGE_SIZE);
  const reportUsers = await userStaffAdminLabels(staffClient, {
    actorId: staff.id,
    userIds: reports.flatMap((report) => [report.reporterId, report.reportedId]),
  });
  const reportUserById = new Map(reportUsers.map((user) => [user.id, user]));

  // Batch-resolve context URLs for REVIEW and BLOG_COMMENT reports
  const reviewTargetIds = reports
    .filter((r) => r.targetType === "REVIEW" && r.targetId)
    .map((r) => r.targetId!);
  const blogCommentTargetIds = reports
    .filter((r) => r.targetType === "BLOG_COMMENT" && r.targetId)
    .map((r) => r.targetId!);
  const listingTargetIds = reports
    .filter((r) => r.targetType === "LISTING" && r.targetId)
    .map((r) => r.targetId!);
  const sellerTargetIds = reports
    .filter((r) => isSellerProfileReportTarget(r.targetType) && r.targetId)
    .map((r) => r.targetId!);

  const reviewListingMap = new Map<string, { id: string; title: string }>();
  const reviewListingIdMap = new Map<string, string>();
  const blogCommentSlugMap = new Map<string, string>();
  // The reported comment's own text, so staff can judge it even after the
  // author archives the post and its public page stops opening.
  const blogCommentContextMap = new Map<string, { body: string; postPublic: boolean }>();
  const listingPathMap = new Map<string, string>();
  const removableListingIds = new Set<string>();
  const listingReviewedAtMap = new Map<string, string>();
  const sellerPathMap = new Map<string, string>();

  if (reviewTargetIds.length > 0) {
    const reviews = await prisma.review.findMany({
      where: { id: { in: reviewTargetIds } },
      select: { id: true, listingId: true },
    });
    for (const rv of reviews) {
      reviewListingIdMap.set(rv.id, rv.listingId);
    }
  }

  const referencedListingIds = [
    ...listingTargetIds,
    ...reviewListingIdMap.values(),
  ];
  if (referencedListingIds.length > 0) {
    const listings = await listingStaffReferenceTargets(staffClient, {
      actorId: staff.id,
      listingIds: referencedListingIds,
    });
    const listingById = new Map(listings.map((listing) => [listing.id, listing]));
    for (const listing of listings) {
      listingPathMap.set(listing.id, publicListingPath(listing.id, listing.title));
      listingReviewedAtMap.set(listing.id, listing.updatedAt.toISOString());
      if (!listing.rejectionReason?.startsWith(STAFF_REMOVAL_REJECTION_REASON)) removableListingIds.add(listing.id);
    }
    for (const [reviewId, listingId] of reviewListingIdMap) {
      const listing = listingById.get(listingId);
      if (listing) reviewListingMap.set(reviewId, listing);
    }
  }

  if (sellerTargetIds.length > 0) {
    const sellers = await sellerProfileStaffReportTargets(staffClient, {
      actorId: staff.id,
      sellerProfileIds: sellerTargetIds,
    });
    for (const seller of sellers) {
      sellerPathMap.set(seller.id, publicSellerPath(seller.id, seller.displayName));
    }
  }

  if (blogCommentTargetIds.length > 0) {
    const comments = await prisma.blogComment.findMany({
      where: { id: { in: blogCommentTargetIds } },
      select: { id: true, body: true, post: { select: { slug: true, status: true, publishedAt: true } } },
    });
    const now = new Date();
    for (const bc of comments) {
      const postPublic = bc.post.status === "PUBLISHED"
        && bc.post.publishedAt !== null
        && bc.post.publishedAt <= now;
      if (postPublic) blogCommentSlugMap.set(bc.id, bc.post.slug);
      blogCommentContextMap.set(bc.id, { body: truncateText(bc.body, 600), postPublic });
    }
  }

  const reporterUsers = topReporters.length > 0
    ? await userStaffReportLabels(staffClient, {
        actorId: staff.id,
        userIds: topReporters.map((r) => r.reporterId),
      })
    : [];
  const reporterMap = new Map(reporterUsers.map((u) => [u.id, u]));

  return (
    <main className="mx-auto max-w-7xl">
      <h1 className="text-2xl font-semibold font-display mb-2">User Reports ({openLabel} open)</h1>
      <p className="mb-6 text-sm text-neutral-500">Oldest unresolved reports are shown first.</p>

      {/* Top reporters — abuse detection */}
      {topReporters.length > 0 && topReporters[0].count >= 3 && (
        <div className="card-section p-4 mb-6">
          <h2 className="text-sm font-semibold text-neutral-700 mb-2">Top reporters (last 30 days)</h2>
          <div className="flex flex-wrap gap-3">
            {topReporters.map((tr) => {
              const u = reporterMap.get(tr.reporterId);
              return (
                <div key={tr.reporterId} className="text-xs text-neutral-600">
                  <span className="font-medium">{reportUserLabel(u)}</span>
                  {" "}
                  <span className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium ${tr.count >= 10 ? "bg-red-100 text-red-700" : tr.count >= 5 ? "bg-amber-100 text-amber-700" : "bg-neutral-100 text-neutral-600"}`}>
                    {tr.count} reports
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="space-y-3">
        {reports.map((r) => (
          <div key={r.id} className="card-section p-4">
            <div className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-sm">
                  <span className="font-medium">{reportUserLabel(reportUserById.get(r.reporterId))}</span>
                  <span className="text-neutral-500"> reported </span>
                  {staff.role === "ADMIN" ? (
                    <Link
                      href={`/admin/users?q=${encodeURIComponent(reportUserSearchValue(reportUserById.get(r.reportedId)))}`}
                      className="font-medium hover:underline"
                    >
                      {reportUserLabel(reportUserById.get(r.reportedId))}
                    </Link>
                  ) : (
                    <span className="font-medium">{reportUserLabel(reportUserById.get(r.reportedId))}</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs bg-red-50 text-red-700 border border-red-200 rounded-full px-2 py-0.5">
                    {r.reason}
                  </span>
                  <span className="text-xs text-neutral-500">
                    <LocalDate date={r.createdAt} dateOnly />
                  </span>
                </div>
                {r.details && (
                  <p className="text-sm text-neutral-600">{r.details}</p>
                )}
                {r.targetType && r.targetId && (
                  <div className="space-y-1">
                    {/* Listing links use the staff preview so hidden, held or rejected
                        listings still open; targets known to be gone render as text. */}
                    {r.targetType === "LISTING" && (
                      listingPathMap.has(r.targetId) ? (
                        <Link href={`${listingPathMap.get(r.targetId)}?preview=admin`} target="_blank" rel="noopener noreferrer" className="group inline-flex items-center gap-1 text-xs font-medium text-[#2C1F1A] hover:underline">
                          View listing
                          <ChevronRight size={14} className="shrink-0" />
                        </Link>
                      ) : (
                        <span className="text-xs text-neutral-500">Listing no longer exists</span>
                      )
                    )}
                    {r.targetType === "LISTING" && staff.role === "ADMIN" && removableListingIds.has(r.targetId) && (
                      <div>
                        <DeleteListingButton
                          listingId={r.targetId}
                          reviewedAt={listingReviewedAtMap.get(r.targetId)!}
                        />
                      </div>
                    )}
                    {isSellerProfileReportTarget(r.targetType) && (
                      reportUserById.get(r.reportedId)?.deletedAt ? (
                        <span className="text-xs text-neutral-500">Seller account deleted</span>
                      ) : sellerPathMap.has(r.targetId) ? (
                        <Link href={sellerPathMap.get(r.targetId)!} target="_blank" rel="noopener noreferrer" className="group inline-flex items-center gap-1 text-xs font-medium text-[#2C1F1A] hover:underline">
                          View seller
                          <ChevronRight size={14} className="shrink-0" />
                        </Link>
                      ) : (
                        <span className="text-xs text-neutral-500">Seller profile no longer exists</span>
                      )
                    )}
                    {r.targetType === "MESSAGE_THREAD" && (
                      <Link href={`/messages/${r.targetId}`} target="_blank" rel="noopener noreferrer" className="group inline-flex items-center gap-1 text-xs font-medium text-[#2C1F1A] hover:underline">
                        View thread
                        <ChevronRight size={14} className="shrink-0" />
                      </Link>
                    )}
                    {r.targetType === "BLOG_POST" && (
                      <Link href={`/blog/${r.targetId}`} target="_blank" rel="noopener noreferrer" className="group inline-flex items-center gap-1 text-xs font-medium text-[#2C1F1A] hover:underline">
                        View post
                        <ChevronRight size={14} className="shrink-0" />
                      </Link>
                    )}
                    {r.targetType === "REVIEW" && reviewListingMap.has(r.targetId) && (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-medium">
                        <Link href={`/admin/reviews?review=${encodeURIComponent(r.targetId)}`} prefetch={false} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline">
                          View reported review
                          <ChevronRight size={14} className="shrink-0" />
                        </Link>
                        <Link href={`${publicListingPath(reviewListingMap.get(r.targetId)!.id, reviewListingMap.get(r.targetId)!.title)}?preview=admin#reviews`} target="_blank" rel="noopener noreferrer" className="hover:underline">
                          See listing reviews
                        </Link>
                      </div>
                    )}
                    {r.targetType === "BLOG_COMMENT" && blogCommentContextMap.has(r.targetId) && (
                      <div className="w-full space-y-1">
                        <p className="whitespace-pre-wrap break-words rounded-xl bg-[#F7F5F0] px-3 py-2 text-sm text-neutral-800">
                          {blogCommentContextMap.get(r.targetId)!.body}
                        </p>
                        {!blogCommentContextMap.get(r.targetId)!.postPublic && (
                          <p className="text-xs text-neutral-500">The post is no longer public, so it has no link to open.</p>
                        )}
                        <ActionForm action={deleteReportedBlogComment.bind(null, r.targetId)} successToast="Comment deleted">
                          <BlogStatusButton
                            className="btn btn-danger btn-sm mt-1"
                            pendingLabel="Deleting…"
                            confirm="Delete this comment from the story? Replies to it stay. This can't be undone."
                          >
                            Delete comment
                          </BlogStatusButton>
                        </ActionForm>
                      </div>
                    )}
                    {r.targetType === "BLOG_COMMENT" && !blogCommentContextMap.has(r.targetId) && (
                      <span className="text-xs text-neutral-500">This comment has been deleted.</span>
                    )}
                    {r.targetType === "BLOG_COMMENT" && blogCommentSlugMap.has(r.targetId) && (
                      <Link href={`/blog/${blogCommentSlugMap.get(r.targetId)}`} target="_blank" rel="noopener noreferrer" className="group inline-flex items-center gap-1 text-xs font-medium text-[#2C1F1A] hover:underline">
                        View blog post
                        <ChevronRight size={14} className="shrink-0" />
                      </Link>
                    )}
                  </div>
                )}
              </div>
              <ResolveReportButton reportId={r.id} />
            </div>
          </div>
        ))}
        {reports.length === 0 && (
          <div className="card-section p-8 text-sm text-neutral-500">
            {cursor ? "No more open reports past this point." : "No open reports."}
          </div>
        )}
      </div>
      {(cursor || hasNextReportPage) && (
        <nav className="mt-6 flex flex-wrap items-center justify-end gap-2" aria-label="Report pagination">
          {cursor && (
            <Link
              href="/admin/reports"
              className="btn btn-secondary btn-sm"
            >
              ← Back to first
            </Link>
          )}
          {hasNextReportPage && (() => {
            const last = reports.at(-1)!;
            const href = new URLSearchParams({
              afterCreatedAt: last.createdAt.toISOString(),
              afterId: last.id,
            });
            return (
              <Link
                href={`/admin/reports?${href.toString()}`}
                className="group btn btn-secondary btn-sm inline-flex items-center gap-1"
              >
                Next {REPORT_PAGE_SIZE}
                <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </Link>
            );
          })()}
        </nav>
      )}
    </main>
  );
}
