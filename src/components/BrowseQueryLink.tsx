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
};

// Native links remain native; an ordinary click applies only this control's
// delta to the latest requested query, not its earlier server-rendered href.
export default function BrowseQueryLink({ href, changes, removeKeys, removeTag, clearFilterDrafts, onClick, scroll, ...props }: Props) {
  const { query, pendingParamsRef, resetFilterDraftsRef, navigateQuery } = useBrowsePendingQuery();
  const edit = { changes, removeKeys, removeTag };
  const hasEdit = changes !== undefined || removeKeys !== undefined || removeTag !== undefined;
  return <Link {...props} href={hasEdit ? browseQueryHref(editBrowseQuery(query, edit)) : href} scroll={scroll}
    onClick={event => {
      onClick?.(event);
      if (!hasEdit || event.defaultPrevented || !isPlainClick(event)) return;
      event.preventDefault();
      if (clearFilterDrafts) resetFilterDraftsRef.current?.();
      const next = editBrowseQuery(pendingParamsRef.current, edit);
      navigateQuery(next, { scroll });
    }} />;
}
