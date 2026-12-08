"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { broadcastNotificationSync } from "@/components/NotificationBell";
import { useToast } from "@/components/Toast";

// Marks everything read, then tells the header bell (in this tab and others)
// so its count clears at once instead of waiting for the next poll.
export default function MarkAllReadButton({ action }: { action: () => Promise<{ ok: boolean; error?: string }> }) {
  const router = useRouter();
  const { toast } = useToast();
  const { user, isLoaded } = useUser();
  const [pending, startTransition] = React.useTransition();
  return (
    <button
      type="button"
      aria-busy={pending || undefined}
      // Wait for the account to load, so the "all read" message other tabs
      // receive names the account it applies to.
      disabled={!isLoaded}
      onClick={() => {
        if (pending || !isLoaded) return;
        const accountId = user?.id ?? null;
        startTransition(async () => {
          let result: { ok: boolean; error?: string };
          try {
            result = await action();
          } catch {
            toast("We couldn't confirm your notifications were marked read. Reload to check.", "error");
            return;
          }
          if (!result.ok) {
            // Nothing was written, so the bells keep their unread state.
            toast(result.error ?? "Couldn't mark notifications read.", "error");
            return;
          }
          broadcastNotificationSync({ type: "all-read", sourceId: "notifications-page", accountId });
          router.refresh();
        });
      }}
      className="text-sm font-medium text-neutral-800 underline-offset-4 hover:underline aria-busy:opacity-60"
    >
      {pending ? "Marking…" : "Mark all as read"}
    </button>
  );
}
