"use client";

import SegmentedControl from "@/components/SegmentedControl";
import { useBrowsePendingQuery } from "@/components/BrowsePendingQuery";
import { browseQueryHref, editBrowseQuery } from "@/lib/browsePendingQuery";

export default function BrowseViewControl() {
  const { query, pendingParamsRef, navigateQuery } = useBrowsePendingQuery();
  return <SegmentedControl
    label="View"
    size="sm"
    value={new URLSearchParams(query).get("view") === "list" ? "list" : "grid"}
    options={["grid", "list"].map(view => ({
      value: view, label: view === "list" ? "List" : "Grid",
      href: browseQueryHref(editBrowseQuery(query, { changes: { view } })),
    }))}
    navigateHref={(href, options) => {
      const view = new URL(href, "https://browse.invalid").searchParams.get("view") === "list" ? "list" : "grid";
      const next = editBrowseQuery(pendingParamsRef.current, { changes: { view } });
      navigateQuery(next, options);
    }}
  />;
}
