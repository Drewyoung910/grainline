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

  // When the four-hour admin PIN expires on an open page, middleware refuses
  // the next action with a JSON 403. Next's action client can't read that and
  // throws this generic message, so say what most likely happened.
  const pinExpired = /unexpected response was received from the server/i.test(error.message ?? "");

  if (pinExpired) {
    return (
      <main className="card-section mx-auto flex min-h-80 max-w-2xl flex-col items-center justify-center space-y-5 p-8 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-amber-100 text-amber-700">
          <AlertTriangle size={24} />
        </span>
        <div className="space-y-2">
          <h1 className="font-display text-2xl font-semibold text-neutral-950">
            Enter the admin PIN again
          </h1>
          <p className="mx-auto max-w-md text-sm leading-6 text-neutral-600">
            Your admin PIN has probably expired, so that action was not carried out. Reload the
            page, enter the PIN, then try the action again.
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
