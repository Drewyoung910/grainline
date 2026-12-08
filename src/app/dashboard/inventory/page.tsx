// src/app/dashboard/inventory/page.tsx
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ensureSeller } from "@/lib/ensureSeller";
import InventoryRow from "./InventoryRow";
import type { Metadata } from "next";
import { ListingType } from "@prisma/client";
import { sellerStockNotificationCounts } from "@/lib/stockNotificationAccess";
import { listingOwnerSummaryRows } from "@/lib/listingOwnerAccess";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function InventoryPage() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/inventory");

  const { me } = await ensureSeller();

  // Sold pieces are filtered out below, so read well past them: with a cap
  // of 100, a long sold history could crowd out every piece still in stock.
  const listingRows = await listingOwnerSummaryRows(me.id, {
    listingType: ListingType.IN_STOCK,
    includeArchived: false,
    take: 1000,
  });
  // The watcher count reads at most 100 listings per call; Sold pieces
  // aren't shown here, so count only the rest, in batches.
  const countedIds = listingRows.filter((listing) => listing.status !== "SOLD").map((listing) => listing.id);
  const stockNotificationCounts = new Map<string, number>();
  for (let start = 0; start < countedIds.length; start += 100) {
    const batch = await sellerStockNotificationCounts(me.id, countedIds.slice(start, start + 100));
    for (const [id, count] of batch) stockNotificationCounts.set(id, count);
  }
  const listings = listingRows.map((listing) => ({
    ...listing,
    _count: {
      favorites: listing.favoriteCount,
      stockNotifications: stockNotificationCounts.get(listing.id) ?? 0,
    },
  }));

  const active = listings.filter((l) => l.status !== "SOLD_OUT" && l.status !== "SOLD");
  const outOfStock = listings.filter((l) => l.status === "SOLD_OUT");
  const pendingReviewCount = listings.filter((l) => l.status === "PENDING_REVIEW").length;

  return (
    <main className="mx-auto max-w-7xl p-8 space-y-8">
      <header>
        <h1 className="font-display page-title">Inventory</h1>
        <p className="text-sm text-neutral-500 mt-1">
          Manage stock quantities for your In Stock listings.
        </p>
      </header>

      {pendingReviewCount > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span className="font-medium">
            {pendingReviewCount === 1 ? "1 listing is under review." : `${pendingReviewCount} listings are under review.`}
          </span>{" "}
          Most reviews finish within a few business days. Your saved stock changes are kept, and we&apos;ll notify you when a listing goes live or needs edits.
        </div>
      )}

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-neutral-800">
          Listings ({active.length})
        </h2>
        {active.length === 0 ? (
          <div className="card-section px-4 py-6 text-sm text-neutral-500">
            No in-stock listings.
          </div>
        ) : (
          <ul className="divide-y divide-neutral-100 card-section">
            {active.map((l) => (
              <InventoryRow key={l.id} listing={l} actorScope={userId} />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-neutral-800">
          Out of stock ({outOfStock.length})
        </h2>
        {outOfStock.length === 0 ? (
          <div className="card-section px-4 py-6 text-sm text-neutral-500">
            No out-of-stock listings.
          </div>
        ) : (
          <ul className="divide-y divide-neutral-100 card-section">
            {outOfStock.map((l) => (
              <InventoryRow key={l.id} listing={l} actorScope={userId} />
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
