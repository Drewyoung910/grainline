// src/app/browse/error.tsx
"use client";

import { useEffect } from "react";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";

export default function BrowseError({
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

  return (
    <main className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
      <div className="rounded-xl border border-stone-200 bg-white p-5 sm:p-8">
        <div role="alert">
          <h1 className="font-display text-2xl text-neutral-900">We couldn’t load these results</h1>
          <p className="mt-2 text-sm text-stone-600">
            Try again with the same search and filters, or go back to the homepage.
          </p>
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => (retry ? retry() : reset())}
            className="btn btn-primary"
          >
            Try again
          </button>
          <Link href="/" className="btn btn-secondary">
            Go home
          </Link>
        </div>

        {error.digest ? (
          <p className="mt-4 text-xs text-stone-600 [overflow-wrap:anywhere]">Reference: {error.digest}</p>
        ) : null}

        {process.env.NODE_ENV === "development" && (
          <details className="mt-4 text-xs text-stone-600 [overflow-wrap:anywhere]">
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
