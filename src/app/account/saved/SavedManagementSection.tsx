"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import SegmentedControl from "@/components/SegmentedControl";
import { FavoriteManagementProvider } from "@/components/FavoriteButton";
import { BlogSaveManagementProvider } from "@/components/SaveBlogButton";
import { managementCollectionState } from "@/app/account/_components/managementCollectionState";

const RemovedSavedItemsContext = React.createContext<ReadonlySet<string>>(new Set());

export function SavedManagementItem({
  itemKey,
  children,
}: {
  itemKey: string;
  children: React.ReactNode;
}) {
  const removedItemKeys = React.useContext(RemovedSavedItemsContext);
  return removedItemKeys.has(itemKey) ? null : children;
}

export default function SavedManagementSection({
  tab,
  listingTotal,
  postTotal,
  itemKeys,
  emptyMessage,
  listClassName,
  pagination,
  children,
}: {
  tab: "listings" | "posts";
  listingTotal: number;
  postTotal: number;
  itemKeys: string[];
  emptyMessage: React.ReactNode;
  listClassName: string;
  pagination: React.ReactNode;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = React.useTransition();
  const refresh = React.useCallback(() => {
    startRefresh(() => router.refresh());
  }, [router, startRefresh]);
  const [removedItemKeys, setRemovedItemKeys] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Fresh server data is the truth: once a new list arrives, forget removal
  // markers, or an item restored elsewhere would stay hidden.
  // Compare the server snapshot, not only its IDs: restoring an item elsewhere
  // can legitimately return the same IDs as the preceding snapshot.
  const [seenItemKeys, setSeenItemKeys] = React.useState(itemKeys);
  if (seenItemKeys !== itemKeys) {
    setSeenItemKeys(itemKeys);
    setRemovedItemKeys(new Set());
  }
  const currentItemKeys = React.useMemo(() => new Set(itemKeys), [itemKeys]);
  const currentRemovedItemKeys = React.useMemo(
    () => new Set([...removedItemKeys].filter((itemKey) => currentItemKeys.has(itemKey))),
    [currentItemKeys, removedItemKeys],
  );
  const initialTotal = tab === "listings" ? listingTotal : postTotal;
  const collection = managementCollectionState({
    initialTotal,
    initialVisible: itemKeys.length,
    removedCount: currentRemovedItemKeys.size,
  });
  const visibleListingTotal = tab === "listings" ? collection.total : listingTotal;
  const visiblePostTotal = tab === "posts" ? collection.total : postTotal;

  const removeItem = React.useCallback((itemKey: string) => {
    setRemovedItemKeys((current) => {
      if (current.has(itemKey)) return current;
      const next = new Set(current);
      next.add(itemKey);
      return next;
    });
    refresh();
  }, [refresh]);

  const onFavoriteChange = React.useCallback((listingId: string, saved: boolean) => {
    if (!saved) removeItem(`listing:${listingId}`);
  }, [removeItem]);

  const onBlogSaveChange = React.useCallback((slug: string, saved: boolean) => {
    if (!saved) removeItem(`post:${slug}`);
  }, [removeItem]);

  return (
    <FavoriteManagementProvider onSavedChange={onFavoriteChange}>
      <BlogSaveManagementProvider onSavedChange={onBlogSaveChange}>
        <div className="mb-6">
          <SegmentedControl
            label="Saved"
            value={tab}
            options={([
              ["listings", visibleListingTotal],
              ["posts", visiblePostTotal],
            ] as const).map(([value, total]) => ({
              value,
              label: value === "listings" ? `Listings (${total})` : `Blog posts (${total})`,
              href: `/account/saved?tab=${value}`,
            }))}
          />
        </div>

        <RemovedSavedItemsContext.Provider value={currentRemovedItemKeys}>
          {collection.showEmpty ? (
            <div className="card-section p-10 text-center text-neutral-500" aria-live="polite">
              {emptyMessage}
            </div>
          ) : collection.showRefreshing ? (
            <>
              <div className="card-section p-10 text-center text-neutral-500" aria-live="polite">
                {refreshing ? "Updating saved items…" : (
                  <>
                    <p>There are no more saved items on this page.</p>
                    <button type="button" className="btn btn-secondary btn-sm mt-4" onClick={refresh}>
                      Refresh saved items
                    </button>
                  </>
                )}
              </div>
              {pagination}
            </>
          ) : (
            <>
              <ul className={listClassName}>{children}</ul>
              {pagination}
            </>
          )}
        </RemovedSavedItemsContext.Provider>
      </BlogSaveManagementProvider>
    </FavoriteManagementProvider>
  );
}
