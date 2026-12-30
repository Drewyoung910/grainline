"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

const STORAGE_PREFIX = "grainline:list-return:";

function storageKey(listPath: string, scope?: string) {
  // A single browser tab can switch accounts or shops between visits.
  return `${STORAGE_PREFIX}${listPath}${scope ? `:${scope}` : ""}`;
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
export function RememberListUrl({ listPath, scope }: { listPath: string; scope?: string }) {
  useEffect(() => {
    try {
      window.sessionStorage.setItem(storageKey(listPath, scope), `${window.location.pathname}${window.location.search}`);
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
  scope,
  alsoFrom = [],
  className,
  children,
}: {
  href: string;
  scope?: string;
  /** Other list paths that record under this link's key. */
  alsoFrom?: readonly string[];
  className?: string;
  children: ReactNode;
}) {
  const [target, setTarget] = useState(href);
  useEffect(() => {
    try {
      const saved = safeReturnUrl(window.sessionStorage.getItem(storageKey(href, scope)), href, alsoFrom);
      if (saved) setTarget(saved);
    } catch {
      // Keep the plain link.
    }
  }, [href, scope, alsoFrom]);
  return (
    <Link href={target} className={className}>
      {children}
    </Link>
  );
}
