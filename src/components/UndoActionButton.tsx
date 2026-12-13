"use client";
import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";

export function UndoActionButton({
  logId,
  canUndo,
  blockedReason,
  retrySync = false,
}: {
  logId: string;
  canUndo: boolean;
  /** Shown instead of the button when undo isn't possible for this viewer. */
  blockedReason?: string;
  /** An undone ban whose account sync may still need finishing. */
  retrySync?: boolean;
}) {
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const reasonPanelId = useId();
  const { toast } = useToast();
  const router = useRouter();

  function refreshStatus() {
    setOpen(false);
    setReason("");
    router.refresh();
  }

  if (retrySync && !done) {
    return (
      <button
        type="button"
        disabled={loading}
        aria-busy={loading || undefined}
        onClick={async () => {
          setLoading(true);
          try {
            const res = await fetch(`/api/admin/audit/${logId}/undo`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ reason: "Retry account sync after undo" }),
            });
            if (res.ok) {
              setDone(true);
              toast("Account sync finished.", "success");
            } else {
              const data = await res.json().catch(() => null);
              if (res.status === 409 || res.status >= 500) refreshStatus();
              const message = data?.error === "Already undone"
                ? "Nothing left to retry: this undo already finished."
                : data?.error || "Retry failed";
              toast(message, "error");
            }
          } catch {
            refreshStatus();
            toast("Could not confirm the sync. Check the account status before retrying.", "error");
          } finally {
            setLoading(false);
          }
        }}
        className="btn btn-secondary btn-sm"
      >
        {loading ? "Retrying…" : "Retry sync"}
      </button>
    );
  }

  if (!canUndo || done) {
    return (
      <span className="text-xs text-neutral-500">
        {done ? "Undone" : blockedReason ?? "Expired"}
      </span>
    );
  }

  async function handleUndo() {
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      toast("Add a reason before undoing this action.", "error");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch(`/api/admin/audit/${logId}/undo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: trimmedReason }),
      });
      if (res.ok) {
        setDone(true);
        setOpen(false);
        setReason("");
      } else {
        const data = await res.json().catch(() => null);
        if (data?.undoApplied === true) setDone(true);
        if (res.status === 409 || res.status >= 500) refreshStatus();
        toast(data?.error || "Failed to undo", "error");
      }
    } catch {
      refreshStatus();
      toast("Could not confirm the undo. Check the audit log before retrying.", "error");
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
        className="btn btn-warning btn-sm"
      >
        Undo
      </button>
      {open && (
        <form
          id={reasonPanelId}
          className="space-y-2 rounded border border-amber-200 bg-amber-50 p-2"
          onSubmit={(event) => {
            event.preventDefault();
            void handleUndo();
          }}
        >
          <label className="block text-xs font-medium text-amber-900" htmlFor={`undo-reason-${logId}`}>
            Undo reason
          </label>
          <textarea
            id={`undo-reason-${logId}`}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            rows={3}
            className="w-full rounded border border-amber-200 bg-white px-2 py-1 text-sm"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={loading || !reason.trim()}
              className="btn btn-warning-solid btn-sm"
            >
              {loading ? "..." : "Confirm undo"}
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
