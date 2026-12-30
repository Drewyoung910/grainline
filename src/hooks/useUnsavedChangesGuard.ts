"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";

// Marks the extra history entry this guard adds. Kept beside Next's own
// history state so the App Router restores the same page when it is popped.
const GUARD_KEY = "__grainlineUnsavedGuard";
const DRAFT_NAVIGATION = "grainline:draft-navigation";
const DRAFT_REFRESH = "grainline:draft-refresh";

// Header buttons that call router.push bypass both link clicks and unload.
// Ask the page's existing guards before changing anything on the current page.
export function confirmDraftNavigation() {
  return window.dispatchEvent(new Event(DRAFT_NAVIGATION, { cancelable: true }));
}

// Staying on this page should never ask the user to discard a draft.
export function canRefreshCurrentPage() {
  return window.dispatchEvent(new Event(DRAFT_REFRESH, { cancelable: true }));
}

type HistoryState = Record<string, unknown> | null;

function isGuardEntry(state: unknown): boolean {
  return Boolean(state && typeof state === "object" && (state as Record<string, unknown>)[GUARD_KEY]);
}

function currentUrl() {
  return `${window.location.pathname}${window.location.search}`;
}

/**
 * Asks before unsaved edits are lost: closing or reloading the tab, following
 * a link, and the browser's Back button.
 *
 * Back never fires `beforeunload` in the App Router, and a `popstate` cannot be
 * cancelled. So once the form is dirty the guard pushes a copy of the current
 * history entry. Back first lands on the original entry of the same page,
 * where the guard can ask: leaving goes back for real, staying puts the copy
 * back (by stepping forward onto the guard entry again). Call
 * `armHistoryGuard()` whenever the form may have become dirty.
 * Note the guard entry sits above the page's own entry: a form that later
 * navigates with replace() overwrites it instead of stacking on top.
 */
export function useUnsavedChangesGuard({
  enabled = true,
  isDirty,
  message,
  ignoreLinksInside,
  ignoreLink,
  onDiscard,
}: {
  enabled?: boolean;
  isDirty: () => boolean;
  message: string;
  /** Links inside this element (the form's own) never prompt. */
  ignoreLinksInside?: RefObject<Element | null>;
  /** Skip same-tab links handled by the page itself. */
  ignoreLink?: (anchor: HTMLAnchorElement, url: URL) => boolean;
  /** Called when the user chooses to leave, so the form stops counting as dirty. */
  onDiscard?: () => void;
}) {
  const isDirtyRef = useRef(isDirty);
  const onDiscardRef = useRef(onDiscard);
  const messageRef = useRef(message);
  useEffect(() => {
    isDirtyRef.current = isDirty;
    onDiscardRef.current = onDiscard;
    messageRef.current = message;
  });

  // Whether the guard entry sits on top of this page's original entry, and
  // the URL it was added for.
  const guardedUrlRef = useRef<string | null>(null);
  const enabledRef = useRef(enabled);
  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  const armHistoryGuard = useCallback(() => {
    if (!enabledRef.current || guardedUrlRef.current !== null || !isDirtyRef.current()) return;
    const state = (window.history.state ?? {}) as HistoryState;
    window.history.pushState({ ...state, [GUARD_KEY]: true }, "", window.location.href);
    guardedUrlRef.current = currentUrl();
  }, []);

  // For a form that closes without leaving the page (a dialog): step off the
  // guard entry so the next Back isn't spent on a duplicate of this page.
  // Returns false when there was no guard entry to remove.
  const disarmHistoryGuard = useCallback(() => {
    if (guardedUrlRef.current === null) return false;
    guardedUrlRef.current = null;
    if (!isGuardEntry(window.history.state)) return false;
    window.history.back();
    return true;
  }, []);

  // Stop guarding without moving history. True when the current entry is the
  // guard's duplicate, which the caller should then replace() as it leaves.
  const releaseHistoryGuard = useCallback(() => {
    if (guardedUrlRef.current === null) return false;
    guardedUrlRef.current = null;
    return isGuardEntry(window.history.state);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    // Returning to a page whose guard entry is still in history.
    if (isGuardEntry(window.history.state)) guardedUrlRef.current = currentUrl();
    let leaving = false;

    const discard = () => {
      onDiscardRef.current?.();
    };

    const onDraftNavigation = (event: Event) => {
      if (event.defaultPrevented || !isDirtyRef.current()) return;
      // A later guard can still refuse, or the router can keep this page.
      // Keep edits protected until the form actually unmounts.
      if (event.type === DRAFT_REFRESH || !window.confirm(messageRef.current)) event.preventDefault();
    };

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirtyRef.current()) return;
      event.preventDefault();
      event.returnValue = "";
    };

    // In-app navigation never fires beforeunload, so ask on link clicks too.
    const onClick = (event: MouseEvent) => {
      if (!isDirtyRef.current() || event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || ignoreLinksInside?.current?.contains(anchor)) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      if (ignoreLink?.(anchor, url)) return;
      if (!window.confirm(messageRef.current)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      } else {
        discard();
      }
    };

    const onPopState = (event: PopStateEvent) => {
      if (leaving) {
        leaving = false;
        return;
      }
      if (isGuardEntry(event.state)) {
        // Forward onto a guard entry: this page is guarded again.
        guardedUrlRef.current = currentUrl();
        return;
      }
      const guardedUrl = guardedUrlRef.current;
      // A jump past this page's entries can't be stopped; only the step off
      // the guard entry can.
      if (guardedUrl === null || currentUrl() !== guardedUrl) return;
      guardedUrlRef.current = null;
      if (isDirtyRef.current() && !window.confirm(messageRef.current)) {
        // Stay: step forward onto the guard entry that is still there,
        // rather than pushing another. Browsers may skip script-added entries
        // nobody interacted with on a later toolbar Back, so a fresh copy
        // could let the next Back leave without asking.
        guardedUrlRef.current = guardedUrl;
        window.history.forward();
        return;
      }
      if (isDirtyRef.current()) discard();
      // Clean (saved, or the user chose to leave): skip the duplicate entry.
      leaving = true;
      window.history.back();
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener(DRAFT_NAVIGATION, onDraftNavigation);
    window.addEventListener(DRAFT_REFRESH, onDraftNavigation);
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener(DRAFT_NAVIGATION, onDraftNavigation);
      window.removeEventListener(DRAFT_REFRESH, onDraftNavigation);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState);
    };
  }, [enabled, ignoreLinksInside, ignoreLink, armHistoryGuard]);

  return { armHistoryGuard, disarmHistoryGuard, releaseHistoryGuard };
}
