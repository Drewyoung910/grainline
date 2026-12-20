import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { listingDomainPreparationMigrationPath } from "./helpers/listing-domain-preparation-migration-path.mjs";

const {
  LOW_STOCK_DEDUP_WINDOW_MS,
  MAX_MANUAL_STOCK_QUANTITY,
  cartItemExceedsLiveStock,
  exceedsPrivateCommissionLimit,
  lowStockNotificationLink,
  nextManualStockQuantity,
  normalizeManualStockQuantity,
  stockAlertBody,
  stockStatusAfterManualUpdate,
} = await import("../src/lib/stockMutationState.ts");

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

function sellerPrivateBoundaryMigrationSource(name) {
  const isolatedMigrationsDir = process.env.SELLER_PROFILE_PRIVATE_BOUNDARY_MIGRATIONS_DIR;
  return readFileSync(
    isolatedMigrationsDir
      ? `${isolatedMigrationsDir}/${name}/migration.sql`
      : new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url),
    "utf8",
  );
}

describe("stock mutation state", () => {
  it("applies manual stock changes as deltas when the client sends its expected baseline", () => {
    assert.equal(
      nextManualStockQuantity({ currentQuantity: 2, expectedQuantity: 5, requestedQuantity: 10 }),
      7,
    );
    assert.equal(
      nextManualStockQuantity({ currentQuantity: 2, expectedQuantity: 5, requestedQuantity: 0 }),
      0,
    );
  });

  it("keeps legacy absolute stock semantics when no expected baseline is provided", () => {
    assert.equal(nextManualStockQuantity({ currentQuantity: 2, requestedQuantity: 10 }), 10);
  });

  it("caps manual stock values before they reach Prisma Int writes", () => {
    assert.equal(normalizeManualStockQuantity(1_000_001), MAX_MANUAL_STOCK_QUANTITY);
    assert.equal(normalizeManualStockQuantity(Number.POSITIVE_INFINITY), 0);
    assert.equal(
      nextManualStockQuantity({
        currentQuantity: MAX_MANUAL_STOCK_QUANTITY,
        expectedQuantity: 0,
        requestedQuantity: 50,
      }),
      MAX_MANUAL_STOCK_QUANTITY,
    );
  });

  it("keeps manual stock caps on API and listing form inputs", () => {
    const stockRoute = source("src/app/api/listings/[id]/stock/route.ts");
    const listingTypeFields = source("src/components/ListingTypeFields.tsx");
    const createListing = source("src/app/dashboard/listings/new/page.tsx");
    const editListing = source("src/app/dashboard/listings/[id]/edit/page.tsx");
    const customListing = source("src/app/dashboard/listings/custom/page.tsx");
    const listingFormInput = source("src/lib/listingFormInput.ts");

    assert.match(stockRoute, /quantity: z\.number\(\)\.int\(\)\.min\(0\)\.max\(MAX_MANUAL_STOCK_QUANTITY\)/);
    assert.match(stockRoute, /expectedQuantity: z\.number\(\)\.int\(\)\.min\(0\)\.max\(MAX_MANUAL_STOCK_QUANTITY\)/);
    assert.match(listingTypeFields, /name="stockQuantity"[\s\S]*?max=\{MAX_MANUAL_STOCK_QUANTITY\}/);
    assert.match(listingFormInput, /stockQuantity > MAX_MANUAL_STOCK_QUANTITY/);
    assert.match(createListing, /listingInventoryInput\(formData\)/);
    assert.match(editListing, /listingInventoryInput\(formData, stockContext\.listingType\)/);
    assert.match(customListing, /stockQuantity !== null && stockQuantity > MAX_MANUAL_STOCK_QUANTITY/);
  });

  it("derives listing status from actual post-update stock and prior visibility", () => {
    assert.equal(stockStatusAfterManualUpdate({ previousStatus: "ACTIVE", nextQuantity: 0 }), "SOLD_OUT");
    assert.equal(stockStatusAfterManualUpdate({ previousStatus: "ACTIVE", nextQuantity: 3 }), "ACTIVE");
    assert.equal(stockStatusAfterManualUpdate({ previousStatus: "SOLD_OUT", nextQuantity: 0 }), "SOLD_OUT");
    assert.equal(stockStatusAfterManualUpdate({ previousStatus: "SOLD_OUT", nextQuantity: 3 }), "ACTIVE");
    assert.equal(
      stockStatusAfterManualUpdate({ previousStatus: "SOLD_OUT", nextQuantity: 3, isPrivate: true }),
      "SOLD_OUT",
    );
    for (const status of ["DRAFT", "PENDING_REVIEW", "REJECTED", "HIDDEN", "SOLD"]) {
      assert.equal(stockStatusAfterManualUpdate({ previousStatus: status, nextQuantity: 0 }), status);
      assert.equal(stockStatusAfterManualUpdate({ previousStatus: status, nextQuantity: 3 }), status);
    }
  });

  it("keeps manual stock SQL status flips constrained to active and sold-out listings", () => {
    const stockRoute = source("src/app/api/listings/[id]/stock/route.ts");
    const stockAuthority = source("src/lib/listingStockMutation.ts");
    const searchCache = source("src/lib/searchCache.ts");
    const preparation = readFileSync(listingDomainPreparationMigrationPath(), "utf8");
    const statusCase = preparation.slice(
      preparation.indexOf("CREATE FUNCTION public.grainline_listing_owner_stock_apply"),
      preparation.indexOf("CREATE FUNCTION public.grainline_listing_owner_action_state"),
    );

    assert.match(statusCase, /WHEN target\.status = 'ACTIVE'::public\."ListingStatus"[\s\S]*?AND/);
    assert.match(statusCase, /<= 0\s+THEN 'SOLD_OUT'::public\."ListingStatus"/);
    assert.match(statusCase, /WHEN target\.status = 'SOLD_OUT'::public\."ListingStatus"/);
    assert.match(statusCase, /> 0\s+THEN 'ACTIVE'::public\."ListingStatus"/);
    assert.match(stockAuthority, /grainline_listing_owner_stock_apply/);
    assert.match(stockRoute, /refreshCommittedInventoryCaches\(\)/);
    assert.match(searchCache, /refreshCommittedInventoryCaches[\s\S]*POPULAR_LISTING_TAGS_CACHE_TAG[\s\S]*HOME_FEATURED_MAKER_CACHE_TAG/);
  });

  it("keeps sold-out listing edits in review before restock can reactivate them", () => {
    const editListing = source("src/app/dashboard/listings/[id]/edit/page.tsx");

    const ownerAccess = source("src/lib/listingOwnerAccess.ts");
    const aiTransition = source("src/lib/listingAiReviewTransition.ts");
    assert.match(editListing, /if \(updatedListing\.requiresReview\) \{/);
    assert.match(editListing, /applyVersionBoundListingAiReviewTransition\(actor\.id/);
    assert.match(ownerAccess, /grainline_listing_owner_content_update/);
    assert.match(aiTransition, /grainline_listing_owner_review_transition/);
    assert.match(editListing, /status: updatedListing\.approvedStatus/);
    assert.doesNotMatch(editListing, /const wasActive = listing\.status === ListingStatus\.ACTIVE/);
  });

  it("keeps cart stock overage checks tied to live stock at render/checkout time", () => {
    assert.equal(cartItemExceedsLiveStock({ listingType: "IN_STOCK", quantity: 3, stockQuantity: 2 }), true);
    assert.equal(cartItemExceedsLiveStock({ listingType: "IN_STOCK", quantity: 2, stockQuantity: 2 }), false);
    assert.equal(cartItemExceedsLiveStock({ listingType: "MADE_TO_ORDER", quantity: 3, stockQuantity: 0 }), false);
  });

  it("limits only private made-to-order commissions to one option line", () => {
    for (const [listingType, isPrivate, total, expected] of [
      ["MADE_TO_ORDER", true, 0, false],
      ["MADE_TO_ORDER", true, 1, false],
      ["MADE_TO_ORDER", true, 2, true],
      ["MADE_TO_ORDER", false, 2, false],
      ["IN_STOCK", true, 2, false],
      ["IN_STOCK", false, 2, false],
    ]) {
      assert.equal(
        exceedsPrivateCommissionLimit({ listingType, isPrivate }, total),
        expected,
        JSON.stringify({ listingType, isPrivate, total }),
      );
    }
  });

  it("includes current stock in back-in-stock notifications", () => {
    assert.match(stockAlertBody(4), /Current stock: 4/);
    assert.match(stockAlertBody(0), /Check the listing/);
  });

  it("rechecks public seller state before claiming back-in-stock subscribers", () => {
    const stockRoute = source("src/app/api/listings/[id]/stock/route.ts");
    const claimAuthority = sellerPrivateBoundaryMigrationSource(
      "20261013130000_move_seller_supported_snapshot_sql_callers",
    );

    assert.doesNotMatch(stockRoute, /JOIN "SellerProfile"/);
    assert.match(claimAuthority, /source_listing_status <> 'ACTIVE'/);
    assert.match(claimAuthority, /source_listing_type <> 'IN_STOCK'/);
    assert.match(claimAuthority, /source_is_private/);
    assert.match(claimAuthority, /COALESCE\(source_stock_quantity, 0\) <= 0/);
    assert.match(claimAuthority, /NOT source_charges_enabled/);
    assert.match(claimAuthority, /NOT source_stripe_account_supported/);
    assert.match(claimAuthority, /source_vacation_mode/);
    assert.match(claimAuthority, /source_seller_banned/);
    assert.match(claimAuthority, /source_seller_deleted_at IS NOT NULL/);
  });

  it("uses subscription-scoped email dedup keys for repeat back-in-stock subscriptions", () => {
    const stockRoute = source("src/app/api/listings/[id]/stock/route.ts");

    assert.match(stockRoute, /stockNotificationRestockCandidates\(/);
    assert.doesNotMatch(stockRoute, /stock_notification\."userId"/);
    assert.doesNotMatch(stockRoute, /FROM public\."StockNotification"/);
    assert.match(stockRoute, /claimBackInStockNotification\(\{[\s\S]{0,180}stockNotificationId/);
    assert.match(stockRoute, /claim\.claimed && claim\.userId/);
    assert.match(stockRoute, /const stockNotificationIdByUserId = new Map/);
    assert.match(stockRoute, /dedupKey: `back-in-stock:\$\{id\}:\$\{stockNotificationId\}`/);
    assert.doesNotMatch(stockRoute, /dedupKey: `back-in-stock:\$\{id\}:\$\{sub\.id\}`/);
  });

  it("dedupes low-stock notifications per listing over a rolling multi-day window", () => {
    assert.equal(LOW_STOCK_DEDUP_WINDOW_MS, 72 * 60 * 60 * 1000);
    assert.equal(lowStockNotificationLink("listing_123"), "/dashboard/listings/listing_123/edit");
  });
});
