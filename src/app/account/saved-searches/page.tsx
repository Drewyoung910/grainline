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
import WorkspacePageHeader from "@/components/WorkspacePageHeader";
import { CATEGORY_LABELS } from "@/lib/categories";
import InlineActionButton from "@/components/InlineActionButton";

export const metadata: Metadata = {
  title: "Saved Searches",
  robots: { index: false, follow: false },
};

async function deleteSavedSearch(
  searchId: string,
  _prevState?: unknown,
  _formData?: FormData,
): Promise<{ ok: boolean; error?: string }> {
  "use server";
  const { userId } = await auth();
  if (!userId) return { ok: false, error: "Sign in again to delete saved searches." };
  const { success } = await safeRateLimit(savedSearchRatelimit, `account-delete:${userId}`);
  if (!success) return { ok: false, error: "You've deleted a lot of searches in the last hour. Try again later." };
  const me = await userClerkGate(prisma, userId);
  if (!me || me.banned || me.deletedAt) return { ok: false, error: "Your account can't make changes right now." };
  await deleteOwnerSavedSearch(me.id, searchId, prisma);
  revalidatePath("/account");
  revalidatePath("/account/saved-searches");
  return { ok: true };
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
  // Same names Browse uses ("Home & Office", not "Tools").
  if (search.category) {
    parts.push(CATEGORY_LABELS[search.category as keyof typeof CATEGORY_LABELS] ?? search.category);
  }
  if (availability.listingType) parts.push(availability.listingType === "IN_STOCK" ? "In stock" : "Made to order");
  if (availability.shipsWithinDays != null) parts.push(`ships within ${availability.shipsWithinDays} days`);
  if (search.minRating != null) parts.push(`${search.minRating}+ stars`);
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
      <WorkspacePageHeader
        title="Saved searches"
        description="Revisit filters you saved from Browse."
        actions={
          <Link href="/browse" className="btn btn-secondary btn-sm">
            Browse listings
          </Link>
        }
      />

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
                    <InlineActionButton
                      action={deleteSavedSearch.bind(null, search.id)}
                      className="btn btn-danger btn-sm"
                      pendingLabel="Deleting…"
                    >
                      Delete
                    </InlineActionButton>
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
