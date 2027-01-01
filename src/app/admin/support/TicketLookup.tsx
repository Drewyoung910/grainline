"use client";

import { useActionState, useState } from "react";
import type { TicketLookupResult } from "@/lib/supportTicketLookup";

const statusLabel = { OPEN: "Open", IN_PROGRESS: "In progress", CLOSED: "Closed" };
const notices = {
  invalid: "Enter the full ticket ID, including all characters before the last eight.",
  missing: "No matching ticket is available.",
  unavailable: "Ticket lookup is temporarily unavailable. Try again shortly.",
};

export default function TicketLookup({ findAction }: {
  findAction: (previous: TicketLookupResult, form: FormData) => Promise<TicketLookupResult>;
}) {
  const [reply, submit, pending] = useActionState(findAction, null);
  // Only show the reply until the next edit, even if it arrives after that edit.
  const [draft, setDraft] = useState<string | null>(null);
  const result = draft === null ? reply : null;
  return (
    <form
      action={submit}
      role="search"
      aria-label="Support tickets"
      className="mt-4 max-w-lg"
      onSubmit={event => {
        if (pending) event.preventDefault();
        else setDraft(null);
      }}
    >
      <label htmlFor="ticket-lookup" className="block text-sm font-medium">Full ticket ID</label>
      <p id="ticket-hint" className="text-xs text-neutral-600">Check the status of an open or closed request.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input
          id="ticket-lookup" name="ticketId" type="search" required
          value={draft ?? ""}
          onChange={event => setDraft(event.currentTarget.value)}
          aria-describedby="ticket-hint" autoComplete="off" autoCapitalize="none" spellCheck={false}
          className="min-w-0 flex-1 basis-52 rounded-lg border border-neutral-300 px-3 py-2 text-base sm:text-sm"
        />
        <button type="submit" disabled={pending} className="btn btn-primary">Find ticket</button>
        {result && (
          <button type="submit" disabled={pending} name="clear" value="yes" formNoValidate className="btn btn-secondary">
            Clear
          </button>
        )}
      </div>
      <div role="status" aria-atomic="true" className="mt-2 text-sm">
        {pending ? "Checking ticket…" : typeof result === "string" ? notices[result] : result && (
          <div className="rounded-lg border border-neutral-200 bg-white p-3">
            <p className="select-all break-all font-mono text-xs">#{result.id}</p>
            <p className="mt-1"><strong>{statusLabel[result.status]}</strong> · {result.kind === "SUPPORT" ? "Support" : "Data request"} · {result.topic.replaceAll("_", " ")}</p>
            <p className="mt-1 text-xs text-neutral-600">Opened <time dateTime={result.opened}>{result.opened}</time> UTC</p>
          </div>
        )}
      </div>
    </form>
  );
}
