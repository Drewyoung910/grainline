import { ListingStatus, ListingType } from "@prisma/client";

export const STAFF_REMOVAL_REJECTION_REASON = "Removed by Grainline staff.";

export type ListingActionState = {
  status: ListingStatus;
  listingType?: ListingType | null;
  stockQuantity?: number | null;
  isPrivate?: boolean | null;
  archivedAt?: Date | string | null;
  rejectionReason?: string | null;
};

const PUBLISHABLE_LISTING_STATUSES = new Set<ListingStatus>([
  ListingStatus.DRAFT,
  ListingStatus.HIDDEN,
  ListingStatus.SOLD,
  ListingStatus.SOLD_OUT,
  ListingStatus.REJECTED,
]);

export function hideListingBlockReason(listing: ListingActionState) {
  if (listing.status !== ListingStatus.ACTIVE && listing.status !== ListingStatus.SOLD_OUT) {
    return "Only active or sold-out listings can be hidden.";
  }
  return null;
}

export function unhideListingBlockReason(listing: ListingActionState) {
  if (listing.status !== ListingStatus.HIDDEN) {
    return "Only hidden listings can be unhidden.";
  }
  if (listing.archivedAt) {
    return "Archived listings cannot be unhidden.";
  }
  return null;
}

export function deleteListingBlockReason(listing: ListingActionState) {
  if (listing.archivedAt) {
    return "Listing is already archived.";
  }
  if (listing.status === ListingStatus.PENDING_REVIEW) {
    return "Listings in review cannot be deleted until review is complete.";
  }
  return null;
}

export function withdrawReviewBlockReason(listing: ListingActionState) {
  if (listing.status !== ListingStatus.PENDING_REVIEW) {
    return "Only listings in review can be withdrawn.";
  }
  return null;
}

export function markAvailableBlockReason(listing: ListingActionState) {
  if (listing.status !== ListingStatus.SOLD && listing.status !== ListingStatus.SOLD_OUT) {
    return "Only sold listings can be marked available.";
  }
  if (listing.listingType === ListingType.IN_STOCK && (listing.stockQuantity ?? 0) <= 0) {
    return "Add stock before marking this listing available.";
  }
  return null;
}

export function publishListingBlockReason(listing: ListingActionState) {
  if (!PUBLISHABLE_LISTING_STATUSES.has(listing.status)) {
    if (listing.status === ListingStatus.PENDING_REVIEW) {
      return "Listings already in review cannot be published. Withdraw to draft before changing them.";
    }
    return "This listing cannot be published from its current status.";
  }
  if (listing.archivedAt) {
    return "Archived listings cannot be republished.";
  }
  if (listing.rejectionReason?.startsWith(STAFF_REMOVAL_REJECTION_REASON)) {
    return "This listing was removed by Grainline staff and cannot be resubmitted.";
  }
  if (listing.listingType === ListingType.IN_STOCK && (listing.stockQuantity ?? 0) <= 0) {
    return "Add stock before publishing this listing.";
  }
  return null;
}

// A public in-stock piece marked Sold at zero stock has no other way back:
// Mark available asks for stock, so Listings shows the quantity control for it.
// Restocking keeps it Sold. A private custom piece is a completed one-off sale
// and is not offered this.
export function soldListingNeedsRestockControl(listing: {
  status: string;
  listingType: string;
  isPrivate: boolean;
  stockQuantity: number | null;
}): boolean {
  return listing.status === "SOLD"
    && listing.listingType === "IN_STOCK"
    && listing.isPrivate === false
    && (listing.stockQuantity ?? 0) === 0;
}

// Only Workshop knows the count. The editor can describe the possibility without fetching it.
export function listingRestockNotice(listing: ListingActionState, waiting?: number): string | null {
  if (listing.status !== ListingStatus.SOLD_OUT || listing.listingType !== ListingType.IN_STOCK
    || listing.isPrivate !== false || (listing.stockQuantity ?? 0) !== 0 || waiting === 0) return null;
  return "Adding stock can put this piece back on sale and notify buyers waiting for it.";
}
