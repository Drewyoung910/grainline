import LocalDate from "@/components/LocalDate";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { auth } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { ensureUserForPage } from "@/lib/pageAuth";
import { deleteOwnerSavedSearch, listOwnerSavedSearches } from "@/lib/savedSearchOwnerAccess";
import { safeRateLimit, savedSearchRatelimit } from "@/lib/ratelimit";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";
import { savedSearchHref, savedSearchLabel } from "@/lib/savedSearchPresentation";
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
                      Saved <LocalDate date={search.createdAt} dateOnly />
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={href}
                      className="btn btn-secondary btn-sm"
                    >
                      Browse<span className="sr-only"> {savedSearchLabel(search)}</span>
                    </Link>
                    <InlineActionButton
                      action={deleteSavedSearch.bind(null, search.id)}
                      className="btn btn-danger btn-sm"
                      pendingLabel="Deleting…"
                    >
                      Delete<span className="sr-only"> {savedSearchLabel(search)}</span>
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
