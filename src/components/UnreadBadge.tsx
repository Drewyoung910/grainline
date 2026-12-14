"use client";

import * as React from "react";
import { useUser } from "@clerk/nextjs";
import { usePathname } from "next/navigation";

// One poller per header, shared by the envelope and the phone menu.
// A viewer change must hide the previous count before effects run.
export function useUnreadMessageCount(pollMs = 600000): number {
  const { isLoaded, isSignedIn, user } = useUser();
  const activeUserId = isSignedIn ? user?.id ?? null : null;
  const [unread, setUnread] = React.useState<{ owner: string; count: number } | null>(null);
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
      if (Number.isSafeInteger(data?.count) && data.count >= 0) {
        setUnread({ owner: activeUserId, count: data.count });
      }
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      console.warn("[unread-badge] refresh failed", error);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [activeUserId, isLoaded]);

  React.useEffect(() => {
    abortRef.current?.abort();
    requestRef.current += 1;
    setUnread(null);
    if (!isLoaded || !activeUserId) {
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
  }, [badgePathname, activeUserId, isLoaded, refresh]);

  return isLoaded && unread && unread.owner === activeUserId ? unread.count : 0;
}

export default function UnreadBadge({ count }: { count: number }) {
  if (!count) return null;

  return (
    <span
      aria-hidden="true"
      className="absolute -top-1 -right-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-medium leading-none text-white"
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
