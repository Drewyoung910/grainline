// src/app/api/blog/search/suggestions/route.ts
import { NextRequest } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getIP, rateLimitResponse, searchRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { getBlockedIdsFor } from "@/lib/blocks";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import {
  BLOG_FUZZY_SUGGESTION_MIN_SIMILARITY,
  normalizeSearchSuggestionQuery,
} from "@/lib/searchSuggestionState";
import { normalizeDisplayNameForLookup } from "@/lib/sanitize";
import { getPopularBlogTags } from "@/lib/popularBlogTags";
import { logServerError } from "@/lib/serverErrorLogger";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { sellerPublicBlogAuthor, sellerPublicNameSuggestions } from "@/lib/sellerProfilePublicAccess";
import { sellerNameSuggestionInputSupported } from "@/lib/searchSuggestionResults";

export type BlogSuggestion = {
  type: "post" | "tag" | "author";
  label: string;
  slug?: string;
  tag?: string;
  sellerProfileId?: string;
};

async function blogFuzzySuggestionRows(q: string, blockedUserIds: string[], blockedSellerIds: string[]) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT set_config('pg_trgm.similarity_threshold', ${String(BLOG_FUZZY_SUGGESTION_MIN_SIMILARITY)}, true)
    `;
    const blockedAuthorPredicate = blockedUserIds.length > 0
      ? Prisma.sql`AND bp."authorId" != ALL(${blockedUserIds})`
      : Prisma.empty;
    const blockedSellerPredicate = blockedSellerIds.length > 0
      ? Prisma.sql`AND (bp."sellerProfileId" IS NULL OR bp."sellerProfileId" != ALL(${blockedSellerIds}))`
      : Prisma.empty;
    return tx.$queryRaw<Array<{ slug: string; title: string }>>(Prisma.sql`
      SELECT bp.slug, bp.title
      FROM "BlogPost" bp
      WHERE bp.status = 'PUBLISHED'
        AND bp."publishedAt" IS NOT NULL
        AND bp."publishedAt" <= NOW()
        AND bp."authorAccountActive" = true
        AND CASE
          WHEN bp."sellerProfileId" IS NULL THEN true
          ELSE EXISTS (
            SELECT 1
              FROM public.grainline_seller_public_blog_author(bp."sellerProfileId")
          )
        END
        ${blockedAuthorPredicate}
        ${blockedSellerPredicate}
        AND bp.title % ${q}
        AND similarity(bp.title, ${q}) > ${BLOG_FUZZY_SUGGESTION_MIN_SIMILARITY}
      ORDER BY similarity(bp.title, ${q}) DESC, bp."publishedAt" DESC, bp.id DESC
      LIMIT 5
    `);
  });
}

export async function GET(req: NextRequest) {
  const rl = await safeRateLimit(searchRatelimit, getIP(req));
  if (!rl.success) return privateResponse(rateLimitResponse(rl.reset, "Too many blog searches."));

  const q = normalizeSearchSuggestionQuery(req.nextUrl.searchParams.get("bq"));
  if (q.length < 2) return privateJson({ suggestions: [] });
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
  const normalizedDisplayNameQuery = normalizeDisplayNameForLookup(q);
  const qLower = q.toLowerCase();

  // Identity and block checks above must succeed. Suggestions are independent.
  const failed = new Set<string>();
  const [posts, tags, authors] = await Promise.allSettled([
    // Fuzzy title matches
    blogFuzzySuggestionRows(q, blockedUserIdList, blockedSellerIds),

    // Tag partial matches
    getPopularBlogTags(200).then((tags) =>
      tags
        .filter((tag) => tag.toLowerCase().includes(qLower))
        .slice(0, 5)
        .map((tag) => ({ tag }))
    ),

    // Author / seller display name matches. Input outside the lookup's
    // supported range has no author suggestions instead of a 500.
    sellerNameSuggestionInputSupported(q, normalizedDisplayNameQuery)
      ? sellerPublicNameSuggestions(meDbId, q, normalizedDisplayNameQuery, false, 3)
      : Promise.resolve([]),
  ]);

  function rows<T>(section: string, result: PromiseSettledResult<readonly T[]>): readonly T[] {
    if (result.status === "fulfilled") return result.value;
    failed.add(section);
    return [];
  }
  const postRows = rows("stories", posts);
  const tagRows = rows("tags", tags);
  const authorRows = rows("authors", authors);
  const suggestions: BlogSuggestion[] = [];
  const seen = new Set<string>();

  for (const r of postRows) {
    const key = `post:${r.slug}`;
    if (!seen.has(key)) {
      seen.add(key);
      suggestions.push({ type: "post", label: r.title, slug: r.slug });
    }
  }

  for (const r of tagRows) {
    const key = `tag:${r.tag.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      suggestions.push({ type: "tag", label: r.tag, tag: r.tag.toLowerCase() });
    }
  }

  // The name lookup matches any visible maker, but the author page only opens
  // for makers with a published story. Offer only those, so the link works.
  const authorsWithStories = (
    await Promise.all(
      authorRows.map(async (r) => {
        const author = await sellerPublicBlogAuthor(r.id).catch(() => {
          failed.add("authors");
          return null;
        });
        return author ? r : null;
      }),
    )
  ).filter((r): r is (typeof authorRows)[number] => r !== null);

  for (const r of authorsWithStories) {
    const key = `author:${r.displayName.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      suggestions.push({ type: "author", label: r.displayName, sellerProfileId: r.id });
    }
  }

  for (const section of failed) {
    logServerError(new Error("Blog suggestion section unavailable"), {
      source: "blog_search_suggestions", level: "warning", tags: { section },
    });
  }
  return privateJson({ ...(failed.size ? { partial: true } : {}), suggestions: suggestions.slice(0, 8) });
}
