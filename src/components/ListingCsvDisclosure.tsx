"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

function Unavailable() {
  return <p role="alert" className="pb-4">Couldn’t load the CSV checker. Reload the page to try again.</p>;
}

const Preview = dynamic(() => import("./ListingCsvPreview").catch(() => Unavailable), {
  ssr: false,
  loading: () => <p role="status" className="pb-4">Loading CSV checker…</p>,
});

export default function ListingCsvDisclosure() {
  const panel = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);

  // The native disclosure may have been opened before hydration.
  useEffect(() => { setOpen(Boolean(panel.current?.open)); }, []);

  return (
    <details ref={panel} className="rounded-xl border border-stone-200 px-4 text-sm" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer py-3 font-medium">Check listings from a CSV</summary>
      {open && <Preview />}
    </details>
  );
}
