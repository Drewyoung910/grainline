"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ListingCsvText } from "@/lib/listingCsvPreview";
import ListingCsvDisclosure from "./ListingCsvDisclosure";
import { FORM_DRAFT_CHANGE_EVENT } from "@/lib/formDraftChange";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "@/lib/localAccountState";

const fields = ["title", "price", "description", "materials", "metaDescription"] as const;

// Check every target before changing any. Browser restoration and autofill
// can populate these controls before the first React event.
function fillEmptyFields(form: HTMLFormElement, row: ListingCsvText) {
  const entries = [];
  for (const name of fields) {
    const field = form.elements.namedItem(name);
    const value = row[name];
    if (typeof value !== "string" ||
        !(field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && field.type === "text")) ||
        field.value || field.readOnly || field.disabled || field.form !== form ||
        (field.maxLength >= 0 && value.length > field.maxLength) ||
        (field instanceof HTMLInputElement && /[\r\n]/.test(value))) return false;
    entries.push({ field, value });
  }
  // Use the normal input path for counters, unsaved changes and draft recovery.
  for (const { field, value } of entries) {
    if (value) field.setRangeText(value, 0, 0, "end");
  }
  for (const { field, value } of entries) {
    if (value) field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  entries[0].field.focus();
  return true;
}

export default function NewListingCsv({ viewerId, children }: { viewerId: string | null; children: ReactNode }) {
  const { isLoaded, userId, sessionId } = useAuth();
  const editor = useRef<HTMLDivElement>(null);
  const [started, setStarted] = useState(false);
  const [used, setUsed] = useState<{ session: string; line: number } | null>(null);
  const [cleared, setCleared] = useState(false);
  const [problem, setProblem] = useState(false);

  useEffect(() => {
    if (!viewerId) return;
    const node = editor.current;
    const edited = () => setStarted(true);
    const clear = () => setCleared(true);
    const events = ["input", "change", "submit", "grainline:upload-busy", FORM_DRAFT_CHANGE_EVENT];
    for (const event of events) node?.addEventListener(event, edited);
    window.addEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clear);
    return () => {
      for (const event of events) node?.removeEventListener(event, edited);
      window.removeEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clear);
    };
  }, [viewerId]);

  if (!viewerId) return children;
  const session = isLoaded && userId === viewerId && !cleared ? sessionId : null;
  const editing = Boolean(used || started);
  // A session refresh can leave the owner known while the session is unavailable.
  // Hide the editor during that gap. Sign-out and account clearing still discard it.
  if (editing && (cleared || (isLoaded && (userId !== viewerId || (used && session && session !== used.session))))) {
    return <p role="alert">Your account changed. Reload before starting another listing.</p>;
  }
  return (
    <>
      {session && !started && !used && (
        <div className="mb-4">
          <ListingCsvDisclosure key={session} onUseRowAction={(row, line) => {
            const form = editor.current?.querySelector("form");
            if (form && fillEmptyFields(form, row)) setUsed({ session, line });
            else setProblem(true);
          }} />
          {problem && <p role="alert">Nothing was copied. Check for existing text or line breaks in the title or materials.</p>}
        </div>
      )}
      {used && <p role="status" className="mb-4 text-sm">Copied text and price from line {used.line}. Check the listing type, stock and shipping, then add your own photos and options.</p>}
      <div ref={editor} hidden={editing && !session}>{children}</div>
    </>
  );
}
