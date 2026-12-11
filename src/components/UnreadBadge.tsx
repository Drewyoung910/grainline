"use client";

import * as React from "react";
import { useUser } from "@clerk/nextjs";
import { usePathname } from "next/navigation";

// The header's badge fetches the count; other places (the phone menu button
// and its Messages row) read the same number without fetching again.
let sharedUnreadCount = 0;
const sharedUnreadListeners = new Set<() => void>();
function publishUnreadCount(count: number) {
  if (sharedUnreadCount === count) return;
  sharedUnreadCount = count;
  for (const listener of sharedUnreadListeners) listener();
}
function subscribeUnreadCount(listener: () => void) {
  sharedUnreadListeners.add(listener);
  return () => { sharedUnreadListeners.delete(listener); };
}
export function useSharedUnreadMessageCount(): number {
  return React.useSyncExternalStore(subscribeUnreadCount, () => sharedUnreadCount, () => 0);
}

export default function UnreadBadge({
  className = "",
  pollMs = 600000,
}: { className?: string; pollMs?: number }) {
  const { isLoaded, isSignedIn, user } = useUser();
  const activeUserId = isSignedIn ? user?.id ?? null : null;
  const [count, setCount] = React.useState<number>(0);
  const requestRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);

  const refresh = React.useCallback(async () => {
    if (!isLoaded || !activeUserId) return;
    abortRef.current?.abort();
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/messages/unread-count", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (requestId !== requestRef.current || controller.signal.aborted) return;
      if (!res.ok) return;
      const data = await res.json();
      if (requestId !== requestRef.current || controller.signal.aborted) return;
      if (typeof data?.count === "number") {
        setCount(data.count);
        publishUnreadCount(data.count);
      }
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      console.warn("[unread-badge] refresh failed", error);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [activeUserId, isLoaded]);

  React.useEffect(() => {
    if (!isLoaded) return;
    abortRef.current?.abort();
    requestRef.current += 1;
    setCount(0);
    publishUnreadCount(0);
    if (!activeUserId) {
      return;
    }
    void refresh();
    const id = window.setInterval(refresh, pollMs);
    return () => {
      window.clearInterval(id);
      abortRef.current?.abort();
      requestRef.current += 1;
    };
  }, [activeUserId, isLoaded, pollMs, refresh]);

  // Reading a thread or marking notifications read elsewhere changes the
  // count: refresh shortly after each page change instead of waiting for the
  // next poll.
  const badgePathname = usePathname();
  const lastBadgePathRef = React.useRef(badgePathname);
  React.useEffect(() => {
    if (lastBadgePathRef.current === badgePathname) return;
    lastBadgePathRef.current = badgePathname;
    if (!isLoaded || !activeUserId) return;
    const timer = window.setTimeout(() => { void refresh(); }, 700);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [badgePathname]);

  if (!count) return null;

  return (
    <span
      aria-label={`${count} unread message${count === 1 ? "" : "s"}`}
      className={`absolute -top-1 -right-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-medium leading-none text-white ${className}`}
    >
      <span aria-hidden="true">{count}</span>
    </span>
  );
}
