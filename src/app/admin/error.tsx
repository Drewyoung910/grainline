"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle } from "@/components/icons";

export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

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
        <button type="button" onClick={reset} className="btn btn-primary btn-sm">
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
