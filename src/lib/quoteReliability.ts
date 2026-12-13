import "server-only";
import { Redis } from "@upstash/redis";
import { after } from "next/server";

// No per-request keys. A single fixed field records the final response,
// even if the same request tried several carriers and then a fallback.
const options = ["carrier", "seller", "fallback", "pickup"] as const;
const failures = ["setup", "filtered", "invalid", "error"] as const;
const outcomes = [...options, ...failures] as const;
export type QuoteOutcome = typeof outcomes[number];
const day = 86_400_000;
const key = (start: number) => "quote-health:v1:" + new Date(start).toISOString().slice(0, 10);

function enabled() {
  return process.env.QUOTE_RELIABILITY_ENABLED === "true" && process.env.VERCEL_ENV === "production";
}

// Quote statistics must not spend the checkout lock and rate-limit budget.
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

export function countQuoteOutcome(outcome: QuoteOutcome) {
  if (!enabled() || !outcomes.includes(outcome)) return;
  const config = counterConfig();
  if (!config) return;
  const start = Math.floor(Date.now() / day) * day;
  try {
    after(async () => {
      try {
        const name = key(start);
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

export type QuoteWeek =
  | { state: "disabled" | "unavailable" | "incomplete" | "withheld" }
  | { state: "available"; start: number; total: number; noOption: number;
      counts: Record<QuoteOutcome, number> | null };

// Called only after the page verifies an active administrator and session PIN.
// One fixed, closed UTC week. No overlapping windows, shopper or shop slices.
export async function readQuoteWeek(): Promise<QuoteWeek> {
  if (!enabled()) return { state: "disabled" };
  try {
    const today = Math.floor(Date.now() / day) * day;
    const start = today - (7 + (new Date(today).getUTCDay() + 6) % 7) * day;
    const config = counterConfig();
    if (!config) return { state: "unavailable" };
    const pipeline = store(config).pipeline();
    for (let offset = 0; offset < 7; offset++) {
      pipeline.hmget(key(start + offset * day), ...outcomes);
    }
    const rows = await pipeline.exec<(Record<QuoteOutcome, unknown> | null)[]>();
    if (rows.length !== 7) return { state: "unavailable" };
    const counts = { carrier: 0, seller: 0, fallback: 0, pickup: 0, setup: 0, filtered: 0, invalid: 0, error: 0 };
    let total = 0;
    for (const row of rows) {
      // No observations could mean no traffic, a partial rollout or an outage.
      if (row === null) return { state: "incomplete" };
      const before = total;
      for (const outcome of outcomes) {
        const value = row[outcome];
        if (value === null) continue;
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
          return { state: "unavailable" };
        }
        counts[outcome] += value;
        total += value;
      }
      if (before === total) return { state: "incomplete" };
    }
    if (!Number.isSafeInteger(total)) return { state: "unavailable" };
    const noOption = failures.reduce((sum, field) => sum + counts[field], 0);
    // These are requests, never unique people. Withhold the entire split
    // when a small cell could otherwise be derived from a subtotal.
    if (total < 100 || noOption < 10 || total - noOption < 10) return { state: "withheld" };
    const sparse = outcomes.some(field => counts[field] > 0 && counts[field] < 10);
    return { state: "available", start, total, noOption, counts: sparse ? null : counts };
  } catch {
    return { state: "unavailable" };
  }
}
