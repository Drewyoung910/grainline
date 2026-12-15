"use client";

import { createContext, useContext, useRef, useState, type ReactNode } from "react";

type Actions = { busy: boolean; begin: () => boolean; release: () => void };
const Context = createContext<Actions | null>(null);

// The ref guards even two events before React repaints. A quote or a
// correctable refusal releases the controls. An uncertain write stays
// locked until the seller checks the order or the server advances it.
// Cross-tab and concurrent requests still rely on the database checks.
export default function SellerOrderActions({ children }: { children: ReactNode }) {
  const claimed = useRef(false);
  const [busy, setBusy] = useState(false);
  function begin() {
    if (claimed.current) return false;
    claimed.current = true;
    setBusy(true);
    return true;
  }
  function release() {
    claimed.current = false;
    setBusy(false);
  }
  return <Context.Provider value={{ busy, begin, release }}>{children}</Context.Provider>;
}

export function useSellerOrderActions() {
  const actions = useContext(Context);
  if (!actions) throw new Error("Missing seller order actions");
  return actions;
}
