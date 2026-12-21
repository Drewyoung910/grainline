import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("seller public page query guardrails", () => {
  it("shares the seller profile loader between metadata and page render", () => {
    const sellerPage = source("src/app/seller/[id]/page.tsx");

    assert.match(sellerPage, /import \{ cache \} from "react"/);
    assert.match(sellerPage, /const getSellerProfileForPublicPage = cache\(/);
    assert.match(sellerPage, /sellerPublicProfile\(viewerUserId, sellerId\)/);
    assert.match(sellerPage, /export async function generateMetadata[\s\S]*getSellerProfileForPublicPage\(null, sellerId\)/);
    assert.match(sellerPage, /export default async function SellerPublicPage[\s\S]*getSellerProfileForPublicPage\(meId, sellerId\)/);
    assert.doesNotMatch(sellerPage, /prisma\.sellerProfile\./);
    assert.doesNotMatch(sellerPage, /prisma\.sellerProfile\.findFirst\(\{\s*where: visibleSellerProfileWhere/);
  });

  it("keeps independent seller-page queries grouped in one parallel batch", () => {
    const sellerPage = source("src/app/seller/[id]/page.tsx");

    assert.match(sellerPage, /const \[\s*followState,[\s\S]*customerPhotoPage,\s*\] = await Promise\.all\(\[/);
    assert.match(sellerPage, /sellerPublicFollowState\(seller\.id, meId \?\? undefined\)/);
    assert.match(sellerPage, /prisma\.sellerBroadcast\.findFirst/);
    assert.match(sellerPage, /prisma\.blogPost\.findMany/);
    assert.match(sellerPage, /prisma\.listing\.findMany/);
    assert.match(sellerPage, /featuredRows,/);
    assert.match(
      sellerPage,
      /seller\.featuredListingIds && seller\.featuredListingIds\.length > 0\s*\?\s*prisma\.listing\.findMany\(\{/,
    );
    assert.match(sellerPage, /getSellerRatingMap\(\[seller\.id\]\)/);
    assert.match(sellerPage, /getCachedPublicSellerStats\(seller\.id\)/);
    assert.match(sellerPage, /listingPublicCatalogCount\(meId, \{ sellerId: seller\.id \}\)/);
    assert.match(
      sellerPage,
      /listingPublicCustomerPhotoPage\(\s*meId,\s*seller\.id,\s*0,\s*CUSTOMER_PHOTO_PREVIEW_SIZE \+ 1,\s*\)/,
    );
  });

  it("keeps customer-photo preview bounded without exact-counting the whole set", () => {
    const sellerPage = source("src/app/seller/[id]/page.tsx");
    const customerPhotosPage = source("src/app/seller/[id]/customer-photos/page.tsx");

    assert.match(sellerPage, /const CUSTOMER_PHOTO_PREVIEW_SIZE = 12/);
    assert.match(
      sellerPage,
      /listingPublicCustomerPhotoPage\(\s*meId,\s*seller\.id,\s*0,\s*CUSTOMER_PHOTO_PREVIEW_SIZE \+ 1,\s*\)/,
    );
    assert.match(sellerPage, /const hasMoreCustomerPhotos = customerPhotoPage\.total > CUSTOMER_PHOTO_PREVIEW_SIZE/);
    assert.match(sellerPage, /const customerPhotos = customerPhotoPage\.photos\.slice\(0, CUSTOMER_PHOTO_PREVIEW_SIZE\)/);
    assert.doesNotMatch(sellerPage, /prisma\.reviewPhoto\.count\(/);
    assert.match(customerPhotosPage, /const PAGE_SIZE = 24/);
    assert.match(
      customerPhotosPage,
      /const requestedPhotoPage = await listingPublicCustomerPhotoPage\(\s*meId,\s*seller\.id,\s*\(requestedPage - 1\) \* PAGE_SIZE,\s*PAGE_SIZE,\s*\)/,
    );
    assert.match(customerPhotosPage, /const result = page === requestedPage\s*\? requestedPhotoPage\s*: await listingPublicCustomerPhotoPage\(/);
    assert.match(customerPhotosPage, /const \{ total: totalCount, photos \} = result/);
    assert.doesNotMatch(customerPhotosPage, /prisma\.reviewPhoto\.(?:count|findMany)\(/);
    assert.match(sellerPage, /href=\{\`\$\{publicSellerPath\(seller\.id, seller\.displayName\)\}\/customer-photos`\}/);
    assert.doesNotMatch(sellerPage, /href=\{`\/seller\/\$\{seller\.id\}\/customer-photos`\}/);
    assert.match(customerPhotosPage, /canonical: `https:\/\/thegrainline\.com\$\{publicSellerPath\(seller\.id, name\)\}\/customer-photos`/);
    assert.doesNotMatch(customerPhotosPage, /canonical: `https:\/\/thegrainline\.com\/seller\/\$\{sellerId\}\/customer-photos`/);
  });

  it("keeps seller profile listing previews bounded without deriving total count from preview rows", () => {
    const sellerPage = source("src/app/seller/[id]/page.tsx");

    assert.match(sellerPage, /const SELLER_PROFILE_LISTING_PREVIEW_SIZE = 9/);
    assert.match(sellerPage, /const getSellerProfileListingPreview = cache\(async \(sellerId: string\) =>/);
    assert.match(sellerPage, /export async function generateMetadata[\s\S]*getSellerProfileListingPreview\(sellerId\)/);
    assert.match(sellerPage, /export default async function SellerPublicPage[\s\S]*getSellerProfileListingPreview\(seller\.id\)/);
    assert.match(sellerPage, /take: SELLER_PROFILE_LISTING_PREVIEW_SIZE/);
    assert.match(sellerPage, /listingPublicCatalogCount\(meId, \{ sellerId: seller\.id \}\)/);
    assert.doesNotMatch(sellerPage, /prisma\.listing\.count\(/);
    assert.doesNotMatch(sellerPage, /prisma\.listing\.findFirst\(\{\s*where: publicListingWhere\(\{ sellerId \}\)/);
    assert.doesNotMatch(sellerPage, /const featuredRows = await prisma\.listing\.findMany\(\{/);
    assert.match(sellerPage, /where: publicListingWhere\(\{ sellerId: seller\.id, id: \{ in: \[\.\.\.seller\.featuredListingIds\] \} \}\)/);
    assert.match(sellerPage, /See all \{activePublicListingCount\}/);
    assert.doesNotMatch(sellerPage, /take: 100/);
    assert.doesNotMatch(sellerPage, /listings\.slice\(0, 9\)/);
    assert.doesNotMatch(sellerPage, /listings\.filter\(\(l\) => l\.status === "ACTIVE" && !l\.isPrivate\)\.length/);
  });

  it("keeps seller profile tag-filter links wired to the seller shop query", () => {
    const sellerPage = source("src/app/seller/[id]/page.tsx");
    const sellerShopPage = source("src/app/seller/[id]/shop/page.tsx");
    const sortSelect = source("src/app/seller/[id]/shop/SortSelect.tsx");

    assert.match(sellerPage, /publicSellerShopPath\(seller\.id, seller\.displayName\)\}\?tag=\$\{encodeURIComponent\(tag\)\}/);
    assert.match(sellerShopPage, /import \{ normalizeTag \} from "@\/lib\/tags"/);
    assert.match(sellerShopPage, /const tag = normalizeTag\(sp\.tag\)/);
    assert.match(sellerShopPage, /const tagFilter = tag \? \{ tags: \{ has: tag \} \} : \{\}/);
    assert.match(sellerShopPage, /publicListingWhere\(\{ sellerId, \.\.\.categoryFilter, \.\.\.tagFilter \}\)/);
    assert.match(sellerShopPage, /if \(next\.tag\) params\.set\("tag", next\.tag\)/);
    assert.match(sellerShopPage, /Tagged: \{tag\.replace/);
    assert.match(sellerShopPage, /Clear tag/);
    assert.match(sellerShopPage, /text-neutral-700 underline hover:text-neutral-900[\s\S]{0,120}Clear tag/);
    assert.doesNotMatch(sellerShopPage, /text-amber-700[\s\S]{0,120}Clear tag/);
    assert.doesNotMatch(sellerShopPage, /Clear tag[\s\S]{0,120}text-amber-700/);
    assert.match(sortSelect, /links: Record<LocationBrowseSort, string>/);
    assert.doesNotMatch(sortSelect, /new URLSearchParams|publicSellerShopPath/);
  });

  it("keeps public sold and shipping-speed stats behind a cross-request cache", () => {
    const sellerPage = source("src/app/seller/[id]/page.tsx");
    const publicSellerStats = source("src/lib/publicSellerStats.ts");
    const publicOrderAuthority = source(
      "prisma/migrations/20260901050000_prepare_order_public_aggregate_authority/migration.sql",
    );

    assert.doesNotMatch(sellerPage, /prisma\.orderItem\.count/);
    assert.doesNotMatch(sellerPage, /prisma\.order\.findMany/);
    assert.doesNotMatch(sellerPage, /recentShipped/);

    assert.match(publicSellerStats, /import \{ unstable_cache \} from "next\/cache"/);
    assert.match(publicSellerStats, /PUBLIC_SELLER_RECENT_SHIPPING_STATS_DAYS = 180/);
    assert.match(publicSellerStats, /PUBLIC_SELLER_STATS_REVALIDATE_SECONDS = 5 \* 60/);
    assert.match(publicSellerStats, /export const getCachedPublicSellerStats = unstable_cache\(/);
    assert.doesNotMatch(publicSellerStats, /BLOCKING_REFUND_LEDGER_SQL|OrderPaymentEvent/);
    assert.match(publicSellerStats, /getPublicSellerOrderStats/u);
    assert.match(publicOrderAuthority, /pg_catalog\.sum\(source_item\.quantity::bigint\)/u);
    assert.match(publicOrderAuthority, /source_order\."sellerRefundId" IS NULL/u);
    assert.match(publicOrderAuthority, /source_order\."paymentRefundBlocked" = false/u);
    assert.match(publicOrderAuthority, /ORDER BY source_order\."shippedAt" DESC/u);
    assert.match(publicOrderAuthority, /LIMIT 30/u);
  });

  it("includes curated featured listings in saved-state hydration", () => {
    const sellerPage = source("src/app/seller/[id]/page.tsx");

    assert.match(
      sellerPage,
      /const listingIds = Array\.from\(new Set\(\[\s*\.\.\.listings\.map\(\(l\) => l\.id\),\s*\.\.\.featuredListings\.map\(\(l\) => l\.id\),\s*\]\)\)/,
    );
    assert.match(sellerPage, /ownerFavoriteListingIds\(meId, listingIds\)/);
    assert.doesNotMatch(sellerPage, /prisma\.favorite/);
    assert.match(sellerPage, /initialSaved=\{savedSet\.has\(listing\.id\)\}/);
    assert.match(sellerPage, /initialSaved=\{savedSet\.has\(l\.id\)\}/);
  });

  it("shares seller loaders on public seller subroutes and avoids duplicate visibility queries", () => {
    const sellerShopPage = source("src/app/seller/[id]/shop/page.tsx");
    const customerPhotosPage = source("src/app/seller/[id]/customer-photos/page.tsx");

    assert.match(sellerShopPage, /import \{ cache \} from "react"/);
    assert.match(sellerShopPage, /sellerPublicProfile\(viewerUserId, sellerId\)/);
    assert.doesNotMatch(sellerShopPage, /prisma\.sellerProfile\./);
    assert.doesNotMatch(sellerShopPage, /prisma\.sellerProfile\.findFirst\(\{\s*where: visibleSellerProfileWhere/);
    assert.doesNotMatch(sellerShopPage, /prisma\.sellerProfile\.count\(\{\s*where: visibleSellerProfileWhere/);

    assert.match(customerPhotosPage, /import \{ cache \} from "react"/);
    assert.match(customerPhotosPage, /sellerPublicCustomerPhotoHeader/);
    assert.doesNotMatch(customerPhotosPage, /prisma\.sellerProfile\./);

    assert.match(sellerShopPage, /const getSellerProfileForShopPage = cache\(/);
    assert.match(sellerShopPage, /export async function generateMetadata[\s\S]*getSellerProfileForShopPage\(null, sellerId\)/);
    assert.match(sellerShopPage, /export default async function SellerShopPage[\s\S]*getSellerProfileForShopPage\(meId, sellerId\)/);

    assert.match(customerPhotosPage, /const getPublicCustomerPhotoHeader = cache\(\(sellerId: string\) =>/);
    assert.match(customerPhotosPage, /export async function generateMetadata[\s\S]*getPublicCustomerPhotoHeader\(sellerId\)/);
    assert.match(customerPhotosPage, /export default async function CustomerPhotosPage[\s\S]*sellerPublicCustomerPhotoHeader\(meId, sellerId\)/);
  });

  it("keeps independent seller-shop page reads grouped before paginated listing fetch", () => {
    const sellerShopPage = source("src/app/seller/[id]/shop/page.tsx");

    assert.match(sellerShopPage, /const \{ userId \} = await auth\(\)/);
    assert.match(sellerShopPage, /const seller = await getSellerProfileForShopPage\(meId, sellerId\)/);
    assert.match(sellerShopPage, /const followStatePromise = sellerPublicFollowState\(sellerId, meId \?\? undefined\)/);
    assert.match(sellerShopPage, /const ownerOverview = await listingOwnerCatalogPage\(/);
    assert.match(
      sellerShopPage,
      /\[availableCategoryRows, total\] = await Promise\.all\(\[\s*listingPublicCatalogPage\(/,
    );
    assert.match(sellerShopPage, /listingPublicCatalogCount\(meId, \{/);
    assert.match(sellerShopPage, /const followState = await followStatePromise/);
    assert.ok(
      sellerShopPage.indexOf("[availableCategoryRows, total] = await Promise.all([") < sellerShopPage.indexOf("const totalPages ="),
      "seller shop public category counts and total should be fetched before pagination",
    );
    assert.ok(
      sellerShopPage.indexOf("const ownerOverview = await listingOwnerCatalogPage(") < sellerShopPage.indexOf("const totalPages ="),
      "seller shop owner total and category counts should be fetched before pagination",
    );
    assert.ok(
      sellerShopPage.indexOf("const totalPages =") < sellerShopPage.indexOf("const listings = isOwner"),
      "seller shop listing fetch should wait for page clamping",
    );
    assert.match(sellerShopPage, /\? \(await listingOwnerCatalogPage\(/);
    assert.match(sellerShopPage, /: await prisma\.listing\.findMany\(\{/);
  });
});
