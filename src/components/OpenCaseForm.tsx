// src/components/OpenCaseForm.tsx
"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { codePointLength } from "@/lib/textLength";

const REASON_LABELS: Record<string, string> = {
  NOT_RECEIVED: "Item not received",
  NOT_AS_DESCRIBED: "Not as described",
  DAMAGED: "Item arrived damaged",
  WRONG_ITEM: "Wrong item received",
  OTHER: "Other",
};

export default function OpenCaseForm({
  orderId,
  allowNotReceived = true,
}: {
  orderId: string;
  allowNotReceived?: boolean;
}) {
  const router = useRouter();
  const reasonId = `case-reason-${orderId}`;
  const descriptionId = `case-description-${orderId}`;
  const descriptionHelpId = `case-description-help-${orderId}`;
  const errorId = `case-error-${orderId}`;
  const [expanded, setExpanded] = useState(false);
  const reasonEntries = Object.entries(REASON_LABELS).filter(
    ([value]) => allowNotReceived || value !== "NOT_RECEIVED",
  );
  const [chosenReason, setReason] = useState(allowNotReceived ? "NOT_RECEIVED" : "DAMAGED");
  // Once delivery is confirmed, "Item not received" leaves the list; never
  // send a reason the buyer can no longer see.
  const reason = !allowNotReceived && chosenReason === "NOT_RECEIVED" ? "DAMAGED" : chosenReason;
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const descriptionLength = codePointLength(description.trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (descriptionLength < 20) {
      setError("Description must be at least 20 characters.");
      return;
    }
    if (descriptionLength > 2_000) {
      setError("Description must be at most 2,000 characters.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/cases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, reason, description }),
      });
      const data = await res.json().catch(() => null) as { error?: string } | null;
      if (!res.ok) {
        setError(data?.error ?? "Failed to open case");
        return;
      }
      router.refresh();
    } catch {
      setError("Failed to open case");
    } finally {
      setLoading(false);
    }
  }

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="rounded border border-red-300 px-4 py-2 text-sm text-red-700 hover:bg-red-50"
      >
        Open a Case
      </button>
    );
  }

  return (
    <form
      onSubmit={submit}
      className="rounded-xl border border-red-200 bg-red-50 p-4 space-y-3"
    >
      <h3 className="text-sm font-semibold text-red-900">Open a Case</h3>

      <div className="space-y-1">
        <label htmlFor={reasonId} className="text-xs font-medium text-neutral-700">Reason</label>
        <select
          id={reasonId}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="w-full rounded border bg-white px-3 py-1.5 text-sm"
          disabled={loading}
        >
          {reasonEntries.map(([val, label]) => (
            <option key={val} value={val}>
              {label}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <label htmlFor={descriptionId} className="text-xs font-medium text-neutral-700">
          Description{" "}
          <span className="text-neutral-500">(min 20 characters)</span>
        </label>
        <textarea
          id={descriptionId}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={4}
          placeholder="Describe what happened…"
          aria-describedby={`${descriptionHelpId}${error ? ` ${errorId}` : ""}`}
          aria-invalid={Boolean(error)}
          className="w-full rounded border bg-white px-3 py-2 text-sm"
          disabled={loading}
        />
        <p id={descriptionHelpId} className="text-xs text-neutral-500">
          {descriptionLength.toLocaleString()} / 2,000 characters (20 minimum)
        </p>
      </div>

      {error && <p id={errorId} role="alert" className="text-sm text-red-700">{error}</p>}

      <p className="text-sm text-neutral-700">
        Trouble submitting?{" "}
        <Link href="/support" target="_blank" rel="noopener noreferrer" className="underline">
          Contact support (opens in a new tab)
        </Link>. A support request does not open a case or extend the deadline.
      </p>

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={loading}
          className="rounded bg-red-700 px-4 py-1.5 text-sm text-white disabled:opacity-50"
        >
          {loading ? "Submitting…" : "Submit case"}
        </button>
        <button
          type="button"
          onClick={() => {
            setExpanded(false);
            setError(null);
          }}
          disabled={loading}
          className="rounded border px-4 py-1.5 text-sm hover:bg-white"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
