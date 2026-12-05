"use client";

import { useSyncExternalStore } from "react";

// Inbox time stamps read like a messenger's: the time for today, then
// "Yesterday", a weekday within the week, and a date after that. The first
// render uses the marketplace's home zone so it matches the server markup;
// the viewer's own zone takes over right after hydration.
const SERVER_TIME_ZONE = "America/Chicago";
const subscribeNoop = () => () => {};

function dayKey(date: Date, timeZone: string | undefined) {
  return date.toLocaleDateString("en-CA", { timeZone });
}

export function formatInboxTime(value: string | Date, timeZone: string | undefined, now = new Date()): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  if (dayKey(date, timeZone) === dayKey(now, timeZone)) {
    return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });
  }
  if (dayKey(date, timeZone) === dayKey(new Date(now.getTime() - 86_400_000), timeZone)) return "Yesterday";
  const ageDays = (now.getTime() - date.getTime()) / 86_400_000;
  if (ageDays >= 0 && ageDays < 6) return date.toLocaleDateString("en-US", { weekday: "short", timeZone });
  const sameYear = date.toLocaleDateString("en-US", { year: "numeric", timeZone })
    === now.toLocaleDateString("en-US", { year: "numeric", timeZone });
  return date.toLocaleDateString("en-US", sameYear
    ? { month: "short", day: "numeric", timeZone }
    : { month: "short", day: "numeric", year: "numeric", timeZone });
}

export default function MessageTime({ date }: { date: string | Date }) {
  const hydrated = useSyncExternalStore(subscribeNoop, () => true, () => false);
  const parsed = new Date(date);
  return (
    <time dateTime={Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined}>
      {formatInboxTime(parsed, hydrated ? undefined : SERVER_TIME_ZONE)}
    </time>
  );
}
