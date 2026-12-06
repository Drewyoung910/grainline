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

  const msg = error?.message || "";
  const isDbDown = msg.includes("Can't reach database");

  return (
    <main className="p-8 max-w-2xl mx-auto">
      <div className="rounded-lg border p-6 bg-red-50 border-red-200">
        <h2 className="font-display text-lg font-semibold text-red-700 mb-2">
          {isDbDown ? "We’re having trouble reaching the database" : "Something went wrong"}
        </h2>
        <p className="text-sm text-red-700/80">
          {isDbDown
            ? "Your listings couldn’t be loaded right now. This sometimes happens if the database briefly sleeps or the network blips."
            : "An unexpected error occurred while loading this page."}
        </p>

        <div className="mt-4 flex gap-2">
          <button
            onClick={() => (retry ? retry() : reset())}
            className="rounded-md border px-3 py-1.5 text-sm hover:bg-neutral-50"
          >
            Try again
          </button>
          <Link href="/" className="rounded-md border px-3 py-1.5 text-sm hover:bg-neutral-50">
            Go home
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
