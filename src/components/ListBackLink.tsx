"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

const STORAGE_PREFIX = "grainline:list-return:";

function storageKey(listPath: string) {
  return `${STORAGE_PREFIX}${listPath}`;
}

// Only an in-app path below the list's own path, so a stored value can never
// send the visitor somewhere else.
function safeReturnUrl(value: string | null, listPath: string, alsoFrom: readonly string[]) {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  const pathname = value.split(/[?#]/, 1)[0];
  return pathname === listPath || alsoFrom.includes(pathname) ? value : null;
}

/**
 * Rendered on a list page: remembers its URL, page number and filters
 * included, so the detail page's "Back to …" link returns to the same place.
 * In-app navigation doesn't change `document.referrer`, so the list records
 * itself instead.
 */
export function RememberListUrl({ listPath }: { listPath: string }) {
  useEffect(() => {
    try {
      window.sessionStorage.setItem(storageKey(listPath), `${window.location.pathname}${window.location.search}`);
    } catch {
      // Storage can be unavailable (private mode); the plain link still works.
    }
  });
  return null;
}

// "Back to orders" from an order page: returns to the list page the visitor
// came from (its page number and filters), else the list's first page.
export default function ListBackLink({
  href,
  alsoFrom = [],
  className,
  children,
}: {
  href: string;
  /** Other list paths that record under this link's key. */
  alsoFrom?: readonly string[];
  className?: string;
  children: ReactNode;
}) {
  const [target, setTarget] = useState(href);
  useEffect(() => {
    try {
      const saved = safeReturnUrl(window.sessionStorage.getItem(storageKey(href)), href, alsoFrom);
      if (saved) setTarget(saved);
    } catch {
      // Keep the plain link.
    }
  }, [href, alsoFrom]);
  return (
    <Link href={target} className={className}>
      {children}
    </Link>
  );
}
