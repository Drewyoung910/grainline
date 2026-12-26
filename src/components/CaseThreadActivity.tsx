"use client";

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

type Activity = "idle" | "draft" | "upload" | "sending" | "checking" | "decision";
type Thread = {
  activity: Activity;
  change: (from: readonly Activity[], to: Activity) => boolean;
};
const Context = createContext<Thread | null>(null);

// Coordinate sibling controls only in this rendered Case. The server still
// decides eligibility. Never record the actual draft or evidence here.
export default function CaseThreadActivity({ children }: { children: ReactNode }) {
  const current = useRef<Activity>("idle");
  const [activity, setActivity] = useState<Activity>("idle");
  const change = useCallback((from: readonly Activity[], to: Activity) => {
    // Handlers captured before the last render must also respect the lock.
    if (!from.includes(current.current)) return false;
    current.current = to;
    setActivity(to);
    return true;
  }, []);
  return <Context.Provider value={{ activity, change }}>{children}</Context.Provider>;
}

export function useCaseThread() {
  const thread = useContext(Context);
  if (!thread) throw new Error("Missing Case thread controls");
  const { activity } = thread;
  const hint = activity === "upload" ? "Wait for your evidence to finish uploading."
    : activity === "sending" ? "Wait for your reply to send."
    : activity === "checking" ? "Check whether your reply was posted before taking another action."
    : activity === "draft" ? "Send your reply or clear the text and remove any images before taking another action."
    : null;
  return { ...thread, hint };
}
