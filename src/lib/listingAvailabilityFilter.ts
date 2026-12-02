export type ListingAvailabilityType = "IN_STOCK" | "MADE_TO_ORDER";

export function normalizeListingAvailability<T>(
  listingType: ListingAvailabilityType | null,
  shipsWithinDays: T | null,
) {
  if (listingType === "MADE_TO_ORDER") {
    return { listingType, shipsWithinDays: null } as const;
  }
  if (shipsWithinDays !== null) {
    return { listingType: "IN_STOCK" as const, shipsWithinDays };
  }
  return { listingType, shipsWithinDays: null } as const;
}

export function listingAvailabilityAfterShipsChange<T>(
  listingType: ListingAvailabilityType | null,
  shipsWithinDays: T | null,
) {
  if (shipsWithinDays !== null) {
    return { listingType: "IN_STOCK" as const, shipsWithinDays };
  }
  return { listingType, shipsWithinDays: null } as const;
}
