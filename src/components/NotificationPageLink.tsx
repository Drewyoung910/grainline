"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useUser } from "@clerk/nextjs";

const NOTIFICATION_CHANNEL = "grainline:notifications";

function createNotificationPageSourceId() {
  return globalThis.crypto?.randomUUID?.()
    ?? `notification-page-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// The bells accept only messages for their own signed-in account.
function broadcastNotificationRead(id: string, sourceId: string, accountId: string) {
  if (typeof window === "undefined" || !("BroadcastChannel" in window)) return;
  const channel = new BroadcastChannel(NOTIFICATION_CHANNEL);
  channel.postMessage({ type: "read", id, sourceId, accountId });
  channel.close();
}

export default function NotificationPageLink({
  id,
  href,
  read,
  className,
  children,
}: {
  id: string;
  href: string;
  read: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const [sourceId] = React.useState(createNotificationPageSourceId);
  const requestRef = React.useRef<Promise<void> | null>(null);
  const router = useRouter();
  const { user } = useUser();
  const accountId = user?.id ?? null;

  const markRead = React.useCallback(() => {
    if (requestRef.current) return requestRef.current;
    const pagePath = window.location.pathname;
    const request = (async () => {
      try {
        const response = await fetch(`/api/notifications/${id}/read`, {
          method: "POST",
          keepalive: true,
        });
        if (!response.ok) return;
        if (accountId) broadcastNotificationRead(id, sourceId, accountId);
        // A modified click (new tab) leaves this page up: show the row as read.
        if (window.location.pathname === pagePath) router.refresh();
      } catch {
        // Navigation must not be trapped by a failed read receipt.
      }
    })();
    requestRef.current = request;
    void request.finally(() => {
      if (requestRef.current === request) requestRef.current = null;
    });
    return request;
  }, [accountId, id, router, sourceId]);

  return (
    <Link
      href={href}
      className={className}
      onClick={() => {
        if (!read) void markRead();
      }}
    >
      {children}
    </Link>
  );
}
