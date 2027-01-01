"use client";

import { useRef, useState } from "react";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";

export default function SellerNotesForm({
  orderId,
  initialNotes,
  initialVersion,
}: {
  orderId: string;
  initialNotes: string;
  initialVersion: string;
}) {
  const [notes, setNotes] = useState(initialNotes);
  const [notesVersion, setNotesVersion] = useState(initialVersion);
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const writing = useRef(false);
  const dirty = useRef(false);
  // Keep private drafts in memory and warn before leaving the order.
  const { armHistoryGuard } = useUnsavedChangesGuard({
    isDirty: () => dirty.current,
    message: "You have an unsaved private note. Leave without saving it?",
  });

  function handleSave() {
    if (writing.current) return;
    const nextDraft = draft.trim();
    if (!nextDraft) {
      setError("Write a note before saving.");
      return;
    }
    const timestamp = new Date().toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    const entry = `[${timestamp}] ${nextDraft}`;
    const nextNotes = notes ? `${notes}\n\n${entry}` : entry;
    if (Array.from(nextNotes).length > 2000) {
      setError("Seller notes can include up to 2,000 characters. Shorten your draft or clear saved notes first.");
      return;
    }

    void writeNotes(entry);
  }

  function handleClear() {
    if (!notes || writing.current) return;
    if (window.confirm("Clear all saved seller notes for this order? Your unsaved draft will stay here.")) void writeNotes(null);
  }

  async function writeNotes(entry: string | null) {
    if (writing.current) return;
    writing.current = true;
    setPending(true);
    setSaved(false);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/fulfillment`, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout?.(45_000),
        headers: { "Content-Type": "application/json", "X-Grainline-Receipt": "1" },
        body: JSON.stringify({ action: "edit_notes", notesVersion, noteEntry: entry }),
      });
      if (res.status >= 400 && res.status < 500 && res.status !== 408) {
        const data = await res.json().catch(() => null);
        setError(typeof data?.error === "string" ? data.error : "Couldn’t update notes.");
        if (res.status === 409 && data?.code !== "NOTES_BUSY") {
          setUncertain(true);
          return;
        }
        writing.current = false;
        return;
      }
      const receipt = res.status === 200 ? await res.json() : null;
      if (receipt?.ok !== true || receipt.error != null || receipt.orderId !== orderId || receipt.action !== "edit_notes" ||
          receipt.notesVersion === notesVersion || typeof receipt.notesVersion !== "string" || !/^[a-f0-9]{64}$/.test(receipt.notesVersion) ||
          (entry === null ? receipt.sellerNotes !== null :
            typeof receipt.sellerNotes !== "string" || !receipt.sellerNotes.trim())) {
        setUncertain(true);
        return;
      }
      setNotes(receipt.sellerNotes ?? "");
      setNotesVersion(receipt.notesVersion);
      if (entry !== null) {
        dirty.current = false;
        setDraft("");
      }
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
      writing.current = false;
    } catch {
      setUncertain(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-3">
      {notes ? (
        <div className="rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-700">
          <div className="whitespace-pre-wrap wrap-anywhere leading-relaxed">{notes}</div>
        </div>
      ) : null}
      <textarea
        value={draft}
        onChange={(e) => {
          dirty.current = !!e.target.value.trim();
          if (dirty.current) armHistoryGuard();
          setDraft(e.target.value);
          setSaved(false);
          setError(null);
        }}
        readOnly={isPending || uncertain}
        aria-invalid={!!error}
        aria-label="Private seller note"
        placeholder="Add a private seller note..."
        className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm shadow-sm outline-none transition-colors"
        rows={3}
      />
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleSave}
          disabled={isPending || uncertain || !draft.trim()}
          className="btn btn-primary btn-sm justify-center"
        >
          {isPending ? "Saving..." : "Add note"}
        </button>
        {notes && (
          <button
            type="button"
            onClick={handleClear}
            disabled={isPending || uncertain}
            className="btn btn-secondary btn-sm justify-center"
          >
            Clear notes
          </button>
        )}
        {uncertain && !error && (
          <p role="alert" className="text-sm text-amber-900">
            We couldn’t confirm the change. Compare your draft with the latest notes before saving again.
          </p>
        )}
        {uncertain && (
          <a href={`/dashboard/sales/${encodeURIComponent(orderId)}#seller-notes`} target="_blank"
            rel="noopener noreferrer" className="text-sm underline">
            Check saved notes<span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        {saved && (
          <span role="status" className="text-sm text-green-600 font-medium">
            {notes ? "Note added" : "Saved notes cleared"}
          </span>
        )}
        {error && (
          <span role="alert" className="text-sm text-red-600">{error}</span>
        )}
      </div>
    </div>
  );
}
