"use client";

import { useAuth } from "@clerk/nextjs";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "@/lib/localAccountState";
import type { TitleRow } from "./TitleProposals";

function Unavailable() {
  return <p role="alert">Couldn’t load title review. Reload the page to try again.</p>;
}

// Load title sanitization only when a maker opens this tool.
const Proposals = dynamic<{ rows: TitleRow[] }>(() => import("./TitleProposals").catch(() => Unavailable), {
  ssr: false,
  loading: () => <p role="status">Loading title review…</p>,
});

export default function ListingTitleReview({ viewerId, rows }: { viewerId: string; rows: TitleRow[] }) {
  const { isLoaded, userId, sessionId } = useAuth();
  const [opened, setOpened] = useState(false);
  const [cleared, setCleared] = useState(false);

  useEffect(() => {
    const clear = () => setCleared(true);
    window.addEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clear);
    return () => window.removeEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clear);
  }, []);

  if (!isLoaded || cleared || userId !== viewerId || !sessionId) return null;
  return (
    <details className="rounded-xl border border-stone-200 px-4 text-sm" onToggle={e => {
      if (e.currentTarget.open) setOpened(true);
    }}>
      <summary className="tool-toggle min-h-11 pr-2 py-3 font-medium">Review titles on this page</summary>
      {opened && <Proposals key={sessionId} rows={rows} />}
    </details>
  );
}
