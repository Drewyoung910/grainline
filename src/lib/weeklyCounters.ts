import "server-only";
import { Redis } from "@upstash/redis";
import { after } from "next/server";

const day = 86_400_000;
export const quoteFailures = ["setup", "filtered", "invalid", "error", "packageLimit", "noCommonRate", "paused", "empty"] as const;
export const quoteFields = ["carrier", "seller", "fallback", "pickup", ...quoteFailures] as const;
const seriesFields = {
  "quote-health": quoteFields,
  "search-coverage": ["empty", "few", "many", "filteredEmpty", "filteredFew", "filteredMany"],
} as const;
type Series = keyof typeof seriesFields;
type Outcome<S extends Series> = typeof seriesFields[S][number];
// Older quote summaries pooled several reasons under error. Never read
// missing reason fields on those days as measured zeroes.
const key = (series: Series, start: number) =>
  series + (series === "quote-health" ? ":v2:" : ":v1:") + new Date(start).toISOString().slice(0, 10);

function enabled(series: Series) {
  return process.env.VERCEL_ENV === "production" && (
    (series === "quote-health" && process.env.QUOTE_RELIABILITY_ENABLED === "true") ||
    (series === "search-coverage" && process.env.SEARCH_COVERAGE_ENABLED === "true")
  );
}

// Optional counters must not spend the checkout lock and rate-limit budget.
// Reject accidental host or credential reuse. Distinct provider quotas and
// aliases still need verification before rollout.
function counterConfig() {
  const url = process.env.QUOTE_REDIS_REST_URL;
  const token = process.env.QUOTE_REDIS_REST_TOKEN;
  const primary = process.env.UPSTASH_REDIS_REST_URL;
  const primaryToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token || !primary || !primaryToken || /\s/.test(token) || token === primaryToken ||
      !/^https:\/\/[a-z0-9-]+\.upstash\.io\/?$/i.test(url)) return null;
  try {
    const host = new URL(primary).hostname.replace(/\.$/, "");
    const counter = new URL(url);
    if (!host || host === counter.hostname) return null;
    return { url: counter.origin, token };
  } catch {
    return null;
  }
}

function store({ url, token }: { url: string; token: string }) {
  // The rate limiter retries. An ambiguous write here must never be replayed.
  return new Redis({
    url, token, retry: { retries: 0 }, signal: () => AbortSignal.timeout(500),
    enableTelemetry: false, enableAutoPipelining: false, readYourWrites: false,
  });
}

// No dynamic key, identifier, arbitrary label or request payload.
export function incrementCounter<S extends Series>(series: S, outcome: Outcome<S>) {
  if (!enabled(series) || !seriesFields[series].some(field => field === outcome)) return;
  const config = counterConfig();
  if (!config) return;
  const start = Math.floor(Date.now() / day) * day;
  try {
    after(async () => {
      try {
        const name = key(series, start);
        await store(config).multi().hincrby(name, outcome, 1)
          .expireat(name, (start + 14 * day) / 1000).exec();
      } catch {
        // Best effort. Never log a request, a store error or a retry payload.
      }
    });
  } catch {
    // Scheduling can fail during shutdown. Keep the original response.
  }
}

// Carry the requested period through every enabled state, without returning
// partial totals, observed dates or a reason that identifies a small group.
export type CounterGap =
  | { state: "disabled" }
  | { state: "unavailable" | "withheld" | "incomplete"; start: number };

// Read the previous complete UTC week only. Callers must apply their
// reporting thresholds before exposing any figures to an administrator.
export async function readCounters<S extends Series>(series: S): Promise<
  | CounterGap
  | { state: "available"; start: number; total: number; counts: Record<Outcome<S>, number> }
> {
  if (!enabled(series)) return { state: "disabled" };
  type Field = Outcome<S>;
  const outcomes: readonly Field[] = seriesFields[series];
  const today = Math.floor(Date.now() / day) * day;
  const start = today - (7 + (new Date(today).getUTCDay() + 6) % 7) * day;
  try {
    const config = counterConfig();
    if (!config) return { state: "unavailable", start };
    const pipeline = store(config).pipeline();
    for (let offset = 0; offset < 7; offset++) {
      pipeline.hmget(key(series, start + offset * day), ...outcomes);
    }
    const rows = await pipeline.exec<(Record<Field, unknown> | null)[]>();
    if (rows.length !== 7) return { state: "unavailable", start };
    const counts = Object.fromEntries(outcomes.map(field => [field, 0])) as Record<Field, number>;
    let total = 0;
    let complete = true;
    for (const row of rows) {
      // No observations could mean no traffic, a partial rollout or an outage.
      if (row === null) {
        complete = false;
        continue;
      }
      const before = total;
      for (const outcome of outcomes) {
        const value = row[outcome];
        if (value === null) continue;
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
          return { state: "unavailable", start };
        }
        counts[outcome] += value;
        total += value;
      }
      if (before === total) complete = false;
    }
    if (!Number.isSafeInteger(total)) return { state: "unavailable", start };
    if (!complete) return { state: "incomplete", start };
    return { state: "available", start, total, counts };
  } catch {
    return { state: "unavailable", start };
  }
}
