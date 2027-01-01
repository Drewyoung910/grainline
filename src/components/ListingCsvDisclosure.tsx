"use client";

import type { ListingCsvSelection } from "@/lib/listingCsvPreview";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

function Unavailable() {
  return <p role="alert" className="pb-4">Couldn’t load the spreadsheet tool. Reload the page to try again.</p>;
}

type Props = { onUseRowAction?: ListingCsvSelection };

const Preview = dynamic<Props>(() => import("./ListingCsvPreview").catch(() => Unavailable), {
  ssr: false,
  loading: () => <p role="status" className="pb-4">Loading…</p>,
});

export default function ListingCsvDisclosure({ onUseRowAction }: Props = {}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);

  // The native disclosure may have been opened before hydration.
  useEffect(() => { setOpen(Boolean(panel.current?.open)); }, []);

  return (
    <div className="smooth-details text-sm"><details ref={panel} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer border-y border-stone-200/80 py-3 font-medium">Start from a spreadsheet row</summary>
      {open && <Preview onUseRowAction={onUseRowAction} />}
    </details></div>
  );
}
