"use client";

import BrowseQueryLink from "@/components/BrowseQueryLink";
import { X } from "@/components/icons";

export default function FilterChipLink({
  href,
  label,
  removeKeys = [],
  removeTag,
  variant = "chip",
}: {
  href: string;
  label: string;
  /** URL parameters this chip removes. */
  removeKeys?: string[];
  /** The tag this chip removes, for tag chips. */
  removeTag?: string;
  variant?: "chip" | "clear";
}) {
  return (
    <BrowseQueryLink
      href={href}
      removeKeys={removeKeys}
      removeTag={removeTag}
      clearFilterDrafts={variant === "clear"}
      aria-label={variant === "clear" ? "Clear all filters" : `Remove filter: ${label}`}
      onPointerUp={(event) => event.currentTarget.blur()}
      className={variant === "clear"
        ? "text-[13.5px] text-neutral-600 underline underline-offset-[3px] hover:text-neutral-900"
        : "filter-chip-in inline-flex max-w-full min-h-8 items-center gap-1.5 rounded-full bg-[#2C1F1A] pl-3 pr-2 py-1 text-[13.5px] text-[#FBF8F3] transition-colors hover:bg-[#45332B]"}
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
      {variant === "chip" && <X size={14} aria-hidden="true" className="shrink-0 opacity-80" />}
    </BrowseQueryLink>
  );
}
