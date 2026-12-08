// Inbox time stamps read like a messenger's: the time for today, then
// "Yesterday", a weekday within the week, and a date after that.

export function dayKey(date: Date, timeZone: string | undefined) {
  return date.toLocaleDateString("en-CA", { timeZone });
}

// Whole calendar days between two dates in the zone, so a daylight-saving
// change (a 23- or 25-hour day) can't shift "Yesterday".
export function calendarDaysBetween(earlier: Date, later: Date, timeZone: string | undefined) {
  const toDayNumber = (date: Date) => Date.parse(`${dayKey(date, timeZone)}T00:00:00Z`) / 86_400_000;
  return Math.round(toDayNumber(later) - toDayNumber(earlier));
}

export function formatInboxTime(value: string | Date, timeZone: string | undefined, now = new Date()): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const daysAgo = calendarDaysBetween(date, now, timeZone);
  if (daysAgo === 0) {
    return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });
  }
  if (daysAgo === 1) return "Yesterday";
  if (daysAgo > 1 && daysAgo < 7) return date.toLocaleDateString("en-US", { weekday: "short", timeZone });
  const sameYear = date.toLocaleDateString("en-US", { year: "numeric", timeZone })
    === now.toLocaleDateString("en-US", { year: "numeric", timeZone });
  return date.toLocaleDateString("en-US", sameYear
    ? { month: "short", day: "numeric", timeZone }
    : { month: "short", day: "numeric", year: "numeric", timeZone });
}
