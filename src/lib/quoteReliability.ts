import "server-only";
import { incrementCounter, quoteFailures, quoteFields, readCounters } from "@/lib/weeklyCounters";

// No per-request keys. A single fixed field records the final response,
// even if the same request tried several carriers and then a fallback.
export type QuoteOutcome = typeof quoteFields[number];

export function countQuoteOutcome(outcome: QuoteOutcome) {
  incrementCounter("quote-health", outcome);
}

export type QuoteWeek =
  | { state: "disabled" | "unavailable" | "incomplete" | "withheld" }
  | { state: "available"; start: number; total: number; noOption: number;
      counts: Record<QuoteOutcome, number> | null };

// Called only after the page verifies an active administrator and session PIN.
// One fixed, closed UTC week. No overlapping windows, shopper or shop slices.
export async function readQuoteWeek(): Promise<QuoteWeek> {
  const week = await readCounters("quote-health");
  if (week.state !== "available") return week;
  const { start, total, counts } = week;
  const noOption = quoteFailures.reduce((sum, field) => sum + counts[field], 0);
  // These are requests, never unique people. Withhold the entire split
  // when a small cell could otherwise be derived from a subtotal.
  if (total < 100 || noOption < 10 || total - noOption < 10) return { state: "withheld" };
  const sparse = quoteFields.some(field => counts[field] > 0 && counts[field] < 10);
  return { state: "available", start, total, noOption, counts: sparse ? null : counts };
}
