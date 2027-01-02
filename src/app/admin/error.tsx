"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle } from "@/components/icons";

export default function AdminError({
  error,
  reset,
  retry,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  // Next 16.4 passes retry(): it re-fetches from the server before
  // re-rendering. reset() alone shows the same failed result again.
  retry?: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  // A middleware PIN refusal and other non-action responses can look identical.
  // A missing response cannot tell us whether a submitted action took effect.
  const unexpectedResponse = /unexpected response was received from the server/i.test(error.message ?? "");

  if (unexpectedResponse) {
    return (
      <main className="card-section mx-auto flex min-h-80 max-w-2xl flex-col items-center justify-center space-y-5 p-8 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-amber-100 text-amber-700">
          <AlertTriangle size={24} />
        </span>
        <div className="space-y-2">
          <h1 className="font-display text-2xl font-semibold text-neutral-950">
            Check the result before trying again
          </h1>
          <p className="mx-auto max-w-md text-sm leading-6 text-neutral-600">
            We couldn’t confirm the result. Reload the page and enter your admin PIN if asked.
            Check what was saved before submitting anything again. Unsaved drafts may be lost.
          </p>
        </div>
        <button type="button" onClick={() => window.location.reload()} className="btn btn-primary btn-sm">
          Reload page
        </button>
      </main>
    );
  }

  return (
    <main className="card-section mx-auto flex min-h-80 max-w-2xl flex-col items-center justify-center space-y-5 p-8 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-amber-100 text-amber-700">
        <AlertTriangle size={24} />
      </span>
      <div className="space-y-2">
        <h1 className="font-display text-2xl font-semibold text-neutral-950">
          This admin view could not load
        </h1>
        <p className="mx-auto max-w-md text-sm leading-6 text-neutral-600">
          This view did not finish loading. If you just submitted an action, verify its current
          state before trying again.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <button type="button" onClick={() => (retry ? retry() : reset())} className="btn btn-primary btn-sm">
          Try again
        </button>
        <Link href="/admin/flagged" className="btn btn-secondary btn-sm">
          Back to admin
        </Link>
      </div>
      {error.digest ? (
        <p className="text-xs text-neutral-500">Reference: {error.digest}</p>
      ) : null}
    </main>
  );
}
