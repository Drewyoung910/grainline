"use client";

import { useSyncExternalStore } from "react";
import { dayKey, formatInboxTime } from "@/lib/inboxTime";

// Inbox time stamps read like a messenger's: the time for today, then
// "Yesterday", a weekday within the week, and a date after that. The first
// render uses the marketplace's home zone so it matches the server markup;
// the viewer's own zone takes over right after hydration.
const SERVER_TIME_ZONE = "America/Chicago";

// The labels change at local midnight ("today" becomes "Yesterday"), so an
// inbox or thread left open overnight re-renders then. One shared timer for
// every time stamp and thread day divider on the page.
const dayListeners = new Set<() => void>();
let midnightTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleMidnight() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  midnightTimer = setTimeout(() => {
    dayListeners.forEach((listener) => listener());
    scheduleMidnight();
  }, next.getTime() - now.getTime());
}

function subscribeToDay(listener: () => void) {
  dayListeners.add(listener);
  if (midnightTimer === null) scheduleMidnight();
  return () => {
    dayListeners.delete(listener);
    if (dayListeners.size === 0 && midnightTimer !== null) {
      clearTimeout(midnightTimer);
      midnightTimer = null;
    }
  };
}

const currentDay = () => dayKey(new Date(), undefined);
const serverDay = () => "";

export function useMessageDay() {
  return useSyncExternalStore(subscribeToDay, currentDay, serverDay);
}

export default function MessageTime({ date }: { date: string | Date }) {
  // Empty on the server and while hydrating, so the first render matches the
  // server markup in the home zone.
  const today = useMessageDay();
  const hydrated = today !== "";
  const parsed = new Date(date);
  return (
    <time dateTime={Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined}>
      {formatInboxTime(parsed, hydrated ? undefined : SERVER_TIME_ZONE)}
    </time>
  );
}
