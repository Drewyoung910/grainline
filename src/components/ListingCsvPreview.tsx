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
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [start, setStart] = useState(0);
  const request = useRef<symbol | null>(null);
  const [ready, setReady] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  function clear() {
    request.current = null;
    setSheet(null);
    setMessage("");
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
    if (file.size > maxBytes) return setMessage("That file is too big. Split it into files of 2 MB or less.");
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
        setMessage(error instanceof SheetError ? error.message : "Couldn’t check the file. Save it as a CSV and try again.");
      }
    }
  }

  const errors = rows.filter(row => row.errors.length);
  const visible = onlyErrors ? errors : rows;
  const end = Math.min(start + size, visible.length);
  return (
      <div className="space-y-3 py-4">
        <p>Your spreadsheet stays on this device. Nothing is saved or published until you save the listing.</p>
        <p>
          <a className="btn btn-secondary btn-sm" href={template} download="listings.csv">Download the template</a>
        </p>
        {onUseRowAction && <p>Fill in the template, then pick a row to copy its title, price, description, materials and search description. For the listing type, write In stock with a quantity, or Made to order.</p>}
        <label className="block">
          Choose your file (CSV, up to 2 MB)
          <input ref={picker} type="file" disabled={!ready} accept=".csv,text/csv" className="mt-2 block w-full min-w-0 file:mr-3 file:min-h-9 file:cursor-pointer file:rounded-full file:border file:border-solid file:border-stone-300 file:bg-white file:px-4 file:text-sm file:font-medium" onChange={e => void choose(e.currentTarget)} />
        </label>
        <p role="status">{message || (rows.length > 0 && `${rows.length} checked · ${errors.length} with errors · Showing ${start + 1}–${end} of ${visible.length}`)}</p>
        {(rows.length > 0 || message) && (
          <div className="flex flex-wrap items-center gap-4">
            {errors.length > 0 && (
              <label><input type="checkbox" checked={onlyErrors} onChange={e => { setOnlyErrors(e.currentTarget.checked); setStart(0); }} /> Only rows with errors</label>
            )}
            <button className="btn btn-secondary btn-sm" type="button" onClick={() => { clear(); picker.current?.focus(); }}>Clear</button>
          </div>
        )}
        {rows.length > 0 && (
          <ul className="divide-y divide-stone-200 [overflow-wrap:anywhere]" translate="no">
            {visible.slice(start, end).map(row => (
              <li key={row.line} className="py-2">
                <strong>Line {row.line}{row.key && <> · <bdi>{row.key}</bdi></>} · <bdi>{row.title || "Untitled"}</bdi></strong>
                {row.price && <> · <bdi>{row.price}</bdi> USD</>}
                {row.errors.map(error => <p className="text-red-800" key={error}>Error · {error}</p>)}
                {row.notes.map(note => <p key={note}><bdi>{note}</bdi></p>)}
                {onUseRowAction && row.text && (
                  <button type="button" className="btn btn-secondary btn-sm mt-2 flex" onClick={() => {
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
