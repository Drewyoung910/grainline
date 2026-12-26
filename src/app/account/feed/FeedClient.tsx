"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { FeedItem } from "@/app/api/account/feed/route";
import { publicListingPath, publicSellerPath } from "@/lib/publicPaths";
import FavoriteButton from "@/components/FavoriteButton";
import SaveBlogButton from "@/components/SaveBlogButton";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { FeedSkeleton } from "@/components/RouteSkeletons";
import { ChevronRight } from "@/components/icons";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

// Pages fetched past the first while looking for a linked shop update. The
// feed covers 90 days, so this only stops a very busy feed early.
const MAX_TARGET_SEARCH_PAGES = 10;
const FEED_REQUEST_TIMEOUT_MS = 15_000;

type FeedPage = {
  items: FeedItem[];
  nextCursor: string | null;
  hasMore: boolean;
  message?: string;
};

function parseFeedPage(value: unknown, previousCursor: string | null): FeedPage | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<FeedPage>;
  if (!Array.isArray(candidate.items) || typeof candidate.hasMore !== "boolean") return null;
  if (candidate.message !== undefined && typeof candidate.message !== "string") return null;

  const identities = new Set<string>();
  for (const item of candidate.items) {
    if (
      !item
      || typeof item !== "object"
      || typeof item.id !== "string"
      || !item.id
      || !["listing", "blog", "broadcast"].includes(item.kind)
    ) return null;
    const identity = `${item.kind}:${item.id}`;
    if (identities.has(identity)) return null;
    identities.add(identity);
  }

  if (candidate.hasMore) {
    if (
      typeof candidate.nextCursor !== "string"
      || !candidate.nextCursor
      || candidate.nextCursor === previousCursor
    ) return null;
  } else if (candidate.nextCursor !== null) {
    return null;
  }

  return candidate as FeedPage;
}

export default function FeedClient() {
  const [items, setItems] = useState<FeedItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // A shop-update notification links here with ?broadcast=<id>. Read it from
  // the router so a new link (or Back to the plain feed) moves the target, keep
  // loading pages until that update appears or the feed runs out, and bring it
  // into view once.
  const searchParams = useSearchParams();
  const targetBroadcastId = searchParams.get("broadcast") || null;
  const targetFound = !!targetBroadcastId &&
    items.some((item) => item.kind === "broadcast" && item.id === targetBroadcastId);
  const [scrolledTargetId, setScrolledTargetId] = useState<string | null>(null);
  const [targetPagesSearched, setTargetPagesSearched] = useState(0);
  const [searchedTargetId, setSearchedTargetId] = useState(targetBroadcastId);
  // Each new unseen link supersedes any pending refresh, even after Back
  // and reopening the same link while the first page is still loading.
  const [refreshId, setRefreshId] = useState(0);
  if (searchedTargetId !== targetBroadcastId) {
    setSearchedTargetId(targetBroadcastId);
    setTargetPagesSearched(0);
    setScrolledTargetId(null);
    if (targetBroadcastId && !targetFound) {
      setRefreshId(id => id + 1);
    } else if (refreshId && !initialLoading) {
      setRefreshId(0);
      setLoading(false);
      setError(null);
    }
  }
  // A new notification can be newer than every loaded card. Keep the old
  // pagination intact until page one succeeds, including across Retry.
  const cursor = refreshId ? null : nextCursor;
  const hasMore = !!refreshId || hasMoreHistory;
  const targetSearchExhausted = !hasMore || targetPagesSearched >= MAX_TARGET_SEARCH_PAGES;
  const [emptyMessage, setEmptyMessage] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(false);
  const feedAbortRef = useRef<AbortController | null>(null);
  const feedRequestRef = useRef(0);

  const loadMore = useCallback(async () => {
    // State updates paint later; the controller is the same-tick ownership
    // fence for Retry, the observer and linked-update pagination.
    if (!mountedRef.current || !hasMore || feedAbortRef.current) return;
    const controller = new AbortController();
    feedAbortRef.current = controller;
    const requestId = ++feedRequestRef.current;
    const deadline = globalThis.setTimeout(() => controller.abort(), FEED_REQUEST_TIMEOUT_MS);
    setLoading(true);
    setError(null);
    try {
      const url = `/api/account/feed?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await fetch(url, { cache: "no-store", signal: controller.signal });
      if (!res.ok) throw new Error("Failed to load feed");
      const data = parseFeedPage(await res.json(), cursor);
      if (!mountedRef.current || requestId !== feedRequestRef.current) return;
      if (controller.signal.aborted || !data) throw new Error("Invalid or stalled feed page");
      if (!cursor) {
        setEmptyMessage(typeof data.message === "string" ? data.message : null);
        setItems(data.items);
        setRefreshId(0);
      } else {
        setItems((prev) => [...prev, ...data.items]);
      }
      setNextCursor(data.nextCursor);
      setHasMoreHistory(data.hasMore);
    } catch {
      if (!mountedRef.current || requestId !== feedRequestRef.current) return;
      setError("Failed to load feed. Please try again.");
    } finally {
      globalThis.clearTimeout(deadline);
      if (feedAbortRef.current === controller) feedAbortRef.current = null;
      if (!mountedRef.current || requestId !== feedRequestRef.current) return;
      setLoading(false);
      setInitialLoading(false);
    }
  }, [hasMore, cursor]);

  const cancelRequest = useCallback(() => {
    feedRequestRef.current += 1;
    feedAbortRef.current?.abort();
    feedAbortRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelRequest();
    };
  }, [cancelRequest]);

  // Load first batch on mount
  useEffect(() => {
    loadMore();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!refreshId) return;
    cancelRequest();
    loadMore();
    return cancelRequest;
  }, [refreshId, cancelRequest, loadMore]);

  // Intersection observer for infinite scroll
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        // After a failure only the Retry button loads again, so a broken
        // request cannot spin in an automatic retry loop.
        if (entries[0].isIntersecting && !loading && hasMore && !error) {
          loadMore();
        }
      },
      { threshold: 0.1, rootMargin: "200px" }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loading, hasMore, loadMore, error]);

  // The linked update may be older than the loaded pages: keep going.
  useEffect(() => {
    if (searchedTargetId !== targetBroadcastId || refreshId) return;
    if (!targetBroadcastId || targetFound || initialLoading || loading || error || targetSearchExhausted) return;
    setTargetPagesSearched((n) => n + 1);
    loadMore();
  }, [searchedTargetId, targetBroadcastId, refreshId, targetFound, initialLoading, loading, error, targetSearchExhausted, loadMore]);

  const unavailableTargetMessage = targetBroadcastId && !targetFound && !loading && targetSearchExhausted
    ? hasMore
      ? "That shop update isn't among the latest posts in your feed. Scroll on to look further back."
      : "That shop update isn't in your feed. It may be more than 90 days old or no longer available."
    : null;

  if (initialLoading) {
    return <FeedSkeleton />;
  }

  if (!loading && items.length === 0 && !error && (!targetBroadcastId || targetSearchExhausted)) {
    return (
      <div className="max-w-2xl pb-16">
        <div className="card-section p-8 text-center sm:p-10">
          <h1 className="mb-3 text-2xl font-semibold font-display text-neutral-900">
            {unavailableTargetMessage
              ? hasMore ? "Shop update not found yet" : "Shop update unavailable"
              : emptyMessage ? "Nothing new yet" : "Your feed is empty"}
          </h1>
          <p className="mx-auto mb-6 max-w-md text-sm text-neutral-500">
            {unavailableTargetMessage ?? emptyMessage ?? "Follow some makers to see their latest listings and posts here."}
          </p>
          {unavailableTargetMessage && emptyMessage && (
            <p className="mx-auto mb-6 max-w-md text-sm text-neutral-500">{emptyMessage}</p>
          )}
          <Link
            href="/map"
            className="group btn btn-primary btn-sm inline-flex items-center justify-center gap-1"
          >
            Browse Makers
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-2xl pb-8">
      <WorkspacePageHeader
        title="Your feed"
        description="New pieces, stories and shop updates from makers you follow."
        actions={
          <Link href="/account/following" className="group btn btn-secondary btn-sm inline-flex items-center gap-1">
            Manage following
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        }
      />

      {error && (
        <div
          role="alert"
          className="flex flex-col gap-3 border border-red-200 bg-red-50 p-3 text-sm text-red-700 sm:flex-row sm:items-center sm:justify-between"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={loadMore}
            disabled={loading}
            className="btn btn-danger btn-sm justify-center"
          >
            {loading ? "Retrying..." : "Retry"}
          </button>
        </div>
      )}

      {targetBroadcastId && !targetFound && !error && !targetSearchExhausted && (
        <p role="status" className="mb-4 rounded-xl bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-700">
          Finding that shop update...
        </p>
      )}
      {unavailableTargetMessage && (
        <p role="status" className="mb-4 rounded-xl bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-700">
          {unavailableTargetMessage}
        </p>
      )}

      <div className="space-y-4">
        {items.map((item, idx) => {
          const isTarget = item.kind === "broadcast" && !!targetBroadcastId && item.id === targetBroadcastId;
          return (
            <div
              key={`${item.kind}-${item.id ?? item.slug ?? idx}`}
              ref={isTarget && scrolledTargetId !== targetBroadcastId ? (element) => {
                if (!element) return;
                setScrolledTargetId(targetBroadcastId);
                window.requestAnimationFrame(() => element.scrollIntoView({ block: "center" }));
              } : undefined}
              className={isTarget ? "rounded-xl ring-2 ring-[#2C1F1A]/30 ring-offset-4 ring-offset-[#F7F5F0]" : undefined}
            >
              <FeedCard item={item} />
            </div>
          );
        })}
      </div>

      {/* Sentinel for infinite scroll */}
      <div ref={sentinelRef} className="h-4" />

      {loading && !initialLoading && (
        <div className="py-8 text-center text-sm text-neutral-500">Loading more...</div>
      )}

      {!hasMore && items.length > 0 && (
        <div className="py-8 text-center text-sm text-neutral-500">You&apos;re all caught up.</div>
      )}
    </div>
  );
}

function timeAgo(dateStr: string): string {
  const date = new Date(dateStr);
  const timestamp = date.getTime();
  if (!Number.isFinite(timestamp)) return "recently";
  const diff = Date.now() - timestamp;
  if (diff < -60000) return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function FeedCard({ item }: { item: FeedItem }) {
  const sellerHref = item.sellerProfileId ? publicSellerPath(item.sellerProfileId, item.sellerName) : "#";

  if (item.kind === "listing") {
    const listingHref = item.id ? publicListingPath(item.id, item.title) : "#";
    return (
      <article className="card-listing overflow-hidden">
        <div className="flex items-center gap-2 border-b border-neutral-100 px-4 py-2">
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700">
            New Listing
          </span>
          <Link href={sellerHref} className="text-xs text-neutral-500 hover:underline">
            {item.sellerName}
          </Link>
          <span className="text-xs text-neutral-300 ml-auto">{timeAgo(item.date)}</span>
        </div>
        <div>
          <div className="photo-save-surface relative">
            <Link href={listingHref} className="block">
            {item.imageUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={item.imageUrl} alt={item.title ?? ""} loading="lazy" className="w-full aspect-[4/3] object-cover" />
            )}
            </Link>
            {item.id && (
              <FavoriteButton listingId={item.id} initialSaved={!!item.isSaved} />
            )}
          </div>
          <Link href={listingHref} className="block">
            <div className="p-4">
              <p className="font-medium text-neutral-900 line-clamp-2">{item.title}</p>
              {item.priceCents != null && (
                <p className="text-sm text-neutral-600 mt-1">
                  {formatCurrencyCents(item.priceCents, item.currency ?? DEFAULT_CURRENCY)}
                </p>
              )}
            </div>
          </Link>
        </div>
      </article>
    );
  }

  if (item.kind === "blog") {
    return (
      <article className="card-listing overflow-hidden">
        <div className="flex items-center gap-2 border-b border-neutral-100 px-4 py-2">
          <span className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700">
            New Post
          </span>
          <Link href={sellerHref} className="text-xs text-neutral-500 hover:underline">
            {item.sellerName}
          </Link>
          <span className="text-xs text-neutral-300 ml-auto">{timeAgo(item.date)}</span>
        </div>
        <div>
          <div className="photo-save-surface relative">
            <Link href={`/blog/${item.slug}`} className="block">
            {item.coverImageUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={item.coverImageUrl} alt={item.title ?? ""} loading="lazy" className="w-full aspect-[4/3] object-cover" />
            )}
            </Link>
            {item.slug && (
              <div className="absolute top-0 right-0 z-10">
                <SaveBlogButton slug={item.slug} initialSaved={!!item.isSaved} />
              </div>
            )}
          </div>
          <Link href={`/blog/${item.slug}`} className="block">
            <div className="p-4">
              <p className="font-medium text-neutral-900 line-clamp-2">{item.title}</p>
              {item.excerpt && (
                <p className="text-sm text-neutral-500 mt-1 line-clamp-2">{item.excerpt}</p>
              )}
            </div>
          </Link>
        </div>
      </article>
    );
  }

  if (item.kind === "broadcast") {
    return (
      <article className="card-section overflow-hidden">
        <div className="flex items-center gap-2 border-b border-neutral-100 px-4 py-2">
          <span className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-xs font-medium text-teal-700">Shop Update</span>
          <Link href={sellerHref} className="text-xs text-neutral-500 hover:underline">
            {item.sellerName}
          </Link>
          <span className="text-xs text-neutral-300 ml-auto">{timeAgo(item.date)}</span>
        </div>
        <div className="p-4">
          <p className="whitespace-pre-line break-words text-sm text-neutral-700">{item.message}</p>
          {item.broadcastImageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={item.broadcastImageUrl}
              alt="Shop update"
              loading="lazy"
              className="mt-3 w-full rounded-lg aspect-[4/3] object-cover"
            />
          )}
        </div>
      </article>
    );
  }

  return null;
}
