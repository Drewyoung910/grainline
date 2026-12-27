import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { CATEGORY_LABELS, CATEGORY_VALUES } from "@/lib/categories";
import { searchRatelimit, getIP, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { auth } from "@clerk/nextjs/server";
import { getBlockedIdsFor } from "@/lib/blocks";
import { getPopularListingTags } from "@/lib/popularTags";
import { rankSearchTags } from "@/lib/searchTagMatches";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import {
  BLOG_FUZZY_SUGGESTION_MIN_SIMILARITY,
  canSuggest,
  normalizeSearchSuggestionQuery,
} from "@/lib/searchSuggestionState";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { normalizeDisplayNameForLookup } from "@/lib/sanitize";
import { sellerPublicListingCards, sellerPublicNameSuggestions } from "@/lib/sellerProfilePublicAccess";
import {
  buildSearchSuggestionItems,
  sellerNameSuggestionInputSupported,
  type SearchSuggestionDetail,
} from "@/lib/searchSuggestionResults";
import { citiesWithPieces } from "@/lib/cityCatalog";
import { areaChoices, areaRequest, publicAreas } from "@/lib/searchAreas";
import { formatCityState } from "@/lib/locationDisplay";
import { logServerError } from "@/lib/serverErrorLogger";
import {
  listingPublicCatalogPage,
  listingPublicTitleSuggestions,
} from "@/lib/listingPublicCatalogAccess";

const RECENT_LISTING_SUGGESTIONS = 3;

// Adds price, photo and maker to piece rows. Search must keep working if this
// optional enrichment fails, so a failure only removes the extra facts.
async function listingSuggestionDetails(
  viewerUserId: string | null,
  listingIds: string[],
): Promise<Map<string, SearchSuggestionDetail>> {
  const details = new Map<string, SearchSuggestionDetail>();
  if (listingIds.length === 0) return details;
  try {
    const [{ listings: rows }, cards] = await Promise.all([
      listingPublicCatalogPage(
        viewerUserId,
        { listingIds },
        0,
        listingIds.length,
      ),
      sellerPublicListingCards(viewerUserId, listingIds),
    ]);
    const cardByListingId = new Map(cards.map((card) => [card.listingId, card]));
    for (const row of rows) {
      const card = cardByListingId.get(row.id);
      details.set(row.id, {
        priceCents: row.priceCents,
        currency: row.currency,
        photoUrl: row.photos[0]?.url ?? null,
        makerName: card?.displayName ?? null,
        location: card ? formatCityState(card.city, card.state) || null : null,
      });
    }
  } catch (error) {
    logServerError(error, { source: "search_suggestion_details", extra: { listingCount: listingIds.length } });
  }
  return details;
}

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

    return tx.$queryRaw<Array<{
      slug: string;
      title: string;
      coverImageUrl: string | null;
      readingTimeMinutes: number | null;
    }>>(Prisma.sql`
      SELECT bp.slug, bp.title, bp."coverImageUrl", bp."readingTimeMinutes"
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
      LIMIT 3
    `);
  });
}

async function matchingAreas(raw: string) {
  // Inspect the complete term. A truncated suffix can look like a city.
  if (!areaRequest(raw)) return [];
  const areas = publicAreas(await citiesWithPieces());
  const matches = new Set(areaChoices(raw, areas).map(choice => choice.slug));
  return areas.filter(area => matches.has(area.slug));
}

export async function GET(req: NextRequest) {
  const { success, reset } = await safeRateLimit(searchRatelimit, getIP(req));
  if (!success) {
    return privateResponse(rateLimitResponse(reset, "Too many searches."));
  }
  const headerOnly = req.nextUrl.searchParams.get("scope") === "header";
  const raw = req.nextUrl.searchParams.get("q") ?? "";
  if (headerOnly && !canSuggest(raw)) return privateJson({ suggestions: [] });
  const q = normalizeSearchSuggestionQuery(raw);
  const wantsRecentListings = req.nextUrl.searchParams.get("recent") === "1";
  if (q.length < 2 && !wantsRecentListings) return privateJson({ suggestions: [] });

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

  // The empty search box can show a few newly added public pieces. This is a
  // convenience panel, so any database/enrichment failure degrades to an
  // empty group rather than breaking search focus.
  if (q.length < 2) {
    try {
      const { listings: recentRows } = await listingPublicCatalogPage(
        meDbId,
        { sort: "newest" },
        0,
        RECENT_LISTING_SUGGESTIONS,
      );
      const recentDetails = await listingSuggestionDetails(meDbId, recentRows.map((row) => row.id));
      return privateJson({
        suggestions: [],
        recent: buildSearchSuggestionItems({
          listingTitles: recentRows.map((row) => ({ ...row, detail: recentDetails.get(row.id) })),
          tags: [],
          makers: [],
          fuzzyListingTitles: [],
        }),
      });
    } catch (error) {
      logServerError(error, { source: "recent_search_suggestions" });
      return privateJson({ suggestions: [], recent: [] });
    }
  }

  const qLower = q.toLowerCase();
  const normalizedDisplayNameQuery = normalizeDisplayNameForLookup(q);
  // These sections are independent. Start them together and keep confirmed
  // sections when one optional source is unavailable instead of turning a
  // partial answer into an empty search.
  const sectionResults = await Promise.allSettled([
    getPopularListingTags(200),
    headerOnly ? Promise.resolve({ exact: [], fuzzy: [] }) : listingPublicTitleSuggestions(meDbId, q),
    sellerNameSuggestionInputSupported(q, normalizedDisplayNameQuery)
      ? sellerPublicNameSuggestions(meDbId, q, normalizedDisplayNameQuery, true, 2)
      : Promise.resolve([]),
    blogFuzzySuggestionRows(q, blockedUserIdList, blockedSellerIds),
    matchingAreas(raw),
  ] as const);
  const [tagResult, titleResult, sellerResult, blogResult, areaResult] = sectionResults;
  const partialSections: string[] = [];
  for (const [index, result] of sectionResults.entries()) {
    if (result.status === "fulfilled") continue;
    const section = ["tags", "listing_titles", "makers", "blogs", "areas"][index];
    partialSections.push(section);
    logServerError(result.reason, { source: "search_suggestion_section", extra: { section } });
  }
  const popularTags = tagResult.status === "fulfilled" ? tagResult.value : [];
  const tags = headerOnly
    ? rankSearchTags(q, popularTags)
    : popularTags.filter((tag) => tag.toLowerCase().includes(qLower)).slice(0, 2);
  const listingTitles = titleResult.status === "fulfilled"
    ? titleResult.value : { exact: [], fuzzy: [] };
  const sellers = sellerResult.status === "fulfilled" ? sellerResult.value : [];
  const { exact: listings, fuzzy: fuzzyRows } = listingTitles;

  // Category suggestions: if query matches a category label, include the label
  const matchingCategoryValues = CATEGORY_VALUES.filter((v) =>
    CATEGORY_LABELS[v].toLowerCase().includes(qLower)
  );
  const categoryMatches = matchingCategoryValues.map((v) => CATEGORY_LABELS[v]);

  // Blog post title suggestions. Keep this raw SQL predicate equivalent to
  // publicBlogPostWhere() so global search never suggests a slug that the
  // public blog page will hide.
  const blogRows = blogResult.status === "fulfilled" ? blogResult.value : [];

  const seen = new Set<string>();
  const suggestions: string[] = [];
  const blogs: Array<{
    slug: string;
    title: string;
    coverImageUrl: string | null;
    readingTimeMinutes: number | null;
  }> = [];

  function add(s: string | null | undefined) {
    const trimmed = (s ?? "").trim();
    if (!trimmed || seen.has(trimmed.toLowerCase())) return;
    seen.add(trimmed.toLowerCase());
    suggestions.push(trimmed);
  }

  for (const l of listings) add(l.title);
  for (const tag of tags) add(tag);
  for (const cat of categoryMatches) add(cat);
  for (const seller of sellers) add(seller.displayName);
  for (const row of fuzzyRows) add(row.title);

  for (const b of blogRows) {
    blogs.push({
      slug: b.slug,
      title: b.title,
      coverImageUrl: b.coverImageUrl,
      readingTimeMinutes: b.readingTimeMinutes,
    });
  }

  // Typed items open their own target (maker page, tag page); categories
  // stay in `categories` only so the dropdown does not list them twice.
  const details = await listingSuggestionDetails(meDbId, [...listings, ...fuzzyRows].map((row) => row.id));
  const withDetail = <T extends { id: string; title: string }>(row: T) => ({
    id: row.id,
    title: row.title,
    detail: details.get(row.id),
  });
  const items = buildSearchSuggestionItems({
    listingTitles: listings.map(withDetail),
    tags,
    makers: sellers,
    fuzzyListingTitles: fuzzyRows.map(withDetail),
  });

  return privateJson({
    partial: partialSections.length > 0,
    suggestions: suggestions.slice(0, 8),
    items,
    blogs,
    areas: areaResult.status === "fulfilled" ? areaResult.value : [],
    categories: matchingCategoryValues.map((v) => ({
      value: v,
      label: CATEGORY_LABELS[v],
    })),
  });
}
