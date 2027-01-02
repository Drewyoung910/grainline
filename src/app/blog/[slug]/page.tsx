// src/app/blog/[slug]/page.tsx
import InitialsAvatar from "@/components/InitialsAvatar";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import { notFound } from "next/navigation";
import Link from "next/link";
import { publicReviewerName } from "@/lib/reviewAuthorPrivacy";
import LocalDate from "@/components/LocalDate";
import { auth } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import type { Prisma } from "@prisma/client";
import { BLOG_TYPE_LABELS, BLOG_TYPE_COLORS } from "@/lib/blog";
import NewsletterSignup from "@/components/NewsletterSignup";
import BlogCommentForm from "@/components/BlogCommentForm";
import BlogReplyToggle from "@/components/BlogReplyToggle";
import BlogCommentTarget from "@/components/BlogCommentTarget";
import BlogCopyLinkButton from "@/components/BlogCopyLinkButton";
import SaveBlogButton from "@/components/SaveBlogButton";
import FollowButton from "@/components/FollowButton";
import CoverLightbox from "@/components/CoverLightbox";
import MediaImage from "@/components/MediaImage";
import { publicBlogAuthorPresentation, publicBlogPostWhere } from "@/lib/blogVisibility";
import { getBlockedIdsFor } from "@/lib/blocks";
import { findOwnerSavedBlogPost } from "@/lib/savedBlogPostOwnerAccess";
import BlockReportButton from "@/components/BlockReportButton";
import { safeJsonLd } from "@/lib/json-ld";
import { renderBlogMarkdown } from "@/lib/blogMarkdown";
import {
  BLOG_NESTED_REPLY_COMMENT_LIMIT,
  BLOG_REPLY_COMMENT_LIMIT,
  TOP_LEVEL_BLOG_COMMENT_LIMIT,
} from "@/lib/blogCommentLimits";
import { sellerPublicRecentlyViewedListings } from "@/lib/sellerProfilePublicAccess";

import { publicBlogAuthorPath, publicListingPath, publicSellerPath } from "@/lib/publicPaths";
import { blogVideoEmbedSource, extractBlogVideoEmbed } from "@/lib/blogVideo";
import { formatCurrencyCents } from "@/lib/money";
import { sellerPublicFollowState } from "@/lib/sellerFollowAccess";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { signInPathForRedirect } from "@/lib/internalReturnUrl";

// Fields a rendered comment needs, for adding a linked reply that fell past
// the per-thread reply cap.
const BLOG_COMMENT_CARD_SELECT = {
  id: true,
  body: true,
  createdAt: true,
  authorId: true,
  authorName: true,
  authorImageUrl: true,
  authorSellerAvatarUrl: true,
} as const;

function pickBlogCommentCard(comment: {
  id: string;
  body: string;
  createdAt: Date;
  authorId: string;
  authorName: string | null;
  authorImageUrl: string | null;
  authorSellerAvatarUrl: string | null;
}) {
  return {
    id: comment.id,
    body: comment.body,
    createdAt: comment.createdAt,
    authorId: comment.authorId,
    authorName: comment.authorName,
    authorImageUrl: comment.authorImageUrl,
    authorSellerAvatarUrl: comment.authorSellerAvatarUrl,
  };
}

function visibleBlogCommentWhere(blockedUserIds: string[]) {
  return {
    approved: true,
    authorAccountActive: true,
    ...(blockedUserIds.length > 0 ? { authorId: { notIn: blockedUserIds } } : {}),
  };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = await prisma.blogPost.findFirst({
    where: publicBlogPostWhere({ slug }),
    select: {
      title: true,
      metaDescription: true,
      excerpt: true,
      coverImageUrl: true,
    },
  });
  if (!post) notFound();

  const description = post.metaDescription ?? post.excerpt ?? "";
  const ogImages = post.coverImageUrl
    ? [{ url: post.coverImageUrl }]
    : [{ url: "https://thegrainline.com/og-image.jpg" }];
  return {
    title: post.title,
    description,
    openGraph: {
      title: post.title,
      description,
      images: ogImages,
    },
    twitter: { card: "summary_large_image", title: post.title, description, images: ogImages.map((i) => i.url) },
    alternates: { canonical: `https://thegrainline.com/blog/${slug}` },
  };
}

export default async function BlogPostPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ comments?: string; comment?: string }>;
}) {
  const { slug } = await params;
  const query = await searchParams;
  // Comments load a hundred at a time; "Show more comments" asks for more
  // pages so newer comments never fall out of reach.
  let commentPages = parseBoundedPositiveIntParam(query?.comments, 1, 20);
  // ?comment=<id> (added by BlogCommentTarget when a #comment link points at a
  // comment that isn't loaded) loads far enough to show that comment.
  const targetCommentId =
    typeof query?.comment === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(query.comment) ? query.comment : null;
  const { userId } = await auth();
  let meId: string | null = null;
  let blockedUserIdSet = new Set<string>();
  let blockedSellerIds: string[] = [];

  if (userId) {
    const me = await userIdByClerkId(prisma, userId);
    meId = me?.id ?? null;
    if (meId) {
      const { blockedUserIds, blockedSellerIds: blockedSellerIdList } = await getBlockedIdsFor(meId);
      blockedUserIdSet = blockedUserIds;
      blockedSellerIds = blockedSellerIdList;
    }
  }

  const blockedUserIds = [...blockedUserIdSet];
  const commentVisibilityWhere = visibleBlogCommentWhere(blockedUserIds);
  const linkedComment = targetCommentId
    ? await prisma.blogComment.findFirst({
        where: { ...commentVisibilityWhere, id: targetCommentId, post: { slug } },
        select: {
          ...BLOG_COMMENT_CARD_SELECT,
          parentId: true,
          parent: {
            select: {
              ...BLOG_COMMENT_CARD_SELECT,
              parentId: true,
              parent: { select: { ...BLOG_COMMENT_CARD_SELECT, parentId: true } },
            },
          },
        },
      })
    : null;
  // A linked reply is shown only when every comment above it is visible to
  // this viewer too: its parents' text and authors come along with it, so a
  // hidden parent (unapproved, a closed account, blocked) must not slip back
  // in through the link.
  const linkedAncestorIds = linkedComment
    ? [linkedComment.parent?.id, linkedComment.parent?.parent?.id].filter((id): id is string => Boolean(id))
    : [];
  const ancestorsVisible = linkedAncestorIds.length === 0
    || (await prisma.blogComment.count({ where: { ...commentVisibilityWhere, id: { in: linkedAncestorIds } } }))
      === linkedAncestorIds.length;
  const targetComment = ancestorsVisible ? linkedComment : null;
  // Top-level comment the target sits under (itself when it is top level).
  const targetRoot = targetComment
    ? targetComment.parent?.parent ?? targetComment.parent ?? targetComment
    : null;
  if (targetRoot) {
    const earlierTopLevel = await prisma.blogComment.count({
      where: {
        ...commentVisibilityWhere,
        parentId: null,
        post: { slug },
        OR: [
          { createdAt: { lt: targetRoot.createdAt } },
          { createdAt: targetRoot.createdAt, id: { lt: targetRoot.id } },
        ],
      },
    });
    commentPages = Math.max(commentPages, Math.min(20, Math.floor(earlierTopLevel / TOP_LEVEL_BLOG_COMMENT_LIMIT) + 1));
  }

  const viewerBlogPostWhere = (extra: Prisma.BlogPostWhereInput = {}) => {
    const blockFilters: Prisma.BlogPostWhereInput[] = [];
    if (blockedUserIds.length > 0) blockFilters.push({ authorId: { notIn: blockedUserIds } });
    if (blockedSellerIds.length > 0) {
      blockFilters.push({ OR: [{ sellerProfileId: null }, { sellerProfileId: { notIn: blockedSellerIds } }] });
    }
    return publicBlogPostWhere(blockFilters.length > 0 ? { AND: [extra, ...blockFilters] } : extra);
  };

  const post = await prisma.blogPost.findFirst({
    where: viewerBlogPostWhere({ slug }),
    include: {
      comments: {
        where: { ...commentVisibilityWhere, parentId: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        // One extra row says whether "Show more comments" has anything to show.
        take: TOP_LEVEL_BLOG_COMMENT_LIMIT * commentPages + 1,
        select: {
          id: true,
          body: true,
          createdAt: true,
          authorId: true,
          authorName: true,
          authorImageUrl: true,
          authorSellerAvatarUrl: true,
          replies: {
            where: commentVisibilityWhere,
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: BLOG_REPLY_COMMENT_LIMIT,
            select: {
              id: true,
              body: true,
              createdAt: true,
              authorId: true,
              authorName: true,
              authorImageUrl: true,
              authorSellerAvatarUrl: true,
              replies: {
                where: commentVisibilityWhere,
                orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                take: BLOG_NESTED_REPLY_COMMENT_LIMIT,
                select: {
                  id: true,
                  body: true,
                  createdAt: true,
                  authorId: true,
                  authorName: true,
                  authorImageUrl: true,
                  authorSellerAvatarUrl: true,
                },
              },
            },
          },
        },
      },
    },
  });
  if (!post) return notFound();
  const commentShownLimit = TOP_LEVEL_BLOG_COMMENT_LIMIT * commentPages;
  const hasMoreComments = post.comments.length > commentShownLimit;
  const visibleComments = post.comments.slice(0, commentShownLimit);
  // Replies are capped per comment; a linked reply past the cap is added to
  // its thread so the link still lands on it.
  if (targetComment && targetComment.parentId) {
    const root = visibleComments.find((c) => c.id === targetRoot?.id);
    if (root) {
      if (!targetComment.parent?.parentId) {
        if (!root.replies.some((r) => r.id === targetComment.id)) {
          root.replies.push({ ...pickBlogCommentCard(targetComment), replies: [] });
        }
      } else if (targetComment.parent) {
        const parentId = targetComment.parent.id;
        let middle = root.replies.find((r) => r.id === parentId);
        if (!middle) {
          const added: (typeof root.replies)[number] = { ...pickBlogCommentCard(targetComment.parent), replies: [] };
          root.replies.push(added);
          middle = added;
        }
        if (!middle.replies.some((r) => r.id === targetComment.id)) {
          middle.replies.push(pickBlogCommentCard(targetComment));
        }
      }
    }
  }

  // Shorten names here, before any of them reach the browser.
  const shortName = <T extends { authorName: string | null }>(comment: T) => ({
    ...comment,
    authorName: publicReviewerName(comment.authorName, "User"),
  });
  const shownComments = visibleComments.map((comment) => ({
    ...shortName(comment),
    replies: comment.replies.map((reply) => ({ ...shortName(reply), replies: reply.replies.map(shortName) })),
  }));
  // A full reply group may hide more comments even on the final page.
  const commentsMayBeCapped = hasMoreComments || shownComments.some(comment =>
    comment.replies.length >= BLOG_REPLY_COMMENT_LIMIT ||
    comment.replies.some(reply => reply.replies.length >= BLOG_NESTED_REPLY_COMMENT_LIMIT)
  );
  const commentCount = shownComments.reduce((count, comment) =>
    count + 1 + comment.replies.reduce((total, reply) => total + 1 + reply.replies.length, 0), 0);

  let isSaved = false;
  if (meId) {
    if (post.authorId && blockedUserIdSet.has(post.authorId)) return notFound();
    const savedRow = await findOwnerSavedBlogPost(meId, post.id);
    isSaved = !!savedRow;
  }

  // Maker posts end with a follow-the-author CTA instead of the generic
  // newsletter — following is the mechanism that actually delivers this
  // maker's future stories (feed + optional email).
  const isMakerPost = post.authorType === "MAKER" && !!post.sellerProfileId;
  const viewerIsAuthor = !!meId && post.authorId === meId;
  let authorFollowerCount = 0;
  let isFollowingAuthor = false;
  if (isMakerPost && post.sellerProfileId && !viewerIsAuthor) {
    const followState = await sellerPublicFollowState(
      post.sellerProfileId,
      meId ?? undefined,
    );
    authorFollowerCount = followState?.followerCount ?? 0;
    isFollowingAuthor = followState?.following ?? false;
  }

  const htmlBody = renderBlogMarkdown(post.body);

  // Featured listings
  let featuredListings: Array<{
    id: string; title: string; priceCents: number; currency: string;
    photos: Array<{ url: string }>; seller: { displayName: string };
  }> = [];
  if (post.featuredListingIds.length > 0) {
    const [publicCards, makerListingRows] = await Promise.all([
      sellerPublicRecentlyViewedListings(meId, post.featuredListingIds),
      post.sellerProfileId
        ? prisma.listing.findMany({
            where: {
              id: { in: post.featuredListingIds },
              sellerId: post.sellerProfileId,
            },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);
    // Maker posts keep the existing same-shop defense even if a stale or
    // forged BlogPost id list reaches this read. Staff posts may deliberately
    // feature public listings from several shops.
    const makerListingIds = makerListingRows
      ? new Set(makerListingRows.map(({ id }) => id))
      : null;
    featuredListings = publicCards
      .filter(({ id }) => !makerListingIds || makerListingIds.has(id))
      .map((listing) => ({
        id: listing.id,
        title: listing.title,
        priceCents: listing.priceCents,
        currency: listing.currency,
        photos: listing.photoUrl ? [{ url: listing.photoUrl }] : [],
        seller: { displayName: listing.sellerDisplayName },
      }));
  }

  // Related posts
  const related = await prisma.blogPost.findMany({
    where: viewerBlogPostWhere({
      id: { not: post.id },
      OR: [
        { type: post.type },
        ...(post.tags.length > 0 ? [{ tags: { hasSome: post.tags } }] : []),
      ],
    }),
    orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
    take: 3,
    select: {
      slug: true, title: true, coverImageUrl: true, type: true,
      readingTimeMinutes: true, publishedAt: true,
      authorName: true,
      authorImageUrl: true,
      authorSellerName: true,
      authorSellerAvatarUrl: true,
    },
  });

  const video = post.videoUrl ? extractBlogVideoEmbed(post.videoUrl) : null;
  const { name: authorName, imageUrl: authorAvatar } =
    publicBlogAuthorPresentation(post, "Former author");
  const authorPageHref = post.authorType === "MAKER" && post.sellerProfileId
    ? publicBlogAuthorPath(post.sellerProfileId, authorName)
    : null;
  const postUrl = `https://thegrainline.com/blog/${slug}`;

  const articleLd = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: post.title,
    description: post.excerpt ?? post.metaDescription ?? "",
    ...(post.coverImageUrl ? { image: post.coverImageUrl } : {}),
    datePublished: post.publishedAt?.toISOString(),
    dateModified: post.updatedAt.toISOString(),
    author: { "@type": "Person", name: authorName },
    publisher: {
      "@type": "Organization",
      name: "Grainline",
      url: "https://thegrainline.com",
      logo: { "@type": "ImageObject", url: "https://thegrainline.com/logo-espresso.svg" },
    },
  };

  return (
    <main className="max-w-3xl mx-auto px-4 sm:px-6 pb-16 pt-8">
      {/* JSON-LD: Article */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(articleLd) }}
      />
      {/* Breadcrumb */}
      <div className="mb-6 text-sm text-neutral-500">
        <Link href="/blog" className="hover:underline">Blog</Link>
        <span className="mx-2">›</span>
        <span className="text-neutral-800">{post.title}</span>
      </div>

      {/* Type badge + meta */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${BLOG_TYPE_COLORS[post.type]}`}>
          {BLOG_TYPE_LABELS[post.type]}
        </span>
        {post.readingTimeMinutes && (
          <span className="text-xs text-neutral-500">{post.readingTimeMinutes} min read</span>
        )}
        {post.publishedAt && (
          <span className="text-xs text-neutral-500">
            <LocalDate date={post.publishedAt} dateOnly />
          </span>
        )}
      </div>

      {/* Title */}
      <div className="flex items-start gap-3 mb-6">
        <h1 className="font-display text-3xl sm:text-4xl font-semibold text-neutral-900 leading-tight flex-1">{post.title}</h1>
        <SaveBlogButton slug={slug} initialSaved={isSaved} />
      </div>

      {/* Author card */}
      <div className="flex items-center gap-3 mb-8 pb-6 border-b border-neutral-100">
        {authorAvatar ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={authorAvatar} alt={authorName} className="h-10 w-10 rounded-full object-cover" />
        ) : (
          <InitialsAvatar name={authorName} className="h-10 w-10 text-sm" />
        )}
        <div>
          <div className="font-medium text-sm">
            {authorPageHref ? (
              <Link href={authorPageHref} className="hover:underline">
                {authorName}
              </Link>
            ) : (
              authorName
            )}
          </div>
          <div className="text-xs text-neutral-500">
            {post.authorType === "MAKER" ? "Maker" : "Grainline Staff"}
            {post.authorType === "MAKER" && post.sellerProfileId && (
              <>
                <span className="mx-1">/</span>
                <Link href={publicSellerPath(post.sellerProfileId, authorName)} className="hover:underline">
                  Visit shop
                </Link>
              </>
            )}
          </div>
        </div>
      </div>

      {post.materialDisclosure && (
        <div className="mb-8 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <div className="font-medium">Disclosure</div>
          <p className="mt-1 whitespace-pre-wrap">{post.materialDisclosure}</p>
        </div>
      )}

      {/* Cover image */}
      {post.coverImageUrl && (
        <div className="mb-8 rounded-2xl overflow-hidden">
          <CoverLightbox
            src={post.coverImageUrl}
            alt={post.title}
            className="w-full h-64 sm:h-96 object-cover"
          />
        </div>
      )}

      {/* Video embed */}
      {video && (
        <div className="mb-8 rounded-2xl overflow-hidden aspect-video bg-black">
          {video.type === "youtube" ? (
            <iframe
              src={blogVideoEmbedSource(video)}
              className="w-full h-full"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              title={`Video: ${post.title}`}
            />
          ) : (
            <iframe
              src={blogVideoEmbedSource(video)}
              className="w-full h-full"
              allow="autoplay; fullscreen; picture-in-picture"
              allowFullScreen
              title={`Video: ${post.title}`}
            />
          )}
        </div>
      )}

      {/* Body (markdown) */}
      <article
        className="prose prose-neutral max-w-none mb-10 prose-headings:font-medium prose-h2:font-display prose-h3:font-display prose-a:text-[#2C1F1A] prose-a:underline-offset-4 prose-img:rounded-xl"
        dangerouslySetInnerHTML={{ __html: htmlBody }}
      />

      {/* Social share */}
      <div className="flex flex-wrap items-center gap-3 py-6 border-t border-b border-neutral-100 mb-8">
        <span className="text-sm font-medium text-neutral-700">Share:</span>
        <a
          href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(post.title)}&url=${encodeURIComponent(postUrl)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full bg-[#EFEAE0] px-3 py-1.5 text-xs font-medium text-neutral-800 hover:bg-[#E3DCCB] transition-colors"
        >
          𝕏 / Twitter
        </a>
        <a
          href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(postUrl)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full bg-[#EFEAE0] px-3 py-1.5 text-xs font-medium text-neutral-800 hover:bg-[#E3DCCB] transition-colors"
        >
          Facebook
        </a>
        <BlogCopyLinkButton url={postUrl} />
      </div>

      {/* Featured listings */}
      {featuredListings.length > 0 && (
        <section className="mb-10">
          <h2 className="font-display text-2xl font-semibold mb-4">Featured in this post</h2>
          <ul className="grid grid-cols-2 sm:grid-cols-3 gap-4">
            {featuredListings.map((l) => (
              <li key={l.id}>
                <Link href={publicListingPath(l.id, l.title)} className="block">
                  <div className="aspect-[4/5] overflow-hidden rounded-xl bg-neutral-100">
                    {l.photos[0]?.url ? (
                      <MediaImage
                        src={l.photos[0].url}
                        alt={l.title}
                        className="w-full h-full object-cover"
                        fallbackClassName="w-full h-full bg-gradient-to-br from-amber-50 to-stone-100"
                      />
                    ) : (
                      <div className="w-full h-full bg-neutral-200" />
                    )}
                  </div>
                  <div className="pt-2">
                    <div className="font-medium text-sm line-clamp-1">{l.title}</div>
                    <div className="text-xs text-neutral-500">
                      {formatCurrencyCents(l.priceCents, l.currency)}
                    </div>
                    <div className="text-xs text-neutral-500">{l.seller.displayName}</div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Follow the maker (maker posts) / newsletter (staff posts) */}
      {isMakerPost && post.sellerProfileId ? (
        !viewerIsAuthor && (
          <div className="mb-10 card-section p-6 flex flex-col sm:flex-row items-center gap-4 text-center sm:text-left">
            {authorAvatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={authorAvatar}
                alt={authorName}
                className="h-14 w-14 shrink-0 rounded-full object-cover ring-1 ring-neutral-200"
              />
            ) : (
              <InitialsAvatar name={authorName} className="h-14 w-14 text-base" />
            )}
            <div className="flex-1 min-w-0">
              <div className="font-display text-lg font-semibold text-neutral-900">
                More from the {authorName} workshop
              </div>
              <p className="text-sm text-neutral-600 mt-0.5">
                Follow {authorName} to get new stories and pieces in your feed.
              </p>
            </div>
            <FollowButton
              key={`${userId}:${post.sellerProfileId}`}
              viewerId={userId}
              sellerProfileId={post.sellerProfileId}
              initialFollowing={isFollowingAuthor}
              initialCount={authorFollowerCount}
            />
          </div>
        )
      ) : (
        <div className="mb-10">
          <NewsletterSignup />
        </div>
      )}

      {/* Comments */}
      <section id="comments" className="mb-10 scroll-mt-24">
        <BlogCommentTarget />
        <h2 className="font-display text-2xl font-semibold mb-1">
          {commentCount === 0
            ? "No comments yet"
            : `${commentCount} comment${commentCount === 1 ? "" : "s"}${commentsMayBeCapped ? " shown" : ""}`}
        </h2>
        <p className="text-xs text-neutral-500 mb-5">Comments are moderated before appearing.</p>

        {shownComments.length > 0 && (
          <ul className="space-y-4 mb-6">
            {shownComments.map((c) => {
              const cAvatarUrl = c.authorSellerAvatarUrl ?? c.authorImageUrl;
              return (
              <li key={c.id} id={`comment-${c.id}`} data-scroll-anchor className="flex flex-col gap-0">
                <div className="flex gap-3">
                  {cAvatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={cAvatarUrl} alt={c.authorName ?? ""} className="h-8 w-8 rounded-full object-cover shrink-0 mt-0.5" />
                  ) : (
                    <InitialsAvatar name={c.authorName} className="mt-0.5 h-8 w-8 text-xs" />
                  )}
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{c.authorName ?? "User"}</span>
                      <span className="text-xs text-neutral-500">
                        <LocalDate date={c.createdAt} dateOnly />
                      </span>
                      {meId && meId !== c.authorId && (
                        <span className="ml-auto">
                          <BlockReportButton
                            key={JSON.stringify([userId, c.authorId, c.id])}
                            viewerId={userId}
                            targetUserId={c.authorId}
                            targetName={c.authorName ?? "this user"}
                            targetType="BLOG_COMMENT"
                            targetId={c.id}
                          />
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-neutral-700 mt-0.5 whitespace-pre-wrap">{c.body}</p>
                  </div>
                </div>
                <BlogReplyToggle
                  slug={slug}
                  parentId={c.id}
                  replies={c.replies}
                  isSignedIn={!!meId}
                  meId={meId}
                  viewerId={userId}
                />
              </li>
              );
            })}
          </ul>
        )}
        {hasMoreComments && commentPages < 20 && (
          <Link
            href={`/blog/${encodeURIComponent(slug)}?comments=${commentPages + 1}#comments`}
            scroll={false}
            className="btn btn-secondary btn-sm mb-6"
          >
            Show more comments
          </Link>
        )}

        {meId ? (
          <BlogCommentForm slug={slug} />
        ) : (
          <p className="text-sm text-neutral-600">
            <Link
              href={signInPathForRedirect(
                `/blog/${encodeURIComponent(slug)}${commentPages > 1 ? `?comments=${commentPages}` : ""}#leave-comment`,
              )}
              rel="nofollow"
              className="underline"
            >Sign in</Link> to leave a comment.
          </p>
        )}
      </section>

      {/* Related posts */}
      {related.length > 0 && (
        <section>
          <h2 className="font-display text-2xl font-semibold mb-4">More from the Workshop</h2>
          <ul className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {related.map((r) => {
              const { name: rName, imageUrl: rAvatar } =
                publicBlogAuthorPresentation(r, "Former author");
              return (
                <li key={r.slug}>
                  <Link href={`/blog/${r.slug}`} className="block">
                    <div className="aspect-[4/3] overflow-hidden rounded-xl bg-neutral-100">
                      {r.coverImageUrl ? (
                        <MediaImage
                          src={r.coverImageUrl}
                          alt={r.title}
                          className="w-full h-full object-cover"
                          fallbackClassName="w-full h-full bg-gradient-to-br from-amber-50 to-stone-100"
                        />
                      ) : (
                        <div className="w-full h-full bg-gradient-to-br from-amber-50 to-stone-100" />
                      )}
                    </div>
                    <div className="pt-2 space-y-1">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${BLOG_TYPE_COLORS[r.type]}`}>
                        {BLOG_TYPE_LABELS[r.type]}
                      </span>
                      <div className="font-medium text-sm line-clamp-2 mt-1">{r.title}</div>
                      <div className="flex items-center gap-1.5">
                        {rAvatar ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={rAvatar} alt={rName} className="h-4 w-4 rounded-full object-cover" />
                        ) : (
                          <InitialsAvatar name={rName} className="h-4 w-4 text-[8px]" />
                        )}
                        <span className="text-xs text-neutral-500">{rName}</span>
                      </div>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </main>
  );
}
