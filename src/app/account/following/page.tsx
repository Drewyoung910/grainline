// src/app/account/following/page.tsx
import InitialsAvatar from "@/components/InitialsAvatar";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import Link from "next/link";
import type { Metadata } from "next";
import FollowButton from "@/components/FollowButton";
import { publicListingPath, publicSellerPath } from "@/lib/publicPaths";
import { formatCurrencyCents } from "@/lib/money";
import { formatCityState } from "@/lib/locationDisplay";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import {
  sellerOwnerFollowingCount,
  sellerOwnerFollowingPage,
} from "@/lib/sellerFollowAccess";
import FollowingManagementSection, {
  FollowingManagementItem,
} from "@/app/account/following/FollowingManagementSection";
import { ChevronRight } from "@/components/icons";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = {
  title: "Makers You Follow",
  robots: { index: false, follow: false },
};

const PAGE_SIZE = 20;
const MAX_PAGE = 1000;

export default async function FollowingPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/account/following");

  const me = await userIdByClerkId(prisma, userId);
  if (!me) redirect("/sign-in");

  const { page: pageParam } = await searchParams;
  const requestedPage = parseBoundedPositiveIntParam(pageParam, 1, MAX_PAGE);
  const totalFollows = await sellerOwnerFollowingCount(me.id);
  const totalPages = Math.min(MAX_PAGE, Math.max(1, Math.ceil(totalFollows / PAGE_SIZE)));
  const page = Math.min(requestedPage, totalPages);

  const follows = await sellerOwnerFollowingPage(
    me.id,
    PAGE_SIZE,
    (page - 1) * PAGE_SIZE,
  );

  return (
    <main className="max-w-4xl mx-auto px-4 py-8">
      <WorkspacePageHeader
        title="Following"
        description="Makers whose new pieces and stories show up in your feed."
        actions={
          <Link
            href="/account/feed"
            className="group btn btn-sm btn-secondary inline-flex items-center gap-1"
          >
            View feed
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        }
      />

      <FollowingManagementSection
        key={userId}
        initialTotal={totalFollows}
        sellerProfileIds={follows.map(({ sellerProfile }) => sellerProfile.id)}
        emptyState={(
          <div className="card-section p-10 text-center space-y-4">
            <p className="text-neutral-500">No followed makers to show right now.</p>
            <Link href="/map" className="btn btn-sm btn-primary">
              Find Makers to Follow
            </Link>
          </div>
        )}
        pagination={totalPages > 1 ? (
          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            {page > 1 && (
              <Link
                href={`/account/following?page=${page - 1}`}
                className="btn btn-sm btn-secondary"
              >
                Previous
              </Link>
            )}
            <span className="text-sm text-neutral-600">
              Page {page} of {totalPages}
            </span>
            {page < totalPages && (
              <Link
                href={`/account/following?page=${page + 1}`}
                className="btn btn-sm btn-secondary"
              >
                Next
              </Link>
            )}
            {totalFollows > MAX_PAGE * PAGE_SIZE && (
              <p className="basis-full text-center text-sm text-neutral-600">
                Showing your {(MAX_PAGE * PAGE_SIZE).toLocaleString("en-US")} most recent follows.
              </p>
            )}
          </div>
        ) : null}
      >
        {follows.map(({ sellerProfile: s, createdAt }) => {
          const avatar = s.avatarImageUrl ?? s.ownerImageUrl ?? null;
          const location = formatCityState(s.city, s.state);
          return (
            <FollowingManagementItem key={s.id} sellerProfileId={s.id}>
              <li className="card-section flex flex-col gap-4 p-4 sm:flex-row sm:items-start">
                <div className="flex min-w-0 flex-1 gap-3">
                  <Link href={publicSellerPath(s.id, s.displayName)} className="flex-none">
                    {avatar ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={avatar} alt={s.displayName ?? ""} className="h-14 w-14 rounded-full object-cover" />
                    ) : (
                      <InitialsAvatar name={s.displayName} className="h-14 w-14 text-lg" />
                    )}
                  </Link>
                  <div className="min-w-0 flex-1">
                    <Link href={publicSellerPath(s.id, s.displayName)} className="font-semibold text-neutral-900 hover:underline">
                      {s.displayName ?? "Maker"}
                    </Link>
                    {s.tagline && <p className="text-sm text-neutral-500 line-clamp-2">{s.tagline}</p>}
                    {s.vacationMode && (
                      <div className="mt-1">
                        <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                          On vacation
                          {s.vacationReturnDate
                            ? ` until ${s.vacationReturnDate.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
                            : ""}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center gap-2 mt-0.5 text-xs text-neutral-500 flex-wrap">
                      {location && <span>{location}</span>}
                      {location && <span>·</span>}
                      {/* The follower count lives on the FollowButton, which keeps it live. */}
                      <span>{s.listingCount} listing{s.listingCount !== 1 ? "s" : ""}</span>
                      <span>·</span>
                      <span>Since {new Date(createdAt).toLocaleDateString("en-US", { month: "short", year: "numeric" })}</span>
                    </div>
                    {/* Latest listing */}
                    {s.latestListing && s.vacationMode ? (
                      // A shop on vacation hides its listings; a link here
                      // would only lead to a missing page.
                      <p className="text-xs text-neutral-500 mt-2">Listings return when the shop reopens.</p>
                    ) : s.latestListing ? (
                      <Link href={publicListingPath(s.latestListing.id, s.latestListing.title)} className="flex max-w-full items-center gap-2 mt-2 group w-fit">
                        {s.latestListing.photoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={s.latestListing.photoUrl} alt={s.latestListing.title} className="h-10 w-10 object-cover border border-neutral-200 rounded-md shrink-0" />
                        ) : (
                          <div className="h-10 w-10 bg-neutral-100 border border-neutral-200 rounded-md shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-neutral-800 truncate group-hover:underline">{s.latestListing.title}</p>
                          <p className="text-xs text-neutral-500">
                            {formatCurrencyCents(s.latestListing.priceCents, s.latestListing.currency)}
                          </p>
                        </div>
                      </Link>
                    ) : (
                      <p className="text-xs text-neutral-500 mt-2">No active listings</p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 justify-end sm:pt-1">
                  <FollowButton
                    key={`${userId}:${s.id}`}
                    viewerId={userId}
                    sellerProfileId={s.id}
                    initialFollowing={true}
                    initialCount={s.followerCount}
                    size="sm"
                  />
                </div>
              </li>
            </FollowingManagementItem>
          );
        })}
      </FollowingManagementSection>
    </main>
  );
}
