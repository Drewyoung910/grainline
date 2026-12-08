// src/app/listing/[id]/error.tsx
"use client";

import { useEffect } from "react";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";

export default function ListingError({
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
    Sentry.captureException(error);
  }, [error]);

  const msg = error?.message || "";
  const isDbDown = msg.includes("Can't reach database");

  return (
    <main className="p-8 max-w-2xl mx-auto">
      <div className="rounded-xl border p-6 bg-red-50 border-red-200">
        <h2 className="text-lg font-semibold text-red-700 mb-2">
          {isDbDown ? "We can’t load this listing right now" : "Something went wrong"}
        </h2>
        <p className="text-sm text-red-700/80">
          {isDbDown
            ? "This usually resolves on its own. Please try again."
            : "An unexpected error occurred while loading this listing."}
        </p>

        <div className="mt-4 flex gap-2">
          <button
            onClick={() => (retry ? retry() : reset())}
            className="rounded border px-3 py-1.5 text-sm hover:bg-neutral-50"
          >
            Try again
          </button>
          <Link href="/browse" className="rounded border px-3 py-1.5 text-sm hover:bg-neutral-50">
            Back to Browse
          </Link>
        </div>

        {error.digest ? (
          <p className="mt-4 text-xs text-red-700/80">Reference: {error.digest}</p>
        ) : null}

        {process.env.NODE_ENV === "development" && (
          <details className="mt-4 text-xs text-red-700/70">
            <summary>Debug details</summary>
            <pre className="mt-2 whitespace-pre-wrap">
{error.message}
{error.stack}
            </pre>
          </details>
        )}
      </div>
    </main>
  );
}
