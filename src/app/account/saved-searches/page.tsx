import Link from "next/link";
import { revalidatePath } from "next/cache";
import { auth } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { ensureUserForPage } from "@/lib/pageAuth";
import { deleteOwnerSavedSearch, listOwnerSavedSearches } from "@/lib/savedSearchOwnerAccess";
import { formatCurrencyCents, formatCurrencyMinorUnitAmount } from "@/lib/money";
import { safeRateLimit, savedSearchRatelimit } from "@/lib/ratelimit";
import { normalizeListingAvailability } from "@/lib/listingAvailabilityFilter";

export const metadata: Metadata = {
  title: "Saved Searches",
  robots: { index: false, follow: false },
};

async function deleteSavedSearch(searchId: string) {
  "use server";
  const { userId } = await auth();
  if (!userId) return;
  const { success } = await safeRateLimit(savedSearchRatelimit, `account-delete:${userId}`);
  if (!success) return;
  const me = await userClerkGate(prisma, userId);
  if (!me || me.banned || me.deletedAt) return;
  await deleteOwnerSavedSearch(me.id, searchId, prisma);
  revalidatePath("/account");
  revalidatePath("/account/saved-searches");
}

type SavedSearchRow = Awaited<ReturnType<typeof listOwnerSavedSearches>>[number];

function savedSearchHref(search: SavedSearchRow) {
  const params = new URLSearchParams();
  const availability = normalizeListingAvailability(
    search.listingType,
    search.shipsWithinDays,
  );
  if (search.query) params.set("q", search.query);
  if (search.category) params.set("category", search.category);
  if (availability.listingType) params.set("type", availability.listingType);
  if (availability.shipsWithinDays != null) params.set("ships", String(availability.shipsWithinDays));
  if (search.minRating != null) params.set("rating", String(search.minRating));
  if (search.lat != null && search.lng != null && search.radiusMiles != null) {
    params.set("lat", String(search.lat));
    params.set("lng", String(search.lng));
    params.set("radius", String(search.radiusMiles));
  }
  if (search.sort) params.set("sort", search.sort);
  if (search.minPrice != null) params.set("min", formatCurrencyMinorUnitAmount(search.minPrice));
  if (search.maxPrice != null) params.set("max", formatCurrencyMinorUnitAmount(search.maxPrice));
  for (const tag of search.tags) params.append("tag", tag);
  return `/browse?${params.toString()}`;
}

function savedSearchLabel(search: SavedSearchRow) {
  const parts: string[] = [];
  const availability = normalizeListingAvailability(
    search.listingType,
    search.shipsWithinDays,
  );
  if (search.query) parts.push(`"${search.query}"`);
  if (search.category) parts.push(search.category.charAt(0) + search.category.slice(1).toLowerCase());
  if (availability.listingType) parts.push(availability.listingType === "IN_STOCK" ? "In stock" : "Made to order");
  if (availability.shipsWithinDays != null) parts.push(`ships within ${availability.shipsWithinDays}d`);
  if (search.minRating != null) parts.push(`${search.minRating} star+`);
  if (search.minPrice != null) parts.push(`${formatCurrencyCents(search.minPrice)}+`);
  if (search.maxPrice != null) parts.push(`up to ${formatCurrencyCents(search.maxPrice)}`);
  if (search.lat != null && search.lng != null && search.radiusMiles != null) parts.push(`within ${search.radiusMiles} mi`);
  if (search.tags.length > 0) parts.push(search.tags.map((tag) => `#${tag}`).join(" "));
  return parts.length > 0 ? parts.join(" · ") : "All listings";
}

export default async function AccountSavedSearchesPage() {
  const me = await ensureUserForPage("/account/saved-searches");
  const searches = await listOwnerSavedSearches(me.id, prisma);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display page-title text-neutral-900">Saved Searches</h1>
          <p className="mt-1 text-sm text-neutral-500">
            Revisit filters you saved from Browse.
          </p>
        </div>
        <Link
          href="/browse"
          className="btn btn-primary btn-sm w-fit"
        >
          Browse listings
        </Link>
      </div>

      {searches.length === 0 ? (
        <section className="card-section p-8 text-center">
          <p className="text-sm text-neutral-600">
            No saved searches yet. Save useful filters from Browse to come back to them quickly.
          </p>
        </section>
      ) : (
        <ul className="space-y-3">
          {searches.map((search) => {
            const href = savedSearchHref(search);
            return (
              <li key={search.id} className="card-section p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <Link href={href} className="text-sm font-semibold text-neutral-900 hover:underline">
                      {savedSearchLabel(search)}
                    </Link>
                    <p className="mt-1 text-xs text-neutral-500">
                      Saved {search.createdAt.toLocaleDateString("en-US")}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={href}
                      className="btn btn-secondary btn-sm"
                    >
                      Browse
                    </Link>
                    <form action={deleteSavedSearch.bind(null, search.id)}>
                      <button className="btn btn-danger btn-sm">
                        Delete
                      </button>
                    </form>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
