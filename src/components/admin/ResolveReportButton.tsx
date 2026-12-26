"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";

export function ResolveReportButton({ reportId }: { reportId: string }) {
  const [loading, setLoading] = useState(false);
  const [resolved, setResolved] = useState(false);
  const [open, setOpen] = useState(false);
  const [participantRationale, setParticipantRationale] = useState("");
  const [internalNote, setInternalNote] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const resolvedRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const rationaleRef = useRef<HTMLTextAreaElement>(null);
  const focusEditorRef = useRef(false);
  const restoreTriggerRef = useRef(false);
  const router = useRouter();
  const { toast } = useToast();

  useLayoutEffect(() => {
    if (open && focusEditorRef.current) {
      focusEditorRef.current = false;
      rationaleRef.current?.focus({ preventScroll: true });
    } else if (!open && !loading && restoreTriggerRef.current) {
      restoreTriggerRef.current = false;
      (triggerRef.current ?? resolvedRef.current)?.focus({ preventScroll: true });
    }
  }, [open, loading]);

  function closeEditor() {
    restoreTriggerRef.current = panelRef.current?.contains(document.activeElement) ?? false;
    setOpen(false);
  }

  async function handleResolve() {
    if (loading) return;
    const trimmedRationale = participantRationale.trim();
    if (!trimmedRationale) {
      toast("Add a resolution reason before closing the report.", "error");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/reports/${reportId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          participantRationale: trimmedRationale,
          internalNote: internalNote.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast(typeof data?.error === "string" && data.error ? data.error : "Couldn't resolve report.", "error");
        return;
      }
      if (data?.ok !== true) {
        toast("Couldn't confirm the resolution. Check the report before trying again.", "error");
        return;
      }
      setResolved(true);
      toast("Report resolved.", "success");
      closeEditor();
      setParticipantRationale("");
      setInternalNote("");
      router.refresh();
    } catch {
      toast("Network error. Please try again.", "error");
    } finally {
      setLoading(false);
    }
  }

  // The row is keyed by report ID and may remain mounted through refresh.
  if (resolved) {
    return <span ref={resolvedRef} role="status" tabIndex={-1} className="text-sm font-medium text-neutral-700">Resolved</span>;
  }

  if (open) {
    return (
      <div ref={panelRef} className="w-full max-w-sm space-y-2 rounded-2xl bg-white p-3 popover-shadow">
        <label className="block text-xs font-medium text-neutral-700" htmlFor={`resolve-report-${reportId}`}>
          Resolution explanation shown to both people
        </label>
        <textarea
          ref={rationaleRef}
          id={`resolve-report-${reportId}`}
          value={participantRationale}
          disabled={loading}
          onChange={(event) => setParticipantRationale(event.target.value)}
          rows={3}
          maxLength={500}
          className="w-full rounded-md border border-neutral-200 bg-[#F7F5F0] px-3 py-2 text-sm text-neutral-900"
          placeholder="Explain what was reviewed and why the report can close."
        />
        <p className="text-xs text-neutral-500">Included in both participants’ account exports.</p>
        <label className="block text-xs font-medium text-neutral-700" htmlFor={`resolve-report-internal-${reportId}`}>
          Internal staff note (optional)
        </label>
        <textarea
          id={`resolve-report-internal-${reportId}`}
          value={internalNote}
          disabled={loading}
          onChange={(event) => setInternalNote(event.target.value)}
          rows={3}
          maxLength={1000}
          className="w-full rounded-md border border-neutral-200 bg-[#F7F5F0] px-3 py-2 text-sm text-neutral-900"
          placeholder="Add internal context that must not appear in participant exports."
        />
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              closeEditor();
              setParticipantRationale("");
              setInternalNote("");
            }}
            disabled={loading}
            className="btn btn-secondary btn-sm"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleResolve}
            disabled={loading || !participantRationale.trim()}
            className="btn btn-primary btn-sm"
          >
            {loading ? "Resolving…" : "Resolve"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <button
      ref={triggerRef}
      type="button"
      onClick={() => { focusEditorRef.current = true; setOpen(true); }}
      disabled={loading}
      className="btn btn-secondary btn-sm shrink-0"
    >
      Resolve
    </button>
  );
}
