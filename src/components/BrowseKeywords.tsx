"use client";

import { useLayoutEffect, useRef } from "react";
import { useBrowsePendingQuery } from "@/components/BrowsePendingQuery";
import { editBrowseQuery } from "@/lib/browsePendingQuery";
import { normalizeSearchQueryParameter } from "@/lib/queryParams";

export default function BrowseKeywords({ q, filters }: { q: string; filters: string }) {
  const { query, applyingArea, applyingLocal, pendingParamsRef, navigateQuery } = useBrowsePendingQuery();
  const field = useRef<HTMLInputElement>(null);
  const lastQuery = useRef(q);
  const submitted = useRef<{ target: string; raw: string } | null>(null);
  const editedDuring = useRef<string | null>(null);
  const target = normalizeSearchQueryParameter(new URLSearchParams(query).get("q"), 200);
  const updating = target !== q;

  // Preserve keyboard focus and unrelated drafts while the URL catches up.
  useLayoutEffect(() => {
    const newerDraft = editedDuring.current;
    if (!updating || newerDraft !== target) editedDuring.current = null;
    if (lastQuery.current === q || !field.current) return;
    const previous = lastQuery.current;
    lastQuery.current = q;
    const prior = submitted.current;
    submitted.current = null;
    // The shopper kept typing after choosing a suggestion. History and
    // outside navigation must still restore their own terms.
    if (applyingLocal && newerDraft === target) return;
    // Choosing a city changes the applied query without submitting this field.
    if (applyingArea && field.current.value !== previous) return;
    // A new draft started while our previous search was still loading.
    if (prior?.target === q && field.current.value !== prior.raw) return;
    field.current.value = q;
    field.current.setCustomValidity("");
  }, [q, applyingArea, applyingLocal, target, updating]);

  return (
    <details className="max-w-full text-sm">
      <summary className="btn btn-secondary btn-sm [&::-webkit-details-marker]:hidden">Edit keywords</summary>
      <form action="/browse" method="get" className="mt-3 flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem("q") as HTMLInputElement;
        const next = normalizeSearchQueryParameter(input.value);
        const pending = pendingParamsRef.current;
        const current = new URLSearchParams(pending);
        if (normalizeSearchQueryParameter(current.get("q"), 200) !== q) return;
        if (Array.from(next).length > 200) {
          input.setCustomValidity("Use 200 characters or fewer.");
          input.reportValidity();
          return;
        }
        const removeKeys = !next && current.get("sort") === "relevant" ? ["sort"] : [];
        submitted.current = next === q ? null : { target: next, raw: input.value };
        navigateQuery(editBrowseQuery(pending, { changes: { q: next }, removeKeys }));
      }}>
        {Array.from(new URLSearchParams(filters), ([name, value], index) =>
          <input key={index} type="hidden" name={name} value={value} />
        )}
        <label className="min-w-0">
          Keywords within these filters
          <input ref={field} type="search" name="q" defaultValue={q} className="block min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-base"
            onInput={event => {
              editedDuring.current = updating ? target : null;
              event.currentTarget.setCustomValidity("");
            }} />
        </label>
        <button type="submit" aria-disabled={updating} className="btn btn-secondary min-h-11">Apply keywords</button>
        <p role="status" className="basis-full text-xs">
          {updating ? "Updating results… You can keep typing." : "Apply your keywords before saving this search."}
        </p>
      </form>
    </details>
  );
}
