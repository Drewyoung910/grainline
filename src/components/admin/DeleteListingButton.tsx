"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";

export function DeleteListingButton({
  listingId,
  reviewedAt,
}: {
  listingId: string;
  reviewedAt: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const focusEditorRef = useRef(false);
  const restoreTriggerRef = useRef(false);
  const router = useRouter();
  const { toast } = useToast();

  useLayoutEffect(() => {
    if (open && focusEditorRef.current) {
      focusEditorRef.current = false;
      reasonRef.current?.focus({ preventScroll: true });
    } else if (!open && !loading && restoreTriggerRef.current) {
      restoreTriggerRef.current = false;
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [open, loading]);

  function closeEditor() {
    restoreTriggerRef.current = formRef.current?.contains(document.activeElement) ?? false;
    setOpen(false);
  }

  async function handleRemove() {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/listings/${listingId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, reviewedAt }),
      });
      if (res.ok) {
        closeEditor();
        setReason("");
        router.refresh();
      } else {
        const data = await res.json().catch(() => null);
        toast(data?.error || "Could not remove this listing", "error");
      }
    } catch {
      toast("Could not remove this listing", "error");
    } finally {
      setLoading(false);
    }
  }

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={() => { focusEditorRef.current = true; setOpen(true); }}
        className="text-xs text-red-600 hover:text-red-700 hover:underline"
      >
        Remove listing
      </button>
    );
  }

  return (
    <form
      ref={formRef}
      className="space-y-2 rounded border border-red-200 bg-red-50 p-2 text-left"
      onSubmit={(event) => {
        event.preventDefault();
        void handleRemove();
      }}
    >
      <label className="block text-xs font-medium text-red-900" htmlFor={`remove-reason-${listingId}`}>
        Reason shown to the maker. The listing goes down at once and the maker cannot edit or resubmit it.
      </label>
      <textarea
        ref={reasonRef}
        id={`remove-reason-${listingId}`}
        value={reason}
        disabled={loading}
        onChange={(event) => setReason(event.target.value)}
        maxLength={500}
        rows={3}
        className="w-full rounded border border-red-200 bg-white px-2 py-1 text-sm"
      />
      <div className="flex gap-2">
        <button type="submit" disabled={loading || !reason.trim()} className="btn btn-danger-solid btn-sm">
          {loading ? "Removing..." : "Confirm removal"}
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            closeEditor();
            setReason("");
          }}
          className="btn btn-secondary btn-sm"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
