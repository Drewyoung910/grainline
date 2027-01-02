// src/components/Header.tsx
"use client";

import { checkoutViewerHeaders } from "@/lib/checkoutRequest";
import Link from "next/link";
import { signInPathForRedirect } from "@/lib/internalReturnUrl";
import { messageThreadInboxPath, messageWorkspaceForPath } from "@/lib/messageInboxNavigation";
import { workspaceKindForPath } from "@/lib/workspaceNav";
import { usePathname } from "next/navigation";
import { Show, useClerk, useUser } from "@clerk/nextjs";
import * as React from "react";
import MessageIconLink from "@/components/MessageIconLink";
import { useSharedUnreadMessageCount } from "@/components/UnreadBadge";
import IconHoverTip from "@/components/IconHoverTip";
import SearchBar from "@/components/SearchBar";
import SearchParamsListener from "@/components/SearchParamsListener";
import PhoneHeaderFrame, { type PhoneHeaderControls } from "@/components/PhoneHeaderFrame";
import NotificationBell from "@/components/NotificationBell";
import UserAvatarMenu from "@/components/UserAvatarMenu";
import { MessageCircle, ShoppingBag, Menu, X, Search, Rss, User, Store, Shield, Commission, BookOpen, Package, MapPin } from "@/components/icons";
import { anonymousCartCount } from "@/lib/anonymousCart";
import { subscribeCartUpdated } from "@/lib/cartEvents";
import { avatarInitial } from "@/lib/avatarInitials";
import { signOutWithRetry } from "@/lib/signOutWithRetry";
import { useOutsidePress } from "@/hooks/useOutsidePress";

export default function Header() {
  const pathname = usePathname();
  const isHome = pathname === "/";
  const drawerItemHover = "hover:bg-[#F7F5F0]";
  const drawerSectionText = "text-neutral-600";
  const drawerIconText = "text-neutral-600";
  // The query string arrives through SearchParamsListener so the header can
  // render in the first HTML flush (see that component).
  const [searchQuery, setSearchQuery] = React.useState("");
  // Only the marketplace search term decides whether a search was submitted;
  // other Browse filters stay in the URL when the search box is cleared.
  const params = new URLSearchParams(searchQuery);
  const searchTerm = params.get("q") ?? "";
  const workspace = workspaceKindForPath(pathname) ?? messageWorkspaceForPath(pathname, params);
  const messagesHref = messageThreadInboxPath(undefined, workspace);
  // Sign in returns to the page it was opened from, filters and page number
  // included.
  const signInHref = pathname && !pathname.startsWith("/sign-") && (pathname !== "/" || searchQuery)
    ? signInPathForRedirect(searchQuery ? `${pathname}?${searchQuery}` : pathname)
    : "/sign-in";
  // From lg up, the homepage opens clear over the photo, then settles into
  // frosted paper as soon as the visitor starts scrolling. Below lg every page
  // has one solid header in the footer's cream that scrolls away and returns
  // on the way up (PhoneHeaderFrame); that split is CSS only (`lg:`), so nothing flashes.
  // A tiny two-way buffer avoids elastic-scroll flicker without delaying the
  // transition until the hero is gone.
  const [scrolled, setScrolled] = React.useState(false);
  const [headerAnimates, setHeaderAnimates] = React.useState(false);
  const scrolledRef = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!isHome) {
      scrolledRef.current = false;
      setScrolled(false);
      setHeaderAnimates(false);
      return;
    }
    let frame = 0;
    const isAwayFromTop = (wasAwayFromTop: boolean) => {
      const offset = Math.max(0, window.scrollY);
      return wasAwayFromTop ? offset > 0 : offset > 1;
    };
    // Synchronize before paint on client navigation or restored scroll.
    const initial = isAwayFromTop(false);
    scrolledRef.current = initial;
    setScrolled(initial);
    setHeaderAnimates(false);
    const update = () => {
      frame = 0;
      const next = isAwayFromTop(scrolledRef.current);
      if (next === scrolledRef.current) return;
      scrolledRef.current = next;
      setHeaderAnimates(true);
      setScrolled(next);
    };
    const onScroll = () => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, [isHome]);
  const clear = isHome && !scrolled;
  // Message threads keep their own pinned chat header and composer, so the
  // site header scrolls away there instead of eating a third of a phone.
  const pinned = !pathname.startsWith("/messages/");
  const phoneHeaderRef = React.useRef<PhoneHeaderControls>(null);
  const { signOut } = useClerk();
  // Clerk auth state — used to re-fetch /api/me when the session appears or
  // disappears client-side. Without this, signing in could leave the header
  // showing stale signed-out data (e.g. "Start Selling" for an established
  // seller) until a hard refresh. It also gates the signed-in-only cart and
  // notification requests: /api/me answers 200 for signed-out visitors, so
  // its status alone cannot tell a guest from a member.
  const { isLoaded, isSignedIn, user } = useUser();
  const activeUserId = isSignedIn ? user?.id ?? null : null;

  const [cartCount, setCartCount] = React.useState<number | null>(null);
  const [unreadNotifCount, setUnreadNotifCount] = React.useState(0);
  // Bumps the cart badge when a cart change raises the count. Page loads and
  // signing in or out reload the count without a bump.
  const [cartBumpCount, setCartBumpCount] = React.useState(0);
  // The badge is visual only, so the link name carries the count.
  const [loadedAccountId, setLoadedAccountId] = React.useState<string | null>(null);
  // Clerk can switch directly from account A to B without passing through a
  // signed-out render. Never project A's cached header data into B's render
  // while /api/me and the private badges are being refreshed.
  const accountStateIsCurrent = isLoaded && (isSignedIn
    ? activeUserId !== null && loadedAccountId === activeUserId
    : loadedAccountId === null);
  const visibleCartCount = accountStateIsCurrent ? cartCount : null;
  const visibleUnreadNotifCount = accountStateIsCurrent ? unreadNotifCount : 0;
  const cartLabel =
    visibleCartCount != null && visibleCartCount > 0
      ? `Cart, ${visibleCartCount} ${visibleCartCount === 1 ? "item" : "items"}`
      : "Cart";
  const cartCountRef = React.useRef<number | null>(null);
  const cartCountBeforeChangeRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    cartCountRef.current = cartCount;
    const before = cartCountBeforeChangeRef.current;
    if (before === null || cartCount === null || cartCount === before) return;
    cartCountBeforeChangeRef.current = null;
    if (cartCount > before) setCartBumpCount((count) => count + 1);
  }, [cartCount]);
  React.useEffect(() => {
    cartCountBeforeChangeRef.current = null;
  }, [activeUserId]);
  const [role, setRole] = React.useState<string | null>(null);
  const [hasSeller, setHasSeller] = React.useState(false);
  const [name, setName] = React.useState<string | null>(null);
  const [imageUrl, setImageUrl] = React.useState<string | null>(null);
  const [avatarImageUrl, setAvatarImageUrl] = React.useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [drawerClosing, setDrawerClosing] = React.useState(false);
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [searchClosing, setSearchClosing] = React.useState(false);
  const drawerRef = React.useRef<HTMLDivElement>(null);
  const menuButtonRef = React.useRef<HTMLButtonElement>(null);
  // Only keyboard Escape asks for focus back. Pointer-close paths deliberately
  // leave this false so mobile Safari does not paint a persistent focus halo
  // around the hamburger after the menu has gone away.
  const restoreMenuFocusRef = React.useRef(false);
  const drawerNavRef = React.useRef<HTMLElement>(null);
  const [drawerNavFade, setDrawerNavFade] = React.useState(false);
  // Bottom fade = "there's more below" affordance. Shown while the menu's
  // scroll region overflows and isn't scrolled to the end.
  const updateDrawerNavFade = React.useCallback(() => {
    const el = drawerNavRef.current;
    if (!el) return;
    setDrawerNavFade(el.scrollHeight - el.scrollTop - el.clientHeight > 8);
  }, []);
  React.useEffect(() => {
    if (!drawerOpen) return;
    const measure = window.setTimeout(updateDrawerNavFade, 0);
    window.addEventListener("resize", updateDrawerNavFade);
    return () => {
      window.clearTimeout(measure);
      window.removeEventListener("resize", updateDrawerNavFade);
    };
  }, [drawerOpen, updateDrawerNavFade]);
  const drawerId = React.useId();
  const mobileSearchId = React.useId();
  const cartCountRetryRef = React.useRef(false);
  const cartCountRequestRef = React.useRef(0);
  const cartCountAbortRef = React.useRef<AbortController | null>(null);
  const notifCountRequestRef = React.useRef(0);
  const notifCountAbortRef = React.useRef<AbortController | null>(null);
  const loadAllRequestRef = React.useRef(0);
  const loadAllAbortRef = React.useRef<AbortController | null>(null);
  const accountLoadFailedRef = React.useRef(false);

  // Animated close: play the pop-out animation, then unmount. All user
  // close paths (X, backdrop, Escape, link taps) go through closeDrawer so
  // the menu never vanishes in a single frame.
  const drawerCloseTimerRef = React.useRef<number | null>(null);
  const mobileSearchCloseTimerRef = React.useRef<number | null>(null);
  const clearDrawerCloseTimer = React.useCallback(() => {
    if (drawerCloseTimerRef.current !== null) {
      window.clearTimeout(drawerCloseTimerRef.current);
      drawerCloseTimerRef.current = null;
    }
  }, []);
  const clearMobileSearchCloseTimer = React.useCallback(() => {
    if (mobileSearchCloseTimerRef.current !== null) {
      window.clearTimeout(mobileSearchCloseTimerRef.current);
      mobileSearchCloseTimerRef.current = null;
    }
  }, []);
  const closeDrawer = React.useCallback((restoreFocus = false) => {
    if (!drawerOpen) return;
    restoreMenuFocusRef.current = restoreFocus;
    setDrawerClosing((alreadyClosing) => {
      if (alreadyClosing) return alreadyClosing;
      drawerCloseTimerRef.current = window.setTimeout(() => {
        setDrawerOpen(false);
        setDrawerClosing(false);
        drawerCloseTimerRef.current = null;
      }, 160);
      return true;
    });
  }, [drawerOpen]);
  const openDrawer = React.useCallback(() => {
    clearDrawerCloseTimer();
    setDrawerClosing(false);
    setDrawerOpen(true);
  }, [clearDrawerCloseTimer]);
  // The menu and mobile search belong to the phone header. When the window
  // crosses the desktop breakpoint they are hidden by CSS but would stay
  // open (an invisible full-screen layer, or a stale popup on the way back),
  // so close them at once as the layout swaps.
  React.useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const onChange = () => {
      clearDrawerCloseTimer();
      clearMobileSearchCloseTimer();
      restoreMenuFocusRef.current = false;
      setDrawerClosing(false);
      setDrawerOpen(false);
      setSearchClosing(false);
      setSearchOpen(false);
    };
    desktop.addEventListener("change", onChange);
    return () => desktop.removeEventListener("change", onChange);
  }, [clearDrawerCloseTimer, clearMobileSearchCloseTimer]);
  const mobileSearchTriggerRef = React.useRef<HTMLButtonElement>(null);
  const closeMobileSearch = React.useCallback((returnFocus = false) => {
    if (!searchOpen) return;
    // Escape from inside the search hands focus back to its button instead
    // of dropping it on the page.
    if (returnFocus && document.activeElement && document.getElementById(mobileSearchId)?.contains(document.activeElement)) {
      mobileSearchTriggerRef.current?.focus({ preventScroll: true });
    }
    setSearchClosing((alreadyClosing) => {
      if (alreadyClosing) return alreadyClosing;
      mobileSearchCloseTimerRef.current = window.setTimeout(() => {
        setSearchOpen(false);
        setSearchClosing(false);
        mobileSearchCloseTimerRef.current = null;
      }, 140);
      return true;
    });
  }, [searchOpen, mobileSearchId]);
  const mobileSearchPopupRef = React.useRef<HTMLDivElement>(null);
  // Both popovers close on a press anywhere else. There is deliberately no
  // full-screen layer in here; see useOutsidePress for what it did to Safari.
  useOutsidePress({
    active: drawerOpen && !drawerClosing,
    inside: [drawerRef, menuButtonRef],
    onOutsidePress: closeDrawer,
  });
  useOutsidePress({
    active: searchOpen && !searchClosing,
    inside: [mobileSearchPopupRef, mobileSearchTriggerRef],
    onOutsidePress: closeMobileSearch,
  });
  // An open menu or search keeps the header on screen with it.
  React.useEffect(() => {
    phoneHeaderRef.current?.hold(drawerOpen || searchOpen);
  }, [drawerOpen, searchOpen]);
  const openMobileSearch = React.useCallback(() => {
    clearMobileSearchCloseTimer();
    setSearchClosing(false);
    setSearchOpen(true);
  }, [clearMobileSearchCloseTimer]);
  React.useEffect(() => {
    return () => {
      clearDrawerCloseTimer();
      clearMobileSearchCloseTimer();
    };
  }, [clearDrawerCloseTimer, clearMobileSearchCloseTimer]);

  // Popover focus, matching NotificationBell: move focus onto the card when
  // it opens, close it when keyboard focus leaves (see onBlur on the panel),
  // and let Escape close via the shared key handler below. Deliberately NO
  // focus trap and NO inert/aria-hidden toggling on #main-content — this is
  // a popover, not a modal, and flipping inert on the whole page forced
  // full-page recalcs that flashed on mobile open/close/navigation.
  React.useEffect(() => {
    if (!drawerOpen) return;
    const focusTimer = window.setTimeout(() => drawerRef.current?.focus(), 0);
    return () => window.clearTimeout(focusTimer);
  }, [drawerOpen]);

  // Escape returns keyboard focus to the hamburger once the menu has
  // unmounted. Pointer-close paths deliberately do not, avoiding the
  // persistent mobile Safari focus halo reported on the menu button.
  React.useEffect(() => {
    if (drawerOpen || !restoreMenuFocusRef.current) return;
    restoreMenuFocusRef.current = false;
    menuButtonRef.current?.focus({ preventScroll: true });
  }, [drawerOpen]);

  React.useEffect(() => {
    if (!drawerOpen) return;

    const canScrollDrawer = (target: EventTarget | null) => {
      const scrollRegion = drawerRef.current?.querySelector("[data-drawer-scroll-region]");
      if (!(target instanceof Node) || !scrollRegion?.contains(target)) return false;
      // Only allow the gesture when the region actually overflows. If it
      // fits (taller PWA viewport), iOS would scroll-chain the gesture to
      // the page behind — exactly the bug this guards against.
      return scrollRegion.scrollHeight > scrollRegion.clientHeight + 1;
    };
    const preventBackgroundScroll = (event: Event) => {
      // Let two-finger pinch zoom and ctrl+wheel zoom through.
      if (typeof TouchEvent !== "undefined" && event instanceof TouchEvent && event.touches.length > 1) return;
      if (event instanceof WheelEvent && event.ctrlKey) return;
      if (!canScrollDrawer(event.target)) event.preventDefault();
    };

    document.addEventListener("wheel", preventBackgroundScroll, { passive: false });
    document.addEventListener("touchmove", preventBackgroundScroll, { passive: false });
    return () => {
      document.removeEventListener("wheel", preventBackgroundScroll);
      document.removeEventListener("touchmove", preventBackgroundScroll);
    };
  }, [drawerOpen]);

  const handleSignOut = React.useCallback(async () => {
    closeDrawer();
    await signOutWithRetry(signOut, "header");
  }, [signOut, closeDrawer]);

  // Close drawer and search on navigation (instant — new page context).
  // Clear and a selection can both leave Browse without a search term.
  // SearchBar dismisses the popup on selection. Clear keeps focus in the box.
  const lastHeaderPathRef = React.useRef(pathname);
  React.useEffect(() => {
    const pageChanged = lastHeaderPathRef.current !== pathname;
    lastHeaderPathRef.current = pathname;
    restoreMenuFocusRef.current = false;
    clearDrawerCloseTimer();
    setDrawerOpen(false);
    setDrawerClosing(false);
    if (!pageChanged && !searchTerm) return;
    clearMobileSearchCloseTimer();
    setSearchOpen(false);
    setSearchClosing(false);
  }, [pathname, searchQuery, searchTerm, clearDrawerCloseTimer, clearMobileSearchCloseTimer]);

  // Escape closes both drawer and search
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeDrawer(true);
        closeMobileSearch(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [closeDrawer, closeMobileSearch]);

  const loadCartCount = React.useCallback(async () => {
    cartCountRetryRef.current = false;
    cartCountAbortRef.current?.abort();
    const requestId = cartCountRequestRef.current + 1;
    cartCountRequestRef.current = requestId;
    const controller = new AbortController();
    cartCountAbortRef.current = controller;
    try {
      const res = await fetch("/api/cart?view=count", { headers: checkoutViewerHeaders(activeUserId), cache: "no-store", signal: controller.signal });
      if (requestId !== cartCountRequestRef.current || controller.signal.aborted) return;
      if (!res.ok) {
        cartCountRetryRef.current = res.status >= 500;
        // A lost session, denied account or viewer mismatch invalidates the badge.
        if (res.status === 401 || res.status === 403 || res.status === 409) setCartCount(null);
        return;
      }
      const data = await res.json();
      if (requestId !== cartCountRequestRef.current || controller.signal.aborted) return;
      // Leave the last count visible if this response is incomplete.
      cartCountRetryRef.current = true;
      // During a rolling deploy the previous server still returns the full cart.
      let total = data?.count;
      if (total === undefined && Array.isArray(data?.items)) {
        total = 0;
        for (const item of data.items) {
          if (!Number.isSafeInteger(item?.quantity) || item.quantity <= 0) return;
          total += item.quantity;
        }
      }
      if (Number.isSafeInteger(total) && total >= 0) {
        cartCountRetryRef.current = false;
        setCartCount(total);
      }
    } catch {
      // Keep the last verified count. A superseded read must not arm a retry.
      if (requestId === cartCountRequestRef.current && !controller.signal.aborted) {
        cartCountRetryRef.current = true;
      }
    } finally {
      if (cartCountAbortRef.current === controller) {
        cartCountAbortRef.current = null;
      }
    }
  }, [activeUserId]);

  const loadAnonymousCartCount = React.useCallback(() => {
    cartCountRetryRef.current = false;
    cartCountAbortRef.current?.abort();
    cartCountRequestRef.current += 1;
    setCartCount(anonymousCartCount());
  }, []);

  const loadNotifCount = React.useCallback(async () => {
    notifCountAbortRef.current?.abort();
    const requestId = notifCountRequestRef.current + 1;
    notifCountRequestRef.current = requestId;
    const controller = new AbortController();
    notifCountAbortRef.current = controller;
    try {
      const res = await fetch("/api/notifications", { cache: "no-store", signal: controller.signal });
      if (requestId !== notifCountRequestRef.current || controller.signal.aborted) return;
      if (!res.ok) return;
      const data = await res.json();
      if (requestId !== notifCountRequestRef.current || controller.signal.aborted) return;
      setUnreadNotifCount(data.unreadCount ?? 0);
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      // signed out or error — leave at 0
    } finally {
      if (notifCountAbortRef.current === controller) {
        notifCountAbortRef.current = null;
      }
    }
  }, []);

  const loadAll = React.useCallback(async () => {
    loadAllAbortRef.current?.abort();
    const requestId = loadAllRequestRef.current + 1;
    loadAllRequestRef.current = requestId;
    const showSignedOutState = () => {
      notifCountAbortRef.current?.abort();
      notifCountRequestRef.current += 1;
      setRole(null);
      setHasSeller(false);
      setName(null);
      setImageUrl(null);
      setAvatarImageUrl(null);
      setLoadedAccountId(null);
      loadAnonymousCartCount();
      setUnreadNotifCount(0);
    };
    // Wait for Clerk before choosing which cart to count, and never call
    // the signed-in-only /api/cart and /api/notifications for guests.
    if (!isLoaded) return;
    if (!isSignedIn) {
      showSignedOutState();
      return;
    }
    // A signed-in render without a resolved Clerk user id is not safe to bind
    // to cached account data. Wait for the identity before loading anything.
    if (!activeUserId) {
      showSignedOutState();
      setCartCount(null);
      return;
    }
    // Invalidate every request and value owned by the previous account before
    // starting the next account's /api/me request.
    cartCountAbortRef.current?.abort();
    cartCountRequestRef.current += 1;
    notifCountAbortRef.current?.abort();
    notifCountRequestRef.current += 1;
    setRole(null);
    setHasSeller(false);
    setName(null);
    setImageUrl(null);
    setAvatarImageUrl(null);
    setCartCount(null);
    setUnreadNotifCount(0);
    setLoadedAccountId(null);
    const controller = new AbortController();
    loadAllAbortRef.current = controller;
    try {
      const res = await fetch("/api/me", { cache: "no-store", signal: controller.signal });
      if (requestId !== loadAllRequestRef.current || controller.signal.aborted) return;
      if (!res.ok) {
        showSignedOutState();
        // A server hiccup, not a sign-out: try again when the tab regains
        // focus or the connection returns.
        if (res.status >= 500) accountLoadFailedRef.current = true;
        return;
      }
      accountLoadFailedRef.current = false;
      const data = await res.json().catch(() => ({ role: null, hasSeller: false }));
      if (requestId !== loadAllRequestRef.current || controller.signal.aborted) return;
      // Every account has a role; a null role means the server saw no
      // session yet, so the signed-in-only endpoints would answer 401.
      if (!data?.role) {
        showSignedOutState();
        return;
      }
      setRole(data?.role ?? null);
      setHasSeller(data?.hasSeller ?? false);
      setName(data?.name ?? null);
      setImageUrl(data?.imageUrl ?? null);
      setAvatarImageUrl(data?.avatarImageUrl ?? null);
      setLoadedAccountId(activeUserId);
      // Only fetch cart and notifications when signed in
      loadCartCount();
      loadNotifCount();
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      if (requestId !== loadAllRequestRef.current) return;
      setRole(null);
      setHasSeller(false);
      accountLoadFailedRef.current = true;
    } finally {
      if (loadAllAbortRef.current === controller) {
        loadAllAbortRef.current = null;
      }
    }
  }, [activeUserId, isLoaded, isSignedIn, loadAnonymousCartCount, loadCartCount, loadNotifCount]);

  React.useEffect(() => {
    loadAll();
  }, [loadAll]);

  // A failed account load would otherwise hide Workshop and Admin links
  // until a full reload; retry when the tab is used again or comes online.
  React.useEffect(() => {
    const retry = () => {
      if (accountLoadFailedRef.current) void loadAll();
      else if (isSignedIn && accountStateIsCurrent && cartCountRetryRef.current) void loadCartCount();
    };
    window.addEventListener("focus", retry);
    window.addEventListener("online", retry);
    return () => {
      window.removeEventListener("focus", retry);
      window.removeEventListener("online", retry);
    };
  }, [loadAll, isSignedIn, accountStateIsCurrent, loadCartCount]);

  React.useEffect(() => {
    return () => {
      loadAllAbortRef.current?.abort();
      cartCountAbortRef.current?.abort();
      notifCountAbortRef.current?.abort();
    };
  }, []);

  React.useEffect(() => {
    const onUpdated = () => {
      if (!accountStateIsCurrent) return;
      cartCountBeforeChangeRef.current = cartCountRef.current;
      if (isSignedIn) loadCartCount();
      else loadAnonymousCartCount();
      // Show the new count after an add. The cart page has its own totals.
      // Keep the listener alive across navigation so queued updates arrive.
      if (lastHeaderPathRef.current !== "/cart") phoneHeaderRef.current?.reveal();
    };
    return subscribeCartUpdated(onUpdated);
  }, [accountStateIsCurrent, isSignedIn, loadAnonymousCartCount, loadCartCount]);

  const iconButtonClass =
    "group relative inline-flex h-10 w-10 items-center justify-center rounded-full text-current transition-[background-color,scale] duration-200 ease-out [@media(hover:hover)]:hover:bg-current/10 focus:outline-none focus-visible:bg-current/10 press [&>svg]:block [&>svg]:shrink-0";
  const mobileIconButtonClass =
    "relative inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full p-2 text-current transition-[background-color,scale] duration-200 [@media(hover:hover)]:hover:bg-current/10 focus:outline-none focus-visible:bg-current/10 press [&>svg]:block [&>svg]:shrink-0";
  const navLinkClass = (href: string) => {
    const current = pathname === href || pathname.startsWith(`${href}/`);
    return `relative inline-flex py-1 text-[15px] font-medium text-current transition-[scale,opacity] duration-150 ease-out after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-0.5 after:h-[1.5px] after:origin-left after:bg-current after:transition-transform after:duration-300 after:ease-[cubic-bezier(0.2,0.7,0.2,1)] hover:after:scale-x-100 active:opacity-70 press ${
      current ? "after:scale-x-100" : "after:scale-x-0"
    }`;
  };
  const navLinkCurrent = (href: string) => (pathname === href ? ("page" as const) : undefined);

  return (
    <PhoneHeaderFrame enabled={pinned} pathname={pathname} controlsRef={phoneHeaderRef}>
    <header
      data-header-state={clear ? "clear" : "frosted"}
      className={`relative ${isHome ? "lg:fixed" : pinned ? "lg:sticky" : ""} isolate inset-x-0 top-0 z-[50] bg-[#EFEAE0] pt-[env(safe-area-inset-top)] shadow-[0_13px_18px_-10px_rgba(44,31,26,0.32)] lg:bg-transparent lg:shadow-none ${
        isHome && headerAnimates ? "transition-colors duration-200 ease-out" : ""
      } ${
        clear
          ? "text-neutral-900 lg:text-[#F5EFE6] lg:[&_a:focus-visible]:outline-[#F5EFE6] lg:[&_button:focus-visible]:outline-[#F5EFE6]"
          : "text-neutral-900"
      }`}
    >
      <SearchParamsListener onChange={setSearchQuery} />
      {/* The photo's dark readability fade belongs to the scrolling hero,
          not this viewport-attached layer. Safari extends fixed/sticky edge
          paint into its native toolbar, even when that paint later fades. */}
      {/* Frosted paper lives on its own layer: a backdrop-filter on the
          header itself would trap the menu's fixed card inside the
          header's box. On the homepage it fades in as soon as scrolling
          starts. Below lg the header is solid instead, and its shadow
          must not reach above it: the cream there would show a seam. */}
      <span
        aria-hidden="true"
        data-header-frost
        className={`pointer-events-none absolute inset-0 -z-10 hidden bg-[#F7F5F0]/85 shadow-[0_1px_0_rgba(44,31,26,0.12)] lg:block ${
          isHome && headerAnimates ? "transition-opacity duration-200 ease-out" : ""
        } ${clear ? "opacity-0" : "opacity-100 backdrop-blur-xl backdrop-saturate-150"}`}
      />
      <nav
        aria-label="Main navigation"
        className="mx-auto flex max-w-[1600px] items-center gap-2 px-3 py-2.5 sm:px-6 lg:gap-5 lg:px-8 lg:py-3 xl:gap-6"
      >
        {/* Logo: one mask so its color can follow the header from cream over
            the photo (lg up) to espresso on paper. */}
        <Link
          href="/"
          className="flex min-h-[44px] shrink-0 items-center"
          aria-label="Grainline home"
        >
          <span
            aria-hidden="true"
            data-site-logo-mark
            className={`logo-mark block h-5 w-[92px] ${isHome && headerAnimates ? "transition-[background-color] duration-200" : ""} min-[360px]:h-6 min-[360px]:w-[111px] sm:h-7 sm:w-[129px] lg:h-8 lg:w-[148px] ${
              clear ? "bg-[#2C1F1A] lg:bg-[#E5DFD2]" : "bg-[#2C1F1A]"
            }`}
          />
        </Link>

        {/* ── Desktop (lg+): search, nav, tools ─────────────────────────── */}
        <div className="hidden min-w-0 flex-1 items-center gap-5 lg:flex xl:gap-7">
          <span data-header-search-slot className="flex min-w-[240px] max-w-[820px] flex-1">
            <SearchBar tone={clear ? "glass" : "solid"} />
          </span>

          <div data-header-nav className="flex shrink-0 items-center gap-6">
            <Link href="/browse" aria-current={navLinkCurrent("/browse")} className={navLinkClass("/browse")}>
              Browse
            </Link>
            <Link href="/blog" aria-current={navLinkCurrent("/blog")} className={navLinkClass("/blog")}>
              Blog
            </Link>
            <Link href="/commission" aria-current={navLinkCurrent("/commission")} className={navLinkClass("/commission")}>
              Commission Room
            </Link>
            {/* From xl up: at lg there isn't room beside the search box. */}
            <Link href="/map" aria-current={navLinkCurrent("/map")} className={navLinkClass("/map").replace("relative inline-flex", "relative hidden xl:inline-flex")}>
              Map
            </Link>
          </div>

          <div data-header-actions className="ml-auto flex shrink-0 items-center gap-2">
            {/* Reserve both signed-in action cells before Clerk resolves so
                the search and cart never jump when the icons appear. */}
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center">
              <Show when="signed-in">
                <NotificationBell key={activeUserId ?? "signed-out"} initialUnreadCount={0} refreshMessageList />
              </Show>
            </span>

            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center">
              <Show when="signed-in">
                <MessageIconLink key={activeUserId ?? "signed-out"} href={messagesHref} />
              </Show>
            </span>

            {/* Cart — always visible; signed-out users see sign-in prompt on /cart */}
            <Link href="/cart" className={iconButtonClass} aria-label={cartLabel} data-cart-target="" onPointerUp={(event) => event.currentTarget.blur()}>
              <ShoppingBag size={22} />
              <IconHoverTip label="Cart" />
              {visibleCartCount != null && visibleCartCount > 0 && (
                <span key={cartBumpCount} className={`absolute -top-1 -right-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-medium leading-none text-white${cartBumpCount > 0 ? " badge-bump" : ""}`}>
                  {visibleCartCount}
                </span>
              )}
            </Link>

            {/* Keep one stable auth slot while Clerk resolves. Without the
                reserved width, the late Sign in pill shifted the cart and
                search after first paint on every signed-out desktop load. */}
            {/* Signed in, the avatar sits one even step after the cart. The
                wider slot is only held for the signed-out Sign in pill. */}
            <span className={`inline-flex shrink-0 justify-end ${isLoaded && !isSignedIn ? "w-[84px] pl-1" : "w-10"}`}>
              <Show
                when="signed-in"
                fallback={
                  isLoaded ? (
                    <Link
                      href={signInHref}
                      className="inline-flex h-10 items-center whitespace-nowrap rounded-full border border-current/35 px-4 text-sm font-medium text-current transition-[background-color,border-color,scale] duration-200 hover:bg-current/10 press"
                    >
                      Sign in
                    </Link>
                  ) : null
                }
              >
                <UserAvatarMenu
                  key={activeUserId ?? "signed-out"}
                  name={accountStateIsCurrent ? name : null}
                  imageUrl={accountStateIsCurrent ? imageUrl : null}
                  avatarImageUrl={accountStateIsCurrent ? avatarImageUrl : null}
                  role={accountStateIsCurrent ? role : null}
                  hasSeller={accountStateIsCurrent ? hasSeller : false}
                />
              </Show>
            </span>
          </div>
        </div>

        {/* ── Mobile/tablet right: bell | search | cart | menu (< lg) ───── */}
        <div className="ml-auto flex items-center gap-0.5 lg:hidden">
          {/* Clerk resolves after first paint. Keeping this conditional item at
              the row's left edge prevents it from shifting search/cart/menu. */}
          <Show when="signed-in">
            <span className="inline-flex items-center justify-center min-h-[44px] min-w-[44px]">
              <NotificationBell
                key={activeUserId ?? "signed-out"}
                initialUnreadCount={visibleUnreadNotifCount}
              />
            </span>
          </Show>

          {/* Search toggle */}
          <button
            ref={mobileSearchTriggerRef}
            onClick={() => {
              if (searchOpen) closeMobileSearch();
              else openMobileSearch();
            }}
            aria-label={searchOpen ? "Close search" : "Search"}
            aria-expanded={searchOpen}
            aria-controls={mobileSearchId}
            onPointerUp={(event) => event.currentTarget.blur()}
            className={`${mobileIconButtonClass} ${searchOpen && !searchClosing ? "bg-current/10" : ""}`}
          >
            {searchOpen ? <X size={20} /> : <Search size={20} />}
          </button>

          {/* Cart — always visible. Two-layer structure mirrors
              NotificationBell + MessageIconLink: outer Link is the 44×44
              tap target, inner span is the 40×40 visible hover circle.
              Badge is positioned -top-1 -right-1 on the inner span (NOT
              the outer Link) so all three mobile badges sit at the same
              vertical position in the header row. */}
          <Link
            href="/cart"
            className="group/cart inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full focus:outline-none"
            aria-label={cartLabel}
            data-cart-target=""
            onPointerUp={(event) => event.currentTarget.blur()}
          >
            <span className="relative inline-flex h-10 w-10 items-center justify-center rounded-full text-current transition-[background-color,scale] duration-200 [@media(hover:hover)]:group-hover/cart:bg-current/10 group-focus-visible/cart:bg-current/10 motion-safe:group-active/cart:scale-[var(--press,0.92)] [&>svg]:block [&>svg]:shrink-0">
              <ShoppingBag size={20} />
              {visibleCartCount != null && visibleCartCount > 0 && (
                <span key={cartBumpCount} className={`absolute -top-1 -right-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-medium leading-none text-white${cartBumpCount > 0 ? " badge-bump" : ""}`}>
                  {visibleCartCount}
                </span>
              )}
            </span>
          </Link>

          {/* Hamburger */}
          <button
            ref={menuButtonRef}
            onClick={() => (drawerOpen && !drawerClosing ? closeDrawer() : openDrawer())}
            aria-label={drawerOpen && !drawerClosing ? "Close menu" : "Open menu"}
            aria-expanded={drawerOpen}
            aria-haspopup="dialog"
            aria-controls={drawerOpen ? drawerId : undefined}
            onPointerUp={(event) => event.currentTarget.blur()}
            className={mobileIconButtonClass}
          >
            <Menu size={24} />
            <MobileMenuUnreadDot />
          </button>
        </div>
      </nav>

      {/* ── Mobile search dropdown ─────────────────────────────────────── */}
      {searchOpen && (
        <>
          <div
            id={mobileSearchId}
            ref={mobileSearchPopupRef}
            data-mobile-search-popup
            className={`absolute left-3 right-3 top-[calc(100%+0.5rem)] z-50 lg:hidden motion-reduce:animate-none sm:left-6 sm:right-6 ${
              searchClosing ? "animate-search-pop-out pointer-events-none" : "animate-search-pop-in"
            }`}
          >
            <SearchBar autoFocus tone="solid" onNavigate={closeMobileSearch} />
          </div>
        </>
      )}

      {/* ── Mobile drawer ─────────────────────────────────────────────── */}
      {drawerOpen && (
        <>
          {/* Panel — floating card anchored top-right, sized to content */}
          <div
            id={drawerId}
            ref={drawerRef}
            role="dialog"
            aria-label="Menu"
            tabIndex={-1}
            onBlur={(e) => {
              // Close when keyboard focus leaves the popover (popover
              // pattern). relatedTarget is null for pointer taps on
              // non-focusable areas — useOutsidePress handles those.
              if (
                e.relatedTarget instanceof Node &&
                drawerRef.current &&
                !drawerRef.current.contains(e.relatedTarget)
              ) {
                closeDrawer();
              }
            }}
            className={`fixed right-3 top-[calc(var(--site-header-h)+0.375rem+env(safe-area-inset-top))] z-[1001] flex w-64 max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-var(--site-header-h)-1.5rem-env(safe-area-inset-top))] flex-col overflow-hidden overscroll-contain rounded-2xl bg-white text-neutral-900 popover-shadow outline-none motion-reduce:animate-none ${
              drawerClosing ? "animate-menu-out pointer-events-none" : "animate-menu-in"
            }`}
          >
            {/* Slim header row — no logo (it's already in the site header
                next to the hamburger); saves height so more menu rows are
                visible before scrolling. */}
            <div
              className="flex items-center justify-between border-b border-[#2C1F1A]/[0.08] py-1 pl-5 pr-2"
            >
              <span className="text-sm font-semibold">
                Menu
              </span>
              <button
                // detail is 0 for a keyboard press: return focus to the hamburger.
                onClick={(event) => closeDrawer(event.detail === 0)}
                aria-label="Close menu"
                className="relative z-[60] inline-flex h-10 w-10 items-center justify-center rounded-full text-neutral-600 hover:bg-black/10"
              >
                <X size={18} />
              </button>
            </div>

            {/* Nav links */}
            <div className="relative flex min-h-0 flex-1 flex-col">
              <nav
                ref={drawerNavRef}
                aria-label="Site"
                data-drawer-scroll-region
                onScroll={updateDrawerNavFade}
                className="scrollbar-hidden flex-1 overflow-y-auto overscroll-contain px-2 py-3"
              >
                <div className={`px-3 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider ${drawerSectionText}`}>
                  Explore
                </div>
                <Link
                  href="/browse"
                  className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] text-neutral-800 ${drawerItemHover}`}
                  onClick={() => closeDrawer()}
                >
                  <Search size={18} className={drawerIconText} />
                  Browse
                </Link>
                <Link
                  href="/blog"
                  className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] text-neutral-800 ${drawerItemHover}`}
                  onClick={() => closeDrawer()}
                >
                  <BookOpen size={18} className={drawerIconText} />
                  Blog
                </Link>
                <Link
                  href="/commission"
                  className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] text-neutral-800 ${drawerItemHover}`}
                  onClick={() => closeDrawer()}
                >
                  <Commission size={18} className={drawerIconText} />
                  Commission Room
                </Link>

                <Link
                  href="/map"
                  className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] text-neutral-800 ${drawerItemHover}`}
                  onClick={() => closeDrawer()}
                >
                  <MapPin size={18} className={drawerIconText} />
                  Map
                </Link>

                <Show when="signed-in">
                  <div className={`px-3 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider ${drawerSectionText}`}>
                    Your account
                  </div>

                  <Link
                    href="/account"
                    className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] text-neutral-800 ${drawerItemHover}`}
                    onClick={() => closeDrawer()}
                  >
                    <User size={18} className={drawerIconText} />
                    My Account
                  </Link>

                  <Link
                    href="/account/orders"
                    className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] text-neutral-800 ${drawerItemHover}`}
                    onClick={() => closeDrawer()}
                  >
                    <Package size={18} className={drawerIconText} />
                    Orders
                  </Link>

                  {/* Messages — single Link wrapping icon + text */}
                  <Link
                    href={messagesHref}
                    className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] text-neutral-800 ${drawerItemHover}`}
                    onClick={() => closeDrawer()}
                  >
                    <MessageCircle size={18} className={drawerIconText} />
                    Messages
                    <MobileMenuUnreadCount />
                  </Link>

                  {/* Feed */}
                  <Link
                    href="/account/feed"
                    className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] text-neutral-800 ${drawerItemHover}`}
                    onClick={() => closeDrawer()}
                  >
                    <Rss size={18} className={drawerIconText} />
                    Your Feed
                  </Link>

                  {/* Workshop — only for sellers; Start Selling otherwise */}
                  {hasSeller ? (
                    <Link
                      href="/dashboard"
                      className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] text-neutral-800 ${drawerItemHover}`}
                      onClick={() => closeDrawer()}
                    >
                      <Store size={18} className={drawerIconText} />
                      Workshop
                    </Link>
                  ) : (
                    <Link
                      href="/dashboard"
                      className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] font-medium text-neutral-900 ${drawerItemHover}`}
                      onClick={() => closeDrawer()}
                    >
                      <Store size={18} className={drawerIconText} />
                      Start Selling
                    </Link>
                  )}

                  {/* Admin (role-gated) */}
                  {(role === "EMPLOYEE" || role === "ADMIN") && (
                    <Link
                      href="/admin"
                      className={`flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2.5 text-[15px] text-neutral-800 ${drawerItemHover}`}
                      onClick={() => closeDrawer()}
                    >
                      <Shield size={18} className={drawerIconText} />
                      Admin
                    </Link>
                  )}
                </Show>

                <Show when="signed-out">
                  <div className="px-3 pt-4">
                    <Link
                      href={signInHref}
                      className="flex min-h-[44px] items-center justify-center rounded-full bg-[#2C1F1A] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#3A2A24] transition-colors"
                      onClick={() => closeDrawer()}
                    >
                      Sign in
                    </Link>
                  </div>
                </Show>
              </nav>
              {drawerNavFade && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#F7F5F0] via-[#F7F5F0]/75 to-transparent"
                />
              )}
            </div>

            {/* Avatar + inline actions at bottom — no dropdown to avoid overflow-hidden clipping */}
            <Show when="signed-in">
              <div
                className="border-t border-stone-200/60 bg-white px-3 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
              >
                {/* Avatar + name row — display only */}
                <div className="flex items-center gap-3 px-3 py-2">
                  <div className={`flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full shadow-sm ring-1 ring-black/25 ${(avatarImageUrl ?? imageUrl) ? "bg-neutral-200" : "bg-[#2C1F1A]"}`}>
                    {(avatarImageUrl ?? imageUrl) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={avatarImageUrl ?? imageUrl ?? ""}
                        alt={name ?? ""}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="text-sm font-semibold text-[#FBF8F3] select-none">
                        {avatarInitial(name, "A")}
                      </span>
                    )}
                  </div>
                  <span className="truncate text-sm font-medium text-neutral-800">{name ?? "Account"}</span>
                </div>

                {/* Sign Out */}
                <button
                  type="button"
                  onClick={() => {
                    void handleSignOut();
                  }}
                  className="flex min-h-[44px] w-full items-center rounded-md px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
                >
                  Sign out
                </button>
              </div>
            </Show>
          </div>
        </>
      )}
    </header>
    </PhoneHeaderFrame>
  );
}

// Phones have no envelope icon in the header, so unread messages show as a
// dot on the menu button and a count on the menu's Messages row.
function MobileMenuUnreadDot() {
  const count = useSharedUnreadMessageCount();
  if (!count) return null;
  return (
    <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full bg-red-600 ring-2 ring-[#F7F5F0]">
      <span className="sr-only">{`${count} unread message${count === 1 ? "" : "s"}`}</span>
    </span>
  );
}

function MobileMenuUnreadCount() {
  const count = useSharedUnreadMessageCount();
  if (!count) return null;
  return (
    <span className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-[11px] font-medium text-white">
      <span className="sr-only">{count} unread</span>
      <span aria-hidden="true">{count}</span>
    </span>
  );
}
