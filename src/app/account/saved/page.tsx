// src/app/account/saved/page.tsx
import InitialsAvatar from "@/components/InitialsAvatar";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { accountAccessPageRedirectPath, ensureUserByClerkId } from "@/lib/ensureUser";
import Link from "next/link";
import type { Metadata } from "next";
import ClickTracker from "@/components/ClickTracker";
import { unavailableCardIds } from "@/lib/unavailableCardIds";
import ListingCard from "@/components/ListingCard";
import SaveBlogButton from "@/components/SaveBlogButton";
import { BLOG_TYPE_LABELS, BLOG_TYPE_COLORS } from "@/lib/blog";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import {
  countVisibleOwnerSavedBlogPosts,
  ownerSavedBlogPostPageRows,
} from "@/lib/savedBlogPostOwnerAccess";
import {
  sellerOwnerSavedListingCount,
  sellerOwnerSavedListingPage,
} from "@/lib/sellerSavedListingAccess";
import { truncateText } from "@/lib/sanitize";
import SavedManagementSection, {
  SavedManagementItem,
} from "@/app/account/saved/SavedManagementSection";
import { ChevronRight } from "@/components/icons";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = {
  title: "Saved",
  robots: { index: false, follow: false },
};

const PAGE_SIZE = 24;
const MAX_PAGE = 1000;

export default async function SavedPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; page?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/account/saved");

  let me: Awaited<ReturnType<typeof ensureUserByClerkId>>;
  try {
    me = await ensureUserByClerkId(userId);
  } catch (error) {
    const accountRedirect = accountAccessPageRedirectPath(error);
    if (accountRedirect) redirect(accountRedirect);
    throw error;
  }

  const sp = await searchParams;
  const tab = sp.tab === "posts" ? "posts" : "listings";
  const page = parseBoundedPositiveIntParam(sp.page, 1, MAX_PAGE);

  const [listingTotal, postTotal] = await Promise.all([
    sellerOwnerSavedListingCount(me.id),
    countVisibleOwnerSavedBlogPosts(me.id),
  ]);

  function tabHref(t: string) {
    return `/account/saved?tab=${t}`;
  }

  if (tab === "listings") {
    const totalPages = Math.ceil(listingTotal / PAGE_SIZE);
    const listingPage = Math.min(page, Math.max(1, totalPages));
    const favorites = await sellerOwnerSavedListingPage(
      me.id,
      PAGE_SIZE,
      (listingPage - 1) * PAGE_SIZE,
    );
    const unavailable = await unavailableCardIds(me.id, favorites.map(({ listing }) => listing));

    return (
      <main className="max-w-7xl mx-auto px-4 py-8">
        <WorkspacePageHeader title="Saved" description="Pieces and stories you've kept for later." />
        <SavedManagementSection
          tab={tab}
          listingTotal={listingTotal}
          postTotal={postTotal}
          itemKeys={favorites.flatMap(({ listing }) => (
            listing ? [`listing:${listing.id}`] : []
          ))}
          emptyMessage={
            <>
              <p className="font-medium text-neutral-900">No saved pieces to show right now</p>
              <p className="mt-2 text-sm">Pieces marked sold and listings from shops on vacation are hidden.</p>
              <Link href="/browse" className="btn btn-secondary btn-sm mt-4">Browse pieces</Link>
            </>
          }
          listClassName="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4"
          pagination={<Pagination page={listingPage} totalPages={totalPages} baseHref={tabHref("listings")} />}
        >
          {favorites.map(({ listing: l }) => {
            if (!l) return null;
            return (
              <SavedManagementItem key={l.id} itemKey={`listing:${l.id}`}>
                <ClickTracker listingId={l.id}>
                  <ListingCard
                    listing={{
                      id: l.id,
                      title: l.title,
                      priceCents: l.priceCents,
                      currency: l.currency,
                      status: l.status,
                      listingType: l.listingType,
                      stockQuantity: unavailable.has(l.id) ? 0 : l.stockQuantity,
                      photoUrl: l.photos[0]?.url ?? null,
                      photoAltText: l.photos[0]?.altText ?? null,
                      seller: {
                        id: l.seller.id,
                        displayName: l.seller.displayName ?? null,
                        avatarImageUrl: l.seller.avatarImageUrl ?? l.seller.ownerImageUrl ?? null,
                        guildLevel: l.seller.guildLevel ?? null,
                        city: l.seller.city ?? null,
                        state: l.seller.state ?? null,
                        acceptingNewOrders: l.seller.acceptingNewOrders ?? null,
                      },
                      rating: null,
                    }}
                    initialSaved={true}
                    favoriteViewerId={userId}
                    variant="grid"
                  />
                </ClickTracker>
              </SavedManagementItem>
            );
          })}
        </SavedManagementSection>
      </main>
    );
  }

  // Posts tab
  const totalPages = Math.ceil(postTotal / PAGE_SIZE);
  const postPage = Math.min(page, Math.max(1, totalPages));
  const savedPosts = await ownerSavedBlogPostPageRows(me.id, {
    skip: (postPage - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });

  return (
    <main className="max-w-7xl mx-auto px-4 py-8">
      <WorkspacePageHeader title="Saved" description="Pieces and stories you've kept for later." />
      <SavedManagementSection
        tab={tab}
        listingTotal={listingTotal}
        postTotal={postTotal}
        itemKeys={savedPosts.flatMap(({ blogPost }) => (
          blogPost ? [`post:${blogPost.slug}`] : []
        ))}
        emptyMessage={
          <>
            <p className="font-medium text-neutral-900">No saved posts to show right now</p>
            <p className="mt-2 text-sm">Bookmark posts to read later. Unpublished posts won’t appear here.</p>
            <Link href="/blog" className="btn btn-secondary btn-sm mt-4">Explore the blog</Link>
          </>
        }
        listClassName="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6"
        pagination={<Pagination page={postPage} totalPages={totalPages} baseHref={tabHref("posts")} />}
      >
        {savedPosts.map(({ blogPost: p }) => {
          if (!p) return null;
          const avatar = p.sellerProfile?.avatarImageUrl
            ?? p.authorSellerAvatarUrl
            ?? p.authorImageUrl;
          const name = p.sellerProfile?.displayName
            ?? p.authorSellerName
            ?? p.authorName
            ?? "Former author";
          return (
            <SavedManagementItem key={p.id} itemKey={`post:${p.slug}`}>
              <li className="relative card-listing">
                <div className="absolute top-2 right-2 z-10">
                  <SaveBlogButton slug={p.slug} initialSaved={true} />
                </div>
                <Link href={`/blog/${p.slug}`} className="block">
                  <div className="aspect-[4/3] bg-neutral-100 overflow-hidden">
                    {p.coverImageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.coverImageUrl} alt={p.title} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full bg-gradient-to-br from-amber-50 to-stone-100" />
                    )}
                  </div>
                  <div className="p-4 space-y-2">
                    <div className="flex items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${BLOG_TYPE_COLORS[p.type]}`}>
                        {BLOG_TYPE_LABELS[p.type]}
                      </span>
                      {p.readingTimeMinutes && (
                        <span className="text-xs text-neutral-500">{p.readingTimeMinutes} min</span>
                      )}
                    </div>
                    <h3 className="font-semibold text-neutral-900 line-clamp-2">{p.title}</h3>
                    {p.excerpt && <p className="text-sm text-neutral-500 line-clamp-2">{truncateText(p.excerpt, 100)}</p>}
                    <div className="flex items-center gap-1.5 pt-1">
                      {avatar ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={avatar} alt={name} className="h-5 w-5 rounded-full object-cover" />
                      ) : (
                        <InitialsAvatar name={name} className="h-5 w-5 text-[9px]" />
                      )}
                      <span className="text-xs text-neutral-500">{name}</span>
                      {p.publishedAt && (
                        <span className="text-xs text-neutral-500 ml-auto">
                          {new Date(p.publishedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                        </span>
                      )}
                    </div>
                  </div>
                </Link>
              </li>
            </SavedManagementItem>
          );
        })}
      </SavedManagementSection>
    </main>
  );
}

function Pagination({
  page,
  totalPages,
  baseHref,
}: {
  page: number;
  totalPages: number;
  baseHref: string;
}) {
  if (totalPages <= 1) return null;
  const lastPage = Math.min(MAX_PAGE, totalPages);
  return (
    <div className="flex flex-wrap justify-center gap-2 mt-8">
      {page > 1 && (
        <Link href={`${baseHref}&page=${page - 1}`} className="btn btn-secondary btn-sm">
          ← Previous
        </Link>
      )}
      <span className="rounded-md border border-neutral-200 px-4 py-2 text-sm bg-neutral-50 text-neutral-500">
        Page {page} of {lastPage}
      </span>
      {page < lastPage && (
        <Link href={`${baseHref}&page=${page + 1}`} className="group btn btn-secondary btn-sm inline-flex items-center gap-1">
          Next
          <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </Link>
      )}
      {totalPages > MAX_PAGE && (
        <p className="basis-full text-center text-sm text-neutral-600">
          Showing the {(MAX_PAGE * PAGE_SIZE).toLocaleString("en-US")} most recent saves in this tab.
        </p>
      )}
    </div>
  );
}
