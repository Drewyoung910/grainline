import { NextResponse } from "next/server";
import { isPublicCatalogTagCandidate } from "@/lib/listingPublicCatalogFilter";
import { getPopularListingTags } from "@/lib/popularTags";
import { getIP, rateLimitResponse, safeRateLimit, searchRatelimit } from "@/lib/ratelimit";

// The underlying tag helper owns caching; keep this response uncached so
// revalidateTag("popular-listing-tags") is visible immediately.
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { success, reset } = await safeRateLimit(searchRatelimit, getIP(req));
  if (!success) return rateLimitResponse(reset, "Too many popular-search requests.");

  if (new URL(req.url).searchParams.get("scope") === "header") {
    const tags = await getPopularListingTags(200);
    return NextResponse.json({ tags: tags.slice(0, 200).filter(isPublicCatalogTagCandidate) });
  }
  return NextResponse.json({
    tags: await getPopularListingTags(8),
  });
}
