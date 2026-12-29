import { listingPublicCatalogPage } from "@/lib/listingPublicCatalogAccess";
import { logServerError } from "@/lib/serverErrorLogger";

type Card = { id: string; status: string; listingType: string; stockQuantity: number | null };

// Saved and similar rows have physical stock. The unfiltered catalog reports
// zero selectable units when a required group has no available option.
export async function unavailableCardIds(viewerUserId: string | null, cards: readonly Card[]) {
  const ids = cards.filter(card => card.status === "ACTIVE" && card.listingType === "IN_STOCK"
    && (card.stockQuantity ?? 0) > 0).map(card => card.id);
  // The catalog accepts 20 IDs per request. A saved page can contain 24.
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += 20) batches.push(ids.slice(i, i + 20));

  const unavailable = new Set<string>();
  await Promise.all(batches.map(async listingIds => {
    try {
      const { listings } = await listingPublicCatalogPage(viewerUserId, { listingIds }, 0, listingIds.length);
      for (const row of listings) {
        if (listingIds.includes(row.id) && row.listingType === "IN_STOCK" && row.stockQuantity === 0) {
          unavailable.add(row.id);
        }
      }
    } catch (error) {
      // Missing catalog evidence cannot establish that a piece is unavailable.
      logServerError(error, { source: "listing_card_availability" });
    }
  }));
  return unavailable;
}
