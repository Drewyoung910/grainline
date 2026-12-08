"use client";
import { useState } from "react";
import { useToast } from "@/components/Toast";
import { signInPathForCurrentPage } from "@/lib/signInHere";
import type { NotificationPreferenceKey } from "@/lib/notificationPreferenceKeys";

export function NotificationToggle({
  type,
  enabled: initialEnabled,
  label,
}: {
  type: NotificationPreferenceKey;
  enabled: boolean;
  label: string;
}) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();

  async function toggle() {
    setLoading(true);
    const newValue = !enabled;
    setEnabled(newValue); // optimistic
    try {
      const res = await fetch("/api/account/notifications/preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, enabled: newValue }),
      });
      if (res.status === 401) {
        // Signed out since the page loaded; nothing was saved.
        setEnabled(!newValue);
        window.location.assign(signInPathForCurrentPage());
        return;
      }
      if (!res.ok) {
        let message = "Couldn’t save notification preference.";
        try {
          const data = (await res.json()) as { error?: string };
          if (data.error) message = data.error;
        } catch {
          // keep the generic message
        }
        setEnabled(!newValue);
        toast(message, "error");
      }
    } catch {
      setEnabled(!newValue); // revert on error
      toast("Network error. Please try again.", "error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <button
      onClick={toggle}
      disabled={loading}
      aria-label={label}
      className={`relative inline-flex h-6 w-11 min-w-[44px] shrink-0 items-center rounded-full transition-colors ${
        enabled ? "bg-[#2C1F1A]" : "bg-neutral-200"
      } ${loading ? "opacity-50" : ""}`}
      role="switch"
      aria-checked={enabled}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
          enabled ? "translate-x-6" : "translate-x-1"
        }`}
      />
    </button>
  );
}
