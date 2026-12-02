"use client";

import * as React from "react";
import Link from "next/link";

const NOTIFICATION_CHANNEL = "grainline:notifications";

function createNotificationPageSourceId() {
  return globalThis.crypto?.randomUUID?.()
    ?? `notification-page-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function broadcastNotificationRead(id: string, sourceId: string) {
  if (typeof window === "undefined" || !("BroadcastChannel" in window)) return;
  const channel = new BroadcastChannel(NOTIFICATION_CHANNEL);
  channel.postMessage({ type: "read", id, sourceId });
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

  const markRead = React.useCallback(() => {
    if (requestRef.current) return requestRef.current;
    const request = (async () => {
      try {
        const response = await fetch(`/api/notifications/${id}/read`, {
          method: "POST",
          keepalive: true,
        });
        if (!response.ok) return;
        broadcastNotificationRead(id, sourceId);
      } catch {
        // Navigation must not be trapped by a failed read receipt.
      }
    })();
    requestRef.current = request;
    void request.finally(() => {
      if (requestRef.current === request) requestRef.current = null;
    });
    return request;
  }, [id, sourceId]);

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
