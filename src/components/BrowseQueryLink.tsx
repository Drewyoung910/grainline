"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useBrowsePendingQuery } from "@/components/BrowsePendingQuery";
import { browseQueryHref, editBrowseQuery } from "@/lib/browsePendingQuery";
import { isPlainClick } from "@/lib/photoMotion";

type Props = Omit<React.ComponentProps<typeof Link>, "href" | "replace" | "target" | "download" | "onNavigate"> & {
  href: string;
  forQuery?: string;
  changes?: Record<string, string | null>;
  removeKeys?: string[];
  removeTag?: string;
  clearFilterDrafts?: boolean;
  widenFrom?: { lat: string; lng: string; radius: string };
};

// Native links remain native; an ordinary click applies only this control's
// delta to the latest requested query, not its earlier server-rendered href.
export default function BrowseQueryLink({ href, forQuery, changes, removeKeys, removeTag, clearFilterDrafts, widenFrom, onClick, scroll, ...props }: Props) {
  const committed = useSearchParams();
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
  const stale = (params: string, expected = forQuery) => {
    if (expected === undefined) return false;
    const values = new URLSearchParams(params).getAll("q");
    return values.length !== 1 || values[0] !== expected;
  };
  // Keep the selected link mounted while its destination is pending.
  // A different or ambiguous search must still retire the old suggestion.
  const applying = stale(query);
  if (applying && (!changes?.q || stale(query, changes.q))) {
    // Retire the old correction without sliding a different suggestion under
    // the pointer while this results page is still on screen.
    if (committed && !stale(committed.toString())) {
      return <span aria-hidden="true" className={props.className} style={{ visibility: "hidden" }}>{props.children}</span>;
    }
    return null;
  }
  // Native new-tab actions use the rendered href. A pending edit can
  // precede the next render, so never open a superseded spacing URL.
  const outdatedHref = () => forQuery !== undefined && query !== pendingParamsRef.current;
  const edit = { changes, removeKeys, removeTag };
  const hasEdit = changes !== undefined || removeKeys !== undefined || removeTag !== undefined;
  return <Link {...props} href={hasEdit ? browseQueryHref(editBrowseQuery(query, edit)) : href} scroll={scroll}
    aria-busy={applying || props["aria-busy"]}
    onAuxClick={forQuery === undefined ? props.onAuxClick : event => {
      props.onAuxClick?.(event);
      if (event.button === 1 && outdatedHref()) event.preventDefault();
    }}
    onClick={event => {
      onClick?.(event);
      if (!hasEdit || event.defaultPrevented) return;
      if (!isPlainClick(event)) {
        if (outdatedHref()) event.preventDefault();
        return;
      }
      event.preventDefault();
      if (applying || stale(pendingParamsRef.current) || !sameLocation(pendingParamsRef.current)) return;
      if (clearFilterDrafts) resetFilterDraftsRef.current?.();
      const next = editBrowseQuery(pendingParamsRef.current, edit);
      if (changes?.q && next === pendingParamsRef.current) return;
      navigateQuery(next, { scroll });
    }} />;
}
