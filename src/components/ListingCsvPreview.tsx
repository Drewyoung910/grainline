"use client";

import { useEffect, useRef, useState } from "react";
import { columns, maxBytes, previewListings, SheetError, type ListingCsvSelection } from "@/lib/listingCsvPreview";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "@/lib/localAccountState";

const template = "data:text/csv;charset=utf-8," + encodeURIComponent(columns.join(",") + "\r\n");
const size = 10;

export default function ListingCsvPreview({ onUseRowAction }: { onUseRowAction?: ListingCsvSelection } = {}) {
  const [sheet, setSheet] = useState<{ id: symbol; rows: ReturnType<typeof previewListings> } | null>(null);
  const rows = sheet?.rows ?? [];
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [start, setStart] = useState(0);
  const request = useRef<symbol | null>(null);
  const [ready, setReady] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  function clear() {
    request.current = null;
    setSheet(null);
    setMessage("");
    setSearch("");
    setOnlyErrors(false);
    setStart(0);
  }

  useEffect(() => {
    setReady(true);
    window.addEventListener("pagehide", clear);
    window.addEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clear);
    return () => {
      request.current = null;
      window.removeEventListener("pagehide", clear);
      window.removeEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clear);
    };
  }, []);

  async function choose(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    clear();
    if (!file) return;
    if (file.size > maxBytes) return setMessage("Split the file into parts of 2 MiB or less.");
    const read = Symbol();
    request.current = read;
    setMessage("Checking listings…");
    try {
      const bytes = await file.arrayBuffer();
      if (read !== request.current) return;
      setSheet({ id: read, rows: previewListings(bytes, Boolean(onUseRowAction)) });
      setMessage("");
    } catch (error) {
      if (read === request.current) {
        setMessage(error instanceof SheetError ? error.message : "Couldn’t check the file. Choose a UTF-8 CSV and try again.");
      }
    }
  }

  const errors = rows.filter(row => row.errors.length);
  const candidates = onlyErrors ? errors : rows;
  const query = search.trim().toLowerCase();
  const exactLine = /^#[0-9]+$/.test(query) ? Number(query.slice(1)) : null;
  const visible = !query ? candidates : candidates.filter(row =>
    exactLine !== null
      ? row.line === exactLine
      : String(row.line) === query || row.title.toLowerCase().includes(query)
  );
  const end = Math.min(start + size, visible.length);
  return (
      <div className="space-y-3 pb-4">
        <p>Check a spreadsheet on this device. Nothing is uploaded, saved or published. Each listing still needs a photo you have permission to use.</p>
        <a className="btn btn-secondary btn-sm" href={template} download="listings.csv">Download blank template</a>
        <p>
          Add a title, price in USD and listing type. Use “In Stock” with a quantity or “Made to Order” without one. IN_STOCK and MADE_TO_ORDER also work.
        </p>
        {onUseRowAction && <p>Use one row to fill only the title, price, description, materials and search description before you start editing.</p>}
        <label className="block">
          Choose a UTF-8 CSV (up to 2 MiB, 1,000 listings and 8,192 characters per field)
          <input ref={picker} type="file" disabled={!ready} accept=".csv,text/csv" className="mt-1 block w-full min-w-0" onChange={e => void choose(e.currentTarget)} />
        </label>
        {rows.length > 0 && (
          <div>
            <label className="block">
              Find by title or line number
              <input
                type="search"
                autoComplete="off"
                spellCheck={false}
                className="mt-1 block w-full min-w-0 rounded-lg border border-stone-300 px-3 py-2 text-base"
                value={search}
                onChange={e => { setSearch(e.currentTarget.value); setStart(0); }}
              />
            </label>
            <p className="mt-1 text-stone-600">Use #14 to show only line 14.</p>
          </div>
        )}
        <p role="status">
          {message || (rows.length > 0 && <>
            {rows.length} checked · {errors.length} with errors ·{" "}
            {visible.length ? `Showing ${start + 1}–${end} of ${visible.length}` : "No matching rows"}
          </>)}
        </p>
        {(rows.length > 0 || message) && (
          <div className="flex flex-wrap items-center gap-4">
            {errors.length > 0 && (
              <label><input type="checkbox" checked={onlyErrors} onChange={e => { setOnlyErrors(e.currentTarget.checked); setStart(0); }} /> Only rows with errors</label>
            )}
            <button className="btn btn-secondary btn-sm" type="button" onClick={() => { clear(); picker.current?.focus(); }}>Clear preview</button>
          </div>
        )}
        {visible.length > 0 && (
          <ul className="divide-y divide-stone-200 [overflow-wrap:anywhere]" translate="no">
            {visible.slice(start, end).map(row => (
              <li key={row.line} className="py-2">
                <strong>Line {row.line}{row.key && <> · <bdi>{row.key}</bdi></>} · <bdi>{row.title || "Untitled"}</bdi></strong>
                {row.price && <> · <bdi>{row.price}</bdi> USD</>}
                {row.errors.map(error => <p className="text-red-800" key={error}>Error · {error}</p>)}
                {row.notes.map(note => <p key={note}><bdi>{note}</bdi></p>)}
                {onUseRowAction && row.text && (
                  <button type="button" className="btn btn-secondary btn-sm mt-2" onClick={() => {
                    if (sheet?.id === request.current && row.text) onUseRowAction(row.text, row.line);
                  }}>Use line {row.line}</button>
                )}
              </li>
            ))}
          </ul>
        )}
        {visible.length > size && (
          <div className="flex flex-wrap gap-3">
            <button type="button" className="btn btn-secondary btn-sm" disabled={!start} onClick={() => setStart(start - size)}>Previous rows</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={end === visible.length} onClick={() => setStart(end)}>Next rows</button>
          </div>
        )}
      </div>
  );
}
