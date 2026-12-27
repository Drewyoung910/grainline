"use client";

import * as React from "react";
import Link from "next/link";
import { useBrowsePendingQuery } from "@/components/BrowsePendingQuery";
import { browseQueryHref, editBrowseQuery } from "@/lib/browsePendingQuery";
import { isPlainClick } from "@/lib/photoMotion";

type Props = Omit<React.ComponentProps<typeof Link>, "href" | "replace" | "target" | "download" | "onNavigate"> & {
  href: string;
  changes?: Record<string, string | null>;
  removeKeys?: string[];
  removeTag?: string;
  clearFilterDrafts?: boolean;
  widenFrom?: { lat: string; lng: string; radius: string };
};

// Native links remain native; an ordinary click applies only this control's
// delta to the latest requested query, not its earlier server-rendered href.
export default function BrowseQueryLink({ href, changes, removeKeys, removeTag, clearFilterDrafts, widenFrom, onClick, scroll, ...props }: Props) {
  const { query, pendingParamsRef, resetFilterDraftsRef, navigateQuery } = useBrowsePendingQuery();
  // A suggestion belongs to one distance and center. Other filter edits can
  // still be applied while results for that location are loading.
  function sameLocation(value: string) {
    if (!widenFrom) return true;
    const params = new URLSearchParams(value);
    return params.get("lat") === widenFrom.lat && params.get("lng") === widenFrom.lng
      && params.get("radius") === widenFrom.radius;
  }
  if (!sameLocation(query)) return null;
  const edit = { changes, removeKeys, removeTag };
  const hasEdit = changes !== undefined || removeKeys !== undefined || removeTag !== undefined;
  return <Link {...props} href={hasEdit ? browseQueryHref(editBrowseQuery(query, edit)) : href} scroll={scroll}
    onClick={event => {
      onClick?.(event);
      if (!hasEdit || event.defaultPrevented || !isPlainClick(event)) return;
      event.preventDefault();
      if (!sameLocation(pendingParamsRef.current)) return;
      if (clearFilterDrafts) resetFilterDraftsRef.current?.();
      const next = editBrowseQuery(pendingParamsRef.current, edit);
      navigateQuery(next, { scroll });
    }} />;
}
