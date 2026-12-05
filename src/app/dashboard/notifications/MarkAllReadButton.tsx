"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { broadcastNotificationSync } from "@/components/NotificationBell";

// Marks everything read, then tells the header bell (in this tab and others)
// so its count clears at once instead of waiting for the next poll.
export default function MarkAllReadButton({ action }: { action: () => Promise<void> }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  return (
    <button
      type="button"
      aria-busy={pending || undefined}
      onClick={() => {
        if (pending) return;
        startTransition(async () => {
          await action();
          broadcastNotificationSync({ type: "all-read", sourceId: "notifications-page" });
          router.refresh();
        });
      }}
      className="text-sm font-medium text-neutral-800 underline-offset-4 hover:underline aria-busy:opacity-60"
    >
      {pending ? "Marking…" : "Mark all as read"}
    </button>
  );
}
