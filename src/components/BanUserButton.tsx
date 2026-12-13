"use client";
import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";

export function BanUserButton({
  userId,
  isBanned,
  userName,
}: {
  userId: string;
  isBanned: boolean;
  userName: string;
}) {
  // The page's fresh server status wins. Our own result only bridges the
  // moment between a successful request and the refresh that confirms it.
  const [pending, setPending] = useState<boolean | null>(null);
  const [seenIsBanned, setSeenIsBanned] = useState(isBanned);
  if (seenIsBanned !== isBanned) {
    setSeenIsBanned(isBanned);
    setPending(null);
  }
  const banned = pending ?? isBanned;
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const reasonPanelId = useId();
  const router = useRouter();
  const { toast } = useToast();

  async function handleToggle() {
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      toast(`Add a reason before ${banned ? "unbanning" : "banning"} this user.`, "error");
      return;
    }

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
        setPending(!banned);
        setOpen(false);
        setReason("");
        router.refresh();
      } else {
        const data = await res.json().catch(() => null);
        if (res.status === 409 || res.status >= 500) {
          // A local change can commit before provider sync. Do not invert
          // the ban optimistically, or keep an old confirmation open.
          setPending(null);
          setOpen(false);
          setReason("");
          router.refresh();
        }
        toast(data?.error || "Failed", "error");
      }
    } catch {
      setPending(null);
      setOpen(false);
      setReason("");
      router.refresh();
      toast("Could not confirm the change. Check the account status before retrying.", "error");
    } finally {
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
