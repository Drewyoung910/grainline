"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import type { NotificationType } from "@prisma/client";
import {
  Bell,
  Package,
  MessageCircle,
  Heart,
  BookOpen,
  Commission,
  CustomWork,
  AlertTriangle,
  CheckCircle,
  XCircle,
  Star,
  User,
} from "@/components/icons";
import { safeNotificationPath } from "@/lib/notificationLinks";
import IconHoverTip from "@/components/IconHoverTip";
import { truncateText } from "@/lib/sanitize";
import { presentNotificationText } from "@/lib/notificationText";
import { useOutsidePress } from "@/hooks/useOutsidePress";

type NotificationItem = {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  link: string | null;
  read: boolean;
  createdAt: string;
};

// Matches the `md` breakpoint where the list stops being a phone card.
const isPhoneWidth = () => window.innerWidth < 768;

const NOTIFICATION_CHANNEL = "grainline:notifications";
const MAX_NOTIFICATION_ITEMS = 20;
const MAX_UNREAD_COUNT = 999;

// accountId is the signed-in account that made the change. A request can
// finish after the browser has switched accounts; its message must not touch
// the new account's bell.
export type NotificationSyncMessage =
  | { type: "all-read"; sourceId: string; accountId: string | null }
  | { type: "read"; id: string; sourceId: string; accountId: string | null };

export function broadcastNotificationSync(message: NotificationSyncMessage) {
  if (typeof window === "undefined" || !("BroadcastChannel" in window)) return;
  const channel = new BroadcastChannel(NOTIFICATION_CHANNEL);
  channel.postMessage(message);
  channel.close();
}

function createNotificationSyncSourceId() {
  // React.useId() is deterministic and can repeat in the same component
  // position across tabs. This token must instead identify one mounted bell so
  // other tabs still consume its BroadcastChannel event.
  return globalThis.crypto?.randomUUID?.()
    ?? `notification-bell-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function typeIcon(type: NotificationType) {
  switch (type) {
    case "NEW_ORDER":
    case "ORDER_SHIPPED":
    case "ORDER_DELIVERED":
      return { Icon: Package, color: "text-green-600" };
    case "NEW_MESSAGE":
    case "CASE_MESSAGE":
      return { Icon: MessageCircle, color: "text-blue-600" };
    case "NEW_FAVORITE":
      return { Icon: Heart, color: "text-red-500" };
    case "CUSTOM_ORDER_REQUEST":
    case "CUSTOM_ORDER_LINK":
      return { Icon: CustomWork, color: "text-neutral-600" };
    case "CASE_RESOLVED":
    case "REFUND_ISSUED":
      return { Icon: CheckCircle, color: "text-green-700" };
    case "CASE_OPENED":
    case "ACCOUNT_WARNING":
    case "LISTING_FLAGGED_BY_USER":
    case "PAYMENT_DISPUTE":
      return { Icon: AlertTriangle, color: "text-amber-500" };
    case "VERIFICATION_APPROVED":
      return { Icon: CheckCircle, color: "text-green-600" };
    case "VERIFICATION_REJECTED":
    case "PAYOUT_FAILED":
      return { Icon: XCircle, color: "text-red-500" };
    case "BACK_IN_STOCK":
    case "LOW_STOCK":
      return { Icon: Bell, color: "text-neutral-500" };
    case "NEW_REVIEW":
      return { Icon: Star, color: "text-amber-500" };
    case "NEW_BLOG_COMMENT":
    case "BLOG_COMMENT_REPLY":
    case "FOLLOWED_MAKER_NEW_BLOG":
      return { Icon: BookOpen, color: "text-neutral-500" };
    case "NEW_FOLLOWER":
      return { Icon: User, color: "text-neutral-500" };
    case "FOLLOWED_MAKER_NEW_LISTING":
    case "SELLER_BROADCAST":
      return { Icon: Bell, color: "text-teal-600" };
    case "COMMISSION_INTEREST":
      return { Icon: Commission, color: "text-teal-600" };
    case "LISTING_APPROVED":
      return { Icon: CheckCircle, color: "text-green-600" };
    case "LISTING_REJECTED":
      return { Icon: XCircle, color: "text-red-500" };
    default:
      return { Icon: Bell, color: "text-neutral-500" };
  }
}

function isNotificationItem(value: unknown): value is NotificationItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<NotificationItem>;
  return (
    typeof item.id === "string" &&
    typeof item.type === "string" &&
    typeof item.title === "string" &&
    typeof item.body === "string" &&
    (typeof item.link === "string" || item.link === null) &&
    typeof item.read === "boolean" &&
    typeof item.createdAt === "string"
  );
}

function normalizeNotificationsResponse(data: unknown) {
  const payload = data && typeof data === "object"
    ? (data as { notifications?: unknown; unreadCount?: unknown })
    : {};
  const notifications = Array.isArray(payload.notifications)
    ? payload.notifications.filter(isNotificationItem).slice(0, MAX_NOTIFICATION_ITEMS)
    : [];
  const unreadCount =
    typeof payload.unreadCount === "number" && Number.isFinite(payload.unreadCount)
      ? Math.max(0, Math.min(MAX_UNREAD_COUNT, Math.floor(payload.unreadCount)))
      : 0;
  return { notifications, unreadCount };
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
  return `${days}d ago`;
}

export default function NotificationBell({
  initialUnreadCount,
  overlay = false,
}: {
  initialUnreadCount: number;
  overlay?: boolean;
}) {
  const { isLoaded, isSignedIn, user } = useUser();
  const activeUserId = isSignedIn ? user?.id ?? null : null;
  const activeUserIdRef = React.useRef(activeUserId);
  React.useEffect(() => { activeUserIdRef.current = activeUserId; }, [activeUserId]);
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [closing, setClosing] = React.useState(false);
  // Animated close, matching the mobile menu: play the pop-out animation,
  // then unmount, so the dropdown never vanishes in a single frame.
  const closeTimerRef = React.useRef<number | null>(null);
  const initialUnreadCountRef = React.useRef(initialUnreadCount);
  // The server-rendered count belongs to the first account this bell shows.
  // After a switch, start from 0 until that account's own read arrives.
  const initialCountAccountRef = React.useRef<string | null | undefined>(undefined);
  const closeDropdown = React.useCallback(() => {
    if (!open) return;
    setClosing((alreadyClosing) => {
      if (alreadyClosing) return alreadyClosing;
      closeTimerRef.current = window.setTimeout(() => {
        setOpen(false);
        setClosing(false);
        closeTimerRef.current = null;
      }, 160);
      return true;
    });
  }, [open]);
  React.useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      abortRef.current?.abort();
      requestRef.current += 1;
    };
  }, []);
  // The header shows a different bell above and below the desktop
  // breakpoint; close this one's list when the layout swaps so it can't stay
  // open, hidden, and come back stale.
  React.useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const onChange = () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      // Don't hand focus to a bell the new layout hides.
      restoreFocusRef.current = false;
      setOpen(false);
      setClosing(false);
    };
    desktop.addEventListener("change", onChange);
    return () => desktop.removeEventListener("change", onChange);
  }, []);
  const [notifications, setNotifications] = React.useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = React.useState(initialUnreadCount);
  const [loaded, setLoaded] = React.useState(false);
  // First load failed: show a retry instead of an endless "Loading…".
  const [loadFailed, setLoadFailed] = React.useState(false);
  const dropdownId = React.useId();
  const [syncSourceId] = React.useState(createNotificationSyncSourceId);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const dropdownRef = React.useRef<HTMLDivElement>(null);
  const restoreFocusRef = React.useRef(false);
  const requestRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);

  const fetchNotifications = React.useCallback(async () => {
    if (!isLoaded || !activeUserId) return;
    abortRef.current?.abort();
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/notifications", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (requestId !== requestRef.current || controller.signal.aborted) return;
      if (!res.ok) {
        setLoadFailed(true);
        return;
      }
      const data = await res.json();
      if (requestId !== requestRef.current || controller.signal.aborted) return;
      const normalized = normalizeNotificationsResponse(data);
      setNotifications(normalized.notifications);
      setUnreadCount(normalized.unreadCount);
      setLoaded(true);
      setLoadFailed(false);
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      setLoadFailed(true);
      // Polling failures are transient; preserve the last current-account view.
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [activeUserId, isLoaded]);

  React.useEffect(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    abortRef.current?.abort();
    requestRef.current += 1;
    restoreFocusRef.current = false;
    setOpen(false);
    setClosing(false);
    setNotifications([]);
    let resetCount = 0;
    if (activeUserId && initialCountAccountRef.current === undefined) {
      initialCountAccountRef.current = activeUserId;
      resetCount = initialUnreadCountRef.current;
    }
    setUnreadCount(resetCount);
    setLoaded(false);
    setLoadFailed(false);
  }, [activeUserId]);

  React.useEffect(() => {
    if (!open || closing) return;
    const timer = window.setTimeout(() => dropdownRef.current?.focus({ preventScroll: true }), 0);
    return () => window.clearTimeout(timer);
  }, [closing, open]);

  React.useEffect(() => {
    if (open || !restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    triggerRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Toggle dropdown + load
  const handleOpen = React.useCallback(() => {
    if (open) {
      closeDropdown();
      return;
    }
    setClosing(false);
    setOpen(true);
    if (!loaded) fetchNotifications();
  }, [open, closeDropdown, loaded, fetchNotifications]);

  // Fetch on mount to populate unread count immediately
  React.useEffect(() => {
    if (!isLoaded || !activeUserId) return;
    if (!loaded) fetchNotifications();
  }, [activeUserId, loaded, fetchNotifications, isLoaded]);

  React.useEffect(() => {
    if (!("BroadcastChannel" in window)) return;

    const channel = new BroadcastChannel(NOTIFICATION_CHANNEL);
    channel.onmessage = (event: MessageEvent<NotificationSyncMessage>) => {
      const message = event.data;
      // BroadcastChannel delivers to other channel objects in this same tab as
      // well as other tabs. The clicking bell already updated optimistically;
      // ignore its own broadcast so one unread row cannot decrement twice.
      if (!message || message.sourceId === syncSourceId) return;
      // A message with no account (sent before the sender knew who was signed
      // in) can't be matched to this bell's account, so it is ignored.
      if (!message.accountId || message.accountId !== activeUserIdRef.current) return;
      if (message.type === "all-read") {
        setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
        setUnreadCount(0);
      } else if (message.type === "read") {
        setNotifications((prev) =>
          prev.map((n) => (n.id === message.id ? { ...n, read: true } : n))
        );
        // A server-rendered notifications page can broadcast the same id after
        // another tab already marked it read. Refresh the owner summary instead
        // of blindly decrementing so repeated delivery stays idempotent.
        void fetchNotifications();
      }
    };

    return () => channel.close();
  }, [fetchNotifications, syncSourceId]);

  // Smart polling: adapts interval based on user activity and tab visibility.
  // Active + recent activity: 60s. Idle > 5min: 5min. Background tab: 15min.
  // Idle > 30min: stop entirely. Resume on activity or tab focus: immediate fetch.
  const lastActivityRef = React.useRef(Date.now());
  const pollingStopped = React.useRef(false);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // Restart polling — called when activity resumes after a stop
  const restartPolling = React.useCallback(() => {
    if (!pollingStopped.current) return;
    pollingStopped.current = false;
    fetchNotifications();
    // schedulePoll is defined in the effect below and called via ref
    schedulePollRef.current?.();
  }, [fetchNotifications]);

  const schedulePollRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    const onActivity = () => {
      const now = Date.now();
      // Throttle: only update if > 10 seconds since last recorded activity
      if (now - lastActivityRef.current > 10_000) {
        lastActivityRef.current = now;
        // If polling was stopped due to 30min idle, restart it
        if (pollingStopped.current) {
          restartPolling();
        }
      }
    };
    window.addEventListener("mousemove", onActivity, { passive: true });
    window.addEventListener("keydown", onActivity, { passive: true });
    window.addEventListener("click", onActivity, { passive: true });
    return () => {
      window.removeEventListener("mousemove", onActivity);
      window.removeEventListener("keydown", onActivity);
      window.removeEventListener("click", onActivity);
    };
  }, [restartPolling]);

  React.useEffect(() => {
    if (!isLoaded || !activeUserId) return;

    function getInterval(): number | null {
      if (document.visibilityState === "hidden") return 15 * 60 * 1000; // 15 min
      const idleMs = Date.now() - lastActivityRef.current;
      if (idleMs > 30 * 60 * 1000) return null; // > 30 min: stop polling
      if (idleMs > 5 * 60 * 1000) return 5 * 60 * 1000; // > 5 min: 5 min
      return 60 * 1000; // active: 60 seconds
    }

    function schedulePoll() {
      const interval = getInterval();
      if (interval === null) {
        // Stop polling — will be restarted by activity listener or visibility change
        pollingStopped.current = true;
        return;
      }
      pollingStopped.current = false;
      timerRef.current = setTimeout(() => {
        fetchNotifications();
        schedulePoll();
      }, interval);
    }

    schedulePollRef.current = schedulePoll;
    schedulePoll();

    // Tab refocused: immediate fetch + reschedule
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        lastActivityRef.current = Date.now();
        fetchNotifications();
        if (timerRef.current) clearTimeout(timerRef.current);
        schedulePoll();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activeUserId, isLoaded, fetchNotifications]);

  // Close on Escape
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open) {
        restoreFocusRef.current = true;
        closeDropdown();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [closeDropdown, open]);

  // On phones the press that closes the list is used up, so it can't also open
  // the photo or link behind it.
  useOutsidePress({
    active: open && !closing,
    inside: [containerRef],
    onOutsidePress: closeDropdown,
    when: isPhoneWidth,
  });

  // Close on outside click
  React.useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeDropdown();
      }
    };
    if (open) document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open, closeDropdown]);

  React.useEffect(() => {
    if (!open) return;
    const onFocusIn = (e: FocusEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeDropdown();
      }
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [open, closeDropdown]);

  // Reading a thread or marking notifications read elsewhere changes the
  // count: refresh shortly after each page change instead of waiting for the
  // next poll.
  const badgePathname = usePathname();
  const lastBadgePathRef = React.useRef(badgePathname);
  React.useEffect(() => {
    if (lastBadgePathRef.current === badgePathname) return;
    lastBadgePathRef.current = badgePathname;
    if (!isLoaded || !activeUserId) return;
    const timer = window.setTimeout(() => { void fetchNotifications(); }, 700);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [badgePathname]);

  const markAllRead = async () => {
    const requestAccountId = activeUserId;
    const previousNotifications = notifications;
    const previousUnreadCount = unreadCount;
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnreadCount(0);
    try {
      const res = await fetch("/api/notifications/read-all", { method: "POST" });
      if (!res.ok) throw new Error("Failed to mark notifications read");
      broadcastNotificationSync({ type: "all-read", sourceId: syncSourceId, accountId: requestAccountId });
    } catch {
      // Another account may be signed in by now; don't restore this one's rows.
      if (activeUserIdRef.current !== requestAccountId) return;
      setNotifications(previousNotifications);
      setUnreadCount(previousUnreadCount);
    }
  };

  const markRead = (n: NotificationItem) => {
    const requestAccountId = activeUserId;
    const path = safeNotificationPath(n.link);
    if (!n.read) {
      setNotifications((prev) =>
        prev.map((x) => (x.id === n.id ? { ...x, read: true } : x))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      // The receipt is saved in the background and never decides where the
      // visitor goes. If it fails, only this one notification turns unread
      // again; other notifications marked read meanwhile stay read.
      void fetch(`/api/notifications/${n.id}/read`, { method: "POST" })
        .then((res) => {
          if (!res.ok) throw new Error("Failed to mark notification read");
          broadcastNotificationSync({ type: "read", id: n.id, sourceId: syncSourceId, accountId: requestAccountId });
        })
        .catch(() => {
          if (activeUserIdRef.current !== requestAccountId) return;
          setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, read: false } : x)));
          setUnreadCount((c) => c + 1);
        });
    }
    if (path) {
      closeDropdown();
      router.push(path);
    }
  };

  const notificationSurfaceClass = overlay
    ? "border border-white/30 bg-[#F7F5F0]/58 backdrop-blur-xl"
    : "bg-white";
  const notificationHeaderClass = overlay
    ? "border-b border-[#2C1F1A]/[0.12] bg-[#EFEAE0]/30"
    : "border-b border-[#2C1F1A]/[0.08]";
  const notificationDividerClass = overlay
    ? "divide-[#2C1F1A]/10"
    : "divide-neutral-100";
  const notificationRowHoverClass = overlay
    ? "hover:bg-white/20"
    : "hover:bg-[#F7F5F0]";
  const notificationRowShapeClass = overlay ? "rounded-none" : "";
  const notificationMutedTextClass = overlay
    ? "text-neutral-800"
    : "text-neutral-500";
  const notificationFooterClass = overlay
    ? "border-t border-[#2C1F1A]/10"
    : "border-t border-neutral-100";

  return (
    <div className="relative flex" ref={containerRef}>
      <button
        ref={triggerRef}
        onClick={handleOpen}
        className={`group relative inline-flex h-10 w-10 items-center justify-center rounded-full text-current transition-[background-color,scale] duration-200 ease-out [@media(hover:hover)]:hover:bg-current/10 focus:outline-none focus-visible:bg-current/10 motion-safe:active:scale-[0.92] ${open && !closing ? "bg-current/10" : ""}`}
        aria-label="Notifications"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? dropdownId : undefined}
      >
        <Bell size={22} />
        {!open && <IconHoverTip label="Notifications" />}
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-medium leading-none text-white">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <>
          <div
            ref={dropdownRef}
            id={dropdownId}
            role="dialog"
            aria-label="Notifications"
            tabIndex={-1}
            data-home-notification-surface={overlay ? "true" : undefined}
            className={`scrollbar-hidden fixed right-3 top-[calc(var(--site-header-h)+0.375rem+env(safe-area-inset-top))] md:absolute md:right-0 md:top-8 z-50 w-80 max-w-[calc(100vw-1.5rem)] overflow-y-auto max-h-[70dvh] rounded-2xl text-neutral-900 popover-shadow motion-reduce:animate-none ${notificationSurfaceClass} ${
              closing ? "animate-menu-out pointer-events-none" : "animate-menu-in"
            }`}
          >
          {/* Header */}
          <div className={`flex items-center justify-between px-4 py-3 ${notificationHeaderClass}`}>
            <span className="text-sm font-semibold">Notifications</span>
            <button
              onClick={markAllRead}
              className={`text-xs underline hover:text-neutral-900 ${notificationMutedTextClass}`}
            >
              Mark all as read
            </button>
          </div>

          {/* List */}
          <ul className={`divide-y ${notificationDividerClass}`}>
            {!loaded && loadFailed ? (
              <li className={`px-4 py-6 text-center text-sm ${notificationMutedTextClass}`}>
                Couldn&apos;t load notifications.{" "}
                <button type="button" onClick={() => { setLoadFailed(false); void fetchNotifications(); }} className="font-medium text-neutral-800 underline underline-offset-4">
                  Try again
                </button>
              </li>
            ) : !loaded ? (
              <li className={`px-4 py-6 text-center text-sm ${notificationMutedTextClass}`}>Loading…</li>
            ) : notifications.length === 0 ? (
              <li className={`px-4 py-6 text-center text-sm ${notificationMutedTextClass}`}>
                No notifications yet
              </li>
            ) : (
              notifications.map((n) => {
                const { Icon, color } = typeIcon(n.type);
                return (
                  <li key={n.id}>
                    <button
                      onClick={() => markRead(n)}
                      className={`w-full text-left flex gap-3 px-4 py-3 ${notificationRowShapeClass} ${notificationRowHoverClass}`}
                    >
                      <Icon size={16} className={`mt-0.5 shrink-0 ${n.read ? "opacity-60 " : ""}${color}`} />
                      <div className="min-w-0 flex-1">
                        <p className={`flex items-start gap-1.5 text-[13px] leading-tight ${n.read ? "font-normal text-neutral-600" : "font-semibold text-neutral-900"}`}>
                          {!n.read && <span aria-hidden="true" className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#2C1F1A]" />}
                          {/* The dot is visual only, so name the state for screen readers. */}
                          {!n.read && <span className="sr-only">Unread: </span>}
                          <span className="min-w-0">{presentNotificationText(n.title)}</span>
                        </p>
                        <p className={`mt-0.5 truncate text-xs ${notificationMutedTextClass}`}>
                          {truncateText(presentNotificationText(n.body), 60)}
                        </p>
                        <p className={`mt-0.5 text-[11px] ${notificationMutedTextClass}`}>
                          {timeAgo(n.createdAt)}
                        </p>
                      </div>
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          {/* Footer */}
          <div className={`p-1.5 ${notificationFooterClass}`}>
            <Link
              href="/dashboard/notifications"
              onClick={closeDropdown}
              className="flex min-h-10 items-center justify-center rounded-xl text-[13px] font-medium text-neutral-700 transition-[background-color,color,scale] duration-150 hover:bg-[#F7F5F0] hover:text-neutral-900 active:bg-[#EFEAE0] motion-safe:active:scale-[0.97]"
            >
              See all notifications
            </Link>
          </div>
          </div>
        </>
      )}
    </div>
  );
}
