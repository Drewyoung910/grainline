"use client";

import { useUser } from "@clerk/nextjs";
import * as React from "react";
import {
  RECENTLY_VIEWED_USER_STORAGE_KEY,
  recentlyViewedAuthTransition,
} from "@/lib/recentlyViewed";
import { clearSignedOutLocalAccountState, documentAccountTransition } from "@/lib/localAccountState";

export default function RecentlyViewedAuthBoundary() {
  const { isLoaded, isSignedIn, user } = useUser();
  // The last account signed in during this page's life. Kept through a
  // signed-out gap, so A, then signed out, then B still counts as a switch.
  const documentUserIdRef = React.useRef<string | null>(null);

  const activeUserIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!isLoaded) return;

    const currentUserId = isSignedIn ? user?.id ?? null : null;
    // Another tab can already have changed or removed the shared marker.
    // Its cleanup cannot clear this tab's in-memory checkout or sessionStorage.
    const prior = activeUserIdRef.current;
    activeUserIdRef.current = currentUserId;
    let previousUserId = null;
    let storageUnavailable = false;
    try {
      previousUserId = window.localStorage.getItem(RECENTLY_VIEWED_USER_STORAGE_KEY);
    } catch {
      storageUnavailable = true;
    }
    const transition = recentlyViewedAuthTransition({ previousUserId, currentUserId });
    if (transition.shouldClear || (prior && prior !== currentUserId) || (storageUnavailable && !currentUserId)) {
      clearSignedOutLocalAccountState();
    }
    try {
      if (transition.nextUserId) {
        window.localStorage.setItem(RECENTLY_VIEWED_USER_STORAGE_KEY, transition.nextUserId);
      } else {
        window.localStorage.removeItem(RECENTLY_VIEWED_USER_STORAGE_KEY);
      }
    } catch {
      // Continue tracking this document even if writes are blocked.
    }

    // A different account in the same page (Clerk's account switcher, or a
    // switch in another tab): reload. Everything on screen was rendered and
    // fetched for the previous account: private pages, open threads and
    // streams, drafts, and requests still in flight that would land as the
    // new account. A fresh load starts the new account from nothing.
    const next = documentAccountTransition(documentUserIdRef.current, currentUserId);
    documentUserIdRef.current = next.documentAccount;
    if (next.reload) window.location.reload();
  }, [isLoaded, isSignedIn, user?.id]);

  return null;
}
