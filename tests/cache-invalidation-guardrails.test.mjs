import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("public cache invalidation guardrails", () => {
  it("centralizes public seller visibility cache invalidation", () => {
    const cache = source("src/lib/searchCache.ts");

    assert.match(cache, /POPULAR_LISTING_TAGS_CACHE_TAG = "popular-listing-tags"/);
    assert.match(cache, /POPULAR_BLOG_TAGS_CACHE_TAG = "popular-blog-tags"/);
    assert.match(cache, /HOME_FEATURED_MAKER_CACHE_TAG = "home-featured-maker"/);
    assert.match(cache, /export function revalidatePublicSellerVisibilityCaches\(\)/);
    assert.ok(
      cache.indexOf("revalidateListingSearchCaches();") <
        cache.indexOf("revalidateFeaturedMakerCaches();"),
      "public seller invalidation should include listing/blog tags and featured makers",
    );
  });

  it("filters cached featured makers per viewer block state and bounds homepage staleness", () => {
    const home = source("src/app/page.tsx");

    assert.match(home, /tags: \[HOME_FEATURED_MAKER_CACHE_TAG\]/);
    assert.match(home, /revalidate: 300/);
    assert.match(home, /async function getFeaturedMakerBlock\(blockedSellerIds: string\[\] = \[\]\)/);
    assert.match(home, /const blocked = new Set\(blockedSellerIds\)/);
    assert.match(home, /\.filter\(\(maker\) => !blocked\.has\(maker\.id\)\)/);
    assert.match(home, /getFeaturedMakerBlock\(blockedSellerIds\)/);
  });

  it("invalidates seller visibility caches when account and payout state changes", () => {
    const ban = source("src/lib/ban.ts");
    const deletion = source("src/lib/accountDeletion.ts");
    const mirror = source("src/lib/stripeWebhookMirror.ts");
    const v2Webhook = source("src/app/api/stripe/webhook/v2/route.ts");
    const status = source("src/app/api/stripe/connect/status/route.ts");
    const create = source("src/app/api/stripe/connect/create/route.ts");
    const vacation = source("src/app/api/seller/vacation/route.ts");
    const sellerSettings = source("src/app/dashboard/seller/page.tsx");
    const onboarding = source("src/app/dashboard/onboarding/page.tsx");

    assert.match(ban, /revalidatePublicSellerVisibilityCaches\(\)/);
    assert.match(deletion, /revalidatePublicSellerVisibilityCaches\(\)/);
    assert.match(mirror, /revalidatePublicSellerVisibilityCaches\(\)/);
    assert.match(mirror, /expireOpenCheckoutSessionsForSeller/);
    assert.match(v2Webhook, /v2\.core\.account\.closed[\s\S]*revalidatePublicSellerVisibilityCaches\(\)/);
    assert.match(status, /mirrorStripeChargesEnabled\(\{[\s\S]*route: "\/api\/stripe\/connect\/status"/);
    assert.match(create, /mirrorStripeChargesEnabled\(\{[\s\S]*route: "\/api\/stripe\/connect\/create"/);
    assert.match(vacation, /sellerOwnerVacationUpdate\(seller\.userId,[\s\S]*vacationMode,[\s\S]*vacationReturnDate,[\s\S]*vacationMessage,[\s\S]*revalidatePublicSellerVisibilityCaches\(\)/);
    assert.match(sellerSettings, /mirrorStripeChargesEnabled\(\{[\s\S]*route: "\/dashboard\/seller"/);
    assert.doesNotMatch(sellerSettings, /data: \{ chargesEnabled \}/);
    assert.match(onboarding, /mirrorStripeChargesEnabled\(\{[\s\S]*route: "\/dashboard\/onboarding"/);
    assert.match(onboarding, /!mirrorResult\.matched \|\| mirrorResult\.sellerId !== seller\.id[\s\S]*chargesEnabled = mirrorResult\.chargesEnabled/);
    assert.doesNotMatch(onboarding, /data: \{ chargesEnabled \}/);
  });

  it("invalidates featured-maker caches when listing visibility or guild level changes", () => {
    const sellerShop = source("src/app/seller/[id]/shop/actions.ts");
    const sellerProfile = source("src/app/dashboard/profile/page.tsx");
    const adminReview = source("src/app/api/admin/listings/[id]/review/route.ts");
    const adminRemove = source("src/app/api/admin/listings/[id]/route.ts");
    const adminUndo = source("src/lib/audit.ts");
    const dashboard = source("src/app/dashboard/listings/actions.ts");
    const newListing = source("src/app/dashboard/listings/new/page.tsx");
    const editListing = source("src/app/dashboard/listings/[id]/edit/page.tsx");
    const memberCron = source("src/app/api/cron/guild-member-check/route.ts");
    const metricsCron = source("src/app/api/cron/guild-metrics/route.ts");

    assert.match(sellerShop, /function revalidateListingSurfaces[\s\S]*revalidateListingSearchCaches\(\)/);
    assert.match(sellerShop, /function revalidateListingSurfaces[\s\S]*revalidateFeaturedMakerCaches\(\)/);
    assert.match(adminReview, /revalidateListingSearchCaches\(\)[\s\S]*revalidateFeaturedMakerCaches\(\)/);
    assert.match(
      adminRemove,
      /sellerProfileStaffListingRemovalTransition\([\s\S]*revalidateListingSearchCaches\(\)[\s\S]*revalidateFeaturedMakerCaches\(\)/,
    );
    assert.match(adminUndo, /log\.action === 'BAN_USER'[\s\S]*revalidatePublicSellerVisibilityCaches\(\)/);
    assert.match(adminUndo, /log\.action === 'REMOVE_LISTING' \|\| log\.action === 'HOLD_LISTING'[\s\S]*revalidateListingSearchCaches\(\)[\s\S]*revalidateFeaturedMakerCaches\(\)/);
    assert.match(dashboard, /revalidateListingSearchCaches\(\)[\s\S]*revalidateFeaturedMakerCaches\(\)/);
    assert.match(newListing, /finalListing\?\.status === "ACTIVE"[\s\S]*revalidateListingSearchCaches\(\)[\s\S]*revalidateFeaturedMakerCaches\(\)/);
    assert.match(editListing, /revalidateListingSearchCaches\(\)[\s\S]*revalidateFeaturedMakerCaches\(\)/);
    assert.match(memberCron, /!revocation\?\.applied[\s\S]*return 0;[\s\S]*revalidateFeaturedMakerCaches\(\)/);
    assert.match(metricsCron, /transition\.action !== "MASTER_REVOKED"[\s\S]*return \{ processed: 1, warned: 0, revokedMaster: 0 \};[\s\S]*revalidateFeaturedMakerCaches\(\)/);
    assert.match(sellerProfile, /import \{ revalidateFeaturedMakerCaches \} from "@\/lib\/searchCache"/);
    assert.match(sellerProfile, /updateSellerProfile[\s\S]*revalidateFeaturedMakerCaches\(\)[\s\S]*revalidatePath\("\/"\)/);
    assert.match(sellerProfile, /removeSellerAvatar[\s\S]*revalidateFeaturedMakerCaches\(\)[\s\S]*revalidatePath\("\/"\)/);
    // Featured listings save with the profile, before the same refresh.
    assert.match(sellerProfile, /saveSellerProfileDrafts\(tx,[\s\S]*revalidateFeaturedMakerCaches\(\)[\s\S]*revalidatePath\("\/"\)/);
  });

  it("invalidates featured-maker caches when review ratings change", () => {
    const reviewCreate = source("src/app/api/reviews/route.ts");
    const reviewUpdateDelete = source("src/app/api/reviews/[id]/route.ts");
    const adminReviewDelete = source("src/app/api/admin/reviews/[id]/route.ts");

    assert.match(reviewCreate, /import \{ revalidateFeaturedMakerCaches \} from "@\/lib\/searchCache"/);
    assert.match(reviewUpdateDelete, /import \{ revalidateFeaturedMakerCaches \} from "@\/lib\/searchCache"/);
    assert.match(reviewCreate, /refreshSellerRatingSummary\(eligibleOrderItem\.sellerProfileId, tx\)[\s\S]*revalidateFeaturedMakerCaches\(\)/);
    assert.match(
      reviewUpdateDelete,
      /listingActorReviewContexts\(me\.id, \[r\.id\]\)[\s\S]*refreshSellerRatingSummary\(listingContext\.sellerProfileId, tx\)[\s\S]*action: "edit"[\s\S]*revalidateFeaturedMakerCaches[\s\S]*revalidatePath\(`\/listing\/\$\{r\.listingId\}`\)/,
    );
    assert.match(
      reviewUpdateDelete,
      /listingActorReviewContexts\(me\.id, \[review\.id\]\)[\s\S]*refreshSellerRatingSummary\(listingContext\.sellerProfileId, tx\)[\s\S]*action: "delete"[\s\S]*revalidateFeaturedMakerCaches[\s\S]*revalidatePath\(`\/listing\/\$\{review\.listingId\}`\)/,
    );
    assert.match(reviewUpdateDelete, /for \(const target of targets\)[\s\S]*try \{[\s\S]*target\.refresh\(\)[\s\S]*source: "review_cache_refresh"/);
    assert.match(
      adminReviewDelete,
      /listingStaffReferenceTargets\([\s\S]*refreshSellerRatingSummary\(listing\.sellerProfileId, tx\)[\s\S]*refreshCommittedAdminReview\([\s\S]*revalidateFeaturedMakerCaches[\s\S]*refreshCommittedAdminReview\([\s\S]*revalidatePath\(`\/listing\/\$\{review\.listingId\}`\)/,
    );
    assert.match(adminReviewDelete, /try \{\s*refresh\(\);[\s\S]*source: "admin_review_cache_refresh"/);
  });

  it("avoids double caching public tag APIs and keeps why-grainline counts fresh", () => {
    const popularTags = source("src/app/api/search/popular-tags/route.ts");
    const popularBlogTags = source("src/app/api/search/popular-blog-tags/route.ts");
    const why = source("src/app/why-grainline/page.tsx");
    const docs = source("CLAUDE.md");

    assert.match(popularTags, /export const dynamic = "force-dynamic"/);
    assert.match(popularBlogTags, /export const dynamic = "force-dynamic"/);
    assert.doesNotMatch(popularTags, /export const revalidate/);
    assert.doesNotMatch(popularBlogTags, /export const revalidate/);
    assert.match(docs, /Popular tags API.*dynamic route backed by `unstable_cache` tag `popular-listing-tags`/);
    assert.match(docs, /Popular blog tags API.*dynamic route backed by `unstable_cache` tag `popular-blog-tags`/);
    assert.doesNotMatch(docs, /Popular tags API.*ISR 1hr cache/);
    assert.doesNotMatch(docs, /Popular blog tags API.*ISR 1hr cache/);
    assert.match(why, /export const revalidate = 300/);
  });

  it("invalidates listing search caches when stock-driven visibility flips", () => {
    const webhook = source("src/app/api/stripe/webhook/route.ts");
    const paidCheckoutAuthority = source("docs/rls-drafts/order-paid-checkout-authority.sql");
    const refund = source("src/app/api/orders/[id]/refund/route.ts");
    const caseResolve = source("src/app/api/cases/[id]/resolve/route.ts");
    const stockRestore = source("src/lib/checkoutStockRestore.ts");
    const stockRoute = source("src/app/api/listings/[id]/stock/route.ts");

    assert.match(webhook, /revalidateFeaturedMakerCaches,[\s\S]*revalidateListingSearchCaches,/);
    assert.match(paidCheckoutAuthority, /UPDATE public\."Listing" AS listing[\s\S]*SET status = 'SOLD_OUT'/);
    assert.match(paidCheckoutAuthority, /source_listing_visibility_changed := source_listing_visibility_changed OR FOUND/);
    assert.match(webhook, /createdOrder\.listingVisibilityChanged[\s\S]*revalidateListingSearchCaches\(\)[\s\S]*revalidateFeaturedMakerCaches\(\)/);

    assert.match(refund, /refundRecordResult = await finalizeSellerOrderRefund\(\{/);
    assert.doesNotMatch(refund, /(?:prisma|tx)\.listing\.(?:update|updateMany)/);
    const finalization = source("src/lib/orderRefundFinalization.ts");
    assert.equal(finalization.match(/refreshRefundListings\(committed\.result\)/g)?.length, 2);
    assert.match(finalization, /result\.restoredActiveListingCount > 0[\s\S]*revalidateListingSearchCaches\(\)[\s\S]*revalidateFeaturedMakerCaches\(\)/);

    assert.match(
      caseResolve,
      /finalized = await finalizeCaseStaffResolutionWithSideEffects\(\s*me\.id,\s*prepared,?\s*\)/,
    );
    assert.match(
      caseResolve,
      /finalized\.stockStatusRestoredCount > 0[\s\S]*revalidateListingSearchCaches\(\)[\s\S]*revalidateFeaturedMakerCaches\(\)/,
    );
    assert.doesNotMatch(caseResolve, /(?:prisma|tx)\.listing\.updateMany/);

    assert.match(stockRestore, /import \{ refreshCommittedInventoryCaches \}/);
    assert.match(
      stockRestore,
      /finalizeCheckoutStockReservationRepair\([\s\S]*result\.stockVisibilityChanged > 0[\s\S]*refreshCommittedInventoryCaches\(\)/,
    );
    assert.match(
      stockRestore,
      /restoreCheckoutStockReservationFromWebhook\([\s\S]*handleFixedReservationTransition\(reservationRestore,/,
    );
    assert.match(stockRestore, /transition\.stockVisibilityChanged > 0[\s\S]*refreshCommittedInventoryCaches\(\)/);

    assert.match(stockRoute, /import \{ refreshCommittedInventoryCaches \}/);
    assert.match(stockRoute, /updated\.previousStatus !== updated\.status[\s\S]*refreshCommittedInventoryCaches\(\)/);
  });
});
