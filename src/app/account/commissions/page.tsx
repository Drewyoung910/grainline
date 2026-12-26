// src/app/account/commissions/page.tsx
import InitialsAvatar from "@/components/InitialsAvatar";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { truncateTextWithEllipsis } from "@/lib/sanitize";
import type { Metadata } from "next";
import { CATEGORY_LABELS } from "@/lib/categories";
import {
  ownerCommissionInterestSummaries,
  type OwnerCommissionInterestSummary,
} from "@/lib/commissionInterestResidualAccess";
import { formatCommissionBudgetRange } from "@/lib/commissionBudget";
import type { CommissionStatus } from "@prisma/client";
import { ownerCommissionRequestPage } from "@/lib/commissionRequestAccess";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = { title: "My Commission Requests", robots: { index: false, follow: false } };

const STATUS_LABELS: Record<CommissionStatus, string> = {
  OPEN: "Open",
  IN_PROGRESS: "In Progress",
  FULFILLED: "Fulfilled",
  CLOSED: "Closed",
  EXPIRED: "Expired",
};

const STATUS_COLORS: Record<CommissionStatus, string> = {
  OPEN: "bg-green-50 text-green-700 border-green-200",
  IN_PROGRESS: "bg-blue-50 text-blue-700 border-blue-200",
  FULFILLED: "bg-amber-50 text-amber-700 border-amber-200",
  CLOSED: "bg-neutral-50 text-neutral-600 border-neutral-200",
  EXPIRED: "bg-neutral-50 text-neutral-500 border-neutral-200",
};

// Keep each visible page within the 30-ID interest summary limit.
const PAGE_SIZE = 25;
const HISTORY_LIMIT = 100;

export default async function MyCommissionsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/account/commissions");

  const me = await userIdByClerkId(prisma, userId);
  if (!me) redirect("/sign-in");

  const { page: rawPage } = await searchParams;
  const requested = typeof rawPage === "string" && /^[1-9]\d?$/u.test(rawPage) ? Number(rawPage) : 1;
  const page = Math.min(requested, HISTORY_LIMIT / PAGE_SIZE);
  const end = page * PAGE_SIZE;
  // The owner reader returns a newest-first prefix, ordered by date and ID.
  const rows = await ownerCommissionRequestPage(me.id, end + 1);
  const start = end - PAGE_SIZE;
  if (page > 1 && rows.length <= start) {
    redirect(`/account/commissions?page=${Math.max(1, Math.ceil(rows.length / PAGE_SIZE))}`);
  }
  const requestRows = rows.slice(start, end);
  const hasNext = rows.length > end && end < HISTORY_LIMIT;
  const now = new Date();
  const interestSummaries: ReadonlyMap<string, OwnerCommissionInterestSummary> = requestRows.length > 0
    ? await ownerCommissionInterestSummaries(me.id, requestRows.map(({ id }) => id), 3)
    : new Map<string, OwnerCommissionInterestSummary>();
  const requests = requestRows.map((request) => {
    const summary = interestSummaries.get(request.id);
    if (!summary) {
      throw new Error("Commission-interest summary is missing for an owned request");
    }
    return { ...request, ...summary };
  });

  return (
    <main className="mx-auto max-w-3xl px-4 pb-16 pt-8 sm:px-6">
      <WorkspacePageHeader
        title="Commission requests"
        description="Custom pieces you've asked for and the makers who are interested."
        actions={
          <Link href="/commission/new" className="btn btn-sm btn-primary">
            Post a request
          </Link>
        }
      />

      {requests.length === 0 ? (
        <div className="card-section p-12 text-center">
          <p className="text-neutral-500 mb-4">You haven&apos;t posted any commission requests yet.</p>
          <Link
            href="/commission/new"
            className="btn btn-sm btn-primary"
          >
            Post your first request
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          {requests.map((r) => {
            // An open request past its expiry date is closed to makers (the
            // detail page says so) even before the nightly job marks it.
            const shownStatus: CommissionStatus = r.status === "OPEN" && r.expiresAt && new Date(r.expiresAt) <= now
              ? "EXPIRED"
              : r.status;
            return (
            <article key={r.id} className="card-section p-4 transition-shadow hover:shadow-md">
              <div className="mb-2 flex items-start justify-between gap-3">
                <Link href={`/commission/${r.id}`} className="min-w-0 flex-1 text-base font-semibold text-neutral-900 hover:underline">
                  {r.title}
                </Link>
                <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATUS_COLORS[shownStatus]}`}>
                  {STATUS_LABELS[shownStatus]}
                </span>
              </div>

              <p className="text-sm text-neutral-500 line-clamp-2 mb-3">
                {truncateTextWithEllipsis(r.description, 150)}
              </p>

              <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                {r.category && <span>{CATEGORY_LABELS[r.category]}</span>}
                {formatCommissionBudgetRange(r.budgetMinCents, r.budgetMaxCents) && (
                  <span>{formatCommissionBudgetRange(r.budgetMinCents, r.budgetMaxCents)}</span>
                )}
                <span>
                  {new Date(r.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                </span>
                <Link
                  href={`/commission/${r.id}`}
                  className="btn btn-secondary btn-sm ml-auto"
                >
                  View details
                </Link>
              </div>

              {/* Interested seller avatars */}
              {r.interests.length > 0 && (
                <div className="mt-3 flex items-center gap-2 border-t border-neutral-100 pt-3">
                  <div className="flex -space-x-1.5">
                    {r.interests.map((interest) => {
                      const sp = interest.sellerProfile;
                      const avatar = sp?.avatarImageUrl ?? sp?.ownerImageUrl;
                      return avatar ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          key={interest.id}
                          src={avatar}
                          alt={sp?.displayName ?? ""}
                          className="h-6 w-6 rounded-full object-cover ring-1 ring-neutral-200 shadow-sm"
                        />
                      ) : (
                        <span key={interest.id} className="rounded-full ring-1 ring-[#F7F5F0]"><InitialsAvatar name={sp?.displayName} className="h-6 w-6 text-[10px]" /></span>
                      );
                    })}
                  </div>
                  <span className="text-xs text-neutral-500">
                    {r.interestedCount} maker{r.interestedCount !== 1 ? "s" : ""} interested
                  </span>
                </div>
              )}
            </article>
            );
          })}
        </div>
      )}
      {(page > 1 || hasNext) && (
        <nav aria-label="Request pages" className="mt-6 flex items-center justify-center gap-3">
          {page > 1 && <Link prefetch={false} className="btn btn-sm btn-secondary" href={`/account/commissions?page=${page - 1}`}>Newer</Link>}
          <span className="text-sm">Page {page}</span>
          {hasNext && <Link prefetch={false} className="btn btn-sm btn-secondary" href={`/account/commissions?page=${page + 1}`}>Older</Link>}
        </nav>
      )}
      {rows.length > HISTORY_LIMIT && (
        <p className="mt-6 text-center text-sm text-neutral-500">
          History includes your {HISTORY_LIMIT} most recent requests.
        </p>
      )}
    </main>
  );
}
