// src/app/api/blog/route.ts
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { BlogPostType, Prisma } from "@prisma/client";
import { publicBlogAuthorPresentation, publicBlogPostWhere } from "@/lib/blogVisibility";
import { getBlockedIdsFor } from "@/lib/blocks";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { getIP, rateLimitResponse, safeRateLimit, searchRatelimit } from "@/lib/ratelimit";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { normalizeSearchQueryParameter } from "@/lib/searchQueryState";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const { success, reset } = await safeRateLimit(searchRatelimit, getIP(req));
  if (!success) return rateLimitResponse(reset, "Too many blog requests.");

  // A single latest-stories feed. Keep the same visibility and block filters as JSON.
  const rss = req.nextUrl.searchParams.get("format") === "rss";
  const searchParams = rss ? new URLSearchParams() : req.nextUrl.searchParams;
  const type = searchParams.get("type");
  const tag = normalizeSearchQueryParameter(searchParams.get("tag"), 64);
  const page = parseBoundedPositiveIntParam(searchParams.get("page"), 1, 1000);
  const pageSize = 12;
  const orderBy: Prisma.BlogPostOrderByWithRelationInput[] = [{ publishedAt: "desc" }, { id: "desc" }];
  const { userId } = await auth();
  let meDbId: string | null = null;
  if (userId) {
    try {
      const me = await ensureUserByClerkId(userId);
      meDbId = me.id;
    } catch (err) {
      const accountResponse = accountAccessErrorResponse(err);
      if (accountResponse) return accountResponse;
      throw err;
    }
  }
  const { blockedUserIds, blockedSellerIds } = await getBlockedIdsFor(meDbId);
  const blockedUserIdList = [...blockedUserIds];

  const where: Prisma.BlogPostWhereInput = publicBlogPostWhere({
    ...(type && Object.keys(BlogPostType).includes(type) ? { type: type as BlogPostType } : {}),
    ...(tag ? { tags: { has: tag } } : {}),
    ...(blockedUserIdList.length > 0 ? { authorId: { notIn: blockedUserIdList } } : {}),
    ...(blockedSellerIds.length > 0
      ? { OR: [{ sellerProfileId: null }, { sellerProfileId: { notIn: blockedSellerIds } }] }
      : {}),
  });

  const total = await prisma.blogPost.count({ where });
  const totalPages = Math.ceil(total / pageSize);
  const clampedPage = Math.min(Math.max(page, 1), Math.max(1, totalPages));

  const rows = await prisma.blogPost.findMany({
    where,
    orderBy,
    skip: (clampedPage - 1) * pageSize,
    take: pageSize,
    select: {
      id: true,
      slug: true,
      title: true,
      excerpt: true,
      coverImageUrl: true,
      type: true,
      tags: true,
      readingTimeMinutes: true,
      publishedAt: true,
      authorType: true,
      authorId: true,
      authorName: true,
      authorImageUrl: true,
      authorSellerName: true,
      authorSellerAvatarUrl: true,
      sellerProfileId: true,
      _count: {
        select: {
          comments: {
            where: {
              approved: true,
              authorAccountActive: true,
              ...(blockedUserIdList.length > 0 ? { authorId: { notIn: blockedUserIdList } } : {}),
            },
          },
        },
      },
    },
  });

  if (rss) return blogFeed(rows);

  const posts = rows.map((row) => {
    const {
      authorId,
      authorName,
      authorImageUrl,
      authorSellerName,
      authorSellerAvatarUrl,
      sellerProfileId,
      ...post
    } = row;
    const sellerAuthor = publicBlogAuthorPresentation({
      authorName,
      authorImageUrl,
      authorSellerName,
      authorSellerAvatarUrl,
    }, "Former author");
    return {
      ...post,
      sellerProfile: sellerProfileId
        ? {
            id: sellerProfileId,
            displayName: sellerAuthor.name,
            avatarImageUrl: sellerAuthor.imageUrl,
          }
        : null,
      author: authorId ? { name: sellerAuthor.name, imageUrl: sellerAuthor.imageUrl } : null,
    };
  });

  return NextResponse.json({ posts, total, page: clampedPage, pageSize });
}

function blogFeed(rows: { id: string; slug: string; title: string; publishedAt: Date | null }[]) {
  const items = rows.map(({ id, slug, title, publishedAt }) => {
    if (!publishedAt || !Number.isFinite(publishedAt.getTime()) || !/^[\w-]+$/u.test(slug)) return "";
    const text = title.replace(/[\p{Cc}\p{Cs}\uFFFE\uFFFF]/gu, " ").trim()
      .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
    if (!text) return "";
    return `<item>
      <title>${text}</title>
      <link>https://thegrainline.com/blog/${slug}</link>
      <guid isPermaLink="false">urn:grainline:post:${encodeURIComponent(id)}</guid>
      <pubDate>${publishedAt.toUTCString()}</pubDate>
    </item>`;
  });

  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Stories from the Workshop | Grainline</title>
    <link>https://thegrainline.com/blog</link>
    <atom:link href="https://thegrainline.com/api/blog?format=rss" rel="self" type="application/rss+xml" />
    <description>New stories and woodworking guides from the Grainline community.</description>
    <language>en-US</language>
    ${items.join("\n    ")}
  </channel>
</rss>`, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "private, no-store",
    },
  });
}
