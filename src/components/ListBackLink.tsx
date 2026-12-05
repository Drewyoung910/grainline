"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

// "Back to orders" from an order page. When the visitor came from that list,
// go back in history so they land on the same page of the list and the same
// scroll position; otherwise follow the plain link.
export default function ListBackLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  return (
    <Link
      href={href}
      className={className}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        try {
          const referrer = document.referrer ? new URL(document.referrer) : null;
          if (
            referrer
            && referrer.origin === window.location.origin
            && referrer.pathname === href
            && window.history.length > 1
          ) {
            event.preventDefault();
            router.back();
          }
        } catch {
          // Fall through to the plain link.
        }
      }}
    >
      {children}
    </Link>
  );
}
