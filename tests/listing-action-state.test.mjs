import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ListingStatus, ListingType } from "@prisma/client";

const {
  STAFF_REMOVAL_REJECTION_REASON,
  deleteListingBlockReason,
  hideListingBlockReason,
  markAvailableBlockReason,
  publishListingBlockReason,
  unhideListingBlockReason,
  withdrawReviewBlockReason,
} = await import("../src/lib/listingActionState.ts");

function source(path) {
  return readFileSync(path, "utf8");
}

function listing(overrides = {}) {
  return {
    status: ListingStatus.ACTIVE,
    isPrivate: false,
    archivedAt: null,
    rejectionReason: null,
    ...overrides,
  };
}

describe("listing shop action state", () => {
  it("hides active and sold-out listings, including private custom listings", () => {
    assert.equal(hideListingBlockReason(listing()), null);
    assert.equal(hideListingBlockReason(listing({ status: ListingStatus.SOLD_OUT })), null);
    assert.equal(hideListingBlockReason(listing({ status: ListingStatus.ACTIVE, isPrivate: true })), null);
    assert.match(hideListingBlockReason(listing({ status: ListingStatus.SOLD })), /Only active/);
    assert.match(hideListingBlockReason(listing({ status: ListingStatus.HIDDEN })), /Only active/);
  });

  it("unhides hidden listings unless they have the explicit archive marker", () => {
    assert.equal(unhideListingBlockReason(listing({ status: ListingStatus.HIDDEN })), null);
    assert.equal(unhideListingBlockReason(listing({ status: ListingStatus.HIDDEN, isPrivate: true })), null);
    assert.match(unhideListingBlockReason(listing({ status: ListingStatus.HIDDEN, archivedAt: new Date() })), /Archived listings/);
    assert.match(unhideListingBlockReason(listing({ status: ListingStatus.ACTIVE })), /Only hidden/);
  });

  it("blocks delete only for in-review and explicitly archived listings", () => {
    assert.equal(deleteListingBlockReason(listing({ status: ListingStatus.ACTIVE })), null);
    assert.equal(deleteListingBlockReason(listing({ status: ListingStatus.REJECTED })), null);
    assert.equal(deleteListingBlockReason(listing({ status: ListingStatus.SOLD })), null);
    assert.match(deleteListingBlockReason(listing({ status: ListingStatus.PENDING_REVIEW })), /review/);
    assert.match(
      deleteListingBlockReason(listing({ status: ListingStatus.HIDDEN, archivedAt: new Date() })),
      /already archived/,
    );
  });

  it("allows only in-review listings to be withdrawn back to drafts", () => {
    assert.equal(withdrawReviewBlockReason(listing({ status: ListingStatus.PENDING_REVIEW })), null);
    assert.match(withdrawReviewBlockReason(listing({ status: ListingStatus.ACTIVE })), /Only listings in review/);
    assert.match(withdrawReviewBlockReason(listing({ status: ListingStatus.DRAFT })), /Only listings in review/);
    assert.match(withdrawReviewBlockReason(listing({ status: ListingStatus.REJECTED })), /Only listings in review/);
  });

  it("limits mark-available to sold states", () => {
    assert.equal(markAvailableBlockReason(listing({ status: ListingStatus.SOLD })), null);
    assert.equal(markAvailableBlockReason(listing({ status: ListingStatus.SOLD_OUT })), null);
    assert.match(
      markAvailableBlockReason(listing({
        status: ListingStatus.SOLD_OUT,
        listingType: ListingType.IN_STOCK,
        stockQuantity: 0,
      })),
      /Add stock/,
    );
    assert.equal(
      markAvailableBlockReason(listing({
        status: ListingStatus.SOLD_OUT,
        listingType: ListingType.IN_STOCK,
        stockQuantity: 2,
      })),
      null,
    );
    assert.match(markAvailableBlockReason(listing({ status: ListingStatus.ACTIVE })), /Only sold/);
  });

  it("keeps invalid start states, archived, and staff-removed listings out of publish flow", () => {
    assert.equal(publishListingBlockReason(listing({ status: ListingStatus.DRAFT })), null);
    assert.equal(publishListingBlockReason(listing({ status: ListingStatus.HIDDEN })), null);
    assert.equal(publishListingBlockReason(listing({ status: ListingStatus.SOLD })), null);
    assert.equal(
      publishListingBlockReason(listing({
        status: ListingStatus.SOLD_OUT,
        listingType: ListingType.IN_STOCK,
        stockQuantity: 2,
      })),
      null,
    );
    assert.equal(publishListingBlockReason(listing({ status: ListingStatus.REJECTED })), null);
    assert.match(publishListingBlockReason(listing({ status: ListingStatus.ACTIVE })), /current status/);
    assert.match(publishListingBlockReason(listing({ status: ListingStatus.PENDING_REVIEW })), /already in review/);
    assert.match(
      publishListingBlockReason(listing({ status: ListingStatus.HIDDEN, archivedAt: new Date() })),
      /Archived listings/,
    );
    assert.match(
      publishListingBlockReason(listing({ status: ListingStatus.REJECTED, rejectionReason: STAFF_REMOVAL_REJECTION_REASON })),
      /removed by Grainline staff/,
    );
    assert.match(
      publishListingBlockReason(listing({
        status: ListingStatus.DRAFT,
        listingType: ListingType.IN_STOCK,
        stockQuantity: 0,
      })),
      /Add stock/,
    );
  });

  it("wires pending-review withdrawal through guarded seller actions and UI", () => {
    const shopActions = source("src/app/seller/[id]/shop/actions.ts");
    const shopUi = source("src/app/seller/[id]/shop/ShopListingActions.tsx");
    const dashboard = source("src/app/dashboard/listings/actions.ts") + source("src/app/dashboard/listings/(manage)/page.tsx");
    const inventoryRow = source("src/app/dashboard/inventory/InventoryRow.tsx");

    assert.match(shopActions, /export async function withdrawListingReviewAction/);
    assert.match(shopActions, /withdrawReviewBlockReason\(listing\)/);
    assert.match(shopActions, /publishListingBlockReason\(listing\)/);
    assert.match(shopActions, /listingOwnerTransition\(listing\.seller\.userId/);
    assert.match(shopActions, /operation: "WITHDRAW_REVIEW"/);
    assert.match(shopActions, /expectedUpdatedAt: listing\.updatedAt/);

    assert.match(shopUi, /withdrawListingReviewAction/);
    assert.match(shopUi, /status === "PENDING_REVIEW"/);
    assert.match(shopUi, />\s*Withdraw\s*</);
    assert.match(shopUi, /status !== "PENDING_REVIEW" && \(/);

    assert.match(dashboard, /async function withdrawListingReview/);
    assert.match(dashboard, /withdrawReviewBlockReason\(listing\)/);
    assert.match(dashboard, /listingOwnerTransition\(me\.id/);
    assert.match(dashboard, /operation: "WITHDRAW_REVIEW"/);
    assert.match(dashboard, /expectedUpdatedAt: listing\.updatedAt/);
    assert.match(dashboard, /action=\{withdrawListingReview\.bind\(null, l\.id\)\}/);
    assert.match(dashboard, />\s*Withdraw\s*</);

    assert.match(inventoryRow, /listing\.status === "PENDING_REVIEW"/);
    assert.match(inventoryRow, /`\$\{publicListingPath\(listing\.id, listing\.title\)\}\?preview=1`/);
    assert.match(inventoryRow, /: `\/dashboard\/listings\/\$\{listing\.id\}\/edit`/);
  });

  it("offers Hide without using privacy as an archive proxy", () => {
    const shopUi = source("src/app/seller/[id]/shop/ShopListingActions.tsx");
    const dashboard = source("src/app/dashboard/listings/actions.ts") + source("src/app/dashboard/listings/(manage)/page.tsx");

    assert.match(shopUi, /status === "ACTIVE" \|\| status === "SOLD_OUT"/);
    assert.doesNotMatch(shopUi, /!isPrivate/);
    assert.match(dashboard, /l\.status === "ACTIVE" \|\| l\.status === "SOLD_OUT"/);
    assert.doesNotMatch(dashboard, /!l\.isPrivate/);
  });
});

describe("sold zero-stock restock control", async () => {
  const { soldListingNeedsRestockControl } = await import("../src/lib/listingActionState.ts");
  it("offers restocking only for a public in-stock piece sold at zero", () => {
    const base = { status: "SOLD", listingType: "IN_STOCK", isPrivate: false, stockQuantity: 0 };
    assert.equal(soldListingNeedsRestockControl(base), true);
    assert.equal(soldListingNeedsRestockControl({ ...base, stockQuantity: null }), true);
    assert.equal(soldListingNeedsRestockControl({ ...base, stockQuantity: 2 }), false);
    assert.equal(soldListingNeedsRestockControl({ ...base, isPrivate: true }), false);
    assert.equal(soldListingNeedsRestockControl({ ...base, listingType: "MADE_TO_ORDER" }), false);
    assert.equal(soldListingNeedsRestockControl({ ...base, status: "SOLD_OUT" }), false);
  });
});
