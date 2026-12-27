"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { browseQueryHref, createBrowsePendingQuery } from "@/lib/browsePendingQuery";

type PendingQuery = {
  query: string;
  applyingArea: boolean;
  applyingLocal: boolean;
  pendingParamsRef: React.RefObject<string>;
  resetFilterDraftsRef: React.RefObject<(() => void) | null>;
  navigateQuery: (query: string, options?: { scroll?: boolean }) => void;
};
const Context = React.createContext<PendingQuery | null>(null);

export default function BrowsePendingQuery({ children }: { children: React.ReactNode }) {
  const committedQuery = useSearchParams().toString();
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();
  const [owner] = React.useState(() => createBrowsePendingQuery(committedQuery));
  const pendingParamsRef = React.useRef(committedQuery);
  const resetFilterDraftsRef = React.useRef<(() => void) | null>(null);
  const [query, setQuery] = React.useState(committedQuery);
  const publish = React.useCallback((next: string) => {
    pendingParamsRef.current = next;
    setQuery(next);
  }, []);
  const navigateQuery = React.useCallback((next: string, options?: { scroll?: boolean }) => {
    publish(owner.request(next));
    startTransition(() => router.push(browseQueryHref(next), options));
  }, [owner, publish, router]);

  React.useLayoutEffect(() => {
    // Keep later choices through our own in-flight transitions. Once they
    // finish or are interrupted, the actual URL wins, even if an outside
    // search happens to match one of our earlier requested destinations.
    publish(isPending ? owner.synchronize(committedQuery) : owner.reset(committedQuery));
  }, [committedQuery, isPending, owner, publish]);
  React.useEffect(() => {
    const onHistory = () => publish(owner.reset(window.location.search.slice(1)));
    window.addEventListener("popstate", onHistory);
    return () => {
      window.removeEventListener("popstate", onHistory);
      owner.reset(window.location.search.slice(1));
    };
  }, [owner, publish]);

  const applyingLocal = owner.isRequested(committedQuery);
  const applyingArea = owner.isAreaSelection(committedQuery);
  const value = React.useMemo(() => ({
    query, applyingArea, applyingLocal, pendingParamsRef, resetFilterDraftsRef, navigateQuery,
  }), [query, applyingArea, applyingLocal, navigateQuery]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useBrowsePendingQuery() {
  const value = React.useContext(Context);
  if (!value) throw new Error("Browse controls require their page-scoped pending query owner.");
  return value;
}
