import { useEffect, useState } from "react";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { sanitizeText } from "@/lib/sanitize";
import { codePointLength } from "@/lib/textLength";

export type TitleRow = { id: string; title: string; limit: number; revision: number };
type Proposal = { original: TitleRow; text: string };

function reviewTitle(text: string, row: TitleRow) {
  const title = sanitizeText(text.trim());
  if (!title) return "Enter a title.";
  if (codePointLength(title) > 150) return "This title expands beyond 150 characters when saved.";
  if (text.length > row.limit) return `Use at most ${row.limit} characters.`;
  if (title === row.title) return "This would keep the original title.";
  if (title !== text) return `Check spacing or special characters. The editor would save “${title}”.`;
  return null;
}

export default function TitleProposals({ rows }: { rows: TitleRow[] }) {
  const [changes, setChanges] = useState(new Map<string, Proposal>());
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [copy, setCopy] = useState<{ proposal: Proposal; message: string } | null>(null);
  // A refreshed page can lose a row to a hold, deletion or pagination.
  const [snapshot, setSnapshot] = useState(rows);
  if (snapshot !== rows) {
    setSnapshot(rows);
    setCopy(null);
    const current = new Map([...changes].filter(([id]) => rows.some(row => row.id === id)));
    setChanges(current);
    if (!current.size) setOnlyChanges(false);
  }
  const dirty = changes.size > 0;
  const { armHistoryGuard } = useUnsavedChangesGuard({
    isDirty: () => dirty,
    message: "Leave and discard the proposed titles on this page?",
    onDiscard: () => { setChanges(new Map()); setOnlyChanges(false); setCopy(null); },
  });
  useEffect(() => { if (dirty) armHistoryGuard(); }, [dirty, armHistoryGuard]);

  async function copyTitle(proposal: Proposal) {
    // A later attempt, even for the same title, owns the feedback.
    const attempt = { proposal, message: "Copying…" };
    setCopy(attempt);
    let message = "Copied";
    try {
      await navigator.clipboard.writeText(proposal.text);
    } catch {
      message = "Select the proposed title above and copy it manually.";
    }
    setCopy(current => current === attempt ? { proposal, message } : current);
  }

  function propose(row: TitleRow, text: string) {
    setCopy(null);
    const next = new Map(changes);
    if (text === row.title) next.delete(row.id);
    else next.set(row.id, { original: row, text });
    if (!next.size) setOnlyChanges(false);
    setChanges(next);
  }

  return (
    <div className="space-y-3 pb-4">
      <p>Proposals stay in this tab. Copy each title, open its editor and check the original before pasting and saving. Nothing saves here.</p>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" disabled={!dirty} checked={onlyChanges && dirty}
          onChange={e => setOnlyChanges(e.currentTarget.checked)} />
        Show proposed changes only ({changes.size})
      </label>
      {rows.map(row => {
        const change = changes.get(row.id);
        if (onlyChanges && dirty && !change) return null;
        const stale = change && (change.original.revision !== row.revision ||
          change.original.title !== row.title || change.original.limit !== row.limit);
        const problem = change && reviewTitle(change.text, row);
        return (
          <fieldset key={row.id} className="min-w-0 space-y-2 border-t border-stone-200 pt-2 wrap-anywhere">
            <legend className="text-xs text-neutral-600">Listing {row.id}</legend>
            <p>Original · <bdi>{change?.original.title ?? row.title}</bdi></p>
            <label className="block font-medium">
              Proposed title <span className="text-xs font-normal">({row.limit} max)</span>
              <input className="mt-1 block w-full rounded-lg border border-stone-300 px-3 py-2 text-base"
                autoComplete="off" maxLength={row.limit} disabled={Boolean(stale)} value={change?.text ?? row.title}
                onChange={e => propose(row, e.currentTarget.value)} />
            </label>
            {change && (
              <div className="flex flex-wrap items-center gap-2">
                {stale ? <p role="alert">This listing changed. Clear this proposal to start from the latest title.</p>
                  : problem ? <p role="status">{problem}</p> : (
                    <>
                      <button type="button" className="btn btn-secondary btn-sm min-h-11" onClick={() => copyTitle(change)}>
                        Copy proposed title
                      </button>
                      <span role="status">{copy?.proposal === change && copy.message}</span>
                      <a className="btn btn-secondary btn-sm min-h-11" target="_blank" rel="noopener noreferrer"
                        href={`/dashboard/listings/${encodeURIComponent(row.id)}/edit`}>Open editor (new tab)</a>
                    </>
                  )}
                <button type="button" className="btn btn-secondary btn-sm min-h-11" onClick={() => propose(row, row.title)}>Clear proposal</button>
              </div>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}
