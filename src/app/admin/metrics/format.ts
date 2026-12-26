import { HOMEPAGE_STATS_REVALIDATE_SECONDS, type HomepageStats } from "@/lib/homepageStats";

export const number = new Intl.NumberFormat("en-US");
export const date = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

// Keep a small but observable outcome distinct from none, and a nearly
// complete one distinct from everyone. Callers pass already disclosed counts.
export function share(part: number, total: number) {
  const fraction = part / total;
  if (part > 0 && fraction < 0.001) return "less than 0.1%";
  if (part < total && fraction > 0.999) return "over 99.9%";
  return percent.format(fraction);
}

export function portion(part: number, total: number) {
  return `${number.format(part)} of ${number.format(total)} (${share(part, total)})`;
}

export const times = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

// A cache hit may serve the previous reading while a refresh runs.
export function datedSnapshot(stats: HomepageStats | null, now: number) {
  if (!stats || typeof stats.measuredAt !== "string") return null;
  const time = Date.parse(stats.measuredAt);
  if (!Number.isFinite(time) || time > now) return null;
  const utc = new Date(time).toISOString();
  if (stats.measuredAt !== utc && stats.measuredAt !== utc.replace(".000Z", "Z")) return null;
  return { ...stats, time, stale: now - time >= HOMEPAGE_STATS_REVALIDATE_SECONDS * 1000 };
}

export type DatedSnapshot = ReturnType<typeof datedSnapshot>;
