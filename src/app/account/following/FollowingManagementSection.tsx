"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FollowManagementProvider } from "@/components/FollowButton";
import { managementCollectionState } from "@/app/account/_components/managementCollectionState";

const RemovedFollowingItemsContext = React.createContext<ReadonlySet<string>>(new Set());

export function FollowingManagementItem({
  sellerProfileId,
  children,
}: {
  sellerProfileId: string;
  children: React.ReactNode;
}) {
  const removedSellerIds = React.useContext(RemovedFollowingItemsContext);
  return removedSellerIds.has(sellerProfileId) ? null : children;
}

export default function FollowingManagementSection({
  initialTotal,
  sellerProfileIds,
  emptyState,
  pagination,
  children,
}: {
  initialTotal: number;
  sellerProfileIds: string[];
  emptyState: React.ReactNode;
  pagination: React.ReactNode;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = React.useTransition();
  const refresh = React.useCallback(() => {
    startRefresh(() => router.refresh());
  }, [router, startRefresh]);
  const [removedSellerIds, setRemovedSellerIds] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Fresh server data is the truth: once a new list arrives, forget removal
  // markers, or a maker followed again elsewhere would stay hidden.
  // A restored follow can return the same IDs; only a new server snapshot,
  // not an ordinary local rerender, retires the confirmed-removal markers.
  const [seenSellerIds, setSeenSellerIds] = React.useState(sellerProfileIds);
  if (seenSellerIds !== sellerProfileIds) {
    setSeenSellerIds(sellerProfileIds);
    setRemovedSellerIds(new Set());
  }
  const currentSellerIds = React.useMemo(
    () => new Set(sellerProfileIds),
    [sellerProfileIds],
  );
  const currentRemovedSellerIds = React.useMemo(
    () => new Set([...removedSellerIds].filter((sellerId) => currentSellerIds.has(sellerId))),
    [currentSellerIds, removedSellerIds],
  );
  const collection = managementCollectionState({
    initialTotal,
    initialVisible: sellerProfileIds.length,
    removedCount: currentRemovedSellerIds.size,
  });

  const onFollowingChange = React.useCallback((sellerProfileId: string, following: boolean) => {
    if (following) return;
    setRemovedSellerIds((current) => {
      if (current.has(sellerProfileId)) return current;
      const next = new Set(current);
      next.add(sellerProfileId);
      return next;
    });
    refresh();
  }, [refresh]);

  return (
    <FollowManagementProvider onFollowingChange={onFollowingChange}>
      <RemovedFollowingItemsContext.Provider value={currentRemovedSellerIds}>
        {collection.showEmpty ? (
          <div aria-live="polite">{emptyState}</div>
        ) : collection.showRefreshing ? (
          <>
            <div className="card-section px-5 py-10 text-center text-neutral-600" aria-live="polite">
              {refreshing ? "Updating followed makers…" : (
                <>
                  <p>There are no more followed makers on this page.</p>
                  <button type="button" className="btn btn-secondary btn-sm mt-4" onClick={refresh}>
                    Refresh followed makers
                  </button>
                </>
              )}
            </div>
            {pagination}
          </>
        ) : (
          <>
            <ul className="space-y-3">{children}</ul>
            {pagination}
          </>
        )}
      </RemovedFollowingItemsContext.Provider>
    </FollowManagementProvider>
  );
}
