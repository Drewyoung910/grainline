// src/components/OpenCaseForm.tsx
"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { readApiErrorMessage } from "@/lib/apiError";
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
  const reason = !allowNotReceived && chosenReason === "NOT_RECEIVED" ? "" : chosenReason;
  const [description, setDescription] = useState("");
  const submitting = useRef(false);
  const [phase, setPhase] = useState<"editing" | "sending" | "check" | "saved">("editing");
  const loading = phase === "sending";
  const [error, setError] = useState<string | null>(null);
  const descriptionLength = codePointLength(description.trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting.current || !reason) return;
    if (descriptionLength < 20) {
      setError("Description must be at least 20 characters.");
      return;
    }
    if (descriptionLength > 2_000) {
      setError("Description must be at most 2,000 characters.");
      return;
    }
    submitting.current = true;
    setPhase("sending");
    setError(null);
    try {
      const res = await fetch("/api/cases", {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout?.(60_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, reason, description }),
      });
      if (res.status >= 400 && res.status < 500 && res.status !== 408) {
        setError(await readApiErrorMessage(res, "We couldn’t submit this case."));
        if (res.status === 409) {
          setPhase("check");
          return;
        }
        submitting.current = false;
        setPhase("editing");
        return;
      }
      const receipt = res.status === 201 ? await res.json() : null;
      if (receipt?.status !== "OPEN" || receipt.orderId !== orderId || receipt.reason !== reason
        || typeof receipt.id !== "string" || !receipt.id.trim()) {
        setPhase("check");
        return;
      }
    } catch {
      setPhase("check");
      return;
    }
    setPhase("saved");
    router.refresh();
  }

  if (phase === "saved") {
    return (
      <div role="status" className="space-y-2 text-sm">
        <p>Your case is open. Refreshing the order…</p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.location.reload()}>
          Check order status
        </button>
      </div>
    );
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
          {!reason && <option value="" disabled>Choose a reason</option>}
          {reasonEntries.map(([val, label]) => (
            <option key={val} value={val}>
              {label}
            </option>
          ))}
        </select>
        {!reason && <p role="alert" className="text-sm text-red-700">
          Receipt was confirmed while you were writing. Choose a reason before submitting.
        </p>}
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
          Contact support<span className="sr-only"> (opens in a new tab)</span>
        </Link>. A support request does not open a case or extend the deadline.
      </p>

      {phase === "check" ? (
        <div role="status" className="space-y-2 text-sm">
          <p>
            {error
              ? "Check the case deadline, refunds and any existing case on the order. "
              : "We couldn’t confirm whether your case was opened. Check the order before trying again. "}
            Your draft stays in this tab.
          </p>
          <div className="flex flex-wrap gap-2">
            <Link href={`/dashboard/orders/${encodeURIComponent(orderId)}`} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
              Check order status<span className="sr-only"> (opens in a new tab)</span>
            </Link>
            <button type="button" className="underline" onClick={() => {
              submitting.current = false;
              setError(null);
              setPhase("editing");
            }}>Return to draft</button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={loading || !reason}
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
      )}
    </form>
  );
}
