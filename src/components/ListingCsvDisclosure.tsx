"use client";

import type { ListingCsvSelection } from "@/lib/listingCsvPreview";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

function Unavailable() {
  return <p role="alert" className="pb-4">Couldn’t load the CSV checker. Reload the page to try again.</p>;
}

type Props = { onUseRowAction?: ListingCsvSelection };

const Preview = dynamic<Props>(() => import("./ListingCsvPreview").catch(() => Unavailable), {
  ssr: false,
  loading: () => <p role="status" className="pb-4">Loading CSV checker…</p>,
});

export default function ListingCsvDisclosure({ onUseRowAction }: Props = {}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);

  // The native disclosure may have been opened before hydration.
  useEffect(() => { setOpen(Boolean(panel.current?.open)); }, []);

  return (
    <details ref={panel} className="rounded-xl border border-stone-200 px-4 text-sm" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="tool-toggle min-h-11 pr-2 py-3 font-medium">{onUseRowAction ? "Start with one CSV row" : "Check listings from a CSV"}</summary>
      {open && <Preview onUseRowAction={onUseRowAction} />}
    </details>
  );
}
