"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { X } from "@/components/icons";

// Removals clicked before the page has caught up. Every chip's href was built
// from the same snapshot, so a second quick removal would otherwise bring the
// first filter back.
const pendingKeys = new Set<string>();
const pendingTags = new Set<string>();

export default function FilterChipLink({
  href,
  label,
  removeKeys = [],
  removeTag,
}: {
  href: string;
  label: string;
  /** URL parameters this chip removes. */
  removeKeys?: string[];
  /** The tag this chip removes, for tag chips. */
  removeTag?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const query = searchParams.toString();

  React.useEffect(() => {
    // The page now reflects every removal made so far.
    pendingKeys.clear();
    pendingTags.clear();
  }, [query]);

  return (
    <Link
      href={href}
      aria-label={`Remove filter: ${label}`}
      onPointerUp={(event) => event.currentTarget.blur()}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        for (const key of removeKeys) pendingKeys.add(key);
        if (removeTag !== undefined) pendingTags.add(removeTag);
        const url = new URL(href, window.location.origin);
        for (const key of pendingKeys) url.searchParams.delete(key);
        if (pendingTags.size > 0) {
          const remaining = url.searchParams.getAll("tag").filter((tag) => !pendingTags.has(tag));
          url.searchParams.delete("tag");
          for (const tag of remaining) url.searchParams.append("tag", tag);
        }
        const next = url.searchParams.toString();
        router.push(next ? `${url.pathname}?${next}` : url.pathname);
      }}
      className="filter-chip-in inline-flex h-8 items-center gap-1.5 rounded-full bg-[#2C1F1A] pl-3 pr-2 text-[13.5px] text-[#FBF8F3] transition-colors hover:bg-[#45332B]"
    >
      <span className="max-w-[16rem] truncate">{label}</span>
      <X size={14} aria-hidden="true" className="shrink-0 opacity-80" />
    </Link>
  );
}
