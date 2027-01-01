"use client";
import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";

export function BanUserButton({
  userId,
  isBanned,
  bannedAtMs,
  userName,
}: {
  userId: string;
  isBanned: boolean;
  bannedAtMs?: number | null;
  userName: string;
}) {
  // A newer row must not remount this control and release an in-flight request.
  const busy = useRef(false);
  const [row, setRow] = useState({ isBanned, bannedAtMs, banned: isBanned });
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const { banned } = row;
  if (row.isBanned !== isBanned || row.bannedAtMs !== bannedAtMs) {
    setRow({ isBanned, bannedAtMs, banned: isBanned });
    // Keep a new draft when the server confirms our optimistic state.
    if (banned !== isBanned || row.isBanned === isBanned) {
      setOpen(false);
      setReason("");
    }
  }
  const reasonPanelId = useId();
  const router = useRouter();
  const { toast } = useToast();

  async function handleToggle() {
    if (busy.current) return;
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      toast(`Add a reason before ${banned ? "unbanning" : "banning"} this user.`, "error");
      return;
    }

    busy.current = true;
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/users/${userId}/ban`, {
        method: banned ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: trimmedReason }),
      });
      if (res.ok) {
        // An unban can succeed while the shop stays offline. Staff must see that.
        const data = await res.json().catch(() => null) as { warning?: string } | null;
        if (data?.warning) toast(data.warning, "info");
        // A late success can only bridge the exact state that submitted it.
        setRow((current) => current === row ? { ...current, banned: !banned } : current);
        setOpen(false);
        setReason("");
        router.refresh();
      } else {
        const data = await res.json().catch(() => null);
        toast(data?.error || "Failed", "error");
      }
    } catch {
      toast("Network error. Please try again.", "error");
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={open ? reasonPanelId : undefined}
        disabled={loading}
        // Quiet until opened: a red button on every user row read as a
        // warning. The confirm step below is still the red one.
        className={`btn btn-sm ${banned ? "btn-success" : "btn-secondary"}`}
      >
        {banned ? "Unban" : "Ban"}
      </button>

      {open && (
        <form
          id={reasonPanelId}
          className={`space-y-2 rounded border p-2 ${
            banned ? "border-green-200 bg-green-50" : "border-red-200 bg-red-50"
          }`}
          onSubmit={(event) => {
            event.preventDefault();
            void handleToggle();
          }}
        >
          <label
            className={`block text-xs font-medium ${banned ? "text-green-900" : "text-red-900"}`}
            htmlFor={`ban-reason-${userId}`}
          >
            {banned ? `Reason for unbanning ${userName}` : `Reason for banning ${userName}`}
          </label>
          <textarea
            id={`ban-reason-${userId}`}
            value={reason}
            disabled={loading}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            rows={3}
            className={`w-full rounded border bg-white px-2 py-1 text-sm focus:outline-none ${
              banned
                ? "border-green-200"
                : "border-red-200"
            }`}
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={loading || !reason.trim()}
              className={`btn btn-sm ${banned ? "btn-success-solid" : "btn-danger-solid"}`}
            >
              {loading ? "..." : banned ? "Confirm unban" : "Confirm ban"}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                setOpen(false);
                setReason("");
              }}
              className="btn btn-secondary btn-sm"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
