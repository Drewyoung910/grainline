"use client";
import { useRef, useState, type MouseEvent } from "react";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";
import { useToast } from "@/components/Toast";
import { signInPathForCurrentPage } from "@/lib/signInHere";
import { isAlwaysOnInAppPreferenceKey, type NotificationPreferenceKey } from "@/lib/notificationPreferenceKeys";

export function NotificationToggle({
  type,
  viewerId,
  enabled: initialEnabled,
  label,
}: {
  type: NotificationPreferenceKey;
  viewerId: string;
  enabled: boolean;
  label: string;
}) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [loading, setLoading] = useState(false);
  const saving = useRef(false);
  const { toast } = useToast();
  const required = isAlwaysOnInAppPreferenceKey(type);

  async function toggle(event: MouseEvent<HTMLButtonElement>) {
    if (saving.current || (required && enabled)) return;
    const trigger = event.currentTarget;
    const page = window.location.href;
    saving.current = true;
    setLoading(true);
    const newValue = !enabled;
    if (!required) setEnabled(newValue);
    try {
      const res = await fetch("/api/account/notifications/preferences", {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", [RENDERED_ACCOUNT_HEADER]: viewerId },
        body: JSON.stringify({ type, enabled: newValue }),
      });
      if (res.status === 401) {
        // Signed out since the page loaded; nothing was saved.
        setEnabled(!newValue);
        if (trigger.isConnected && window.location.href === page) window.location.assign(signInPathForCurrentPage());
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.status !== 200 || res.redirected || data?.ok !== true || data.error != null) {
        setEnabled(enabled);
        toast(!res.ok && typeof data?.error === "string" ? data.error
          : "Couldn’t confirm this change. Refresh to check your settings.", "error");
        return;
      }
      if (required) setEnabled(true);
    } catch {
      setEnabled(enabled);
      toast("Couldn’t confirm this change. Refresh to check your settings.", "error");
    } finally {
      saving.current = false;
      setLoading(false);
    }
  }

  if (required) {
    return enabled ? (
      <span role="status" className="shrink-0 text-xs text-neutral-500">Always on</span>
    ) : (
      <button
        type="button"
        disabled={loading}
        onClick={toggle}
        aria-label={`Turn on permanently. ${label} in app cannot be turned off again.`}
        className="btn btn-secondary btn-sm max-w-32 shrink-0"
      >
        {loading ? "Saving…" : "Turn on permanently"}
      </button>
    );
  }

  return (
    <button
      type="button"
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
