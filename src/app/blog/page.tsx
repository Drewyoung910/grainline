// src/app/blog/page.tsx
import InitialsAvatar from "@/components/InitialsAvatar";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import Link from "next/link";
import LocalDate from "@/components/LocalDate";
import SegmentedControl from "@/components/SegmentedControl";
import type { Metadata } from "next";
import { BLOG_TYPE_LABELS, BLOG_TYPE_COLORS } from "@/lib/blog";
import { BlogPostType, Prisma } from "@prisma/client";
import NewsletterSignup from "@/components/NewsletterSignup";
import { auth } from "@clerk/nextjs/server";
import SaveBlogButton from "@/components/SaveBlogButton";
import { getBlockedIdsFor } from "@/lib/blocks";
import BlogSearchBar from "@/components/BlogSearchBar";
import MediaImage from "@/components/MediaImage";
import { publicBlogAuthorPresentation, publicBlogPostWhere } from "@/lib/blogVisibility";
import { safeJsonLd } from "@/lib/json-ld";
import { truncateTextWithEllipsis } from "@/lib/sanitize";
import {
  firstSearchParams,
  normalizeSearchQueryParameter,
  parseBoundedPositiveIntParam,
} from "@/lib/queryParams";
import { getPopularBlogTagRows } from "@/lib/popularBlogTags";
import { ownerSavedBlogPostIdRows } from "@/lib/savedBlogPostOwnerAccess";
import { Suspense } from "react";
import { BlogIndexSkeleton } from "@/components/RouteSkeletons";
import { humanizeSearchTag } from "@/lib/searchSuggestionResults";
import { ChevronRight } from "@/components/icons";
import { collectionPath, editorialCollections } from "@/lib/editorialCollections";
import { staticPublicPageMetadata } from "@/lib/siteMetadata";

const BLOG_TITLE = "Stories from the Workshop";
const BLOG_DESCRIPTION = "Spotlights, gift guides, build stories, and woodworking education from the Grainline community.";
const BLOG_URL = "https://thegrainline.com/blog";
const BLOG_FEED_URL = "https://thegrainline.com/api/blog?format=rss";
const BLOG_ALTERNATES = { canonical: BLOG_URL, types: { "application/rss+xml": BLOG_FEED_URL } };
const BLOG_SEARCH_QUERY_MAX_CHARS = 200;
const BLOG_TAG_MAX_CHARS = 50;
const BLOG_TAG_FILTER_MAX_COUNT = 10;
const BLOG_AUTHOR_FILTER_MAX_CHARS = 50;

export const metadata: Metadata = staticPublicPageMetadata({
  title: BLOG_TITLE,
  description: BLOG_DESCRIPTION,
  alternates: BLOG_ALTERNATES,
});

const TYPE_TABS: Array<{ label: string; value: string }> = [
  { label: "All", value: "" },
  { label: "Gift Guides", value: "GIFT_GUIDE" },
  { label: "Spotlights", value: "MAKER_SPOTLIGHT" },
  { label: "Behind the Build", value: "BEHIND_THE_BUILD" },
  { label: "Education", value: "WOOD_EDUCATION" },
];

type BlogIndexPageProps = {
  searchParams: Promise<{ type?: string; page?: string; bq?: string; tags?: string; sort?: string; author?: string }>;
};

export default function BlogIndexPage(props: BlogIndexPageProps) {
  return (
    <Suspense fallback={<BlogIndexSkeleton />}>
      <BlogIndexPageContent {...props} />
    </Suspense>
  );
}

async function BlogIndexPageContent({
  searchParams,
}: BlogIndexPageProps) {
  const sp = firstSearchParams(await searchParams);
  const q = normalizeSearchQueryParameter(sp.bq, BLOG_SEARCH_QUERY_MAX_CHARS);
  // Unknown values would match no tab and be carried into every later link,
  // so they're dropped here, before querying, rendering or building links.
  const typeFilter = sp.type && (Object.values(BlogPostType) as string[]).includes(sp.type) ? sp.type : "";
  const tagsFilter = sp.tags
    ? sp.tags
        .split(",")
        .map((tag) => normalizeSearchQueryParameter(tag, BLOG_TAG_MAX_CHARS))
        .filter(Boolean)
        .slice(0, BLOG_TAG_FILTER_MAX_COUNT)
    : [];
  const authorFilter = normalizeSearchQueryParameter(sp.author, BLOG_AUTHOR_FILTER_MAX_CHARS);
  const sort = sp.sort === "newest" || sp.sort === "alpha" || (sp.sort === "relevant" && q)
    ? sp.sort
    : (q ? "relevant" : "newest");
  const page = parseBoundedPositiveIntParam(sp.page, 1, 1000);
  const pageSize = 12;

  const typeValid = typeFilter && (Object.values(BlogPostType) as string[]).includes(typeFilter);

  // Auth + block filter (resolved before queries so authorId notIn applies to both query paths)
  const { userId } = await auth();
  let meDbId: string | null = null;
  if (userId) {
    const meRow = await userIdByClerkId(prisma, userId);
    meDbId = meRow?.id ?? null;
  }
  const { blockedUserIds, blockedSellerIds } = await getBlockedIdsFor(meDbId);
  const blockedUserIdList = [...blockedUserIds];

  // Base where clause (type + tag + author filters apply always)
  const blockFilters: Prisma.BlogPostWhereInput[] = [
    ...(blockedUserIdList.length > 0 ? [{ authorId: { notIn: blockedUserIdList } }] : []),
    ...(blockedSellerIds.length > 0
      ? [{ OR: [{ sellerProfileId: null }, { sellerProfileId: { notIn: blockedSellerIds } }] }]
      : []),
  ];
  const baseFilters: Prisma.BlogPostWhereInput = {
    AND: [
      ...(typeValid ? [{ type: typeFilter as BlogPostType }] : []),
      ...(tagsFilter.length > 0 ? [{ tags: { hasSome: tagsFilter } }] : []),
      ...(authorFilter ? [{ sellerProfileId: authorFilter }] : []),
      ...blockFilters,
    ],
  };

  type PostSelect = {
    id: string;
    slug: string;
    title: string;
    excerpt: string | null;
    coverImageUrl: string | null;
    type: BlogPostType;
    tags: string[];
    readingTimeMinutes: number | null;
    publishedAt: Date | null;
    authorType: string;
    authorName: string | null;
    authorImageUrl: string | null;
    authorSellerName: string | null;
    authorSellerAvatarUrl: string | null;
  };

  const POST_SELECT = {
    id: true, slug: true, title: true, excerpt: true, coverImageUrl: true, type: true,
    tags: true, readingTimeMinutes: true, publishedAt: true, authorType: true,
    authorName: true, authorImageUrl: true, authorSellerName: true, authorSellerAvatarUrl: true,
  } as const;

  let allPosts: PostSelect[] = [];
  let total = 0;

  if (q && sort === "relevant") {
    // GIN full-text ranked search
    type RankedRow = { id: string };
    const typeSql = typeValid ? Prisma.sql`AND "BlogPost".type = ${typeFilter}::"BlogPostType"` : Prisma.empty;
    const tagsSql = tagsFilter.length > 0
      ? Prisma.sql`AND "BlogPost".tags && ARRAY[${Prisma.join(tagsFilter)}]::text[]`
      : Prisma.empty;
    const authorSql = authorFilter ? Prisma.sql`AND "BlogPost"."sellerProfileId" = ${authorFilter}` : Prisma.empty;
    const blockedAuthorSql = blockedUserIdList.length > 0
      ? Prisma.sql`AND "BlogPost"."authorId" != ALL(${blockedUserIdList})`
      : Prisma.empty;
    const blockedSellerSql = blockedSellerIds.length > 0
      ? Prisma.sql`AND ("BlogPost"."sellerProfileId" IS NULL OR "BlogPost"."sellerProfileId" != ALL(${blockedSellerIds}))`
      : Prisma.empty;
    const rankedRows = await prisma.$queryRaw<RankedRow[]>`
      SELECT "BlogPost".id FROM "BlogPost"
      WHERE "BlogPost".status = 'PUBLISHED'
        AND "BlogPost"."publishedAt" IS NOT NULL
        AND "BlogPost"."publishedAt" <= NOW()
        AND "BlogPost"."authorAccountActive" = true
        AND CASE
          WHEN "BlogPost"."sellerProfileId" IS NULL THEN true
          ELSE EXISTS (
            SELECT 1
              FROM public.grainline_seller_public_blog_author("BlogPost"."sellerProfileId")
          )
        END
        ${typeSql}
        ${tagsSql}
        ${authorSql}
        ${blockedAuthorSql}
        ${blockedSellerSql}
        AND to_tsvector('english',
          coalesce("BlogPost".title, '') || ' ' || coalesce("BlogPost".excerpt, '') || ' ' || coalesce("BlogPost".body, '')
        ) @@ plainto_tsquery('english', ${q})
      ORDER BY ts_rank(
        to_tsvector('english',
          coalesce("BlogPost".title, '') || ' ' || coalesce("BlogPost".excerpt, '') || ' ' || coalesce("BlogPost".body, '')
        ),
        plainto_tsquery('english', ${q})
      ) DESC,
      "BlogPost"."publishedAt" DESC,
      "BlogPost".id DESC
      LIMIT 500
    `;
    const rankedIds = rankedRows.map((r) => r.id);

    if (rankedIds.length > 0) {
      const fetched = await prisma.blogPost.findMany({
        where: publicBlogPostWhere({ id: { in: rankedIds }, ...baseFilters }),
        select: POST_SELECT,
      });
      const byId = new Map(fetched.map((p) => [p.id, p as PostSelect]));
      const ordered = rankedIds.map((id) => byId.get(id)).filter((p): p is PostSelect => !!p);
      total = ordered.length;
      const relevantTotalPages = Math.max(1, Math.ceil(total / pageSize));
      const relevantPage = Math.min(Math.max(page, 1), relevantTotalPages);
      const relevantSkip = (relevantPage - 1) * pageSize;
      allPosts = ordered.slice(relevantSkip, relevantSkip + pageSize);
    }
  } else {
    // Standard sort
    const where: Prisma.BlogPostWhereInput = publicBlogPostWhere({
      ...baseFilters,
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: "insensitive" } },
              { excerpt: { contains: q, mode: "insensitive" } },
              // "Most relevant" searches post bodies too; Newest and A–Z
              // must match the same stories, only in a different order.
              { body: { contains: q, mode: "insensitive" } },
              { tags: { hasSome: [q.toLowerCase()] } },
            ],
          }
        : {}),
    });
    const orderBy: Prisma.BlogPostOrderByWithRelationInput[] =
      sort === "alpha" ? [{ title: "asc" }, { publishedAt: "desc" }, { id: "desc" }] : [{ publishedAt: "desc" }, { id: "desc" }];
    total = await prisma.blogPost.count({ where });
    const standardTotalPages = Math.max(1, Math.ceil(total / pageSize));
    const standardPage = Math.min(Math.max(page, 1), standardTotalPages);
    allPosts = await prisma.blogPost.findMany({
      where,
      orderBy,
      skip: (standardPage - 1) * pageSize,
      take: pageSize,
      select: POST_SELECT,
    }) as PostSelect[];
  }

  const totalPages = Math.ceil(total / pageSize);
  const clampedPage = Math.min(Math.max(page, 1), Math.max(1, totalPages));
  const featured = !q && clampedPage === 1 && tagsFilter.length === 0 ? allPosts[0] ?? null : null;
  const rest = featured ? allPosts.slice(1) : allPosts;

  // Tag cloud — only when no active search
  let tagCloud: Array<{ tag: string; count: number }> = [];
  if (!q && tagsFilter.length === 0) {
    tagCloud = await getPopularBlogTagRows(20);
  }

  // Saved set for logged-in users
  let savedSet = new Set<string>();
  if (meDbId && allPosts.length > 0) {
    const saved = await ownerSavedBlogPostIdRows(meDbId, allPosts.map((p) => p.id));
    savedSet = new Set(saved.map((s) => s.blogPostId));
  }

  function buildHref(overrides: Record<string, string>) {
    const p = new URLSearchParams();
    if (typeFilter) p.set("type", typeFilter);
    if (q) p.set("bq", q);
    if (tagsFilter.length) p.set("tags", tagsFilter.join(","));
    if (authorFilter) p.set("author", authorFilter);
    // With keywords Newest is an explicit choice. Omitting it reverts to relevance.
    if (q || sort !== "newest") p.set("sort", sort);
    if (page > 1) p.set("page", String(page));
    for (const [k, v] of Object.entries(overrides)) {
      if (v) p.set(k, v); else p.delete(k);
    }
    const qs = p.toString();
    return `/blog${qs ? `?${qs}` : ""}`;
  }

  // Tag cloud size tiers
  const maxTagCount = tagCloud.length > 0 ? Math.max(...tagCloud.map((t) => t.count)) : 1;
  function tagSizeClass(count: number) {
    const ratio = count / maxTagCount;
    if (ratio > 0.66) return "text-sm font-medium text-neutral-800";
    if (ratio > 0.33) return "text-xs text-neutral-700";
    return "text-xs text-neutral-500";
  }

  const isSearching = q || tagsFilter.length > 0 || authorFilter;
  const showDiscoveryControls = Boolean(isSearching || typeFilter || total > 0);
  const blogLd = {
    "@context": "https://schema.org",
    "@type": "Blog",
    name: BLOG_TITLE,
    description: BLOG_DESCRIPTION,
    url: BLOG_URL,
    blogPost: allPosts.slice(0, 12).map((post) => ({
      "@type": "BlogPosting",
      headline: post.title,
      url: `${BLOG_URL}/${post.slug}`,
      image: post.coverImageUrl ?? undefined,
      datePublished: post.publishedAt?.toISOString(),
      author: {
        "@type": "Person",
        name: publicBlogAuthorPresentation(post, "Grainline").name,
      },
    })),
  };

  return (
    <main className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 pb-16">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(blogLd) }} />
      {/* Hero */}
      <section className="py-12 sm:py-16 text-center mb-8">
        <h1 className="text-4xl sm:text-5xl font-bold font-display text-neutral-900 mb-3">
          Stories from the Workshop
        </h1>
        <p className="text-lg text-neutral-600 max-w-xl mx-auto mb-6">
          Spotlights, gift guides, build stories, and practical education from the Grainline community.
        </p>
        {/* Search bar */}
        {showDiscoveryControls && (
          <div className="max-w-xl mx-auto">
            <BlogSearchBar initialQ={q} />
          </div>
        )}
      </section>

      {!isSearching && !typeFilter && clampedPage === 1 && editorialCollections.length > 0 && (
        <nav aria-label="Hand-picked collections" className="mb-8 flex flex-wrap items-center justify-center gap-3">
          <span className="text-sm font-semibold text-stone-700">Hand-picked collections</span>
          {editorialCollections.map(({ slug, title }) => (
            <Link
              key={slug}
              href={collectionPath(slug)}
              className="inline-flex min-h-11 max-w-full items-center rounded-full bg-[#EFEAE0] px-4 py-2 text-sm font-medium text-neutral-800 wrap-anywhere hover:bg-[#E3DCCB]"
            >
              {title}
              <ChevronRight size={14} className="ml-1 shrink-0" />
            </Link>
          ))}
        </nav>
      )}

      {/* Filter tabs + sort */}
      {showDiscoveryControls && <div className="flex flex-wrap items-center gap-2 mb-6">
        {TYPE_TABS.map((tab) => {
          const active = typeFilter === tab.value;
          return (
            <Link
              key={tab.value}
              href={buildHref({ type: tab.value, page: "" })}
              className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                active
                  ? "bg-[#2C1F1A] text-white"
                  : "bg-[#EFEAE0] text-neutral-800 hover:bg-[#E3DCCB]"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}

        {/* Sort dropdown — only show when searching */}
        {q && (
          <div className="ml-auto flex items-center gap-2">
            <span className="text-sm text-neutral-500">Sort:</span>
            <SegmentedControl
              label="Sort stories"
              size="sm"
              value={sort}
              options={(["relevant", "newest", "alpha"] as const).map((s) => ({
                value: s,
                label: s === "relevant" ? "Most relevant" : s === "newest" ? "Newest" : "A–Z",
                href: buildHref({ sort: s, page: "" }),
              }))}
            />
          </div>
        )}
      </div>}

      {authorFilter && (
        <Link href={buildHref({ author: "", page: "" })} className="mb-4 inline-flex min-h-10 items-center rounded-full bg-neutral-100 px-3 py-1 text-sm hover:bg-neutral-200">
          Remove maker filter ×
        </Link>
      )}

      {/* Active tag filter chips */}
      {tagsFilter.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-5">
          {tagsFilter.map((tag) => (
            <span key={tag} className="inline-flex items-center gap-1 bg-amber-100 text-amber-800 text-xs px-3 py-1 rounded-full">
              {humanizeSearchTag(tag)}
              <Link
                href={buildHref({ tags: tagsFilter.filter((t) => t !== tag).join(","), page: "" })}
                className="ml-0.5 hover:text-neutral-950"
                aria-label={`Remove tag ${tag}`}
              >
                ×
              </Link>
            </span>
          ))}
          <Link href={buildHref({ tags: "", page: "" })} className="text-xs text-neutral-500 hover:underline self-center">
            Clear all
          </Link>
        </div>
      )}

      {/* Search results header */}
      {isSearching && (
        <div className="mb-5 text-sm text-neutral-500">
          {q && (
            <span>
              {total} result{total !== 1 ? "s" : ""} for{" "}
              <span className="font-medium text-neutral-800">&ldquo;{q}&rdquo;</span>
              {typeValid && (
                <span> in <span className="font-medium text-neutral-800">{BLOG_TYPE_LABELS[typeFilter as BlogPostType]}</span></span>
              )}
            </span>
          )}
          {!q && tagsFilter.length > 0 && (
            <span>{total} post{total !== 1 ? "s" : ""} tagged {tagsFilter.map((t) => humanizeSearchTag(t)).join(", ")}</span>
          )}
        </div>
      )}

      {allPosts.length === 0 ? (
        <div className="py-12 text-center">
          <p className="text-neutral-500 mb-4">
            {q
              ? `No posts found for "${q}"`
              : isSearching
                ? "No posts match these filters."
                : typeFilter
                  ? "No posts of this type yet."
                  : "The first workshop stories are coming soon."}
          </p>
          {q && tagCloud.length > 0 && (
            <>
              <p className="text-sm text-neutral-500 mb-4">Try browsing by topic.</p>
              <div className="flex flex-wrap justify-center gap-2">
                {tagCloud.slice(0, 10).map((t) => (
                  <Link
                    key={t.tag}
                    href={buildHref({ tags: t.tag, bq: "", page: "" })}
                    className="rounded-full bg-[#EFEAE0] px-3 py-1 text-xs text-neutral-700 hover:bg-[#E3DCCB]"
                  >
                    {humanizeSearchTag(t.tag)}
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          {/* Featured post (only on first page, no search, no tag filter) */}
          {featured && (
            <div className={`mb-10 md:flex md:items-center md:gap-8 ${featured.coverImageUrl ? "" : "card-section p-6 sm:p-8"}`}>
              {/* Without a cover, the story stands on its own instead of
                  beside an empty coloured box. */}
              {featured.coverImageUrl ? (
              <div className="photo-save-surface group/photo relative aspect-[16/9] overflow-hidden rounded-xl bg-neutral-100 md:w-1/2">
                <Link href={`/blog/${featured.slug}`} aria-label={featured.title} className="block h-full w-full">
                  <MediaImage
                    src={featured.coverImageUrl}
                    alt={featured.title}
                    className="w-full h-full object-cover transition-transform duration-[600ms] ease-[cubic-bezier(0.2,0.7,0.2,1)] motion-safe:group-hover/photo:scale-[1.035]"
                    fallbackClassName="w-full h-full bg-gradient-to-br from-amber-100 to-stone-200"
                  />
                </Link>
                <div className="absolute right-0 top-0 z-10">
                  <SaveBlogButton slug={featured.slug} initialSaved={savedSet.has(featured.id)} />
                </div>
              </div>
              ) : null}
              <Link href={`/blog/${featured.slug}`} className={`group flex flex-col justify-center space-y-3 ${featured.coverImageUrl ? "pt-4 md:w-1/2 md:pt-0" : "w-full"}`}>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-amber-100 text-amber-800 px-2.5 py-0.5 text-xs font-semibold">
                      Featured
                    </span>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${BLOG_TYPE_COLORS[featured.type]}`}>
                      {BLOG_TYPE_LABELS[featured.type]}
                    </span>
                    {featured.readingTimeMinutes && (
                      <span className="text-xs text-neutral-500">{featured.readingTimeMinutes} min read</span>
                    )}
                  </div>
                  <h2 className="font-display text-2xl font-semibold text-neutral-900 group-hover:underline underline-offset-2 sm:text-3xl">
                    {featured.title}
                  </h2>
                  {featured.excerpt && (
                    <p className="text-neutral-600 text-sm line-clamp-3">{featured.excerpt}</p>
                  )}
                  <div className="flex items-center gap-2 pt-1">
                    {(() => {
                      const { imageUrl: avatar, name } = publicBlogAuthorPresentation(featured, "Staff");
                      return (
                        <>
                          {avatar ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={avatar} alt={name} className="h-6 w-6 rounded-full object-cover" />
                          ) : (
                            <InitialsAvatar name={name} className="h-6 w-6 text-[10px]" />
                          )}
                          <span className="text-xs text-neutral-500">{name}</span>
                        </>
                      );
                    })()}
                    {featured.publishedAt && (
                      <span className="text-xs text-neutral-500 ml-auto">
                        <LocalDate date={featured.publishedAt} dateOnly />
                      </span>
                    )}
                  </div>
              </Link>
            </div>
          )}

          {/* Post grid */}
          {rest.length > 0 && (
            <ul className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6 mb-10">
              {rest.map((post) => {
                const { imageUrl: avatar, name } = publicBlogAuthorPresentation(post, "Staff");
                const excerpt = post.excerpt ? truncateTextWithEllipsis(post.excerpt, 120) : null;
                return (
                  <li key={post.id}>
                    <div className="photo-save-surface group/photo relative overflow-hidden rounded-xl bg-neutral-100">
                      <Link href={`/blog/${post.slug}`} aria-label={post.title} className="block aspect-[4/3]">
                        <MediaImage
                          src={post.coverImageUrl}
                          alt={post.title}
                          className="h-full w-full object-cover transition-transform duration-[600ms] ease-[cubic-bezier(0.2,0.7,0.2,1)] motion-safe:group-hover/photo:scale-[1.035]"
                          fallbackClassName="flex h-full w-full items-center justify-center bg-[#EFEAE0] p-4 text-center"
                          fallbackContent={<span className="font-display text-lg text-[#2C1F1A]/70">{BLOG_TYPE_LABELS[post.type]}</span>}
                        />
                      </Link>
                      <div className="absolute right-0 top-0 z-10">
                        <SaveBlogButton slug={post.slug} initialSaved={savedSet.has(post.id)} />
                      </div>
                    </div>
                    <Link href={`/blog/${post.slug}`} className="block">
                      <div className="pt-3 space-y-2">
                        <div className="flex items-center gap-2">
                          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${BLOG_TYPE_COLORS[post.type]}`}>
                            {BLOG_TYPE_LABELS[post.type]}
                          </span>
                          {post.readingTimeMinutes && (
                            <span className="text-xs text-neutral-500">{post.readingTimeMinutes} min</span>
                          )}
                        </div>
                        <h2 className="font-semibold text-neutral-900 line-clamp-2">{post.title}</h2>
                        {excerpt && <p className="text-sm text-neutral-500 line-clamp-2">{excerpt}</p>}
                        <div className="flex items-center gap-1.5 pt-1">
                          {avatar ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={avatar} alt={name} className="h-5 w-5 rounded-full object-cover" />
                          ) : (
                            <InitialsAvatar name={name} className="h-5 w-5 text-[9px]" />
                          )}
                          <span className="text-xs text-neutral-500">{name}</span>
                          {post.publishedAt && (
                            <span className="text-xs text-neutral-500 ml-auto">
                              <LocalDate date={post.publishedAt} dateOnly />
                            </span>
                          )}
                        </div>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex justify-center gap-2 mb-12">
              {clampedPage > 1 && (
                <Link
                  href={buildHref({ page: String(clampedPage - 1) })}
                  className="rounded-md border border-neutral-200 px-4 py-2 text-sm hover:bg-neutral-50"
                >
                  ← Previous
                </Link>
              )}
              <span className="rounded-md border border-neutral-200 px-4 py-2 text-sm bg-neutral-50 text-neutral-500">
                Page {clampedPage} of {totalPages}
              </span>
              {clampedPage < totalPages && (
                <Link
                  href={buildHref({ page: String(clampedPage + 1) })}
                  className="group inline-flex items-center gap-1 rounded-md border border-neutral-200 px-4 py-2 text-sm hover:bg-neutral-50"
                >
                  Next
                  <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                </Link>
              )}
            </div>
          )}
        </>
      )}

      {/* Browse by Topic tag cloud — only shown when not searching */}
      {!isSearching && tagCloud.length > 0 && (
        <section className="mb-12 pt-8 border-t border-neutral-100">
          <h2 className="text-lg font-semibold text-neutral-800 mb-4">Browse by Topic</h2>
          <div className="flex flex-wrap gap-2">
            {tagCloud.map((t) => (
              <Link
                key={t.tag}
                href={buildHref({ tags: t.tag, page: "" })}
                className={`rounded-full bg-[#EFEAE0] px-3 py-1 text-neutral-700 hover:bg-[#E3DCCB] transition-colors ${tagSizeClass(t.count)}`}
              >
                {humanizeSearchTag(t.tag)}
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Newsletter */}
      <NewsletterSignup />
      <p className="mt-4 text-center text-sm">
        <a href={BLOG_FEED_URL} type="application/rss+xml" className="inline-flex min-h-11 items-center underline underline-offset-4">
          RSS feed for all stories
        </a>
      </p>
    </main>
  );
}
