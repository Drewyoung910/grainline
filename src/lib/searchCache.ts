import { revalidateTag } from "next/cache";
import { logServerError } from "@/lib/serverErrorLogger";

export const POPULAR_LISTING_TAGS_CACHE_TAG = "popular-listing-tags";
export const POPULAR_BLOG_TAGS_CACHE_TAG = "popular-blog-tags";
export const HOME_FEATURED_MAKER_CACHE_TAG = "home-featured-maker";

export function revalidateListingSearchCaches() {
  revalidateTag(POPULAR_LISTING_TAGS_CACHE_TAG, "max");
}

export function revalidateBlogSearchCaches() {
  revalidateTag(POPULAR_BLOG_TAGS_CACHE_TAG, "max");
}

export function revalidateFeaturedMakerCaches() {
  revalidateTag(HOME_FEATURED_MAKER_CACHE_TAG, "max");
}

export function revalidatePublicSellerVisibilityCaches() {
  revalidateListingSearchCaches();
  revalidateBlogSearchCaches();
  revalidateFeaturedMakerCaches();
}

// Inventory is committed. A stale suggestion must never restart a payment,
// strand a checkout lock or prevent the other cache from refreshing.
export function refreshCommittedInventoryCaches() {
  for (const tag of [POPULAR_LISTING_TAGS_CACHE_TAG, HOME_FEATURED_MAKER_CACHE_TAG]) {
    try {
      revalidateTag(tag, "max");
    } catch {
      try {
        logServerError(new Error("Inventory cache refresh failed"), {
          source: "inventory_cache_refresh", level: "warning", tags: { tag },
        });
      } catch {
        // Reporting is also independent of the committed result.
      }
    }
  }
}
